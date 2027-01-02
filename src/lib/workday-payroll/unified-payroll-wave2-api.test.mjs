import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  handleCreateWeeklyPayslipFromNomination,
  handleDownloadPayslipSignSheet,
  handleGetWorkerPayrollModeSnapshot,
  handleListPayslipPaymentEvidences,
  handleListWeeklyCandidates,
  handleListWeeklyNominations,
  handleListWorkerPayrollModeTransitions,
  handlePreviewPayslipPaymentEvidence,
  handleReturnWeeklyNomination,
  handleReviewPayslipPaymentEvidences,
  handleSubmitWeeklyNomination,
  handleSwitchWorkerPayrollMode,
  handleUploadPayslipPaymentEvidences,
} from "./payslip-api.ts";
import { handleGetSalaryAdvanceProjectWorkers } from "../salary-advance/salary-advance-api.ts";
import { classifyWorkdayError } from "./repository.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const PM_APP_ID = "22222222-2222-4222-8222-222222222221";
const ACCOUNTANT_APP_ID = "22222222-2222-4222-8222-222222222222";
const SUBPERIOD_ID = "33333333-3333-4333-8333-333333333331";
const PAY_PERIOD_ID = "33333333-3333-4333-8333-333333333332";
const PERIOD_ID = "33333333-3333-4333-8333-333333333333";
const NOMINATION_ID = "44444444-4444-4444-8444-444444444441";
const BATCH_ID = "55555555-5555-4555-8555-555555555551";
const OTHER_BATCH_ID = "55555555-5555-4555-8555-555555555559";
const ROW_ID_1 = "66666666-6666-4666-8666-666666666661";
const ROW_ID_2 = "66666666-6666-4666-8666-666666666662";
const WORKER_ENTRY_1 = "77777777-7777-4777-8777-777777777771";
const EVIDENCE_ID_1 = "88888888-8888-4888-8888-888888888881";

const HOST = "bi.example.test";
const ORIGIN = `https://${HOST}`;

const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
]);

function makeSession(appUserId = ACCOUNTANT_APP_ID) {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: appUserId,
        enabled: true,
      },
    },
  });
}

function makeJsonReq(path, method, body) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      host: HOST,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function createMemoryStorage() {
  const objects = new Map();
  return {
    objects,
    available: () => true,
    environment: () => "development",
    buildObjectKey: (p, b, s, ext = "xlsx") =>
      `development/workday-payroll/${p}/${b}_${s.slice(0, 12)}.${ext}`,
    buildPayslipEvidenceKey: (batchId, uploadId, ext) =>
      `development/workday-payroll/payslip-evidence/${batchId}/${uploadId}.${ext}`,
    buildWeeklyTimesheetKey: (subId, uploadId, ext) =>
      `development/workday-payroll/weekly-timesheets/${subId}/${uploadId}.${ext}`,
    async putWorkbook({ objectKey, bytes, sha256, contentType }) {
      objects.set(objectKey, { bytes, sha256, contentType });
    },
    async deleteWorkbook(objectKey) {
      objects.delete(objectKey);
    },
    async putObject({ objectKey, bytes, contentType, sha256 }) {
      objects.set(objectKey, { bytes, contentType, sha256 });
    },
    async getObjectBounded(objectKey, maxBytes) {
      const found = objects.get(objectKey);
      if (!found || found.bytes.byteLength > maxBytes) return null;
      return found.bytes;
    },
  };
}

function createMockWave2Repo(role = "accountant", storage = null) {
  const calls = [];
  const isPm = role === "pm";
  const batchDetail = {
    batch: {
      payslip_batch_id: BATCH_ID,
      period_id: PERIOD_ID,
      project_id: "PRJ_ALPHA",
      project_name: "Nhà máy Alpha",
      revision: 1,
      batch_kind: "WEEKLY",
      project_pay_period_id: PAY_PERIOD_ID,
      subperiod_id: SUBPERIOD_ID,
      subperiod_label: "Tháng 11/2026 · Tuần 1 (01/11–07/11)",
      subperiod_start_date: "2026-11-01",
      subperiod_end_date: "2026-11-07",
      nomination_id: NOMINATION_ID,
      nomination_code: "LT-202611-W1-01",
      payout_scope: "PM_HANDOVER",
      source_workday_batch_id: null,
      status: "PAID",
      is_stale: false,
      file_name: "weekly_inline.json",
      file_sha256: "a".repeat(64),
      file_size_bytes: 0,
      summary_json: {
        total_rows: 2,
        matched_worker_count: 2,
        unmatched_worker_count: 0,
        advance_mismatch_count: 0,
        unpaid_advance_warning_count: 0,
        total_gross_vnd: "3200000",
        total_system_advance_vnd: "0",
        total_imported_advance_vnd: "0",
        total_other_deduction_vnd: "100000",
        total_net_pay_vnd: "3100000",
      },
      uploaded_by_app_user_id: ACCOUNTANT_APP_ID,
      uploaded_by_name: "Kế toán A",
      published_by_app_user_id: ACCOUNTANT_APP_ID,
      published_by_name: "Kế toán A",
      published_at: "2026-11-08T08:00:00Z",
      paid_by_app_user_id: ACCOUNTANT_APP_ID,
      paid_by_name: "Thủ quỹ B",
      paid_at: "2026-11-08T10:00:00Z",
      has_payment_evidence: true,
      payment_evidence_file_name: "unc.png",
      payment_evidence_mime_type: "image/png",
      payment_evidence_byte_size: 16,
      payment_note: "Đã chi tuần 1",
      rejected_by_app_user_id: null,
      rejected_at: null,
      rejection_reason: null,
      can_publish: false,
      can_reject: false,
      can_mark_paid: false,
      can_add_disbursement_bill: !isPm,
      created_at: "2026-11-08T07:00:00Z",
      updated_at: "2026-11-08T10:00:00Z",
    },
    period: {
      period_id: PERIOD_ID,
      period_code: "2026-11",
      label: "Tháng 11/2026",
      default_start_date: "2026-11-01",
      default_end_date: "2026-11-30",
      status: "OPEN",
    },
    rows: [
      {
        payslip_row_id: ROW_ID_1,
        payslip_batch_id: BATCH_ID,
        period_id: PERIOD_ID,
        project_id: "PRJ_ALPHA",
        row_index: 1,
        source_workday_row_id: null,
        worker_entry_id: WORKER_ENTRY_1,
        resolved_worker_id: null,
        resolved_worker_code: "NLD-0001",
        resolved_worker_name: "Nguyễn Văn Mẫu",
        worker_code_raw: "NLD-0001",
        employee_code_raw: "EMP-01",
        worker_name_raw: "Nguyễn Văn Mẫu",
        total_workdays: 6,
        total_work_hours: 48,
        recruiter_name_snapshot: "Trần Tuyển Dụng",
        hire_date_snapshot: "2026-11-01",
        payout_channel: "PM_HANDOVER",
        holdback_warning_codes: ["HOLDBACK_INSUFFICIENT_3D"],
        pm_guaranteed: true,
        pm_guarantee_note: "QLDA xác nhận NLĐ vẫn đi làm đều",
        mode_transition_note: null,
        pm_proof_status: "PENDING_PROOF",
        base_salary_vnd: "1500000",
        overtime_salary_vnd: "200000",
        allowance_bonus_vnd: "100000",
        gross_income_vnd: "1800000",
        system_advance_deduction_vnd: "0",
        system_advance_disbursed_vnd: "0",
        system_advance_approved_unpaid_vnd: "0",
        imported_advance_deduction_vnd: "0",
        advance_reconcile_diff_vnd: "0",
        other_deduction_vnd: "100000",
        net_pay_vnd: "1700000",
        payment_status: "PAID",
        note_raw: null,
        is_stale: false,
        confirmation_state: null,
        worker_confirmed_at: null,
        dispute_request_id: null,
      },
    ],
  };

  return {
    calls,
    async getActorAccess() {
      return {
        ok: true,
        data: {
          app_user_id: isPm ? PM_APP_ID : ACCOUNTANT_APP_ID,
          display_name: isPm ? "QLDA A" : "Kế toán A",
          employee_code: isPm ? "PM-01" : "KT-01",
          is_full_admin: false,
          can_manage_payroll: !isPm,
          can_manage_scoped_payroll: !isPm,
          can_read_all_projects: false,
          is_project_scoped_readonly: isPm,
          is_disbursing_accountant: !isPm,
          managed_project_ids: isPm ? ["PRJ_ALPHA"] : [],
          accountant_project_ids: isPm ? [] : ["PRJ_ALPHA"],
          manageable_project_ids: isPm ? [] : ["PRJ_ALPHA"],
          allowed_project_ids: ["PRJ_ALPHA"],
        },
      };
    },
    async getPayslipBatch(input) {
      calls.push({ fn: "getPayslipBatch", input });
      return { ok: true, data: batchDetail };
    },
    async listWeeklyCandidates(input) {
      calls.push({ fn: "listWeeklyCandidates", input });
      return {
        ok: true,
        data: {
          project: {
            project_id: "PRJ_ALPHA",
            display_name: "Nhà máy Alpha",
            weekly_payroll_enabled: true,
            weekly_holdback_workdays: 3,
            weekly_payroll_allowed_weekdays: [3, 5],
          },
          pay_period: {
            project_pay_period_id: PAY_PERIOD_ID,
            period_id: PERIOD_ID,
            labor_track: "TEMPORARY",
            period_month: "2026-11",
            cycle_start_date: "2026-11-01",
            cycle_end_date: "2026-11-30",
            status: "OPEN",
          },
          subperiod: {
            subperiod_id: SUBPERIOD_ID,
            week_index: 1,
            label: "Tháng 11/2026 · Tuần 1",
            start_date: "2026-11-01",
            end_date: "2026-11-07",
            status: "OPEN",
          },
          can_submit_nomination: isPm,
          weekday_warning: true,
          weekday_warning_message: "Hôm nay ngoài lịch Lương tuần quy định (Thứ 4, Thứ 6).",
          counts: { eligible_count: 1, warning_holdback_count: 1, blocked_count: 1, total_count: 3 },
          candidates: [],
        },
      };
    },
    async submitWeeklyNomination(input) {
      calls.push({ fn: "submitWeeklyNomination", input });
      if (!isPm) return { ok: false, code: "WEEKLY_NOMINATION_PM_ONLY" };
      return {
        ok: true,
        data: {
          nomination: {
            nomination_id: NOMINATION_ID,
            nomination_code: "LT-202611-W1-01",
            subperiod_id: SUBPERIOD_ID,
            subperiod_label: "Tuần 1",
            project_pay_period_id: PAY_PERIOD_ID,
            project_id: input.project_id,
            project_name: "Nhà máy Alpha",
            status: "SUBMITTED_TO_ACCOUNTANT",
            pm_accuracy_confirmed: true,
            timesheet_attachments_json: input.timesheet_attachments ?? [],
            pm_note: input.pm_note ?? null,
            submitted_by_app_user_id: PM_APP_ID,
            submitted_by_name: "QLDA A",
            submitted_at: "2026-11-08T06:00:00Z",
            row_count: input.rows.length,
          },
          rows: [],
        },
      };
    },
    async listWeeklyNominations(input) {
      calls.push({ fn: "listWeeklyNominations", input });
      return {
        ok: true,
        data: {
          nominations: [
            {
              nomination_id: NOMINATION_ID,
              nomination_code: "LT-202611-W1-01",
              subperiod_id: SUBPERIOD_ID,
              subperiod_label: "Tuần 1",
              project_pay_period_id: PAY_PERIOD_ID,
              project_id: "PRJ_ALPHA",
              project_name: "Nhà máy Alpha",
              status: "SUBMITTED_TO_ACCOUNTANT",
              pm_accuracy_confirmed: true,
              timesheet_attachments_json: [
                {
                  r2_object_key: "secret/key/should-strip.png",
                  file_name: "bang_cong.png",
                  mime_type: "image/png",
                  byte_size: 16,
                },
              ],
              pm_note: null,
              submitted_by_app_user_id: PM_APP_ID,
              submitted_by_name: "QLDA A",
              submitted_at: "2026-11-08T06:00:00Z",
              can_review: !isPm,
              row_count: 1,
            },
          ],
        },
      };
    },
    async returnWeeklyNomination(input) {
      calls.push({ fn: "returnWeeklyNomination", input });
      if (isPm) return { ok: false, code: "WORKDAY_FORBIDDEN" };
      return {
        ok: true,
        data: {
          nomination: {
            nomination_id: input.nomination_id,
            nomination_code: "LT-202611-W1-01",
            subperiod_id: SUBPERIOD_ID,
            project_id: "PRJ_ALPHA",
            status: "RETURNED_TO_PM",
            reviewed_by_app_user_id: ACCOUNTANT_APP_ID,
            reviewed_at: "2026-11-08T07:00:00Z",
            return_reason: input.return_reason,
          },
        },
      };
    },
    async createWeeklyPayslipBatch(input) {
      calls.push({ fn: "createWeeklyPayslipBatch", input });
      if (isPm) return { ok: false, code: "WORKDAY_FORBIDDEN" };
      return { ok: true, data: { batch: batchDetail.batch, rows: batchDetail.rows } };
    },
    async getWorkerPayrollModeSwitchSnapshot(input) {
      calls.push({ fn: "getWorkerPayrollModeSwitchSnapshot", input });
      if (isPm) return { ok: false, code: "PAYROLL_MODE_SWITCH_FORBIDDEN" };
      return {
        ok: true,
        data: {
          snapshot: {
            worker_entry_id: input.worker_entry_id,
            worker_id: null,
            worker_code: "NLD-0001",
            employee_code: "EMP-01",
            display_name: "Nguyễn Văn Mẫu",
            project_id: "PRJ_ALPHA",
            project_name: "Nhà máy Alpha",
            first_work_date: "2026-11-01",
            employment_status: "ON",
            current_mode: "WEEKLY_PAYROLL",
            payroll_mode_effective_from: "2026-11-01",
            payroll_mode_updated_at: "2026-11-01T00:00:00Z",
            open_salary_advances_count: 0,
            open_salary_advances: [],
            approved_unpaid_advances_count: 0,
            approved_unpaid_advances_vnd: "0",
            approved_advances_recent_45d_vnd: "0",
            open_weekly_nominations_count: 0,
            open_weekly_nominations: [],
            open_weekly_payslips_count: 0,
            latest_weekly_paid_period_label: "Tháng 11/2026 · Tuần 1",
            latest_weekly_paid_subperiod_end_date: "2026-11-07",
            latest_weekly_paid_at: "2026-11-08T10:00:00Z",
            weekly_paid_total_vnd: "1700000",
            can_switch: true,
            blockers: [],
            suggested_target_mode: "MONTHLY_ADVANCE",
            suggested_effective_from_date: "2026-11-08",
            captured_at: "2026-11-09T02:00:00Z",
          },
          recent_transitions: [],
        },
      };
    },
    async switchWorkerPayrollMode(input) {
      calls.push({ fn: "switchWorkerPayrollMode", input });
      if (isPm) return { ok: false, code: "PAYROLL_MODE_SWITCH_FORBIDDEN" };
      return {
        ok: true,
        data: {
          transition: {
            transition_id: "99999999-9999-4999-8999-999999999991",
            worker_entry_id: input.worker_entry_id,
            project_id: "PRJ_ALPHA",
            from_mode: "WEEKLY_PAYROLL",
            to_mode: input.to_mode,
            effective_from_date: input.effective_from_date,
            reason_note: input.reason_note,
            status_snapshot_json: { latest_weekly_paid_subperiod_end_date: "2026-11-07" },
            changed_by_app_user_id: ACCOUNTANT_APP_ID,
            changed_by_name: "Kế toán A",
            created_at: "2026-11-09T02:05:00Z",
          },
          worker_entry: {
            worker_entry_id: input.worker_entry_id,
            project_id: "PRJ_ALPHA",
            payroll_mode: input.to_mode,
            payroll_mode_effective_from: input.effective_from_date,
            payroll_mode_updated_at: "2026-11-09T02:05:00Z",
            payroll_mode_updated_by: ACCOUNTANT_APP_ID,
          },
        },
      };
    },
    async listWorkerPayrollModeTransitions(input) {
      calls.push({ fn: "listWorkerPayrollModeTransitions", input });
      return { ok: true, data: { transitions: [] } };
    },
    async addPaymentEvidence(input) {
      calls.push({ fn: "addPaymentEvidence", input });
      const visibility =
        input.evidence_role === "PM_INDIVIDUAL_PROOF"
          ? "WORKER_VISIBLE"
          : "INTERNAL_ONLY";
      return {
        ok: true,
        data: {
          evidence: {
            evidence_id: EVIDENCE_ID_1,
            payslip_batch_id: input.payslip_batch_id,
            project_id: "PRJ_ALPHA",
            evidence_role: input.evidence_role,
            visibility,
            file_name: input.file_name,
            mime_type: input.mime_type,
            byte_size: input.byte_size,
            sha256: input.sha256 ?? null,
            note: input.note ?? null,
            uploaded_by_app_user_id: isPm ? PM_APP_ID : ACCOUNTANT_APP_ID,
            uploaded_by_name: isPm ? "QLDA A" : "Kế toán A",
            created_at: "2026-11-08T11:00:00Z",
          },
          linked_row_ids: input.payslip_row_ids ?? [],
          batch_proof_progress: {
            total_rows: 1,
            total_pm_handover_rows: 1,
            not_required_count: 0,
            pending_proof_count: 0,
            pending_review_count: 1,
            reviewed_count: 0,
            needs_reupload_count: 0,
            uploaded_count: 1,
            disbursement_bill_count: 1,
          },
        },
      };
    },
    async listPaymentEvidences(input) {
      calls.push({ fn: "listPaymentEvidences", input });
      return {
        ok: true,
        data: {
          payslip_batch_id: input.payslip_batch_id,
          project_id: "PRJ_ALPHA",
          batch_proof_progress: {
            total_rows: 1,
            total_pm_handover_rows: 1,
            not_required_count: 0,
            pending_proof_count: 0,
            pending_review_count: 1,
            reviewed_count: 0,
            needs_reupload_count: 0,
            uploaded_count: 1,
            disbursement_bill_count: 1,
          },
          evidences: [],
        },
      };
    },
    async getPaymentEvidenceContext(input) {
      calls.push({ fn: "getPaymentEvidenceContext", input });
      const key = "development/workday-payroll/payslip-evidence/test.png";
      if (storage && !storage.objects.has(key)) {
        storage.objects.set(key, {
          bytes: VALID_PNG_BYTES,
          contentType: "image/png",
          sha256: "b".repeat(64),
        });
      }
      return {
        ok: true,
        data: {
          evidence_id: input.evidence_id,
          payslip_batch_id: BATCH_ID,
          project_id: "PRJ_ALPHA",
          evidence_role: "PM_GROUP_SHEET",
          visibility: "INTERNAL_ONLY",
          storage_key: key,
          file_name: "ky_nhan.png",
          mime_type: "image/png",
          byte_size: VALID_PNG_BYTES.byteLength,
          sha256: "b".repeat(64),
        },
      };
    },
    async reviewPmProof(input) {
      calls.push({ fn: "reviewPmProof", input });
      if (isPm) return { ok: false, code: "WORKDAY_FORBIDDEN" };
      return {
        ok: true,
        data: {
          payslip_batch_id: input.payslip_batch_id,
          decision: input.decision,
          pm_proof_status: input.decision === "APPROVE" ? "REVIEWED" : "NEEDS_REUPLOAD",
          updated_row_ids: [ROW_ID_1],
          updated_count: 1,
          batch_proof_progress: {
            total_rows: 1,
            total_pm_handover_rows: 1,
            not_required_count: 0,
            pending_proof_count: 0,
            pending_review_count: 0,
            reviewed_count: input.decision === "APPROVE" ? 1 : 0,
            needs_reupload_count: input.decision === "NEEDS_REUPLOAD" ? 1 : 0,
            uploaded_count: 1,
            disbursement_bill_count: 1,
          },
        },
      };
    },
  };
}

describe("Wave 2 Workday Payroll API handlers", () => {
  it("classifies Wave 2 RPC errors accurately", () => {
    assert.equal(
      classifyWorkdayError({ message: "WEEKLY_NOMINATION_PM_GUARANTEE_REQUIRED" }),
      "WEEKLY_NOMINATION_PM_GUARANTEE_REQUIRED",
    );
    assert.equal(
      classifyWorkdayError({ message: "PAYROLL_MODE_SWITCH_FORBIDDEN" }),
      "PAYROLL_MODE_SWITCH_FORBIDDEN",
    );
    assert.equal(
      classifyWorkdayError({ message: "WORKDAY_INDIVIDUAL_PROOF_SINGLE_ROW_ONLY" }),
      "WORKDAY_INDIVIDUAL_PROOF_SINGLE_ROW_ONLY",
    );
  });

  it("lists weekly candidates and submits PM nomination with R2 timesheet attachment (sanitizing r2_object_key)", async () => {
    const storage = createMemoryStorage();
    const repo = createMockWave2Repo("pm", storage);
    const deps = { resolveSession: makeSession(PM_APP_ID), repository: repo, storage };

    const candRes = await handleListWeeklyCandidates(
      new Request(
        `${ORIGIN}/api/workday-payroll/weekly-nominations/candidates?project_id=PRJ_ALPHA&subperiod_id=${SUBPERIOD_ID}`,
      ),
      deps,
    );
    assert.equal(candRes.status, 200);
    const candJson = await candRes.json();
    assert.equal(candJson.ok, true);
    assert.equal(candJson.data.weekday_warning, true);

    // Accuracy confirmation required
    const badRes = await handleSubmitWeeklyNomination(
      makeJsonReq("/api/workday-payroll/weekly-nominations", "POST", {
        project_id: "PRJ_ALPHA",
        subperiod_id: SUBPERIOD_ID,
        pm_accuracy_confirmed: false,
        rows: [{ worker_entry_id: WORKER_ENTRY_1, submitted_work_hours: 48, submitted_workdays: 6 }],
      }),
      deps,
    );
    assert.equal(badRes.status, 400);

    // Multipart upload with PNG timesheet
    const fd = new FormData();
    fd.append("project_id", "PRJ_ALPHA");
    fd.append("subperiod_id", SUBPERIOD_ID);
    fd.append("pm_accuracy_confirmed", "true");
    fd.append(
      "rows",
      JSON.stringify([
        {
          worker_entry_id: WORKER_ENTRY_1,
          submitted_work_hours: 48,
          submitted_workdays: 6,
          pm_guaranteed: true,
          pm_guarantee_note: "NLĐ làm ổn định",
        },
      ]),
    );
    fd.append(
      "attachments",
      new File([VALID_PNG_BYTES], "bang_cong_tuan1.png", { type: "image/png" }),
    );
    const subRes = await handleSubmitWeeklyNomination(
      new Request(`${ORIGIN}/api/workday-payroll/weekly-nominations`, {
        method: "POST",
        headers: { origin: ORIGIN, host: HOST },
        body: fd,
      }),
      deps,
    );
    assert.equal(subRes.status, 201);
    const subJson = await subRes.json();
    assert.equal(subJson.ok, true);
    assert.equal(storage.objects.size, 1);
    assert.equal(subJson.data.nomination.timesheet_attachments_json[0].r2_object_key, undefined);

    // List nominations also strips r2_object_key
    const listRes = await handleListWeeklyNominations(
      new Request(`${ORIGIN}/api/workday-payroll/weekly-nominations?project_id=PRJ_ALPHA`),
      deps,
    );
    const listJson = await listRes.json();
    assert.equal(listRes.status, 200);
    assert.equal(listJson.data.nominations[0].timesheet_attachments_json[0].r2_object_key, undefined);
  });

  it("enforces Segregation of Duties on weekly nomination return, weekly payslip creation, and mode switching", async () => {
    const pmRepo = createMockWave2Repo("pm");
    const pmDeps = { resolveSession: makeSession(PM_APP_ID), repository: pmRepo };

    const pmReturnRes = await handleReturnWeeklyNomination(
      makeJsonReq(`/api/workday-payroll/weekly-nominations/${NOMINATION_ID}/return`, "POST", {
        return_reason: "Sai số giờ công",
      }),
      pmDeps,
      NOMINATION_ID,
    );
    assert.equal(pmReturnRes.status, 403);

    const pmCreateRes = await handleCreateWeeklyPayslipFromNomination(
      makeJsonReq(`/api/workday-payroll/weekly-nominations/${NOMINATION_ID}/create-payslip`, "POST", {
        project_id: "PRJ_ALPHA",
        subperiod_id: SUBPERIOD_ID,
        rows: [{ worker_entry_id: WORKER_ENTRY_1, base_salary_vnd: 1500000 }],
      }),
      pmDeps,
      NOMINATION_ID,
    );
    assert.equal(pmCreateRes.status, 403);

    const pmSwitchRes = await handleSwitchWorkerPayrollMode(
      makeJsonReq("/api/workday-payroll/worker-payroll-mode/switch", "POST", {
        worker_entry_id: WORKER_ENTRY_1,
        to_mode: "MONTHLY_ADVANCE",
        effective_from_date: "2026-11-08",
        reason_note: "PM thử chuyển trái phép",
      }),
      pmDeps,
    );
    assert.equal(pmSwitchRes.status, 403);

    // Accountant succeeds on all three
    const accRepo = createMockWave2Repo("accountant");
    const accDeps = { resolveSession: makeSession(ACCOUNTANT_APP_ID), repository: accRepo };

    const accCreateRes = await handleCreateWeeklyPayslipFromNomination(
      makeJsonReq(`/api/workday-payroll/weekly-nominations/${NOMINATION_ID}/create-payslip`, "POST", {
        project_id: "PRJ_ALPHA",
        subperiod_id: SUBPERIOD_ID,
        payout_scope: "PM_HANDOVER",
        rows: [
          {
            worker_entry_id: WORKER_ENTRY_1,
            total_work_hours: 48,
            total_workdays: 6,
            base_salary_vnd: 1500000,
            overtime_salary_vnd: 200000,
            allowance_bonus_vnd: 100000,
            other_deduction_vnd: 100000,
          },
        ],
      }),
      accDeps,
      NOMINATION_ID,
    );
    assert.equal(accCreateRes.status, 201);

    const snapRes = await handleGetWorkerPayrollModeSnapshot(
      new Request(
        `${ORIGIN}/api/workday-payroll/worker-payroll-mode/snapshot?worker_entry_id=${WORKER_ENTRY_1}`,
      ),
      accDeps,
    );
    assert.equal(snapRes.status, 200);
    const snapJson = await snapRes.json();
    assert.equal(snapJson.data.snapshot.suggested_effective_from_date, "2026-11-08");

    const switchRes = await handleSwitchWorkerPayrollMode(
      makeJsonReq("/api/workday-payroll/worker-payroll-mode/switch", "POST", {
        worker_entry_id: WORKER_ENTRY_1,
        to_mode: "MONTHLY_ADVANCE",
        effective_from_date: "2026-11-08",
        reason_note: "NLĐ chuyển sang Lương tháng theo đề xuất QLDA",
      }),
      accDeps,
    );
    assert.equal(switchRes.status, 200);

    const transRes = await handleListWorkerPayrollModeTransitions(
      new Request(`${ORIGIN}/api/workday-payroll/worker-payroll-mode/transitions?project_id=PRJ_ALPHA&limit=20`),
      accDeps,
    );
    assert.equal(transRes.status, 200);
  });

  it("downloads print-ready payout sign sheet .xlsx with custom tenant branding", async () => {
    const repo = createMockWave2Repo("accountant");
    const res = await handleDownloadPayslipSignSheet(
      new Request(`${ORIGIN}/api/workday-payroll/payslips/${BATCH_ID}/sign-sheet`),
      {
        resolveSession: makeSession(ACCOUNTANT_APP_ID),
        repository: repo,
        resolveBranding: async () => ({ brandName: "AcmeStaff", shortName: "ACME" }),
      },
      BATCH_ID,
    );
    assert.equal(res.status, 200);
    assert.ok(res.headers.get("content-type")?.includes("spreadsheetml"));
    assert.ok(res.headers.get("content-disposition")?.includes(".xlsx"));
    const buf = new Uint8Array(await res.arrayBuffer());
    assert.equal(buf[0], 0x50); // PK zip header
    assert.equal(buf[1], 0x4b);
  });

  it("enforces two-tier evidence PII visibility guard, multi-image upload after PAID, bounded preview headers, and 1-click sheet review", async () => {
    const storage = createMemoryStorage();
    const repo = createMockWave2Repo("accountant", storage);
    const deps = { resolveSession: makeSession(ACCOUNTANT_APP_ID), repository: repo, storage };

    // 1. Ironclad API PII visibility guard: PM_GROUP_SHEET cannot request WORKER_VISIBLE
    const forbiddenVisFd = new FormData();
    forbiddenVisFd.append("evidence_role", "PM_GROUP_SHEET");
    forbiddenVisFd.append("visibility", "WORKER_VISIBLE");
    forbiddenVisFd.append("payslip_row_ids", JSON.stringify([ROW_ID_1]));
    forbiddenVisFd.append("files", new File([VALID_PNG_BYTES], "sheet.png", { type: "image/png" }));
    const visRes = await handleUploadPayslipPaymentEvidences(
      new Request(`${ORIGIN}/api/workday-payroll/payslips/${BATCH_ID}/evidences`, {
        method: "POST",
        headers: { origin: ORIGIN, host: HOST },
        body: forbiddenVisFd,
      }),
      deps,
      BATCH_ID,
    );
    assert.equal(visRes.status, 403);
    assert.equal((await visRes.json()).code, "WORKDAY_EVIDENCE_VISIBILITY_FORBIDDEN");

    // 2. PM_INDIVIDUAL_PROOF rejects >1 row
    const multiRowIndivFd = new FormData();
    multiRowIndivFd.append("evidence_role", "PM_INDIVIDUAL_PROOF");
    multiRowIndivFd.append("payslip_row_ids", JSON.stringify([ROW_ID_1, ROW_ID_2]));
    multiRowIndivFd.append("files", new File([VALID_PNG_BYTES], "bill.png", { type: "image/png" }));
    const multiRowRes = await handleUploadPayslipPaymentEvidences(
      new Request(`${ORIGIN}/api/workday-payroll/payslips/${BATCH_ID}/evidences`, {
        method: "POST",
        headers: { origin: ORIGIN, host: HOST },
        body: multiRowIndivFd,
      }),
      deps,
      BATCH_ID,
    );
    assert.equal(multiRowRes.status, 400);
    assert.equal((await multiRowRes.json()).code, "WORKDAY_INDIVIDUAL_PROOF_SINGLE_ROW_ONLY");

    // 3. Multi-image DISBURSEMENT_BILL upload allowed even when batch status is PAID!
    const multiUncFd = new FormData();
    multiUncFd.append("evidence_role", "DISBURSEMENT_BILL");
    multiUncFd.append("files", new File([VALID_PNG_BYTES], "unc1.png", { type: "image/png" }));
    multiUncFd.append("files", new File([VALID_JPEG_BYTES], "unc2.jpg", { type: "image/jpeg" }));
    const uncRes = await handleUploadPayslipPaymentEvidences(
      new Request(`${ORIGIN}/api/workday-payroll/payslips/${BATCH_ID}/evidences`, {
        method: "POST",
        headers: { origin: ORIGIN, host: HOST },
        body: multiUncFd,
      }),
      deps,
      BATCH_ID,
    );
    assert.equal(uncRes.status, 201);
    const uncJson = await uncRes.json();
    assert.equal(uncJson.data.evidences.length, 2);
    assert.equal(uncJson.data.evidences[0].visibility, "INTERNAL_ONLY");

    // 4. List evidences
    const listEvRes = await handleListPayslipPaymentEvidences(
      new Request(`${ORIGIN}/api/workday-payroll/payslips/${BATCH_ID}/evidences`),
      deps,
      BATCH_ID,
    );
    assert.equal(listEvRes.status, 200);

    // 5. Preview returns strict security headers & blocks cross-batch IDOR
    const previewRes = await handlePreviewPayslipPaymentEvidence(
      new Request(`${ORIGIN}/api/workday-payroll/payslips/${BATCH_ID}/evidences/${EVIDENCE_ID_1}/preview`),
      deps,
      BATCH_ID,
      EVIDENCE_ID_1,
    );
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.headers.get("cache-control"), "private, no-store");
    assert.equal(
      previewRes.headers.get("content-security-policy"),
      "default-src 'none'; sandbox",
    );

    const idorPreviewRes = await handlePreviewPayslipPaymentEvidence(
      new Request(`${ORIGIN}/api/workday-payroll/payslips/${OTHER_BATCH_ID}/evidences/${EVIDENCE_ID_1}/preview`),
      deps,
      OTHER_BATCH_ID,
      EVIDENCE_ID_1,
    );
    assert.equal(idorPreviewRes.status, 404);

    // 6. Review PM proof: 1-click approve sheet + NEEDS_REUPLOAD requires note
    const approveRes = await handleReviewPayslipPaymentEvidences(
      makeJsonReq(`/api/workday-payroll/payslips/${BATCH_ID}/evidences/review`, "POST", {
        decision: "APPROVE",
        evidence_id: EVIDENCE_ID_1,
      }),
      deps,
      BATCH_ID,
    );
    assert.equal(approveRes.status, 200);
    assert.equal((await approveRes.json()).data.pm_proof_status, "REVIEWED");

    const badReuploadRes = await handleReviewPayslipPaymentEvidences(
      makeJsonReq(`/api/workday-payroll/payslips/${BATCH_ID}/evidences/review`, "POST", {
        decision: "NEEDS_REUPLOAD",
        payslip_row_ids: [ROW_ID_1],
        review_note: "no",
      }),
      deps,
      BATCH_ID,
    );
    assert.equal(badReuploadRes.status, 400);
  });

  it("preserves WEEKLY_PAYROLL_WORKER visibility & explanation fields in Salary Advance worker search API", async () => {
    const res = await handleGetSalaryAdvanceProjectWorkers(
      new Request(`${ORIGIN}/api/salary-advance/projects/PRJ_ALPHA/workers?search=Mau`),
      "PRJ_ALPHA",
      "true",
      {
        resolveSession: makeSession(PM_APP_ID),
        repository: {
          async listProjectWorkers() {
            return {
              ok: true,
              data: {
                project_id: "PRJ_ALPHA",
                workers: [
                  {
                    worker_entry_id: WORKER_ENTRY_1,
                    employee_code: "EMP-01",
                    display_name: "Nguyễn Văn Mẫu",
                    first_work_date: "2026-11-01",
                    provider_type: "hrp",
                    has_portrait: true,
                    employment_status: "ON",
                    is_eligible: false,
                    eligible: false,
                    ineligible_reasons: ["WEEKLY_PAYROLL_WORKER"],
                    ineligible_reason_code: "WEEKLY_PAYROLL_WORKER",
                    ineligible_detail:
                      "Không thể ứng lương — NLĐ đang hưởng Lương tuần (Tuần 1). Nếu cần đổi sang Lương tháng, vui lòng báo Kế toán dự án chuyển chế độ.",
                    payroll_mode: "WEEKLY_PAYROLL",
                  },
                ],
                has_more: false,
                next_cursor: null,
              },
            };
          },
        },
      },
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.data.workers.length, 1);
    assert.equal(json.data.workers[0].eligible, false);
    assert.equal(json.data.workers[0].ineligible_reason_code, "WEEKLY_PAYROLL_WORKER");
    assert.match(json.data.workers[0].ineligible_detail, /Lương tuần/);
  });
});

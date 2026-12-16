import assert from "node:assert/strict";
import test from "node:test";

import { WORKDAY_SCENARIO_CODES } from "./contract.ts";
import {
  PARTNER_EXPORT_COLUMNS,
  PARTNER_EXPORT_SHEET_NAME,
  buildPartnerExportDownloadHeaders,
  buildPartnerReconciliationExportXlsx,
  partnerExportFilename,
} from "./partner-export-xlsx.ts";
import { evaluateWorkdayReconciliation } from "./recon-engine.ts";
import {
  buildItemReconEvaluation,
  buildPartnerExportWorkbook,
} from "./recon-service.ts";

const PERIOD_2026_10 = {
  period_code: "2026-10",
  default_start_date: "2026-10-01",
  default_end_date: "2026-10-31",
};

function makeAttendance(dates, shiftKind = "HC", projectId = "PRJ-1") {
  return dates.map((work_date) => ({
    work_date,
    shift_kind: shiftKind,
    workdays_value: 1,
    project_id: projectId,
  }));
}

const BASE_POLICY = {
  policy_id: "pol-1",
  project_id: "PRJ-1",
  labor_type: "SEASONAL",
  version: 1,
  effective_from: "2026-01-01",
  effective_to: null,
  cutoff_start_day: 1,
  carryover_prev_month_days: 0,
  daily_standard_rate_vnd: 300_000,
  rules: [
    {
      rule_code: "MIN_WORKDAYS_PAY",
      label: "Đạt tối thiểu 7 công",
      metric: "total_workdays",
      operator: ">=",
      threshold: 7,
      required: true,
    },
  ],
};

function makeRow(overrides = {}) {
  return {
    row_index: 1,
    project_id: "PRJ-1",
    company_raw: "Glitter",
    worker_name_clean: "Nguyễn Văn A",
    join_date: "2026-10-01",
    leave_date: null,
    is_currently_working: true,
    prev_month_workdays: 0,
    hc_workdays: 20,
    cn_workdays: 0,
    holiday_workdays: 0,
    total_workdays: 20,
    total_hours: 160,
    resolved_worker_id: "w-1",
    match_tier: "AUTO_DETERMINISTIC",
    parse_issues: [],
    ...overrides,
  };
}

function makeBiWorker(overrides = {}) {
  return {
    worker_id: "w-1",
    worker_code: "NLD-001",
    full_name: "Nguyễn Văn A",
    project_id: "PRJ-1",
    labor_type: "SEASONAL",
    join_date: "2026-10-01",
    leave_date: null,
    attendance_records: makeAttendance(
      Array.from({ length: 20 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`),
    ),
    ...overrides,
  };
}

test("32-scenario engine covers all FILE-01..08, ID-01..12, JOB-01..06, PAY-01..06, RULE-01..05 deterministically", () => {
  const seen = new Set();
  const record = (res) => {
    for (const code of res.scenario_codes) seen.add(code);
    return res;
  };

  // 1. Happy path exact match (ID-01, JOB-01, PAY-01, PAY-05, RULE-03)
  const rMatched = record(
    evaluateWorkdayReconciliation({
      requester_channel: "STAFF",
      period: PERIOD_2026_10,
      policy: BASE_POLICY,
      batch: { batch_id: "b-1", status: "PUBLISHED", revision: 1 },
      payroll_rows: [makeRow()],
      bi_worker: makeBiWorker(),
    }),
  );
  assert.equal(rMatched.outcome_code, "MATCHED_OK");
  assert.equal(rMatched.recommended_decision, "REJECT");
  assert.equal(rMatched.requires_bod_approval, false);
  assert.equal(rMatched.discrepancy_workdays, 0);

  // 2. FILE-01..08 + ID-03 + ID-05 + ID-06 + ID-10 + JOB-02 + JOB-03 + JOB-06 + RULE-04 + RULE-05
  const rDirty = record(
    evaluateWorkdayReconciliation({
      requester_channel: "STAFF",
      period: PERIOD_2026_10,
      policy: null, // triggers RULE-05
      batch: {
        batch_id: null, // FILE-01
        status: null,
        revision: 1,
        file_error_code: "FILE-02", // FILE-02
        file_audit_flags: ["FILE-03", "FILE-07"], // FILE-03, FILE-07
        unmapped_company_count: 1, // FILE-04
      },
      payroll_rows: [
        makeRow({
          factory_worker_code_raw: "18689",
          team_leader_raw: "Tổ trưởng B", // ID-05
          duplicate_marker: "2", // ID-06
          join_date: "2026-10-12", // >3d vs 2026-10-01 -> JOB-02
          leave_date: "2026-10-20", // worker active in BI -> JOB-03
          is_currently_working: false,
          recruiter_pool_code: "SYSTEM_POOL", // ID-10
          resolved_worker_id: null,
          match_tier: "AMBIGUOUS",
          has_cccd_name_mismatch: true, // ID-03
          note_raw: "x3", // RULE-04
          parse_issues: [
            { code: "FORMULA_ERROR_CELL", severity: "ERROR", column: "K", message: "#REF!" }, // FILE-05
            { code: "WORKDAY_SUM_MISMATCH", severity: "WARNING", column: "J", message: "sum" }, // FILE-06
            { code: "HOURS_FORMULA_MULTIPLIER", severity: "WARNING", column: "K", message: "*3" }, // FILE-08
            { code: "DATE_INVALID", severity: "WARNING", column: "D", message: "bad date" }, // JOB-06
          ],
        }),
      ],
      bi_worker: makeBiWorker(),
    }),
  );
  assert.equal(rDirty.outcome_code, "BATCH_OR_FILE_BLOCKED");

  // 3. FILE-03 direct + ID-02 + ID-11 (worker channel hides unverified payroll row)
  const rWorkerUnverified = record(
    evaluateWorkdayReconciliation({
      requester_channel: "WORKER",
      period: PERIOD_2026_10,
      policy: BASE_POLICY,
      batch: { batch_id: "b-2", status: "PUBLISHED", revision: 1 },
      payroll_rows: [
        makeRow({
          resolved_worker_id: null,
          match_tier: "AMBIGUOUS", // ID-02
        }),
      ],
      bi_worker: makeBiWorker(),
    }),
  );
  assert.equal(rWorkerUnverified.can_expose_payroll_to_worker, false);
  assert.ok(rWorkerUnverified.scenario_codes.includes("ID-11"));
  assert.equal(rWorkerUnverified.outcome_code, "IDENTITY_REVIEW_REQUIRED");

  // 4. ID-04 (missing from published batch) + JOB-04 + PAY-02 + PAY-04 (BoD gate)
  const rMissingWorker = record(
    evaluateWorkdayReconciliation({
      requester_channel: "STAFF",
      period: PERIOD_2026_10,
      policy: BASE_POLICY,
      batch: { batch_id: "b-3", status: "PUBLISHED", revision: 1 },
      payroll_rows: [],
      bi_worker: makeBiWorker({
        attendance_records: makeAttendance([
          "2026-10-01",
          "2026-10-02",
          "2026-10-03",
          "2026-10-04",
          "2026-10-05",
          "2026-10-06",
          "2026-10-07",
          "2026-10-08",
        ]),
      }),
    }),
  );
  assert.equal(rMissingWorker.outcome_code, "UNDERPAID_PARTNER");
  assert.equal(rMissingWorker.recommended_decision, "COMPENSATE");
  assert.equal(rMissingWorker.requires_bod_approval, true);
  assert.equal(rMissingWorker.recommended_compensation_vnd, 2_400_000);
  assert.ok(rMissingWorker.scenario_codes.includes("ID-04"));
  assert.ok(rMissingWorker.scenario_codes.includes("PAY-04"));

  // 5. ID-07 + ID-08 (TEMPORARY_LOAN) + ID-09 + PAY-03 (multi-row detail + aggregate) + JOB-05 (overreported)
  const rMultiRow = record(
    evaluateWorkdayReconciliation({
      requester_channel: "STAFF",
      period: PERIOD_2026_10,
      policy: BASE_POLICY,
      batch: { batch_id: "b-4", status: "PUBLISHED", revision: 1 },
      payroll_rows: [
        makeRow({
          row_index: 1,
          total_workdays: 10,
          hc_workdays: 10,
          total_hours: 80,
          disambiguated_by_recruiter: true, // ID-07
          matched_via_temporary_loan: true, // ID-08
        }),
        makeRow({
          row_index: 2,
          total_workdays: 15,
          hc_workdays: 15,
          total_hours: 120,
          match_tier: "CONFIRMED_MANUAL",
        }),
      ],
      bi_worker: makeBiWorker({
        episode_type: "TEMPORARY_LOAN",
        episode_count_in_period: 2,
      }),
    }),
  );
  assert.equal(rMultiRow.row_comparisons.length, 2);
  assert.equal(rMultiRow.payroll_aggregate.total_workdays, 25);
  assert.equal(rMultiRow.payroll_aggregate.total_hours, 200);
  assert.equal(rMultiRow.discrepancy_workdays, -5);
  assert.equal(rMultiRow.outcome_code, "OVERREPORTED_PAYROLL");
  assert.ok(rMultiRow.scenario_codes.includes("PAY-03"));
  assert.ok(rMultiRow.scenario_codes.includes("JOB-05"));

  // 6. ID-12 (AI_SUGGESTED) + PAY-06 (stale batch)
  const rStaleAi = record(
    evaluateWorkdayReconciliation({
      requester_channel: "STAFF",
      period: PERIOD_2026_10,
      policy: BASE_POLICY,
      batch: { batch_id: "b-5", status: "PUBLISHED", revision: 2, is_stale: true },
      payroll_rows: [makeRow({ resolved_worker_id: null, match_tier: "AI_SUGGESTED" })],
      bi_worker: makeBiWorker(),
    }),
  );
  assert.equal(rStaleAi.outcome_code, "STALE_RECON_REQUIRED");
  assert.ok(rStaleAi.scenario_codes.includes("ID-12"));
  assert.ok(rStaleAi.scenario_codes.includes("PAY-06"));

  // 7. RULE-01 (custom cutoff 25->24) + RULE-02 (carryover 25/09..30/09 reaching >= 7) + RULE-03 operators (<, >, <=, >=)
  const carryoverPolicy = {
    ...BASE_POLICY,
    cutoff_start_day: 25,
    carryover_prev_month_days: 6,
    rules: [
      {
        rule_code: "MIN_TOTAL_7",
        label: "Đạt >= 7 công",
        metric: "total_workdays",
        operator: ">=",
        threshold: 7,
        required: true,
      },
      {
        rule_code: "GT_0_HC",
        label: "HC > 0",
        metric: "hc_workdays",
        operator: ">",
        threshold: 0,
        required: false,
      },
      {
        rule_code: "LT_31",
        label: "Tổng công < 31",
        metric: "total_workdays",
        operator: "<",
        threshold: 31,
        required: false,
      },
      {
        rule_code: "LE_31",
        label: "Tổng công <= 31",
        metric: "total_workdays",
        operator: "<=",
        threshold: 31,
        required: false,
      },
    ],
  };
  // Period 2026-10 with cutoff 25 -> window 2026-09-25..2026-10-24; carryover 6d -> 2026-09-19..2026-09-24
  const rCutoffCarryover = record(
    evaluateWorkdayReconciliation({
      requester_channel: "STAFF",
      period: PERIOD_2026_10,
      policy: carryoverPolicy,
      batch: { batch_id: "b-6", status: "PUBLISHED", revision: 1 },
      payroll_rows: [makeRow({ total_workdays: 5, hc_workdays: 5, total_hours: 40 })],
      bi_worker: makeBiWorker({
        attendance_records: [
          // 3 carryover days before 2026-09-25
          ...makeAttendance(["2026-09-20", "2026-09-21", "2026-09-22"]),
          // 5 days in 2026-09-25..2026-10-24
          ...makeAttendance(["2026-09-26", "2026-09-28", "2026-10-02", "2026-10-03", "2026-10-04"]),
          // 1 day AFTER cutoff 2026-10-24 (must NOT be counted in 2026-10!)
          ...makeAttendance(["2026-10-26"]),
        ],
      }),
    }),
  );
  assert.equal(rCutoffCarryover.effective_window.window_start, "2026-09-25");
  assert.equal(rCutoffCarryover.effective_window.window_end, "2026-10-24");
  assert.equal(rCutoffCarryover.effective_window.carryover_start, "2026-09-19");
  assert.equal(rCutoffCarryover.effective_window.carryover_end, "2026-09-24");
  assert.equal(rCutoffCarryover.bi_summary.bi_carryover_workdays, 3);
  assert.equal(rCutoffCarryover.bi_summary.bi_current_workdays, 5);
  assert.equal(rCutoffCarryover.bi_summary.bi_effective_workdays, 8);
  assert.equal(rCutoffCarryover.policy_checks.every((c) => c.passed), true);
  assert.equal(rCutoffCarryover.discrepancy_workdays, 3);
  assert.equal(rCutoffCarryover.outcome_code, "UNDERPAID_PARTNER");
  assert.equal(rCutoffCarryover.recommended_compensation_vnd, 900_000);

  // Verify POLICY_THRESHOLD_NOT_MET rejects claim even if discrepancy exists
  const rRuleFail = record(
    evaluateWorkdayReconciliation({
      requester_channel: "STAFF",
      period: PERIOD_2026_10,
      policy: BASE_POLICY,
      batch: { batch_id: "b-7", status: "PUBLISHED", revision: 1 },
      payroll_rows: [makeRow({ total_workdays: 0, hc_workdays: 0, total_hours: 0 })],
      bi_worker: makeBiWorker({
        attendance_records: makeAttendance(["2026-10-01", "2026-10-02", "2026-10-03"]),
      }),
    }),
  );
  assert.equal(rRuleFail.outcome_code, "POLICY_THRESHOLD_NOT_MET");
  assert.equal(rRuleFail.recommended_decision, "REJECT");
  assert.equal(rRuleFail.requires_bod_approval, false);

  // Assert ALL 37 scenario codes (FILE-01..08, ID-01..12, JOB-01..06, PAY-01..06, RULE-01..05) are covered
  const missing = WORKDAY_SCENARIO_CODES.filter((code) => !seen.has(code));
  assert.deepEqual(missing, [], `Uncovered scenario codes: ${missing.join(", ")}`);
});

test("partner-export-xlsx neutralizes formula injection (=,+,-,@,tab,control chars) and sets strict headers", async () => {
  const bytes = await buildPartnerReconciliationExportXlsx([
    {
      period_code: "2026-10",
      request_code: "=DX-001",
      project_name: "+Glitter/Evil",
      worker_code: "00123",
      worker_name: "\u0000=CMD|'/c calc'!A0",
      bi_join_date: "2026-10-01",
      bi_leave_date: null,
      payroll_workdays: 18,
      bi_workdays: 20,
      discrepancy_workdays: 2,
      scenario_codes: ["JOB-04", "PAY-02"],
      decision_label: "-FORWARD_PARTNER",
      note: "\t@HYPERLINK(\"http://evil.invalid\")",
    },
  ]);

  const filename = partnerExportFilename("2026-10", "DX-001");
  const headers = buildPartnerExportDownloadHeaders(filename, bytes.byteLength);
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.equal(headers["Cache-Control"], "private, no-store");
  assert.match(headers["Content-Disposition"], /doi-chieu-cong-doi-tac-2026-10-DX-001\.xlsx/);

  const excel = (await import("exceljs")).default;
  const wb = new excel.Workbook();
  await wb.xlsx.load(Buffer.from(bytes));
  const sheet = wb.getWorksheet(PARTNER_EXPORT_SHEET_NAME);
  assert.ok(sheet);

  const headerRow = Array.from({ length: PARTNER_EXPORT_COLUMNS.length }, (_, i) =>
    sheet.getRow(1).getCell(i + 1).value,
  );
  assert.deepEqual(headerRow, [...PARTNER_EXPORT_COLUMNS]);

  const dataRow = sheet.getRow(2);
  assert.equal(dataRow.getCell(3).value, "'=DX-001");
  assert.equal(dataRow.getCell(4).value, "'+Glitter/Evil");
  assert.equal(dataRow.getCell(5).value, "00123");
  assert.equal(dataRow.getCell(5).numFmt, "@");
  assert.equal(dataRow.getCell(6).value, "'=CMD|'/c calc'!A0");
  assert.equal(dataRow.getCell(8).value, "ON");
  assert.equal(dataRow.getCell(9).value, 18);
  assert.equal(dataRow.getCell(10).value, 20);
  assert.equal(dataRow.getCell(11).value, 2);
  assert.equal(dataRow.getCell(13).value, "'-FORWARD_PARTNER");
  assert.equal(dataRow.getCell(14).value, "'\t@HYPERLINK(\"http://evil.invalid\")");
});

test("recon-service buildItemReconEvaluation & buildPartnerExportWorkbook integrate cleanly with SQL RPC shapes", async () => {
  const built = buildItemReconEvaluation({
    period: PERIOD_2026_10,
    policy: BASE_POLICY,
    batchStatus: {
      batch_id: "b-1",
      revision: 2,
      status: "PUBLISHED",
      is_stale: false,
    },
    partnerRows: [
      {
        row_index: 1,
        company_raw: "Glitter",
        worker_name_raw: "Nguyễn Văn A",
        join_date: "2026-10-01",
        leave_date: null,
        total_workdays: "10",
        total_hours: "80",
        match_tier: "CONFIRMED_MANUAL",
      },
      {
        row_index: 2,
        company_raw: "Glitter",
        worker_name_raw: "Nguyễn Văn A",
        join_date: "2026-10-15",
        leave_date: null,
        total_workdays: "8",
        total_hours: "64",
        match_tier: "AUTO_DETERMINISTIC",
      },
    ],
    biWorker: {
      worker_id: "w-1",
      worker_code: "NLD-001",
      full_name: "Nguyễn Văn A",
      project_id: "PRJ-1",
      episodes: [{ project_id: "PRJ-1", assignment_kind: "PRIMARY", join_date: "2026-10-01", leave_date: null }],
      attendance_dates: Array.from({ length: 20 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`),
    },
  });

  assert.equal(built.engine_result_json.payroll_workdays, 18);
  assert.equal(built.engine_result_json.bi_workdays, 20);
  assert.equal(built.engine_result_json.discrepancy_workdays, 2);
  assert.equal(built.evaluation.row_comparisons.length, 2);
  assert.equal(built.policy_snapshot_json.cutoff_start_day, 1);

  const exported = await buildPartnerExportWorkbook({
    period_code: "2026-10",
    request: { request_code: "DX-2026-000010" },
    rows: [
      {
        period_code: "2026-10",
        request_code: "DX-2026-000010",
        project_name: "Glitter",
        worker_code: "NLD-001",
        worker_name: "Nguyễn Văn A",
        bi_join_date: "2026-10-01",
        bi_leave_date: null,
        payroll_workdays: built.engine_result_json.payroll_workdays,
        bi_workdays: built.engine_result_json.bi_workdays,
        discrepancy_workdays: built.engine_result_json.discrepancy_workdays,
        scenario_codes: built.evaluation.scenario_codes,
        decision_label: "Chuyen doi tac chi tra",
        note: "=SUM(1,1)",
      },
    ],
  });
  assert.equal(exported.filename, "doi-chieu-cong-doi-tac-2026-10-DX-2026-000010.xlsx");
  assert.equal(exported.headers["X-Content-Type-Options"], "nosniff");
  assert.ok(exported.bytes.byteLength > 1000);
});

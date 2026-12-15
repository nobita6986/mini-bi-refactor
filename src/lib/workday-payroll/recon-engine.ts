import {
  WORKDAY_JOIN_LEAVE_TOLERANCE_DAYS,
  type WorkdayItemDecision,
  type WorkdayMatchTier,
  type WorkdayParseIssue,
  type WorkdayPolicyMetricKey,
  type WorkdayPolicyOperator,
  type WorkdayReconPeriod,
  type WorkdayReconPolicy,
  type WorkdayScenarioCode,
} from "./contract.ts";

export type ReconBatchContext = {
  batch_id: string | null;
  status: "RECEIVED" | "VALIDATED" | "NEEDS_REVIEW" | "PUBLISHED" | "REJECTED" | null;
  revision: number;
  is_stale?: boolean;
  file_error_code?: "FILE-02" | "FILE-03" | null;
  file_audit_flags?: readonly WorkdayScenarioCode[];
  unmapped_company_count?: number;
  unmapped_recruiter_count?: number;
};

export type ReconPayrollRowInput = {
  row_index: number;
  project_id: string | null;
  company_raw: string;
  worker_name_clean: string;
  factory_worker_code_raw?: string | null;
  team_leader_raw?: string | null;
  duplicate_marker?: string | null;
  has_embedded_cccd?: boolean;
  join_date: string | null;
  leave_date: string | null;
  is_currently_working?: boolean;
  prev_month_workdays: number | null;
  hc_workdays: number | null;
  cn_workdays: number | null;
  holiday_workdays: number | null;
  total_workdays: number | null;
  total_hours: number | null;
  recruiter_raw?: string;
  resolved_recruiter_user_id?: string | null;
  recruiter_pool_code?: "SYSTEM_POOL" | null;
  note_raw?: string;
  resolved_worker_id: string | null;
  match_tier: WorkdayMatchTier;
  match_score?: number;
  has_cccd_name_mismatch?: boolean;
  matched_via_temporary_loan?: boolean;
  disambiguated_by_recruiter?: boolean;
  parse_issues?: readonly WorkdayParseIssue[];
};

export type ReconAttendanceRecord = {
  work_date: string; // YYYY-MM-DD
  shift_kind?: "HC" | "CN" | "HOLIDAY" | string;
  workdays_value?: number;
  project_id?: string | null;
};

export type ReconBiWorkerInput = {
  worker_id: string;
  worker_code: string;
  full_name: string;
  project_id: string;
  labor_type?: string | null;
  join_date: string | null;
  leave_date: string | null;
  episode_type?: "PRIMARY" | "TEMPORARY_LOAN" | string;
  episode_count_in_period?: number;
  recruiter_user_id?: string | null;
  attendance_records?: readonly ReconAttendanceRecord[];
};

export type ReconEvaluationInput = {
  requester_channel: "STAFF" | "WORKER";
  period: Pick<WorkdayReconPeriod, "period_code" | "default_start_date" | "default_end_date">;
  policy: WorkdayReconPolicy | null;
  batch: ReconBatchContext | null;
  payroll_rows: readonly ReconPayrollRowInput[];
  bi_worker: ReconBiWorkerInput;
  compensation_amount_vnd?: number | null;
  daily_rate_vnd?: number | null;
};

export type ReconOutcomeCode =
  | "MATCHED_OK"
  | "UNDERPAID_PARTNER"
  | "OVERREPORTED_PAYROLL"
  | "IDENTITY_REVIEW_REQUIRED"
  | "BATCH_OR_FILE_BLOCKED"
  | "POLICY_THRESHOLD_NOT_MET"
  | "STALE_RECON_REQUIRED";

export type ReconRowComparison = {
  row_index: number;
  company_raw: string;
  worker_name_clean: string;
  match_tier: WorkdayMatchTier;
  resolved_worker_id: string | null;
  is_verified_for_worker: boolean;
  join_date: string | null;
  leave_date: string | null;
  prev_month_workdays: number;
  hc_workdays: number;
  cn_workdays: number;
  holiday_workdays: number;
  total_workdays: number;
  total_hours: number;
  note_raw: string;
  issue_codes: string[];
};

export type ReconPolicyCheckResult = {
  rule_code: string;
  label: string;
  metric: WorkdayPolicyMetricKey;
  operator: WorkdayPolicyOperator;
  threshold: number;
  actual_value: number;
  passed: boolean;
};

export type ReconEvaluationResult = {
  outcome_code: ReconOutcomeCode;
  recommended_decision: WorkdayItemDecision;
  scenario_codes: WorkdayScenarioCode[];
  requires_bod_approval: boolean;
  can_expose_payroll_to_worker: boolean;
  discrepancy_workdays: number;
  recommended_compensation_vnd: number;
  effective_window: {
    period_code: string;
    cutoff_start_day: number;
    carryover_prev_month_days: number;
    window_start: string;
    window_end: string;
    carryover_start: string | null;
    carryover_end: string | null;
  };
  bi_summary: {
    bi_current_workdays: number;
    bi_carryover_workdays: number;
    bi_effective_workdays: number;
    bi_hc_workdays: number;
    bi_cn_workdays: number;
    bi_holiday_workdays: number;
    attendance_dates_count: number;
  };
  payroll_aggregate: {
    row_count: number;
    verified_row_count: number;
    prev_month_workdays: number;
    hc_workdays: number;
    cn_workdays: number;
    holiday_workdays: number;
    total_workdays: number;
    total_hours: number;
  };
  row_comparisons: ReconRowComparison[];
  policy_checks: ReconPolicyCheckResult[];
  evidence_snapshot: Record<string, unknown>;
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function daysInMonthUtc(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function formatUtcIso(year: number, month1Based: number, day: number): string {
  const clampedDay = Math.max(1, Math.min(day, daysInMonthUtc(year, month1Based)));
  return `${year}-${String(month1Based).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
}

function shiftIsoDateDays(iso: string, deltaDays: number): string {
  const ms = Date.parse(`${iso}T00:00:00Z`) + deltaDays * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function absDaysDiff(a: string | null | undefined, b: string | null | undefined): number | null {
  if (!a || !b || !/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b)) {
    return null;
  }
  const ma = Date.parse(`${a}T00:00:00Z`);
  const mb = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(ma) || !Number.isFinite(mb)) return null;
  return Math.round(Math.abs(ma - mb) / 86_400_000);
}

function computeEffectiveWindow(
  period: ReconEvaluationInput["period"],
  cutoffStartDay: number,
  carryoverDays: number,
): {
  window_start: string;
  window_end: string;
  carryover_start: string | null;
  carryover_end: string | null;
} {
  const m = /^(\d{4})-(\d{2})$/.exec(period.period_code);
  let windowStart = period.default_start_date;
  let windowEnd = period.default_end_date;

  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    if (cutoffStartDay > 1) {
      const prevYear = month === 1 ? year - 1 : year;
      const prevMonth = month === 1 ? 12 : month - 1;
      windowStart = formatUtcIso(prevYear, prevMonth, cutoffStartDay);
      windowEnd = formatUtcIso(year, month, cutoffStartDay - 1);
    } else {
      windowStart = formatUtcIso(year, month, 1);
      windowEnd = formatUtcIso(year, month, daysInMonthUtc(year, month));
    }
  }

  if (carryoverDays > 0) {
    const carryoverEnd = shiftIsoDateDays(windowStart, -1);
    const carryoverStart = shiftIsoDateDays(carryoverEnd, -(carryoverDays - 1));
    return {
      window_start: windowStart,
      window_end: windowEnd,
      carryover_start: carryoverStart,
      carryover_end: carryoverEnd,
    };
  }

  return {
    window_start: windowStart,
    window_end: windowEnd,
    carryover_start: null,
    carryover_end: null,
  };
}

function evalOperator(actual: number, operator: WorkdayPolicyOperator, threshold: number): boolean {
  switch (operator) {
    case ">":
      return actual > threshold;
    case ">=":
      return actual >= threshold;
    case "<":
      return actual < threshold;
    case "<=":
      return actual <= threshold;
  }
}

function isRowVerifiedForWorker(row: ReconPayrollRowInput, workerId: string): boolean {
  if (row.has_cccd_name_mismatch) return false;
  return (
    row.resolved_worker_id === workerId &&
    (row.match_tier === "CONFIRMED_MANUAL" || row.match_tier === "AUTO_DETERMINISTIC")
  );
}

/**
 * Deterministic evaluator for all 32+ Workday Reconciliation scenario codes
 * (`FILE-01..08`, `ID-01..12`, `JOB-01..06`, `PAY-01..06`, `RULE-01..05`).
 */
export function evaluateWorkdayReconciliation(
  input: ReconEvaluationInput,
): ReconEvaluationResult {
  const scenarios = new Set<WorkdayScenarioCode>();
  const policy = input.policy;

  let cutoffStartDay = 1;
  let carryoverDays = 0;

  if (!policy) {
    scenarios.add("RULE-05");
  } else {
    cutoffStartDay = Math.max(1, Math.min(28, policy.cutoff_start_day || 1));
    carryoverDays = Math.max(0, Math.floor(policy.carryover_prev_month_days || 0));
    const outsideDates =
      input.period.default_end_date < policy.effective_from ||
      (policy.effective_to !== null && input.period.default_start_date > policy.effective_to);
    if (outsideDates || policy.project_id !== input.bi_worker.project_id) {
      scenarios.add("RULE-05");
    }
  }

  if (cutoffStartDay > 1) scenarios.add("RULE-01");
  if (carryoverDays > 0) scenarios.add("RULE-02");

  const win = computeEffectiveWindow(input.period, cutoffStartDay, carryoverDays);

  // Summarize BI attendance within [window_start, window_end] + carryover [carryover_start, carryover_end]
  let biCurrent = 0;
  let biCarryover = 0;
  let biHc = 0;
  let biCn = 0;
  let biHoliday = 0;
  let attendanceCount = 0;

  for (const rec of input.bi_worker.attendance_records ?? []) {
    if (rec.project_id && rec.project_id !== input.bi_worker.project_id) continue;
    const val = rec.workdays_value ?? 1;
    const inMain = rec.work_date >= win.window_start && rec.work_date <= win.window_end;
    const inCarryover =
      win.carryover_start !== null &&
      win.carryover_end !== null &&
      rec.work_date >= win.carryover_start &&
      rec.work_date <= win.carryover_end;

    if (!inMain && !inCarryover) continue;
    attendanceCount += 1;
    if (inMain) biCurrent += val;
    if (inCarryover) biCarryover += val;

    const kind = (rec.shift_kind ?? "HC").toUpperCase();
    if (kind === "CN") biCn += val;
    else if (kind === "HOLIDAY") biHoliday += val;
    else biHc += val;
  }

  biCurrent = round2(biCurrent);
  biCarryover = round2(biCarryover);
  const biEffective = round2(biCurrent + biCarryover);
  biHc = round2(biHc);
  biCn = round2(biCn);
  biHoliday = round2(biHoliday);

  // Batch & File checks
  const batch = input.batch;
  const hasPublishedBatch = Boolean(batch && batch.batch_id && batch.status === "PUBLISHED");
  if (!hasPublishedBatch) {
    scenarios.add("FILE-01");
  }
  if (batch?.file_error_code === "FILE-02") scenarios.add("FILE-02");
  if (batch?.file_error_code === "FILE-03") scenarios.add("FILE-03");
  if ((batch?.unmapped_company_count ?? 0) > 0 || (batch?.unmapped_recruiter_count ?? 0) > 0) {
    scenarios.add("FILE-04");
  }
  for (const flag of batch?.file_audit_flags ?? []) {
    scenarios.add(flag);
  }
  if (batch?.is_stale) {
    scenarios.add("PAY-06");
  }

  // Row-level evaluation (always preserving every row_index)
  const rowComparisons: ReconRowComparison[] = [];
  let sumPrev = 0;
  let sumHc = 0;
  let sumCn = 0;
  let sumHoliday = 0;
  let sumTotalWorkdays = 0;
  let sumTotalHours = 0;
  let verifiedRowCount = 0;
  let anyHoursMultiplierOrNoteFactor = false;

  for (const row of input.payroll_rows) {
    const issueCodes = (row.parse_issues ?? []).map((i) => i.code);
    for (const iss of row.parse_issues ?? []) {
      if (iss.code === "FORMULA_ERROR_CELL") scenarios.add("FILE-05");
      if (iss.code === "WORKDAY_SUM_MISMATCH") scenarios.add("FILE-06");
      if (
        iss.code === "HOURS_FORMULA_MULTIPLIER" ||
        iss.code === "HOURS_ANOMALY_OVER_450" ||
        iss.code === "ZERO_WORKDAY_NONZERO_HOURS"
      ) {
        scenarios.add("FILE-08");
        if (iss.code === "HOURS_FORMULA_MULTIPLIER") anyHoursMultiplierOrNoteFactor = true;
      }
      if (iss.code === "DATE_INVALID" || iss.code === "DATE_FORMAT_AMBIGUOUS") {
        scenarios.add("JOB-06");
      }
      if (iss.code === "DUPLICATE_NAME_IN_PROJECT_BATCH") {
        scenarios.add("ID-06");
      }
    }

    if (row.has_cccd_name_mismatch) {
      scenarios.add("ID-03");
    }
    const verified = isRowVerifiedForWorker(row, input.bi_worker.worker_id);
    if (verified) {
      verifiedRowCount += 1;
      scenarios.add("ID-01");
    } else if (row.match_tier === "AI_SUGGESTED") {
      scenarios.add("ID-12");
    } else if (row.match_tier === "AMBIGUOUS") {
      scenarios.add("ID-02");
    } else if (row.match_tier === "UNMATCHED") {
      scenarios.add("ID-04");
    }

    if (row.factory_worker_code_raw || row.team_leader_raw) {
      scenarios.add("ID-05");
    }
    if (row.duplicate_marker) {
      scenarios.add("ID-06");
    }
    if (row.disambiguated_by_recruiter) {
      scenarios.add("ID-07");
    }
    if (row.matched_via_temporary_loan || input.bi_worker.episode_type === "TEMPORARY_LOAN") {
      scenarios.add("ID-08");
    }
    if (
      row.recruiter_pool_code === "SYSTEM_POOL" ||
      (!row.resolved_recruiter_user_id && Boolean(row.recruiter_raw))
    ) {
      scenarios.add("ID-10");
    }

    // Employment timeline checks (JOB-01..03)
    const rowIsWorking = row.leave_date === null || row.is_currently_working === true;
    if (rowIsWorking && input.bi_worker.leave_date === null) {
      scenarios.add("JOB-01");
    }
    const joinDiff = absDaysDiff(row.join_date, input.bi_worker.join_date);
    if (joinDiff !== null && joinDiff > WORKDAY_JOIN_LEAVE_TOLERANCE_DAYS) {
      scenarios.add("JOB-02");
    }
    const leaveStateMismatch =
      (row.leave_date === null && input.bi_worker.leave_date !== null) ||
      (row.leave_date !== null && input.bi_worker.leave_date === null);
    const leaveDiff = absDaysDiff(row.leave_date, input.bi_worker.leave_date);
    if (
      leaveStateMismatch ||
      (leaveDiff !== null && leaveDiff > WORKDAY_JOIN_LEAVE_TOLERANCE_DAYS)
    ) {
      scenarios.add("JOB-03");
    }

    if (row.note_raw && /\bx\s*[234]\b|hệ số/i.test(row.note_raw)) {
      anyHoursMultiplierOrNoteFactor = true;
    }

    const rowPrev = row.prev_month_workdays ?? 0;
    const rowHc = row.hc_workdays ?? 0;
    const rowCn = row.cn_workdays ?? 0;
    const rowHol = row.holiday_workdays ?? 0;
    const rowTot = row.total_workdays ?? 0;
    const rowHrs = row.total_hours ?? 0;

    sumPrev += rowPrev;
    sumHc += rowHc;
    sumCn += rowCn;
    sumHoliday += rowHol;
    sumTotalWorkdays += rowTot;
    sumTotalHours += rowHrs;

    rowComparisons.push({
      row_index: row.row_index,
      company_raw: row.company_raw,
      worker_name_clean: row.worker_name_clean,
      match_tier: row.match_tier,
      resolved_worker_id: row.resolved_worker_id,
      is_verified_for_worker: verified,
      join_date: row.join_date,
      leave_date: row.leave_date,
      prev_month_workdays: round2(rowPrev),
      hc_workdays: round2(rowHc),
      cn_workdays: round2(rowCn),
      holiday_workdays: round2(rowHol),
      total_workdays: round2(rowTot),
      total_hours: round2(rowHrs),
      note_raw: row.note_raw ?? "",
      issue_codes: issueCodes,
    });
  }

  sumPrev = round2(sumPrev);
  sumHc = round2(sumHc);
  sumCn = round2(sumCn);
  sumHoliday = round2(sumHoliday);
  sumTotalWorkdays = round2(sumTotalWorkdays);
  sumTotalHours = round2(sumTotalHours);

  if (
    input.payroll_rows.length > 1 ||
    (input.bi_worker.episode_count_in_period ?? 1) > 1
  ) {
    scenarios.add("ID-09");
  }
  if (input.payroll_rows.length > 1) {
    scenarios.add("PAY-03");
  }
  if (input.payroll_rows.length === 0 && hasPublishedBatch) {
    scenarios.add("ID-04");
  }
  if (input.bi_worker.episode_type === "TEMPORARY_LOAN") {
    scenarios.add("ID-08");
  }

  const canExposePayrollToWorker =
    input.requester_channel === "STAFF" ||
    (input.payroll_rows.length > 0 && verifiedRowCount === input.payroll_rows.length);

  if (input.requester_channel === "WORKER" && !canExposePayrollToWorker) {
    scenarios.add("ID-11");
  }

  // Weekend / Holiday / Conversion rule (RULE-04)
  if (
    anyHoursMultiplierOrNoteFactor ||
    Math.abs(biCn - sumCn) > 0.01 ||
    Math.abs(biHoliday - sumHoliday) > 0.01
  ) {
    scenarios.add("RULE-04");
  }

  // Policy threshold evaluation (RULE-03)
  const metricValues: Record<WorkdayPolicyMetricKey, number> = {
    total_workdays: biEffective,
    hc_workdays: biHc,
    cn_workdays: biCn,
    holiday_workdays: biHoliday,
    prev_month_workdays: biCarryover,
    total_hours: sumTotalHours,
  };

  const policyChecks: ReconPolicyCheckResult[] = [];
  let allRequiredRulesPassed = true;
  if (policy && policy.rules.length > 0) {
    scenarios.add("RULE-03");
    for (const rule of policy.rules) {
      const actual = metricValues[rule.metric];
      const passed = evalOperator(actual, rule.operator, rule.threshold);
      if (!passed && rule.required !== false) {
        allRequiredRulesPassed = false;
      }
      policyChecks.push({
        rule_code: rule.rule_code,
        label: rule.label,
        metric: rule.metric,
        operator: rule.operator,
        threshold: rule.threshold,
        actual_value: actual,
        passed,
      });
    }
  }

  const discrepancyWorkdays = round2(biEffective - sumTotalWorkdays);

  if (input.payroll_rows.length > 0) {
    if (discrepancyWorkdays > 0.01) {
      scenarios.add("JOB-04");
      scenarios.add("PAY-02");
    } else if (discrepancyWorkdays < -0.01) {
      scenarios.add("JOB-05");
    } else {
      scenarios.add("PAY-01");
    }
  } else if (hasPublishedBatch && biEffective > 0) {
    scenarios.add("JOB-04");
    scenarios.add("PAY-02");
  }

  const effectiveDailyRate = input.daily_rate_vnd ?? policy?.daily_standard_rate_vnd ?? 0;
  let recommendedCompensationVnd = 0;
  if (input.compensation_amount_vnd !== undefined && input.compensation_amount_vnd !== null) {
    recommendedCompensationVnd = Math.max(0, Math.round(input.compensation_amount_vnd));
  } else if (
    scenarios.has("PAY-02") &&
    allRequiredRulesPassed &&
    effectiveDailyRate > 0 &&
    discrepancyWorkdays > 0
  ) {
    recommendedCompensationVnd = Math.round(discrepancyWorkdays * effectiveDailyRate);
  }

  const requiresBodApproval = recommendedCompensationVnd > 0;
  scenarios.add(requiresBodApproval ? "PAY-04" : "PAY-05");

  let outcomeCode: ReconOutcomeCode = "MATCHED_OK";
  let recommendedDecision: WorkdayItemDecision = "REJECT";

  if (batch?.is_stale) {
    outcomeCode = "STALE_RECON_REQUIRED";
    recommendedDecision = "NEED_INFO";
  } else if (
    scenarios.has("FILE-01") ||
    scenarios.has("FILE-02") ||
    scenarios.has("FILE-03")
  ) {
    outcomeCode = "BATCH_OR_FILE_BLOCKED";
    recommendedDecision = "NEED_INFO";
  } else if (
    input.payroll_rows.length > 0 &&
    verifiedRowCount === 0 &&
    (scenarios.has("ID-02") || scenarios.has("ID-03") || scenarios.has("ID-12"))
  ) {
    outcomeCode = "IDENTITY_REVIEW_REQUIRED";
    recommendedDecision = "NEED_INFO";
  } else if (!allRequiredRulesPassed) {
    outcomeCode = "POLICY_THRESHOLD_NOT_MET";
    recommendedDecision = "REJECT";
  } else if (discrepancyWorkdays > 0.01) {
    outcomeCode = "UNDERPAID_PARTNER";
    recommendedDecision = recommendedCompensationVnd > 0 ? "COMPENSATE" : "FORWARD_PARTNER";
  } else if (discrepancyWorkdays < -0.01) {
    outcomeCode = "OVERREPORTED_PAYROLL";
    recommendedDecision = "NEED_INFO";
  }

  const sortedScenarios = Array.from(scenarios).sort();
  const effectiveWindow = {
    period_code: input.period.period_code,
    cutoff_start_day: cutoffStartDay,
    carryover_prev_month_days: carryoverDays,
    window_start: win.window_start,
    window_end: win.window_end,
    carryover_start: win.carryover_start,
    carryover_end: win.carryover_end,
  };
  const biSummary = {
    bi_current_workdays: biCurrent,
    bi_carryover_workdays: biCarryover,
    bi_effective_workdays: biEffective,
    bi_hc_workdays: biHc,
    bi_cn_workdays: biCn,
    bi_holiday_workdays: biHoliday,
    attendance_dates_count: attendanceCount,
  };
  const payrollAggregate = {
    row_count: input.payroll_rows.length,
    verified_row_count: verifiedRowCount,
    prev_month_workdays: sumPrev,
    hc_workdays: sumHc,
    cn_workdays: sumCn,
    holiday_workdays: sumHoliday,
    total_workdays: sumTotalWorkdays,
    total_hours: sumTotalHours,
  };

  return {
    outcome_code: outcomeCode,
    recommended_decision: recommendedDecision,
    scenario_codes: sortedScenarios,
    requires_bod_approval: requiresBodApproval,
    can_expose_payroll_to_worker: canExposePayrollToWorker,
    discrepancy_workdays: discrepancyWorkdays,
    recommended_compensation_vnd: recommendedCompensationVnd,
    effective_window: effectiveWindow,
    bi_summary: biSummary,
    payroll_aggregate: payrollAggregate,
    row_comparisons: rowComparisons,
    policy_checks: policyChecks,
    evidence_snapshot: {
      period_code: input.period.period_code,
      policy_id: policy?.policy_id ?? null,
      policy_version: policy?.version ?? null,
      batch_id: batch?.batch_id ?? null,
      batch_revision: batch?.revision ?? null,
      effective_window: effectiveWindow,
      bi_summary: biSummary,
      payroll_aggregate: payrollAggregate,
      scenario_codes: sortedScenarios,
      outcome_code: outcomeCode,
      discrepancy_workdays: discrepancyWorkdays,
    },
  };
}

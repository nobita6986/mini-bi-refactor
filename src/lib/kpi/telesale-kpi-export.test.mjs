import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";

import { handleExportTelesaleKpiExcel } from "./telesale-kpi-api.ts";
import {
  buildTelesaleKpiExcelBuffer,
  telesaleKpiExportFilename,
} from "./telesale-kpi-export.ts";

const ACTOR_SUB = "11111111-1111-4111-8111-111111111111";
const ACTOR_UID = "22222222-2222-4222-8222-222222222222";

function makeDashboardFixture(overrides = {}) {
  return {
    period_month: "2026-12-01",
    as_of_date: "2026-12-16",
    access: {
      app_user_id: ACTOR_UID,
      can_access: true,
      is_telesale: false,
      can_view_all: true,
      can_manage_kpi: true,
      can_admin_policy: true,
    },
    policy: {
      version: 1,
      is_active: true,
      rollout_stage: "SHADOW_TRIAL",
      lead_handling_mode: "PROPORTIONAL",
      labor_tier_calc_mode: "FLAT_ALL",
      interview_confirm_deadline_vn: "21:00:00",
      attendance_checkin_deadline_vn: "07:45:00",
      attendance_checkout_min_vn: "16:45:00",
      default_min_workdays_for_kpi: 10,
      standard_monthly_workdays: 26,
      discipline_penalty_per_incident: 5,
      weights_json: {
        lead_handling: 30,
        conversion_rate: 30,
        interview_confirm: 5,
        post_hire_d1: 10,
        post_hire_10d: 15,
        discipline: 10,
      },
      conversion_rate_tiers_json: [],
      daily_hire_bonus_tiers_json: [],
      labor_commission_tiers_json: [],
      work_kpi_grade_tiers_json: [],
      base_salary_tiers_json: [],
      thirteenth_month_tiers_json: [],
      allowance_defaults_json: {},
    },
    monthly_snapshots: [
      {
        snapshot_id: "33333333-3333-4333-8333-333333333331",
        app_user_id: "33333333-3333-4333-8333-333333333332",
        display_name: "=CMD|'/c calc'!A0",
        employee_code: "+HRP0056",
        period_month: "2026-12-01",
        policy_version: 1,
        rollout_stage: "SHADOW_TRIAL",
        status: "OPEN",
        labor_kpi_source: "ESTIMATED_ON_DAYS",
        working_days_elapsed: 14,
        month_assigned_leads: 20,
        month_handled_leads: 19,
        month_hired_count: 14,
        month_conversion_rate: 0.7,
        score_lead_handling: 28.5,
        score_conversion_rate: 30,
        score_interview_confirm: 5,
        score_post_hire_d1: 10,
        score_post_hire_10d: 15,
        score_discipline: 10,
        daily_bonus_points_sum: 5,
        daily_bonus_vnd_sum: 300000,
        manual_score_delta_sum: 0,
        final_work_kpi_score: 103.5,
        work_kpi_grade: "EXCELLENT",
        work_kpi_grade_label: "Xuất sắc",
        can_raise_salary: true,
        work_kpi_monthly_bonus_vnd: 1500000,
        estimated_eligible_workers: 14,
        payroll_eligible_workers: null,
        effective_eligible_workers: 14,
        labor_commission_tier: 1,
        labor_commission_rate_vnd: 150000,
        labor_commission_bonus_vnd: 2100000,
        actual_workdays: 14,
        paid_leave_days: 0,
        full_attendance_eligible: true,
        salary_level: 1,
        base_salary_full_vnd: 6000000,
        base_salary_prorated_vnd: 3230769,
        attendance_bonus_vnd: 400000,
        transport_allowance_vnd: 269231,
        housing_allowance_vnd: 161538,
        meal_allowance_vnd: 490000,
        seniority_years: 0,
        seniority_allowance_vnd: 0,
        bonus_forfeited: false,
        total_bonus_vnd: 3900000,
        total_estimated_income_vnd: 8451538,
        next_tier_workers_needed: 7,
        next_tier_rate_vnd: 200000,
      },
    ],
    daily_snapshots: [
      {
        snapshot_id: "44444444-4444-4444-8444-444444444441",
        app_user_id: "33333333-3333-4333-8333-333333333332",
        business_date: "2026-12-15",
        period_month: "2026-12-01",
        policy_version: 1,
        is_working_day: true,
        assigned_leads_count: 5,
        handled_leads_count: 5,
        score_lead_handling: 30,
        mtd_leads_count: 20,
        mtd_hired_count: 14,
        mtd_conversion_rate: 0.7,
        score_conversion_rate: 30,
        interview_confirmed_on_time: true,
        score_interview_confirm: 5,
        d1_tasks_due: 2,
        d1_tasks_completed_on_time: 2,
        score_post_hire_d1: 10,
        d10_tasks_due: 3,
        d10_tasks_completed_on_time: 3,
        score_post_hire_10d: 15,
        late_arrival_flag: false,
        early_leave_flag: false,
        report_missed_or_late_flag: false,
        manual_discipline_penalty: 0,
        score_discipline: 10,
        daily_hires_count: 11,
        daily_bonus_points: 5,
        daily_bonus_vnd: 300000,
        manual_score_delta: 0,
        total_score: 105,
        breakdown_json: {
          first_punch_vn: "07:25",
          last_punch_vn: "17:02",
        },
      },
    ],
    adjustments: [
      {
        adjustment_id: "55555555-5555-4555-8555-555555555551",
        app_user_id: "33333333-3333-4333-8333-333333333332",
        target_name: "=CMD|'/c calc'!A0",
        period_month: "2026-12-01",
        business_date: "2026-12-15",
        adjustment_kind: "MANUAL_SCORE_DELTA",
        points_delta: 2,
        violation_clause: null,
        reason: "@HYPERLINK(\"http://evil\")",
        reference_code: "-BB-01",
        created_by_app_user_id: ACTOR_UID,
        created_by_name: "Quản trị",
        created_at: "2026-12-15T10:00:00Z",
      },
    ],
    ...overrides,
  };
}

function makeQuarterlyFixture() {
  return {
    year: 2026,
    quarter: 4,
    policy_version: 1,
    items: [
      {
        app_user_id: "33333333-3333-4333-8333-333333333332",
        display_name: "Dương Văn Thông",
        employee_code: "HRP0056",
        joined_on: "2026-01-19",
        current_salary_level: 1,
        current_base_salary_vnd: 6000000,
        quarterly: {
          year: 2026,
          quarter: 4,
          months_evaluated: 3,
          avg_work_kpi_score: 96,
          avg_eligible_workers: 55,
          grade: "EXCELLENT",
          grade_label: "Xuất sắc",
          bonus_forfeited: false,
          quarterly_work_kpi_bonus_vnd: 5000000,
          lcb_raw_level: 3,
          lcb_recommended_level: 3,
          lcb_recommended_salary_vnd: 8000000,
          lcb_stepped_down_due_to_low_kpi: false,
        },
        annual: {
          year: 2026,
          months_evaluated: 6,
          avg_work_kpi_score: 95,
          avg_eligible_workers: 85,
          grade: "EXCELLENT",
          grade_label: "Xuất sắc",
          bonus_forfeited: false,
          annual_work_kpi_bonus_vnd: 10000000,
          months_worked_in_year: 6,
          n_factor: 0.5,
          t13_raw_level: 3,
          t13_effective_level: 3,
          t13_level_label: "Đạt Xuất sắc",
          t13_k_multiplier: 1.5,
          t13_stepped_down_due_to_low_kpi: false,
          thirteenth_month_bonus_vnd: 4500000,
        },
      },
    ],
  };
}

test("telesaleKpiExportFilename sanitizes month and optional employee code", () => {
  assert.equal(telesaleKpiExportFilename("2026-12-01"), "kpi-telesale-2026-12.xlsx");
  assert.equal(
    telesaleKpiExportFilename("2026-12-01", "HRP0056"),
    "kpi-telesale-2026-12-HRP0056.xlsx",
  );
  assert.equal(
    telesaleKpiExportFilename("2026-12-01", "../evil\r\n"),
    "kpi-telesale-2026-12-_evil.xlsx",
  );
});

test("buildTelesaleKpiExcelBuffer builds 4 readable sheets and neutralizes spreadsheet formula injection", async () => {
  const bytes = await buildTelesaleKpiExcelBuffer({
    dashboard: makeDashboardFixture(),
    quarterlyAnnual: makeQuarterlyFixture(),
  });
  assert.ok(bytes.byteLength > 2000);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);

  assert.deepEqual(
    wb.worksheets.map((w) => w.name),
    ["Tong_Hop_KPI_Thang", "Chi_Tiet_Ngay", "Quy_Va_Luong_T13", "Dieu_Chinh_Va_Ky_Luat"],
  );

  const s1 = wb.getWorksheet("Tong_Hop_KPI_Thang");
  assert.ok(s1);
  // Row 5 is first data row (rows 1..4 are title/meta/blank/headers)
  assert.equal(s1.getRow(5).getCell(1).value, "'+HRP0056");
  assert.equal(s1.getRow(5).getCell(2).value, "'=CMD|'/c calc'!A0");
  assert.equal(s1.getRow(5).getCell(2).numFmt, "@");
  assert.equal(s1.getRow(5).getCell(32).value, 8451538);

  const s3 = wb.getWorksheet("Quy_Va_Luong_T13");
  assert.ok(s3);
  assert.equal(s3.getRow(2).getCell(23).value, 4500000);

  const s4 = wb.getWorksheet("Dieu_Chinh_Va_Ky_Luat");
  assert.ok(s4);
  assert.equal(s4.getRow(2).getCell(1).value, "'=CMD|'/c calc'!A0");
  assert.equal(s4.getRow(2).getCell(6).value, "'@HYPERLINK(\"http://evil\")");
  assert.equal(s4.getRow(2).getCell(7).value, "'-BB-01");
});

test("handleExportTelesaleKpiExcel enforces auth, headers, and emits private no-store XLSX response", async () => {
  const authedSession = async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: ACTOR_SUB,
        app_user_id: ACTOR_UID,
        enabled: true,
      },
    },
  });

  const repo = {
    getMonthlyDashboard: async () => ({ ok: true, data: makeDashboardFixture() }),
    getQuarterlyAndAnnual: async () => ({ ok: true, data: makeQuarterlyFixture() }),
  };

  // Feature disabled -> 503
  const disabledRes = await handleExportTelesaleKpiExcel(
    new Request("https://bi.hrpartner.vn/api/kpi/telesale/export?period_month=2026-12"),
    "false",
    { resolveSession: authedSession, repository: repo },
  );
  assert.equal(disabledRes.status, 503);

  // Spoofed authority header -> 400
  const spoofedRes = await handleExportTelesaleKpiExcel(
    new Request("https://bi.hrpartner.vn/api/kpi/telesale/export?period_month=2026-12", {
      headers: { "x-app-user-id": ACTOR_UID },
    }),
    "true",
    { resolveSession: authedSession, repository: repo },
  );
  assert.equal(spoofedRes.status, 400);

  // Forbidden user -> 403
  const forbiddenRes = await handleExportTelesaleKpiExcel(
    new Request("https://bi.hrpartner.vn/api/kpi/telesale/export?period_month=2026-12"),
    "true",
    {
      resolveSession: authedSession,
      repository: {
        getMonthlyDashboard: async () => ({ ok: false, code: "KPI_FORBIDDEN" }),
      },
    },
  );
  assert.equal(forbiddenRes.status, 403);

  // Authorized download -> 200 XLSX with strict security headers
  const okRes = await handleExportTelesaleKpiExcel(
    new Request("https://bi.hrpartner.vn/api/kpi/telesale/export?period_month=2026-12"),
    "true",
    { resolveSession: authedSession, repository: repo },
  );
  assert.equal(okRes.status, 200);
  assert.equal(
    okRes.headers.get("content-type"),
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  assert.equal(okRes.headers.get("cache-control"), "private, no-store");
  assert.equal(okRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(okRes.headers.get("referrer-policy"), "no-referrer");
  assert.equal(
    okRes.headers.get("content-disposition"),
    'attachment; filename="kpi-telesale-2026-12.xlsx"',
  );
  const body = new Uint8Array(await okRes.arrayBuffer());
  assert.ok(body.byteLength > 2000);
});

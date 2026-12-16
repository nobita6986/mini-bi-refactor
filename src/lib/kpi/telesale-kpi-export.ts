import ExcelJS from "exceljs";
import {
  buildStandardXlsxDownloadHeaders,
  neutralizeSpreadsheetCell,
} from "../export/spreadsheet-security.ts";
import { formatVnDateOrEmpty } from "../vn-date-format.ts";
import {
  getAdjustmentKindMeta,
  getLaborSourceMeta,
  getRolloutStageMeta,
  getSnapshotStatusMeta,
  getViolationClauseLabel,
  toNumber,
  type TelesaleKpiMonthlyDashboardPayload,
  type TelesaleKpiQuarterlyAnnualPayload,
} from "./telesale-kpi-types.ts";

const ISO_MONTH_RE = /^\d{4}-\d{2}/;

export function telesaleKpiExportFilename(
  periodMonth: string,
  employeeCode?: string | null,
): string {
  const safeMonth = ISO_MONTH_RE.test(periodMonth)
    ? periodMonth.slice(0, 7)
    : new Date().toISOString().slice(0, 7);
  const safeEmp =
    typeof employeeCode === "string" && employeeCode.trim().length > 0
      ? `-${employeeCode.trim().replace(/[^a-zA-Z0-9_-]+/g, "_")}`
      : "";
  return `kpi-telesale-${safeMonth}${safeEmp}.xlsx`;
}

function styleHeaderRow(row: ExcelJS.Row, colCount: number): void {
  row.font = { bold: true, size: 10, color: { argb: "FF0F172A" } };
  row.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  row.height = 28;
  for (let i = 1; i <= colCount; i += 1) {
    const cell = row.getCell(i);
    cell.numFmt = "@";
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFE2E8F0" },
    };
    cell.border = {
      top: { style: "thin", color: { argb: "FFCBD5E1" } },
      bottom: { style: "thin", color: { argb: "FF94A3B8" } },
      left: { style: "thin", color: { argb: "FFCBD5E1" } },
      right: { style: "thin", color: { argb: "FFCBD5E1" } },
    };
  }
}

function forceTextCells(row: ExcelJS.Row, indices: readonly number[]): void {
  for (const idx of indices) {
    row.getCell(idx).numFmt = "@";
  }
}

export async function buildTelesaleKpiExcelBuffer(input: {
  dashboard: TelesaleKpiMonthlyDashboardPayload;
  quarterlyAnnual?: TelesaleKpiQuarterlyAnnualPayload | null;
}): Promise<Uint8Array> {
  const { dashboard, quarterlyAnnual } = input;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "HRPartner BI";
  workbook.created = new Date();

  const userMetaById = new Map<string, { display_name: string; employee_code: string }>();
  for (const snap of dashboard.monthly_snapshots ?? []) {
    userMetaById.set(snap.app_user_id, {
      display_name: snap.display_name || snap.app_user_id,
      employee_code: snap.employee_code || "",
    });
  }

  // =========================================================================
  // Sheet 1: Tong_Hop_KPI_Thang (Matches KPI Sale 2026 monthly payout layout)
  // =========================================================================
  const s1 = workbook.addWorksheet("Tong_Hop_KPI_Thang", {
    views: [{ state: "frozen", ySplit: 4 }],
  });
  const stageMeta = getRolloutStageMeta(dashboard.policy?.rollout_stage ?? "SHADOW_TRIAL");
  const periodLabel = dashboard.period_month.slice(0, 7);

  const titleRow = s1.addRow([
    neutralizeSpreadsheetCell(
      `BẢNG ĐÁNH GIÁ KPI & THU NHẬP NHÂN VIÊN TELESALE — THÁNG ${periodLabel}`,
    ),
  ]);
  titleRow.font = { bold: true, size: 13, color: { argb: "FF0F172A" } };
  s1.mergeCells(1, 1, 1, 32);

  const metaRow = s1.addRow([
    neutralizeSpreadsheetCell(
      `Giai đoạn: ${stageMeta.stepBadge} (${stageMeta.label}) | Quy chế: v${dashboard.policy?.version ?? 1} | Tính đến ngày: ${formatVnDateOrEmpty(dashboard.as_of_date)}`,
    ),
  ]);
  metaRow.font = { italic: true, size: 10, color: { argb: "FF475569" } };
  s1.mergeCells(2, 1, 2, 32);
  s1.addRow([]);

  const s1Headers = [
    "Mã NV",
    "Họ và tên",
    "Trạng thái kỳ",
    "Nguồn KPI LĐ",
    "Lead gán",
    "Lead đã xử lý",
    "NLĐ tuyển mới",
    "Tỷ lệ chuyển đổi",
    "1. Xử lý Lead (30đ)",
    "2. Tỷ lệ CĐ (30đ)",
    "3. XN lịch PV 21h (5đ)",
    "4. CS sau nhận việc D+1 (10đ)",
    "5. CS giữ chân 10 ngày (15đ)",
    "6. Kỷ luật & Báo cáo (10đ)",
    "Điểm thưởng ngày",
    "Điều chỉnh tay",
    "Tổng điểm KPI CV",
    "Xếp loại KPI CV",
    "Đủ ĐK tăng LCB",
    "LĐ đạt công KPI",
    "Mốc hoa hồng",
    "Đơn giá/LĐ (đ)",
    "Hoa hồng KPI LĐ (đ)",
    "Thưởng KPI CV tháng (đ)",
    "Thưởng nóng ngày (đ)",
    "Cắt thưởng vi phạm",
    "Bậc LCB",
    "LCB thực hưởng (đ)",
    "Chuyên cần (đ)",
    "Tổng phụ cấp + Thâm niên (đ)",
    "Tổng thưởng (đ)",
    "Tổng thu nhập dự tính (đ)",
  ];
  const s1HeaderRow = s1.addRow(s1Headers);
  styleHeaderRow(s1HeaderRow, s1Headers.length);

  const s1Widths = [
    12, 24, 18, 22, 10, 12, 12, 14, 14, 14, 14, 16, 16, 16, 14, 14, 16, 14, 14, 14, 12, 15,
    18, 18, 16, 16, 10, 18, 15, 22, 18, 22,
  ];
  s1Widths.forEach((width, idx) => {
    s1.getColumn(idx + 1).width = width;
  });

  for (const snap of dashboard.monthly_snapshots ?? []) {
    const allowancesTotal =
      toNumber(snap.transport_allowance_vnd) +
      toNumber(snap.housing_allowance_vnd) +
      toNumber(snap.meal_allowance_vnd) +
      toNumber(snap.seniority_allowance_vnd);
    const row = s1.addRow([
      neutralizeSpreadsheetCell(snap.employee_code ?? ""),
      neutralizeSpreadsheetCell(snap.display_name ?? snap.app_user_id),
      neutralizeSpreadsheetCell(getSnapshotStatusMeta(snap.status).label),
      neutralizeSpreadsheetCell(getLaborSourceMeta(snap.labor_kpi_source).shortLabel),
      toNumber(snap.month_assigned_leads),
      toNumber(snap.month_handled_leads),
      toNumber(snap.month_hired_count),
      toNumber(snap.month_conversion_rate),
      toNumber(snap.score_lead_handling),
      toNumber(snap.score_conversion_rate),
      toNumber(snap.score_interview_confirm),
      toNumber(snap.score_post_hire_d1),
      toNumber(snap.score_post_hire_10d),
      toNumber(snap.score_discipline),
      toNumber(snap.daily_bonus_points_sum),
      toNumber(snap.manual_score_delta_sum),
      toNumber(snap.final_work_kpi_score),
      neutralizeSpreadsheetCell(snap.work_kpi_grade_label || snap.work_kpi_grade),
      neutralizeSpreadsheetCell(snap.can_raise_salary ? "Có" : "Không"),
      toNumber(snap.effective_eligible_workers),
      toNumber(snap.labor_commission_tier),
      toNumber(snap.labor_commission_rate_vnd),
      toNumber(snap.labor_commission_bonus_vnd),
      toNumber(snap.work_kpi_monthly_bonus_vnd),
      toNumber(snap.daily_bonus_vnd_sum),
      neutralizeSpreadsheetCell(snap.bonus_forfeited ? "BỊ CẮT THƯỞNG" : "Không"),
      toNumber(snap.salary_level),
      toNumber(snap.base_salary_prorated_vnd),
      toNumber(snap.attendance_bonus_vnd),
      allowancesTotal,
      toNumber(snap.total_bonus_vnd),
      toNumber(snap.total_estimated_income_vnd),
    ]);
    forceTextCells(row, [1, 2, 3, 4, 18, 19, 26]);
    row.getCell(8).numFmt = "0.0%";
    for (const c of [9, 10, 11, 12, 13, 14, 15, 16, 17]) {
      row.getCell(c).numFmt = "0.00";
    }
    for (const c of [22, 23, 24, 25, 28, 29, 30, 31, 32]) {
      row.getCell(c).numFmt = "#,##0";
    }
  }

  // =========================================================================
  // Sheet 2: Chi_Tiet_Ngay
  // =========================================================================
  const s2 = workbook.addWorksheet("Chi_Tiet_Ngay", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  const s2Headers = [
    "Mã NV",
    "Họ và tên",
    "Ngày",
    "Ngày làm việc",
    "Lead gán",
    "Lead đã xử lý",
    "Điểm Lead (30đ)",
    "Tỷ lệ CĐ MTD",
    "Điểm CĐ (30đ)",
    "XN PV <=21h",
    "Điểm PV (5đ)",
    "CS D+1 (Đúng/Tổng)",
    "Điểm D+1 (10đ)",
    "CS D+3/7/10 (Đúng/Tổng)",
    "Điểm 10N (15đ)",
    "Giờ vào",
    "Giờ ra",
    "Đi muộn",
    "Về sớm",
    "Thiếu/Muộn BC",
    "Điểm Kỷ luật (10đ)",
    "Tuyển mới ngày",
    "Thưởng nóng (đ)",
    "Điểm cộng ngày",
    "Tổng điểm ngày",
  ];
  const s2HeaderRow = s2.addRow(s2Headers);
  styleHeaderRow(s2HeaderRow, s2Headers.length);
  s2.columns.forEach((col, i) => {
    col.width = i === 1 ? 24 : i === 2 ? 14 : 14;
  });

  for (const d of dashboard.daily_snapshots ?? []) {
    const meta = userMetaById.get(d.app_user_id);
    const row = s2.addRow([
      neutralizeSpreadsheetCell(meta?.employee_code ?? ""),
      neutralizeSpreadsheetCell(meta?.display_name ?? d.app_user_id),
      neutralizeSpreadsheetCell(formatVnDateOrEmpty(d.business_date)),
      neutralizeSpreadsheetCell(d.is_working_day ? "Có" : "Nghỉ"),
      toNumber(d.assigned_leads_count),
      toNumber(d.handled_leads_count),
      toNumber(d.score_lead_handling),
      toNumber(d.mtd_conversion_rate),
      toNumber(d.score_conversion_rate),
      neutralizeSpreadsheetCell(d.interview_confirmed_on_time ? "Đúng hạn" : "Chưa/Muộn"),
      toNumber(d.score_interview_confirm),
      neutralizeSpreadsheetCell(`${toNumber(d.d1_tasks_completed_on_time)}/${toNumber(d.d1_tasks_due)}`),
      toNumber(d.score_post_hire_d1),
      neutralizeSpreadsheetCell(`${toNumber(d.d10_tasks_completed_on_time)}/${toNumber(d.d10_tasks_due)}`),
      toNumber(d.score_post_hire_10d),
      neutralizeSpreadsheetCell(d.breakdown_json?.first_punch_vn ?? "—"),
      neutralizeSpreadsheetCell(d.breakdown_json?.last_punch_vn ?? "—"),
      neutralizeSpreadsheetCell(d.late_arrival_flag ? "Có" : "Không"),
      neutralizeSpreadsheetCell(d.early_leave_flag ? "Có" : "Không"),
      neutralizeSpreadsheetCell(d.report_missed_or_late_flag ? "Có" : "Không"),
      toNumber(d.score_discipline),
      toNumber(d.daily_hires_count),
      toNumber(d.daily_bonus_vnd),
      toNumber(d.daily_bonus_points),
      toNumber(d.total_score),
    ]);
    forceTextCells(row, [1, 2, 3, 4, 10, 12, 14, 16, 17, 18, 19, 20]);
    row.getCell(8).numFmt = "0.0%";
    for (const c of [7, 9, 11, 13, 15, 21, 24, 25]) {
      row.getCell(c).numFmt = "0.00";
    }
    row.getCell(23).numFmt = "#,##0";
  }

  // =========================================================================
  // Sheet 3: Quy_Va_Luong_T13
  // =========================================================================
  const s3 = workbook.addWorksheet("Quy_Va_Luong_T13", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  const s3Headers = [
    "Mã NV",
    "Họ và tên",
    "Ngày vào làm",
    "Bậc LCB hiện tại",
    "LCB hiện tại (đ)",
    "Quý",
    "Điểm KPI TB Quý",
    "LĐ KPI TB Quý",
    "Xếp loại Quý",
    "Thưởng KPI Quý (đ)",
    "Bậc LCB đề xuất (3T)",
    "LCB đề xuất (đ)",
    "Giảm bậc LCB (<85đ)",
    "Năm",
    "Điểm KPI TB Năm",
    "LĐ KPI TB Năm",
    "Thưởng KPI Năm (đ)",
    "Số tháng LV (N×12)",
    "Hệ số N",
    "Mức T13 hiệu lực",
    "Hệ số K (T13)",
    "Giảm bậc T13 (<85đ)",
    "Lương Tháng 13 dự tính (đ)",
  ];
  const s3HeaderRow = s3.addRow(s3Headers);
  styleHeaderRow(s3HeaderRow, s3Headers.length);
  s3.columns.forEach((col, i) => {
    col.width = i === 1 ? 24 : 16;
  });

  for (const item of quarterlyAnnual?.items ?? []) {
    const row = s3.addRow([
      neutralizeSpreadsheetCell(item.employee_code ?? ""),
      neutralizeSpreadsheetCell(item.display_name),
      neutralizeSpreadsheetCell(formatVnDateOrEmpty(item.joined_on)),
      toNumber(item.current_salary_level),
      toNumber(item.current_base_salary_vnd),
      neutralizeSpreadsheetCell(`Q${item.quarterly.quarter}/${item.quarterly.year}`),
      toNumber(item.quarterly.avg_work_kpi_score),
      toNumber(item.quarterly.avg_eligible_workers),
      neutralizeSpreadsheetCell(item.quarterly.grade_label),
      toNumber(item.quarterly.quarterly_work_kpi_bonus_vnd),
      toNumber(item.quarterly.lcb_recommended_level),
      toNumber(item.quarterly.lcb_recommended_salary_vnd),
      neutralizeSpreadsheetCell(item.quarterly.lcb_stepped_down_due_to_low_kpi ? "Có (-1 bậc)" : "Không"),
      toNumber(item.annual.year),
      toNumber(item.annual.avg_work_kpi_score),
      toNumber(item.annual.avg_eligible_workers),
      toNumber(item.annual.annual_work_kpi_bonus_vnd),
      toNumber(item.annual.months_worked_in_year),
      toNumber(item.annual.n_factor),
      neutralizeSpreadsheetCell(item.annual.t13_level_label),
      toNumber(item.annual.t13_k_multiplier),
      neutralizeSpreadsheetCell(item.annual.t13_stepped_down_due_to_low_kpi ? "Có (-1 bậc)" : "Không"),
      toNumber(item.annual.thirteenth_month_bonus_vnd),
    ]);
    forceTextCells(row, [1, 2, 3, 6, 9, 13, 20, 22]);
    for (const c of [5, 10, 12, 17, 23]) {
      row.getCell(c).numFmt = "#,##0";
    }
    for (const c of [7, 8, 15, 16]) {
      row.getCell(c).numFmt = "0.00";
    }
    row.getCell(19).numFmt = "0.0000";
    row.getCell(21).numFmt = "0%";
  }

  // =========================================================================
  // Sheet 4: Dieu_Chinh_Va_Ky_Luat
  // =========================================================================
  const s4 = workbook.addWorksheet("Dieu_Chinh_Va_Ky_Luat", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  const s4Headers = [
    "Nhân sự",
    "Ngày áp dụng",
    "Loại điều chỉnh",
    "Điểm cộng/trừ",
    "Điều khoản vi phạm",
    "Lý do minh bạch",
    "Mã biên bản",
    "Người ghi nhận",
    "Thời gian ghi nhận",
  ];
  const s4HeaderRow = s4.addRow(s4Headers);
  styleHeaderRow(s4HeaderRow, s4Headers.length);
  [24, 14, 28, 14, 38, 40, 18, 22, 22].forEach((w, idx) => {
    s4.getColumn(idx + 1).width = w;
  });

  for (const adj of dashboard.adjustments ?? []) {
    const row = s4.addRow([
      neutralizeSpreadsheetCell(adj.target_name ?? adj.app_user_id),
      neutralizeSpreadsheetCell(adj.business_date ? formatVnDateOrEmpty(adj.business_date) : "Cả tháng"),
      neutralizeSpreadsheetCell(getAdjustmentKindMeta(adj.adjustment_kind).label),
      toNumber(adj.points_delta),
      neutralizeSpreadsheetCell(getViolationClauseLabel(adj.violation_clause)),
      neutralizeSpreadsheetCell(adj.reason),
      neutralizeSpreadsheetCell(adj.reference_code ?? ""),
      neutralizeSpreadsheetCell(adj.created_by_name ?? adj.created_by_app_user_id),
      neutralizeSpreadsheetCell(adj.created_at),
    ]);
    forceTextCells(row, [1, 2, 3, 5, 6, 7, 8, 9]);
    row.getCell(4).numFmt = "+0.00;-0.00;0.00";
  }

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer as ArrayBuffer);
}

export async function buildTelesaleKpiExcelResponse(input: {
  dashboard: TelesaleKpiMonthlyDashboardPayload;
  quarterlyAnnual?: TelesaleKpiQuarterlyAnnualPayload | null;
  targetEmployeeCode?: string | null;
}): Promise<Response> {
  const bytes = await buildTelesaleKpiExcelBuffer(input);
  const filename = telesaleKpiExportFilename(
    input.dashboard.period_month,
    input.targetEmployeeCode,
  );
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: buildStandardXlsxDownloadHeaders(filename, {
      "Content-Length": String(bytes.byteLength),
    }),
  });
}

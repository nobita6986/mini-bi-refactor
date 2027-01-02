import type ExcelJS from "exceljs";
import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../appearance/contract.ts";
import {
  buildStandardXlsxDownloadHeaders,
  neutralizeSpreadsheetCell,
} from "../export/spreadsheet-security.ts";
import { formatVnDate, formatVnDateOrEmpty } from "../vn-date-format.ts";
import type { WorkdayPayslipBatchDetailResult } from "./contract.ts";

export const PAYOUT_SIGN_SHEET_NAME = "Giay_Ky_Nhan_Luong" as const;
export const PAYOUT_SIGN_SHEET_DEFAULT_FILENAME =
  "giay_ky_nhan_luong.xlsx" as const;
export const PAYOUT_SIGN_SHEET_HEADER_ROW = 5 as const;

export type PayoutSignSheetBatchKind = "WEEKLY" | "MONTHLY";

export type PayoutSignSheetColumnKey =
  | "stt"
  | "employee_code"
  | "worker_code"
  | "worker_name"
  | "recruiter_name"
  | "hire_date"
  | "work_quantity"
  | "salary_subtotal_vnd"
  | "allowance_bonus_vnd"
  | "gross_with_allowance_vnd"
  | "total_deduction_vnd"
  | "net_pay_vnd"
  | "warning_guarantee"
  | "signature";

export type PayoutSignSheetColumnDef = Readonly<{
  index: number;
  col:
    | "A"
    | "B"
    | "C"
    | "D"
    | "E"
    | "F"
    | "G"
    | "H"
    | "I"
    | "J"
    | "K"
    | "L"
    | "M"
    | "N";
  key: PayoutSignSheetColumnKey;
  header: string;
  width: number;
}>;

/** Exact 14 columns matching Profiber / UTI payout sign sheets + QLDA holdback warning detail. */
export const PAYOUT_SIGN_SHEET_COLUMNS: readonly PayoutSignSheetColumnDef[] =
  Object.freeze([
    { index: 1, col: "A", key: "stt", header: "STT", width: 6 },
    { index: 2, col: "B", key: "employee_code", header: "Mã NV", width: 14 },
    { index: 3, col: "C", key: "worker_code", header: "Mã NLĐ", width: 14 },
    { index: 4, col: "D", key: "worker_name", header: "Họ và tên", width: 24 },
    {
      index: 5,
      col: "E",
      key: "recruiter_name",
      header: "Người tuyển",
      width: 20,
    },
    { index: 6, col: "F", key: "hire_date", header: "Ngày vào", width: 12 },
    {
      index: 7,
      col: "G",
      key: "work_quantity",
      header: "Tổng giờ / Công",
      width: 14,
    },
    {
      index: 8,
      col: "H",
      key: "salary_subtotal_vnd",
      header: "Tổng lương",
      width: 15,
    },
    {
      index: 9,
      col: "I",
      key: "allowance_bonus_vnd",
      header: "Thưởng CC / Phụ cấp",
      width: 16,
    },
    {
      index: 10,
      col: "J",
      key: "gross_with_allowance_vnd",
      header: "Tổng lương + PC",
      width: 16,
    },
    {
      index: 11,
      col: "K",
      key: "total_deduction_vnd",
      header: "Khấu trừ / Đã ứng",
      width: 16,
    },
    {
      index: 12,
      col: "L",
      key: "net_pay_vnd",
      header: "Thực nhận",
      width: 16,
    },
    {
      index: 13,
      col: "M",
      key: "warning_guarantee",
      header: "Cảnh báo / Bảo lãnh QLDA",
      width: 30,
    },
    { index: 14, col: "N", key: "signature", header: "Ký nhận", width: 22 },
  ]);

export type PayoutSignSheetRow = {
  stt?: number | null;
  employee_code?: string | null;
  worker_code?: string | null;
  worker_name: string;
  recruiter_name?: string | null;
  hire_date?: string | null;
  total_work_hours?: number | string | null;
  total_workdays?: number | string | null;
  base_salary_vnd?: number | string | null;
  overtime_salary_vnd?: number | string | null;
  salary_subtotal_vnd?: number | string | null;
  allowance_bonus_vnd?: number | string | null;
  gross_income_vnd?: number | string | null;
  advance_deduction_vnd?: number | string | null;
  other_deduction_vnd?: number | string | null;
  total_deduction_vnd?: number | string | null;
  net_pay_vnd: number | string;
  holdback_warning_codes?: readonly string[] | null;
  pm_guaranteed?: boolean | null;
  pm_guarantee_note?: string | null;
  mode_transition_note?: string | null;
  payout_channel?: "PM_HANDOVER" | "COMPANY_DIRECT_TRANSFER" | string | null;
  note?: string | null;
};

export type PayoutSignSheetInput = {
  payslip_batch_id?: string | null;
  batch_kind?: PayoutSignSheetBatchKind | string | null;
  batch_code?: string | null;
  revision?: number | null;
  status?: string | null;
  project_id: string;
  project_name?: string | null;
  period_code?: string | null;
  period_label?: string | null;
  subperiod_label?: string | null;
  subperiod_start_date?: string | null;
  subperiod_end_date?: string | null;
  pm_display_name?: string | null;
  accountant_display_name?: string | null;
  disburser_display_name?: string | null;
  created_at?: string | null;
  paid_at?: string | null;
  payout_scope?: string | null;
  rows: readonly PayoutSignSheetRow[];
};

export type NormalizedPayoutSignSheetRow = {
  stt: number;
  employee_code: string;
  worker_code: string;
  worker_name: string;
  recruiter_name: string;
  hire_date_display: string;
  work_quantity: number;
  work_unit: "hours" | "days";
  salary_subtotal_vnd: number;
  allowance_bonus_vnd: number;
  gross_with_allowance_vnd: number;
  total_deduction_vnd: number;
  net_pay_vnd: number;
  warning_text: string;
  has_warning: boolean;
  pm_guaranteed: boolean;
};

export type PayoutSignSheetSummary = {
  total_workers: number;
  guaranteed_count: number;
  warning_count: number;
  total_work_quantity: number;
  work_unit_summary: "hours" | "days" | "mixed";
  total_salary_subtotal_vnd: number;
  total_allowance_bonus_vnd: number;
  total_gross_with_allowance_vnd: number;
  total_deduction_vnd: number;
  total_net_pay_vnd: number;
};

const HOLDBACK_WARNING_LABELS: Readonly<Record<string, string>> = Object.freeze({
  // Migration #422 canonical holdback warning codes
  EMPLOYMENT_STATUS_OFF: "NLĐ đã nghỉ việc (OFF)",
  INSUFFICIENT_HOLDBACK_TENURE: "Mới vào làm chưa đủ ngày gối công",
  HOLDBACK_WINDOW_NOT_MET: "Chưa đủ 3 công gối sau kỳ tuần",
  BCC_HOLDBACK_UNVERIFIED_AFTER_SUBPERIOD:
    "Chưa đủ công gối đối chiếu trên BCC sau kỳ tuần",
  // Legacy / generic aliases
  HOLDBACK_INSUFFICIENT_WORKDAYS: "Chưa đủ 3 công gối",
  INSUFFICIENT_HOLDBACK_WORKDAYS: "Chưa đủ 3 công gối",
  UNDER_HOLDBACK_WORKDAYS: "Chưa đủ 3 công gối",
  HOLDBACK_UNDER_3_DAYS: "Chưa đủ 3 công gối",
  HOLDBACK_NEW_HIRE: "Mới vào làm chưa đủ ngày gối",
  INSUFFICIENT_TENURE_DAYS: "Mới vào làm chưa đủ ngày gối",
  SHORT_TENURE: "Mới vào làm chưa đủ ngày gối",
  HOLDBACK_WORKER_OFF: "NLĐ đã nghỉ việc (OFF)",
  WORKER_OFF: "NLĐ đã nghỉ việc (OFF)",
  OFF_STATUS: "NLĐ đã nghỉ việc (OFF)",
  HOLDBACK_NO_MIDPERIOD_BCC: "Chưa có BCC đối chiếu giữa kỳ",
  NO_BCC_CONFIRMATION: "Chưa có BCC đối chiếu giữa kỳ",
});

const AMBER_FILL_ARGB = "FFFEF3C7";
const AMBER_TEXT_ARGB = "FF92400E";
const HEADER_FILL_ARGB = "FFE2E8F0";
const TOTAL_FILL_ARGB = "FFF1F5F9";
const BORDER_COLOR_ARGB = "FFCBD5E1";
const DARK_BORDER_ARGB = "FF475569";
const TEXT_DARK_ARGB = "FF0F172A";
const TEXT_MUTED_ARGB = "FF475569";

async function loadExcelJs(): Promise<typeof import("exceljs")> {
  const imported = await import("exceljs");
  return (imported as { default?: typeof import("exceljs") }).default ?? imported;
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim().replace(/,/g, "");
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function roundVnd(value: unknown): number {
  const n = toFiniteNumber(value);
  return n === null ? 0 : Math.round(n);
}

function roundWorkQuantity(value: number): number {
  return Math.round(value * 100) / 100;
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function resolveBatchKind(
  kind?: string | null,
): PayoutSignSheetBatchKind {
  return typeof kind === "string" && kind.trim().toUpperCase() === "WEEKLY"
    ? "WEEKLY"
    : "MONTHLY";
}

function formatSubperiodFallback(input: PayoutSignSheetInput): string {
  const label = cleanText(input.subperiod_label);
  if (label) return label;
  const start = formatVnDateOrEmpty(input.subperiod_start_date);
  const end = formatVnDateOrEmpty(input.subperiod_end_date);
  if (start && end) return `${start} – ${end}`;
  return (
    cleanText(input.period_label) ||
    cleanText(input.period_code) ||
    "KỲ TUẦN HIỆN TẠI"
  );
}

function formatMonthlyPeriodUpper(input: PayoutSignSheetInput): string {
  const raw =
    cleanText(input.period_label) ||
    cleanText(input.period_code) ||
    "HIỆN TẠI";
  const stripped = raw.replace(/^tháng\s+/i, "").trim();
  return (stripped || raw).toLocaleUpperCase("vi-VN");
}

export function formatPayoutSignSheetTitle(input: PayoutSignSheetInput): string {
  const projectUpper = (
    cleanText(input.project_name) ||
    cleanText(input.project_id) ||
    "DỰ ÁN"
  ).toLocaleUpperCase("vi-VN");

  if (resolveBatchKind(input.batch_kind) === "WEEKLY") {
    const subperiodUpper = formatSubperiodFallback(input).toLocaleUpperCase(
      "vi-VN",
    );
    return `GIẤY KÝ NHẬN LƯƠNG TUẦN ${projectUpper} — ${subperiodUpper}`;
  }

  const periodUpper = formatMonthlyPeriodUpper(input);
  return `GIẤY KÝ NHẬN LƯƠNG THÁNG ${periodUpper} — ${projectUpper}`;
}

export function formatPayoutSignSheetSubtitle(
  input: PayoutSignSheetInput,
  guaranteedCount?: number,
): string {
  const totalWorkers = input.rows.length;
  const computedGuaranteed =
    guaranteedCount ??
    input.rows.filter((r) => r.pm_guaranteed === true).length;

  const batchRef =
    cleanText(input.batch_code) ||
    (cleanText(input.payslip_batch_id)
      ? cleanText(input.payslip_batch_id).slice(0, 8).toUpperCase()
      : "—");
  const revSuffix =
    typeof input.revision === "number" && input.revision >= 1
      ? ` (Rev ${input.revision})`
      : "";
  const pmName = cleanText(input.pm_display_name) || "—";
  const accountantName = cleanText(input.accountant_display_name) || "—";
  const guaranteeSuffix =
    computedGuaranteed > 0
      ? ` (Có ${computedGuaranteed} ca QLDA bảo lãnh gối công)`
      : "";

  return `Mã đợt: ${batchRef}${revSuffix} · QLDA phụ trách: ${pmName} · Kế toán lập: ${accountantName} · Tổng NLĐ: ${totalWorkers}${guaranteeSuffix}`;
}

export function formatPayoutSignSheetWarningText(
  row: Pick<
    PayoutSignSheetRow,
    | "holdback_warning_codes"
    | "pm_guaranteed"
    | "pm_guarantee_note"
    | "mode_transition_note"
  >,
): { text: string; hasWarning: boolean } {
  const rawCodes = Array.isArray(row.holdback_warning_codes)
    ? row.holdback_warning_codes
        .map((c) => cleanText(c))
        .filter((c) => c.length > 0)
    : [];
  const pmGuaranteed = row.pm_guaranteed === true;
  const guaranteeNote = cleanText(row.pm_guarantee_note);
  const transitionNote = cleanText(row.mode_transition_note);

  const hasWarning =
    pmGuaranteed || rawCodes.length > 0 || transitionNote.length > 0;
  if (!hasWarning) {
    return { text: "", hasWarning: false };
  }

  const warningLabels: string[] = [];
  const seen = new Set<string>();
  for (const code of rawCodes) {
    const label = HOLDBACK_WARNING_LABELS[code.toUpperCase()] ?? code;
    if (!seen.has(label)) {
      seen.add(label);
      warningLabels.push(label);
    }
  }

  const parts: string[] = [];
  if (warningLabels.length > 0 && pmGuaranteed) {
    const primary = `${warningLabels.join("; ")} — QLDA bảo lãnh${guaranteeNote ? `: ${guaranteeNote}` : ""}`;
    parts.push(`⚠ ${primary}`);
  } else if (warningLabels.length > 0) {
    parts.push(`⚠ ${warningLabels.join("; ")}`);
  } else if (pmGuaranteed) {
    parts.push(
      `⚠ QLDA bảo lãnh gối công${guaranteeNote ? `: ${guaranteeNote}` : ""}`,
    );
  }

  if (transitionNote) {
    const prefix = parts.length === 0 ? "⚠ " : "";
    parts.push(`${prefix}Chuyển chế độ: ${transitionNote}`);
  }

  return {
    text: parts.join(" · "),
    hasWarning: true,
  };
}

export function normalizePayoutSignSheetRows(
  rows: readonly PayoutSignSheetRow[],
): { rows: NormalizedPayoutSignSheetRow[]; totals: PayoutSignSheetSummary } {
  const normalized: NormalizedPayoutSignSheetRow[] = [];
  let guaranteedCount = 0;
  let warningCount = 0;
  let totalWorkQuantity = 0;
  let sawHours = false;
  let sawDays = false;
  let totalSalarySubtotal = 0;
  let totalAllowanceBonus = 0;
  let totalGrossWithAllowance = 0;
  let totalDeduction = 0;
  let totalNetPay = 0;

  rows.forEach((row, idx) => {
    const hours = toFiniteNumber(row.total_work_hours);
    const workdays = toFiniteNumber(row.total_workdays);
    let workQuantity = 0;
    let workUnit: "hours" | "days" = "days";
    if (hours !== null && (hours > 0 || workdays === null)) {
      workQuantity = roundWorkQuantity(hours);
      workUnit = "hours";
      sawHours = true;
    } else if (workdays !== null) {
      workQuantity = roundWorkQuantity(workdays);
      workUnit = "days";
      sawDays = true;
    }

    const allowance = roundVnd(row.allowance_bonus_vnd);
    const explicitSubtotal = toFiniteNumber(row.salary_subtotal_vnd);
    const explicitGross = toFiniteNumber(row.gross_income_vnd);
    const basePlusOt =
      roundVnd(row.base_salary_vnd) + roundVnd(row.overtime_salary_vnd);

    let salarySubtotal: number;
    if (explicitSubtotal !== null) {
      salarySubtotal = Math.round(explicitSubtotal);
    } else if (basePlusOt > 0) {
      salarySubtotal = basePlusOt;
    } else if (explicitGross !== null) {
      salarySubtotal = Math.round(explicitGross) - allowance;
    } else {
      salarySubtotal = 0;
    }

    const grossWithAllowance =
      explicitGross !== null
        ? Math.round(explicitGross)
        : salarySubtotal + allowance;

    const explicitDeduction = toFiniteNumber(row.total_deduction_vnd);
    const totalRowDeduction =
      explicitDeduction !== null
        ? Math.round(explicitDeduction)
        : roundVnd(row.advance_deduction_vnd) +
          roundVnd(row.other_deduction_vnd);

    const netPay = roundVnd(row.net_pay_vnd);
    const { text: warningText, hasWarning } =
      formatPayoutSignSheetWarningText(row);
    const pmGuaranteed = row.pm_guaranteed === true;

    if (pmGuaranteed) guaranteedCount += 1;
    if (hasWarning) warningCount += 1;

    totalWorkQuantity = roundWorkQuantity(totalWorkQuantity + workQuantity);
    totalSalarySubtotal += salarySubtotal;
    totalAllowanceBonus += allowance;
    totalGrossWithAllowance += grossWithAllowance;
    totalDeduction += totalRowDeduction;
    totalNetPay += netPay;

    normalized.push({
      stt:
        typeof row.stt === "number" && Number.isFinite(row.stt) && row.stt > 0
          ? Math.trunc(row.stt)
          : idx + 1,
      employee_code: cleanText(row.employee_code),
      worker_code: cleanText(row.worker_code),
      worker_name: cleanText(row.worker_name),
      recruiter_name: cleanText(row.recruiter_name),
      hire_date_display: formatVnDateOrEmpty(row.hire_date),
      work_quantity: workQuantity,
      work_unit: workUnit,
      salary_subtotal_vnd: salarySubtotal,
      allowance_bonus_vnd: allowance,
      gross_with_allowance_vnd: grossWithAllowance,
      total_deduction_vnd: totalRowDeduction,
      net_pay_vnd: netPay,
      warning_text: warningText,
      has_warning: hasWarning,
      pm_guaranteed: pmGuaranteed,
    });
  });

  const workUnitSummary: "hours" | "days" | "mixed" =
    sawHours && sawDays ? "mixed" : sawHours ? "hours" : "days";

  return {
    rows: normalized,
    totals: {
      total_workers: normalized.length,
      guaranteed_count: guaranteedCount,
      warning_count: warningCount,
      total_work_quantity: totalWorkQuantity,
      work_unit_summary: workUnitSummary,
      total_salary_subtotal_vnd: totalSalarySubtotal,
      total_allowance_bonus_vnd: totalAllowanceBonus,
      total_gross_with_allowance_vnd: totalGrossWithAllowance,
      total_deduction_vnd: totalDeduction,
      total_net_pay_vnd: totalNetPay,
    },
  };
}

/**
 * Maps a `WorkdayPayslipBatchDetailResult` (supporting both existing Wave 1
 * monthly fields and optional Wave 2 weekly/guarantee fields via safe property
 * access) into a canonical `PayoutSignSheetInput`.
 */
export function buildPayoutSignSheetInputFromBatchDetail(
  detail: WorkdayPayslipBatchDetailResult,
): PayoutSignSheetInput {
  const batch = detail.batch as WorkdayPayslipBatchDetailResult["batch"] & {
    batch_kind?: string | null;
    subperiod_label?: string | null;
    subperiod_start_date?: string | null;
    subperiod_end_date?: string | null;
    nomination_code?: string | null;
    pm_display_name?: string | null;
    submitted_by_name?: string | null;
    accountant_display_name?: string | null;
    disburser_display_name?: string | null;
    payout_scope?: string | null;
  };
  const period = detail.period;

  const rows: PayoutSignSheetRow[] = detail.rows.map((rawRow, idx) => {
    const r = rawRow as WorkdayPayslipBatchDetailResult["rows"][number] & {
      total_work_hours?: number | string | null;
      recruiter_name_snapshot?: string | null;
      hire_date_snapshot?: string | null;
      holdback_warning_codes?: readonly string[] | null;
      pm_guaranteed?: boolean | null;
      pm_guarantee_note?: string | null;
      mode_transition_note?: string | null;
      payout_channel?: string | null;
    };
    return {
      stt: r.row_index || idx + 1,
      employee_code: r.employee_code_raw ?? null,
      worker_code: r.resolved_worker_code ?? r.worker_code_raw ?? null,
      worker_name: r.resolved_worker_name ?? r.worker_name_raw,
      recruiter_name: r.recruiter_name_snapshot ?? null,
      hire_date: r.hire_date_snapshot ?? null,
      total_work_hours: r.total_work_hours ?? null,
      total_workdays: r.total_workdays ?? null,
      base_salary_vnd: r.base_salary_vnd,
      overtime_salary_vnd: r.overtime_salary_vnd,
      allowance_bonus_vnd: r.allowance_bonus_vnd,
      gross_income_vnd: r.gross_income_vnd,
      advance_deduction_vnd: r.imported_advance_deduction_vnd,
      other_deduction_vnd: r.other_deduction_vnd,
      net_pay_vnd: r.net_pay_vnd,
      holdback_warning_codes: Array.isArray(r.holdback_warning_codes)
        ? r.holdback_warning_codes
        : null,
      pm_guaranteed: r.pm_guaranteed ?? false,
      pm_guarantee_note: r.pm_guarantee_note ?? null,
      mode_transition_note: r.mode_transition_note ?? null,
      payout_channel: r.payout_channel ?? null,
      note: r.note_raw ?? null,
    };
  });

  return {
    payslip_batch_id: batch.payslip_batch_id,
    batch_kind: batch.batch_kind ?? "MONTHLY",
    batch_code:
      batch.nomination_code ??
      batch.payslip_batch_id.slice(0, 8).toUpperCase(),
    revision: batch.revision,
    status: batch.status,
    project_id: batch.project_id,
    project_name: batch.project_name ?? batch.project_id,
    period_code: period.period_code,
    period_label: period.label,
    subperiod_label: batch.subperiod_label ?? null,
    subperiod_start_date: batch.subperiod_start_date ?? null,
    subperiod_end_date: batch.subperiod_end_date ?? null,
    pm_display_name: batch.pm_display_name ?? batch.submitted_by_name ?? null,
    accountant_display_name:
      batch.accountant_display_name ??
      batch.published_by_name ??
      batch.uploaded_by_name ??
      null,
    disburser_display_name:
      batch.disburser_display_name ?? batch.paid_by_name ?? null,
    created_at: batch.created_at,
    paid_at: batch.paid_at,
    payout_scope: batch.payout_scope ?? null,
    rows,
  };
}

function sanitizeAsciiSegment(raw: string, fallback: string): string {
  const ascii = raw
    .normalize("NFC")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return ascii || fallback;
}

export function buildPayoutSignSheetFilename(
  input?: Partial<
    Pick<
      PayoutSignSheetInput,
      "batch_kind" | "project_id" | "period_code" | "subperiod_label" | "revision"
    >
  > | null,
): string {
  if (!input) return PAYOUT_SIGN_SHEET_DEFAULT_FILENAME;
  const kind = resolveBatchKind(input.batch_kind);
  const parts = [
    kind === "WEEKLY"
      ? "giay_ky_nhan_luong_tuan"
      : "giay_ky_nhan_luong_thang",
  ];
  if (input.project_id) {
    parts.push(sanitizeAsciiSegment(input.project_id, "du_an"));
  }
  const periodToken =
    kind === "WEEKLY"
      ? cleanText(input.subperiod_label) || cleanText(input.period_code)
      : cleanText(input.period_code);
  if (periodToken) {
    parts.push(sanitizeAsciiSegment(periodToken, "ky"));
  }
  if (typeof input.revision === "number" && input.revision >= 1) {
    parts.push(`rev${Math.trunc(input.revision)}`);
  }
  return `${parts.join("_")}.xlsx`;
}

export function buildPayoutSignSheetDownloadHeaders(
  byteLength: number,
  filename: string = PAYOUT_SIGN_SHEET_DEFAULT_FILENAME,
): Record<string, string> {
  return buildStandardXlsxDownloadHeaders(filename, {
    "Content-Length": String(byteLength),
  });
}

function formatPayoutScopeLabel(scope?: string | null): string {
  switch (cleanText(scope).toUpperCase()) {
    case "PM_HANDOVER":
      return "QLDA nhận & phát trực tiếp cho NLĐ";
    case "COMPANY_DIRECT_TRANSFER":
      return "Công ty chuyển khoản trực tiếp cho NLĐ";
    case "MIXED":
      return "Kết hợp (CK trực tiếp & QLDA phát)";
    default:
      return "Phát lương tại dự án";
  }
}

function applyThinGridBorder(cell: ExcelJS.Cell): void {
  cell.border = {
    top: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
    left: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
    bottom: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
    right: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
  };
}

export async function buildPayoutSignSheetXlsx(
  input: PayoutSignSheetInput,
  branding: Partial<OrgBrandingIdentity> | null = null,
): Promise<Uint8Array> {
  const { brandName, companyLegalName } = resolveBrandingIdentity(branding);
  const excel = await loadExcelJs();
  const workbook = new excel.Workbook();
  workbook.creator = `${brandName} BI`;
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(PAYOUT_SIGN_SHEET_NAME, {
    pageSetup: {
      paperSize: 9, // A4
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: "5:5",
      horizontalCentered: true,
      margins: {
        left: 0.25,
        right: 0.25,
        top: 0.35,
        bottom: 0.35,
        header: 0.15,
        footer: 0.15,
      },
    },
    headerFooter: {
      oddFooter: `&L${brandName} BI · Giấy ký nhận lương&RTrang &P / &N`,
    },
  });

  // Ensure column widths match exact 14-column layout
  for (const colDef of PAYOUT_SIGN_SHEET_COLUMNS) {
    sheet.getColumn(colDef.index).width = colDef.width;
  }

  const { rows: normalizedRows, totals } = normalizePayoutSignSheetRows(
    input.rows,
  );
  const titleText = formatPayoutSignSheetTitle(input);
  const subtitleText = formatPayoutSignSheetSubtitle(
    input,
    totals.guaranteed_count,
  );

  // Row 1: Org legal name + BI system label (strictly white-labeled)
  sheet.mergeCells("A1:I1");
  sheet.mergeCells("J1:N1");
  const r1 = sheet.getRow(1);
  r1.height = 18;
  r1.getCell(1).value = neutralizeSpreadsheetCell(
    companyLegalName.toLocaleUpperCase("vi-VN"),
  );
  r1.getCell(1).font = {
    name: "Arial",
    size: 10,
    bold: true,
    color: { argb: TEXT_DARK_ARGB },
  };
  r1.getCell(1).alignment = { vertical: "middle", horizontal: "left" };

  r1.getCell(10).value = neutralizeSpreadsheetCell(
    `Hệ thống ${brandName} BI · Biểu mẫu ký nhận nội bộ`,
  );
  r1.getCell(10).font = {
    name: "Arial",
    size: 9,
    italic: true,
    color: { argb: TEXT_MUTED_ARGB },
  };
  r1.getCell(10).alignment = { vertical: "middle", horizontal: "right" };

  // Row 2: Dynamic Title
  sheet.mergeCells("A2:N2");
  const r2 = sheet.getRow(2);
  r2.height = 24;
  r2.getCell(1).value = neutralizeSpreadsheetCell(titleText);
  r2.getCell(1).font = {
    name: "Arial",
    size: 13,
    bold: true,
    color: { argb: TEXT_DARK_ARGB },
  };
  r2.getCell(1).alignment = {
    vertical: "middle",
    horizontal: "center",
    wrapText: true,
  };

  // Row 3: Subtitle metadata row
  sheet.mergeCells("A3:N3");
  const r3 = sheet.getRow(3);
  r3.height = 19;
  r3.getCell(1).value = neutralizeSpreadsheetCell(subtitleText);
  r3.getCell(1).font = {
    name: "Arial",
    size: 9.5,
    italic: true,
    color: { argb: TEXT_MUTED_ARGB },
  };
  r3.getCell(1).alignment = {
    vertical: "middle",
    horizontal: "center",
    wrapText: true,
  };

  // Row 4: Compact date range & payout scope strip (ensures Row 5 is exact printTitlesRow '5:5')
  sheet.mergeCells("A4:N4");
  const r4 = sheet.getRow(4);
  r4.height = 16;
  const dateBits: string[] = [];
  const startFmt = formatVnDateOrEmpty(input.subperiod_start_date);
  const endFmt = formatVnDateOrEmpty(input.subperiod_end_date);
  if (startFmt && endFmt) {
    dateBits.push(`Khoảng ngày: ${startFmt} – ${endFmt}`);
  } else if (cleanText(input.period_label) || cleanText(input.period_code)) {
    dateBits.push(
      `Kỳ công–lương: ${cleanText(input.period_label) || cleanText(input.period_code)}`,
    );
  }
  dateBits.push(`Hình thức chi: ${formatPayoutScopeLabel(input.payout_scope)}`);
  if (input.paid_at) {
    dateBits.push(`Ngày chi: ${formatVnDate(input.paid_at)}`);
  }
  r4.getCell(1).value = neutralizeSpreadsheetCell(dateBits.join(" · "));
  r4.getCell(1).font = {
    name: "Arial",
    size: 8.5,
    color: { argb: TEXT_MUTED_ARGB },
  };
  r4.getCell(1).alignment = { vertical: "middle", horizontal: "right" };

  // Row 5: Exact 14-column table header row (repeats across pages via printTitlesRow: '5:5')
  const headerRow = sheet.getRow(PAYOUT_SIGN_SHEET_HEADER_ROW);
  headerRow.height = 30;
  for (const colDef of PAYOUT_SIGN_SHEET_COLUMNS) {
    const cell = headerRow.getCell(colDef.index);
    cell.value = neutralizeSpreadsheetCell(colDef.header);
    cell.numFmt = "@";
    cell.font = {
      name: "Arial",
      size: 9.5,
      bold: true,
      color: { argb: TEXT_DARK_ARGB },
    };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: HEADER_FILL_ARGB },
    };
    cell.alignment = {
      vertical: "middle",
      horizontal: "center",
      wrapText: true,
    };
    cell.border = {
      top: { style: "medium", color: { argb: DARK_BORDER_ARGB } },
      left: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
      bottom: { style: "medium", color: { argb: DARK_BORDER_ARGB } },
      right: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
    };
  }

  sheet.views = [{ state: "frozen", ySplit: PAYOUT_SIGN_SHEET_HEADER_ROW }];

  // Rows 6+: Worker rows
  let currentRowNum = PAYOUT_SIGN_SHEET_HEADER_ROW + 1;
  for (const row of normalizedRows) {
    const excelRow = sheet.getRow(currentRowNum);
    // Generous row height (>= 28pt) so workers have room for handwritten signatures
    const estimatedWarningLines = row.warning_text
      ? Math.max(1, Math.ceil(row.warning_text.length / 32))
      : 1;
    excelRow.height = Math.max(28, estimatedWarningLines * 14 + 8);

    excelRow.getCell(1).value = row.stt;
    excelRow.getCell(2).value = neutralizeSpreadsheetCell(row.employee_code);
    excelRow.getCell(3).value = neutralizeSpreadsheetCell(row.worker_code);
    excelRow.getCell(4).value = neutralizeSpreadsheetCell(row.worker_name);
    excelRow.getCell(5).value = neutralizeSpreadsheetCell(row.recruiter_name);
    excelRow.getCell(6).value = neutralizeSpreadsheetCell(row.hire_date_display);
    excelRow.getCell(7).value = row.work_quantity;
    excelRow.getCell(8).value = row.salary_subtotal_vnd;
    excelRow.getCell(9).value = row.allowance_bonus_vnd;
    excelRow.getCell(10).value = row.gross_with_allowance_vnd;
    excelRow.getCell(11).value = row.total_deduction_vnd;
    excelRow.getCell(12).value = row.net_pay_vnd;
    excelRow.getCell(13).value = neutralizeSpreadsheetCell(row.warning_text);
    excelRow.getCell(14).value = "";

    for (let colIdx = 1; colIdx <= 14; colIdx += 1) {
      const cell = excelRow.getCell(colIdx);
      applyThinGridBorder(cell);
      cell.font = {
        name: "Arial",
        size: 9.5,
        bold: colIdx === 12,
        color: { argb: TEXT_DARK_ARGB },
      };

      if (colIdx === 1 || colIdx === 6) {
        cell.alignment = { vertical: "middle", horizontal: "center" };
      } else if (colIdx >= 7 && colIdx <= 12) {
        cell.alignment = { vertical: "middle", horizontal: "right" };
      } else {
        cell.alignment = {
          vertical: "middle",
          horizontal: "left",
          wrapText: colIdx === 4 || colIdx === 5 || colIdx === 13,
        };
      }
    }

    // Explicit text formats to avoid Excel auto-reformatting codes/dates
    excelRow.getCell(2).numFmt = "@";
    excelRow.getCell(3).numFmt = "@";
    excelRow.getCell(4).numFmt = "@";
    excelRow.getCell(5).numFmt = "@";
    excelRow.getCell(6).numFmt = "@";
    excelRow.getCell(13).numFmt = "@";
    excelRow.getCell(14).numFmt = "@";

    excelRow.getCell(7).numFmt = "#,##0.##";
    for (const moneyCol of [8, 9, 10, 11, 12]) {
      excelRow.getCell(moneyCol).numFmt = "#,##0";
    }

    // Highlight Col 13 with soft amber #FEF3C7 when warning/guarantee/mode transition exists
    if (row.has_warning) {
      const warnCell = excelRow.getCell(13);
      warnCell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: AMBER_FILL_ARGB },
      };
      warnCell.font = {
        name: "Arial",
        size: 9,
        bold: row.pm_guaranteed,
        color: { argb: AMBER_TEXT_ARGB },
      };
    }

    currentRowNum += 1;
  }

  // Bold TỔNG CỘNG footer row
  const totalRowNum = currentRowNum;
  sheet.mergeCells(`A${totalRowNum}:F${totalRowNum}`);
  const totalRow = sheet.getRow(totalRowNum);
  totalRow.height = 24;
  totalRow.getCell(1).value = neutralizeSpreadsheetCell(
    `TỔNG CỘNG (${totals.total_workers} NLĐ)`,
  );
  totalRow.getCell(7).value = totals.total_work_quantity;
  totalRow.getCell(8).value = totals.total_salary_subtotal_vnd;
  totalRow.getCell(9).value = totals.total_allowance_bonus_vnd;
  totalRow.getCell(10).value = totals.total_gross_with_allowance_vnd;
  totalRow.getCell(11).value = totals.total_deduction_vnd;
  totalRow.getCell(12).value = totals.total_net_pay_vnd;
  totalRow.getCell(13).value =
    totals.guaranteed_count > 0
      ? neutralizeSpreadsheetCell(
          `${totals.guaranteed_count} ca QLDA bảo lãnh gối công`,
        )
      : "";
  totalRow.getCell(14).value = "";

  for (let colIdx = 1; colIdx <= 14; colIdx += 1) {
    const cell = totalRow.getCell(colIdx);
    cell.font = {
      name: "Arial",
      size: 9.5,
      bold: true,
      color: { argb: TEXT_DARK_ARGB },
    };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: TOTAL_FILL_ARGB },
    };
    cell.border = {
      top: { style: "medium", color: { argb: DARK_BORDER_ARGB } },
      left: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
      bottom: { style: "double", color: { argb: DARK_BORDER_ARGB } },
      right: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
    };
    if (colIdx === 1) {
      cell.alignment = { vertical: "middle", horizontal: "center" };
    } else if (colIdx >= 7 && colIdx <= 12) {
      cell.alignment = { vertical: "middle", horizontal: "right" };
    } else {
      cell.alignment = { vertical: "middle", horizontal: "left" };
    }
  }
  totalRow.getCell(7).numFmt = "#,##0.##";
  for (const moneyCol of [8, 9, 10, 11, 12]) {
    totalRow.getCell(moneyCol).numFmt = "#,##0";
  }

  // Blank spacer + Date line
  const dateRowNum = totalRowNum + 2;
  sheet.mergeCells(`K${dateRowNum}:N${dateRowNum}`);
  const dateRow = sheet.getRow(dateRowNum);
  dateRow.height = 18;
  dateRow.getCell(11).value = "Ngày …… tháng …… năm 20……";
  dateRow.getCell(11).font = {
    name: "Arial",
    size: 9.5,
    italic: true,
    color: { argb: TEXT_DARK_ARGB },
  };
  dateRow.getCell(11).alignment = { vertical: "middle", horizontal: "center" };

  // 3-party signature block
  const sigTitleRowNum = dateRowNum + 1;
  const sigSubRowNum = sigTitleRowNum + 1;
  const sigNameRowNum = sigSubRowNum + 4;

  const signatureBlocks: ReadonlyArray<{
    range: (r: number) => string;
    startCol: number;
    title: string;
    subtitle: string;
    personName: string;
  }> = [
    {
      range: (r) => `A${r}:E${r}`,
      startCol: 1,
      title: "Người lập biểu (Kế toán)",
      subtitle: "(Ký, ghi rõ họ tên)",
      personName: cleanText(input.accountant_display_name) || "………………………………",
    },
    {
      range: (r) => `F${r}:J${r}`,
      startCol: 6,
      title: "Quản lý dự án phát lương & bảo lãnh",
      subtitle: "(Ký xác nhận phát lương & bảo lãnh gối công)",
      personName: cleanText(input.pm_display_name) || "………………………………",
    },
    {
      range: (r) => `K${r}:N${r}`,
      startCol: 11,
      title: "Thủ quỹ / Kế toán chi tiền",
      subtitle: "(Ký, ghi rõ họ tên)",
      personName: cleanText(input.disburser_display_name) || "………………………………",
    },
  ];

  const sigTitleRow = sheet.getRow(sigTitleRowNum);
  sigTitleRow.height = 20;
  const sigSubRow = sheet.getRow(sigSubRowNum);
  sigSubRow.height = 16;
  const sigNameRow = sheet.getRow(sigNameRowNum);
  sigNameRow.height = 20;

  for (const block of signatureBlocks) {
    sheet.mergeCells(block.range(sigTitleRowNum));
    sheet.mergeCells(block.range(sigSubRowNum));
    sheet.mergeCells(block.range(sigNameRowNum));

    const tCell = sigTitleRow.getCell(block.startCol);
    tCell.value = neutralizeSpreadsheetCell(block.title);
    tCell.font = {
      name: "Arial",
      size: 10,
      bold: true,
      color: { argb: TEXT_DARK_ARGB },
    };
    tCell.alignment = { vertical: "middle", horizontal: "center" };

    const sCell = sigSubRow.getCell(block.startCol);
    sCell.value = neutralizeSpreadsheetCell(block.subtitle);
    sCell.font = {
      name: "Arial",
      size: 8.5,
      italic: true,
      color: { argb: TEXT_MUTED_ARGB },
    };
    sCell.alignment = { vertical: "middle", horizontal: "center" };

    const nCell = sigNameRow.getCell(block.startCol);
    nCell.value = neutralizeSpreadsheetCell(block.personName);
    nCell.font = {
      name: "Arial",
      size: 10,
      bold: true,
      color: { argb: TEXT_DARK_ARGB },
    };
    nCell.alignment = { vertical: "middle", horizontal: "center" };
  }

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return new Uint8Array(buffer);
}

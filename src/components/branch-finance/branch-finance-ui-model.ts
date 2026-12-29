/**
 * Pure UI model, normalizers, validators & formatters for Branch Finance (Phase 4 & 5).
 *
 * Zero React / `server-only` / `node:*` imports so both Client Components and
 * `node --experimental-strip-types --test` suites can import directly.
 */

import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../../lib/appearance/contract.ts";

export const BRANCH_FINANCE_PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
export const BRANCH_FINANCE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const COST_CATEGORY_CODES = [
  "KITCHEN_APPLIANCE",
  "FURNITURE",
  "COOLING_ELECTRICAL",
  "IT_HARDWARE",
  "OFFICE_EQUIPMENT",
  "TELECOM_SIM",
  "UNIFORM_PPE",
  "SOFTWARE_LICENSE",
  "DOMAIN_HOSTING",
  "DIGITAL_CERT",
  "RENT_FACILITY",
  "UTILITIES",
  "STATIONERY",
  "REPAIR_MAINTENANCE",
  "WELFARE_EVENT",
  "PROJECT_WORKER_SUPPORT",
  "OTHER",
] as const;
export type CostCategoryCode = (typeof COST_CATEGORY_CODES)[number];

export const COST_CATEGORY_LABELS: Readonly<Record<CostCategoryCode, string>> = {
  KITCHEN_APPLIANCE: "Thiết bị bếp & sinh hoạt (nồi cơm, bếp, tủ lạnh…)",
  FURNITURE: "Bàn ghế & nội thất văn phòng",
  COOLING_ELECTRICAL: "Điều hòa, quạt & điện gia dụng",
  IT_HARDWARE: "Máy tính, laptop & thiết bị mạng/IT",
  OFFICE_EQUIPMENT: "Thiết bị văn phòng (máy in, TV, máy chấm công…)",
  TELECOM_SIM: "Điện thoại & SIM công vụ",
  UNIFORM_PPE: "Đồng phục & bảo hộ lao động",
  SOFTWARE_LICENSE: "Bản quyền phần mềm & thuê bao SaaS",
  DOMAIN_HOSTING: "Tên miền, máy chủ & hạ tầng đám mây",
  DIGITAL_CERT: "Chữ ký số, SSL & chứng thư điện tử",
  RENT_FACILITY: "Thuê mặt bằng & phí quản lý tòa nhà",
  UTILITIES: "Điện, nước, internet & vệ sinh",
  STATIONERY: "Văn phòng phẩm & ấn phẩm tiêu hao",
  REPAIR_MAINTENANCE: "Sửa chữa, bảo trì & cải tạo",
  WELFARE_EVENT: "Phúc lợi, sinh nhật, sự kiện & tiếp khách",
  PROJECT_WORKER_SUPPORT: "Vật tư hỗ trợ NLĐ & tuyển dụng dự án",
  OTHER: "Chi phí khác",
};

export function resolveCostCategoryLabel(code: string | null | undefined): string {
  if (!code) return "Chưa phân nhóm";
  const key = code.trim().toUpperCase() as CostCategoryCode;
  return COST_CATEGORY_LABELS[key] ?? code;
}

export const BRANCH_FINANCE_LINE_KINDS = [
  "REVENUE_ACTUAL",
  "WORKER_PAYROLL_HRP",
  "WORKER_PAYROLL_VENDOR_ADJ",
  "STAFF_PAYROLL",
  "OPEX_RECURRING",
  "OPEX_ADHOC",
  "CAPEX_MANUAL",
] as const;
export type BranchFinanceLineKind = (typeof BRANCH_FINANCE_LINE_KINDS)[number];

export function resolveFinanceLineKindLabel(
  lineKind: string,
  branding: Partial<OrgBrandingIdentity> | null = null,
): string {
  const { shortName } = resolveBrandingIdentity(branding);
  switch (lineKind) {
    case "REVENUE_ACTUAL":
      return "Doanh thu thực tế";
    case "WORKER_PAYROLL_HRP":
      return `Lương NLĐ ${shortName} tự tuyển`;
    case "WORKER_PAYROLL_VENDOR_ADJ":
      return "Điều chỉnh chi phí NLĐ Vendor / CTV";
    case "STAFF_PAYROLL":
      return "Lương nhân viên nội bộ đơn vị";
    case "OPEX_RECURRING":
      return "Chi phí hoạt động cố định / thường xuyên (OPEX)";
    case "OPEX_ADHOC":
      return "Chi phí hoạt động đột xuất (OPEX)";
    case "CAPEX_MANUAL":
      return "Mua sắm tài sản ngoài luồng phê duyệt (CAPEX)";
    default:
      return lineKind;
  }
}

export const FORBIDDEN_SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
];

export function containsForbiddenSecret(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return FORBIDDEN_SECRET_PATTERNS.some((re) => re.test(raw));
}

export function hcmCurrentPeriodMonth(now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
    }).formatToParts(now);
    const year = parts.find((p) => p.type === "year")?.value;
    const month = parts.find((p) => p.type === "month")?.value;
    if (year && month && BRANCH_FINANCE_PERIOD_PATTERN.test(`${year}-${month}`)) {
      return `${year}-${month}`;
    }
  } catch {
    // Fallback below
  }
  const vnMs = now.getTime() + 7 * 3600 * 1000;
  const d = new Date(vnMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function isValidPeriodMonth(value: unknown): value is string {
  return typeof value === "string" && BRANCH_FINANCE_PERIOD_PATTERN.test(value.trim());
}

export function shiftPeriodMonth(periodMonth: string, deltaMonths: number): string {
  if (!isValidPeriodMonth(periodMonth)) return hcmCurrentPeriodMonth();
  const [yStr, mStr] = periodMonth.trim().split("-");
  const totalMonths = Number(yStr) * 12 + (Number(mStr) - 1) + deltaMonths;
  const nextYear = Math.floor(totalMonths / 12);
  const nextMonth = ((totalMonths % 12) + 12) % 12 + 1;
  return `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}`;
}

export function formatPeriodMonthLabel(periodMonth: string): string {
  if (!isValidPeriodMonth(periodMonth)) return periodMonth;
  const [yStr, mStr] = periodMonth.trim().split("-");
  return `Tháng ${mStr}/${yStr}`;
}

export function toSafeVndNumber(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.round(raw);
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    const n = Number(raw.trim());
    if (Number.isFinite(n)) return Math.round(n);
  }
  return 0;
}

export function toNullableNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  return Number.isFinite(n) ? n : null;
}

export function formatFinanceVnd(raw: unknown): string {
  if (raw === null || raw === undefined || raw === "") return "0 ₫";
  const n = toSafeVndNumber(raw);
  return `${n.toLocaleString("vi-VN")} ₫`;
}

export function formatSignedFinanceVnd(raw: unknown): string {
  const n = toSafeVndNumber(raw);
  if (n > 0) return `+${n.toLocaleString("vi-VN")} ₫`;
  return `${n.toLocaleString("vi-VN")} ₫`;
}

export function formatFinancePct(raw: number | string | null | undefined): string {
  const n = toNullableNumber(raw);
  if (n === null) return "—";
  return `${n.toLocaleString("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

export type BudgetHealthBand = "GREEN" | "AMBER" | "RED" | "UNSET";

export function evaluateBudgetBand(
  spentVnd: number,
  ceilingVnd: number,
): {
  ratioPct: number | null;
  clampedWidthPct: number;
  band: BudgetHealthBand;
  label: string;
} {
  if (!Number.isFinite(ceilingVnd) || ceilingVnd <= 0) {
    return {
      ratioPct: null,
      clampedWidthPct: 0,
      band: "UNSET",
      label: "Chưa đặt hạn mức kỳ",
    };
  }
  const safeSpent = Math.max(0, spentVnd);
  const ratioPct = Math.round((safeSpent / ceilingVnd) * 1000) / 10;
  const clampedWidthPct = Math.min(100, Math.max(0, ratioPct));
  if (ratioPct > 100) {
    return {
      ratioPct,
      clampedWidthPct,
      band: "RED",
      label: `Vượt hạn mức (${formatFinancePct(ratioPct)})`,
    };
  }
  if (ratioPct >= 80) {
    return {
      ratioPct,
      clampedWidthPct,
      band: "AMBER",
      label: `Sát hạn mức (${formatFinancePct(ratioPct)})`,
    };
  }
  return {
    ratioPct,
    clampedWidthPct,
    band: "GREEN",
    label: `Trong hạn mức (${formatFinancePct(ratioPct)})`,
  };
}

export function computeCostPerActiveWorker(
  totalCostVnd: number,
  activeWorkersOn: number,
): number | null {
  if (!Number.isFinite(activeWorkersOn) || activeWorkersOn <= 0) return null;
  return Math.round(Math.max(0, totalCostVnd) / activeWorkersOn);
}

export function createFinanceIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const hex = () =>
    Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .padStart(8, "0");
  return `${hex()}-${hex().slice(0, 4)}-4${hex().slice(0, 3)}-a${hex().slice(0, 3)}-${hex()}${hex().slice(0, 4)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function extractFinanceEnvelopeData<T>(payload: unknown): T | null {
  if (!isRecord(payload)) return null;
  if ("ok" in payload) {
    if (payload.ok !== true) return null;
    return (payload.data as T | undefined) ?? null;
  }
  return payload as T;
}

export type FinanceApiFailure = {
  kind: "unauthenticated" | "forbidden" | "not_found" | "conflict" | "validation" | "error";
  code: string | null;
  message: string;
  isVersionConflict: boolean;
  rotateIdempotencyKey: boolean;
};

export function classifyFinanceApiFailure(
  status: number,
  payload: unknown,
): FinanceApiFailure {
  const rec = isRecord(payload) ? payload : null;
  const errObj = rec && isRecord(rec.error) ? rec.error : null;
  const code =
    (typeof errObj?.code === "string" && errObj.code) ||
    (typeof rec?.code === "string" && rec.code) ||
    null;
  const message =
    (typeof errObj?.message === "string" && errObj.message.trim()) ||
    (typeof rec?.message === "string" && rec.message.trim()) ||
    (status === 401
      ? "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại."
      : status === 403
        ? "Tài khoản không có quyền truy cập dữ liệu tài chính chi nhánh."
        : status === 404
          ? "Không tìm thấy chi nhánh hoặc bút toán tài chính yêu cầu."
          : status === 409
            ? "Dữ liệu kế hoạch hoặc bút toán đã thay đổi. Vui lòng tải lại trước khi lưu."
            : "Không thể xử lý yêu cầu tài chính chi nhánh. Vui lòng thử lại.");

  const isVersionConflict =
    status === 409 &&
    (code === "VERSION_CONFLICT" || code === "BRANCH_FINANCE_VERSION_CONFLICT");

  if (status === 401 || code === "UNAUTHENTICATED") {
    return {
      kind: "unauthenticated",
      code,
      message,
      isVersionConflict: false,
      rotateIdempotencyKey: false,
    };
  }
  if (status === 403 || code === "ACTOR_NOT_AVAILABLE" || code?.endsWith("_FORBIDDEN")) {
    return {
      kind: "forbidden",
      code,
      message,
      isVersionConflict: false,
      rotateIdempotencyKey: false,
    };
  }
  if (status === 404) {
    return {
      kind: "not_found",
      code,
      message,
      isVersionConflict: false,
      rotateIdempotencyKey: true,
    };
  }
  if (status === 409) {
    return {
      kind: "conflict",
      code,
      message,
      isVersionConflict,
      rotateIdempotencyKey: true,
    };
  }
  if (status === 400 || status === 422) {
    return {
      kind: "validation",
      code,
      message,
      isVersionConflict: false,
      rotateIdempotencyKey: true,
    };
  }
  return {
    kind: "error",
    code,
    message,
    isVersionConflict: false,
    rotateIdempotencyKey: false,
  };
}

// ---------------------------------------------------------------------------
// Overview Types & Normalizer (/finance/branches)
// ---------------------------------------------------------------------------

export type BranchFinanceRowKind = "HO" | "BRANCH" | "UNASSIGNED_PROJECTS";

export type BranchFinanceOverviewRow = {
  branch_id: string | null;
  branch_code: string;
  display_name: string;
  branch_kind: BranchFinanceRowKind;
  revenue_expected_vnd: number;
  revenue_actual_vnd: number;
  opex_budget_vnd: number;
  worker_payroll_hrp_vnd: number;
  worker_payroll_vendor_vnd: number;
  staff_payroll_vnd: number;
  opex_total_vnd: number;
  capex_total_vnd: number;
  total_cost_vnd: number;
  ho_opex_capex_staff_vnd: number;
  pending_approvals_vnd: number;
  gross_margin_vnd: number;
  net_operating_vnd: number;
  net_after_capex_vnd: number;
  ho_cost_share_of_company_revenue_pct: number | null;
  project_count: number;
  active_workers_on: number;
  period_new_hires: number;
};

export type BranchFinanceCompanyTotals = {
  revenue_expected_vnd: number;
  revenue_actual_vnd: number;
  opex_budget_vnd: number;
  worker_payroll_hrp_vnd: number;
  worker_payroll_vendor_vnd: number;
  staff_payroll_vnd: number;
  opex_total_vnd: number;
  capex_total_vnd: number;
  total_cost_vnd: number;
  pending_approvals_vnd: number;
  gross_margin_vnd: number;
  net_operating_vnd: number;
  net_after_capex_vnd: number;
  ho_total_spend_vnd: number;
  ho_opex_budget_vnd: number;
  ho_cost_share_of_company_revenue_pct: number | null;
  project_count: number;
  active_workers_on: number;
  period_new_hires: number;
};

export type BranchFinanceOverviewData = {
  period_month: string;
  company_totals: BranchFinanceCompanyTotals;
  rows: BranchFinanceOverviewRow[];
};

export function normalizeBranchFinanceOverview(
  rawPayload: unknown,
  fallbackPeriodMonth?: string,
): BranchFinanceOverviewData | null {
  const data = extractFinanceEnvelopeData<Record<string, unknown>>(rawPayload);
  if (!data || !isRecord(data)) return null;
  const rawRows = Array.isArray(data.rows) ? data.rows : null;
  if (!rawRows) return null;

  const periodMonth = isValidPeriodMonth(data.period_month)
    ? data.period_month.trim()
    : (fallbackPeriodMonth ?? hcmCurrentPeriodMonth());

  const rows: BranchFinanceOverviewRow[] = rawRows
    .filter(isRecord)
    .map((r) => {
      const rawKind = String(r.branch_kind ?? "BRANCH").toUpperCase();
      const branchKind: BranchFinanceRowKind =
        rawKind === "HO"
          ? "HO"
          : rawKind === "UNASSIGNED_PROJECTS" || r.branch_id === null
            ? "UNASSIGNED_PROJECTS"
            : "BRANCH";

      const revenueExpected = toSafeVndNumber(r.revenue_expected_vnd);
      const revenueActual = toSafeVndNumber(r.revenue_actual_vnd);
      const opexBudget = toSafeVndNumber(r.opex_budget_vnd);
      const workerHrp = toSafeVndNumber(r.worker_payroll_hrp_vnd);
      const workerVendor = toSafeVndNumber(r.worker_payroll_vendor_vnd);
      const staffPayroll = toSafeVndNumber(r.staff_payroll_vnd);
      const opexTotal = toSafeVndNumber(r.opex_total_vnd);
      const capexTotal = toSafeVndNumber(r.capex_total_vnd);
      const totalCost =
        r.total_cost_vnd !== undefined
          ? toSafeVndNumber(r.total_cost_vnd)
          : workerHrp + workerVendor + staffPayroll + opexTotal + capexTotal;
      const hoOpexCapexStaff = opexTotal + capexTotal + staffPayroll;
      const pendingApprovals = toSafeVndNumber(r.pending_approvals_vnd);
      const grossMargin =
        r.gross_margin_vnd !== undefined
          ? toSafeVndNumber(r.gross_margin_vnd)
          : revenueActual - (workerHrp + workerVendor);
      const netOperating =
        r.net_operating_vnd !== undefined
          ? toSafeVndNumber(r.net_operating_vnd)
          : grossMargin - staffPayroll - opexTotal;
      const netAfterCapex =
        r.net_after_capex_vnd !== undefined
          ? toSafeVndNumber(r.net_after_capex_vnd)
          : revenueActual - totalCost;

      return {
        branch_id: typeof r.branch_id === "string" && r.branch_id.trim() ? r.branch_id.trim() : null,
        branch_code:
          typeof r.branch_code === "string" && r.branch_code.trim()
            ? r.branch_code.trim()
            : branchKind === "UNASSIGNED_PROJECTS"
              ? "UNASSIGNED"
              : "BRANCH",
        display_name:
          typeof r.display_name === "string" && r.display_name.trim()
            ? r.display_name.trim()
            : branchKind === "UNASSIGNED_PROJECTS"
              ? "(Dự án chưa gán chi nhánh)"
              : "Đơn vị",
        branch_kind: branchKind,
        revenue_expected_vnd: revenueExpected,
        revenue_actual_vnd: revenueActual,
        opex_budget_vnd: opexBudget,
        worker_payroll_hrp_vnd: workerHrp,
        worker_payroll_vendor_vnd: workerVendor,
        staff_payroll_vnd: staffPayroll,
        opex_total_vnd: opexTotal,
        capex_total_vnd: capexTotal,
        total_cost_vnd: totalCost,
        ho_opex_capex_staff_vnd: hoOpexCapexStaff,
        pending_approvals_vnd: pendingApprovals,
        gross_margin_vnd: grossMargin,
        net_operating_vnd: netOperating,
        net_after_capex_vnd: netAfterCapex,
        ho_cost_share_of_company_revenue_pct: toNullableNumber(
          r.ho_cost_share_of_company_revenue_pct,
        ),
        project_count: Math.max(0, toSafeVndNumber(r.project_count)),
        active_workers_on: Math.max(0, toSafeVndNumber(r.active_workers_on)),
        period_new_hires: Math.max(0, toSafeVndNumber(r.period_new_hires)),
      };
    });

  const sum = (fn: (row: BranchFinanceOverviewRow) => number) =>
    rows.reduce((acc, row) => acc + fn(row), 0);

  const rawTotals = isRecord(data.company_totals) ? data.company_totals : {};
  const hoRow = rows.find((r) => r.branch_kind === "HO") ?? null;

  const totalRevenueActual =
    rawTotals.revenue_actual_vnd !== undefined
      ? toSafeVndNumber(rawTotals.revenue_actual_vnd)
      : sum((r) => r.revenue_actual_vnd);
  const totalRevenueExpected =
    rawTotals.revenue_expected_vnd !== undefined
      ? toSafeVndNumber(rawTotals.revenue_expected_vnd)
      : sum((r) => r.revenue_expected_vnd);
  const hoTotalSpend =
    rawTotals.ho_total_spend_vnd !== undefined
      ? toSafeVndNumber(rawTotals.ho_total_spend_vnd)
      : (hoRow?.total_cost_vnd ?? 0);
  const hoBudget =
    rawTotals.ho_opex_budget_vnd !== undefined
      ? toSafeVndNumber(rawTotals.ho_opex_budget_vnd)
      : (hoRow?.opex_budget_vnd ?? 0);

  const computedHoSharePct =
    toNullableNumber(rawTotals.ho_cost_share_of_company_revenue_pct) ??
    hoRow?.ho_cost_share_of_company_revenue_pct ??
    (totalRevenueActual > 0
      ? Math.round((hoTotalSpend / totalRevenueActual) * 1000) / 10
      : totalRevenueExpected > 0
        ? Math.round((hoTotalSpend / totalRevenueExpected) * 1000) / 10
        : null);

  if (hoRow && hoRow.ho_cost_share_of_company_revenue_pct === null) {
    hoRow.ho_cost_share_of_company_revenue_pct = computedHoSharePct;
  }

  const companyTotals: BranchFinanceCompanyTotals = {
    revenue_expected_vnd: totalRevenueExpected,
    revenue_actual_vnd: totalRevenueActual,
    opex_budget_vnd:
      rawTotals.opex_budget_vnd !== undefined
        ? toSafeVndNumber(rawTotals.opex_budget_vnd)
        : sum((r) => r.opex_budget_vnd),
    worker_payroll_hrp_vnd:
      rawTotals.worker_payroll_hrp_vnd !== undefined
        ? toSafeVndNumber(rawTotals.worker_payroll_hrp_vnd)
        : sum((r) => r.worker_payroll_hrp_vnd),
    worker_payroll_vendor_vnd:
      rawTotals.worker_payroll_vendor_vnd !== undefined
        ? toSafeVndNumber(rawTotals.worker_payroll_vendor_vnd)
        : sum((r) => r.worker_payroll_vendor_vnd),
    staff_payroll_vnd:
      rawTotals.staff_payroll_vnd !== undefined
        ? toSafeVndNumber(rawTotals.staff_payroll_vnd)
        : sum((r) => r.staff_payroll_vnd),
    opex_total_vnd:
      rawTotals.opex_total_vnd !== undefined
        ? toSafeVndNumber(rawTotals.opex_total_vnd)
        : sum((r) => r.opex_total_vnd),
    capex_total_vnd:
      rawTotals.capex_total_vnd !== undefined
        ? toSafeVndNumber(rawTotals.capex_total_vnd)
        : sum((r) => r.capex_total_vnd),
    total_cost_vnd:
      rawTotals.total_cost_vnd !== undefined
        ? toSafeVndNumber(rawTotals.total_cost_vnd)
        : sum((r) => r.total_cost_vnd),
    pending_approvals_vnd:
      rawTotals.pending_approvals_vnd !== undefined
        ? toSafeVndNumber(rawTotals.pending_approvals_vnd)
        : sum((r) => r.pending_approvals_vnd),
    gross_margin_vnd:
      rawTotals.gross_margin_vnd !== undefined
        ? toSafeVndNumber(rawTotals.gross_margin_vnd)
        : sum((r) => r.gross_margin_vnd),
    net_operating_vnd:
      rawTotals.net_operating_vnd !== undefined
        ? toSafeVndNumber(rawTotals.net_operating_vnd)
        : sum((r) => r.net_operating_vnd),
    net_after_capex_vnd:
      rawTotals.net_after_capex_vnd !== undefined
        ? toSafeVndNumber(rawTotals.net_after_capex_vnd)
        : sum((r) => r.net_after_capex_vnd),
    ho_total_spend_vnd: hoTotalSpend,
    ho_opex_budget_vnd: hoBudget,
    ho_cost_share_of_company_revenue_pct: computedHoSharePct,
    project_count:
      rawTotals.project_count !== undefined
        ? Math.max(0, toSafeVndNumber(rawTotals.project_count))
        : sum((r) => r.project_count),
    active_workers_on:
      rawTotals.active_workers_on !== undefined
        ? Math.max(0, toSafeVndNumber(rawTotals.active_workers_on))
        : sum((r) => r.active_workers_on),
    period_new_hires:
      rawTotals.period_new_hires !== undefined
        ? Math.max(0, toSafeVndNumber(rawTotals.period_new_hires))
        : sum((r) => r.period_new_hires),
  };

  return {
    period_month: periodMonth,
    company_totals: companyTotals,
    rows,
  };
}

// ---------------------------------------------------------------------------
// Single-Branch P&L Detail Types & Normalizer (/branches/[branchId]?tab=finance)
// ---------------------------------------------------------------------------

export type BranchFinanceAccessTier = "FULL_FINANCE" | "BRANCH_OPS";

export type BranchPeriodPlanView = {
  revenue_expected_vnd: number;
  opex_budget_vnd: number;
  status: "OPEN" | "LOCKED";
  notes: string;
  version: number | null;
  updated_at: string | null;
};

export type BranchFinanceSummaryView = {
  revenue_expected_vnd: number;
  revenue_actual_vnd: number;
  opex_budget_vnd: number;
  worker_payroll_hrp_vnd: number;
  worker_payroll_vendor_vnd: number;
  staff_payroll_vnd: number;
  opex_recurring_vnd: number;
  opex_adhoc_vnd: number;
  opex_from_approvals_vnd: number;
  opex_total_vnd: number;
  capex_manual_vnd: number;
  capex_from_approvals_vnd: number;
  capex_total_vnd: number;
  total_cost_vnd: number;
  pending_approvals_vnd: number;
  gross_margin_vnd: number;
  net_operating_vnd: number;
  net_after_capex_vnd: number;
  ho_cost_share_of_company_revenue_pct: number | null;
};

export type BranchFinanceTrendPoint = {
  period_month: string;
  revenue_vnd: number;
  opex_vnd: number;
  capex_vnd: number;
  total_cost_vnd: number;
};

export type BranchFinanceManualEntryView = {
  entry_id: string;
  line_kind: BranchFinanceLineKind | string;
  cost_category_code: string;
  amount_vnd: number;
  description: string;
  occurred_on: string;
  project_id: string | null;
  source_kind: string;
  voided_at: string | null;
  void_reason: string | null;
  created_by_name: string | null;
};

export type BranchFinanceApprovalItemView = {
  request_id: string;
  request_code: string;
  title: string;
  template_code: string;
  status: string;
  amount_vnd: number;
  effective_spend_vnd: number;
  opex_vnd: number;
  capex_vnd: number;
  submitted_at: string | null;
};

export type BranchFinanceVendorProjectCostView = {
  project_id: string;
  project_name: string;
  incurred_vnd: number;
  paid_reference_vnd: number;
};

export type BranchFinanceDetailView = {
  access_tier: BranchFinanceAccessTier;
  branch_id: string;
  branch_code: string;
  branch_name: string;
  branch_kind: "HO" | "BRANCH";
  period_month: string;
  plan: BranchPeriodPlanView;
  summary: BranchFinanceSummaryView;
  six_month_trend: BranchFinanceTrendPoint[];
  manual_entries: BranchFinanceManualEntryView[];
  approval_items: BranchFinanceApprovalItemView[];
  vendor_project_costs: BranchFinanceVendorProjectCostView[];
};

export function normalizeBranchFinanceDetail(
  rawPayload: unknown,
  fallback: Partial<{
    branchId: string;
    branchName: string;
    branchKind: "HO" | "BRANCH";
    periodMonth: string;
  }> = {},
): BranchFinanceDetailView | null {
  const data = extractFinanceEnvelopeData<Record<string, unknown>>(rawPayload);
  if (!data || !isRecord(data)) return null;

  const accessTier: BranchFinanceAccessTier =
    data.access_tier === "BRANCH_OPS" ? "BRANCH_OPS" : "FULL_FINANCE";
  const branchObj = isRecord(data.branch) ? data.branch : {};
  const planObj = isRecord(data.plan) ? data.plan : {};
  const sumObj = isRecord(data.summary) ? data.summary : {};

  const planRevenueExpected = toSafeVndNumber(
    planObj.revenue_expected_vnd ?? sumObj.revenue_expected_vnd,
  );
  const planOpexBudget = toSafeVndNumber(
    planObj.opex_budget_vnd ?? sumObj.opex_budget_vnd,
  );
  const planStatus = planObj.status === "LOCKED" ? "LOCKED" : "OPEN";
  const planVersion =
    typeof planObj.version === "number" && Number.isFinite(planObj.version)
      ? Math.trunc(planObj.version)
      : null;

  const revenueActual = toSafeVndNumber(sumObj.revenue_actual_vnd);
  const workerHrp = toSafeVndNumber(sumObj.worker_payroll_hrp_vnd);
  const workerVendor = toSafeVndNumber(sumObj.worker_payroll_vendor_vnd);
  const staffPayroll = toSafeVndNumber(sumObj.staff_payroll_vnd);
  const opexRecurring = toSafeVndNumber(sumObj.opex_recurring_vnd ?? sumObj.opex_manual_vnd);
  const opexAdhoc = toSafeVndNumber(sumObj.opex_adhoc_vnd);
  const opexApprovals = toSafeVndNumber(
    sumObj.opex_from_approvals_vnd ?? sumObj.opex_approval_vnd ?? sumObj.opex_approvals_vnd,
  );
  const opexTotal =
    sumObj.opex_total_vnd !== undefined
      ? toSafeVndNumber(sumObj.opex_total_vnd)
      : opexRecurring + opexAdhoc + opexApprovals;
  const capexManual = toSafeVndNumber(sumObj.capex_manual_vnd);
  const capexApprovals = toSafeVndNumber(
    sumObj.capex_from_approvals_vnd ?? sumObj.capex_approval_vnd ?? sumObj.capex_approvals_vnd,
  );
  const capexTotal =
    sumObj.capex_total_vnd !== undefined
      ? toSafeVndNumber(sumObj.capex_total_vnd)
      : capexManual + capexApprovals;
  const totalCost =
    sumObj.total_cost_vnd !== undefined
      ? toSafeVndNumber(sumObj.total_cost_vnd)
      : workerHrp + workerVendor + staffPayroll + opexTotal + capexTotal;
  const pendingApprovals = toSafeVndNumber(sumObj.pending_approvals_vnd);
  const grossMargin =
    sumObj.gross_margin_vnd !== undefined
      ? toSafeVndNumber(sumObj.gross_margin_vnd)
      : revenueActual - (workerHrp + workerVendor);
  const netOperating =
    sumObj.net_operating_vnd !== undefined
      ? toSafeVndNumber(sumObj.net_operating_vnd)
      : grossMargin - staffPayroll - opexTotal;
  const netAfterCapex =
    sumObj.net_after_capex_vnd !== undefined
      ? toSafeVndNumber(sumObj.net_after_capex_vnd)
      : revenueActual - totalCost;

  const sixMonthTrend: BranchFinanceTrendPoint[] = (
    Array.isArray(data.six_month_trend) ? data.six_month_trend : []
  )
    .filter(isRecord)
    .map((pt) => {
      const opex = toSafeVndNumber(pt.opex_vnd);
      const capex = toSafeVndNumber(pt.capex_vnd);
      return {
        period_month: String(pt.period_month ?? ""),
        revenue_vnd: toSafeVndNumber(pt.revenue_vnd),
        opex_vnd: opex,
        capex_vnd: capex,
        total_cost_vnd:
          pt.total_cost_vnd !== undefined
            ? toSafeVndNumber(pt.total_cost_vnd)
            : opex + capex,
      };
    });

  const manualEntries: BranchFinanceManualEntryView[] = (
    Array.isArray(data.manual_entries) ? data.manual_entries : []
  )
    .filter(isRecord)
    .map((e) => ({
      entry_id: String(e.entry_id ?? ""),
      line_kind: String(e.line_kind ?? "OPEX_ADHOC"),
      cost_category_code: String(e.cost_category_code ?? "OTHER"),
      amount_vnd: toSafeVndNumber(e.amount_vnd),
      description: String(e.description ?? ""),
      occurred_on: String(e.occurred_on ?? ""),
      project_id:
        typeof e.project_id === "string" && e.project_id.trim() ? e.project_id.trim() : null,
      source_kind: String(e.source_kind ?? "MANUAL"),
      voided_at:
        typeof e.voided_at === "string" && e.voided_at.trim() ? e.voided_at.trim() : null,
      void_reason:
        typeof e.void_reason === "string" && e.void_reason.trim()
          ? e.void_reason.trim()
          : null,
      created_by_name:
        typeof e.created_by_name === "string" && e.created_by_name.trim()
          ? e.created_by_name.trim()
          : typeof e.created_by_display_name === "string" && e.created_by_display_name.trim()
            ? e.created_by_display_name.trim()
            : null,
    }))
    .filter((e) => e.entry_id.length > 0);

  const approvalItems: BranchFinanceApprovalItemView[] = (
    Array.isArray(data.approval_items) ? data.approval_items : []
  )
    .filter(isRecord)
    .map((a) => {
      const amt = toSafeVndNumber(a.amount_vnd);
      return {
        request_id: String(a.request_id ?? ""),
        request_code: String(a.request_code ?? ""),
        title: String(a.title ?? ""),
        template_code: String(a.template_code ?? "PROCUREMENT_EXPENSE"),
        status: String(a.status ?? "IN_PROGRESS"),
        amount_vnd: amt,
        effective_spend_vnd:
          a.effective_spend_vnd !== undefined
            ? toSafeVndNumber(a.effective_spend_vnd)
            : amt,
        opex_vnd: toSafeVndNumber(a.opex_vnd),
        capex_vnd: toSafeVndNumber(a.capex_vnd),
        submitted_at:
          typeof a.submitted_at === "string" && a.submitted_at.trim()
            ? a.submitted_at.trim()
            : null,
      };
    })
    .filter((a) => a.request_id.length > 0);

  const vendorProjectCosts: BranchFinanceVendorProjectCostView[] = (
    Array.isArray(data.vendor_project_costs) ? data.vendor_project_costs : []
  )
    .filter(isRecord)
    .map((v) => ({
      project_id: String(v.project_id ?? ""),
      project_name:
        typeof v.project_name === "string" && v.project_name.trim()
          ? v.project_name.trim()
          : String(v.project_id ?? ""),
      incurred_vnd: toSafeVndNumber(v.incurred_vnd ?? v.worker_payroll_vendor_vnd ?? v.amount_vnd),
      paid_reference_vnd: toSafeVndNumber(v.paid_reference_vnd ?? v.paid_in_period_vnd),
    }))
    .filter((v) => v.project_id.length > 0);

  return {
    access_tier: accessTier,
    branch_id:
      typeof branchObj.branch_id === "string" && branchObj.branch_id.trim()
        ? branchObj.branch_id.trim()
        : (fallback.branchId ?? ""),
    branch_code:
      typeof branchObj.branch_code === "string" && branchObj.branch_code.trim()
        ? branchObj.branch_code.trim()
        : fallback.branchKind === "HO"
          ? "HO"
          : "CN",
    branch_name:
      typeof branchObj.display_name === "string" && branchObj.display_name.trim()
        ? branchObj.display_name.trim()
        : (fallback.branchName ?? ""),
    branch_kind:
      branchObj.branch_kind === "HO" || fallback.branchKind === "HO" ? "HO" : "BRANCH",
    period_month: isValidPeriodMonth(data.period_month)
      ? data.period_month.trim()
      : (fallback.periodMonth ?? hcmCurrentPeriodMonth()),
    plan: {
      revenue_expected_vnd: planRevenueExpected,
      opex_budget_vnd: planOpexBudget,
      status: planStatus,
      notes: typeof planObj.notes === "string" ? planObj.notes : "",
      version: planVersion,
      updated_at:
        typeof planObj.updated_at === "string" && planObj.updated_at.trim()
          ? planObj.updated_at.trim()
          : null,
    },
    summary: {
      revenue_expected_vnd: planRevenueExpected,
      revenue_actual_vnd: revenueActual,
      opex_budget_vnd: planOpexBudget,
      worker_payroll_hrp_vnd: workerHrp,
      worker_payroll_vendor_vnd: workerVendor,
      staff_payroll_vnd: staffPayroll,
      opex_recurring_vnd: opexRecurring,
      opex_adhoc_vnd: opexAdhoc,
      opex_from_approvals_vnd: opexApprovals,
      opex_total_vnd: opexTotal,
      capex_manual_vnd: capexManual,
      capex_from_approvals_vnd: capexApprovals,
      capex_total_vnd: capexTotal,
      total_cost_vnd: totalCost,
      pending_approvals_vnd: pendingApprovals,
      gross_margin_vnd: grossMargin,
      net_operating_vnd: netOperating,
      net_after_capex_vnd: netAfterCapex,
      ho_cost_share_of_company_revenue_pct: toNullableNumber(
        sumObj.ho_cost_share_of_company_revenue_pct,
      ),
    },
    six_month_trend: sixMonthTrend,
    manual_entries: manualEntries,
    approval_items: approvalItems,
    vendor_project_costs: vendorProjectCosts,
  };
}

// ---------------------------------------------------------------------------
// Mutation Payload Builders & Validation
// ---------------------------------------------------------------------------

export function defaultCostCategoryForLineKind(
  lineKind: BranchFinanceLineKind,
): CostCategoryCode {
  switch (lineKind) {
    case "OPEX_RECURRING":
      return "RENT_FACILITY";
    case "OPEX_ADHOC":
      return "UTILITIES";
    case "CAPEX_MANUAL":
      return "IT_HARDWARE";
    case "REVENUE_ACTUAL":
    case "STAFF_PAYROLL":
    case "WORKER_PAYROLL_HRP":
    case "WORKER_PAYROLL_VENDOR_ADJ":
    default:
      return "OTHER";
  }
}

export function isCostCategoryPrimaryForLineKind(
  lineKind: BranchFinanceLineKind,
): boolean {
  return (
    lineKind === "OPEX_RECURRING" ||
    lineKind === "OPEX_ADHOC" ||
    lineKind === "CAPEX_MANUAL"
  );
}

export function parseVndInputString(raw: string): number {
  const trimmed = raw.trim().replace(/₫|vnđ|vnd/gi, "").trim();
  if (trimmed === "") return NaN;
  if (/^-?\d{1,3}(?:[.,\s]\d{3})+$/.test(trimmed)) {
    return Number(trimmed.replace(/[.,\s]/g, ""));
  }
  const compact = trimmed.replace(/\s+/g, "");
  if (/^-?\d+$/.test(compact)) {
    return Number(compact);
  }
  return Number(compact);
}

export function formatVndInputPreview(
  raw: string,
  options: { allowNegative?: boolean; allowZero?: boolean } = {},
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = parseVndInputString(trimmed);
  if (!Number.isFinite(num) || !Number.isInteger(num)) return null;
  if (!options.allowNegative && num < 0) return null;
  if (!options.allowZero && num === 0) return null;
  return `${num.toLocaleString("vi-VN")} ₫`;
}

export function buildUpsertPeriodPlanPayload(input: {
  branchId: string;
  periodMonth: string;
  revenueExpectedRaw: string;
  opexBudgetRaw: string;
  status: "OPEN" | "LOCKED";
  notes: string;
  expectedVersion?: number | null;
}):
  | {
      ok: true;
      body: {
        branch_id: string;
        period_month: string;
        revenue_expected_vnd: number;
        opex_budget_vnd: number;
        status: "OPEN" | "LOCKED";
        notes: string;
        expected_version?: number;
      };
    }
  | { ok: false; message: string } {
  const branchId = input.branchId.trim();
  if (!branchId) return { ok: false, message: "Thiếu mã định danh chi nhánh." };
  const periodMonth = input.periodMonth.trim();
  if (!isValidPeriodMonth(periodMonth)) {
    return { ok: false, message: "Kỳ kế hoạch phải theo định dạng YYYY-MM." };
  }

  const revNum =
    input.revenueExpectedRaw.trim() === "" ? 0 : parseVndInputString(input.revenueExpectedRaw);
  const opexNum =
    input.opexBudgetRaw.trim() === "" ? 0 : parseVndInputString(input.opexBudgetRaw);
  if (!Number.isFinite(revNum) || revNum < 0) {
    return { ok: false, message: "Doanh thu kỳ vọng phải là số không âm." };
  }
  if (!Number.isFinite(opexNum) || opexNum < 0) {
    return { ok: false, message: "Hạn mức OPEX kỳ phải là số không âm." };
  }
  const notes = input.notes.trim();
  if (containsForbiddenSecret(notes)) {
    return {
      ok: false,
      message: "Không được nhập mật khẩu, API key hoặc token bảo mật vào ghi chú kế hoạch.",
    };
  }

  return {
    ok: true,
    body: {
      branch_id: branchId,
      period_month: periodMonth,
      revenue_expected_vnd: Math.round(revNum),
      opex_budget_vnd: Math.round(opexNum),
      status: input.status === "LOCKED" ? "LOCKED" : "OPEN",
      notes,
      ...(typeof input.expectedVersion === "number" && input.expectedVersion >= 1
        ? { expected_version: input.expectedVersion }
        : {}),
    },
  };
}

export function buildCreateFinanceEntryPayload(input: {
  branchId: string;
  periodMonth: string;
  projectId?: string;
  lineKind: string;
  costCategoryCode: string;
  amountRaw: string;
  description: string;
  occurredOn: string;
}):
  | {
      ok: true;
      body: {
        branch_id: string;
        period_month: string;
        project_id?: string;
        line_kind: BranchFinanceLineKind;
        cost_category_code: CostCategoryCode;
        amount_vnd: number;
        description: string;
        occurred_on: string;
      };
    }
  | { ok: false; message: string } {
  const branchId = input.branchId.trim();
  if (!branchId) return { ok: false, message: "Thiếu mã định danh chi nhánh." };
  const periodMonth = input.periodMonth.trim();
  if (!isValidPeriodMonth(periodMonth)) {
    return { ok: false, message: "Kỳ tài chính phải theo định dạng YYYY-MM." };
  }
  if (!(BRANCH_FINANCE_LINE_KINDS as readonly string[]).includes(input.lineKind)) {
    return { ok: false, message: "Loại bút toán tài chính không hợp lệ." };
  }
  if (!(COST_CATEGORY_CODES as readonly string[]).includes(input.costCategoryCode)) {
    return { ok: false, message: "Nhóm danh mục chi phí không hợp lệ." };
  }
  const amt = parseVndInputString(input.amountRaw);
  const roundedAmt = Number.isFinite(amt) ? Math.round(amt) : NaN;
  const allowNegative = input.lineKind === "WORKER_PAYROLL_VENDOR_ADJ";
  if (
    !Number.isFinite(amt) ||
    !Number.isSafeInteger(roundedAmt) ||
    (allowNegative ? roundedAmt === 0 : roundedAmt <= 0)
  ) {
    return {
      ok: false,
      message: allowNegative
        ? "Số tiền điều chỉnh phải là số nguyên khác 0 (có thể nhập số âm để giảm chi phí)."
        : "Số tiền bút toán phải là số nguyên lớn hơn 0 VNĐ.",
    };
  }
  const description = input.description.trim();
  if (description.length < 3) {
    return { ok: false, message: "Vui lòng nhập diễn giải bút toán tối thiểu 3 ký tự." };
  }
  if (containsForbiddenSecret(description)) {
    return {
      ok: false,
      message: "Không được nhập mật khẩu, API key hoặc token bảo mật vào diễn giải.",
    };
  }
  const occurredOn = input.occurredOn.trim();
  if (!BRANCH_FINANCE_DATE_PATTERN.test(occurredOn)) {
    return { ok: false, message: "Ngày phát sinh phải hợp lệ (YYYY-MM-DD)." };
  }

  const cleanProject = input.projectId?.trim() ?? "";

  return {
    ok: true,
    body: {
      branch_id: branchId,
      period_month: periodMonth,
      ...(cleanProject ? { project_id: cleanProject } : {}),
      line_kind: input.lineKind as BranchFinanceLineKind,
      cost_category_code: input.costCategoryCode as CostCategoryCode,
      amount_vnd: Math.round(amt),
      description,
      occurred_on: occurredOn,
    },
  };
}

export function buildVoidFinanceEntryPayload(voidReason: string):
  | { ok: true; body: { void_reason: string } }
  | { ok: false; message: string } {
  const clean = voidReason.trim();
  if (clean.length < 3) {
    return { ok: false, message: "Vui lòng nhập lý do hủy bút toán tối thiểu 3 ký tự." };
  }
  if (containsForbiddenSecret(clean)) {
    return {
      ok: false,
      message: "Không được nhập mật khẩu, API key hoặc token bảo mật vào lý do hủy.",
    };
  }
  return { ok: true, body: { void_reason: clean } };
}

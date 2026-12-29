/**
 * Pure UI model & formatters for Accounting KPI Quantitative Dashboard (PR 3).
 *
 * Intentionally free of React / `server-only` / `node:*` imports so both Client
 * Components and `node --test` suites can import directly.
 */

import type { BadgeTone } from "@/components/ui/badge";
import {
  accountingKpiGradeLabel,
  accountingKpiRoleLabel,
  type AccountingKpiDisbursingAccountantMetrics,
  type AccountingKpiProjectAccountantMetrics,
  type AccountingKpiRoleKind,
  type AccountingKpiSnapshot,
  type DisbursingAccountantBreakdownItem,
  type ProjectAccountantBreakdownItem,
} from "@/lib/accounting-kpi/contract";

export type AccountingKpiRoleFilter = "ALL" | AccountingKpiRoleKind;

export function buildAccountingKpiListUrl(
  periodCode: string,
  roleFilter: AccountingKpiRoleFilter = "ALL",
): string {
  const sp = new URLSearchParams();
  sp.set("period_code", periodCode);
  if (roleFilter !== "ALL") {
    sp.set("role_kind", roleFilter);
  }
  return `/api/finance/accounting-kpi?${sp.toString()}`;
}

export function buildAccountingKpiExportUrl(
  periodCode: string,
  roleFilter: AccountingKpiRoleFilter = "ALL",
): string {
  const sp = new URLSearchParams();
  sp.set("period_code", periodCode);
  if (roleFilter !== "ALL") {
    sp.set("role_kind", roleFilter);
  }
  return `/api/finance/accounting-kpi/export?${sp.toString()}`;
}

export function accountingKpiScoreTone(score: number): BadgeTone {
  if (score >= 85) return "success";
  if (score >= 75) return "primary";
  if (score >= 60) return "warning";
  return "danger";
}

export function formatKpiScore(score: number | string | null | undefined): string {
  const num = Number(score ?? 0);
  if (!Number.isFinite(num)) return "0";
  return Number.isInteger(num) ? String(num) : num.toFixed(2).replace(/\.?0+$/, "");
}

export function accountingKpiMilestoneBadgeMeta(
  status: "ON_TIME" | "LATE" | "MISSING" | "UNPAID" | string,
): { label: string; tone: BadgeTone } {
  switch (status) {
    case "ON_TIME":
      return { label: "Đúng hạn", tone: "success" };
    case "LATE":
      return { label: "Trễ hạn", tone: "danger" };
    case "UNPAID":
      return { label: "Chưa chi", tone: "warning" };
    case "MISSING":
    default:
      return { label: "Chưa hoàn tất", tone: "warning" };
  }
}

export type AccountingKpiMetricDisplayRow = {
  key: string;
  label: string;
  score: number;
  weight: number;
  summary: string;
  note?: string;
};

export function extractSnapshotMetricRows(
  snapshot: AccountingKpiSnapshot,
): AccountingKpiMetricDisplayRow[] {
  if (snapshot.role_kind === "PROJECT_ACCOUNTANT") {
    const m = snapshot.metric_scores_json as Partial<AccountingKpiProjectAccountantMetrics>;
    const out: AccountingKpiMetricDisplayRow[] = [];
    if (m.workday_publish_timeliness) {
      const x = m.workday_publish_timeliness;
      out.push({
        key: "workday_publish_timeliness",
        label: x.label || "1. Đúng hạn chốt công & mở check công",
        score: x.score,
        weight: x.weight,
        summary: x.no_data
          ? "Chưa phát sinh dự án trong kỳ"
          : `${x.on_time_count}/${x.total_count} dự án đúng hạn (Trễ: ${x.late_count}, Chưa xong: ${x.missing_count})`,
      });
    }
    if (m.workday_check_and_dispute_sla) {
      const x = m.workday_check_and_dispute_sla;
      out.push({
        key: "workday_check_and_dispute_sla",
        label: x.label || "2. Đúng hạn check công & xử lý khiếu nại",
        score: x.score,
        weight: x.weight,
        summary: x.no_data
          ? "Chưa phát sinh dữ liệu check công"
          : `Check công: ${x.check_on_time_count}/${x.check_on_time_count + x.check_late_count + x.check_missing_count} · Khiếu nại SLA: ${x.dispute_on_time_count}/${x.dispute_total_count}`,
      });
    }
    if (m.payslip_publish_timeliness) {
      const x = m.payslip_publish_timeliness;
      out.push({
        key: "payslip_publish_timeliness",
        label: x.label || "3. Đúng hạn phát hành bảng lương",
        score: x.score,
        weight: x.weight,
        summary: x.no_data
          ? "Chưa phát sinh kỳ bảng lương"
          : `${x.on_time_count}/${x.total_count} dự án đúng hạn (Trễ: ${x.late_count}, Chưa xong: ${x.missing_count})`,
      });
    }
    if (m.payroll_and_advance_accuracy) {
      const x = m.payroll_and_advance_accuracy;
      out.push({
        key: "payroll_and_advance_accuracy",
        label: x.label || "4. Độ chính xác bảng lương & đối khớp ứng lương",
        score: x.score,
        weight: x.weight,
        summary: x.no_data
          ? "Chưa phát sinh dòng bảng lương"
          : `Lỗi: ${x.error_rows}/${x.total_rows} dòng (Lệch ứng: ${x.advance_mismatch_rows}, Chưa khớp: ${x.unmatched_rows})`,
      });
    }
    if (m.advance_approval_and_vendor_reconcile) {
      const x = m.advance_approval_and_vendor_reconcile;
      out.push({
        key: "advance_approval_and_vendor_reconcile",
        label: x.label || "5. Đúng hạn duyệt ứng lương & đối soát Vendor",
        score: x.score,
        weight: x.weight,
        summary: x.no_data
          ? "Chưa phát sinh đơn ứng / đối soát"
          : `Ứng lương ≤${x.sla_hours}h: ${x.advance_on_time_count}/${x.advance_total_count} · Vendor: ${x.vendor_reconcile_done_count}/${x.vendor_reconcile_total_count}`,
      });
    }
    return out;
  }

  const m = snapshot.metric_scores_json as Partial<AccountingKpiDisbursingAccountantMetrics>;
  const out: AccountingKpiMetricDisplayRow[] = [];
  if (m.payroll_payout_timeliness) {
    const x = m.payroll_payout_timeliness;
    out.push({
      key: "payroll_payout_timeliness",
      label: x.label || "1. Đúng hạn chi thanh toán lương dự án",
      score: x.score,
      weight: x.weight,
      summary: x.no_data
        ? "Chưa phát sinh dự án chi lương"
        : `${x.on_time_count}/${x.total_count} dự án đúng hạn (Trễ: ${x.late_count}, Chưa chi: ${x.unpaid_count})`,
      note: `Đã đính kèm UNC: ${x.payment_evidence_count}/${x.total_count} dự án (tham khảo)`,
    });
  }
  if (m.salary_advance_disbursement_sla) {
    const x = m.salary_advance_disbursement_sla;
    out.push({
      key: "salary_advance_disbursement_sla",
      label: x.label || "2. Đúng hạn giải ngân ứng lương NLĐ",
      score: x.score,
      weight: x.weight,
      summary: x.no_data
        ? "Chưa phát sinh đơn ứng lương đã duyệt"
        : `Đúng hạn ≤${x.sla_hours}h: ${x.on_time_count}/${x.total_count} (Trễ: ${x.late_count}, Chưa chi: ${x.unpaid_count})`,
      note:
        x.optional_bill_penalty_applied === false
          ? `Chỉ chấm đúng hạn giải ngân (không trừ điểm ảnh bill tùy chọn · Đã tải bill: ${x.bill_uploaded_count}/${x.total_count})`
          : undefined,
    });
  }
  if (m.vendor_ap_tax_and_disburse_tasks) {
    const x = m.vendor_ap_tax_and_disburse_tasks;
    out.push({
      key: "vendor_ap_tax_and_disburse_tasks",
      label: x.label || "3. Đúng hạn công nợ Vendor, Thuế & phiếu chi",
      score: x.score,
      weight: x.weight,
      summary: x.no_data
        ? "Chưa phát sinh công nợ / phiếu chi"
        : `Vendor AP: ${x.vendor_ap_on_time_count}/${x.vendor_ap_total_count} · Thuế: ${x.tax_settled_count}/${x.tax_total_count} · Phiếu chi: ${x.disburse_task_on_time_count}/${x.disburse_task_total_count}`,
    });
  }
  return out;
}

export function isProjectAccountantBreakdown(
  roleKind: AccountingKpiRoleKind,
  items: readonly (ProjectAccountantBreakdownItem | DisbursingAccountantBreakdownItem)[],
): items is readonly ProjectAccountantBreakdownItem[] {
  return roleKind === "PROJECT_ACCOUNTANT" && Array.isArray(items);
}

export function summarizeAccountingKpiSnapshots(
  snapshots: readonly AccountingKpiSnapshot[],
): {
  totalCount: number;
  avgScore: number;
  projectAccountantCount: number;
  disbursingAccountantCount: number;
  staleCount: number;
  lockedCount: number;
} {
  let sum = 0;
  let projectAccountantCount = 0;
  let disbursingAccountantCount = 0;
  let staleCount = 0;
  let lockedCount = 0;
  for (const s of snapshots) {
    sum += Number(s.total_score ?? 0);
    if (s.role_kind === "PROJECT_ACCOUNTANT") projectAccountantCount += 1;
    else disbursingAccountantCount += 1;
    if (s.is_stale) staleCount += 1;
    if (s.is_locked) lockedCount += 1;
  }
  return {
    totalCount: snapshots.length,
    avgScore: snapshots.length > 0 ? Number((sum / snapshots.length).toFixed(2)) : 0,
    projectAccountantCount,
    disbursingAccountantCount,
    staleCount,
    lockedCount,
  };
}

export { accountingKpiGradeLabel, accountingKpiRoleLabel };

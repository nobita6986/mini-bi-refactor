"use client";

import { useMemo } from "react";
import Link from "next/link";
import { ArrowLeft, Download, Printer } from "lucide-react";

import { BiBrandLogo } from "@/components/appearance/bi-brand-logo";
import { Button, buttonClasses } from "@/components/ui/button";
import { PageShell } from "@/components/ui/page-shell";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import {
  DEFAULT_BI_LOGO_SRC,
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "@/lib/appearance/contract";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";
import type {
  PayoutSignSheetInput,
  PayoutSignSheetRow,
} from "@/lib/workday-payroll/weekly-payout-sheet-xlsx";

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

type ComputedPrintRow = {
  stt: number;
  employeeCode: string;
  workerCode: string;
  workerName: string;
  recruiterName: string;
  hireDate: string;
  workQuantity: number;
  workUnit: "hours" | "days";
  salarySubtotalVnd: number;
  allowanceBonusVnd: number;
  grossWithAllowanceVnd: number;
  totalDeductionVnd: number;
  netPayVnd: number;
  warningText: string;
  hasWarning: boolean;
  pmGuaranteed: boolean;
};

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

function formatVnd(amount: number): string {
  return Math.round(amount).toLocaleString("en-US");
}

function formatQuantity(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return rounded.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isWeeklyKind(kind?: string | null): boolean {
  return typeof kind === "string" && kind.trim().toUpperCase() === "WEEKLY";
}

function buildTitle(data: PayoutSignSheetInput): string {
  const projectUpper = (
    cleanText(data.project_name) ||
    cleanText(data.project_id) ||
    "DỰ ÁN"
  ).toLocaleUpperCase("vi-VN");

  if (isWeeklyKind(data.batch_kind)) {
    const subperiodLabel =
      cleanText(data.subperiod_label) ||
      (data.subperiod_start_date && data.subperiod_end_date
        ? `${formatVnDate(data.subperiod_start_date, "")} – ${formatVnDate(data.subperiod_end_date, "")}`
        : cleanText(data.period_label) ||
          cleanText(data.period_code) ||
          "KỲ TUẦN HIỆN TẠI");
    return `GIẤY KÝ NHẬN LƯƠNG TUẦN ${projectUpper} — ${subperiodLabel.toLocaleUpperCase("vi-VN")}`;
  }

  const rawPeriod =
    cleanText(data.period_label) || cleanText(data.period_code) || "HIỆN TẠI";
  const periodUpper = (rawPeriod.replace(/^tháng\s+/i, "").trim() || rawPeriod).toLocaleUpperCase(
    "vi-VN",
  );
  return `GIẤY KÝ NHẬN LƯƠNG THÁNG ${periodUpper} — ${projectUpper}`;
}

function buildWarning(row: PayoutSignSheetRow): {
  text: string;
  hasWarning: boolean;
} {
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
  if (!hasWarning) return { text: "", hasWarning: false };

  const labels: string[] = [];
  const seen = new Set<string>();
  for (const code of rawCodes) {
    const label = HOLDBACK_WARNING_LABELS[code.toUpperCase()] ?? code;
    if (!seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }

  const parts: string[] = [];
  if (labels.length > 0 && pmGuaranteed) {
    parts.push(
      `⚠ ${labels.join("; ")} — QLDA bảo lãnh${guaranteeNote ? `: ${guaranteeNote}` : ""}`,
    );
  } else if (labels.length > 0) {
    parts.push(`⚠ ${labels.join("; ")}`);
  } else if (pmGuaranteed) {
    parts.push(
      `⚠ QLDA bảo lãnh gối công${guaranteeNote ? `: ${guaranteeNote}` : ""}`,
    );
  }

  if (transitionNote) {
    parts.push(`${parts.length === 0 ? "⚠ " : ""}Chuyển chế độ: ${transitionNote}`);
  }

  return { text: parts.join(" · "), hasWarning: true };
}

function statusBadgeLabel(status?: string | null): string {
  switch (cleanText(status).toUpperCase()) {
    case "PAID":
      return "Đã chi lương";
    case "PUBLISHED":
      return "Đã phát hành";
    case "VALIDATED":
      return "Đã kiểm tra";
    case "DRAFT":
      return "Bản nháp";
    case "REJECTED":
      return "Đã từ chối";
    default:
      return cleanText(status) || "Đợt lương";
  }
}

export type WorkdayPayrollSignSheetPrintViewProps = {
  data: PayoutSignSheetInput;
  branding?: Partial<OrgBrandingIdentity> | null;
  logoUrl?: string | null;
  backHref?: string;
  downloadXlsxHref?: string | null;
};

export function WorkdayPayrollSignSheetPrintView({
  data,
  branding = null,
  logoUrl = null,
  backHref,
  downloadXlsxHref,
}: WorkdayPayrollSignSheetPrintViewProps) {
  const ctxBranding = useOrgBranding();
  const resolvedBrand = useMemo(
    () => resolveBrandingIdentity(branding ?? ctxBranding),
    [branding, ctxBranding],
  );

  const computed = useMemo(() => {
    const rows: ComputedPrintRow[] = [];
    let guaranteedCount = 0;
    let totalWorkQuantity = 0;
    let sawHours = false;
    let sawDays = false;
    let totalSalarySubtotal = 0;
    let totalAllowance = 0;
    let totalGross = 0;
    let totalDeduction = 0;
    let totalNet = 0;

    data.rows.forEach((row, idx) => {
      const hours = toFiniteNumber(row.total_work_hours);
      const workdays = toFiniteNumber(row.total_workdays);
      let workQuantity = 0;
      let workUnit: "hours" | "days" = "days";
      if (hours !== null && (hours > 0 || workdays === null)) {
        workQuantity = Math.round(hours * 100) / 100;
        workUnit = "hours";
        sawHours = true;
      } else if (workdays !== null) {
        workQuantity = Math.round(workdays * 100) / 100;
        workUnit = "days";
        sawDays = true;
      }

      const allowance = roundVnd(row.allowance_bonus_vnd);
      const explicitSubtotal = toFiniteNumber(row.salary_subtotal_vnd);
      const explicitGross = toFiniteNumber(row.gross_income_vnd);
      const basePlusOt =
        roundVnd(row.base_salary_vnd) + roundVnd(row.overtime_salary_vnd);

      const salarySubtotal =
        explicitSubtotal !== null
          ? Math.round(explicitSubtotal)
          : basePlusOt > 0
            ? basePlusOt
            : explicitGross !== null
              ? Math.round(explicitGross) - allowance
              : 0;
      const grossWithAllowance =
        explicitGross !== null
          ? Math.round(explicitGross)
          : salarySubtotal + allowance;

      const explicitDeduction = toFiniteNumber(row.total_deduction_vnd);
      const rowDeduction =
        explicitDeduction !== null
          ? Math.round(explicitDeduction)
          : roundVnd(row.advance_deduction_vnd) +
            roundVnd(row.other_deduction_vnd);
      const netPay = roundVnd(row.net_pay_vnd);

      const { text: warningText, hasWarning } = buildWarning(row);
      const pmGuaranteed = row.pm_guaranteed === true;
      if (pmGuaranteed) guaranteedCount += 1;

      totalWorkQuantity = Math.round((totalWorkQuantity + workQuantity) * 100) / 100;
      totalSalarySubtotal += salarySubtotal;
      totalAllowance += allowance;
      totalGross += grossWithAllowance;
      totalDeduction += rowDeduction;
      totalNet += netPay;

      rows.push({
        stt:
          typeof row.stt === "number" && Number.isFinite(row.stt) && row.stt > 0
            ? Math.trunc(row.stt)
            : idx + 1,
        employeeCode: cleanText(row.employee_code),
        workerCode: cleanText(row.worker_code),
        workerName: cleanText(row.worker_name),
        recruiterName: cleanText(row.recruiter_name),
        hireDate: formatVnDate(row.hire_date, ""),
        workQuantity,
        workUnit,
        salarySubtotalVnd: salarySubtotal,
        allowanceBonusVnd: allowance,
        grossWithAllowanceVnd: grossWithAllowance,
        totalDeductionVnd: rowDeduction,
        netPayVnd: netPay,
        warningText,
        hasWarning,
        pmGuaranteed,
      });
    });

    const workUnitSummary: "hours" | "days" | "mixed" =
      sawHours && sawDays ? "mixed" : sawHours ? "hours" : "days";

    return {
      rows,
      guaranteedCount,
      totalWorkQuantity,
      workUnitSummary,
      totalSalarySubtotal,
      totalAllowance,
      totalGross,
      totalDeduction,
      totalNet,
    };
  }, [data.rows]);

  const titleText = useMemo(() => buildTitle(data), [data]);
  const batchRef =
    cleanText(data.batch_code) ||
    (cleanText(data.payslip_batch_id)
      ? cleanText(data.payslip_batch_id).slice(0, 8).toUpperCase()
      : "—");
  const revisionLabel =
    typeof data.revision === "number" && data.revision >= 1
      ? `Rev ${data.revision}`
      : "";
  const pmName = cleanText(data.pm_display_name) || "—";
  const accountantName = cleanText(data.accountant_display_name) || "—";
  const disburserName = cleanText(data.disburser_display_name) || "—";

  const resolvedBackHref =
    backHref ??
    `/finance/workday-payroll?projectId=${encodeURIComponent(data.project_id)}`;
  const resolvedDownloadHref =
    downloadXlsxHref !== undefined
      ? downloadXlsxHref
      : data.payslip_batch_id
        ? `/api/workday-payroll/payslips/${encodeURIComponent(data.payslip_batch_id)}/sign-sheet`
        : null;

  const handlePrint = () => {
    if (typeof window !== "undefined" && typeof window.print === "function") {
      window.print();
    }
  };

  return (
    <PageShell
      dataTestId="workday-payroll-sign-sheet-page"
      className="payout-print-shell max-w-[1400px]"
    >
      <style>{`
        @page {
          size: A4 landscape;
          margin: 8mm 10mm;
        }
        @media print {
          .payout-screen-only {
            display: none !important;
          }
          .payout-print-shell {
            max-width: 100% !important;
            width: 100% !important;
            padding: 0 !important;
            margin: 0 !important;
            overflow: visible !important;
          }
          .payout-print-sheet {
            background: #ffffff !important;
            color: #0f172a !important;
            border: none !important;
            border-radius: 0 !important;
            box-shadow: none !important;
            padding: 0 !important;
            width: 100% !important;
          }
          .payout-print-table {
            width: 100% !important;
            border-collapse: collapse !important;
            font-size: 9px !important;
          }
          .payout-print-table thead {
            display: table-header-group !important;
          }
          .payout-print-table tr {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
          .payout-print-table th,
          .payout-print-table td {
            border: 1px solid #64748b !important;
            color: #0f172a !important;
            padding: 3px 4px !important;
          }
          .payout-print-table th {
            background: #e2e8f0 !important;
            print-color-adjust: exact;
            -webkit-print-color-adjust: exact;
          }
          .payout-warning-cell {
            background: #fef3c7 !important;
            color: #92400e !important;
            print-color-adjust: exact;
            -webkit-print-color-adjust: exact;
          }
          .payout-total-row td {
            background: #f1f5f9 !important;
            font-weight: 700 !important;
            print-color-adjust: exact;
            -webkit-print-color-adjust: exact;
          }
          .payout-signature-block {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
        }
      `}</style>

      {/* Screen-only Action Bar */}
      <div className="payout-screen-only flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Link
          href={resolvedBackHref}
          className="inline-flex min-h-11 sm:min-h-9 items-center gap-1.5 rounded text-xs sm:text-sm font-medium text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Quay lại Bảng công &amp; Lương
        </Link>

        <div className="flex flex-wrap items-center gap-2">
          {resolvedDownloadHref ? (
            <a
              href={resolvedDownloadHref}
              data-testid="payout-sign-sheet-download-xlsx"
              className={buttonClasses({ variant: "secondary", size: "md" })}
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Xuất Excel (.xlsx)
            </a>
          ) : null}

          <Button
            type="button"
            variant="primary"
            data-testid="payout-sign-sheet-print-btn"
            onClick={handlePrint}
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            In A4 Ngang
          </Button>
        </div>
      </div>

      {/* Printable A4 Landscape Sheet */}
      <article
        aria-label={titleText}
        data-testid="workday-payroll-sign-sheet"
        className="payout-print-sheet space-y-3 rounded-xl border border-border bg-surface p-4 sm:p-5 text-foreground shadow-xs"
      >
        {/* Org Header */}
        <header className="flex items-center justify-between gap-3 border-b border-border pb-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <BiBrandLogo
              defaultName={resolvedBrand.brandName}
              defaultLogoSrc={logoUrl || DEFAULT_BI_LOGO_SRC}
              logoAlt={resolvedBrand.brandName}
              logoWidth={44}
              logoHeight={34}
              className="h-8 w-auto shrink-0 object-contain"
              showName={false}
            />
            <div className="min-w-0">
              <p className="truncate text-xs font-bold uppercase tracking-wide text-foreground">
                {resolvedBrand.companyLegalName}
              </p>
              <p className="text-[10px] text-muted">
                Hệ thống {resolvedBrand.brandName} BI · Biểu mẫu ký nhận lương
              </p>
            </div>
          </div>

          <div className="shrink-0 text-right text-[11px] leading-tight">
            <div className="font-mono font-semibold text-foreground">
              Mã đợt: {batchRef}
              {revisionLabel ? ` (${revisionLabel})` : ""} ·{" "}
              {statusBadgeLabel(data.status)}
            </div>
            <div className="font-mono text-[10px] text-muted">
              {data.created_at
                ? `Lập: ${formatVnDateTime(data.created_at)}`
                : ""}
              {data.paid_at
                ? `${data.created_at ? " · " : ""}Chi: ${formatVnDateTime(data.paid_at)}`
                : ""}
            </div>
          </div>
        </header>

        {/* Dynamic Title + Subtitle */}
        <section className="space-y-0.5 text-center">
          <h1
            data-testid="payout-sign-sheet-title"
            className="text-sm sm:text-base font-bold uppercase tracking-tight text-foreground"
          >
            {titleText}
          </h1>
          <p
            data-testid="payout-sign-sheet-subtitle"
            className="text-[11px] text-muted"
          >
            Mã đợt: <strong className="text-foreground">{batchRef}</strong>
            {revisionLabel ? ` (${revisionLabel})` : ""} · QLDA phụ trách:{" "}
            <strong className="text-foreground">{pmName}</strong> · Kế toán lập:{" "}
            <strong className="text-foreground">{accountantName}</strong> · Tổng
            NLĐ:{" "}
            <strong className="text-foreground">{computed.rows.length}</strong>
            {computed.guaranteedCount > 0 ? (
              <span className="font-semibold text-amber-800 dark:text-amber-300">
                {" "}
                (Có {computed.guaranteedCount} ca QLDA bảo lãnh gối công)
              </span>
            ) : null}
          </p>
        </section>

        {/* 14-Column Repeating-Header Print Table */}
        <div className="overflow-x-auto print:overflow-visible">
          <table className="payout-print-table w-full border-collapse text-[11px] leading-snug">
            <thead>
              <tr className="bg-surface-muted text-foreground">
                <th className="border border-border px-1.5 py-2 text-center font-semibold w-9">
                  STT
                </th>
                <th className="border border-border px-1.5 py-2 text-center font-semibold w-20">
                  Mã NV
                </th>
                <th className="border border-border px-1.5 py-2 text-center font-semibold w-20">
                  Mã NLĐ
                </th>
                <th className="border border-border px-2 py-2 text-left font-semibold min-w-[130px]">
                  Họ và tên
                </th>
                <th className="border border-border px-1.5 py-2 text-left font-semibold min-w-[105px]">
                  Người tuyển
                </th>
                <th className="border border-border px-1.5 py-2 text-center font-semibold w-20">
                  Ngày vào
                </th>
                <th className="border border-border px-1.5 py-2 text-right font-semibold w-20">
                  Tổng giờ / Công
                </th>
                <th className="border border-border px-1.5 py-2 text-right font-semibold w-24">
                  Tổng lương
                </th>
                <th className="border border-border px-1.5 py-2 text-right font-semibold w-24">
                  Thưởng CC / Phụ cấp
                </th>
                <th className="border border-border px-1.5 py-2 text-right font-semibold w-24">
                  Tổng lương + PC
                </th>
                <th className="border border-border px-1.5 py-2 text-right font-semibold w-24">
                  Khấu trừ / Đã ứng
                </th>
                <th className="border border-border px-1.5 py-2 text-right font-bold w-24">
                  Thực nhận
                </th>
                <th className="border border-border px-2 py-2 text-left font-semibold min-w-[165px]">
                  Cảnh báo / Bảo lãnh QLDA
                </th>
                <th className="border border-border px-2 py-2 text-center font-semibold min-w-[115px]">
                  Ký nhận
                </th>
              </tr>
            </thead>

            <tbody>
              {computed.rows.map((row) => (
                <tr
                  key={`${row.stt}-${row.workerCode || row.employeeCode || row.workerName}`}
                  className="align-middle"
                >
                  <td className="border border-border px-1.5 py-2 text-center tabular-nums">
                    {row.stt}
                  </td>
                  <td className="border border-border px-1.5 py-2 font-mono text-[10px]">
                    {row.employeeCode || "—"}
                  </td>
                  <td className="border border-border px-1.5 py-2 font-mono text-[10px]">
                    {row.workerCode || "—"}
                  </td>
                  <td className="border border-border px-2 py-2 font-medium">
                    {row.workerName}
                  </td>
                  <td className="border border-border px-1.5 py-2">
                    {row.recruiterName || "—"}
                  </td>
                  <td className="border border-border px-1.5 py-2 text-center tabular-nums whitespace-nowrap">
                    {row.hireDate || "—"}
                  </td>
                  <td className="border border-border px-1.5 py-2 text-right tabular-nums whitespace-nowrap">
                    {formatQuantity(row.workQuantity)}{" "}
                    <span className="text-[10px] text-muted">
                      {row.workUnit === "hours" ? "giờ" : "công"}
                    </span>
                  </td>
                  <td className="border border-border px-1.5 py-2 text-right tabular-nums">
                    {formatVnd(row.salarySubtotalVnd)}
                  </td>
                  <td className="border border-border px-1.5 py-2 text-right tabular-nums">
                    {formatVnd(row.allowanceBonusVnd)}
                  </td>
                  <td className="border border-border px-1.5 py-2 text-right tabular-nums">
                    {formatVnd(row.grossWithAllowanceVnd)}
                  </td>
                  <td className="border border-border px-1.5 py-2 text-right tabular-nums">
                    {formatVnd(row.totalDeductionVnd)}
                  </td>
                  <td className="border border-border px-1.5 py-2 text-right font-bold tabular-nums">
                    {formatVnd(row.netPayVnd)}
                  </td>
                  <td
                    data-warning={row.hasWarning ? "true" : "false"}
                    className={
                      row.hasWarning
                        ? "payout-warning-cell border border-border bg-amber-100/90 px-2 py-2 text-[10px] font-medium text-amber-900 dark:bg-amber-950/50 dark:text-amber-200"
                        : "border border-border px-2 py-2 text-[10px] text-muted"
                    }
                  >
                    {row.warningText}
                  </td>
                  <td className="border border-border px-2 py-2 min-h-9 h-9">
                    {/* Empty box for physical worker signature */}
                  </td>
                </tr>
              ))}

              {/* Summary Footer Row (placed at end of tbody so it prints once after all rows) */}
              <tr
                data-testid="payout-sign-sheet-total-row"
                className="payout-total-row bg-surface-muted font-bold text-foreground"
              >
                <td
                  colSpan={6}
                  className="border border-border px-2 py-2 text-center uppercase"
                >
                  TỔNG CỘNG ({computed.rows.length} NLĐ)
                </td>
                <td className="border border-border px-1.5 py-2 text-right tabular-nums whitespace-nowrap">
                  {formatQuantity(computed.totalWorkQuantity)}
                  {computed.workUnitSummary === "hours"
                    ? " giờ"
                    : computed.workUnitSummary === "days"
                      ? " công"
                      : ""}
                </td>
                <td className="border border-border px-1.5 py-2 text-right tabular-nums">
                  {formatVnd(computed.totalSalarySubtotal)}
                </td>
                <td className="border border-border px-1.5 py-2 text-right tabular-nums">
                  {formatVnd(computed.totalAllowance)}
                </td>
                <td className="border border-border px-1.5 py-2 text-right tabular-nums">
                  {formatVnd(computed.totalGross)}
                </td>
                <td className="border border-border px-1.5 py-2 text-right tabular-nums">
                  {formatVnd(computed.totalDeduction)}
                </td>
                <td className="border border-border px-1.5 py-2 text-right tabular-nums">
                  {formatVnd(computed.totalNet)}
                </td>
                <td className="border border-border px-2 py-2 text-left text-[10px] font-semibold">
                  {computed.guaranteedCount > 0
                    ? `${computed.guaranteedCount} ca QLDA bảo lãnh`
                    : ""}
                </td>
                <td className="border border-border px-2 py-2" />
              </tr>
            </tbody>
          </table>
        </div>

        {/* 3-Party Signature Block */}
        <footer
          aria-label="Khối chữ ký xác nhận 3 bên"
          data-testid="payout-sign-sheet-signatures"
          className="payout-signature-block space-y-2 pt-2"
        >
          <div className="text-right text-[11px] italic text-muted">
            Ngày …… tháng …… năm 20……
          </div>

          <div className="grid grid-cols-3 gap-4 text-center">
            <div className="rounded border border-dashed border-border px-3 py-2">
              <p className="text-xs font-bold uppercase text-foreground">
                Người lập biểu (Kế toán)
              </p>
              <p className="text-[10px] italic text-muted">
                (Ký, ghi rõ họ tên)
              </p>
              <div className="h-14" />
              <p className="text-xs font-semibold text-foreground">
                {accountantName === "—" ? "………………………………" : accountantName}
              </p>
            </div>

            <div className="rounded border border-dashed border-border px-3 py-2">
              <p className="text-xs font-bold uppercase text-foreground">
                Quản lý dự án phát lương &amp; bảo lãnh
              </p>
              <p className="text-[10px] italic text-muted">
                (Ký xác nhận phát lương &amp; bảo lãnh gối công)
              </p>
              <div className="h-14" />
              <p className="text-xs font-semibold text-foreground">
                {pmName === "—" ? "………………………………" : pmName}
              </p>
            </div>

            <div className="rounded border border-dashed border-border px-3 py-2">
              <p className="text-xs font-bold uppercase text-foreground">
                Thủ quỹ / Kế toán chi tiền
              </p>
              <p className="text-[10px] italic text-muted">
                (Ký, ghi rõ họ tên)
              </p>
              <div className="h-14" />
              <p className="text-xs font-semibold text-foreground">
                {disburserName === "—" ? "………………………………" : disburserName}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[10px] text-muted">
            <span className="font-mono">
              Batch ID: {data.payslip_batch_id ?? "—"}
              {revisionLabel ? ` (${revisionLabel})` : ""}
            </span>
            <span>
              Giấy ký nhận nội bộ — chỉ có giá trị đối chiếu khi có đủ chữ ký
              xác nhận.
            </span>
          </div>
        </footer>
      </article>
    </PageShell>
  );
}

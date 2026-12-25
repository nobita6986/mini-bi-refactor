"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Printer, RefreshCw } from "lucide-react";

import { BiBrandLogo } from "@/components/appearance/bi-brand-logo";
import { Alert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageShell } from "@/components/ui/page-shell";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import type {
  SalaryAdvanceEvidenceReviewState,
  SalaryAdvancePaymentMethod,
  SalaryAdvanceQueue,
  SalaryAdvanceRequestState,
  SalaryAdvanceRequestSummary,
} from "@/lib/salary-advance/salary-advance-contract";
import {
  MAX_SALARY_ADVANCE_BATCH_PRINT_ROWS,
  createLatestRequestTracker,
  fetchSalaryAdvanceRequestListPage,
  filterSalaryAdvanceBatchPrintRows,
  formatDateTimeVi,
  formatSalaryAdvanceVoucherCode,
  formatVietnamDateLineVi,
  formatVndAmount,
  formatVndAmountInWordsVi,
  formatWorkDateVi,
  getPaymentMethodMeta,
  getRequestStateMeta,
} from "@/lib/salary-advance/salary-advance-ui-model";

import styles from "./salary-advance-voucher.module.css";
import { SalaryAdvanceVoucherSheet } from "./salary-advance-voucher-view";

export type SalaryAdvanceBatchPrintViewProps = {
  queue: Extract<SalaryAdvanceQueue, "PM" | "ACCOUNTANT" | "SUPERVISORY">;
  projectFilter: string;
  createdByFilter: string;
  requestStateFilter: "ALL" | SalaryAdvanceRequestState;
  evidenceStateFilter: "ALL" | SalaryAdvanceEvidenceReviewState;
  paymentMethodFilter: "ALL" | SalaryAdvancePaymentMethod;
  executedOnly: boolean;
  fromDate: string;
  toDate: string;
  search: string;
  initialIncludeCover: boolean;
};

const MAX_SCAN_PAGES = 6;

export function SalaryAdvanceBatchPrintView({
  queue,
  projectFilter,
  createdByFilter,
  requestStateFilter,
  evidenceStateFilter,
  paymentMethodFilter,
  executedOnly,
  fromDate,
  toDate,
  search,
  initialIncludeCover,
}: SalaryAdvanceBatchPrintViewProps) {
  const { brandName, companyLegalName } = useOrgBranding();
  const [reloadNonce, setReloadNonce] = useState(0);
  const [includeCover, setIncludeCover] = useState(initialIncludeCover);
  const [vouchersPerPage, setVouchersPerPage] = useState<1 | 2>(2);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [items, setItems] = useState<SalaryAdvanceRequestSummary[]>([]);
  const [totalAmountVnd, setTotalAmountVnd] = useState("0");
  const [truncated, setTruncated] = useState(false);
  const [totalMatched, setTotalMatched] = useState(0);
  const [generatedAtIso, setGeneratedAtIso] = useState<string>(() =>
    new Date().toISOString()
  );

  useEffect(() => {
    let cancelled = false;
    const tracker = createLatestRequestTracker();

    async function loadBatch() {
      await Promise.resolve();
      if (cancelled) return;
      setLoading(true);
      setErrorMsg(null);

      try {
        const collected: SalaryAdvanceRequestSummary[] = [];
        const seenCursors = new Set<string>();
        let cursor: string | null = null;
        let hasMoreRaw = false;

        for (let pageIdx = 0; pageIdx < MAX_SCAN_PAGES; pageIdx += 1) {
          const ticket = tracker.begin();
          const outcome = await fetchSalaryAdvanceRequestListPage({
            queue,
            projectFilter,
            createdByFilter,
            requestStateFilter,
            evidenceStateFilter,
            appliedSearch: search,
            cursor,
            append: pageIdx > 0,
            includeBadge: false,
            pageSize: 100,
            ticket,
          });
          if (cancelled || outcome.status === "stale") return;
          if (outcome.status === "error") {
            setErrorMsg(outcome.message);
            setLoading(false);
            return;
          }

          collected.push(...outcome.data.requests);
          const previewFiltered = filterSalaryAdvanceBatchPrintRows(collected, {
            executedOnly,
            paymentMethodFilter,
            fromDate,
            toDate,
            maxRows: MAX_SALARY_ADVANCE_BATCH_PRINT_ROWS,
          });

          if (previewFiltered.truncated) {
            hasMoreRaw = true;
            break;
          }

          if (!outcome.data.has_more || !outcome.data.next_cursor) {
            hasMoreRaw = false;
            break;
          }
          if (seenCursors.has(outcome.data.next_cursor)) {
            hasMoreRaw = true;
            break;
          }
          seenCursors.add(outcome.data.next_cursor);
          cursor = outcome.data.next_cursor;
          hasMoreRaw = true;
        }

        if (cancelled) return;
        const result = filterSalaryAdvanceBatchPrintRows(collected, {
          executedOnly,
          paymentMethodFilter,
          fromDate,
          toDate,
          maxRows: MAX_SALARY_ADVANCE_BATCH_PRINT_ROWS,
        });
        setItems(result.items);
        setTotalAmountVnd(result.totalAmountVnd);
        setTotalMatched(result.totalMatched);
        setTruncated(result.truncated || hasMoreRaw);
        setGeneratedAtIso(new Date().toISOString());
        setLoading(false);
      } catch {
        if (cancelled) return;
        setErrorMsg("Không thể tải danh sách phiếu ứng lương để in hàng loạt.");
        setLoading(false);
      }
    }

    void loadBatch();
    return () => {
      cancelled = true;
      tracker.cancelAll();
    };
  }, [
    queue,
    projectFilter,
    createdByFilter,
    requestStateFilter,
    evidenceStateFilter,
    paymentMethodFilter,
    executedOnly,
    fromDate,
    toDate,
    search,
    reloadNonce,
  ]);

  const handlePrint = () => {
    if (typeof window !== "undefined" && typeof window.print === "function") {
      window.print();
    }
  };

  const totalAmountWords = formatVndAmountInWordsVi(totalAmountVnd);
  const filterTags: string[] = [];
  if (executedOnly) filterTags.push("Chỉ phiếu đã thực hiện");
  if (projectFilter !== "ALL") filterTags.push(`Dự án: ${projectFilter}`);
  if (paymentMethodFilter !== "ALL") {
    filterTags.push(getPaymentMethodMeta(paymentMethodFilter).label);
  }
  if (requestStateFilter !== "ALL") {
    filterTags.push(getRequestStateMeta(requestStateFilter).label);
  }
  if (fromDate || toDate) {
    filterTags.push(
      `Ngày tạo: ${fromDate ? formatWorkDateVi(fromDate) : "…"} – ${
        toDate ? formatWorkDateVi(toDate) : "…"
      }`
    );
  }
  if (search.trim()) {
    filterTags.push(`Tìm: "${search.trim()}"`);
  }

  return (
    <PageShell
      dataTestId="salary-advance-batch-print-page"
      className={`max-w-4xl ${styles.printContainer}`}
    >
      {/* Screen-only Action Bar */}
      <div
        className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-3 shadow-sm print:hidden ${styles.screenOnly}`}
      >
        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/salary-advances"
            className="inline-flex min-h-9 items-center gap-1.5 rounded text-xs sm:text-sm font-medium text-muted hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Quay lại Ứng lương NLĐ
          </Link>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-foreground">
            <input
              type="checkbox"
              checked={includeCover}
              onChange={(event) => setIncludeCover(event.target.checked)}
              data-testid="salary-advance-batch-include-cover-toggle"
              className="h-4 w-4 accent-[var(--primary)]"
            />
            In kèm Bảng kê tổng hợp
          </label>

          <div
            className="inline-flex items-center rounded-lg border border-border bg-surface-muted p-0.5 text-xs"
            data-testid="salary-advance-batch-layout-toggle"
          >
            <button
              type="button"
              onClick={() => setVouchersPerPage(2)}
              data-testid="salary-advance-batch-per-page-2"
              className={`rounded-md px-2 py-1 font-medium transition-colors ${
                vouchersPerPage === 2
                  ? "bg-surface text-foreground shadow-sm"
                  : "text-muted hover:text-foreground"
              }`}
            >
              2 phiếu / A4 (tiết kiệm giấy)
            </button>
            <button
              type="button"
              onClick={() => setVouchersPerPage(1)}
              data-testid="salary-advance-batch-per-page-1"
              className={`rounded-md px-2 py-1 font-medium transition-colors ${
                vouchersPerPage === 1
                  ? "bg-surface text-foreground shadow-sm"
                  : "text-muted hover:text-foreground"
              }`}
            >
              1 phiếu / A4
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!loading && items.length > 0 ? (
            <StatusBadge tone="primary">
              {items.length} phiếu · {formatVndAmount(totalAmountVnd)}
            </StatusBadge>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Tải lại
          </Button>
          {items.length > 0 ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              data-testid="salary-advance-batch-print-btn"
              onClick={handlePrint}
            >
              <Printer className="h-4 w-4" aria-hidden="true" />
              In tất cả ({items.length} phiếu)
            </Button>
          ) : null}
        </div>
      </div>

      {truncated && !loading ? (
        <div className={`print:hidden ${styles.screenOnly}`}>
          <Alert
            tone="warning"
            title={`Giới hạn ${MAX_SALARY_ADVANCE_BATCH_PRINT_ROWS} phiếu mỗi đợt in`}
          >
            Bộ lọc khớp nhiều hơn {MAX_SALARY_ADVANCE_BATCH_PRINT_ROWS} phiếu
            (đang lấy {items.length} / {totalMatched}+ phiếu mới nhất). Vui lòng
            thu hẹp theo dự án hoặc khoảng ngày nếu cần in đầy đủ từng đợt nhỏ.
          </Alert>
        </div>
      ) : null}

      {errorMsg ? (
        <div className="space-y-3">
          <Alert
            tone="error"
            role="alert"
            title="Không thể tải dữ liệu in hàng loạt"
          >
            <p>{errorMsg}</p>
          </Alert>
          <Button
            type="button"
            variant="primary"
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Thử lại
          </Button>
        </div>
      ) : loading ? (
        <Card className="p-8 text-center">
          <p role="status" aria-live="polite" className="text-sm text-muted">
            Đang tổng hợp các phiếu ứng lương theo điều kiện lọc…
          </p>
        </Card>
      ) : items.length === 0 ? (
        <Card className="p-8 text-center space-y-2">
          <p className="text-base font-semibold text-foreground">
            Không có phiếu ứng lương nào khớp điều kiện lọc để in
          </p>
          <p className="text-xs text-muted">
            Hãy quay lại màn hình Ứng lương NLĐ và điều chỉnh lại dự án, trạng
            thái hoặc khoảng ngày.
          </p>
        </Card>
      ) : (
        <div className="space-y-6 print:space-y-0">
          {/* Optional Page 1: Batch Summary Cover Sheet */}
          {includeCover ? (
            <article
              aria-label="Bảng kê tổng hợp phiếu ứng lương"
              data-testid="salary-advance-batch-cover-sheet"
              className={`${styles.voucherSheet} ${styles.batchPageBreak} space-y-5`}
            >
              <header className="flex flex-col gap-3 border-b border-border pb-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex items-center gap-3">
                  <BiBrandLogo
                    defaultName={brandName}
                    defaultLogoSrc="/brand/hrpartner-logo.png"
                    logoAlt={brandName}
                    logoWidth={56}
                    logoHeight={44}
                    className="h-11 w-auto object-contain"
                    showName={false}
                  />
                  <div>
                    <p className="text-sm font-bold uppercase tracking-wide text-foreground">
                      {companyLegalName}
                    </p>
                    <p className="text-xs text-muted">
                      Hệ thống Quản trị Nội bộ BI · Bộ chứng từ Ứng lương NLĐ
                    </p>
                  </div>
                </div>

                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:text-right">
                  <dt className="text-muted">Số lượng phiếu:</dt>
                  <dd className="font-mono font-bold text-foreground">
                    {items.length} phiếu
                  </dd>
                  <dt className="text-muted">Thời điểm xuất in:</dt>
                  <dd className="font-mono text-foreground">
                    {formatDateTimeVi(generatedAtIso)}
                  </dd>
                </dl>
              </header>

              <section className="text-center space-y-1">
                <h1 className="text-lg sm:text-2xl font-bold uppercase tracking-tight text-foreground">
                  BẢNG KÊ TỔNG HỢP PHIẾU ỨNG LƯƠNG NLĐ
                </h1>
                <p className="text-xs sm:text-sm italic text-muted">
                  {formatVietnamDateLineVi(generatedAtIso)}
                </p>
                {filterTags.length > 0 ? (
                  <p className="text-xs text-muted">
                    Điều kiện lọc: {filterTags.join(" · ")}
                  </p>
                ) : null}
              </section>

              <table
                data-testid="salary-advance-batch-summary-table"
                className="w-full border-collapse border border-border text-xs"
              >
                <thead>
                  <tr className="border-b border-border bg-surface-muted text-[11px] uppercase text-muted">
                    <th className="border border-border px-2 py-2 text-center">
                      STT
                    </th>
                    <th className="border border-border px-2 py-2 text-left">
                      Số phiếu
                    </th>
                    <th className="border border-border px-2 py-2 text-left">
                      Người lao động
                    </th>
                    <th className="border border-border px-2 py-2 text-left">
                      Dự án
                    </th>
                    <th className="border border-border px-2 py-2 text-left">
                      Hình thức
                    </th>
                    <th className="border border-border px-2 py-2 text-left">
                      Trạng thái
                    </th>
                    <th className="border border-border px-2 py-2 text-right">
                      Số tiền (VNĐ)
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item, idx) => (
                    <tr key={item.request_id} className="border-b border-border">
                      <td className="border border-border px-2 py-1.5 text-center font-mono">
                        {idx + 1}
                      </td>
                      <td className="border border-border px-2 py-1.5 font-mono font-semibold whitespace-nowrap">
                        {formatSalaryAdvanceVoucherCode(item.request_id)}
                      </td>
                      <td className="border border-border px-2 py-1.5">
                        <div className="font-semibold text-foreground">
                          {item.worker_display_name}
                        </div>
                        <div className="font-mono text-[10px] text-muted">
                          {item.worker_employee_code}
                        </div>
                      </td>
                      <td className="border border-border px-2 py-1.5">
                        {item.project_display_name}
                      </td>
                      <td className="border border-border px-2 py-1.5 whitespace-nowrap">
                        {getPaymentMethodMeta(item.payment_method).shortLabel}
                      </td>
                      <td className="border border-border px-2 py-1.5 whitespace-nowrap">
                        {getRequestStateMeta(item.request_state).shortLabel}
                        {item.disbursed_at ? " · Đã chi" : ""}
                      </td>
                      <td className="border border-border px-2 py-1.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                        {formatVndAmount(item.requested_amount_vnd)}
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-surface-muted font-bold">
                    <td
                      colSpan={6}
                      className="border border-border px-2 py-2 text-right uppercase"
                    >
                      Tổng cộng ({items.length} phiếu)
                    </td>
                    <td
                      data-testid="salary-advance-batch-total-amount"
                      className="border border-border px-2 py-2 text-right font-mono text-sm tabular-nums whitespace-nowrap"
                    >
                      {formatVndAmount(totalAmountVnd)}
                    </td>
                  </tr>
                </tbody>
              </table>

              <p className="text-xs italic text-muted">
                Tổng số tiền bằng chữ:{" "}
                <strong className="not-italic text-foreground">
                  {totalAmountWords}
                </strong>
              </p>

              <footer
                aria-label="Khối chữ ký bàn giao bộ chứng từ"
                className={`pt-2 ${styles.signatureGrid}`}
              >
                <div className="rounded-lg border border-dashed border-border p-3 text-center">
                  <p className="text-xs font-bold uppercase text-foreground">
                    Kế toán dự án / Người lập
                  </p>
                  <p className="text-[11px] text-muted">
                    (Ký, ghi rõ họ tên)
                  </p>
                  <div className={styles.signatureSpace} />
                  <p className="text-xs text-muted">……………………………………</p>
                </div>

                <div className="rounded-lg border border-dashed border-border p-3 text-center">
                  <p className="text-xs font-bold uppercase text-foreground">
                    Quản lý dự án (QLDA)
                  </p>
                  <p className="text-[11px] text-muted">
                    (Ký xác nhận nhận bộ phiếu / tiền)
                  </p>
                  <div className={styles.signatureSpace} />
                  <p className="text-xs text-muted">……………………………………</p>
                </div>

                <div className="rounded-lg border border-dashed border-border p-3 text-center">
                  <p className="text-xs font-bold uppercase text-foreground">
                    Kiểm soát / Phê duyệt
                  </p>
                  <p className="text-[11px] text-muted">
                    (Ký, ghi rõ họ tên)
                  </p>
                  <div className={styles.signatureSpace} />
                  <p className="text-xs text-muted">……………………………………</p>
                </div>
              </footer>
            </article>
          ) : null}

          {/* Individual Vouchers: 2 per A4 (default, with cut line) or 1 per A4 */}
          {items.map((item, idx) => {
            const isLast = idx === items.length - 1;
            const shouldBreakAfter =
              !isLast &&
              (vouchersPerPage === 1 || idx % 2 === 1);
            const showCutDivider =
              !isLast && vouchersPerPage === 2 && idx % 2 === 0;
            return (
              <div
                key={item.request_id}
                className={shouldBreakAfter ? styles.batchPageBreak : ""}
              >
                <SalaryAdvanceVoucherSheet
                  request={item}
                  brandName={brandName}
                  companyLegalName={companyLegalName}
                  sheetIndexLabel={`${idx + 1}/${items.length}`}
                />
                {showCutDivider ? (
                  <div
                    aria-hidden="true"
                    className={styles.cutDivider}
                  >
                    Đường cắt đôi khổ A5
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </PageShell>
  );
}

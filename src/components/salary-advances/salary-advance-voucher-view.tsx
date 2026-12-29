"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Printer, RefreshCw } from "lucide-react";

import { BiBrandLogo } from "@/components/appearance/bi-brand-logo";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageShell } from "@/components/ui/page-shell";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import type {
  SalaryAdvanceRequestDetail,
  SalaryAdvanceRequestSummary,
  SalaryAdvanceWorker30dSummary,
} from "@/lib/salary-advance/salary-advance-contract";
import {
  formatDateTimeVi,
  formatSalaryAdvanceBorrowedIdBadge,
  formatSalaryAdvanceBorrowedIdReminder,
  formatSalaryAdvanceVoucherCode,
  formatVietnamDateLineVi,
  formatVndAmount,
  formatVndAmountInWordsVi,
  formatWorkDateVi,
  formatWorkerRecruiterLabel,
  getPaymentMethodMeta,
  getRequestStateMeta,
  resolveSalaryAdvanceActorDisplayName,
  resolveSalaryAdvanceVoucherAccountantName,
  salaryAdvanceErrorMessage,
} from "@/lib/salary-advance/salary-advance-ui-model";
import { formatVnDate } from "@/lib/vn-date-format";

import styles from "./salary-advance-voucher.module.css";

export function SalaryAdvanceVoucherSheet({
  request,
  summary30d = null,
  brandName,
  companyLegalName,
  className = "",
  sheetIndexLabel,
}: {
  request: SalaryAdvanceRequestSummary;
  summary30d?: SalaryAdvanceWorker30dSummary | null;
  brandName: string;
  companyLegalName: string;
  className?: string;
  sheetIndexLabel?: string;
}) {
  const voucherCode = formatSalaryAdvanceVoucherCode(request.request_id);
  const accountantName = resolveSalaryAdvanceVoucherAccountantName(request);
  const pmName = resolveSalaryAdvanceActorDisplayName(
    request.created_by_display_name
  );
  const paymentMeta = getPaymentMethodMeta(request.payment_method);
  const stateMeta = getRequestStateMeta(request.request_state);
  const isCashPayment = (request.payment_method ?? "CASH") === "CASH";
  const effectiveDateIso =
    request.disbursed_at ?? request.decided_at ?? request.created_at ?? null;
  const amountInWords = formatVndAmountInWordsVi(request.requested_amount_vnd);
  const borrowedBadge = formatSalaryAdvanceBorrowedIdBadge(request);
  const borrowedReminder = formatSalaryAdvanceBorrowedIdReminder(request);

  const statusLineParts = [
    paymentMeta.shortLabel,
    stateMeta.shortLabel,
    ...(request.disbursed_at ? ["Đã chi tiền"] : []),
    ...(borrowedBadge ? [borrowedBadge] : []),
  ];

  return (
    <article
      aria-label={`Phiếu ứng lương ${voucherCode} — ${request.worker_display_name}`}
      data-testid="salary-advance-printable-voucher"
      className={`${styles.voucherSheet} space-y-2.5 ${className}`.trim()}
    >
      {/* Compact Header: Logo + Company on left, Voucher Code + Timestamp on right */}
      <header className="flex items-center justify-between gap-3 border-b border-border pb-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <BiBrandLogo
            defaultName={brandName}
            defaultLogoSrc="/brand/hrpartner-logo.png"
            logoAlt={brandName}
            logoWidth={44}
            logoHeight={34}
            className="h-8 w-auto shrink-0 object-contain"
            showName={false}
          />
          <div className="min-w-0">
            <p className="truncate text-xs font-bold uppercase tracking-wide text-foreground">
              {companyLegalName}
            </p>
            <p className="text-[10px] text-muted">
              Hệ thống Quản trị Nội bộ BI · Ứng lương NLĐ
            </p>
          </div>
        </div>

        <div className="shrink-0 text-right text-[11px] leading-tight">
          <div
            data-testid="salary-advance-voucher-code"
            className="font-mono font-bold text-foreground"
          >
            Số: {voucherCode}
            {sheetIndexLabel ? ` (${sheetIndexLabel})` : ""}
          </div>
          <div className="font-mono text-[10px] text-muted">
            Tạo: {formatDateTimeVi(request.created_at)}
            {request.disbursed_at
              ? ` · Chi: ${formatDateTimeVi(request.disbursed_at)}`
              : request.decided_at
                ? ` · Duyệt: ${formatDateTimeVi(request.decided_at)}`
                : ""}
          </div>
        </div>
      </header>

      {/* Compact Centered Title + Date & Inline Status */}
      <section className="text-center leading-snug">
        <h1 className="text-sm sm:text-base font-bold uppercase tracking-tight text-foreground">
          PHIẾU ĐỀ NGHỊ &amp; CHI ỨNG LƯƠNG NGƯỜI LAO ĐỘNG
        </h1>
        <p className="text-[11px] text-muted">
          <span className="italic">
            {formatVietnamDateLineVi(effectiveDateIso)}
          </span>
          {" · "}
          <span className="font-semibold text-foreground">
            {statusLineParts.join(" · ")}
          </span>
        </p>
      </section>

      {/* Unified Compact Accounting Info Grid */}
      <section
        aria-label="Thông tin phiếu ứng lương"
        className="overflow-hidden rounded-lg border border-border text-xs"
      >
        <div className="grid grid-cols-2 divide-x divide-border border-b border-border">
          <div className="px-2.5 py-1.5">
            <span className="text-[10px] text-muted">Người lao động: </span>
            <strong
              data-testid="salary-advance-voucher-worker-name"
              className="text-foreground"
            >
              {request.worker_display_name}
            </strong>{" "}
            <span className="font-mono text-[11px] text-muted">
              ({request.worker_employee_code})
            </span>
          </div>
          <div className="px-2.5 py-1.5">
            <span className="text-[10px] text-muted">Dự án: </span>
            <strong
              data-testid="salary-advance-voucher-project"
              className="text-foreground"
            >
              {request.project_display_name}
            </strong>
          </div>
        </div>

        <div className="grid grid-cols-2 divide-x divide-border border-b border-border">
          <div className="px-2.5 py-1.5">
            <span className="text-[10px] text-muted">QLDA đề nghị: </span>
            <span className="font-medium text-foreground">{pmName ?? "—"}</span>
          </div>
          <div className="px-2.5 py-1.5">
            <span className="text-[10px] text-muted">Kế toán dự án: </span>
            <span className="font-medium text-foreground">
              {accountantName ?? "Chưa phân công"}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 divide-x divide-border border-b border-border text-[11px]">
          <div className="px-2.5 py-1">
            <span className="text-muted">Ngày đầu làm việc: </span>
            <span className="font-medium text-foreground">
              {formatWorkDateVi(request.worker_first_work_date)}
            </span>
            {" · "}
            <span className="text-muted">Tuyển dụng: </span>
            <span className="font-medium text-foreground">
              {formatWorkerRecruiterLabel({
                recruiterDisplayName: request.worker_recruiter_display_name,
                recruiterCode: request.worker_recruiter_code,
                providerType: request.worker_provider_type,
              })}
            </span>
          </div>
          <div className="px-2.5 py-1">
            {summary30d ? (
              <>
                <span className="text-muted">Đã ứng 30 ngày: </span>
                <strong className="text-foreground">
                  {summary30d.total_count} lần ·{" "}
                  {formatVndAmount(summary30d.total_amount_vnd)}
                </strong>
              </>
            ) : (
              <>
                <span className="text-muted">Mã dự án: </span>
                <span className="font-mono text-foreground">
                  {request.project_id}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Focal Amount & Payment Channel Band */}
        <div className={`${styles.amountBand} px-2.5 py-2 space-y-1`}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
            <div>
              <span className="text-[11px] font-semibold uppercase text-muted">
                Số tiền ứng:{" "}
              </span>
              <strong
                data-testid="salary-advance-voucher-amount"
                className="font-mono text-base font-extrabold tabular-nums text-foreground"
              >
                {formatVndAmount(request.requested_amount_vnd)}
              </strong>
            </div>
            <div
              data-testid="salary-advance-voucher-amount-words"
              className="text-[11px] text-muted"
            >
              Bằng chữ:{" "}
              <strong className="italic text-foreground">
                {amountInWords}
              </strong>
            </div>
          </div>

          <div className="text-[11px] text-foreground">
            <span className="text-muted">Phương thức: </span>
            <strong>
              {isCashPayment
                ? "Tiền mặt (QLDA nhận tiền chi trực tiếp cho NLĐ)"
                : "Chuyển khoản ngân hàng"}
            </strong>
            {request.payment_method === "BANK_TRANSFER" &&
            request.payment_destination_snapshot ? (
              <>
                {" — "}
                <span>
                  {request.payment_destination_snapshot.institution_name} · STK:{" "}
                  <strong className="font-mono">
                    {request.payment_destination_snapshot.account_number}
                  </strong>{" "}
                  · Chủ TK:{" "}
                  <strong>
                    {request.payment_destination_snapshot.account_holder_name}
                  </strong>
                </span>
              </>
            ) : null}
          </div>
        </div>

        {/* Narrative + Decision/Disbursement notes + Risk alerts (compact single block) */}
        <div className="px-2.5 py-1.5 space-y-1 text-[11px]">
          <div>
            <span className="font-semibold text-muted">Nội dung đề nghị: </span>
            <span className="whitespace-pre-wrap break-words text-foreground">
              {request.initial_content || "Ứng lương người lao động"}
            </span>
          </div>
          {request.decision_note ? (
            <div>
              <span className="font-semibold text-muted">Ghi chú duyệt: </span>
              <span className="text-foreground">{request.decision_note}</span>
            </div>
          ) : null}
          {request.disbursed_note ? (
            <div>
              <span className="font-semibold text-muted">
                Ghi chú chi tiền:{" "}
              </span>
              <span className="text-foreground">{request.disbursed_note}</span>
            </div>
          ) : null}
          {borrowedReminder ? (
            <div className="font-medium text-foreground">
              <strong>Lưu ý mượn CCCD:</strong> {borrowedReminder}
            </div>
          ) : null}
          {request.worker_eligibility?.is_recent_off_eligible ? (
            <div className="font-medium text-foreground">
              <strong>Lưu ý:</strong> NLĐ đã nghỉ việc
              {request.worker_eligibility.off_leave_date
                ? ` từ ${formatVnDate(request.worker_eligibility.off_leave_date)}`
                : ""}{" "}
              (trong hạn 31 ngày chờ thanh toán lương).
            </div>
          ) : null}
        </div>
      </section>

      {/* Compact 1-line Cash Handover Confirmation */}
      {isCashPayment ? (
        <div
          aria-label="Xác nhận giao nhận tiền mặt"
          data-testid="salary-advance-voucher-cash-ack"
          className={`${styles.cashAckLine} flex flex-wrap items-center justify-between gap-2 text-[11px]`}
        >
          <span>
            Đã nhận đủ số tiền (bằng chữ):{" "}
            <span className="italic text-muted">
              …………………………………………………………………………
            </span>
          </span>
          <span className="whitespace-nowrap">Ngày nhận: ……/……/20……</span>
        </div>
      ) : null}

      {/* Compact 3-Column Signature Block */}
      <footer
        aria-label="Khối chữ ký xác nhận"
        data-testid="salary-advance-voucher-signatures"
        className={styles.signatureGrid}
      >
        <div className="rounded border border-dashed border-border px-2 py-1.5 text-center">
          <p className="text-[11px] font-bold uppercase text-foreground">
            Kế toán dự án
          </p>
          <p className="text-[10px] text-muted">(Ký duyệt &amp; chi tiền)</p>
          <div className={styles.signatureSpace} />
          <p
            data-testid="salary-advance-voucher-sig-accountant"
            className="text-[11px] font-semibold text-foreground"
          >
            {accountantName ?? "………………………………"}
          </p>
        </div>

        <div className="rounded border border-dashed border-border px-2 py-1.5 text-center">
          <p className="text-[11px] font-bold uppercase text-foreground">
            Quản lý dự án (QLDA)
          </p>
          <p className="text-[10px] text-muted">
            {isCashPayment
              ? "(Ký đề nghị & nhận tiền)"
              : "(Ký đề nghị & bàn giao)"}
          </p>
          <div className={styles.signatureSpace} />
          <p
            data-testid="salary-advance-voucher-sig-pm"
            className="text-[11px] font-semibold text-foreground"
          >
            {pmName ?? "………………………………"}
          </p>
        </div>

        <div className="rounded border border-dashed border-border px-2 py-1.5 text-center">
          <p className="text-[11px] font-bold uppercase text-foreground">
            Người lao động
          </p>
          <p className="text-[10px] text-muted">(Ký, ghi rõ họ tên)</p>
          <div className={styles.signatureSpace} />
          <p
            data-testid="salary-advance-voucher-sig-worker"
            className="text-[11px] font-semibold text-foreground"
          >
            {request.worker_display_name}
          </p>
        </div>
      </footer>

      {/* 1-Line Audit Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted">
        <span className="font-mono">
          ID: {request.request_id} (v{request.version})
        </span>
        <span>
          Phiếu in nội bộ — chỉ có giá trị đối chiếu khi có đủ chữ ký xác nhận.
        </span>
      </div>
    </article>
  );
}

export function SalaryAdvanceVoucherView({
  requestId,
}: {
  requestId: string;
}) {
  const { brandName, companyLegalName } = useOrgBranding();
  const [reloadNonce, setReloadNonce] = useState(0);
  const [detail, setDetail] = useState<SalaryAdvanceRequestDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function loadDetail() {
      await Promise.resolve();
      if (cancelled) return;
      setLoading(true);
      setErrorMsg(null);

      try {
        const res = await fetch(
          `/api/salary-advance/requests/${encodeURIComponent(requestId)}`,
          {
            method: "GET",
            signal: controller.signal,
            cache: "no-store",
          }
        );
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          code?: string;
          data?: SalaryAdvanceRequestDetail;
        } | null;
        if (cancelled) return;

        if (!res.ok || !json?.ok || !json.data?.request) {
          setErrorMsg(salaryAdvanceErrorMessage(json?.code));
          setLoading(false);
          return;
        }

        setDetail(json.data);
        setLoading(false);
      } catch (err) {
        if (
          cancelled ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        setErrorMsg("Không thể tải phiếu ứng lương do lỗi kết nối mạng.");
        setLoading(false);
      }
    }

    void loadDetail();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [requestId, reloadNonce]);

  const request = detail?.request ?? null;
  const summary30d = detail?.worker_advance_30d_summary ?? null;

  const handlePrint = () => {
    if (typeof window !== "undefined" && typeof window.print === "function") {
      window.print();
    }
  };

  return (
    <PageShell
      dataTestId="salary-advance-voucher-page"
      className={`max-w-4xl ${styles.printContainer}`}
    >
      {/* Screen-only Action Bar */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 print:hidden ${styles.screenOnly}`}
      >
        <Link
          href="/salary-advances"
          className="inline-flex min-h-11 sm:min-h-9 items-center gap-1.5 rounded text-xs sm:text-sm font-medium text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Quay lại Ứng lương NLĐ
        </Link>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            disabled={loading}
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Tải lại
          </Button>
          {request ? (
            <Button
              type="button"
              variant="primary"
              data-testid="salary-advance-print-voucher-btn"
              onClick={handlePrint}
            >
              <Printer className="h-4 w-4" aria-hidden="true" />
              In phiếu ứng lương
            </Button>
          ) : null}
        </div>
      </div>

      {errorMsg ? (
        <div className="space-y-3">
          <Alert
            tone="error"
            role="alert"
            title="Không thể tải phiếu ứng lương"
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
      ) : loading && !request ? (
        <Card className="p-8 text-center">
          <p role="status" aria-live="polite" className="text-sm text-muted">
            Đang tải thông tin phiếu ứng lương…
          </p>
        </Card>
      ) : request ? (
        <SalaryAdvanceVoucherSheet
          request={request}
          summary30d={summary30d}
          brandName={brandName}
          companyLegalName={companyLegalName}
        />
      ) : null}
    </PageShell>
  );
}

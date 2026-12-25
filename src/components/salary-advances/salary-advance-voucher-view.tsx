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
import type { SalaryAdvanceRequestDetail } from "@/lib/salary-advance/salary-advance-contract";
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
  getEvidenceReviewStateMeta,
  getPaymentMethodMeta,
  getRequestStateMeta,
  resolveSalaryAdvanceActorDisplayName,
  resolveSalaryAdvanceVoucherAccountantName,
  salaryAdvanceErrorMessage,
} from "@/lib/salary-advance/salary-advance-ui-model";
import { formatVnDate } from "@/lib/vn-date-format";

import styles from "./salary-advance-voucher.module.css";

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
  const voucherCode = request
    ? formatSalaryAdvanceVoucherCode(request.request_id)
    : formatSalaryAdvanceVoucherCode(requestId);
  const accountantName = request
    ? resolveSalaryAdvanceVoucherAccountantName(request)
    : null;
  const pmName = request
    ? resolveSalaryAdvanceActorDisplayName(request.created_by_display_name)
    : null;
  const paymentMeta = request
    ? getPaymentMethodMeta(request.payment_method)
    : null;
  const stateMeta = request
    ? getRequestStateMeta(request.request_state)
    : null;
  const evidenceMeta = request
    ? getEvidenceReviewStateMeta(request.evidence_review_state)
    : null;
  const isCashPayment = (request?.payment_method ?? "CASH") === "CASH";
  const effectiveDateIso =
    request?.disbursed_at ?? request?.decided_at ?? request?.created_at ?? null;
  const amountInWords = request
    ? formatVndAmountInWordsVi(request.requested_amount_vnd)
    : "";
  const borrowedBadge = request
    ? formatSalaryAdvanceBorrowedIdBadge(request)
    : null;
  const borrowedReminder = request
    ? formatSalaryAdvanceBorrowedIdReminder(request)
    : null;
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
        <article
          aria-label={`Phiếu ứng lương ${voucherCode} — ${request.worker_display_name}`}
          data-testid="salary-advance-printable-voucher"
          className={`${styles.voucherSheet} space-y-5`}
        >
          {/* Company & Voucher Metadata Header */}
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
                  Hệ thống Quản trị Nội bộ BI · Phân hệ Ứng lương Người lao động
                </p>
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:text-right">
              <dt className="text-muted">Số phiếu:</dt>
              <dd
                data-testid="salary-advance-voucher-code"
                className="font-mono font-bold text-foreground"
              >
                {voucherCode}
              </dd>
              <dt className="text-muted">Ngày tạo đề nghị:</dt>
              <dd className="font-mono text-foreground">
                {formatDateTimeVi(request.created_at)}
              </dd>
              {request.decided_at ? (
                <>
                  <dt className="text-muted">Thời điểm duyệt:</dt>
                  <dd className="font-mono text-foreground">
                    {formatDateTimeVi(request.decided_at)}
                  </dd>
                </>
              ) : null}
              {request.disbursed_at ? (
                <>
                  <dt className="text-muted">Xác nhận chi tiền:</dt>
                  <dd className="font-mono font-medium text-foreground">
                    {formatDateTimeVi(request.disbursed_at)}
                  </dd>
                </>
              ) : null}
            </dl>
          </header>

          {/* Voucher Title & Status Badges */}
          <section className={`text-center space-y-1.5 ${styles.avoidBreak}`}>
            <h1 className="text-lg sm:text-2xl font-bold uppercase tracking-tight text-foreground">
              PHIẾU ĐỀ NGHỊ &amp; CHI ỨNG LƯƠNG NGƯỜI LAO ĐỘNG
            </h1>
            <p className="text-xs sm:text-sm italic text-muted">
              {formatVietnamDateLineVi(effectiveDateIso)}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {paymentMeta ? (
                <StatusBadge tone={paymentMeta.tone}>
                  {paymentMeta.label}
                </StatusBadge>
              ) : null}
              {stateMeta ? (
                <StatusBadge tone={stateMeta.tone}>
                  {stateMeta.label}
                </StatusBadge>
              ) : null}
              {request.disbursed_at ? (
                <StatusBadge tone="success">Đã chi tiền</StatusBadge>
              ) : null}
              {evidenceMeta ? (
                <StatusBadge tone={evidenceMeta.tone}>
                  {evidenceMeta.label}
                </StatusBadge>
              ) : null}
              {borrowedBadge ? (
                <StatusBadge tone="warning">{borrowedBadge}</StatusBadge>
              ) : null}
            </div>
          </section>

          {/* Worker & Project Details */}
          <section
            aria-label="Thông tin người lao động và dự án"
            className={`rounded-xl border border-border bg-surface-muted/40 p-4 ${styles.avoidBreak}`}
          >
            <h2 className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-muted">
              I. Thông tin người lao động &amp; dự án
            </h2>
            <dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted">Họ và tên người lao động</dt>
                <dd
                  data-testid="salary-advance-voucher-worker-name"
                  className="mt-0.5 font-bold text-foreground"
                >
                  {request.worker_display_name}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Mã đợt / Mã nhân viên</dt>
                <dd className="mt-0.5 font-mono font-semibold text-foreground">
                  {request.worker_employee_code}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Dự án làm việc</dt>
                <dd
                  data-testid="salary-advance-voucher-project"
                  className="mt-0.5 font-semibold text-foreground"
                >
                  {request.project_display_name} ({request.project_id})
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Ngày đầu tiên làm việc</dt>
                <dd className="mt-0.5 font-medium text-foreground">
                  {formatWorkDateVi(request.worker_first_work_date)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Quản lý dự án đề nghị</dt>
                <dd className="mt-0.5 font-medium text-foreground">
                  {pmName ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Kế toán dự án phụ trách</dt>
                <dd className="mt-0.5 font-medium text-foreground">
                  {accountantName ?? "Chưa phân công"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Người tuyển dụng</dt>
                <dd className="mt-0.5 font-medium text-foreground">
                  {formatWorkerRecruiterLabel({
                    recruiterDisplayName: request.worker_recruiter_display_name,
                    recruiterCode: request.worker_recruiter_code,
                    providerType: request.worker_provider_type,
                  })}
                </dd>
              </div>
              {summary30d ? (
                <div>
                  <dt className="text-xs text-muted">
                    Ứng lương đã hoàn tất 30 ngày gần nhất
                  </dt>
                  <dd className="mt-0.5 font-medium text-foreground">
                    {summary30d.total_count} lần ·{" "}
                    {formatVndAmount(summary30d.total_amount_vnd)}
                  </dd>
                </div>
              ) : null}
            </dl>

            {borrowedReminder ? (
              <p className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-foreground">
                <strong>Lưu ý mượn CCCD:</strong> {borrowedReminder}
              </p>
            ) : null}

            {request.worker_eligibility?.is_recent_off_eligible ? (
              <p className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-foreground">
                <strong>Lưu ý trạng thái:</strong> NLĐ đã nghỉ việc
                {request.worker_eligibility.off_leave_date
                  ? ` từ ngày ${formatVnDate(request.worker_eligibility.off_leave_date)}`
                  : ""}{" "}
                (trong hạn 31 ngày chờ thanh toán lương).
              </p>
            ) : null}
          </section>

          {/* Amount, Payment Method & Bank Details */}
          <section
            aria-label="Thông tin số tiền và hình thức chi ứng lương"
            className={styles.amountHighlight}
          >
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
              II. Thông tin khoản ứng lương &amp; phương thức thanh toán
            </h2>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <div className="text-xs text-muted">Số tiền ứng lương</div>
                <div
                  data-testid="salary-advance-voucher-amount"
                  className="mt-0.5 font-mono text-xl font-bold tabular-nums text-foreground"
                >
                  {formatVndAmount(request.requested_amount_vnd)}
                </div>
                <div
                  data-testid="salary-advance-voucher-amount-words"
                  className="mt-1 text-xs italic text-muted"
                >
                  Bằng chữ:{" "}
                  <strong className="not-italic text-foreground">
                    {amountInWords}
                  </strong>
                </div>
              </div>

              <div>
                <div className="text-xs text-muted">Phương thức nhận tiền</div>
                <div className="mt-0.5 text-sm font-bold text-foreground">
                  {isCashPayment
                    ? "Tiền mặt (QLDA nhận tiền chi trực tiếp cho NLĐ)"
                    : "Chuyển khoản ngân hàng"}
                </div>
                {request.payment_method === "BANK_TRANSFER" &&
                request.payment_destination_snapshot ? (
                  <dl className="mt-1.5 space-y-0.5 text-xs text-foreground">
                    <div>
                      <span className="text-muted">Ngân hàng: </span>
                      <strong>
                        {request.payment_destination_snapshot.institution_name}
                      </strong>
                    </div>
                    <div>
                      <span className="text-muted">Số tài khoản: </span>
                      <strong className="font-mono">
                        {request.payment_destination_snapshot.account_number}
                      </strong>
                    </div>
                    <div>
                      <span className="text-muted">Chủ tài khoản: </span>
                      <strong>
                        {
                          request.payment_destination_snapshot
                            .account_holder_name
                        }
                      </strong>
                    </div>
                  </dl>
                ) : null}
              </div>
            </div>
          </section>

          {/* Request Narrative & Decision/Disbursement Notes */}
          <section
            aria-label="Nội dung đề nghị và ghi chú phê duyệt"
            className={`space-y-2 rounded-xl border border-border p-4 text-sm ${styles.avoidBreak}`}
          >
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">
                III. Nội dung đề nghị ứng lương
              </h2>
              <p className="mt-1 whitespace-pre-wrap break-words text-foreground">
                {request.initial_content}
              </p>
            </div>

            {request.decision_note ? (
              <div className="border-t border-border pt-2 text-xs">
                <span className="font-semibold text-muted">
                  Ghi chú phê duyệt của Kế toán dự án:{" "}
                </span>
                <span className="whitespace-pre-wrap text-foreground">
                  {request.decision_note}
                </span>
              </div>
            ) : null}

            {request.disbursed_note ? (
              <div className="border-t border-border pt-2 text-xs">
                <span className="font-semibold text-muted">
                  Ghi chú chi tiền:{" "}
                </span>
                <span className="whitespace-pre-wrap text-foreground">
                  {request.disbursed_note}
                </span>
              </div>
            ) : null}
          </section>

          {/* Hand-written Cash Receipt Confirmation Line */}
          {isCashPayment ? (
            <section
              aria-label="Xác nhận giao nhận tiền mặt"
              data-testid="salary-advance-voucher-cash-ack"
              className={`${styles.cashAckBox} text-xs sm:text-sm space-y-1.5`}
            >
              <p className="font-semibold text-foreground">
                Xác nhận đã nhận đủ số tiền ứng lương bằng tiền mặt:
              </p>
              <p className="text-muted">
                Số tiền bằng số:{" "}
                <strong className="font-mono text-foreground">
                  {formatVndAmount(request.requested_amount_vnd)}
                </strong>{" "}
                — Bằng chữ:{" "}
                <span className="italic text-foreground">{amountInWords}</span>
              </p>
              <p className="text-xs text-muted">
                Ngày nhận tiền: …… / …… / 20…… · Ghi chú bàn giao (nếu có):
                ………………………………………………………………………………
              </p>
            </section>
          ) : null}

          {/* Signature Blocks */}
          <footer
            aria-label="Khối chữ ký xác nhận"
            data-testid="salary-advance-voucher-signatures"
            className={`pt-1 ${styles.signatureGrid}`}
          >
            <div className="rounded-lg border border-dashed border-border p-3 text-center">
              <p className="text-xs font-bold uppercase text-foreground">
                Kế toán dự án
              </p>
              <p className="text-[11px] text-muted">
                (Ký duyệt &amp; xác nhận chi tiền)
              </p>
              <div className={styles.signatureSpace} />
              <p
                data-testid="salary-advance-voucher-sig-accountant"
                className="text-xs font-semibold text-foreground"
              >
                {accountantName ?? "……………………………………"}
              </p>
            </div>

            <div className="rounded-lg border border-dashed border-border p-3 text-center">
              <p className="text-xs font-bold uppercase text-foreground">
                Quản lý dự án (QLDA)
              </p>
              <p className="text-[11px] text-muted">
                {isCashPayment
                  ? "(Ký đề nghị & xác nhận đã nhận tiền)"
                  : "(Ký đề nghị & xác nhận bàn giao)"}
              </p>
              <div className={styles.signatureSpace} />
              <p
                data-testid="salary-advance-voucher-sig-pm"
                className="text-xs font-semibold text-foreground"
              >
                {pmName ?? "……………………………………"}
              </p>
            </div>

            <div className="rounded-lg border border-dashed border-border p-3 text-center">
              <p className="text-xs font-bold uppercase text-foreground">
                Người lao động
              </p>
              <p className="text-[11px] text-muted">
                (Ký, ghi rõ họ tên nhận tiền)
              </p>
              <div className={styles.signatureSpace} />
              <p
                data-testid="salary-advance-voucher-sig-worker"
                className="text-xs font-semibold text-foreground"
              >
                {request.worker_display_name}
              </p>
            </div>
          </footer>

          {/* Internal Audit Footer */}
          <div className="border-t border-border pt-2.5 text-[11px] text-muted flex flex-wrap items-center justify-between gap-2">
            <span>
              Mã tham chiếu hệ thống:{" "}
              <span className="font-mono">{request.request_id}</span> (v
              {request.version})
            </span>
            <span>
              Phiếu in nội bộ — chỉ có giá trị đối chiếu khi có đủ chữ ký xác
              nhận.
            </span>
          </div>
        </article>
      ) : null}
    </PageShell>
  );
}

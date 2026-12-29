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
import type { SalaryAdvanceDisbursementBatch } from "@/lib/salary-advance/salary-advance-contract";
import {
  formatDateTimeVi,
  formatVietnamDateLineVi,
  formatVndAmount,
  formatVndAmountInWordsVi,
  getPaymentMethodMeta,
  resolveSalaryAdvanceActorDisplayName,
  salaryAdvanceErrorMessage,
} from "@/lib/salary-advance/salary-advance-ui-model";

import { buildDisbursementBatchBillUrl } from "./salary-advance-disbursement-batch-modals";
import styles from "./salary-advance-voucher.module.css";

export function SalaryAdvanceDisbursementBatchPrintView({
  batchId,
}: {
  batchId: string;
}) {
  const { brandName, companyLegalName } = useOrgBranding();
  const [batch, setBatch] = useState<SalaryAdvanceDisbursementBatch | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [includeBillImage, setIncludeBillImage] = useState(true);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetch(
          `/api/salary-advance/disbursement-batches/${encodeURIComponent(batchId)}`,
          { method: "GET", cache: "no-store" },
        );
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: { batch?: SalaryAdvanceDisbursementBatch };
          code?: string;
        } | null;

        if (cancelled) return;
        if (!res.ok || !json?.ok || !json.data?.batch) {
          setErrorMsg(
            salaryAdvanceErrorMessage(
              json?.code ?? "SALARY_ADVANCE_UNAVAILABLE",
            ),
          );
          setLoading(false);
          return;
        }

        setBatch(json.data.batch);
        setLoading(false);
      } catch {
        if (cancelled) return;
        setErrorMsg("Không thể tải dữ liệu đợt chi gộp để in.");
        setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [batchId, reloadNonce]);

  const batchBillUrls = batch?.has_bill
    ? batch.bills && batch.bills.length > 0
      ? batch.bills.map((b, idx) => ({
          key: b.bill_id,
          label: `Bill #${idx + 1}`,
          uploadedAt: b.uploaded_at,
          url: buildDisbursementBatchBillUrl(
            batch.batch_id,
            b.uploaded_at,
            b.bill_id,
          ),
        }))
      : [
          {
            key: "legacy",
            label: "Bill #1",
            uploadedAt: batch.bill_uploaded_at,
            url: buildDisbursementBatchBillUrl(
              batch.batch_id,
              batch.bill_uploaded_at,
            ),
          },
        ]
    : [];

  return (
    <PageShell className={styles.printContainer}>
      {/* Screen-only toolbar */}
      <div
        className={`${styles.screenOnly} mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-3`}
      >
        <div className="flex items-center gap-2">
          <Link
            href="/salary-advances"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-muted hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Quay lại Ứng lương NLĐ
          </Link>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {batch?.has_bill ? (
            <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={includeBillImage}
                onChange={(e) => setIncludeBillImage(e.target.checked)}
                className="h-4 w-4 rounded border-border accent-[var(--color-primary)]"
              />
              In kèm ảnh bill chuyển tiền
            </label>
          ) : null}

          <Button
            variant="ghost"
            size="sm"
            onClick={() => setReloadNonce((n) => n + 1)}
            disabled={loading}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Tải lại
          </Button>

          <Button
            variant="primary"
            size="sm"
            disabled={loading || !batch}
            onClick={() => window.print()}
            data-testid="salary-advance-batch-print-now-btn"
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            In phiếu chi gộp
          </Button>
        </div>
      </div>

      {loading ? (
        <Card className="p-8 text-center text-sm text-muted">
          Đang tải phiếu chi gộp...
        </Card>
      ) : errorMsg || !batch ? (
        <Alert tone="error" title="Không thể hiển thị phiếu chi gộp">
          {errorMsg ?? "Không tìm thấy đợt chi gộp."}
        </Alert>
      ) : (
        <article
          data-testid="salary-advance-printable-disbursement-batch"
          className={`${styles.voucherSheet} space-y-3`}
        >
          {/* Header */}
          <header className="flex items-center justify-between gap-3 border-b border-border pb-2.5">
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
                  Hệ thống Quản trị Nội bộ BI · Phiếu chi gộp Ứng lương NLĐ
                </p>
              </div>
            </div>

            <div className="shrink-0 text-right text-[11px] leading-tight">
              <div className="font-mono font-bold text-foreground">
                Mã đợt: {batch.batch_code}
              </div>
              <div className="font-mono text-[10px] text-muted">
                Thời gian chi: {formatDateTimeVi(batch.disbursed_at)}
              </div>
            </div>
          </header>

          {/* Title */}
          <section className="text-center leading-snug">
            <h1 className="text-base font-bold uppercase tracking-tight text-foreground">
              PHIẾU CHI GỘP &amp; BẢNG KÊ ỨNG LƯƠNG NGƯỜI LAO ĐỘNG
            </h1>
            <p className="text-[11px] text-muted italic">
              {formatVietnamDateLineVi(batch.disbursed_at)}
            </p>
          </section>

          {/* Summary Grid */}
          <section className="overflow-hidden rounded-lg border border-border text-xs">
            <div className="grid grid-cols-2 divide-x divide-border border-b border-border">
              <div className="px-3 py-2">
                <span className="text-[10px] text-muted block">
                  Người nhận tiền gộp (QLDA / Người đề nghị)
                </span>
                <strong className="text-foreground">
                  {batch.recipient_display_name}
                </strong>
              </div>
              <div className="px-3 py-2">
                <span className="text-[10px] text-muted block">
                  Kế toán chi tiền
                </span>
                <strong className="text-foreground">
                  {resolveSalaryAdvanceActorDisplayName(
                    batch.disbursed_by_display_name,
                  )}
                </strong>
              </div>
            </div>

            <div
              className={`${styles.amountBand} px-3 py-2 flex flex-wrap items-center justify-between gap-2`}
            >
              <div>
                <span className="text-[10px] text-muted block">
                  Tổng số tiền chi gộp ({batch.request_count} đơn ứng lương)
                </span>
                <span className="text-[11px] italic text-foreground">
                  Bằng chữ: {formatVndAmountInWordsVi(batch.total_amount_vnd)}
                </span>
              </div>
              <strong className="font-mono text-base font-bold tabular-nums text-foreground">
                {formatVndAmount(batch.total_amount_vnd)}
              </strong>
            </div>

            {batch.note ? (
              <div className="px-3 py-1.5 border-t border-border text-xs">
                <span className="text-[10px] text-muted">
                  Ghi chú / Mã giao dịch:{" "}
                </span>
                <span className="text-foreground">{batch.note}</span>
              </div>
            ) : null}
          </section>

          {/* Itemized Table */}
          <section className="overflow-hidden rounded-lg border border-border">
            <table className="w-full text-[11px] border-collapse">
              <thead>
                <tr className="border-b border-border bg-surface-muted text-left">
                  <th className="px-2 py-1.5 font-semibold w-8 text-center">
                    STT
                  </th>
                  <th className="px-2 py-1.5 font-semibold">Mã NLĐ</th>
                  <th className="px-2 py-1.5 font-semibold">Họ tên NLĐ</th>
                  <th className="px-2 py-1.5 font-semibold">Dự án</th>
                  <th className="px-2 py-1.5 font-semibold">QLDA đề nghị</th>
                  <th className="px-2 py-1.5 font-semibold">Hình thức</th>
                  <th className="px-2 py-1.5 font-semibold">Nội dung</th>
                  <th className="px-2 py-1.5 font-semibold text-right">
                    Số tiền (VNĐ)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {batch.items.map((item, idx) => (
                  <tr key={item.request_id}>
                    <td className="px-2 py-1.5 text-center font-mono">
                      {idx + 1}
                    </td>
                    <td className="px-2 py-1.5 font-mono">
                      {item.worker_employee_code}
                    </td>
                    <td className="px-2 py-1.5 font-semibold">
                      {item.worker_display_name}
                    </td>
                    <td className="px-2 py-1.5">{item.project_display_name}</td>
                    <td className="px-2 py-1.5">
                      {resolveSalaryAdvanceActorDisplayName(
                        item.created_by_display_name,
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      {getPaymentMethodMeta(item.payment_method).shortLabel}
                    </td>
                    <td className="px-2 py-1.5">{item.initial_content}</td>
                    <td className="px-2 py-1.5 text-right font-mono font-semibold tabular-nums">
                      {formatVndAmount(item.amount_vnd)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-border bg-surface-muted font-bold">
                  <td colSpan={7} className="px-2 py-1.5 text-right uppercase">
                    Tổng cộng ({batch.items.length} đơn)
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono tabular-nums">
                    {formatVndAmount(batch.total_amount_vnd)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </section>

          {/* Optional Embedded Bank Transfer Bill Image(s) */}
          {includeBillImage && batchBillUrls.length > 0 ? (
            <section
              className={`${styles.avoidBreak} rounded-lg border border-border p-2.5 text-center space-y-2`}
            >
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                Chứng từ chuyển tiền chung ({batchBillUrls.length} ảnh bill)
              </p>
              <div
                className={`grid gap-2.5 ${
                  batchBillUrls.length > 1 ? "grid-cols-2" : "grid-cols-1"
                }`}
              >
                {batchBillUrls.map((entry) => (
                  <div
                    key={entry.key}
                    className="space-y-1 rounded border border-border/70 p-1.5"
                  >
                    {batchBillUrls.length > 1 ? (
                      <p className="text-[10px] font-medium text-muted">
                        {entry.label}
                        {entry.uploadedAt
                          ? ` · ${formatDateTimeVi(entry.uploadedAt)}`
                          : ""}
                      </p>
                    ) : null}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={entry.url}
                      alt={`Bill chuyển tiền chung ${batch.batch_code} ${entry.label}`}
                      className="mx-auto max-h-[115mm] w-auto object-contain rounded border border-border"
                    />
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {/* 3-Column Signatures */}
          <section className={`${styles.signatureGrid} pt-2 text-center text-xs`}>
            <div>
              <p className="font-bold uppercase text-[11px]">
                Kế toán chi tiền
              </p>
              <p className="text-[10px] italic text-muted">
                (Ký, ghi rõ họ tên)
              </p>
              <div className={styles.signatureSpace} />
              <p className="font-semibold text-[11px]">
                {resolveSalaryAdvanceActorDisplayName(
                  batch.disbursed_by_display_name,
                )}
              </p>
            </div>
            <div>
              <p className="font-bold uppercase text-[11px]">
                Người nhận tiền (QLDA)
              </p>
              <p className="text-[10px] italic text-muted">
                (Ký, xác nhận đã nhận đủ)
              </p>
              <div className={styles.signatureSpace} />
              <p className="font-semibold text-[11px]">
                {batch.recipient_display_name}
              </p>
            </div>
            <div>
              <p className="font-bold uppercase text-[11px]">
                Kế toán trưởng / BGĐ
              </p>
              <p className="text-[10px] italic text-muted">
                (Ký, ghi rõ họ tên)
              </p>
              <div className={styles.signatureSpace} />
              <p className="text-[11px] text-muted">........................</p>
            </div>
          </section>
        </article>
      )}
    </PageShell>
  );
}

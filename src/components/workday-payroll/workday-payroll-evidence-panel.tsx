"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Eye,
  FileImage,
  Lock,
  Receipt,
  RotateCw,
  ShieldCheck,
  Upload,
  UserCheck,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

import type {
  BatchProofProgress,
  PaymentEvidenceListResult,
  PaymentEvidenceRecord,
  WorkdayActorAccess,
  WorkdayPayslipBatch,
  WorkdayPayslipRowRecord,
} from "@/lib/workday-payroll/contract";
import { formatVnDateTime } from "@/lib/vn-date-format";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  buildPaymentEvidencePreviewUrl,
  clampLightboxZoom,
  formatProofProgressLabel,
  formatVndDecimalText,
  paymentEvidenceRoleMeta,
  pmProofStatusBadgeMeta,
  rotateLightboxDegrees,
} from "./workday-payroll-ui-model";
import styles from "./workday-payroll.module.css";

export function WorkdayPayrollEvidencePanel({
  batch,
  rows,
  access,
  initialEvidences = null,
  initialProgress = null,
  onUpdated,
}: {
  batch: WorkdayPayslipBatch;
  rows: readonly WorkdayPayslipRowRecord[];
  access: WorkdayActorAccess;
  initialEvidences?: PaymentEvidenceRecord[] | null;
  initialProgress?: BatchProofProgress | null;
  onUpdated?: () => void | Promise<void>;
}) {
  const notify = useNotify();
  const groupFilesRef = useRef<HTMLInputElement | null>(null);
  const uncFilesRef = useRef<HTMLInputElement | null>(null);
  const individualFileRef = useRef<HTMLInputElement | null>(null);

  const [evidences, setEvidences] = useState<PaymentEvidenceRecord[]>(
    initialEvidences ?? [],
  );
  const [progress, setProgress] = useState<BatchProofProgress | null>(
    initialProgress ?? batch.proof_progress ?? null,
  );
  const [loading, setLoading] = useState(initialEvidences === null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Tier 2 Group Sheet Upload Dialog
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([]);
  const [groupNote, setGroupNote] = useState("");
  const [groupFiles, setGroupFiles] = useState<File[]>([]);

  // Tier 2 Individual Proof Upload target row
  const [individualRow, setIndividualRow] =
    useState<WorkdayPayslipRowRecord | null>(null);
  const [individualFiles, setIndividualFiles] = useState<File[]>([]);
  const [individualNote, setIndividualNote] = useState("");

  // Tier 1 Disbursement Bill (even after PAID)
  const [uncDialogOpen, setUncDialogOpen] = useState(false);
  const [uncFiles, setUncFiles] = useState<File[]>([]);
  const [uncNote, setUncNote] = useState("");

  // Lightbox with Zoom & Rotate 90°
  const [lightboxEvidence, setLightboxEvidence] =
    useState<PaymentEvidenceRecord | null>(null);
  const [lightboxZoom, setLightboxZoom] = useState(1);
  const [lightboxRotation, setLightboxRotation] = useState(0);

  // Reject / Needs Reupload Dialog
  const [reuploadRowIds, setReuploadRowIds] = useState<string[] | null>(null);
  const [reuploadReason, setReuploadReason] = useState("");

  const canAddDisbursementBill =
    (batch.status === "PUBLISHED" || batch.status === "PAID") &&
    !batch.is_stale &&
    (typeof batch.can_add_disbursement_bill === "boolean"
      ? batch.can_add_disbursement_bill
      : batch.can_mark_paid === true ||
        access.is_disbursing_accountant === true ||
        access.can_disburse_payslip === true);

  const canUploadPmProof =
    (batch.status === "PUBLISHED" || batch.status === "PAID") &&
    !batch.is_stale &&
    (access.managed_project_ids.includes(batch.project_id) ||
      access.can_manage_payroll === true ||
      access.accountant_project_ids.includes(batch.project_id));

  const canReviewPmProof =
    !batch.is_stale &&
    (access.can_manage_payroll === true ||
      access.accountant_project_ids.includes(batch.project_id) ||
      (access.manageable_project_ids ?? []).includes(batch.project_id));

  const pmHandoverRows = useMemo(
    () =>
      rows.filter(
        (r) =>
          (r.payout_channel ?? "PM_HANDOVER") === "PM_HANDOVER" &&
          r.pm_proof_status !== "NOT_REQUIRED",
      ),
    [rows],
  );

  const loadEvidences = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/payslips/${encodeURIComponent(batch.payslip_batch_id)}/evidences`,
        { method: "GET", credentials: "same-origin", cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: PaymentEvidenceListResult;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setErrorMsg(json?.message ?? "Không tải được danh sách chứng từ phát lương.");
        return;
      }
      setEvidences(Array.isArray(json.data.evidences) ? json.data.evidences : []);
      setProgress(json.data.batch_proof_progress ?? null);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi tải chứng từ.");
    } finally {
      setLoading(false);
    }
  }, [batch.payslip_batch_id]);

  useEffect(() => {
    if (initialEvidences !== null) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadEvidences();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [initialEvidences, loadEvidences]);

  const uploadEvidenceFiles = async (params: {
    role: "DISBURSEMENT_BILL" | "PM_GROUP_SHEET" | "PM_INDIVIDUAL_PROOF";
    files: File[];
    rowIds?: string[];
    note?: string;
  }) => {
    if (params.files.length === 0) {
      setErrorMsg("Vui lòng chọn ít nhất 1 ảnh/tệp chứng từ.");
      return false;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const fd = new FormData();
      fd.append("evidence_role", params.role);
      if (params.rowIds && params.rowIds.length > 0) {
        fd.append("payslip_row_ids", JSON.stringify(params.rowIds));
      }
      if (params.note && params.note.trim()) {
        fd.append("note", params.note.trim());
      }
      for (const f of params.files) {
        fd.append("files", f);
      }

      const res = await fetch(
        `/api/workday-payroll/payslips/${encodeURIComponent(batch.payslip_batch_id)}/evidences`,
        {
          method: "POST",
          credentials: "same-origin",
          body: fd,
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể tải lên chứng từ.");
        return false;
      }
      notify.success({
        title: `Đã tải lên ${params.files.length} chứng từ (${paymentEvidenceRoleMeta(params.role).label})`,
      });
      await loadEvidences();
      if (onUpdated) await onUpdated();
      return true;
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi tải lên chứng từ.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleReviewProof = async (params: {
    decision: "APPROVE" | "NEEDS_REUPLOAD";
    evidenceId?: string;
    rowIds?: string[];
    reviewNote?: string;
  }) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/payslips/${encodeURIComponent(batch.payslip_batch_id)}/evidences/review`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            decision: params.decision,
            ...(params.evidenceId ? { evidence_id: params.evidenceId } : {}),
            ...(params.rowIds ? { payslip_row_ids: params.rowIds } : {}),
            ...(params.reviewNote ? { review_note: params.reviewNote } : {}),
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { updated_count?: number };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể cập nhật trạng thái đối chiếu chứng từ.");
        return;
      }
      notify.success({
        title:
          params.decision === "APPROVE"
            ? `Đã duyệt hợp lệ ${json.data?.updated_count ?? 0} NLĐ`
            : `Đã yêu cầu gửi lại ảnh cho ${json.data?.updated_count ?? 0} NLĐ`,
      });
      setReuploadRowIds(null);
      setReuploadReason("");
      await loadEvidences();
      if (onUpdated) await onUpdated();
    } catch {
      setErrorMsg("Mất kết nối khi gửi quyết định đối chiếu.");
    } finally {
      setBusy(false);
    }
  };

  const openLightbox = (ev: PaymentEvidenceRecord) => {
    setLightboxEvidence(ev);
    setLightboxZoom(1);
    setLightboxRotation(0);
  };

  const disbursementBills = evidences.filter(
    (e) => e.evidence_role === "DISBURSEMENT_BILL",
  );
  const pmProofs = evidences.filter(
    (e) => e.evidence_role !== "DISBURSEMENT_BILL",
  );

  const effectiveProgress: BatchProofProgress = progress ?? {
    total_rows: rows.length,
    total_pm_handover_rows: pmHandoverRows.length,
    not_required_count: rows.length - pmHandoverRows.length,
    pending_proof_count: pmHandoverRows.filter(
      (r) => !r.pm_proof_status || r.pm_proof_status === "PENDING_PROOF",
    ).length,
    pending_review_count: pmHandoverRows.filter(
      (r) => r.pm_proof_status === "PENDING_REVIEW",
    ).length,
    reviewed_count: pmHandoverRows.filter((r) => r.pm_proof_status === "REVIEWED")
      .length,
    needs_reupload_count: pmHandoverRows.filter(
      (r) => r.pm_proof_status === "NEEDS_REUPLOAD",
    ).length,
    uploaded_count: pmHandoverRows.filter(
      (r) =>
        r.pm_proof_status === "PENDING_REVIEW" ||
        r.pm_proof_status === "REVIEWED",
    ).length,
    disbursement_bill_count: disbursementBills.length,
  };

  const progressPct =
    effectiveProgress.total_pm_handover_rows > 0
      ? Math.round(
          (effectiveProgress.reviewed_count /
            effectiveProgress.total_pm_handover_rows) *
            100,
        )
      : 100;

  return (
    <section
      className={styles.panelCard}
      data-testid="workday-payroll-evidence-panel"
    >
      {/* Compact Header & Progress Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
            <h3 className="text-sm font-bold text-[var(--navy)]">
              Chứng từ 2 tầng &amp; Đối chiếu phát lương
            </h3>
            <StatusBadge
              tone={
                effectiveProgress.needs_reupload_count > 0
                  ? "danger"
                  : effectiveProgress.reviewed_count >=
                        effectiveProgress.total_pm_handover_rows &&
                      effectiveProgress.total_pm_handover_rows > 0
                    ? "success"
                    : "info"
              }
              dataTestId="wp-evidence-progress-badge"
            >
              {formatProofProgressLabel(effectiveProgress)}
            </StatusBadge>
            <StatusBadge tone="neutral">
              UNC tổng: {effectiveProgress.disbursement_bill_count} ảnh
            </StatusBadge>
          </div>
          <div className="h-2 w-full max-w-md overflow-hidden rounded-full bg-surface-muted">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all"
              style={{ width: `${Math.min(100, Math.max(0, progressPct))}%` }}
            />
          </div>
        </div>

        {/* Low-tech-friendly Primary Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {canAddDisbursementBill ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              data-testid="wp-evidence-add-unc-btn"
              onClick={() => setUncDialogOpen(true)}
            >
              <Receipt className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Bổ sung ảnh UNC tổng</span>
            </Button>
          ) : null}

          {canUploadPmProof && pmHandoverRows.length > 0 ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={busy}
              data-testid="wp-evidence-upload-group-sheet-btn"
              onClick={() => {
                const pendingIds = pmHandoverRows
                  .filter(
                    (r) =>
                      !r.pm_proof_status ||
                      r.pm_proof_status === "PENDING_PROOF" ||
                      r.pm_proof_status === "NEEDS_REUPLOAD",
                  )
                  .map((r) => r.payslip_row_id);
                setSelectedRowIds(
                  pendingIds.length > 0
                    ? pendingIds
                    : pmHandoverRows.map((r) => r.payslip_row_id),
                );
                setGroupDialogOpen(true);
              }}
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tải Giấy ký nhận chung (chọn nhiều / tất cả NLĐ)</span>
            </Button>
          ) : null}
        </div>
      </div>

      {errorMsg ? (
        <div className="mt-3">
          <StatusBanner tone="error" role="alert">
            <p className="text-xs">{errorMsg}</p>
          </StatusBanner>
        </div>
      ) : null}

      {/* Uploaded Evidence Cards (Tier 1 UNC + Tier 2 Group/Individual) */}
      <div className="mt-4 space-y-3">
        {loading ? (
          <p className="py-4 text-center text-xs text-muted">
            Đang tải danh sách chứng từ...
          </p>
        ) : evidences.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-4 text-center text-xs text-muted">
            Chưa có chứng từ nào được tải lên cho đợt lương này.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {evidences.map((ev) => {
              const roleMeta = paymentEvidenceRoleMeta(ev.evidence_role);
              const linkedCount = ev.linked_rows?.length ?? 0;
              const isPmSheetOrIndividual =
                ev.evidence_role === "PM_GROUP_SHEET" ||
                ev.evidence_role === "PM_INDIVIDUAL_PROOF";
              const hasUnreviewedRows =
                ev.linked_rows?.some((lr) => lr.pm_proof_status !== "REVIEWED") ??
                false;

              return (
                <div
                  key={ev.evidence_id}
                  data-testid={`wp-evidence-card-${ev.evidence_id}`}
                  className="flex flex-col justify-between gap-2 rounded-xl border border-border bg-surface-muted/30 p-3 text-xs"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusBadge tone={roleMeta.tone}>
                          {roleMeta.label}
                        </StatusBadge>
                        {ev.visibility === "WORKER_VISIBLE" ? (
                          <StatusBadge
                            tone="success"
                            dataTestId={`wp-evidence-vis-${ev.evidence_id}`}
                          >
                            <UserCheck className="mr-1 h-3 w-3" aria-hidden="true" />
                            NLĐ xem được
                          </StatusBadge>
                        ) : (
                          <StatusBadge
                            tone="neutral"
                            dataTestId={`wp-evidence-vis-${ev.evidence_id}`}
                          >
                            <Lock className="mr-1 h-3 w-3" aria-hidden="true" />
                            Nội bộ (INTERNAL_ONLY)
                          </StatusBadge>
                        )}
                      </div>
                      <span className="text-[11px] text-muted">
                        {formatVnDateTime(ev.created_at)}
                      </span>
                    </div>

                    <div className="font-semibold text-[var(--navy)] truncate">
                      <FileImage
                        className="mr-1 inline h-3.5 w-3.5 text-primary"
                        aria-hidden="true"
                      />
                      {ev.file_name}
                    </div>

                    {ev.note ? (
                      <p className="text-muted">Ghi chú: {ev.note}</p>
                    ) : null}

                    {linkedCount > 0 ? (
                      <p className="text-[11px] text-muted">
                        Gắn cho <strong>{linkedCount} NLĐ</strong>:{" "}
                        {ev.linked_rows
                          ?.slice(0, 4)
                          .map((r) => r.worker_name_raw)
                          .join(", ")}
                        {linkedCount > 4 ? ` +${linkedCount - 4} người` : ""}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
                    <span className="text-[11px] text-muted">
                      {ev.uploaded_by_name || "Người tải"}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-testid={`wp-evidence-preview-btn-${ev.evidence_id}`}
                        onClick={() => openLightbox(ev)}
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Xem ảnh</span>
                      </Button>

                      {canReviewPmProof &&
                      isPmSheetOrIndividual &&
                      linkedCount > 0 &&
                      hasUnreviewedRows ? (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          disabled={busy}
                          data-testid={`wp-evidence-approve-sheet-btn-${ev.evidence_id}`}
                          onClick={() =>
                            void handleReviewProof({
                              decision: "APPROVE",
                              evidenceId: ev.evidence_id,
                            })
                          }
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            Duyệt hợp lệ cả trang ({linkedCount} NLĐ)
                          </span>
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Per-Worker Tier 2 Reconciliation Table */}
      {pmHandoverRows.length > 0 ? (
        <div className="mt-4 space-y-2">
          <h4 className="text-xs font-bold uppercase tracking-wider text-muted">
            Tiến độ chứng từ từng NLĐ qua QLDA ({pmHandoverRows.length} người ·{" "}
            {pmProofs.length} tệp ảnh)
          </h4>
          <DataTableContainer>
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">Người lao động</th>
                  <th className="px-3 py-2 text-right">Thực nhận</th>
                  <th className="px-3 py-2">Trạng thái chứng từ</th>
                  <th className="px-3 py-2">Ghi chú đối chiếu</th>
                  <th className="px-3 py-2 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {pmHandoverRows.map((row) => {
                  const pMeta = pmProofStatusBadgeMeta(
                    row.pm_proof_status ?? "PENDING_PROOF",
                  );
                  return (
                    <tr
                      key={row.payslip_row_id}
                      data-testid={`wp-proof-row-${row.payslip_row_id}`}
                    >
                      <td className="px-3 py-2 font-mono text-muted">
                        {row.row_index}
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-semibold text-[var(--navy)]">
                          {row.resolved_worker_name || row.worker_name_raw}
                        </div>
                        <div className="font-mono text-[11px] text-muted">
                          {row.employee_code_raw || row.resolved_worker_code || "—"}
                        </div>
                      </td>
                      <td className={`${styles.tableCellNumeric} px-3 py-2 font-semibold`}>
                        {formatVndDecimalText(row.net_pay_vnd)}
                      </td>
                      <td className="px-3 py-2">
                        <StatusBadge tone={pMeta.tone}>{pMeta.label}</StatusBadge>
                      </td>
                      <td className="px-3 py-2 text-muted">
                        {row.pm_proof_review_note || "—"}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {canUploadPmProof ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={busy}
                              data-testid={`wp-proof-upload-individual-btn-${row.payslip_row_id}`}
                              onClick={() => {
                                setIndividualRow(row);
                                setIndividualFiles([]);
                                setIndividualNote("");
                              }}
                            >
                              <Upload className="h-3 w-3" aria-hidden="true" />
                              <span>Tải bill lẻ</span>
                            </Button>
                          ) : null}

                          {canReviewPmProof &&
                          row.pm_proof_status !== "REVIEWED" ? (
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              disabled={busy}
                              data-testid={`wp-proof-approve-row-btn-${row.payslip_row_id}`}
                              onClick={() =>
                                void handleReviewProof({
                                  decision: "APPROVE",
                                  rowIds: [row.payslip_row_id],
                                })
                              }
                            >
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                              <span>Duyệt</span>
                            </Button>
                          ) : null}

                          {canReviewPmProof ? (
                            <Button
                              type="button"
                              variant="danger-outline"
                              size="sm"
                              disabled={busy}
                              data-testid={`wp-proof-reupload-row-btn-${row.payslip_row_id}`}
                              onClick={() => {
                                setReuploadRowIds([row.payslip_row_id]);
                                setReuploadReason("");
                              }}
                            >
                              <XCircle className="h-3 w-3" aria-hidden="true" />
                              <span>Yêu cầu gửi lại ảnh</span>
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>
        </div>
      ) : null}

      {/* Dialog 1: Upload PM Group Sign Sheet (1-N, INTERNAL_ONLY) */}
      <FormDialog
        open={groupDialogOpen}
        onOpenChange={(next) => {
          if (!busy) setGroupDialogOpen(next);
        }}
        closeDisabled={busy}
        dataTestId="wp-evidence-group-dialog"
        title="Tải Giấy ký nhận chung (Nội bộ)"
        description="Giấy ký nhận tập thể luôn ở chế độ nội bộ (INTERNAL_ONLY) — không bao giờ hiển thị công khai sang NLĐ khác."
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[var(--navy)]">
              Chọn NLĐ có mặt trên tờ ký nhận ({selectedRowIds.length}/
              {pmHandoverRows.length})
            </span>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setSelectedRowIds(pmHandoverRows.map((r) => r.payslip_row_id))
                }
              >
                Chọn tất cả
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setSelectedRowIds([])}
              >
                Bỏ chọn
              </Button>
            </div>
          </div>

          <div className="max-h-48 overflow-y-auto rounded-xl border border-border divide-y divide-border/60">
            {pmHandoverRows.map((row) => {
              const checked = selectedRowIds.includes(row.payslip_row_id);
              return (
                <label
                  key={row.payslip_row_id}
                  className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-surface-muted/50"
                >
                  <span className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setSelectedRowIds((prev) =>
                          e.target.checked
                            ? [...prev, row.payslip_row_id]
                            : prev.filter((id) => id !== row.payslip_row_id),
                        )
                      }
                    />
                    <span className="font-medium">
                      {row.resolved_worker_name || row.worker_name_raw}
                    </span>
                    <span className="font-mono text-muted">
                      ({row.employee_code_raw || row.resolved_worker_code || "—"})
                    </span>
                  </span>
                  <span className="font-semibold">
                    {formatVndDecimalText(row.net_pay_vnd)}
                  </span>
                </label>
              );
            })}
          </div>

          <div className={styles.field}>
            <label htmlFor="wp-group-files" className={styles.fieldLabel}>
              Ảnh tờ ký nhận (có thể chọn nhiều ảnh · JPEG/PNG/WebP/PDF ≤ 10MB)
            </label>
            <input
              ref={groupFilesRef}
              id="wp-group-files"
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,application/pdf"
              className={styles.control}
              onChange={(e) =>
                setGroupFiles(Array.from(e.target.files ?? []))
              }
            />
          </div>

          <div className={styles.field}>
            <label htmlFor="wp-group-note" className={styles.fieldLabel}>
              Ghi chú (tùy chọn)
            </label>
            <input
              id="wp-group-note"
              type="text"
              className={styles.control}
              placeholder="VD: Trang 1/2 ký nhận sáng thứ 6..."
              value={groupNote}
              onChange={(e) => setGroupNote(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setGroupDialogOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={busy}
              disabled={selectedRowIds.length === 0 || groupFiles.length === 0}
              onClick={async () => {
                const ok = await uploadEvidenceFiles({
                  role: "PM_GROUP_SHEET",
                  files: groupFiles,
                  rowIds: selectedRowIds,
                  note: groupNote,
                });
                if (ok) {
                  setGroupDialogOpen(false);
                  setGroupFiles([]);
                  setGroupNote("");
                  if (groupFilesRef.current) groupFilesRef.current.value = "";
                }
              }}
            >
              Tải Giấy ký nhận chung
            </Button>
          </div>
        </div>
      </FormDialog>

      {/* Dialog 2: Upload Individual Proof (1-1, WORKER_VISIBLE) */}
      <FormDialog
        open={Boolean(individualRow)}
        onOpenChange={(next) => {
          if (!busy && !next) setIndividualRow(null);
        }}
        closeDisabled={busy}
        dataTestId="wp-evidence-individual-dialog"
        title="Tải bill lẻ cho 1 NLĐ (NLĐ xem được)"
        description={
          individualRow
            ? `${individualRow.resolved_worker_name || individualRow.worker_name_raw} · Thực nhận ${formatVndDecimalText(individualRow.net_pay_vnd)}`
            : undefined
        }
      >
        <div className="space-y-3">
          <div className={styles.field}>
            <label htmlFor="wp-indiv-files" className={styles.fieldLabel}>
              Ảnh bill chuyển khoản / nhận tiền mặt cá nhân *
            </label>
            <input
              ref={individualFileRef}
              id="wp-indiv-files"
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,application/pdf"
              className={styles.control}
              onChange={(e) =>
                setIndividualFiles(Array.from(e.target.files ?? []))
              }
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="wp-indiv-note" className={styles.fieldLabel}>
              Ghi chú (tùy chọn)
            </label>
            <input
              id="wp-indiv-note"
              type="text"
              className={styles.control}
              value={individualNote}
              onChange={(e) => setIndividualNote(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setIndividualRow(null)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={busy}
              disabled={!individualRow || individualFiles.length === 0}
              onClick={async () => {
                if (!individualRow) return;
                const ok = await uploadEvidenceFiles({
                  role: "PM_INDIVIDUAL_PROOF",
                  files: individualFiles,
                  rowIds: [individualRow.payslip_row_id],
                  note: individualNote,
                });
                if (ok) {
                  setIndividualRow(null);
                  setIndividualFiles([]);
                  setIndividualNote("");
                  if (individualFileRef.current) individualFileRef.current.value = "";
                }
              }}
            >
              Tải bill lẻ
            </Button>
          </div>
        </div>
      </FormDialog>

      {/* Dialog 3: Add Disbursement Bill UNC (even after PAID) */}
      <FormDialog
        open={uncDialogOpen}
        onOpenChange={(next) => {
          if (!busy) setUncDialogOpen(next);
        }}
        closeDisabled={busy}
        dataTestId="wp-evidence-unc-dialog"
        title="Bổ sung ảnh UNC tổng (Nội bộ)"
        description="Cho phép tải nhiều ảnh UNC / chứng từ chuyển tiền ngay cả sau khi đợt lương đã xác nhận PAID."
      >
        <div className="space-y-3">
          <div className={styles.field}>
            <label htmlFor="wp-unc-files" className={styles.fieldLabel}>
              Chọn 1 hoặc nhiều ảnh UNC / PDF *
            </label>
            <input
              ref={uncFilesRef}
              id="wp-unc-files"
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,application/pdf"
              className={styles.control}
              onChange={(e) => setUncFiles(Array.from(e.target.files ?? []))}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="wp-unc-note" className={styles.fieldLabel}>
              Ghi chú (tùy chọn)
            </label>
            <input
              id="wp-unc-note"
              type="text"
              className={styles.control}
              value={uncNote}
              onChange={(e) => setUncNote(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setUncDialogOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={busy}
              disabled={uncFiles.length === 0}
              onClick={async () => {
                const ok = await uploadEvidenceFiles({
                  role: "DISBURSEMENT_BILL",
                  files: uncFiles,
                  note: uncNote,
                });
                if (ok) {
                  setUncDialogOpen(false);
                  setUncFiles([]);
                  setUncNote("");
                  if (uncFilesRef.current) uncFilesRef.current.value = "";
                }
              }}
            >
              Lưu ảnh UNC
            </Button>
          </div>
        </div>
      </FormDialog>

      {/* Dialog 4: Request Re-upload Reason */}
      <FormDialog
        open={Boolean(reuploadRowIds && reuploadRowIds.length > 0)}
        onOpenChange={(next) => {
          if (!busy && !next) setReuploadRowIds(null);
        }}
        closeDisabled={busy}
        dataTestId="wp-evidence-reupload-dialog"
        title="Yêu cầu QLDA gửi lại ảnh chứng từ"
        description="Ghi rõ lý do để QLDA chụp bổ sung rõ nét."
      >
        <div className="space-y-3">
          <textarea
            rows={3}
            data-testid="wp-evidence-reupload-reason-input"
            className="w-full rounded-xl border border-border bg-surface p-3 text-sm"
            placeholder="VD: Ảnh bị mờ chữ ký / thiếu dòng tên NLĐ..."
            value={reuploadReason}
            onChange={(e) => setReuploadReason(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setReuploadRowIds(null)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              loading={busy}
              disabled={reuploadReason.trim().length < 3}
              onClick={() => {
                if (!reuploadRowIds) return;
                void handleReviewProof({
                  decision: "NEEDS_REUPLOAD",
                  rowIds: reuploadRowIds,
                  reviewNote: reuploadReason.trim(),
                });
              }}
            >
              Gửi yêu cầu chụp lại
            </Button>
          </div>
        </div>
      </FormDialog>

      {/* Interactive Evidence Lightbox with Zoom + 90° Rotate + 1-Click Sheet Approval */}
      {lightboxEvidence ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Xem chứng từ phát lương"
          data-testid="wp-evidence-lightbox"
          className="fixed inset-0 z-50 flex flex-col bg-slate-950/90 p-4 text-white"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/15 pb-3">
            <div className="min-w-0">
              <div className="text-sm font-bold truncate">
                {lightboxEvidence.file_name}
              </div>
              <div className="text-xs text-slate-300">
                {paymentEvidenceRoleMeta(lightboxEvidence.evidence_role).label} ·{" "}
                {lightboxEvidence.visibility === "WORKER_VISIBLE"
                  ? "NLĐ xem được"
                  : "Nội bộ (INTERNAL_ONLY)"}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="wp-evidence-zoom-out-btn"
                onClick={() =>
                  setLightboxZoom((z) => clampLightboxZoom(z - 0.25))
                }
              >
                <ZoomOut className="h-4 w-4" aria-hidden="true" />
              </Button>
              <span
                className="min-w-[3.5rem] text-center font-mono text-xs"
                data-testid="wp-evidence-zoom-label"
              >
                {Math.round(lightboxZoom * 100)}%
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="wp-evidence-zoom-in-btn"
                onClick={() =>
                  setLightboxZoom((z) => clampLightboxZoom(z + 0.25))
                }
              >
                <ZoomIn className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="wp-evidence-rotate-btn"
                onClick={() =>
                  setLightboxRotation((deg) => rotateLightboxDegrees(deg))
                }
              >
                <RotateCw className="h-4 w-4" aria-hidden="true" />
                <span>Xoay 90° ({lightboxRotation}°)</span>
              </Button>

              {canReviewPmProof &&
              lightboxEvidence.evidence_role !== "DISBURSEMENT_BILL" &&
              (lightboxEvidence.linked_rows?.length ?? 0) > 0 ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  loading={busy}
                  data-testid="wp-evidence-lightbox-approve-btn"
                  onClick={async () => {
                    await handleReviewProof({
                      decision: "APPROVE",
                      evidenceId: lightboxEvidence.evidence_id,
                    });
                    setLightboxEvidence(null);
                  }}
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>
                    Duyệt hợp lệ cả trang ({lightboxEvidence.linked_rows?.length}{" "}
                    NLĐ)
                  </span>
                </Button>
              ) : null}

              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Đóng xem ảnh"
                data-testid="wp-evidence-lightbox-close-btn"
                onClick={() => setLightboxEvidence(null)}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>

          <div className="flex flex-1 items-center justify-center overflow-auto p-4">
            {lightboxEvidence.mime_type === "application/pdf" ? (
              <iframe
                title={lightboxEvidence.file_name}
                src={buildPaymentEvidencePreviewUrl(
                  batch.payslip_batch_id,
                  lightboxEvidence.evidence_id,
                )}
                className="h-[75vh] w-full max-w-4xl rounded-lg bg-white"
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={buildPaymentEvidencePreviewUrl(
                  batch.payslip_batch_id,
                  lightboxEvidence.evidence_id,
                )}
                alt={lightboxEvidence.file_name}
                style={{
                  transform: `scale(${lightboxZoom}) rotate(${lightboxRotation}deg)`,
                  transition: "transform 150ms ease",
                }}
                className="max-h-[75vh] max-w-full rounded-lg object-contain shadow-2xl"
              />
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}

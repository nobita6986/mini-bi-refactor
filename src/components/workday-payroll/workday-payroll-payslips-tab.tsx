"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  Banknote,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Printer,
  Receipt,
  RefreshCw,
  Send,
  ShieldCheck,
  Upload,
  XCircle,
} from "lucide-react";

import type {
  NegativeCarryoverDisposition,
  WorkdayActorAccess,
  WorkdayPayslipBatch,
  WorkdayPayslipBatchDetailResult,
  WorkdayPayslipRowRecord,
  WorkdayReconPeriod,
} from "@/lib/workday-payroll/contract";
import { formatVnDateTime } from "@/lib/vn-date-format";
import { EmptyState } from "@/components/reporting/empty-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import { WorkerPayrollModeSwitchDialog } from "./worker-payroll-mode-switch-dialog";
import { WorkdayPayrollEvidencePanel } from "./workday-payroll-evidence-panel";
import { WorkdayPayrollUnifiedLedgerPanel } from "./workday-payroll-unified-ledger-panel";
import {
  buildBankPayoutOrderUrl,
  buildPayslipPrintUrl,
  buildPayslipSignSheetUrl,
  buildPayslipTemplateDownloadUrl,
  canSwitchWorkerPayrollMode,
  formatVndDecimalText,
  formatWorkdayNumeric,
  isAdvanceReconcileMismatch,
  netDispositionBadgeMeta,
  payslipBatchStatusBadgeMeta,
  type WorkdayProjectOption,
} from "./workday-payroll-ui-model";
import styles from "./workday-payroll.module.css";

export function WorkdayPayrollPayslipsTab({
  access,
  periods,
  selectedPeriodId,
  onSelectPeriodId,
  projects,
  manageableProjects,
  initialProjectId = null,
  initialBatches = null,
  initialDetail = null,
  onCycleChanged,
}: {
  access: WorkdayActorAccess;
  periods: readonly WorkdayReconPeriod[];
  selectedPeriodId: string;
  onSelectPeriodId: (periodId: string) => void;
  projects: readonly WorkdayProjectOption[];
  manageableProjects: readonly WorkdayProjectOption[];
  initialProjectId?: string | null;
  initialBatches?: WorkdayPayslipBatch[] | null;
  initialDetail?: WorkdayPayslipBatchDetailResult | null;
  onCycleChanged?: () => Promise<void>;
}) {
  const notify = useNotify();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uncInputRef = useRef<HTMLInputElement | null>(null);

  const canUploadPayslip =
    access.can_manage_payroll === true || manageableProjects.length > 0;
  const projectListForSelector =
    access.can_manage_payroll || access.is_disbursing_accountant || access.can_read_all_projects
      ? projects
      : manageableProjects.length > 0
        ? manageableProjects
        : projects;

  const [selectedProjectId, setSelectedProjectId] = useState<string>(() => {
    if (
      initialProjectId &&
      projectListForSelector.some((p) => p.project_id === initialProjectId)
    ) {
      return initialProjectId;
    }
    return projectListForSelector[0]?.project_id ?? "";
  });

  const [batches, setBatches] = useState<WorkdayPayslipBatch[]>(initialBatches ?? []);
  const [selectedBatchId, setSelectedBatchId] = useState<string>(
    initialDetail?.batch.payslip_batch_id ??
      initialBatches?.find((b) => !b.is_stale && b.status !== "REJECTED")
        ?.payslip_batch_id ??
      initialBatches?.[0]?.payslip_batch_id ??
      "",
  );
  const [detail, setDetail] = useState<WorkdayPayslipBatchDetailResult | null>(
    initialDetail,
  );
  const [loadingList, setLoadingList] = useState(
    initialBatches === null && Boolean(selectedPeriodId),
  );
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [busyUpload, setBusyUpload] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Reject dialog
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");

  // Mark-paid (DISBURSING_ACCOUNTANT) dialog (supports multiple UNC files)
  const [markPaidOpen, setMarkPaidOpen] = useState(false);
  const [uncFiles, setUncFiles] = useState<File[]>([]);
  const [paymentNote, setPaymentNote] = useState("");

  // Mode Switch Dialog target
  const [modeSwitchTarget, setModeSwitchTarget] = useState<{
    workerEntryId: string;
    displayName: string;
  } | null>(null);
  const [updatingCarryoverRowId, setUpdatingCarryoverRowId] = useState<string | null>(
    null,
  );
  const canSwitchMode = canSwitchWorkerPayrollMode(access);

  const activePeriod = useMemo(
    () => periods.find((p) => p.period_id === selectedPeriodId) ?? null,
    [periods, selectedPeriodId],
  );

  const canManageSelectedProject = useMemo(() => {
    if (access.can_manage_payroll) return true;
    return manageableProjects.some((p) => p.project_id === selectedProjectId);
  }, [access.can_manage_payroll, manageableProjects, selectedProjectId]);

  const loadDetail = useCallback(async (payslipBatchId: string) => {
    if (!payslipBatchId) {
      setDetail(null);
      return;
    }
    setLoadingDetail(true);
    try {
      const res = await fetch(
        `/api/workday-payroll/payslips/${encodeURIComponent(payslipBatchId)}`,
        { method: "GET", credentials: "same-origin", cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: WorkdayPayslipBatchDetailResult;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setErrorMsg(json?.message ?? "Không tải được chi tiết lô bảng lương.");
        return;
      }
      setDetail(json.data);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi tải chi tiết bảng lương.");
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const loadBatches = useCallback(
    async (periodId: string, projectId: string, preferredBatchId?: string) => {
      if (!periodId) {
        setBatches([]);
        setSelectedBatchId("");
        setDetail(null);
        setLoadingList(false);
        return;
      }
      setLoadingList(true);
      setErrorMsg(null);
      try {
        const sp = new URLSearchParams();
        sp.set("period_id", periodId);
        if (projectId) sp.set("project_id", projectId);
        const res = await fetch(`/api/workday-payroll/payslips?${sp.toString()}`, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: { batches?: WorkdayPayslipBatch[] };
          message?: string;
        } | null;
        if (!res.ok || !json?.ok) {
          setErrorMsg(json?.message ?? "Không tải được danh sách bảng lương dự án.");
          return;
        }
        const list = Array.isArray(json.data?.batches) ? json.data.batches : [];
        setBatches(list);
        const nextId =
          preferredBatchId && list.some((b) => b.payslip_batch_id === preferredBatchId)
            ? preferredBatchId
            : (list.find((b) => !b.is_stale && b.status !== "REJECTED")
                ?.payslip_batch_id ??
              list[0]?.payslip_batch_id ??
              "");
        setSelectedBatchId(nextId);
        if (nextId) {
          await loadDetail(nextId);
        } else {
          setDetail(null);
        }
      } catch {
        setErrorMsg("Mất kết nối máy chủ khi tải danh sách bảng lương.");
      } finally {
        setLoadingList(false);
      }
    },
    [loadDetail],
  );

  useEffect(() => {
    if (initialBatches !== null) return;
    if (!selectedPeriodId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadBatches(selectedPeriodId, selectedProjectId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [initialBatches, selectedPeriodId, selectedProjectId, loadBatches]);

  const selectedBatch =
    detail?.batch ??
    batches.find((b) => b.payslip_batch_id === selectedBatchId) ??
    null;
  const rows: WorkdayPayslipRowRecord[] = detail?.rows ?? [];

  const handleQuickCarryoverDisposition = async (
    row: WorkdayPayslipRowRecord,
    nextDisposition: NegativeCarryoverDisposition,
  ) => {
    if (!selectedBatch?.payslip_batch_id) return;
    setUpdatingCarryoverRowId(row.payslip_row_id);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/payslips/${encodeURIComponent(selectedBatch.payslip_batch_id)}/rows/${encodeURIComponent(row.payslip_row_id)}/carryover-disposition`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ disposition: nextDisposition }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không cập nhật được hướng xử lý âm lương.");
        return;
      }
      notify.success({ title: "Đã cập nhật hướng xử lý âm lương" });
      await loadDetail(selectedBatch.payslip_batch_id);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi cập nhật xử lý âm lương.");
    } finally {
      setUpdatingCarryoverRowId(null);
    }
  };

  const handleUploadPayslip = async () => {
    if (!selectedPeriodId || !selectedProjectId) {
      setErrorMsg("Vui lòng chọn kỳ công và dự án trước khi tải bảng lương.");
      return;
    }
    if (!selectedFile) {
      setErrorMsg("Vui lòng chọn tệp Excel bảng lương (.xlsx) theo khung chuẩn.");
      return;
    }
    setBusyUpload(true);
    setErrorMsg(null);
    try {
      const fd = new FormData();
      fd.append("period_id", selectedPeriodId);
      fd.append("project_id", selectedProjectId);
      fd.append("file", selectedFile);
      const res = await fetch("/api/workday-payroll/payslips", {
        method: "POST",
        credentials: "same-origin",
        body: fd,
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { batch?: WorkdayPayslipBatch };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data?.batch) {
        setErrorMsg(json?.message ?? "Không thể tải lên tệp bảng lương dự án.");
        return;
      }
      const created = json.data.batch;
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      notify.success({
        title: `Đã tiếp nhận bảng lương (Lần #${created.revision})`,
        description:
          created.summary_json.advance_mismatch_count > 0
            ? `Cảnh báo: phát hiện ${created.summary_json.advance_mismatch_count} dòng lệch đối chiếu ứng lương.`
            : "Số liệu ứng lương khớp 100% với hệ thống BI.",
      });
      await loadBatches(selectedPeriodId, selectedProjectId, created.payslip_batch_id);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi tải lên bảng lương.");
    } finally {
      setBusyUpload(false);
    }
  };

  const handlePublish = async () => {
    if (!selectedBatch?.payslip_batch_id) return;
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/payslips/${encodeURIComponent(selectedBatch.payslip_batch_id)}/publish`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({}),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không phát hành được bảng lương dự án.");
        return;
      }
      notify.success({
        title: `Đã phát hành bảng lương Lần #${selectedBatch.revision}`,
        description: "Người lao động có thể xem phiếu lương trên Cổng NLĐ.",
      });
      await loadBatches(
        selectedPeriodId,
        selectedProjectId,
        selectedBatch.payslip_batch_id,
      );
      if (onCycleChanged) await onCycleChanged();
    } catch {
      setErrorMsg("Mất kết nối khi phát hành bảng lương.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleReject = async () => {
    if (!selectedBatch?.payslip_batch_id) return;
    if (rejectReason.trim().length < 3) {
      setErrorMsg("Vui lòng nhập lý do từ chối tối thiểu 3 ký tự.");
      return;
    }
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/payslips/${encodeURIComponent(selectedBatch.payslip_batch_id)}/reject`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ reason: rejectReason.trim() }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể từ chối lô bảng lương.");
        return;
      }
      setRejectOpen(false);
      setRejectReason("");
      notify.success({ title: `Đã từ chối bảng lương Lần #${selectedBatch.revision}` });
      await loadBatches(
        selectedPeriodId,
        selectedProjectId,
        selectedBatch.payslip_batch_id,
      );
    } catch {
      setErrorMsg("Mất kết nối khi từ chối bảng lương.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleMarkPaid = async () => {
    if (!selectedBatch?.payslip_batch_id) return;
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const fd = new FormData();
      for (const f of uncFiles) fd.append("files", f);
      if (paymentNote.trim()) fd.append("payment_note", paymentNote.trim());
      const res = await fetch(
        `/api/workday-payroll/payslips/${encodeURIComponent(selectedBatch.payslip_batch_id)}/mark-paid`,
        {
          method: "POST",
          credentials: "same-origin",
          body: fd,
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { paid_row_count?: number };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể xác nhận chi lương (PAID).");
        return;
      }
      setMarkPaidOpen(false);
      setUncFiles([]);
      setPaymentNote("");
      if (uncInputRef.current) uncInputRef.current.value = "";
      notify.success({
        title: `Đã xác nhận chi lương (PAID) — ${json.data?.paid_row_count ?? 0} NLĐ`,
      });
      await loadBatches(
        selectedPeriodId,
        selectedProjectId,
        selectedBatch.payslip_batch_id,
      );
      if (onCycleChanged) await onCycleChanged();
    } catch {
      setErrorMsg("Mất kết nối khi xác nhận chi lương.");
    } finally {
      setBusyAction(false);
    }
  };

  const statusMeta = selectedBatch
    ? payslipBatchStatusBadgeMeta(selectedBatch.status, selectedBatch.is_stale)
    : null;
  const mismatchCount = Number(
    selectedBatch?.summary_json?.advance_mismatch_count ?? 0,
  );
  const unpaidWarningCount = Number(
    selectedBatch?.summary_json?.unpaid_advance_warning_count ?? 0,
  );
  const templateUrl =
    selectedPeriodId && selectedProjectId
      ? buildPayslipTemplateDownloadUrl(selectedPeriodId, selectedProjectId)
      : null;

  return (
    <div className="space-y-4" data-testid="workday-payslips-tab">
      {/* Period, Project, Export Frame & Upload Card */}
      <section className={styles.panelCard}>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4 lg:items-end">
          <div className={styles.field}>
            <label htmlFor="wp-payslip-period" className={styles.fieldLabel}>
              Kỳ công *
            </label>
            <select
              id="wp-payslip-period"
              data-testid="wp-payslip-period-select"
              className={styles.control}
              value={selectedPeriodId}
              onChange={(e) => {
                onSelectPeriodId(e.target.value);
                void loadBatches(e.target.value, selectedProjectId);
              }}
            >
              {periods.length === 0 ? (
                <option value="">Chưa có kỳ công</option>
              ) : (
                periods.map((p) => (
                  <option key={p.period_id} value={p.period_id}>
                    {p.label} ({p.period_code}) · {p.status}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className={styles.field}>
            <label htmlFor="wp-payslip-project" className={styles.fieldLabel}>
              Dự án *
            </label>
            <select
              id="wp-payslip-project"
              data-testid="wp-payslip-project-select"
              className={styles.control}
              value={selectedProjectId}
              onChange={(e) => {
                setSelectedProjectId(e.target.value);
                void loadBatches(selectedPeriodId, e.target.value);
              }}
            >
              {projectListForSelector.length === 0 ? (
                <option value="">Chưa có dự án</option>
              ) : (
                projectListForSelector.map((p) => (
                  <option key={p.project_id} value={p.project_id}>
                    {p.project_name} ({p.project_id})
                  </option>
                ))
              )}
            </select>
          </div>

          {canUploadPayslip && canManageSelectedProject ? (
            <>
              <div className={styles.field}>
                <label htmlFor="wp-payslip-file" className={styles.fieldLabel}>
                  Tệp Excel bảng lương (.xlsx)
                </label>
                <input
                  ref={fileInputRef}
                  id="wp-payslip-file"
                  data-testid="wp-payslip-file-input"
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  disabled={busyUpload || activePeriod?.status === "CLOSED"}
                  className={styles.control}
                  onChange={(e) => {
                    setSelectedFile(e.target.files?.[0] ?? null);
                    setErrorMsg(null);
                  }}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {templateUrl ? (
                  <a
                    href={templateUrl}
                    download
                    data-testid="wp-payslip-export-frame-link"
                    className={buttonClasses({ variant: "outline", size: "sm" })}
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Xuất khung bảng lương</span>
                  </a>
                ) : null}
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  loading={busyUpload}
                  disabled={
                    activePeriod?.status === "CLOSED" ||
                    !selectedPeriodId ||
                    !selectedProjectId
                  }
                  data-testid="wp-payslip-upload-btn"
                  onClick={() => void handleUploadPayslip()}
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Tải lên &amp; Đối chiếu</span>
                </Button>
              </div>
            </>
          ) : (
            <div className="lg:col-span-2 flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={loadingList}
                onClick={() => void loadBatches(selectedPeriodId, selectedProjectId)}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Làm mới</span>
              </Button>
            </div>
          )}
        </div>

        {errorMsg ? (
          <div className="mt-3">
            <StatusBanner tone="error" role="alert">
              <p className="text-xs">{errorMsg}</p>
            </StatusBanner>
          </div>
        ) : null}
      </section>

      {/* Batch Selector & Lifecycle Action Bar */}
      {batches.length > 0 ? (
        <section className={styles.panelCard}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <label
                htmlFor="wp-payslip-batch-select"
                className="text-xs font-semibold text-[var(--navy)]"
              >
                Lô bảng lương:
              </label>
              <select
                id="wp-payslip-batch-select"
                data-testid="wp-payslip-batch-select"
                className="h-9 rounded-lg border border-border bg-surface px-3 text-xs font-medium"
                value={selectedBatch?.payslip_batch_id ?? ""}
                onChange={(e) => {
                  setSelectedBatchId(e.target.value);
                  void loadDetail(e.target.value);
                }}
              >
                {batches.map((b) => (
                  <option key={b.payslip_batch_id} value={b.payslip_batch_id}>
                    Lần #{b.revision} · {b.file_name} ({b.status}
                    {b.is_stale ? " - Stale" : ""})
                  </option>
                ))}
              </select>
              {statusMeta ? (
                <StatusBadge tone={statusMeta.tone} dot>
                  {statusMeta.label}
                </StatusBadge>
              ) : null}
              {selectedBatch?.paid_at ? (
                <span className="text-xs text-muted">
                  Chi lúc {formatVnDateTime(selectedBatch.paid_at)}
                  {selectedBatch.paid_by_name ? ` bởi ${selectedBatch.paid_by_name}` : ""}
                </span>
              ) : null}
            </div>

            {selectedBatch ? (
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={buildBankPayoutOrderUrl(selectedBatch.payslip_batch_id, "xlsx")}
                  download
                  data-testid="wp-payslip-bank-order-link"
                  className={buttonClasses({ variant: "outline", size: "sm" })}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Lệnh Ngân hàng (.xlsx)</span>
                </a>

                <a
                  href={buildPayslipSignSheetUrl(selectedBatch.payslip_batch_id)}
                  download
                  data-testid="wp-payslip-sign-sheet-link"
                  className={buttonClasses({ variant: "outline", size: "sm" })}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Xuất Excel Bảng kê</span>
                </a>

                <a
                  href={buildPayslipPrintUrl(selectedBatch.payslip_batch_id)}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="wp-payslip-print-a4-link"
                  className={buttonClasses({ variant: "outline", size: "sm" })}
                >
                  <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>In Giấy ký nhận A4</span>
                </a>

                {selectedBatch.has_payment_evidence ? (
                  <a
                    href={`/api/workday-payroll/payslips/${encodeURIComponent(selectedBatch.payslip_batch_id)}/evidence`}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="wp-payslip-evidence-link"
                    className={buttonClasses({ variant: "outline", size: "sm" })}
                  >
                    <Receipt className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Xem UNC / Chứng từ</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                ) : null}

                {selectedBatch.can_publish ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={busyAction}
                    disabled={activePeriod?.status === "CLOSED"}
                    data-testid="wp-payslip-publish-btn"
                    onClick={() => void handlePublish()}
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Phát hành bảng lương</span>
                  </Button>
                ) : null}

                {selectedBatch.can_reject ? (
                  <Button
                    type="button"
                    variant="danger-outline"
                    size="sm"
                    loading={busyAction}
                    data-testid="wp-payslip-reject-btn"
                    onClick={() => setRejectOpen(true)}
                  >
                    <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Từ chối lô</span>
                  </Button>
                ) : null}

                {selectedBatch.can_mark_paid ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={busyAction}
                    data-testid="wp-payslip-mark-paid-btn"
                    onClick={() => setMarkPaidOpen(true)}
                  >
                    <Banknote className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Xác nhận chi lương (PAID) &amp; đính kèm UNC</span>
                  </Button>
                ) : selectedBatch.status === "PUBLISHED" &&
                  !selectedBatch.is_stale &&
                  access.has_active_disbursers &&
                  !access.is_disbursing_accountant ? (
                  <StatusBadge
                    tone="info"
                    dataTestId="wp-payslip-disburser-gated-note"
                  >
                    Chờ Kế toán chi tiền xác nhận thanh toán (PAID)
                  </StatusBadge>
                ) : null}
              </div>
            ) : null}
          </div>

          {selectedBatch?.status === "REJECTED" && selectedBatch.rejection_reason ? (
            <div className="mt-3">
              <StatusBanner tone="error" title="Lô bảng lương đã bị từ chối">
                <p className="text-xs">{selectedBatch.rejection_reason}</p>
              </StatusBanner>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Summary KPIs & Advance Reconcile Warning Banners */}
      {selectedBatch ? (
        <>
          <div className={styles.kpiGrid}>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Tổng dòng NLĐ</div>
              <div className={styles.kpiValue}>
                {selectedBatch.summary_json.total_rows}
              </div>
            </div>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Tổng thu nhập (Gross)</div>
              <div className={styles.kpiValue}>
                {formatVndDecimalText(selectedBatch.summary_json.total_gross_vnd)}
              </div>
            </div>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Đã ứng lương (BI)</div>
              <div className={styles.kpiValue}>
                {formatVndDecimalText(selectedBatch.summary_json.total_system_advance_vnd)}
              </div>
            </div>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Tổng Thực lĩnh (Net)</div>
              <div className={styles.kpiValue}>
                {formatVndDecimalText(selectedBatch.summary_json.total_net_pay_vnd)}
              </div>
            </div>
          </div>

          {mismatchCount > 0 ? (
            <StatusBanner
              tone="error"
              title={`Cảnh báo đỏ: ${mismatchCount} dòng lệch đối chiếu ứng lương`}
              dataTestId="wp-payslip-advance-mismatch-banner"
            >
              <p className="text-xs">
                Số tiền khấu trừ ứng lương nhập trên Excel khác với tổng ứng lương đã duyệt
                trên BI (`advance_reconcile_diff_vnd != 0`). Vui lòng kiểm tra các dòng
                đánh dấu đỏ bên dưới trước khi phát hành bảng lương.
              </p>
            </StatusBanner>
          ) : null}

          {unpaidWarningCount > 0 ? (
            <StatusBanner
              tone="warning"
              title={`Lưu ý: ${unpaidWarningCount} NLĐ có phiếu ứng lương đã duyệt chưa giải ngân`}
              dataTestId="wp-payslip-unpaid-advance-banner"
            >
              <p className="text-xs">
                Kiểm tra cột tách Đã giải ngân / Chưa giải ngân để đảm bảo không trừ nhầm
                khoản ứng lương chưa chuyển tiền thực tế cho NLĐ.
              </p>
            </StatusBanner>
          ) : null}

          {/* Payslip Rows Table */}
          <section className={styles.panelCard}>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-primary" aria-hidden="true" />
                <h3 className="text-sm font-bold text-[var(--navy)]">
                  Chi tiết Bảng lương &amp; Đối chiếu Ứng lương ({rows.length} dòng)
                </h3>
              </div>
              {selectedBatch.payment_note ? (
                <span className="text-xs text-muted">
                  Ghi chú chi: {selectedBatch.payment_note}
                </span>
              ) : null}
            </div>

            {loadingDetail ? (
              <p className="py-6 text-center text-sm text-muted">
                Đang tải chi tiết bảng lương...
              </p>
            ) : rows.length === 0 ? (
              <EmptyState
                title="Chưa có dòng dữ liệu bảng lương"
                description="Xuất khung bảng lương từ bảng công đã chốt, điền thu nhập và tải lên để đối chiếu."
              />
            ) : (
              <DataTableContainer>
                <table className="w-full min-w-[1180px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                      <th className="px-3 py-2">#</th>
                      <th className="px-3 py-2">Người lao động</th>
                      <th className="px-3 py-2 text-right">Tổng công</th>
                      <th className="px-3 py-2 text-right">Lương CB</th>
                      <th className="px-3 py-2 text-right">Tăng ca</th>
                      <th className="px-3 py-2 text-right">Phụ cấp</th>
                      <th className="px-3 py-2 text-right">Tổng thu nhập</th>
                      <th className="px-3 py-2 text-right">Ứng BI (Đã chi / Chưa chi)</th>
                      <th className="px-3 py-2 text-right">Trừ ứng (Excel)</th>
                      <th className="px-3 py-2 text-right">Lệch ứng lương</th>
                      <th className="px-3 py-2 text-right">Khấu trừ khác</th>
                      <th className="px-3 py-2 text-right">Thực lĩnh</th>
                      <th className="px-3 py-2">Trạng thái</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    {rows.map((row) => {
                      const hasDiff = isAdvanceReconcileMismatch(
                        row.advance_reconcile_diff_vnd,
                      );
                      const hasUnpaid = Number(row.system_advance_approved_unpaid_vnd) > 0;
                      return (
                        <tr
                          key={row.payslip_row_id}
                          data-testid={`wp-payslip-row-${row.row_index}`}
                          className={
                            hasDiff ? "bg-rose-500/5 dark:bg-rose-500/10" : undefined
                          }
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
                          <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                            {formatWorkdayNumeric(row.total_workdays)}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                            {formatVndDecimalText(row.base_salary_vnd)}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                            {formatVndDecimalText(row.overtime_salary_vnd)}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                            {formatVndDecimalText(row.allowance_bonus_vnd)}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-3 py-2 font-semibold`}>
                            {formatVndDecimalText(row.gross_income_vnd)}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                            <div className="font-semibold">
                              {formatVndDecimalText(row.system_advance_deduction_vnd)}
                            </div>
                            <div className="text-[11px] text-muted">
                              Chi: {formatVndDecimalText(row.system_advance_disbursed_vnd)}
                              {hasUnpaid ? (
                                <span className="ml-1 font-semibold text-amber-700 dark:text-amber-300">
                                  · Chưa chi:{" "}
                                  {formatVndDecimalText(
                                    row.system_advance_approved_unpaid_vnd,
                                  )}
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                            {formatVndDecimalText(row.imported_advance_deduction_vnd)}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                            {hasDiff ? (
                              <StatusBadge
                                tone="danger"
                                dataTestId={`wp-payslip-diff-alert-${row.row_index}`}
                              >
                                <AlertTriangle className="mr-1 h-3 w-3" aria-hidden="true" />
                                {formatVndDecimalText(row.advance_reconcile_diff_vnd)}
                              </StatusBadge>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
                                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                Khớp
                              </span>
                            )}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                            {formatVndDecimalText(
                              String(
                                (Number(row.uniform_gear_deduction_vnd ?? 0) || 0) +
                                  (Number(row.late_penalty_deduction_vnd ?? 0) || 0) +
                                  (Number(row.prev_negative_carryover_vnd ?? 0) || 0) +
                                  (Number(row.other_deduction_vnd ?? 0) || 0),
                              ),
                            )}
                          </td>
                          <td
                            className={`${styles.tableCellNumeric} px-3 py-2 font-bold text-[var(--navy)]`}
                          >
                            <div>{formatVndDecimalText(row.net_pay_vnd)}</div>
                            {row.overpaid_weekly_warning ? (
                              <div className="mt-1">
                                <StatusBadge
                                  tone="danger"
                                  dataTestId={`wp-payslip-overpaid-badge-${row.row_index}`}
                                >
                                  OVERPAID_WEEKLY_VS_BCC
                                </StatusBadge>
                              </div>
                            ) : null}
                            {Number(row.net_pay_vnd) < 0 ? (
                              <div className="mt-1 flex flex-col items-end gap-1">
                                <StatusBadge
                                  tone={
                                    netDispositionBadgeMeta(
                                      row.negative_carryover_disposition ??
                                        row.net_disposition,
                                    ).tone
                                  }
                                  dataTestId={`wp-payslip-negative-badge-${row.row_index}`}
                                >
                                  {
                                    netDispositionBadgeMeta(
                                      row.negative_carryover_disposition ??
                                        row.net_disposition,
                                    ).label
                                  }
                                </StatusBadge>
                                {canManageSelectedProject ? (
                                  <select
                                    aria-label="Xử lý âm lương"
                                    data-testid={`wp-payslip-carryover-select-${row.row_index}`}
                                    className="h-7 rounded border border-border bg-surface px-1.5 text-[11px]"
                                    disabled={updatingCarryoverRowId === row.payslip_row_id}
                                    value={
                                      row.negative_carryover_disposition ??
                                      (row.net_disposition === "PM_RECOVERY"
                                        ? "PM_RECOVERY"
                                        : "CARRYOVER_NEXT_PERIOD")
                                    }
                                    onChange={(e) =>
                                      void handleQuickCarryoverDisposition(
                                        row,
                                        e.target.value as NegativeCarryoverDisposition,
                                      )
                                    }
                                  >
                                    <option value="CARRYOVER_NEXT_PERIOD">Gối kỳ sau</option>
                                    <option value="PM_RECOVERY">Trừ QLDA</option>
                                    <option value="SETTLED">Đã tất toán</option>
                                  </select>
                                ) : null}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-col gap-1">
                              <StatusBadge
                                tone={
                                  row.payment_status === "PAID" ? "success" : "neutral"
                                }
                              >
                                {row.payment_status === "PAID" ? "Đã chi" : "Chưa chi"}
                              </StatusBadge>
                              {row.confirmation_state === "CONFIRMED_BY_WORKER" ? (
                                <StatusBadge tone="success">NLĐ đã xác nhận</StatusBadge>
                              ) : row.confirmation_state === "DISPUTED" ? (
                                <StatusBadge tone="danger">NLĐ báo sai lương</StatusBadge>
                              ) : null}
                              {canSwitchMode && row.worker_entry_id ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  data-testid={`wp-payslip-row-switch-mode-${row.row_index}`}
                                  onClick={() =>
                                    setModeSwitchTarget({
                                      workerEntryId: row.worker_entry_id!,
                                      displayName:
                                        row.resolved_worker_name || row.worker_name_raw,
                                    })
                                  }
                                >
                                  <ArrowLeftRight className="h-3 w-3" aria-hidden="true" />
                                  <span>Đổi Tuần↔Tháng</span>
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
            )}
          </section>

          <WorkdayPayrollEvidencePanel
            batch={selectedBatch}
            rows={rows}
            access={access}
            onUpdated={() =>
              loadBatches(
                selectedPeriodId,
                selectedProjectId,
                selectedBatch.payslip_batch_id,
              )
            }
          />
        </>
      ) : loadingList ? (
        <section className={styles.panelCard}>
          <p className="py-6 text-center text-sm text-muted">
            Đang tải danh sách bảng lương dự án...
          </p>
        </section>
      ) : (
        <EmptyState
          title="Chưa có bảng lương dự án trong kỳ này"
          description="Nhấn “Xuất khung bảng lương” để lấy sẵn danh sách NLĐ đã chốt công cùng tổng ứng lương BI, điền số tiền rồi tải lên."
        />
      )}

      {/* Wave 3: Unified Ledger, Template 2.0, Bank Order & Vendor Settlement */}
      <WorkdayPayrollUnifiedLedgerPanel
        selectedProjectId={selectedProjectId}
        selectedPayslipBatchId={selectedBatch?.payslip_batch_id ?? null}
        canEdit={canUploadPayslip && canManageSelectedProject}
        projects={projects}
        onImportedV2={async (newBatchId) => {
          await loadBatches(selectedPeriodId, selectedProjectId, newBatchId);
        }}
      />

      {/* Reject Payslip Batch Dialog */}
      <FormDialog
        open={rejectOpen}
        onOpenChange={(next) => {
          if (!busyAction) setRejectOpen(next);
        }}
        closeDisabled={busyAction}
        title="Từ chối lô bảng lương"
        description="Ghi rõ lý do từ chối để kế toán dự án chỉnh sửa và tải lại phiên bản mới."
      >
        <div className="space-y-3">
          <textarea
            rows={3}
            className="w-full rounded-xl border border-border bg-surface p-3 text-sm"
            placeholder="VD: Lệch khấu trừ ứng lương 2 công nhân cần đối chiếu lại..."
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busyAction}
              onClick={() => setRejectOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              loading={busyAction}
              onClick={() => void handleReject()}
            >
              Xác nhận từ chối
            </Button>
          </div>
        </div>
      </FormDialog>

      {/* Mark Paid (DISBURSING_ACCOUNTANT) + UNC Dialog */}
      <FormDialog
        open={markPaidOpen}
        onOpenChange={(next) => {
          if (!busyAction) setMarkPaidOpen(next);
        }}
        closeDisabled={busyAction}
        dataTestId="wp-payslip-mark-paid-dialog"
        title="Xác nhận chi lương (PAID) & đính kèm UNC"
        description={
          selectedBatch
            ? `Dự án ${selectedBatch.project_name || selectedBatch.project_id} · Lần #${selectedBatch.revision} · Tổng thực lĩnh: ${formatVndDecimalText(selectedBatch.summary_json.total_net_pay_vnd)}`
            : undefined
        }
      >
        <div className="space-y-3.5">
          <div className={styles.field}>
            <label htmlFor="wp-payslip-unc-input" className={styles.fieldLabel}>
              Ủy nhiệm chi / Chứng từ chi tổng (JPEG, PNG, WebP hoặc PDF ≤ 10MB)
            </label>
            <input
              ref={uncInputRef}
              id="wp-payslip-unc-input"
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,application/pdf,.jpg,.jpeg,.png,.webp,.pdf"
              disabled={busyAction}
              className={styles.control}
              onChange={(e) => setUncFiles(Array.from(e.target.files ?? []))}
            />
          </div>

          <div className={styles.field}>
            <label htmlFor="wp-payslip-payment-note" className={styles.fieldLabel}>
              Ghi chú thanh toán (tùy chọn)
            </label>
            <textarea
              id="wp-payslip-payment-note"
              rows={2}
              className="w-full rounded-xl border border-border bg-surface p-3 text-sm"
              placeholder="VD: Đã chuyển khoản ngân hàng đợt lương tháng 12..."
              value={paymentNote}
              disabled={busyAction}
              onChange={(e) => setPaymentNote(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busyAction}
              onClick={() => setMarkPaidOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={busyAction}
              data-testid="wp-payslip-mark-paid-confirm-btn"
              onClick={() => void handleMarkPaid()}
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Xác nhận đã chi lương (PAID)</span>
            </Button>
          </div>
        </div>
      </FormDialog>

      <WorkerPayrollModeSwitchDialog
        open={Boolean(modeSwitchTarget)}
        onOpenChange={(next) => {
          if (!next) setModeSwitchTarget(null);
        }}
        workerEntryId={modeSwitchTarget?.workerEntryId ?? null}
        workerDisplayName={modeSwitchTarget?.displayName ?? null}
        onSwitched={async () => {
          if (selectedBatch?.payslip_batch_id) {
            await loadDetail(selectedBatch.payslip_batch_id);
          }
        }}
      />
    </div>
  );
}

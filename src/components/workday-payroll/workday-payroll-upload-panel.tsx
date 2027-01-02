"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Send,
  Sparkles,
  Upload,
  UserCheck,
  XCircle,
} from "lucide-react";

import type {
  WorkdayImportBatch,
  WorkdayImportRowRecord,
  WorkdayReconPeriod,
} from "@/lib/workday-payroll/contract";
import { formatVnDate } from "@/lib/vn-date-format";
import { EmptyState } from "@/components/reporting/empty-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { OffsetPager } from "@/components/ui/offset-pager";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  batchStatusBadgeMeta,
  buildWorkdayRowsApiUrl,
  extractAiMatchSuggestions,
  extractDailyBreakdownEntries,
  formatWorkdayBorrowedIdBadge,
  formatWorkdayNumeric,
  matchTierBadgeMeta,
  sanitizeRowForDisplay,
  summarizeBatchHighlights,
  summarizeShiftBuckets,
  unwrapWorkdayApiData,
  type WorkdayProjectOption,
  type WorkdayUserOption,
} from "./workday-payroll-ui-model";
import { WorkdayPayrollReconciliationPanel } from "./workday-payroll-reconciliation-panel";
import { WorkdayPayrollSmartBccImporter } from "./workday-payroll-smart-bcc-importer";
import styles from "./workday-payroll.module.css";

const PREVIEW_PAGE_SIZE = 30;

export function WorkdayPayrollUploadPanel({
  periods,
  selectedPeriodId,
  onSelectPeriodId,
  batches,
  selectedBatch,
  onSelectBatchId,
  projects,
  users,
  onReloadBatchesAndAliases,
  canManageGlobal = true,
  manageableProjects,
  initialScopeProjectId = null,
}: {
  periods: readonly WorkdayReconPeriod[];
  selectedPeriodId: string;
  onSelectPeriodId: (periodId: string) => void;
  batches: readonly WorkdayImportBatch[];
  selectedBatch: WorkdayImportBatch | null;
  onSelectBatchId: (batchId: string) => void;
  projects: readonly WorkdayProjectOption[];
  users: readonly WorkdayUserOption[];
  onReloadBatchesAndAliases: (preferredBatchId?: string) => Promise<void>;
  canManageGlobal?: boolean;
  manageableProjects?: readonly WorkdayProjectOption[];
  initialScopeProjectId?: string | null;
}) {
  const notify = useNotify();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const effectiveManageableProjects = useMemo(
    () => (manageableProjects && manageableProjects.length > 0 ? manageableProjects : projects),
    [manageableProjects, projects],
  );

  const [scopeProjectId, setScopeProjectId] = useState<string>(() => {
    if (
      initialScopeProjectId &&
      effectiveManageableProjects.some((p) => p.project_id === initialScopeProjectId)
    ) {
      return initialScopeProjectId;
    }
    if (!canManageGlobal) {
      return effectiveManageableProjects[0]?.project_id ?? "";
    }
    return "";
  });
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [busyUpload, setBusyUpload] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [rows, setRows] = useState<WorkdayImportRowRecord[]>([]);
  const [rowsTotal, setRowsTotal] = useState(0);
  const [rowsOffset, setRowsOffset] = useState(0);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [tierFilter, setTierFilter] = useState<string>("");

  const [companyMapInputs, setCompanyMapInputs] = useState<Record<string, string>>({});
  const [recruiterMapInputs, setRecruiterMapInputs] = useState<
    Record<string, { mode: "USER" | "SYSTEM_POOL"; userId: string }>
  >({});

  const [confirmRow, setConfirmRow] = useState<WorkdayImportRowRecord | null>(null);
  const [manualWorkerId, setManualWorkerId] = useState("");
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [expandedRowIds, setExpandedRowIds] = useState<Record<string, boolean>>({});

  const activePeriod = useMemo(
    () => periods.find((p) => p.period_id === selectedPeriodId) ?? null,
    [periods, selectedPeriodId],
  );

  const highlights = useMemo(
    () => summarizeBatchHighlights(selectedBatch),
    [selectedBatch],
  );

  const loadPreviewRows = useCallback(
    async (batchId: string, offset: number, tier: string) => {
      if (!batchId) {
        setRows([]);
        setRowsTotal(0);
        return;
      }
      setRowsLoading(true);
      try {
        const url = buildWorkdayRowsApiUrl({
          batchId,
          matchTier: tier || null,
          limit: PREVIEW_PAGE_SIZE,
          offset,
        });
        const res = await fetch(url, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: { total_count?: number; rows?: WorkdayImportRowRecord[] };
          message?: string;
        } | null;
        if (!res.ok || !json?.ok || !json.data) {
          setErrorMsg(json?.message ?? "Không tải được danh sách dòng bảng công.");
          return;
        }
        setRows(Array.isArray(json.data.rows) ? json.data.rows : []);
        setRowsTotal(Number(json.data.total_count ?? 0));
      } catch {
        setErrorMsg("Mất kết nối khi tải danh sách dòng bảng công.");
      } finally {
        setRowsLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!selectedBatch?.batch_id) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadPreviewRows(selectedBatch.batch_id, rowsOffset, tierFilter);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedBatch?.batch_id, rowsOffset, tierFilter, loadPreviewRows]);

  const handleUpload = async () => {
    if (!selectedPeriodId) {
      setErrorMsg("Vui lòng chọn kỳ công trước khi tải tệp Excel.");
      return;
    }
    if (!canManageGlobal && !scopeProjectId) {
      setErrorMsg("Kế toán dự án bắt buộc chọn một dự án được phân công để tải bảng công.");
      return;
    }
    if (!selectedFile) {
      setErrorMsg("Vui lòng chọn tệp bảng công (.xlsx) theo mẫu chuẩn.");
      return;
    }
    setBusyUpload(true);
    setErrorMsg(null);
    try {
      const fd = new FormData();
      fd.append("file", selectedFile);
      fd.append("period_id", selectedPeriodId);
      if (scopeProjectId) {
        fd.append("scope_project_id", scopeProjectId);
      }
      const res = await fetch("/api/workday-payroll/batches", {
        method: "POST",
        credentials: "same-origin",
        body: fd,
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể tải lên tệp bảng công.");
        return;
      }
      const batch = unwrapWorkdayApiData<WorkdayImportBatch>(json, "batch");
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setRowsOffset(0);
      notify.success({
        title: `Đã tiếp nhận bảng công (Lần #${batch?.revision ?? 1})`,
      });
      await onReloadBatchesAndAliases(batch?.batch_id);
      if (batch?.batch_id) {
        await loadPreviewRows(batch.batch_id, 0, tierFilter);
      }
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi tải lên bảng công.");
    } finally {
      setBusyUpload(false);
    }
  };

  const handleSaveCompanyAlias = async (rawAlias: string, normalizedAlias: string) => {
    const projectId = companyMapInputs[normalizedAlias]?.trim();
    if (!projectId) {
      setErrorMsg(`Vui lòng chọn dự án cho mã công ty "${rawAlias}".`);
      return;
    }
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/workday-payroll/company-aliases", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          raw_alias: rawAlias,
          normalized_alias: normalizedAlias,
          project_id: projectId,
          active: true,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không lưu được ánh xạ công ty.");
        return;
      }
      notify.success({ title: `Đã lưu ánh xạ công ty "${rawAlias}"` });
      await handleRematch();
    } catch {
      setErrorMsg("Mất kết nối khi lưu ánh xạ công ty.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveRecruiterAlias = async (rawAlias: string, normalizedAlias: string) => {
    const entry = recruiterMapInputs[normalizedAlias] ?? { mode: "USER", userId: "" };
    if (entry.mode === "USER" && !entry.userId.trim()) {
      setErrorMsg(`Vui lòng chọn nhân sự hoặc chuyển sang SYSTEM_POOL cho "${rawAlias}".`);
      return;
    }
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/workday-payroll/recruiter-aliases", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(
          entry.mode === "SYSTEM_POOL"
            ? {
                raw_alias: rawAlias,
                normalized_alias: normalizedAlias,
                pool_code: "SYSTEM_POOL",
                active: true,
              }
            : {
                raw_alias: rawAlias,
                normalized_alias: normalizedAlias,
                target_app_user_id: entry.userId.trim(),
                active: true,
              },
        ),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không lưu được ánh xạ nhân viên.");
        return;
      }
      notify.success({ title: `Đã lưu ánh xạ nhân viên "${rawAlias}"` });
      await handleRematch();
    } catch {
      setErrorMsg("Mất kết nối khi lưu ánh xạ nhân viên.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleRematch = async () => {
    if (!selectedBatch?.batch_id) return;
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/batches/${encodeURIComponent(selectedBatch.batch_id)}/rematch`,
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
        setErrorMsg(json?.message ?? "Không thể chạy khớp lại bảng công.");
        return;
      }
      notify.success({ title: "Đã chạy khớp lại theo ánh xạ mới nhất" });
      await onReloadBatchesAndAliases(selectedBatch.batch_id);
      await loadPreviewRows(selectedBatch.batch_id, rowsOffset, tierFilter);
    } catch {
      setErrorMsg("Mất kết nối khi chạy khớp lại lô bảng công.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleTriggerAiMatch = async () => {
    if (!selectedBatch?.batch_id) return;
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/batches/${encodeURIComponent(selectedBatch.batch_id)}/ai-match`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({}),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { enqueued_count?: number; message?: string };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(
          json?.message ??
            "Không gọi được Gợi ý ghép AI (Tầng 2); kế toán vẫn chốt thủ công bình thường.",
        );
        return;
      }
      notify.success({
        title: "Đã gửi yêu cầu gợi ý ghép AI (Tầng 2)",
        description: json.data?.message ?? undefined,
      });
      await onReloadBatchesAndAliases(selectedBatch.batch_id);
      await loadPreviewRows(selectedBatch.batch_id, rowsOffset, tierFilter);
    } catch {
      setErrorMsg("Mất kết nối hoặc quá thời gian chờ AI (Tầng 2).");
    } finally {
      setBusyAction(false);
    }
  };

  const handleAcceptAiSuggestion = async (rowId: string, workerId: string) => {
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/rows/${encodeURIComponent(rowId)}/confirm-match`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ worker_id: workerId }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không chấp nhận được gợi ý AI.");
        return;
      }
      notify.success({ title: "Đã chấp nhận gợi ý AI & chốt định danh" });
      await onReloadBatchesAndAliases(selectedBatch?.batch_id);
      if (selectedBatch?.batch_id) {
        await loadPreviewRows(selectedBatch.batch_id, rowsOffset, tierFilter);
      }
    } catch {
      setErrorMsg("Mất kết nối khi xác nhận gợi ý AI.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmMatch = async () => {
    if (!confirmRow || !manualWorkerId.trim()) return;
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/rows/${encodeURIComponent(confirmRow.row_id)}/confirm-match`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ worker_id: manualWorkerId.trim() }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không chốt được hồ sơ công nhân.");
        return;
      }
      notify.success({ title: "Đã chốt định danh công nhân thủ công" });
      setConfirmRow(null);
      setManualWorkerId("");
      await onReloadBatchesAndAliases(selectedBatch?.batch_id);
      if (selectedBatch?.batch_id) {
        await loadPreviewRows(selectedBatch.batch_id, rowsOffset, tierFilter);
      }
    } catch {
      setErrorMsg("Mất kết nối khi chốt định danh công nhân.");
    } finally {
      setBusyAction(false);
    }
  };

  const handlePublishBatch = async () => {
    if (!selectedBatch?.batch_id) return;
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/batches/${encodeURIComponent(selectedBatch.batch_id)}/publish`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({}),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { stale_batch_count?: number };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không phát hành được lô bảng công.");
        return;
      }
      const staleCount = Number(json.data?.stale_batch_count ?? 0);
      notify.success({
        title: `Đã phát hành bảng công (Lần #${selectedBatch.revision})`,
        description:
          staleCount > 0
            ? `Đã tự động đánh dấu ${staleCount} bản cũ trong kỳ là Stale.`
            : undefined,
      });
      await onReloadBatchesAndAliases(selectedBatch.batch_id);
      await loadPreviewRows(selectedBatch.batch_id, rowsOffset, tierFilter);
    } catch {
      setErrorMsg("Mất kết nối khi phát hành bảng công.");
    } finally {
      setBusyAction(false);
    }
  };

  const handleRejectBatch = async () => {
    if (!selectedBatch?.batch_id) return;
    if (rejectReason.trim().length < 3) {
      setErrorMsg("Vui lòng nhập lý do từ chối tối thiểu 3 ký tự.");
      return;
    }
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/batches/${encodeURIComponent(selectedBatch.batch_id)}/reject`,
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
        setErrorMsg(json?.message ?? "Không thể từ chối lô bảng công.");
        return;
      }
      notify.success({ title: `Đã từ chối lô #${selectedBatch.revision}` });
      setRejectOpen(false);
      setRejectReason("");
      await onReloadBatchesAndAliases(selectedBatch.batch_id);
    } catch {
      setErrorMsg("Mất kết nối khi từ chối lô bảng công.");
    } finally {
      setBusyAction(false);
    }
  };

  const batchStatusMeta = selectedBatch
    ? batchStatusBadgeMeta(selectedBatch.status, selectedBatch.is_stale)
    : null;

  return (
    <div className="space-y-4" data-testid="workday-upload-panel">
      {/* 3-Step Smart Factory BCC Importer (.xls / .xlsx) */}
      <WorkdayPayrollSmartBccImporter
        periods={periods}
        selectedPeriodId={selectedPeriodId}
        projects={effectiveManageableProjects}
        initialProjectId={scopeProjectId}
        onImportCompleted={async (batchId) => {
          setRowsOffset(0);
          await onReloadBatchesAndAliases(batchId);
          await loadPreviewRows(batchId, 0, tierFilter);
        }}
      />

      {/* Legacy 13-Col Standard Template Upload Card */}
      <section className={styles.panelCard}>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-[minmax(0,13rem)_minmax(0,15rem)_minmax(0,1fr)_auto] lg:items-end">
          <div className={styles.field}>
            <label htmlFor="wp-upload-period" className={styles.fieldLabel}>
              Kỳ đối soát công *
            </label>
            <select
              id="wp-upload-period"
              data-testid="wp-upload-period-select"
              className={styles.control}
              value={selectedPeriodId}
              onChange={(e) => {
                setRowsOffset(0);
                onSelectPeriodId(e.target.value);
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
            <label htmlFor="wp-upload-scope-project" className={styles.fieldLabel}>
              Phạm vi bảng công {!canManageGlobal ? "*" : ""}
            </label>
            <select
              id="wp-upload-scope-project"
              data-testid="wp-upload-scope-project-select"
              className={styles.control}
              value={scopeProjectId}
              disabled={busyUpload || (!canManageGlobal && effectiveManageableProjects.length === 0)}
              onChange={(e) => {
                setScopeProjectId(e.target.value);
                setErrorMsg(null);
              }}
            >
              {canManageGlobal ? (
                <option value="">Tổng hợp toàn công ty</option>
              ) : effectiveManageableProjects.length === 0 ? (
                <option value="">Chưa có dự án được phân công</option>
              ) : null}
              {effectiveManageableProjects.map((p) => (
                <option key={p.project_id} value={p.project_id}>
                  {p.project_name} ({p.project_id})
                </option>
              ))}
            </select>
          </div>

          <div className={styles.field}>
            <label htmlFor="wp-xlsx-input" className={styles.fieldLabel}>
              Tệp Excel bảng công (.xlsx chuẩn 13 cột A:M, tối đa 10MB)
            </label>
            <input
              ref={fileInputRef}
              id="wp-xlsx-input"
              data-testid="wp-xlsx-file-input"
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={
                busyUpload ||
                activePeriod?.status === "CLOSED" ||
                (!canManageGlobal && !scopeProjectId)
              }
              className={styles.control}
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                setSelectedFile(file);
                setErrorMsg(null);
              }}
            />
          </div>

          <Button
            type="button"
            variant="primary"
            loading={busyUpload}
            disabled={
              activePeriod?.status === "CLOSED" || (!canManageGlobal && !scopeProjectId)
            }
            data-testid="wp-upload-submit-btn"
            onClick={() => void handleUpload()}
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            <span>Tải lên &amp; Kiểm tra</span>
          </Button>
        </div>

        {activePeriod?.status === "CLOSED" ? (
          <div className="mt-3">
            <StatusBanner tone="warning" title="Kỳ công này đã đóng">
              <p className="text-xs">
                Kỳ <strong>{activePeriod.label}</strong> đang ở trạng thái CLOSED; chỉ hỗ
                trợ tra cứu. Mở lại kỳ ở tab Quản trị Kỳ công nếu cần bổ sung revision mới.
              </p>
            </StatusBanner>
          </div>
        ) : null}

        {errorMsg ? (
          <div className="mt-3">
            <StatusBanner tone="error" role="alert">
              <p className="text-xs">{errorMsg}</p>
            </StatusBanner>
          </div>
        ) : null}
      </section>

      {/* Batch Selector & Lifecycle Actions */}
      {batches.length > 0 ? (
        <section className={styles.panelCard}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="wp-batch-select" className="text-xs font-semibold text-[var(--navy)]">
                Lô bảng công:
              </label>
              <select
                id="wp-batch-select"
                data-testid="wp-batch-select"
                className="h-9 rounded-lg border border-border bg-surface px-3 text-xs font-medium"
                value={selectedBatch?.batch_id ?? ""}
                onChange={(e) => {
                  setRowsOffset(0);
                  onSelectBatchId(e.target.value);
                }}
              >
                {batches.map((b) => (
                  <option key={b.batch_id} value={b.batch_id}>
                    Lần #{b.revision} · {b.file_name} ({b.status}
                    {b.is_stale ? " - Stale" : ""})
                  </option>
                ))}
              </select>
              {batchStatusMeta ? (
                <StatusBadge tone={batchStatusMeta.tone}>{batchStatusMeta.label}</StatusBadge>
              ) : null}
              {selectedBatch ? (
                <StatusBadge
                  tone={selectedBatch.scope_project_id ? "info" : "neutral"}
                  dataTestId="wp-batch-scope-badge"
                >
                  {selectedBatch.scope_project_id
                    ? `Dự án: ${selectedBatch.scope_project_name || selectedBatch.scope_project_id}`
                    : "Tổng hợp toàn công ty"}
                </StatusBadge>
              ) : null}
              {selectedBatch?.workday_finalized_at ? (
                <StatusBadge tone="success" dataTestId="wp-batch-finalized-badge">
                  Đã chốt công
                </StatusBadge>
              ) : null}
              {selectedBatch?.created_at ? (
                <span className="text-xs text-muted">
                  Tải lên: {formatVnDate(selectedBatch.created_at)}
                </span>
              ) : null}
            </div>

            {selectedBatch ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  loading={busyAction}
                  disabled={
                    selectedBatch.status === "PUBLISHED" ||
                    selectedBatch.status === "REJECTED"
                  }
                  data-testid="wp-rematch-btn"
                  onClick={() => void handleRematch()}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Khớp lại lô</span>
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={busyAction}
                  disabled={
                    selectedBatch.status === "PUBLISHED" ||
                    selectedBatch.status === "REJECTED"
                  }
                  data-testid="wp-ai-match-btn"
                  onClick={() => void handleTriggerAiMatch()}
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Gợi ý ghép AI (Tầng 2)</span>
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  loading={busyAction}
                  disabled={
                    selectedBatch.status === "PUBLISHED" ||
                    selectedBatch.status === "REJECTED" ||
                    activePeriod?.status === "CLOSED"
                  }
                  data-testid="wp-publish-btn"
                  onClick={() => void handlePublishBatch()}
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Phát hành bảng công</span>
                </Button>
                <Button
                  type="button"
                  variant="danger-outline"
                  size="sm"
                  loading={busyAction}
                  disabled={
                    selectedBatch.status === "PUBLISHED" ||
                    selectedBatch.status === "REJECTED"
                  }
                  data-testid="wp-reject-open-btn"
                  onClick={() => setRejectOpen(true)}
                >
                  <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Từ chối lô</span>
                </Button>
              </div>
            ) : null}
          </div>

          {selectedBatch?.status === "REJECTED" && selectedBatch.rejection_reason ? (
            <div className="mt-3">
              <StatusBanner tone="error" title="Lô đã bị từ chối">
                <p className="text-xs">{selectedBatch.rejection_reason}</p>
              </StatusBanner>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Summary KPIs & Warnings */}
      {selectedBatch ? (
        <>
          <div className={styles.kpiGrid}>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Tổng dòng dữ liệu</div>
              <div className={styles.kpiValue}>{highlights.totalRows}</div>
            </div>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Khớp tự động / Đã chốt</div>
              <div className={styles.kpiValue}>
                {highlights.autoMatchedCount + highlights.manualConfirmedCount}
              </div>
            </div>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Trùng / Chưa khớp</div>
              <div className={styles.kpiValue}>
                {highlights.ambiguousCount + highlights.unmatchedCount}
              </div>
            </div>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Cảnh báo giờ / công thức</div>
              <div className={styles.kpiValue}>
                {highlights.hoursOver450Count +
                  highlights.hoursMultiplierCount +
                  highlights.formulaErrorCount}
              </div>
            </div>
          </div>

          {/* PA 1A & Parse Warnings */}
          {highlights.hoursOver450Count > 0 ||
          highlights.hoursMultiplierCount > 0 ||
          highlights.formulaErrorCount > 0 ||
          highlights.dateIssueCount > 0 ||
          highlights.duplicateNameCount > 0 ? (
            <StatusBanner
              tone={highlights.formulaErrorCount > 0 ? "error" : "warning"}
              title="Cảnh báo kiểm toán file Excel"
              dataTestId="wp-audit-warnings-banner"
            >
              <ul className="list-disc space-y-1 pl-4 text-xs">
                {highlights.hoursOver450Count > 0 || highlights.hoursMultiplierCount > 0 ? (
                  <li>
                    <strong>Cảnh báo PA 1A (&gt;450h / công thức *3):</strong> Phát hiện{" "}
                    {highlights.hoursOver450Count} dòng vượt 450 giờ thực tế và{" "}
                    {highlights.hoursMultiplierCount} ô dùng công thức nhân (*3). Vui lòng
                    kiểm tra cột Tổng số giờ trước khi Phát hành.
                  </li>
                ) : null}
                {highlights.formulaErrorCount > 0 ? (
                  <li>
                    <strong>Lỗi công thức Excel (#REF!/#VALUE!):</strong>{" "}
                    {highlights.formulaErrorCount} dòng có ô lỗi công thức.
                  </li>
                ) : null}
                {highlights.dateIssueCount > 0 ? (
                  <li>
                    <strong>Cảnh báo/lỗi ngày vào-nghỉ:</strong> {highlights.dateIssueCount}{" "}
                    dòng cần rà soát định dạng ngày.
                  </li>
                ) : null}
                {highlights.duplicateNameCount > 0 ? (
                  <li>
                    <strong>Dòng trùng tên trong cùng dự án:</strong>{" "}
                    {highlights.duplicateNameCount} dòng cần kiểm tra định danh.
                  </li>
                ) : null}
              </ul>
            </StatusBanner>
          ) : null}

          {/* Wave 4: BCC Reconciliation Diff, Factory Code Backfill & ON -> OFF Sync */}
          {selectedBatch.scope_project_id ? (
            <WorkdayPayrollReconciliationPanel
              key={selectedBatch.batch_id}
              batchId={selectedBatch.batch_id}
              canEdit={true}
              onUpdated={async () => {
                await onReloadBatchesAndAliases(selectedBatch.batch_id);
                await loadPreviewRows(selectedBatch.batch_id, rowsOffset, tierFilter);
              }}
            />
          ) : null}

          {/* Inline Unmapped Aliases Block */}
          {highlights.unmappedCompanies.length > 0 ||
          highlights.unmappedRecruiters.length > 0 ? (
            <section
              className={styles.aliasBox}
              data-testid="wp-inline-unmapped-aliases"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[var(--navy)]">
                    Mã Công ty &amp; Mã Nhân viên mới chưa ánh xạ
                  </h3>
                  <p className="text-xs text-muted">
                    Gán nhanh trực tiếp rồi nhấn Lưu để tự động chạy Khớp lại toàn bộ lô.
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                {highlights.unmappedCompanies.map((item) => {
                  const rawLabel = item.raw_samples[0] ?? item.normalized_alias;
                  return (
                    <div
                      key={item.normalized_alias}
                      className="grid grid-cols-1 gap-2 rounded-xl border border-border bg-surface p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,16rem)_auto] sm:items-center"
                    >
                      <div className="text-xs">
                        <span className="font-semibold text-[var(--navy)]">
                          Công ty: {rawLabel}
                        </span>
                        <span className="ml-2 text-muted">({item.row_count} dòng)</span>
                      </div>
                      <select
                        aria-label={`Chọn dự án cho ${rawLabel}`}
                        className="h-9 rounded-lg border border-border bg-surface px-2.5 text-xs"
                        value={companyMapInputs[item.normalized_alias] ?? ""}
                        onChange={(e) =>
                          setCompanyMapInputs((prev) => ({
                            ...prev,
                            [item.normalized_alias]: e.target.value,
                          }))
                        }
                      >
                        <option value="">-- Chọn dự án chuẩn --</option>
                        {projects.map((p) => (
                          <option key={p.project_id} value={p.project_id}>
                            {p.project_name} ({p.project_id})
                          </option>
                        ))}
                      </select>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        loading={busyAction}
                        onClick={() =>
                          void handleSaveCompanyAlias(rawLabel, item.normalized_alias)
                        }
                      >
                        Lưu &amp; Khớp lại
                      </Button>
                    </div>
                  );
                })}

                {highlights.unmappedRecruiters.map((item) => {
                  const rawLabel = item.raw_samples[0] ?? item.normalized_alias;
                  const state = recruiterMapInputs[item.normalized_alias] ?? {
                    mode: "USER" as const,
                    userId: "",
                  };
                  return (
                    <div
                      key={item.normalized_alias}
                      className="grid grid-cols-1 gap-2 rounded-xl border border-border bg-surface p-3 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,15rem)_auto] lg:items-center"
                    >
                      <div className="text-xs">
                        <span className="font-semibold text-[var(--navy)]">
                          Nhân viên: {rawLabel}
                        </span>
                        <span className="ml-2 text-muted">({item.row_count} dòng)</span>
                      </div>
                      <select
                        aria-label={`Loại ánh xạ ${rawLabel}`}
                        className="h-9 rounded-lg border border-border bg-surface px-2 text-xs"
                        value={state.mode}
                        onChange={(e) =>
                          setRecruiterMapInputs((prev) => ({
                            ...prev,
                            [item.normalized_alias]: {
                              mode:
                                e.target.value === "SYSTEM_POOL" ? "SYSTEM_POOL" : "USER",
                              userId: prev[item.normalized_alias]?.userId ?? "",
                            },
                          }))
                        }
                      >
                        <option value="USER">Nhân sự nội bộ</option>
                        <option value="SYSTEM_POOL">SYSTEM_POOL (HR/MKT/CTV/VENDOR)</option>
                      </select>
                      {state.mode === "USER" ? (
                        <select
                          aria-label={`Chọn nhân sự cho ${rawLabel}`}
                          className="h-9 rounded-lg border border-border bg-surface px-2.5 text-xs"
                          value={state.userId}
                          onChange={(e) =>
                            setRecruiterMapInputs((prev) => ({
                              ...prev,
                              [item.normalized_alias]: {
                                mode: "USER",
                                userId: e.target.value,
                              },
                            }))
                          }
                        >
                          <option value="">-- Chọn nhân sự --</option>
                          {users.map((u) => (
                            <option key={u.app_user_id} value={u.app_user_id}>
                              {u.display_name}
                              {u.employee_code ? ` (${u.employee_code})` : ""}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-xs font-medium text-muted">
                          Gán vào nguồn SYSTEM_POOL
                        </span>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        loading={busyAction}
                        onClick={() =>
                          void handleSaveRecruiterAlias(rawLabel, item.normalized_alias)
                        }
                      >
                        Lưu &amp; Khớp lại
                      </Button>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          {/* Preview Rows Table */}
          <section className={styles.panelCard}>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[var(--navy)]">
                Chi tiết dòng bảng công ({rowsTotal})
              </h3>
              <select
                aria-label="Lọc theo mức khớp"
                className="h-9 rounded-lg border border-border bg-surface px-2.5 text-xs"
                value={tierFilter}
                onChange={(e) => {
                  setRowsOffset(0);
                  setTierFilter(e.target.value);
                }}
              >
                <option value="">Tất cả trạng thái khớp</option>
                <option value="AI_SUGGESTED">AI gợi ý (AI_SUGGESTED)</option>
                <option value="AMBIGUOUS">Trùng / Mơ hồ (AMBIGUOUS)</option>
                <option value="UNMATCHED">Chưa khớp (UNMATCHED)</option>
                <option value="AUTO_DETERMINISTIC">Khớp tự động</option>
                <option value="CONFIRMED_MANUAL">Đã chốt thủ công</option>
              </select>
            </div>

            {rowsLoading ? (
              <p className="py-6 text-center text-sm text-muted">Đang tải dữ liệu dòng...</p>
            ) : rows.length === 0 ? (
              <EmptyState
                title="Không có dòng bảng công"
                description="Không tìm thấy dòng phù hợp bộ lọc trong lô đã chọn."
              />
            ) : (
              <>
                <DataTableContainer>
                  <table className="w-full min-w-[920px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                        <th className="px-3 py-2">#</th>
                        <th className="px-3 py-2">Công ty / Dự án</th>
                        <th className="px-3 py-2">Công nhân</th>
                        <th className="px-3 py-2 text-right">Tổng công</th>
                        <th className="px-3 py-2 text-right">Tổng giờ</th>
                        <th className="px-3 py-2">Nhân viên</th>
                        <th className="px-3 py-2">Trạng thái khớp</th>
                        <th className="px-3 py-2 text-right">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/70">
                      {rows.map((row) => {
                        const display = sanitizeRowForDisplay(row);
                        const tierMeta = matchTierBadgeMeta(row.match_tier);
                        const aiSuggestions = extractAiMatchSuggestions(row);
                        const topAi = aiSuggestions[0] ?? null;
                        const shiftBuckets = summarizeShiftBuckets(row);
                        const dailyEntries = extractDailyBreakdownEntries(
                          row.daily_breakdown_json,
                        );
                        const hasShiftBreakdown =
                          shiftBuckets.length > 0 || dailyEntries.length > 0;
                        const isExpanded = Boolean(expandedRowIds[row.row_id]);
                        return (
                          <Fragment key={row.row_id}>
                            <tr data-testid={`wp-preview-row-${row.row_index}`}>
                            <td className="px-3 py-2 font-mono text-muted">
                              <div className="flex items-center gap-1">
                                {hasShiftBreakdown ? (
                                  <button
                                    type="button"
                                    aria-expanded={isExpanded}
                                    aria-label={`Xem chi tiết ca/ngày dòng ${row.row_index}`}
                                    data-testid={`wp-row-expand-shifts-${row.row_index}`}
                                    onClick={() =>
                                      setExpandedRowIds((prev) => ({
                                        ...prev,
                                        [row.row_id]: !prev[row.row_id],
                                      }))
                                    }
                                    className="rounded p-0.5 text-muted hover:text-primary"
                                  >
                                    {isExpanded ? (
                                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                                    ) : (
                                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                                    )}
                                  </button>
                                ) : null}
                                <span>{row.row_index}</span>
                              </div>
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-medium text-foreground">
                                {row.project_name || row.company_raw}
                              </div>
                              {row.project_id ? (
                                <div className="text-[11px] text-muted">{row.project_id}</div>
                              ) : (
                                <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                                  Chưa ánh xạ dự án
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-semibold text-[var(--navy)]">
                                {display.workerDisplayName}
                              </div>
                              {row.resolved_worker_code ? (
                                <div className="text-[11px] text-muted">
                                  {display.isBorrowedId
                                    ? `${row.resolved_worker_code} · Bảng công: ${row.worker_name_raw}`
                                    : `→ ${row.resolved_worker_name} (${row.resolved_worker_code})`}
                                </div>
                              ) : null}
                              {row.employee_code_raw ? (
                                <div className="font-mono text-[11px] text-muted">
                                  Mã NV: {row.employee_code_raw}
                                </div>
                              ) : null}
                              {display.borrowedIdBadgeLabel ? (
                                <div className="mt-1">
                                  <StatusBadge
                                    tone="warning"
                                    dataTestId={`wp-preview-borrowed-id-badge-${row.row_index}`}
                                  >
                                    {display.borrowedIdBadgeLabel}
                                  </StatusBadge>
                                </div>
                              ) : null}
                            </td>
                            <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                              {formatWorkdayNumeric(row.total_workdays)}
                            </td>
                            <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                              <span>{formatWorkdayNumeric(row.total_hours, "h")}</span>
                              {display.hasHoursWarning ? (
                                <div className="mt-1">
                                  <span className={styles.warningChip}>
                                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                                    Cảnh báo PA 1A
                                  </span>
                                </div>
                              ) : null}
                            </td>
                            <td className="px-3 py-2">
                              <div>{display.recruiterLabel}</div>
                              {row.recruiter_mismatch ? (
                                <div className="mt-1 space-y-0.5">
                                  <StatusBadge
                                    tone="warning"
                                    dataTestId={`wp-row-recruiter-mismatch-${row.row_index}`}
                                  >
                                    RECRUITER_MISMATCH
                                  </StatusBadge>
                                  <div className="text-[11px] text-muted">
                                    BCC:{" "}
                                    {row.bcc_recruiter_display_name ||
                                      row.bcc_recruiter_name ||
                                      row.recruiter_raw ||
                                      "—"}
                                  </div>
                                </div>
                              ) : null}
                            </td>
                            <td className="px-3 py-2">
                              <StatusBadge tone={tierMeta.tone}>{tierMeta.label}</StatusBadge>
                              {row.match_tier === "AI_SUGGESTED" && topAi ? (
                                <div className="mt-1 rounded-md border border-primary/25 bg-[var(--selected-bg)] p-1.5 text-[11px]">
                                  <div className="font-semibold text-[var(--navy)]">
                                    Gợi ý AI (cần kế toán xác nhận)
                                  </div>
                                  <div>
                                    {topAi.full_name || topAi.worker_code || topAi.worker_id}
                                    {topAi.score !== null ? ` · ${topAi.score}đ` : ""}
                                  </div>
                                  {topAi.reason ? (
                                    <div className="text-muted">{topAi.reason}</div>
                                  ) : null}
                                </div>
                              ) : null}
                              {row.parse_issues.length > 0 ? (
                                <div className="mt-1 text-[11px] text-muted">
                                  {row.parse_issues[0].message}
                                </div>
                              ) : null}
                            </td>
                            <td className="px-3 py-2 text-right">
                              <div className="flex flex-wrap justify-end gap-1.5">
                                {row.match_tier === "AI_SUGGESTED" && topAi ? (
                                  <Button
                                    type="button"
                                    variant="primary"
                                    size="sm"
                                    disabled={busyAction}
                                    data-testid={`wp-accept-ai-${row.row_index}`}
                                    onClick={() =>
                                      void handleAcceptAiSuggestion(row.row_id, topAi.worker_id)
                                    }
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>Chấp nhận gợi ý AI</span>
                                  </Button>
                                ) : null}
                                {row.match_candidates_json.length > 0 ||
                                row.match_tier === "AI_SUGGESTED" ||
                                row.match_tier === "AMBIGUOUS" ||
                                row.match_tier === "UNMATCHED" ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    data-testid={`wp-choose-candidate-${row.row_index}`}
                                    onClick={() => {
                                      setConfirmRow(row);
                                      setManualWorkerId(
                                        row.resolved_worker_id ??
                                          topAi?.worker_id ??
                                          row.match_candidates_json[0]?.worker_id ??
                                          "",
                                      );
                                    }}
                                  >
                                    <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>Chọn ứng viên</span>
                                  </Button>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                            {isExpanded && hasShiftBreakdown ? (
                              <tr
                                data-testid={`wp-row-shift-detail-${row.row_index}`}
                                className="bg-surface-subtle/60"
                              >
                                <td colSpan={8} className="px-4 py-2.5">
                                  <div className="space-y-2">
                                    {shiftBuckets.length > 0 ? (
                                      <div className="flex flex-wrap gap-1.5">
                                        {shiftBuckets.map((b) => (
                                          <span
                                            key={b.key}
                                            className="rounded-md border border-border bg-surface px-2 py-0.5 text-[11px]"
                                          >
                                            <span className="text-muted">{b.label}: </span>
                                            <strong className="font-mono text-foreground">
                                              {b.value}
                                            </strong>
                                          </span>
                                        ))}
                                      </div>
                                    ) : null}
                                    {dailyEntries.length > 0 ? (
                                      <div className="flex flex-wrap gap-1.5">
                                        {dailyEntries.map((d) => (
                                          <span
                                            key={d.date}
                                            className="rounded-md border border-border/80 bg-surface px-2 py-0.5 font-mono text-[10px] text-muted"
                                          >
                                            <strong className="text-foreground">
                                              {d.date.slice(8, 10)}/{d.date.slice(5, 7)}
                                            </strong>{" "}
                                            {d.summary}
                                          </span>
                                        ))}
                                      </div>
                                    ) : null}
                                  </div>
                                </td>
                              </tr>
                            ) : null}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </DataTableContainer>
                <div className="mt-3">
                  <OffsetPager
                    total={rowsTotal}
                    page={Math.floor(rowsOffset / PREVIEW_PAGE_SIZE) + 1}
                    pageCount={Math.max(1, Math.ceil(rowsTotal / PREVIEW_PAGE_SIZE))}
                    onPageChange={(nextPage) =>
                      setRowsOffset(Math.max(0, (nextPage - 1) * PREVIEW_PAGE_SIZE))
                    }
                  />
                </div>
              </>
            )}
          </section>
        </>
      ) : (
        <EmptyState
          title="Chưa có lô bảng công nào trong kỳ này"
          description="Hãy chọn tệp Excel theo mẫu chuẩn để tải lên và đối soát định danh."
        />
      )}

      {/* Manual Candidate Confirm Dialog */}
      <FormDialog
        open={confirmRow !== null}
        onOpenChange={(next) => {
          if (!next && !busyAction) setConfirmRow(null);
        }}
        title={
          confirmRow
            ? `Chọn hồ sơ công nhân · ${confirmRow.worker_name_raw}`
            : "Chọn ứng viên"
        }
        description="Hệ thống chỉ hiển thị tóm tắt đã che CCCD để đảm bảo an toàn PII."
        closeDisabled={busyAction}
      >
        {confirmRow ? (
          <div className="space-y-3">
            {confirmRow.match_candidates_json.length > 0 ? (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-[var(--navy)]">
                  Ứng viên gợi ý từ Tier-1 ({confirmRow.match_candidates_json.length})
                </p>
                {confirmRow.match_candidates_json.map((cand) => (
                  <label
                    key={cand.worker_id}
                    className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-surface p-2.5 text-xs"
                  >
                    <input
                      type="radio"
                      name="manual-worker-candidate"
                      value={cand.worker_id}
                      checked={manualWorkerId === cand.worker_id}
                      onChange={() => setManualWorkerId(cand.worker_id)}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 font-semibold text-[var(--navy)]">
                        <span>
                          {cand.worker_code} · Điểm {cand.score}
                        </span>
                        {cand.is_borrowed_id ? (
                          <StatusBadge tone="warning">
                            {formatWorkdayBorrowedIdBadge(
                              cand.borrowed_holder_full_name,
                              cand.borrowed_holder_cccd_masked,
                            ) ?? "Mượn CCCD"}
                          </StatusBadge>
                        ) : null}
                      </div>
                      <div className="text-muted">{cand.masked_summary}</div>
                      <div className="mt-0.5 text-[11px] text-muted">
                        Tín hiệu: {cand.signals.join(", ")}
                      </div>
                    </div>
                  </label>
                ))}
              </div>
            ) : null}

            <div className={styles.field}>
              <label htmlFor="wp-manual-worker-id" className={styles.fieldLabel}>
                Hoặc nhập UUID hồ sơ công nhân (`worker_id`)
              </label>
              <input
                id="wp-manual-worker-id"
                type="text"
                className={styles.control}
                placeholder="00000000-0000-4000-8000-000000000000"
                value={manualWorkerId}
                onChange={(e) => setManualWorkerId(e.target.value)}
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busyAction}
                onClick={() => setConfirmRow(null)}
              >
                Đóng
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={busyAction}
                disabled={!manualWorkerId.trim()}
                onClick={() => void handleConfirmMatch()}
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Xác nhận khớp</span>
              </Button>
            </div>
          </div>
        ) : null}
      </FormDialog>

      {/* Reject Batch Dialog */}
      <FormDialog
        open={rejectOpen}
        onOpenChange={(next) => {
          if (!busyAction) setRejectOpen(next);
        }}
        title="Từ chối lô bảng công"
        description="Ghi rõ lý do từ chối để bộ phận nhân sự/nhà máy chỉnh sửa và tải lại revision mới."
        closeDisabled={busyAction}
      >
        <div className="space-y-3">
          <textarea
            rows={3}
            className="w-full rounded-xl border border-border bg-surface p-3 text-sm"
            placeholder="VD: Cột Tổng giờ có dòng công thức nhân *3 sai..."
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
              onClick={() => void handleRejectBatch()}
            >
              Xác nhận từ chối
            </Button>
          </div>
        </div>
      </FormDialog>
    </div>
  );
}

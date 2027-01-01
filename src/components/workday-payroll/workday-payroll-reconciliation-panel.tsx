"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Hash,
  RefreshCw,
  UserMinus,
  Users,
} from "lucide-react";

import type { BccReconciliationDiffResult } from "@/lib/workday-payroll/contract";
import { formatVnDateOrEmpty } from "@/lib/vn-date-format";
import { EmptyState } from "@/components/reporting/empty-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import { formatWorkdayNumeric } from "./workday-payroll-ui-model";
import styles from "./workday-payroll.module.css";

export type ReconciliationBucketKey =
  | "factory_codes"
  | "bcc_left"
  | "bi_off_worked"
  | "ghost_on"
  | "unmatched";

type PendingOffboardItem = {
  entry_id: string;
  worker_name: string;
  employee_code: string | null;
  leave_date: string;
  source: "bcc_left" | "ghost_on";
};

export function WorkdayPayrollReconciliationPanel({
  batchId,
  canEdit,
  initialDiff = null,
  initialBucket = "factory_codes",
  onUpdated,
}: {
  batchId: string;
  canEdit: boolean;
  initialDiff?: BccReconciliationDiffResult | null;
  initialBucket?: ReconciliationBucketKey;
  onUpdated?: () => Promise<void>;
}) {
  const notify = useNotify();

  const [diff, setDiff] = useState<BccReconciliationDiffResult | null>(initialDiff);
  const [bucket, setBucket] = useState<ReconciliationBucketKey>(initialBucket);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [overwriteFactoryCodes, setOverwriteFactoryCodes] = useState(false);
  const [selectedBccLeftIds, setSelectedBccLeftIds] = useState<Record<string, boolean>>({});
  const [selectedGhostIds, setSelectedGhostIds] = useState<Record<string, boolean>>({});
  const [ghostLeaveDate, setGhostLeaveDate] = useState<string>(
    initialDiff?.period_end ?? "",
  );

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingOffboard, setPendingOffboard] = useState<PendingOffboardItem[]>([]);
  const [offboardReason, setOffboardReason] = useState("Đồng bộ nghỉ việc theo BCC nhà máy");

  const loadDiff = useCallback(async (targetBatchId: string) => {
    if (!targetBatchId) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/batches/${encodeURIComponent(targetBatchId)}/reconciliation`,
        { method: "GET", credentials: "same-origin", cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: BccReconciliationDiffResult;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setErrorMsg(json?.message ?? "Không tải được đối soát BCC.");
        return;
      }
      setDiff(json.data);
      setGhostLeaveDate((prev) => prev || json.data?.period_end || "");
      setSelectedBccLeftIds({});
      setSelectedGhostIds({});
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi tải đối soát BCC.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialDiff !== null || !batchId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadDiff(batchId);
    });
    return () => {
      cancelled = true;
    };
  }, [batchId, initialDiff, loadDiff]);

  const eligibleFactoryCodeCount = useMemo(() => {
    if (!diff) return 0;
    return diff.factory_code_candidates.filter(
      (c) =>
        !c.has_duplicate_name_in_project &&
        (c.change_kind === "FILL_NULL" || overwriteFactoryCodes),
    ).length;
  }, [diff, overwriteFactoryCodes]);

  const selectedBccLeftItems = useMemo(() => {
    if (!diff) return [];
    return diff.bcc_left_but_bi_still_on.filter((r) => selectedBccLeftIds[r.entry_id]);
  }, [diff, selectedBccLeftIds]);

  const selectedGhostItems = useMemo(() => {
    if (!diff) return [];
    return diff.ghost_on_in_bi.filter((r) => selectedGhostIds[r.entry_id]);
  }, [diff, selectedGhostIds]);

  const handleBackfillFactoryCodes = async () => {
    if (!diff || eligibleFactoryCodeCount === 0) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/batches/${encodeURIComponent(batchId)}/reconciliation/backfill-factory-codes`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            overwrite_existing: overwriteFactoryCodes,
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: {
          filled_count: number;
          overwritten_count: number;
          skipped_ambiguous_count: number;
        };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setErrorMsg(json?.message ?? "Không nạp được Mã NV nhà máy.");
        return;
      }
      notify.success({
        title: `Đã nạp ${json.data.filled_count + json.data.overwritten_count} Mã NV nhà máy`,
        description: `Điền mới: ${json.data.filled_count} · Cập nhật (giữ lịch sử): ${json.data.overwritten_count} · Bỏ qua mơ hồ: ${json.data.skipped_ambiguous_count}`,
      });
      await loadDiff(batchId);
      if (onUpdated) await onUpdated();
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi nạp Mã NV nhà máy.");
    } finally {
      setBusy(false);
    }
  };

  const openOffboardConfirm = (source: "bcc_left" | "ghost_on") => {
    if (source === "bcc_left") {
      if (selectedBccLeftItems.length === 0) return;
      setPendingOffboard(
        selectedBccLeftItems.map((r) => ({
          entry_id: r.entry_id,
          worker_name: r.worker_name,
          employee_code: r.factory_employee_code || r.employee_code,
          leave_date: r.bcc_leave_date,
          source: "bcc_left",
        })),
      );
      setOffboardReason("Đồng bộ nghỉ việc theo BCC nhà máy");
      setConfirmOpen(true);
      return;
    }

    if (selectedGhostItems.length === 0) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ghostLeaveDate)) {
      setErrorMsg("Vui lòng chọn ngày nghỉ việc hợp lệ cho danh sách ON vắng mặt.");
      return;
    }
    setPendingOffboard(
      selectedGhostItems.map((r) => ({
        entry_id: r.entry_id,
        worker_name: r.worker_name,
        employee_code: r.factory_employee_code || r.employee_code,
        leave_date: ghostLeaveDate,
        source: "ghost_on",
      })),
    );
    setOffboardReason("Nghỉ việc (ON vắng mặt trên BCC nhà máy)");
    setConfirmOpen(true);
  };

  const handleConfirmOffboard = async () => {
    if (pendingOffboard.length === 0) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/batches/${encodeURIComponent(batchId)}/reconciliation/offboard`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            items: pendingOffboard.map((item) => ({
              entry_id: item.entry_id,
              leave_date: item.leave_date,
              reason: offboardReason.trim() || undefined,
            })),
            default_reason: offboardReason.trim() || "Đồng bộ nghỉ việc theo BCC nhà máy",
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: {
          applied_count: number;
          already_off_count: number;
          skipped_count: number;
        };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setErrorMsg(json?.message ?? "Không chuyển được trạng thái ON -> OFF.");
        return;
      }
      setConfirmOpen(false);
      setPendingOffboard([]);
      notify.success({
        title: `Đã chuyển ${json.data.applied_count} hồ sơ ON -> OFF`,
        description: `Đã OFF trước đó: ${json.data.already_off_count} · Bỏ qua: ${json.data.skipped_count}`,
      });
      await loadDiff(batchId);
      if (onUpdated) await onUpdated();
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi chuyển ON -> OFF.");
    } finally {
      setBusy(false);
    }
  };

  const summary = diff?.summary;
  const kpiPills: Array<{
    key: ReconciliationBucketKey;
    label: string;
    count: number;
    toneClass: string;
  }> = [
    {
      key: "factory_codes",
      label: "Mã NV cần nạp",
      count: summary?.factory_code_candidates_count ?? 0,
      toneClass: "text-primary",
    },
    {
      key: "bcc_left",
      label: "Nghỉ trên BCC · BI còn ON",
      count: summary?.bcc_left_but_bi_still_on_count ?? 0,
      toneClass: "text-rose-700 dark:text-rose-300",
    },
    {
      key: "bi_off_worked",
      label: "BI OFF · BCC có công",
      count: summary?.bi_off_before_period_but_worked_count ?? 0,
      toneClass: "text-amber-700 dark:text-amber-300",
    },
    {
      key: "ghost_on",
      label: "ON vắng mặt (Ghost ON)",
      count: summary?.ghost_on_in_bi_count ?? 0,
      toneClass: "text-orange-700 dark:text-orange-300",
    },
    {
      key: "unmatched",
      label: "Chưa có / Sai dự án",
      count: summary?.unmatched_bcc_rows_count ?? 0,
      toneClass: "text-slate-700 dark:text-slate-300",
    },
  ];

  return (
    <section
      className={styles.panelCard}
      data-testid="wp-reconciliation-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div>
          <h3 className="text-sm font-bold text-[var(--navy)]">
            Đối soát BCC vs Hồ sơ BI
          </h3>
          {diff ? (
            <p className="text-[11px] text-muted">
              Dự án {diff.project_id} · Kỳ {formatVnDateOrEmpty(diff.period_start)} –{" "}
              {formatVnDateOrEmpty(diff.period_end)} · Thiếu STK:{" "}
              <strong>{diff.summary.missing_bank_count}</strong>
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          loading={loading}
          data-testid="wp-recon-refresh-btn"
          onClick={() => void loadDiff(batchId)}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Làm mới</span>
        </Button>
      </div>

      {/* 5-Pill KPI Strip */}
      <div
        className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5"
        role="tablist"
        aria-label="Nhóm đối soát BCC"
      >
        {kpiPills.map((pill) => {
          const active = bucket === pill.key;
          return (
            <button
              key={pill.key}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`wp-recon-pill-${pill.key}`}
              onClick={() => setBucket(pill.key)}
              className={`rounded-xl border px-3 py-2 text-left transition-colors ${
                active
                  ? "border-primary bg-[var(--selected-bg)]"
                  : "border-border/70 bg-surface hover:bg-surface-muted/40"
              }`}
            >
              <div className="text-[11px] font-medium text-muted">{pill.label}</div>
              <div className={`mt-0.5 font-mono text-lg font-bold ${pill.toneClass}`}>
                {pill.count}
              </div>
            </button>
          );
        })}
      </div>

      {errorMsg ? (
        <div className="mt-3">
          <StatusBanner tone="error" role="alert">
            <p className="text-xs">{errorMsg}</p>
          </StatusBanner>
        </div>
      ) : null}

      {loading && !diff ? (
        <p className="py-6 text-center text-xs text-muted">Đang tải đối soát BCC...</p>
      ) : null}

      {/* Bucket 1: Factory Employee Code Candidates */}
      {diff && bucket === "factory_codes" ? (
        <div className="mt-3 space-y-2.5" data-testid="wp-recon-bucket-factory-codes">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                data-testid="wp-recon-overwrite-codes-checkbox"
                checked={overwriteFactoryCodes}
                onChange={(e) => setOverwriteFactoryCodes(e.target.checked)}
              />
              <span>Ghi đè mã đã thay đổi (tự lưu lịch sử mã cũ)</span>
            </label>

            {canEdit ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={busy}
                disabled={eligibleFactoryCodeCount === 0}
                data-testid="wp-recon-backfill-codes-btn"
                onClick={() => void handleBackfillFactoryCodes()}
              >
                <Hash className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Nạp Mã NV nhà máy ({eligibleFactoryCodeCount})</span>
              </Button>
            ) : null}
          </div>

          {diff.factory_code_candidates.length === 0 ? (
            <EmptyState
              title="Tất cả dòng đã khớp đều đã có Mã NV nhà máy"
              description="Không có mã nhà máy mới cần nạp từ lô BCC này."
            />
          ) : (
            <DataTableContainer>
              <table className="w-full min-w-[760px] text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-[11px] uppercase text-muted">
                    <th className="px-2.5 py-2">NLĐ</th>
                    <th className="px-2.5 py-2">Mã BI</th>
                    <th className="px-2.5 py-2">Mã NM hiện tại</th>
                    <th className="px-2.5 py-2">Mã NM mới (BCC)</th>
                    <th className="px-2.5 py-2">Loại thay đổi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {diff.factory_code_candidates.map((item) => (
                    <tr key={item.row_id}>
                      <td className="px-2.5 py-2 font-semibold">{item.worker_name}</td>
                      <td className="px-2.5 py-2 font-mono text-muted">
                        {item.employee_code || "—"}
                      </td>
                      <td className="px-2.5 py-2 font-mono">
                        {item.current_factory_code || "—"}
                      </td>
                      <td className="px-2.5 py-2 font-mono font-bold text-primary">
                        {item.candidate_factory_code}
                      </td>
                      <td className="px-2.5 py-2">
                        {item.has_duplicate_name_in_project ? (
                          <StatusBadge tone="warning">Bỏ qua: trùng tên</StatusBadge>
                        ) : item.change_kind === "FILL_NULL" ? (
                          <StatusBadge tone="success">Điền mới</StatusBadge>
                        ) : (
                          <StatusBadge tone="info">Đổi mã (giữ lịch sử)</StatusBadge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableContainer>
          )}
        </div>
      ) : null}

      {/* Bucket 2: BCC Left, BI Still ON */}
      {diff && bucket === "bcc_left" ? (
        <div className="mt-3 space-y-2.5" data-testid="wp-recon-bucket-bcc-left">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={
                  diff.bcc_left_but_bi_still_on.length > 0 &&
                  selectedBccLeftItems.length === diff.bcc_left_but_bi_still_on.length
                }
                onChange={(e) => {
                  const checked = e.target.checked;
                  const next: Record<string, boolean> = {};
                  if (checked) {
                    for (const r of diff.bcc_left_but_bi_still_on) next[r.entry_id] = true;
                  }
                  setSelectedBccLeftIds(next);
                }}
              />
              <span>Chọn tất cả ({diff.bcc_left_but_bi_still_on.length})</span>
            </label>

            {canEdit ? (
              <Button
                type="button"
                variant="danger-outline"
                size="sm"
                loading={busy}
                disabled={selectedBccLeftItems.length === 0}
                data-testid="wp-recon-offboard-bcc-left-btn"
                onClick={() => openOffboardConfirm("bcc_left")}
              >
                <UserMinus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Chuyển ON -&gt; OFF theo BCC ({selectedBccLeftItems.length})</span>
              </Button>
            ) : null}
          </div>

          {diff.bcc_left_but_bi_still_on.length === 0 ? (
            <EmptyState
              title="Không có lệch nghỉ việc"
              description="Tất cả NLĐ có ngày nghỉ trên BCC đều đã OFF trên BI."
            />
          ) : (
            <DataTableContainer>
              <table className="w-full min-w-[780px] text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-[11px] uppercase text-muted">
                    <th className="w-9 px-2.5 py-2" />
                    <th className="px-2.5 py-2">NLĐ</th>
                    <th className="px-2.5 py-2">Mã NV</th>
                    <th className="px-2.5 py-2">Ngày nghỉ BCC</th>
                    <th className="px-2.5 py-2 text-right">Tổng giờ</th>
                    <th className="px-2.5 py-2">Trạng thái BI</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {diff.bcc_left_but_bi_still_on.map((item) => (
                    <tr key={item.entry_id}>
                      <td className="px-2.5 py-2">
                        <input
                          type="checkbox"
                          aria-label={`Chọn ${item.worker_name}`}
                          checked={Boolean(selectedBccLeftIds[item.entry_id])}
                          onChange={(e) =>
                            setSelectedBccLeftIds((prev) => ({
                              ...prev,
                              [item.entry_id]: e.target.checked,
                            }))
                          }
                        />
                      </td>
                      <td className="px-2.5 py-2 font-semibold">{item.worker_name}</td>
                      <td className="px-2.5 py-2 font-mono text-muted">
                        {item.factory_employee_code || item.employee_code || "—"}
                      </td>
                      <td className="px-2.5 py-2 font-mono font-semibold text-rose-700 dark:text-rose-300">
                        {formatVnDateOrEmpty(item.bcc_leave_date)}
                      </td>
                      <td className={`${styles.tableCellNumeric} px-2.5 py-2`}>
                        {formatWorkdayNumeric(item.total_hours, "h")}
                      </td>
                      <td className="px-2.5 py-2">
                        <StatusBadge tone="success">{item.bi_status}</StatusBadge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableContainer>
          )}
        </div>
      ) : null}

      {/* Bucket 3: BI OFF Before Period, But Worked on BCC */}
      {diff && bucket === "bi_off_worked" ? (
        <div className="mt-3" data-testid="wp-recon-bucket-bi-off-worked">
          {diff.bi_off_before_period_but_worked.length === 0 ? (
            <EmptyState
              title="Không có NLĐ OFF phát sinh công"
              description="Không có hồ sơ OFF trước kỳ nào vẫn phát sinh giờ/công trên BCC."
            />
          ) : (
            <DataTableContainer>
              <table className="w-full min-w-[760px] text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-[11px] uppercase text-muted">
                    <th className="px-2.5 py-2">NLĐ</th>
                    <th className="px-2.5 py-2">Mã NV</th>
                    <th className="px-2.5 py-2">Ngày OFF trên BI</th>
                    <th className="px-2.5 py-2 text-right">Giờ BCC</th>
                    <th className="px-2.5 py-2 text-right">Công BCC</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {diff.bi_off_before_period_but_worked.map((item) => (
                    <tr key={item.row_id}>
                      <td className="px-2.5 py-2 font-semibold">{item.worker_name}</td>
                      <td className="px-2.5 py-2 font-mono text-muted">
                        {item.factory_employee_code || item.employee_code || "—"}
                      </td>
                      <td className="px-2.5 py-2 font-mono text-amber-700 dark:text-amber-300">
                        {formatVnDateOrEmpty(item.bi_leave_date || item.bi_effective_date)}
                      </td>
                      <td className={`${styles.tableCellNumeric} px-2.5 py-2`}>
                        {formatWorkdayNumeric(item.total_hours, "h")}
                      </td>
                      <td className={`${styles.tableCellNumeric} px-2.5 py-2`}>
                        {formatWorkdayNumeric(item.total_workdays)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableContainer>
          )}
        </div>
      ) : null}

      {/* Bucket 4: Ghost ON in BI */}
      {diff && bucket === "ghost_on" ? (
        <div className="mt-3 space-y-2.5" data-testid="wp-recon-bucket-ghost-on">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="flex items-center gap-2 text-foreground">
                <input
                  type="checkbox"
                  checked={
                    diff.ghost_on_in_bi.length > 0 &&
                    selectedGhostItems.length === diff.ghost_on_in_bi.length
                  }
                  onChange={(e) => {
                    const checked = e.target.checked;
                    const next: Record<string, boolean> = {};
                    if (checked) {
                      for (const r of diff.ghost_on_in_bi) next[r.entry_id] = true;
                    }
                    setSelectedGhostIds(next);
                  }}
                />
                <span>Chọn tất cả ({diff.ghost_on_in_bi.length})</span>
              </label>

              {canEdit ? (
                <label className="flex items-center gap-1.5">
                  <span className="text-muted">Ngày nghỉ:</span>
                  <input
                    type="date"
                    aria-label="Ngày nghỉ việc cho Ghost ON"
                    data-testid="wp-recon-ghost-leave-date"
                    className="h-8 rounded-lg border border-border bg-surface px-2 text-xs"
                    value={ghostLeaveDate}
                    onChange={(e) => setGhostLeaveDate(e.target.value)}
                  />
                </label>
              ) : null}
            </div>

            {canEdit ? (
              <Button
                type="button"
                variant="danger-outline"
                size="sm"
                loading={busy}
                disabled={selectedGhostItems.length === 0 || !ghostLeaveDate}
                data-testid="wp-recon-offboard-ghost-btn"
                onClick={() => openOffboardConfirm("ghost_on")}
              >
                <UserMinus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Chuyển ON -&gt; OFF theo BCC ({selectedGhostItems.length})</span>
              </Button>
            ) : null}
          </div>

          {diff.ghost_on_in_bi.length === 0 ? (
            <EmptyState
              title="Không có hồ sơ ON vắng mặt"
              description="Tất cả NLĐ đang ON đều có mặt trong lô BCC này."
            />
          ) : (
            <DataTableContainer>
              <table className="w-full min-w-[760px] text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-[11px] uppercase text-muted">
                    <th className="w-9 px-2.5 py-2" />
                    <th className="px-2.5 py-2">NLĐ</th>
                    <th className="px-2.5 py-2">Mã NV</th>
                    <th className="px-2.5 py-2">Loại / Nguồn</th>
                    <th className="px-2.5 py-2">Ngày vào</th>
                    <th className="px-2.5 py-2">STK</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {diff.ghost_on_in_bi.map((item) => (
                    <tr key={item.entry_id}>
                      <td className="px-2.5 py-2">
                        <input
                          type="checkbox"
                          aria-label={`Chọn ${item.worker_name}`}
                          checked={Boolean(selectedGhostIds[item.entry_id])}
                          onChange={(e) =>
                            setSelectedGhostIds((prev) => ({
                              ...prev,
                              [item.entry_id]: e.target.checked,
                            }))
                          }
                        />
                      </td>
                      <td className="px-2.5 py-2 font-semibold">{item.worker_name}</td>
                      <td className="px-2.5 py-2 font-mono text-muted">
                        {item.factory_employee_code || item.employee_code || "—"}
                      </td>
                      <td className="px-2.5 py-2">
                        {item.labor_type || "—"} ·{" "}
                        {item.provider_type === "vendor" ? "Vendor" : "Nội bộ"}
                      </td>
                      <td className="px-2.5 py-2 font-mono">
                        {formatVnDateOrEmpty(item.first_work_date) || "—"}
                      </td>
                      <td className="px-2.5 py-2">
                        {item.has_valid_bank ? (
                          <StatusBadge tone="success">Đủ STK</StatusBadge>
                        ) : (
                          <StatusBadge tone="warning">Thiếu STK</StatusBadge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableContainer>
          )}
        </div>
      ) : null}

      {/* Bucket 5: Unmatched BCC Rows */}
      {diff && bucket === "unmatched" ? (
        <div className="mt-3" data-testid="wp-recon-bucket-unmatched">
          {diff.unmatched_bcc_rows.length === 0 ? (
            <EmptyState
              title="100% dòng BCC đã khớp hồ sơ BI"
              description="Không còn dòng chưa khớp hoặc lệch dự án."
            />
          ) : (
            <DataTableContainer>
              <table className="w-full min-w-[820px] text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-[11px] uppercase text-muted">
                    <th className="px-2.5 py-2">#</th>
                    <th className="px-2.5 py-2">Họ tên (BCC)</th>
                    <th className="px-2.5 py-2">Mã NM</th>
                    <th className="px-2.5 py-2">Vào / Nghỉ</th>
                    <th className="px-2.5 py-2 text-right">Giờ</th>
                    <th className="px-2.5 py-2">Phân loại gợi ý</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {diff.unmatched_bcc_rows.map((item) => (
                    <tr key={item.row_id}>
                      <td className="px-2.5 py-2 font-mono text-muted">{item.row_index}</td>
                      <td className="px-2.5 py-2 font-semibold">{item.worker_name_raw}</td>
                      <td className="px-2.5 py-2 font-mono">
                        {item.factory_worker_code_raw || item.employee_code_raw || "—"}
                      </td>
                      <td className="px-2.5 py-2 font-mono text-[11px]">
                        {formatVnDateOrEmpty(item.join_date) || "—"} →{" "}
                        {formatVnDateOrEmpty(item.leave_date) || "—"}
                      </td>
                      <td className={`${styles.tableCellNumeric} px-2.5 py-2`}>
                        {formatWorkdayNumeric(item.total_hours, "h")}
                      </td>
                      <td className="px-2.5 py-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {item.other_project_match ? (
                            <span
                              data-testid={`wp-recon-other-project-${item.row_index}`}
                              className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300"
                            >
                              <Users className="h-3 w-3" aria-hidden="true" />
                              Đang ở dự án{" "}
                              {item.other_project_match.project_name ||
                                item.other_project_match.project_id}
                            </span>
                          ) : null}
                          {item.is_legacy_pre_bi_hint ? (
                            <span
                              data-testid={`wp-recon-legacy-pre-bi-${item.row_index}`}
                              className="inline-flex items-center gap-1 rounded-full bg-slate-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300"
                            >
                              Hồ sơ cũ trước BI
                            </span>
                          ) : null}
                          {!item.other_project_match && !item.is_legacy_pre_bi_hint ? (
                            <StatusBadge tone="danger">Chưa có trên BI</StatusBadge>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableContainer>
          )}
        </div>
      ) : null}

      {/* Confirmation Dialog for Batch ON -> OFF */}
      <FormDialog
        open={confirmOpen}
        onOpenChange={(next) => {
          if (!next && !busy) setConfirmOpen(false);
        }}
        closeDisabled={busy}
        dataTestId="wp-recon-offboard-confirm-dialog"
        title={`Xác nhận chuyển ON -> OFF (${pendingOffboard.length} NLĐ)`}
        description="Hệ thống ghi lịch sử trạng thái OFF mới (idempotent) kèm nhật ký kiểm toán."
      >
        <div className="space-y-3 text-xs">
          <div className="max-h-52 space-y-1.5 overflow-y-auto rounded-lg border border-border bg-surface-muted/30 p-2.5">
            {pendingOffboard.map((item) => (
              <div
                key={item.entry_id}
                className="flex items-center justify-between gap-2 border-b border-border/50 pb-1 last:border-b-0 last:pb-0"
              >
                <span className="font-semibold">
                  {item.worker_name}{" "}
                  <span className="font-mono font-normal text-muted">
                    ({item.employee_code || "—"})
                  </span>
                </span>
                <span className="font-mono font-semibold text-rose-700 dark:text-rose-300">
                  Nghỉ: {formatVnDateOrEmpty(item.leave_date)}
                </span>
              </div>
            ))}
          </div>

          <div className={styles.field}>
            <label htmlFor="wp-recon-offboard-reason" className={styles.fieldLabel}>
              Lý do nghỉ việc
            </label>
            <input
              id="wp-recon-offboard-reason"
              type="text"
              className={styles.control}
              value={offboardReason}
              onChange={(e) => setOffboardReason(e.target.value)}
            />
          </div>

          <StatusBanner tone="warning">
            <p className="flex items-center gap-1.5 text-[11px]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Hồ sơ đã OFF trước đó sẽ được bỏ qua tự động, không tạo bản ghi trùng.
            </p>
          </StatusBanner>

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setConfirmOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              loading={busy}
              data-testid="wp-recon-offboard-confirm-submit-btn"
              onClick={() => void handleConfirmOffboard()}
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Xác nhận ON -&gt; OFF</span>
            </Button>
          </div>
        </div>
      </FormDialog>
    </section>
  );
}

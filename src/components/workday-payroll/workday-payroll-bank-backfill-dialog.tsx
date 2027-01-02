"use client";

import { useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, CreditCard, Upload } from "lucide-react";

import type { BankBackfillPreviewResult } from "@/lib/workday-payroll/contract";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import type { WorkdayProjectOption } from "./workday-payroll-ui-model";
import styles from "./workday-payroll.module.css";

export type BankBackfillWorkbookMeta = {
  file_name: string;
  file_ext: "xlsx" | "xls";
  selected_sheet_name: string;
  sheets: Array<{
    index: number;
    name: string;
    sample_row_count: number;
    has_name_and_account: boolean;
  }>;
  parsed_row_count: number;
  skipped_rows: Array<{ row_number: number; reason: string; worker_name_masked: string | null }>;
  warnings: string[];
};

export function WorkdayPayrollBankBackfillDialog({
  open,
  onOpenChange,
  projects,
  initialProjectId = "",
  initialWorkbook = null,
  initialPreview = null,
  onApplied,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  projects: readonly WorkdayProjectOption[];
  initialProjectId?: string;
  initialWorkbook?: BankBackfillWorkbookMeta | null;
  initialPreview?: BankBackfillPreviewResult | null;
  onApplied?: () => Promise<void>;
}) {
  const notify = useNotify();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [projectId, setProjectId] = useState(
    initialProjectId || projects[0]?.project_id || "",
  );
  const [file, setFile] = useState<File | null>(null);
  const [selectedSheet, setSelectedSheet] = useState(
    initialWorkbook?.selected_sheet_name ?? "",
  );
  const [workbook, setWorkbook] = useState<BankBackfillWorkbookMeta | null>(
    initialWorkbook,
  );
  const [preview, setPreview] = useState<BankBackfillPreviewResult | null>(
    initialPreview,
  );
  const [selectedKeys, setSelectedKeys] = useState<Record<string, boolean>>(() => {
    const map: Record<string, boolean> = {};
    for (const r of initialPreview?.rows ?? []) {
      if (r.classification === "WILL_FILL" && r.entry_id) {
        map[`${r.row_index}:${r.entry_id}`] = true;
      }
    }
    return map;
  });
  const [allowOverwriteConflicts, setAllowOverwriteConflicts] = useState(false);

  const [busyPreview, setBusyPreview] = useState(false);
  const [busyApply, setBusyApply] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const runPreview = async (targetFile: File, targetSheet?: string) => {
    if (!projectId) {
      setErrorMsg("Vui lòng chọn dự án cần nạp STK.");
      return;
    }
    setBusyPreview(true);
    setErrorMsg(null);
    try {
      const fd = new FormData();
      fd.append("project_id", projectId);
      fd.append("file", targetFile);
      if (targetSheet) fd.append("sheet_name", targetSheet);

      const res = await fetch("/api/workday-payroll/bank-backfill/preview", {
        method: "POST",
        credentials: "same-origin",
        body: fd,
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: {
          workbook: BankBackfillWorkbookMeta | null;
          preview: BankBackfillPreviewResult;
        };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setErrorMsg(json?.message ?? "Không đọc được file Excel ngân hàng.");
        return;
      }

      setWorkbook(json.data.workbook);
      setSelectedSheet(json.data.workbook?.selected_sheet_name ?? "");
      setPreview(json.data.preview);
      setAllowOverwriteConflicts(false);

      // Only pre-check WILL_FILL; CONFLICT_EXISTING_BANK stays UNCHECKED by default.
      const preChecked: Record<string, boolean> = {};
      for (const r of json.data.preview.rows) {
        if (r.classification === "WILL_FILL" && r.entry_id) {
          preChecked[`${r.row_index}:${r.entry_id}`] = true;
        }
      }
      setSelectedKeys(preChecked);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi xem trước file STK.");
    } finally {
      setBusyPreview(false);
    }
  };

  const selectedRows = useMemo(() => {
    if (!preview) return [];
    return preview.rows.filter((r) => {
      if (!r.entry_id) return false;
      const key = `${r.row_index}:${r.entry_id}`;
      if (!selectedKeys[key]) return false;
      if (r.classification === "WILL_FILL") return true;
      if (r.classification === "CONFLICT_EXISTING_BANK" && allowOverwriteConflicts) {
        return true;
      }
      return false;
    });
  }, [preview, selectedKeys, allowOverwriteConflicts]);

  const handleApply = async () => {
    if (!preview || selectedRows.length === 0) return;
    setBusyApply(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/workday-payroll/bank-backfill/apply", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          project_id: preview.project_id,
          allow_overwrite: allowOverwriteConflicts,
          items: selectedRows.map((r) => ({
            entry_id: r.entry_id!,
            account_number: r.account_number,
            bank_id: r.resolved_bank_id,
            bank_name: r.resolved_bank_name || r.bank_raw,
            account_holder_name: r.account_holder_name,
            overwrite:
              allowOverwriteConflicts && r.classification === "CONFLICT_EXISTING_BANK",
          })),
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: {
          filled_count: number;
          overwritten_count: number;
          skipped_conflict_count: number;
        };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setErrorMsg(json?.message ?? "Không áp dụng được cập nhật STK.");
        return;
      }
      notify.success({
        title: `Đã nạp STK cho ${json.data.filled_count + json.data.overwritten_count} NLĐ`,
        description: `Điền mới: ${json.data.filled_count} · Ghi đè: ${json.data.overwritten_count} · Bỏ qua xung đột: ${json.data.skipped_conflict_count}`,
      });
      if (onApplied) await onApplied();
      onOpenChange(false);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi lưu STK.");
    } finally {
      setBusyApply(false);
    }
  };

  const resetAndClose = (next: boolean) => {
    if (!next && (busyPreview || busyApply)) return;
    onOpenChange(next);
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={resetAndClose}
      closeDisabled={busyPreview || busyApply}
      dataTestId="wp-bank-backfill-dialog"
      title="Nạp STK hàng loạt từ Excel"
      description="Tải file đi lệnh ngân hàng (.xlsx / .xls) để xem trước và điền STK thiếu cho NLĐ."
    >
      <div className="space-y-3 text-xs">
        {/* Step 1: Project + File Upload + Optional Sheet Picker */}
        <div className="grid grid-cols-1 gap-2 rounded-xl border border-border bg-surface-muted/30 p-3 sm:grid-cols-2">
          <div className={styles.field}>
            <label htmlFor="wp-bb-project" className={styles.fieldLabel}>
              Dự án
            </label>
            <select
              id="wp-bb-project"
              data-testid="wp-bank-backfill-project-select"
              className={styles.control}
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p.project_id} value={p.project_id}>
                  {p.project_name} ({p.project_id})
                </option>
              ))}
            </select>
          </div>

          <div className={styles.field}>
            <label htmlFor="wp-bb-file" className={styles.fieldLabel}>
              File Excel (.xlsx / .xls)
            </label>
            <input
              ref={fileRef}
              id="wp-bb-file"
              data-testid="wp-bank-backfill-file-input"
              type="file"
              accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
              className={styles.control}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </div>

          {workbook && workbook.sheets.length > 1 ? (
            <div className={`${styles.field} sm:col-span-2`}>
              <label htmlFor="wp-bb-sheet" className={styles.fieldLabel}>
                Chọn sheet dữ liệu ({workbook.sheets.length} sheet)
              </label>
              <select
                id="wp-bb-sheet"
                data-testid="wp-bank-backfill-sheet-select"
                className={styles.control}
                value={selectedSheet}
                onChange={(e) => {
                  const nextSheet = e.target.value;
                  setSelectedSheet(nextSheet);
                  if (file) void runPreview(file, nextSheet);
                }}
              >
                {workbook.sheets.map((s) => (
                  <option key={s.name} value={s.name}>
                    {s.name} ({s.sample_row_count} dòng)
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="sm:col-span-2 flex justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={busyPreview}
              disabled={!file || !projectId}
              data-testid="wp-bank-backfill-preview-btn"
              onClick={() => {
                if (file) void runPreview(file, selectedSheet || undefined);
              }}
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Xem trước đối chiếu</span>
            </Button>
          </div>
        </div>

        {errorMsg ? (
          <StatusBanner tone="error" role="alert">
            <p className="text-xs">{errorMsg}</p>
          </StatusBanner>
        ) : null}

        {/* Step 2: Summary Badges & Preview Table */}
        {preview ? (
          <>
            <div className="flex flex-wrap gap-1.5" data-testid="wp-bank-backfill-summary">
              <StatusBadge tone="success">
                Sẽ điền mới: {preview.summary.will_fill_count}
              </StatusBadge>
              <StatusBadge tone="neutral">
                Đã khớp: {preview.summary.already_matches_count}
              </StatusBadge>
              <StatusBadge tone="warning">
                Xung đột STK cũ: {preview.summary.conflict_existing_bank_count}
              </StatusBadge>
              <StatusBadge tone="info">
                Trùng tên: {preview.summary.ambiguous_name_count}
              </StatusBadge>
              <StatusBadge tone="danger">
                Chưa khớp: {preview.summary.unmatched_count}
              </StatusBadge>
            </div>

            {preview.summary.conflict_existing_bank_count > 0 ? (
              <StatusBanner tone="warning">
                <label className="flex cursor-pointer items-start gap-2 text-[11px]">
                  <input
                    type="checkbox"
                    data-testid="wp-bank-backfill-overwrite-opt-in"
                    checked={allowOverwriteConflicts}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAllowOverwriteConflicts(next);
                      if (!next) {
                        setSelectedKeys((prev) => {
                          const cleaned = { ...prev };
                          for (const r of preview.rows) {
                            if (r.classification === "CONFLICT_EXISTING_BANK" && r.entry_id) {
                              delete cleaned[`${r.row_index}:${r.entry_id}`];
                            }
                          }
                          return cleaned;
                        });
                      }
                    }}
                  />
                  <span>
                    <AlertTriangle className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
                    <strong>Cảnh báo ghi đè STK cũ:</strong> Có{" "}
                    {preview.summary.conflict_existing_bank_count} NLĐ đã có STK khác trên
                    BI. Chỉ tích chọn dòng xung đột khi bạn chắc chắn muốn ghi đè.
                  </span>
                </label>
              </StatusBanner>
            ) : null}

            <div className="max-h-72 overflow-auto">
              <DataTableContainer>
                <table className="w-full min-w-[760px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-[11px] uppercase text-muted">
                      <th className="w-9 px-2 py-1.5" />
                      <th className="px-2 py-1.5">NLĐ</th>
                      <th className="px-2 py-1.5">STK mới</th>
                      <th className="px-2 py-1.5">Ngân hàng</th>
                      <th className="px-2 py-1.5">Phân loại / STK cũ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    {preview.rows.map((r) => {
                      const key = r.entry_id ? `${r.row_index}:${r.entry_id}` : `un:${r.row_index}`;
                      const isWillFill = r.classification === "WILL_FILL";
                      const isConflict = r.classification === "CONFLICT_EXISTING_BANK";
                      const selectable =
                        Boolean(r.entry_id) &&
                        (isWillFill || (isConflict && allowOverwriteConflicts));
                      return (
                        <tr key={key}>
                          <td className="px-2 py-1.5">
                            <input
                              type="checkbox"
                              disabled={!selectable}
                              checked={selectable && Boolean(selectedKeys[key])}
                              aria-label={`Chọn dòng ${r.row_index} ${r.input_worker_name}`}
                              onChange={(e) =>
                                setSelectedKeys((prev) => ({
                                  ...prev,
                                  [key]: e.target.checked,
                                }))
                              }
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <div className="font-semibold">
                              {r.worker_name || r.input_worker_name}
                            </div>
                            <div className="font-mono text-[11px] text-muted">
                              {r.factory_employee_code || r.employee_code || "—"}
                            </div>
                          </td>
                          <td className="px-2 py-1.5 font-mono font-semibold">
                            {r.account_number}
                          </td>
                          <td className="px-2 py-1.5">
                            {r.resolved_bank_name || r.bank_raw || "—"}
                            {r.resolved_bank_id ? (
                              <span className="ml-1 font-mono text-[10px] text-muted">
                                ({r.resolved_bank_id})
                              </span>
                            ) : null}
                          </td>
                          <td className="px-2 py-1.5">
                            {isWillFill ? (
                              <StatusBadge tone="success">Sẽ điền mới</StatusBadge>
                            ) : r.classification === "ALREADY_MATCHES" ? (
                              <StatusBadge tone="neutral">Đã khớp</StatusBadge>
                            ) : isConflict ? (
                              <div className="space-y-0.5">
                                <StatusBadge tone="warning">Xung đột STK cũ</StatusBadge>
                                <div className="font-mono text-[10px] text-muted">
                                  Cũ: {r.existing_account_masked || "—"} ·{" "}
                                  {r.existing_bank_name || "—"}
                                </div>
                              </div>
                            ) : r.classification === "AMBIGUOUS_NAME" ? (
                              <StatusBadge tone="info">Trùng tên (khóa chọn)</StatusBadge>
                            ) : (
                              <StatusBadge tone="danger">Chưa khớp</StatusBadge>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </DataTableContainer>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busyApply}
                onClick={() => resetAndClose(false)}
              >
                Đóng
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={busyApply}
                disabled={selectedRows.length === 0}
                data-testid="wp-bank-backfill-apply-btn"
                onClick={() => void handleApply()}
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Áp dụng nạp STK ({selectedRows.length})</span>
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </FormDialog>
  );
}

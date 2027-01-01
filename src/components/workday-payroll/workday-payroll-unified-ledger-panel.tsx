"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Building2,
  CreditCard,
  Download,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Scissors,
  Trash2,
  Upload,
} from "lucide-react";

import type {
  AdvanceRecoveryDisposition,
  BankPayoutListResult,
  PayrollDeductionItemType,
  PayrollDeductionItemsListResult,
  ProjectPayPeriod,
  UnifiedLedgerAdvanceItem,
  UnifiedLedgerFrameResult,
  VendorSettlementSummaryResult,
} from "@/lib/workday-payroll/contract";
import { EmptyState } from "@/components/reporting/empty-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  buildBankPayoutOrderUrl,
  buildCanonicalTemplateV2Url,
  buildVendorSettlementUrl,
  deductionRoutingBadgeMeta,
  formatVndDecimalText,
  formatWorkdayNumeric,
  PAYROLL_DEDUCTION_TYPE_LABELS,
  type WorkdayProjectOption,
} from "./workday-payroll-ui-model";
import { WorkdayPayrollBankBackfillDialog } from "./workday-payroll-bank-backfill-dialog";
import styles from "./workday-payroll.module.css";

export type Wave3LedgerSubTab = "ledger" | "bank-order" | "vendor-settlement";

const DEDUCTION_TYPE_OPTIONS: PayrollDeductionItemType[] = [
  "UNIFORM",
  "IC_CARD",
  "LOCKER_KEY",
  "UNDER_3_DAYS_PENALTY",
  "LATE_EARLY",
  "OTHER",
];

export function WorkdayPayrollUnifiedLedgerPanel({
  selectedProjectId,
  selectedPayslipBatchId,
  canEdit,
  projects = [],
  initialSubTab = "ledger",
  initialProjectPayPeriods = null,
  initialLedgerFrame = null,
  initialBankPayout = null,
  initialVendorSettlement = null,
  initialDeductions = null,
  onImportedV2,
}: {
  selectedProjectId: string;
  selectedPayslipBatchId: string | null;
  canEdit: boolean;
  projects?: readonly WorkdayProjectOption[];
  initialSubTab?: Wave3LedgerSubTab;
  initialProjectPayPeriods?: ProjectPayPeriod[] | null;
  initialLedgerFrame?: UnifiedLedgerFrameResult | null;
  initialBankPayout?: BankPayoutListResult | null;
  initialVendorSettlement?: VendorSettlementSummaryResult | null;
  initialDeductions?: PayrollDeductionItemsListResult | null;
  onImportedV2?: (batchId: string) => Promise<void>;
}) {
  const notify = useNotify();
  const templateV2InputRef = useRef<HTMLInputElement | null>(null);

  const [subTab, setSubTab] = useState<Wave3LedgerSubTab>(initialSubTab);
  const [payPeriods, setPayPeriods] = useState<ProjectPayPeriod[]>(
    initialProjectPayPeriods ?? [],
  );
  const [selectedPayPeriodId, setSelectedPayPeriodId] = useState<string>(
    initialLedgerFrame?.project_pay_period.project_pay_period_id ??
      initialProjectPayPeriods?.[0]?.project_pay_period_id ??
      "",
  );

  const [ledger, setLedger] = useState<UnifiedLedgerFrameResult | null>(
    initialLedgerFrame,
  );
  const [bankPayout, setBankPayout] = useState<BankPayoutListResult | null>(
    initialBankPayout,
  );
  const [vendorSettlement, setVendorSettlement] =
    useState<VendorSettlementSummaryResult | null>(initialVendorSettlement);
  const [deductions, setDeductions] =
    useState<PayrollDeductionItemsListResult | null>(initialDeductions);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [v2File, setV2File] = useState<File | null>(null);
  const [uploadingV2, setUploadingV2] = useState(false);
  const [bankBackfillOpen, setBankBackfillOpen] = useState(false);

  // Deduction Items Drawer
  const [deductionDrawerOpen, setDeductionDrawerOpen] = useState(false);
  const [newDedWorkerEntryId, setNewDedWorkerEntryId] = useState("");
  const [newDedType, setNewDedType] = useState<PayrollDeductionItemType>("UNIFORM");
  const [newDedAmount, setNewDedAmount] = useState("");
  const [newDedNote, setNewDedNote] = useState("");
  const [savingDed, setSavingDed] = useState(false);

  // Inline Advance Deduct Period Editor
  const [editingAdvance, setEditingAdvance] = useState<{
    advance: UnifiedLedgerAdvanceItem;
    workerName: string;
  } | null>(null);
  const [advMonthInput, setAdvMonthInput] = useState("");
  const [advDisposition, setAdvDisposition] =
    useState<AdvanceRecoveryDisposition>("NORMAL_DEDUCT");
  const [advNote, setAdvNote] = useState("");
  const [savingAdv, setSavingAdv] = useState(false);

  const loadPayPeriods = useCallback(async (projectId: string) => {
    if (!projectId) {
      setPayPeriods([]);
      setSelectedPayPeriodId("");
      return;
    }
    try {
      const res = await fetch(
        `/api/workday-payroll/project-cycles?project_id=${encodeURIComponent(projectId)}`,
        { method: "GET", credentials: "same-origin", cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { periods?: ProjectPayPeriod[] };
      } | null;
      if (!res.ok || !json?.ok) return;
      const list = Array.isArray(json.data?.periods) ? json.data.periods : [];
      setPayPeriods(list);
      setSelectedPayPeriodId((prev) =>
        list.some((p) => p.project_pay_period_id === prev)
          ? prev
          : (list[0]?.project_pay_period_id ?? ""),
      );
    } catch {
      // ignore transient network errors on period list
    }
  }, []);

  const loadUnifiedLedger = useCallback(async (projectPayPeriodId: string) => {
    if (!projectPayPeriodId) {
      setLedger(null);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/unified-ledger?project_pay_period_id=${encodeURIComponent(projectPayPeriodId)}`,
        { method: "GET", credentials: "same-origin", cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: UnifiedLedgerFrameResult;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setErrorMsg(json?.message ?? "Không tải được Sổ cái Tổng lương.");
        return;
      }
      setLedger(json.data);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi tải Sổ cái Tổng lương.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDeductions = useCallback(async (projectPayPeriodId: string) => {
    if (!projectPayPeriodId) return;
    try {
      const res = await fetch(
        `/api/workday-payroll/deduction-items?project_pay_period_id=${encodeURIComponent(projectPayPeriodId)}`,
        { method: "GET", credentials: "same-origin", cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: PayrollDeductionItemsListResult;
      } | null;
      if (res.ok && json?.ok && json.data) {
        setDeductions(json.data);
      }
    } catch {
      // ignore
    }
  }, []);

  const loadBankPayout = useCallback(async (payslipBatchId: string | null) => {
    if (!payslipBatchId) {
      setBankPayout(null);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(buildBankPayoutOrderUrl(payslipBatchId, "json"), {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: BankPayoutListResult;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setErrorMsg(json?.message ?? "Không tải được danh sách Lệnh chuyển khoản.");
        return;
      }
      setBankPayout(json.data);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi tải Lệnh ngân hàng.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadVendorSettlement = useCallback(
    async (projectPayPeriodId: string, payslipBatchId: string | null) => {
      if (!projectPayPeriodId) {
        setVendorSettlement(null);
        return;
      }
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetch(
          buildVendorSettlementUrl(projectPayPeriodId, "json", payslipBatchId),
          { method: "GET", credentials: "same-origin", cache: "no-store" },
        );
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: VendorSettlementSummaryResult;
          message?: string;
        } | null;
        if (!res.ok || !json?.ok || !json.data) {
          setErrorMsg(json?.message ?? "Không tải được Tổng hợp Vendor kỳ này.");
          return;
        }
        setVendorSettlement(json.data);
      } catch {
        setErrorMsg("Mất kết nối máy chủ khi tải Tổng hợp Vendor.");
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (initialProjectPayPeriods !== null || !selectedProjectId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadPayPeriods(selectedProjectId);
    });
    return () => {
      cancelled = true;
    };
  }, [initialProjectPayPeriods, selectedProjectId, loadPayPeriods]);

  useEffect(() => {
    if (!selectedPayPeriodId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      if (subTab === "ledger" && initialLedgerFrame === null) {
        void loadUnifiedLedger(selectedPayPeriodId);
      } else if (subTab === "vendor-settlement" && initialVendorSettlement === null) {
        void loadVendorSettlement(selectedPayPeriodId, selectedPayslipBatchId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    subTab,
    selectedPayPeriodId,
    selectedPayslipBatchId,
    initialLedgerFrame,
    initialVendorSettlement,
    loadUnifiedLedger,
    loadVendorSettlement,
  ]);

  useEffect(() => {
    if (subTab !== "bank-order" || initialBankPayout !== null) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadBankPayout(selectedPayslipBatchId);
    });
    return () => {
      cancelled = true;
    };
  }, [subTab, selectedPayslipBatchId, initialBankPayout, loadBankPayout]);

  const handleImportV2 = async () => {
    if (!selectedPayPeriodId || !v2File) {
      setErrorMsg("Vui lòng chọn kỳ dự án và tệp Mẫu 2.0 (.xlsx) đã điền.");
      return;
    }
    setUploadingV2(true);
    setErrorMsg(null);
    try {
      const fd = new FormData();
      fd.append("project_pay_period_id", selectedPayPeriodId);
      fd.append("file", v2File);
      const res = await fetch("/api/workday-payroll/payslips/import-v2", {
        method: "POST",
        credentials: "same-origin",
        body: fd,
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { batch?: { payslip_batch_id: string; revision: number } };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data?.batch) {
        setErrorMsg(json?.message ?? "Không thể nhập tệp Mẫu bảng lương chuẩn 2.0.");
        return;
      }
      setV2File(null);
      if (templateV2InputRef.current) templateV2InputRef.current.value = "";
      notify.success({
        title: `Đã nhập Mẫu 2.0 (Lần #${json.data.batch.revision})`,
        description: "Đã tự động khớp lương tuần W1..W5, ứng lương, trừ đồ và gối âm.",
      });
      await loadUnifiedLedger(selectedPayPeriodId);
      if (onImportedV2) await onImportedV2(json.data.batch.payslip_batch_id);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi nhập Mẫu 2.0.");
    } finally {
      setUploadingV2(false);
    }
  };

  const handleAddDeductionItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPayPeriodId || !newDedWorkerEntryId) return;
    const amt = Math.round(Number(newDedAmount));
    if (!Number.isSafeInteger(amt) || amt <= 0) {
      setErrorMsg("Số tiền khấu trừ phải là số nguyên dương (VNĐ).");
      return;
    }
    setSavingDed(true);
    try {
      const res = await fetch("/api/workday-payroll/deduction-items", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          project_pay_period_id: selectedPayPeriodId,
          items: [
            {
              worker_entry_id: newDedWorkerEntryId,
              item_type: newDedType,
              amount_vnd: amt,
              note: newDedNote.trim() || null,
            },
          ],
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: PayrollDeductionItemsListResult;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setErrorMsg(json?.message ?? "Không lưu được khoản khấu trừ.");
        return;
      }
      setDeductions(json.data);
      setNewDedAmount("");
      setNewDedNote("");
      notify.success({ title: "Đã thêm khoản khấu trừ (tự phân luồng Nội bộ/Vendor)" });
      await loadUnifiedLedger(selectedPayPeriodId);
    } finally {
      setSavingDed(false);
    }
  };

  const handleDeleteDeductionItem = async (deductionItemId: string) => {
    const res = await fetch(
      `/api/workday-payroll/deduction-items?deduction_item_id=${encodeURIComponent(deductionItemId)}`,
      { method: "DELETE", credentials: "same-origin" },
    );
    if (res.ok && selectedPayPeriodId) {
      notify.success({ title: "Đã xóa khoản khấu trừ" });
      await Promise.all([
        loadDeductions(selectedPayPeriodId),
        loadUnifiedLedger(selectedPayPeriodId),
      ]);
    }
  };

  const handleSaveAdvancePeriod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAdvance) return;
    setSavingAdv(true);
    try {
      const res = await fetch(
        `/api/workday-payroll/advances/${encodeURIComponent(editingAdvance.advance.request_id)}/deduct-period`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            deduct_in_period_month: advMonthInput.trim() || null,
            recovery_disposition: advDisposition,
            note: advNote.trim() || null,
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không cập nhật được kỳ khấu trừ ứng lương.");
        return;
      }
      setEditingAdvance(null);
      notify.success({ title: "Đã cập nhật kỳ khấu trừ ứng lương" });
      if (selectedPayPeriodId) await loadUnifiedLedger(selectedPayPeriodId);
    } finally {
      setSavingAdv(false);
    }
  };

  const effectiveBatchId =
    selectedPayslipBatchId ?? ledger?.latest_monthly_payslip_batch_id ?? null;

  return (
    <section
      className={styles.panelCard}
      data-testid="wp-unified-ledger-panel"
    >
      {/* Compact Header & Subtab Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="wp-w3-subtab-ledger"
            className={
              subTab === "ledger"
                ? `${styles.tabBtn} ${styles.tabBtnActive}`
                : styles.tabBtn
            }
            onClick={() => setSubTab("ledger")}
          >
            <FileSpreadsheet className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
            Sổ cái &amp; Mẫu 2.0
          </button>
          <button
            type="button"
            data-testid="wp-w3-subtab-bank-order"
            className={
              subTab === "bank-order"
                ? `${styles.tabBtn} ${styles.tabBtnActive}`
                : styles.tabBtn
            }
            onClick={() => setSubTab("bank-order")}
          >
            <CreditCard className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
            Lệnh Ngân hàng
          </button>
          <button
            type="button"
            data-testid="wp-w3-subtab-vendor-settlement"
            className={
              subTab === "vendor-settlement"
                ? `${styles.tabBtn} ${styles.tabBtnActive}`
                : styles.tabBtn
            }
            onClick={() => setSubTab("vendor-settlement")}
          >
            <Building2 className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
            Tổng hợp Vendor kỳ này
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Chọn chu kỳ dự án"
            data-testid="wp-w3-pay-period-select"
            className="h-9 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium"
            value={selectedPayPeriodId}
            onChange={(e) => setSelectedPayPeriodId(e.target.value)}
          >
            {payPeriods.length === 0 ? (
              <option value="">Chưa có chu kỳ dự án</option>
            ) : (
              payPeriods.map((pp) => (
                <option key={pp.project_pay_period_id} value={pp.project_pay_period_id}>
                  {pp.period_month} · {pp.labor_track === "PERMANENT" ? "Chính thức" : "Thời vụ"} ({pp.cycle_start_date} → {pp.cycle_end_date})
                </option>
              ))
            )}
          </select>

          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={loading}
            onClick={() => {
              if (subTab === "ledger" && selectedPayPeriodId) {
                void loadUnifiedLedger(selectedPayPeriodId);
              } else if (subTab === "bank-order") {
                void loadBankPayout(effectiveBatchId);
              } else if (subTab === "vendor-settlement" && selectedPayPeriodId) {
                void loadVendorSettlement(selectedPayPeriodId, effectiveBatchId);
              }
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {errorMsg ? (
        <div className="mt-3">
          <StatusBanner tone="error" role="alert">
            <p className="text-xs">{errorMsg}</p>
          </StatusBanner>
        </div>
      ) : null}

      {/* SUBTAB 1: Unified Ledger + Template 2.0 */}
      {subTab === "ledger" ? (
        <div className="mt-3 space-y-3" data-testid="wp-w3-ledger-view">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-surface-muted/35 p-3">
            <div className="flex flex-wrap items-center gap-2">
              {selectedPayPeriodId ? (
                <a
                  href={buildCanonicalTemplateV2Url(selectedPayPeriodId)}
                  download
                  data-testid="wp-w3-download-template-v2-link"
                  className={buttonClasses({ variant: "outline", size: "sm" })}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Tải Mẫu 2.0 (70% sẵn)</span>
                </a>
              ) : null}

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!selectedPayPeriodId}
                data-testid="wp-w3-open-deductions-btn"
                onClick={() => {
                  setDeductionDrawerOpen(true);
                  if (selectedPayPeriodId) void loadDeductions(selectedPayPeriodId);
                }}
              >
                <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Khấu trừ Đồ/Thẻ/Phạt</span>
              </Button>
            </div>

            {canEdit && selectedPayPeriodId ? (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={templateV2InputRef}
                  type="file"
                  aria-label="Chọn tệp Mẫu 2.0 (.xlsx)"
                  data-testid="wp-w3-import-v2-input"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="max-w-[220px] rounded-lg border border-border bg-surface px-2 py-1 text-xs"
                  onChange={(e) => setV2File(e.target.files?.[0] ?? null)}
                />
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  loading={uploadingV2}
                  disabled={!v2File}
                  data-testid="wp-w3-import-v2-btn"
                  onClick={() => void handleImportV2()}
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Nhập Mẫu 2.0</span>
                </Button>
              </div>
            ) : null}
          </div>

          {ledger ? (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <div className="rounded-lg border border-border/70 bg-surface px-3 py-2 text-xs">
                  <div className="text-muted">NLĐ trong sổ cái</div>
                  <div className="font-mono text-sm font-bold text-[var(--navy)]">
                    {ledger.totals.total_workers} ({ledger.totals.hrp_workers} Nội bộ · {ledger.totals.vendor_workers} Vendor)
                  </div>
                </div>
                <div className="rounded-lg border border-border/70 bg-surface px-3 py-2 text-xs">
                  <div className="text-muted">Ứng lương kỳ này</div>
                  <div className="font-mono text-sm font-bold">
                    {formatVndDecimalText(ledger.totals.total_system_advance_vnd)}
                  </div>
                </div>
                <div className="rounded-lg border border-border/70 bg-surface px-3 py-2 text-xs">
                  <div className="text-muted">Lương tuần W1..W5</div>
                  <div className="font-mono text-sm font-bold">
                    {formatVndDecimalText(ledger.totals.total_weekly_paid_vnd)}
                  </div>
                </div>
                <div className="rounded-lg border border-border/70 bg-surface px-3 py-2 text-xs">
                  <div className="text-muted">Gối âm kỳ trước</div>
                  <div className="font-mono text-sm font-bold text-amber-700">
                    {formatVndDecimalText(ledger.totals.total_prev_negative_carryover_vnd)}
                  </div>
                </div>
                <div className="rounded-lg border border-border/70 bg-surface px-3 py-2 text-xs">
                  <div className="text-muted">Cảnh báo công tuần</div>
                  <div className="font-mono text-sm font-bold text-rose-700">
                    {ledger.totals.overpaid_weekly_warning_count} dòng · {ledger.totals.missing_bank_count} thiếu STK
                  </div>
                </div>
              </div>

              {ledger.rows.length === 0 ? (
                <EmptyState
                  title="Chưa có NLĐ trong chu kỳ này"
                  description="Kiểm tra bảng công BCC hoặc danh sách NLĐ đang làm việc của dự án."
                />
              ) : (
                <DataTableContainer>
                  <table className="w-full min-w-[1120px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-border text-[11px] uppercase text-muted">
                        <th className="px-2.5 py-2">NLĐ / Nguồn</th>
                        <th className="px-2.5 py-2 text-right">Giờ BCC</th>
                        <th className="px-2.5 py-2 text-right">Lương tuần W1..W5</th>
                        <th className="px-2.5 py-2 text-right">Trừ ứng lương</th>
                        <th className="px-2.5 py-2 text-right">Trừ đồ / Phạt</th>
                        <th className="px-2.5 py-2 text-right">Gối âm kỳ trước</th>
                        <th className="px-2.5 py-2">Ngân hàng &amp; Cảnh báo</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/70">
                      {ledger.rows.map((row) => (
                        <tr
                          key={row.worker_entry_id}
                          data-testid={`wp-w3-ledger-row-${row.row_index}`}
                          className={
                            row.overpaid_weekly_warning
                              ? "bg-rose-500/5 dark:bg-rose-500/10"
                              : undefined
                          }
                        >
                          <td className="px-2.5 py-2">
                            <div className="font-semibold text-[var(--navy)]">
                              {row.full_name}
                            </div>
                            <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted">
                              <span className="font-mono">
                                {row.employee_code || row.worker_code || "—"}
                              </span>
                              {row.factory_employee_code ? (
                                <span
                                  data-testid={`wp-w3-factory-code-badge-${row.row_index}`}
                                  className="rounded border border-primary/30 bg-primary/5 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary"
                                >
                                  NM: {row.factory_employee_code}
                                </span>
                              ) : null}
                              <StatusBadge
                                tone={row.provider_type === "vendor" ? "warning" : "primary"}
                              >
                                {row.provider_type === "vendor"
                                  ? `Vendor: ${row.vendor_name || "—"}`
                                  : "Nội bộ"}
                              </StatusBadge>
                            </div>
                          </td>
                          <td className={`${styles.tableCellNumeric} px-2.5 py-2`}>
                            {formatWorkdayNumeric(row.bcc_total_hours, "h")}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-2.5 py-2`}>
                            <div className="font-semibold">
                              {formatVndDecimalText(row.system_weekly_paid_total_vnd)}
                            </div>
                            {row.overpaid_weekly_warning ? (
                              <div className="mt-1">
                                <StatusBadge
                                  tone="danger"
                                  dataTestId={`wp-w3-overpaid-badge-${row.row_index}`}
                                >
                                  <AlertTriangle className="mr-1 h-3 w-3" aria-hidden="true" />
                                  OVERPAID_WEEKLY_VS_BCC
                                </StatusBadge>
                              </div>
                            ) : null}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-2.5 py-2`}>
                            <div className="font-semibold">
                              {formatVndDecimalText(row.system_advance_deduction_vnd)}
                            </div>
                            {canEdit && row.advances.length > 0 ? (
                              <div className="mt-1 flex flex-col items-end gap-0.5">
                                {row.advances.map((adv) => (
                                  <button
                                    key={adv.request_id}
                                    type="button"
                                    data-testid={`wp-w3-edit-adv-period-${adv.request_id}`}
                                    className="text-[11px] font-medium text-primary underline hover:no-underline"
                                    onClick={() => {
                                      setEditingAdvance({
                                        advance: adv,
                                        workerName: row.full_name,
                                      });
                                      setAdvMonthInput(
                                        adv.deduct_in_period_month ??
                                          ledger.project_pay_period.period_month,
                                      );
                                      setAdvDisposition(adv.recovery_disposition);
                                      setAdvNote(adv.deduct_period_note ?? "");
                                    }}
                                  >
                                    Chỉnh kỳ trừ ({adv.deduct_in_period_month || "mặc định"})
                                  </button>
                                ))}
                              </div>
                            ) : null}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-2.5 py-2`}>
                            {row.provider_type === "vendor" ? (
                              <span className="text-amber-700">
                                Vendor: {formatVndDecimalText(row.vendor_routed_deduction_vnd)}
                              </span>
                            ) : (
                              <span>
                                {formatVndDecimalText(
                                  Number(row.uniform_gear_deduction_vnd) +
                                    Number(row.late_penalty_deduction_vnd),
                                )}
                              </span>
                            )}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-2.5 py-2`}>
                            {Number(row.prev_negative_carryover_vnd) > 0 ? (
                              <span className="font-semibold text-amber-700">
                                -{formatVndDecimalText(row.prev_negative_carryover_vnd)}
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="px-2.5 py-2">
                            {row.has_valid_bank ? (
                              <div className="font-mono text-[11px]">
                                {row.bank_account_number} · {row.bank_name}
                              </div>
                            ) : (
                              <StatusBadge tone="warning">Thiếu STK / NH</StatusBadge>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableContainer>
              )}
            </>
          ) : (
            <EmptyState
              title="Chọn chu kỳ dự án để xem Sổ cái Tổng lương"
              description="BI sẽ tự động tổng hợp 70% dữ liệu (BCC, Lương tuần W1..W5, Ứng lương, Trừ đồ & Gối âm kỳ trước)."
            />
          )}
        </div>
      ) : null}

      {/* SUBTAB 2: Bank Payout Order */}
      {subTab === "bank-order" ? (
        <div className="mt-3 space-y-3" data-testid="wp-w3-bank-order-view">
          {!effectiveBatchId ? (
            <EmptyState
              title="Chưa chọn lô bảng lương"
              description="Chọn một lô bảng lương dự án để xuất Lệnh chuyển khoản 6 cột."
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-muted">
                  Lệnh chuyển khoản chuẩn 6 cột (`STT | Họ và tên | Số tài khoản | Số tiền | Nội dung chuyển tiền | Ngân hàng`)
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {canEdit && selectedProjectId ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="wp-w4-open-bank-backfill-btn"
                      onClick={() => setBankBackfillOpen(true)}
                    >
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Nạp STK hàng loạt</span>
                    </Button>
                  ) : null}
                  <a
                    href={buildBankPayoutOrderUrl(effectiveBatchId, "xlsx")}
                    download
                    data-testid="wp-w3-download-bank-order-link"
                    className={buttonClasses({ variant: "primary", size: "sm" })}
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Tải Lệnh Ngân hàng (.xlsx)</span>
                  </a>
                </div>
              </div>

              {bankPayout ? (
                <>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-lg border border-border/70 bg-surface px-3 py-2 text-xs">
                      <div className="text-muted">Đủ STK đi lệnh</div>
                      <div className="font-mono text-sm font-bold text-emerald-700">
                        {bankPayout.totals.payable_with_bank_count} NLĐ
                      </div>
                    </div>
                    <div className="rounded-lg border border-border/70 bg-surface px-3 py-2 text-xs">
                      <div className="text-muted">Tổng tiền lệnh NH</div>
                      <div className="font-mono text-sm font-bold text-[var(--navy)]">
                        {formatVndDecimalText(bankPayout.totals.payable_with_bank_vnd)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border/70 bg-surface px-3 py-2 text-xs">
                      <div className="text-muted">Thiếu STK / NH</div>
                      <div className="font-mono text-sm font-bold text-amber-700">
                        {bankPayout.totals.missing_bank_count} NLĐ
                      </div>
                    </div>
                    <div className="rounded-lg border border-border/70 bg-surface px-3 py-2 text-xs">
                      <div className="text-muted">Tiền chờ bổ sung STK</div>
                      <div className="font-mono text-sm font-bold text-amber-700">
                        {formatVndDecimalText(bankPayout.totals.missing_bank_vnd)}
                      </div>
                    </div>
                  </div>

                  {bankPayout.missing_bank_warnings.length > 0 ? (
                    <StatusBanner
                      tone="warning"
                      title={`Cảnh báo ${bankPayout.missing_bank_warnings.length} NLĐ thiếu STK / Ngân hàng`}
                      dataTestId="wp-w3-missing-stk-banner"
                    >
                      <div className="mt-1 flex flex-wrap items-start justify-between gap-2">
                        <ul className="space-y-1 text-xs">
                          {bankPayout.missing_bank_warnings.map((w) => (
                            <li key={w.payslip_row_id}>
                              <strong>{w.full_name}</strong> ({w.employee_code || w.worker_code || "—"}) ·{" "}
                              {formatVndDecimalText(w.amount_vnd)} · Thiếu:{" "}
                              {w.missing_fields.join(", ")}
                            </li>
                          ))}
                        </ul>
                        {canEdit && selectedProjectId ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-testid="wp-w4-banner-bank-backfill-btn"
                            onClick={() => setBankBackfillOpen(true)}
                          >
                            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Nạp STK từ Excel</span>
                          </Button>
                        ) : null}
                      </div>
                    </StatusBanner>
                  ) : null}

                  <DataTableContainer>
                    <table className="w-full min-w-[780px] text-left text-xs">
                      <thead>
                        <tr className="border-b border-border text-[11px] uppercase text-muted">
                          <th className="px-2.5 py-2">STT</th>
                          <th className="px-2.5 py-2">Họ và tên</th>
                          <th className="px-2.5 py-2">Số tài khoản</th>
                          <th className="px-2.5 py-2 text-right">Số tiền</th>
                          <th className="px-2.5 py-2">Nội dung chuyển tiền</th>
                          <th className="px-2.5 py-2">Ngân hàng</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/70">
                        {bankPayout.payable_with_bank.map((r) => (
                          <tr key={r.payslip_row_id}>
                            <td className="px-2.5 py-2 font-mono">{r.stt}</td>
                            <td className="px-2.5 py-2 font-semibold">{r.full_name}</td>
                            <td className="px-2.5 py-2 font-mono">{r.account_number}</td>
                            <td className={`${styles.tableCellNumeric} px-2.5 py-2 font-semibold`}>
                              {formatVndDecimalText(r.amount_vnd)}
                            </td>
                            <td className="px-2.5 py-2">{r.transfer_content}</td>
                            <td className="px-2.5 py-2">{r.bank_name}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </DataTableContainer>
                </>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {/* SUBTAB 3: Vendor Settlement Summary */}
      {subTab === "vendor-settlement" ? (
        <div className="mt-3 space-y-3" data-testid="wp-w3-vendor-settlement-view">
          {!selectedPayPeriodId ? (
            <EmptyState
              title="Chưa chọn chu kỳ dự án"
              description="Chọn chu kỳ dự án để xem tổng hợp công nợ & bảng kê từng Vendor."
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-muted">
                  Tách tự động theo từng Vendor trong kỳ (gồm LCN Vendor &amp; khoản trừ đồ phân luồng Vendor)
                </div>
                <a
                  href={buildVendorSettlementUrl(selectedPayPeriodId, "xlsx", effectiveBatchId)}
                  download
                  data-testid="wp-w3-download-vendor-settlement-link"
                  className={buttonClasses({ variant: "primary", size: "sm" })}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Xuất Excel Quyết toán Vendor</span>
                </a>
              </div>

              {vendorSettlement && vendorSettlement.vendors.length > 0 ? (
                <DataTableContainer>
                  <table className="w-full min-w-[820px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-border text-[11px] uppercase text-muted">
                        <th className="px-2.5 py-2">Vendor</th>
                        <th className="px-2.5 py-2 text-right">Số NLĐ</th>
                        <th className="px-2.5 py-2 text-right">Tổng giờ</th>
                        <th className="px-2.5 py-2 text-right">LCN Vendor</th>
                        <th className="px-2.5 py-2 text-right">Trừ đồ Vendor</th>
                        <th className="px-2.5 py-2 text-right">Tạm ứng / Tuần</th>
                        <th className="px-2.5 py-2 text-right">Thực thanh toán</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/70">
                      {vendorSettlement.vendors.map((v) => (
                        <tr key={v.vendor_id ?? v.vendor_name}>
                          <td className="px-2.5 py-2 font-semibold text-[var(--navy)]">
                            {v.vendor_name}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-2.5 py-2`}>
                            {v.worker_count}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-2.5 py-2`}>
                            {formatWorkdayNumeric(v.total_work_hours, "h")}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-2.5 py-2`}>
                            {formatVndDecimalText(v.gross_lcn_vnd)}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-2.5 py-2 text-amber-700`}>
                            -{formatVndDecimalText(v.vendor_deduction_items_vnd)}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-2.5 py-2`}>
                            -{formatVndDecimalText(v.advances_and_weekly_vnd)}
                          </td>
                          <td className={`${styles.tableCellNumeric} px-2.5 py-2 font-bold text-[var(--navy)]`}>
                            {formatVndDecimalText(v.net_payable_vnd)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableContainer>
              ) : (
                <EmptyState
                  title="Không có phát sinh NLĐ Vendor trong kỳ này"
                  description="Khi có NLĐ thuộc nguồn Vendor trong bảng lương hoặc mục trừ đồ, bảng tổng hợp sẽ hiển thị tại đây."
                />
              )}
            </>
          )}
        </div>
      ) : null}

      {/* Khấu trừ Đồ/Thẻ/Phạt Drawer (Auto HRP vs Vendor routing) */}
      <FormDialog
        open={deductionDrawerOpen}
        onOpenChange={setDeductionDrawerOpen}
        dataTestId="wp-w3-deductions-dialog"
        title="Khấu trừ Đồ / Thẻ / Phạt (Tự phân luồng Nội bộ vs Vendor)"
        description="Hệ thống tự định tuyến: NLĐ Nội bộ → trừ vào LCN; NLĐ Vendor → tách sang Trừ bảng kê Vendor."
      >
        <div className="space-y-3">
          {deductions ? (
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-border bg-surface-muted/40 p-2.5">
                <div className="text-muted">Nội bộ (trừ LCN)</div>
                <div className="font-mono text-sm font-bold text-[var(--navy)]">
                  {formatVndDecimalText(deductions.summary.hrp_total_vnd)} ({deductions.summary.hrp_count} mục)
                </div>
              </div>
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5">
                <div className="text-muted">Vendor (trừ bảng kê Vendor)</div>
                <div className="font-mono text-sm font-bold text-amber-800">
                  {formatVndDecimalText(deductions.summary.vendor_total_vnd)} ({deductions.summary.vendor_count} mục)
                </div>
              </div>
            </div>
          ) : null}

          {canEdit && ledger && ledger.rows.length > 0 ? (
            <form
              onSubmit={handleAddDeductionItem}
              className="grid grid-cols-1 gap-2 rounded-xl border border-border p-3 text-xs sm:grid-cols-2"
            >
              <select
                required
                aria-label="Chọn NLĐ"
                className="h-9 rounded-lg border border-border bg-surface px-2"
                value={newDedWorkerEntryId}
                onChange={(e) => setNewDedWorkerEntryId(e.target.value)}
              >
                <option value="">-- Chọn NLĐ --</option>
                {ledger.rows.map((r) => (
                  <option key={r.worker_entry_id} value={r.worker_entry_id}>
                    {r.full_name} ({r.provider_type === "vendor" ? `Vendor: ${r.vendor_name ?? ""}` : "Nội bộ"})
                  </option>
                ))}
              </select>

              <select
                aria-label="Loại khấu trừ"
                className="h-9 rounded-lg border border-border bg-surface px-2"
                value={newDedType}
                onChange={(e) =>
                  setNewDedType(e.target.value as PayrollDeductionItemType)
                }
              >
                {DEDUCTION_TYPE_OPTIONS.map((t) => (
                  <option key={t} value={t}>
                    {PAYROLL_DEDUCTION_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>

              <input
                type="number"
                min={1000}
                step={1000}
                required
                placeholder="Số tiền (VNĐ)"
                className="h-9 rounded-lg border border-border bg-surface px-2"
                value={newDedAmount}
                onChange={(e) => setNewDedAmount(e.target.value)}
              />

              <input
                type="text"
                placeholder="Ghi chú (VD: Áo bảo hộ + thẻ IC)"
                className="h-9 rounded-lg border border-border bg-surface px-2"
                value={newDedNote}
                onChange={(e) => setNewDedNote(e.target.value)}
              />

              <div className="sm:col-span-2 flex justify-end">
                <Button type="submit" variant="primary" size="sm" loading={savingDed}>
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Thêm khoản khấu trừ</span>
                </Button>
              </div>
            </form>
          ) : null}

          <div className="max-h-64 space-y-1.5 overflow-y-auto">
            {deductions?.items.map((item) => {
              const routeMeta = deductionRoutingBadgeMeta(item.routing_target);
              return (
                <div
                  key={item.deduction_item_id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-semibold">
                      {item.worker_name || item.employee_code} ·{" "}
                      {PAYROLL_DEDUCTION_TYPE_LABELS[item.item_type]}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      <StatusBadge tone={routeMeta.tone}>{routeMeta.label}</StatusBadge>
                      {item.vendor_name_snapshot ? (
                        <span className="text-[11px] text-muted">
                          {item.vendor_name_snapshot}
                        </span>
                      ) : null}
                      {item.note ? (
                        <span className="text-[11px] text-muted">· {item.note}</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold">
                      {formatVndDecimalText(item.amount_vnd)}
                    </span>
                    {canEdit ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Xóa khoản trừ"
                        onClick={() =>
                          void handleDeleteDeductionItem(item.deduction_item_id)
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </FormDialog>

      {/* Inline Advance Deduct Period Editor */}
      <FormDialog
        open={editingAdvance !== null}
        onOpenChange={(next) => {
          if (!next && !savingAdv) setEditingAdvance(null);
        }}
        closeDisabled={savingAdv}
        dataTestId="wp-w3-advance-period-dialog"
        title={
          editingAdvance
            ? `Chỉnh kỳ trừ Ứng lương — ${editingAdvance.workerName}`
            : "Chỉnh kỳ trừ Ứng lương"
        }
      >
        {editingAdvance ? (
          <form onSubmit={handleSaveAdvancePeriod} className="space-y-3 text-xs">
            <div className={styles.field}>
              <label className={styles.fieldLabel} htmlFor="wp-w3-adv-month">
                Kỳ trừ lương (YYYY-MM)
              </label>
              <input
                id="wp-w3-adv-month"
                type="month"
                className={styles.control}
                value={advMonthInput}
                onChange={(e) => setAdvMonthInput(e.target.value)}
              />
            </div>

            <div className={styles.field}>
              <label className={styles.fieldLabel} htmlFor="wp-w3-adv-disp">
                Hướng thu hồi
              </label>
              <select
                id="wp-w3-adv-disp"
                className={styles.control}
                value={advDisposition}
                onChange={(e) =>
                  setAdvDisposition(e.target.value as AdvanceRecoveryDisposition)
                }
              >
                <option value="NORMAL_DEDUCT">Khấu trừ vào lương kỳ đã chọn</option>
                <option value="CARRYOVER_NEXT_PERIOD">Chuyển gối kỳ sau</option>
                <option value="PM_RECOVERY">Quy trách nhiệm trừ QLDA</option>
              </select>
            </div>

            <div className={styles.field}>
              <label className={styles.fieldLabel} htmlFor="wp-w3-adv-note">
                Ghi chú kế toán
              </label>
              <input
                id="wp-w3-adv-note"
                type="text"
                className={styles.control}
                placeholder="VD: Chi ngày 30/10 nhưng trừ sang lương tháng 11"
                value={advNote}
                onChange={(e) => setAdvNote(e.target.value)}
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={savingAdv}
                onClick={() => setEditingAdvance(null)}
              >
                Hủy
              </Button>
              <Button type="submit" variant="primary" size="sm" loading={savingAdv}>
                Lưu thay đổi
              </Button>
            </div>
          </form>
        ) : null}
      </FormDialog>
      {/* Wave 4: Bulk Bank STK Backfill Dialog */}
      {canEdit && (projects.length > 0 || selectedProjectId) ? (
        <WorkdayPayrollBankBackfillDialog
          open={bankBackfillOpen}
          onOpenChange={setBankBackfillOpen}
          projects={
            projects.length > 0
              ? projects
              : [
                  {
                    project_id: selectedProjectId,
                    project_name:
                      bankPayout?.project_name ||
                      ledger?.project_pay_period.project_name ||
                      selectedProjectId,
                  },
                ]
          }
          initialProjectId={selectedProjectId}
          onApplied={async () => {
            if (effectiveBatchId) await loadBankPayout(effectiveBatchId);
            if (selectedPayPeriodId) await loadUnifiedLedger(selectedPayPeriodId);
          }}
        />
      ) : null}
    </section>
  );
}

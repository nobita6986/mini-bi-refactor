"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, BarChart3, Download, RefreshCw, Search } from "lucide-react";

import type {
  PayrollCompanyAlias,
  PayrollRecruiterAlias,
  WorkdayActorAccess,
  WorkdayImportBatch,
  WorkdayImportRowRecord,
  WorkdayPayslipBatch,
  WorkdayPayslipBatchDetailResult,
  WorkdayProjectCycleMatrixItem,
  WorkdayReconPeriod,
  WorkdayReconPolicy,
} from "@/lib/workday-payroll/contract";
import { EmptyState } from "@/components/reporting/empty-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { OffsetPager } from "@/components/ui/offset-pager";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  WorkdayCompanyAliasesTab,
  WorkdayPeriodsTab,
  WorkdayPoliciesTab,
  WorkdayRecruiterAliasesTab,
} from "./workday-payroll-admin-tabs";
import { WorkdayPayrollCyclesTab } from "./workday-payroll-cycles-tab";
import { WorkdayPayrollKpiTab } from "./workday-payroll-kpi-tab";
import { WorkdayPayrollPayslipsTab } from "./workday-payroll-payslips-tab";
import { WorkdayPayrollWeeklyTab } from "./workday-payroll-weekly-tab";
import {
  batchStatusBadgeMeta,
  buildWorkdayRowsApiUrl,
  canUploadWorkdayBatch,
  canViewWeeklyPayrollTab,
  canViewWorkdayKpiTab,
  canViewWorkdayPayslipsTab,
  filterProjectOptionsForActor,
  formatWorkdayNumeric,
  getManageableProjectOptionsForActor,
  getVisibleWorkdayTabs,
  matchTierBadgeMeta,
  parseWorkdayTabParam,
  sanitizeRowForDisplay,
  unwrapWorkdayApiData,
  type WorkdayKpiSnapshotRecord,
  type WorkdayPayrollTabId,
  type WorkdayProjectOption,
  type WorkdayUserOption,
} from "./workday-payroll-ui-model";
import { WorkdayPayrollUploadPanel } from "./workday-payroll-upload-panel";
import styles from "./workday-payroll.module.css";

const ROWS_PAGE_SIZE = 50;

export function WorkdayPayrollWorkspace({
  access,
  initialTab,
  initialProjectId = null,
  initialPeriods = [],
  initialBatches = [],
  initialRows = [],
  initialRowsTotal = 0,
  initialCompanyAliases = [],
  initialRecruiterAliases = [],
  initialPolicies = [],
  initialKpiSnapshots = null,
  initialProjectCycles = null,
  initialPayslipBatches = null,
  initialPayslipDetail = null,
  projects = [],
  users = [],
}: {
  access: WorkdayActorAccess;
  initialTab?: WorkdayPayrollTabId;
  initialProjectId?: string | null;
  initialPeriods?: WorkdayReconPeriod[];
  initialBatches?: WorkdayImportBatch[];
  initialRows?: WorkdayImportRowRecord[];
  initialRowsTotal?: number;
  initialCompanyAliases?: PayrollCompanyAlias[];
  initialRecruiterAliases?: PayrollRecruiterAlias[];
  initialPolicies?: WorkdayReconPolicy[];
  initialKpiSnapshots?: WorkdayKpiSnapshotRecord[] | null;
  initialProjectCycles?: WorkdayProjectCycleMatrixItem[] | null;
  initialPayslipBatches?: WorkdayPayslipBatch[] | null;
  initialPayslipDetail?: WorkdayPayslipBatchDetailResult | null;
  projects?: WorkdayProjectOption[];
  users?: WorkdayUserOption[];
}) {
  const canManage = access.can_manage_payroll === true;
  const canUpload = canUploadWorkdayBatch(access);
  const canViewWeekly = canViewWeeklyPayrollTab(access);
  const canViewPayslips = canViewWorkdayPayslipsTab(access);
  const canViewKpi = canViewWorkdayKpiTab(access);
  const visibleTabs = useMemo(() => getVisibleWorkdayTabs(access), [access]);
  const [activeTab, setActiveTab] = useState<WorkdayPayrollTabId>(() =>
    parseWorkdayTabParam(initialTab, access),
  );

  const scopedProjects = useMemo(
    () => filterProjectOptionsForActor(projects, access),
    [projects, access],
  );
  const manageableProjects = useMemo(
    () => getManageableProjectOptionsForActor(projects, access),
    [projects, access],
  );

  const [periods, setPeriods] = useState<WorkdayReconPeriod[]>(initialPeriods);
  const [selectedPeriodId, setSelectedPeriodId] = useState<string>(
    initialPeriods.find((p) => p.status === "OPEN")?.period_id ??
      initialPeriods[0]?.period_id ??
      "",
  );
  const [batches, setBatches] = useState<WorkdayImportBatch[]>(initialBatches);
  const [selectedBatchId, setSelectedBatchId] = useState<string>(
    initialBatches.find((b) => b.status === "PUBLISHED" && !b.is_stale)?.batch_id ??
      initialBatches[0]?.batch_id ??
      "",
  );
  const [companyAliases, setCompanyAliases] =
    useState<PayrollCompanyAlias[]>(initialCompanyAliases);
  const [recruiterAliases, setRecruiterAliases] = useState<PayrollRecruiterAlias[]>(
    initialRecruiterAliases,
  );
  const [policies, setPolicies] = useState<WorkdayReconPolicy[]>(initialPolicies);

  // Tab 2 (Rows Lookup) state
  const [projectFilter, setProjectFilter] = useState<string>(() => {
    if (
      initialProjectId &&
      scopedProjects.some((p) => p.project_id === initialProjectId)
    ) {
      return initialProjectId;
    }
    if (!canManage && !access.can_read_all_projects && scopedProjects.length === 1) {
      return scopedProjects[0].project_id;
    }
    return "";
  });
  const [tierFilter, setTierFilter] = useState<string>("");
  const [searchInput, setSearchInput] = useState<string>("");
  const [appliedSearch, setAppliedSearch] = useState<string>("");
  const [rows, setRows] = useState<WorkdayImportRowRecord[]>(initialRows);
  const [rowsTotal, setRowsTotal] = useState<number>(initialRowsTotal);
  const [rowsOffset, setRowsOffset] = useState<number>(0);
  const [rowsLoading, setRowsLoading] = useState<boolean>(false);
  const [rowsError, setRowsError] = useState<string | null>(null);

  const selectedBatch = useMemo(
    () => batches.find((b) => b.batch_id === selectedBatchId) ?? batches[0] ?? null,
    [batches, selectedBatchId],
  );

  const reloadBatchesForPeriod = useCallback(
    async (periodId: string, preferredBatchId?: string) => {
      if (!periodId) {
        setBatches([]);
        setSelectedBatchId("");
        return;
      }
      const res = await fetch(
        `/api/workday-payroll/batches?period_id=${encodeURIComponent(periodId)}`,
        { method: "GET", credentials: "same-origin", cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as { ok?: boolean } | null;
      if (!res.ok || !json?.ok) return;
      const list = unwrapWorkdayApiData<WorkdayImportBatch[]>(json, "batches") ?? [];
      setBatches(list);
      if (preferredBatchId && list.some((b) => b.batch_id === preferredBatchId)) {
        setSelectedBatchId(preferredBatchId);
      } else {
        const nextDefault =
          list.find((b) => b.status === "PUBLISHED" && !b.is_stale)?.batch_id ??
          list[0]?.batch_id ??
          "";
        setSelectedBatchId(nextDefault);
      }
    },
    [],
  );

  const reloadPeriods = useCallback(async () => {
    const res = await fetch("/api/workday-payroll/periods", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    if (!res.ok || !json?.ok) return;
    const list = unwrapWorkdayApiData<WorkdayReconPeriod[]>(json, "periods") ?? [];
    setPeriods(list);
    if (!selectedPeriodId && list.length > 0) {
      setSelectedPeriodId(list[0].period_id);
    }
  }, [selectedPeriodId]);

  const reloadCompanyAliases = useCallback(async () => {
    const res = await fetch("/api/workday-payroll/company-aliases", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    if (!res.ok || !json?.ok) return;
    const list = unwrapWorkdayApiData<PayrollCompanyAlias[]>(json, "aliases") ?? [];
    setCompanyAliases(list);
  }, []);

  const reloadRecruiterAliases = useCallback(async () => {
    const res = await fetch("/api/workday-payroll/recruiter-aliases", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    if (!res.ok || !json?.ok) return;
    const list = unwrapWorkdayApiData<PayrollRecruiterAlias[]>(json, "aliases") ?? [];
    setRecruiterAliases(list);
  }, []);

  const reloadPolicies = useCallback(async () => {
    const res = await fetch("/api/workday-payroll/policies?active_only=false", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    if (!res.ok || !json?.ok) return;
    const list = unwrapWorkdayApiData<WorkdayReconPolicy[]>(json, "policies") ?? [];
    setPolicies(list);
  }, []);

  const loadLookupRows = useCallback(async () => {
    const targetBatchId = selectedBatch?.batch_id;
    if (!targetBatchId) {
      setRows([]);
      setRowsTotal(0);
      return;
    }
    setRowsLoading(true);
    setRowsError(null);
    try {
      const url = buildWorkdayRowsApiUrl({
        batchId: targetBatchId,
        projectId: projectFilter || null,
        matchTier: tierFilter || null,
        search: appliedSearch || null,
        limit: ROWS_PAGE_SIZE,
        offset: rowsOffset,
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
        setRowsError(json?.message ?? "Không tải được dữ liệu bảng công.");
        return;
      }
      setRows(Array.isArray(json.data.rows) ? json.data.rows : []);
      setRowsTotal(Number(json.data.total_count ?? 0));
    } catch {
      setRowsError("Mất kết nối máy chủ khi tải dữ liệu bảng công.");
    } finally {
      setRowsLoading(false);
    }
  }, [selectedBatch?.batch_id, projectFilter, tierFilter, appliedSearch, rowsOffset]);

  useEffect(() => {
    if (activeTab !== "rows" || !selectedBatch?.batch_id) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadLookupRows();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, selectedBatch?.batch_id, loadLookupRows]);

  const handleSelectPeriod = (periodId: string) => {
    setSelectedPeriodId(periodId);
    setRowsOffset(0);
    void reloadBatchesForPeriod(periodId);
  };

  return (
    <PageShell dataTestId="workday-payroll-workspace">
      <PageHeader
        title="Bảng công & Đối soát"
        badge={
          !canUpload && access.is_disbursing_accountant ? (
            <StatusBadge tone="primary" dataTestId="wp-disbursing-accountant-badge">
              Kế toán chi tiền
            </StatusBadge>
          ) : !canUpload ? (
            <StatusBadge tone="neutral" dataTestId="wp-readonly-badge">
              Chỉ đọc ·{" "}
              {access.can_read_all_projects
                ? "Tất cả dự án"
                : `${scopedProjects.length} dự án`}
            </StatusBadge>
          ) : !canManage ? (
            <StatusBadge tone="info" dataTestId="wp-project-accountant-badge">
              Kế toán dự án · {manageableProjects.length} dự án
            </StatusBadge>
          ) : null
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canManage || canUpload || access.is_disbursing_accountant || access.can_read_all_projects ? (
              <Link
                href="/finance/accounting-kpi"
                data-testid="wp-accounting-kpi-link"
                className={buttonClasses({ variant: "soft", size: "sm" })}
              >
                <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>KPI Kế toán</span>
              </Link>
            ) : null}
            <a
              href="/api/workday-payroll/template"
              download
              data-testid="wp-download-template-link"
              className={buttonClasses({ variant: "outline", size: "sm" })}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tải mẫu Excel chuẩn</span>
            </a>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="wp-refresh-btn"
              onClick={() => {
                void reloadPeriods();
                if (selectedPeriodId) void reloadBatchesForPeriod(selectedPeriodId);
                if (activeTab === "rows") void loadLookupRows();
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Làm mới</span>
            </Button>
          </div>
        }
      />

      {/* Navigation Tabs */}
      <nav aria-label="Phân hệ Bảng công" className={styles.tabRow}>
        {visibleTabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`wp-tab-${tab.id}`}
              aria-current={isActive ? "page" : undefined}
              className={
                isActive ? `${styles.tabBtn} ${styles.tabBtnActive}` : styles.tabBtn
              }
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </nav>

      {/* Tab 1: Upload & Preview (Global Managers & Assigned Project Accountants) */}
      {activeTab === "upload" && canUpload ? (
        <WorkdayPayrollUploadPanel
          periods={periods}
          selectedPeriodId={selectedPeriodId}
          onSelectPeriodId={handleSelectPeriod}
          batches={batches}
          selectedBatch={selectedBatch}
          onSelectBatchId={setSelectedBatchId}
          projects={scopedProjects}
          users={users}
          canManageGlobal={canManage}
          manageableProjects={manageableProjects}
          initialScopeProjectId={initialProjectId}
          onReloadBatchesAndAliases={async (preferredBatchId) => {
            await Promise.all([
              reloadBatchesForPeriod(selectedPeriodId, preferredBatchId),
              ...(canManage ? [reloadCompanyAliases(), reloadRecruiterAliases()] : []),
            ]);
          }}
        />
      ) : null}

      {/* Tab: Tiến độ Công–Lương theo Dự án */}
      {activeTab === "project-cycles" ? (
        <WorkdayPayrollCyclesTab
          periods={periods}
          selectedPeriodId={selectedPeriodId}
          onSelectPeriodId={handleSelectPeriod}
          initialCycles={initialProjectCycles}
          projects={scopedProjects}
          canManageCycles={canUpload}
          initialProjectId={initialProjectId ?? ""}
          onBatchFinalized={async () => {
            if (selectedPeriodId) {
              await reloadBatchesForPeriod(selectedPeriodId);
            }
          }}
        />
      ) : null}

      {/* Tab: Lương tuần & Chứng từ */}
      {activeTab === "weekly-payroll" && canViewWeekly ? (
        <WorkdayPayrollWeeklyTab
          access={access}
          periods={periods}
          selectedPeriodId={selectedPeriodId}
          onSelectPeriodId={handleSelectPeriod}
          projects={scopedProjects}
          initialProjectId={initialProjectId}
          initialBatches={initialPayslipBatches}
          initialDetail={initialPayslipDetail}
        />
      ) : null}

      {/* Tab: Bảng lương Dự án */}
      {activeTab === "payslips" && canViewPayslips ? (
        <WorkdayPayrollPayslipsTab
          access={access}
          periods={periods}
          selectedPeriodId={selectedPeriodId}
          onSelectPeriodId={handleSelectPeriod}
          projects={scopedProjects}
          manageableProjects={manageableProjects}
          initialProjectId={initialProjectId}
          initialBatches={initialPayslipBatches}
          initialDetail={initialPayslipDetail}
        />
      ) : null}

      {/* Tab 2: Read-only & General Row Lookup */}
      {activeTab === "rows" ? (
        <div className="space-y-4" data-testid="workday-rows-lookup-tab">
          <FilterToolbar>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className={styles.field}>
                <label htmlFor="wp-rows-period" className={styles.fieldLabel}>
                  Kỳ công
                </label>
                <select
                  id="wp-rows-period"
                  className={styles.control}
                  value={selectedPeriodId}
                  onChange={(e) => handleSelectPeriod(e.target.value)}
                >
                  {periods.map((p) => (
                    <option key={p.period_id} value={p.period_id}>
                      {p.label} ({p.period_code})
                    </option>
                  ))}
                </select>
              </div>

              <div className={styles.field}>
                <label htmlFor="wp-rows-batch" className={styles.fieldLabel}>
                  Phiên bản lô
                </label>
                <select
                  id="wp-rows-batch"
                  className={styles.control}
                  value={selectedBatch?.batch_id ?? ""}
                  onChange={(e) => {
                    setRowsOffset(0);
                    setSelectedBatchId(e.target.value);
                  }}
                >
                  {batches.length === 0 ? (
                    <option value="">Chưa có lô</option>
                  ) : (
                    batches.map((b) => (
                      <option key={b.batch_id} value={b.batch_id}>
                        Lần #{b.revision} · {b.status}
                        {b.is_stale ? " (Stale)" : ""}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div className={styles.field}>
                <label htmlFor="wp-rows-project" className={styles.fieldLabel}>
                  Dự án ({scopedProjects.length})
                </label>
                <select
                  id="wp-rows-project"
                  data-testid="wp-rows-project-filter"
                  className={styles.control}
                  value={projectFilter}
                  onChange={(e) => {
                    setRowsOffset(0);
                    setProjectFilter(e.target.value);
                  }}
                >
                  {canManage || access.can_read_all_projects || scopedProjects.length > 1 ? (
                    <option value="">Tất cả dự án được phép</option>
                  ) : null}
                  {scopedProjects.map((p) => (
                    <option key={p.project_id} value={p.project_id}>
                      {p.project_name} ({p.project_id})
                    </option>
                  ))}
                </select>
              </div>

              <div className={styles.field}>
                <label htmlFor="wp-rows-tier" className={styles.fieldLabel}>
                  Mức khớp định danh
                </label>
                <select
                  id="wp-rows-tier"
                  className={styles.control}
                  value={tierFilter}
                  onChange={(e) => {
                    setRowsOffset(0);
                    setTierFilter(e.target.value);
                  }}
                >
                  <option value="">Tất cả</option>
                  <option value="AI_SUGGESTED">AI gợi ý</option>
                  <option value="AUTO_DETERMINISTIC">Khớp tự động</option>
                  <option value="CONFIRMED_MANUAL">Đã chốt thủ công</option>
                  <option value="AMBIGUOUS">Trùng / Mơ hồ</option>
                  <option value="UNMATCHED">Chưa khớp</option>
                </select>
              </div>

              <form
                className={styles.field}
                onSubmit={(e) => {
                  e.preventDefault();
                  setRowsOffset(0);
                  setAppliedSearch(searchInput.trim());
                }}
              >
                <label htmlFor="wp-rows-search" className={styles.fieldLabel}>
                  Tìm tên công nhân / mã NV
                </label>
                <div className="flex gap-1.5">
                  <input
                    id="wp-rows-search"
                    type="search"
                    className={styles.control}
                    placeholder="Nhập họ tên..."
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                  />
                  <Button type="submit" variant="outline" size="sm" aria-label="Tìm">
                    <Search className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </form>
            </div>
          </FilterToolbar>

          {selectedBatch ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <span>Đang xem: {selectedBatch.file_name}</span>
              <StatusBadge
                tone={
                  batchStatusBadgeMeta(selectedBatch.status, selectedBatch.is_stale).tone
                }
              >
                {batchStatusBadgeMeta(selectedBatch.status, selectedBatch.is_stale).label}
              </StatusBadge>
            </div>
          ) : null}

          {rowsError ? (
            <StatusBanner tone="error" role="alert">
              <p className="text-xs">{rowsError}</p>
            </StatusBanner>
          ) : null}

          <section className={styles.panelCard}>
            {rowsLoading ? (
              <p className="py-6 text-center text-sm text-muted">Đang tải bảng công...</p>
            ) : rows.length === 0 ? (
              <EmptyState
                title="Chưa có dữ liệu bảng công"
                description="Không có dòng bảng công nào khớp điều kiện lọc trong phạm vi dự án của bạn."
              />
            ) : (
              <>
                <DataTableContainer>
                  <table className="w-full min-w-[980px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                        <th className="px-3 py-2">#</th>
                        <th className="px-3 py-2">Dự án / Công ty</th>
                        <th className="px-3 py-2">Công nhân</th>
                        <th className="px-3 py-2 text-right">Tháng trước</th>
                        <th className="px-3 py-2 text-right">Công HC</th>
                        <th className="px-3 py-2 text-right">Công CN</th>
                        <th className="px-3 py-2 text-right">Công lễ</th>
                        <th className="px-3 py-2 text-right">Tổng công</th>
                        <th className="px-3 py-2 text-right">Tổng giờ</th>
                        <th className="px-3 py-2">Nhân viên</th>
                        <th className="px-3 py-2">Khớp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/70">
                      {rows.map((row) => {
                        const display = sanitizeRowForDisplay(row);
                        const tierMeta = matchTierBadgeMeta(row.match_tier);
                        return (
                          <tr key={row.row_id}>
                            <td className="px-3 py-2 font-mono text-muted">
                              {row.row_index}
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-medium text-foreground">
                                {row.project_name || row.company_raw}
                              </div>
                              {row.project_id ? (
                                <div className="text-[11px] text-muted">{row.project_id}</div>
                              ) : null}
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-semibold text-[var(--navy)]">
                                {display.workerDisplayName}
                              </div>
                              {row.resolved_worker_code ? (
                                <div className="text-[11px] text-muted">
                                  {display.isBorrowedId
                                    ? `${row.resolved_worker_code} · Bảng công: ${row.worker_name_raw}`
                                    : `${row.resolved_worker_name} (${row.resolved_worker_code})`}
                                </div>
                              ) : null}
                              {display.borrowedIdBadgeLabel ? (
                                <div className="mt-1">
                                  <StatusBadge
                                    tone="warning"
                                    dataTestId={`wp-row-borrowed-id-badge-${row.row_index}`}
                                  >
                                    {display.borrowedIdBadgeLabel}
                                  </StatusBadge>
                                </div>
                              ) : null}
                            </td>
                            <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                              {formatWorkdayNumeric(row.prev_month_workdays)}
                            </td>
                            <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                              {formatWorkdayNumeric(row.hc_workdays)}
                            </td>
                            <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                              {formatWorkdayNumeric(row.cn_workdays)}
                            </td>
                            <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                              {formatWorkdayNumeric(row.holiday_workdays)}
                            </td>
                            <td className={`${styles.tableCellNumeric} px-3 py-2 font-semibold`}>
                              {formatWorkdayNumeric(row.total_workdays)}
                            </td>
                            <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                              <span>{formatWorkdayNumeric(row.total_hours, "h")}</span>
                              {display.hasHoursWarning ? (
                                <div className="mt-1">
                                  <span className={styles.warningChip}>
                                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                                    &gt;450h / *3
                                  </span>
                                </div>
                              ) : null}
                            </td>
                            <td className="px-3 py-2">
                              <div>{display.recruiterLabel}</div>
                              {row.recruiter_mismatch ? (
                                <div className="mt-1">
                                  <StatusBadge
                                    tone="warning"
                                    dataTestId={`wp-lookup-recruiter-mismatch-${row.row_index}`}
                                  >
                                    RECRUITER_MISMATCH
                                  </StatusBadge>
                                </div>
                              ) : null}
                            </td>
                            <td className="px-3 py-2">
                              <StatusBadge tone={tierMeta.tone}>{tierMeta.label}</StatusBadge>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </DataTableContainer>
                <div className="mt-3">
                  <OffsetPager
                    total={rowsTotal}
                    page={Math.floor(rowsOffset / ROWS_PAGE_SIZE) + 1}
                    pageCount={Math.max(1, Math.ceil(rowsTotal / ROWS_PAGE_SIZE))}
                    onPageChange={(nextPage) =>
                      setRowsOffset(Math.max(0, (nextPage - 1) * ROWS_PAGE_SIZE))
                    }
                  />
                </div>
              </>
            )}
          </section>
        </div>
      ) : null}

      {/* Tab: KPI Đạt công */}
      {activeTab === "kpi-snapshots" && canViewKpi ? (
        <WorkdayPayrollKpiTab
          periods={periods}
          selectedPeriodId={selectedPeriodId}
          onSelectPeriodId={handleSelectPeriod}
          projects={scopedProjects}
          canManage={canManage}
          initialSnapshots={initialKpiSnapshots}
        />
      ) : null}

      {/* Tabs 3-6 (Managers only) */}
      {activeTab === "periods" && canManage ? (
        <WorkdayPeriodsTab periods={periods} onReload={reloadPeriods} />
      ) : null}

      {activeTab === "company-aliases" && canManage ? (
        <WorkdayCompanyAliasesTab
          aliases={companyAliases}
          projects={scopedProjects}
          onReload={reloadCompanyAliases}
        />
      ) : null}

      {activeTab === "recruiter-aliases" && canManage ? (
        <WorkdayRecruiterAliasesTab
          aliases={recruiterAliases}
          users={users}
          onReload={reloadRecruiterAliases}
        />
      ) : null}

      {activeTab === "policies" && canManage ? (
        <WorkdayPoliciesTab
          policies={policies}
          projects={scopedProjects}
          onReload={reloadPolicies}
        />
      ) : null}
    </PageShell>
  );
}

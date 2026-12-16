"use client";

import { useCallback, useMemo, useState } from "react";
import {
  BarChart3,
  CalendarDays,
  Download,
  HeartHandshake,
  RefreshCw,
  Settings,
  ShieldAlert,
} from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import {
  getRolloutStageMeta,
  parseYearAndQuarterFromMonth,
  resolveTelesaleKpiErrorMessage,
  type TelesaleKpiMonthlyDashboardPayload,
  type TelesaleKpiQuarterlyAnnualPayload,
} from "@/lib/kpi/telesale-kpi-types";
import { formatVnDate } from "@/lib/vn-date-format";
import { cn } from "@/lib/utils";
import { TelesaleCrmOpsWidgets } from "./telesale-crm-ops-widgets";
import { TelesaleKpiAdjustmentsTab } from "./telesale-kpi-adjustments-tab";
import { TelesaleKpiMonthlyTab } from "./telesale-kpi-monthly-tab";
import { TelesaleKpiPolicyTab } from "./telesale-kpi-policy-tab";
import { TelesaleKpiQuarterlyTab } from "./telesale-kpi-quarterly-tab";

type ApiEnvelope<T> = {
  ok?: boolean;
  data?: T;
  code?: string;
  error?: string;
};

type KpiTabId = "monthly" | "quarterly" | "adjustments" | "policy";

export function TelesaleKpiWorkspace({
  initialDashboard,
  initialQuarterlyAnnual,
}: {
  initialDashboard: TelesaleKpiMonthlyDashboardPayload;
  initialQuarterlyAnnual: TelesaleKpiQuarterlyAnnualPayload | null;
}) {
  const notify = useNotify();
  const [dashboard, setDashboard] = useState<TelesaleKpiMonthlyDashboardPayload>(initialDashboard);
  const [quarterlyAnnual, setQuarterlyAnnual] = useState<TelesaleKpiQuarterlyAnnualPayload | null>(
    initialQuarterlyAnnual,
  );
  const [periodMonth, setPeriodMonth] = useState<string>(initialDashboard.period_month.slice(0, 7));
  const initialQaPeriod = useMemo(
    () => parseYearAndQuarterFromMonth(initialDashboard.period_month),
    [initialDashboard.period_month],
  );
  const [qaYear, setQaYear] = useState<number>(initialQaPeriod.year);
  const [qaQuarter, setQaQuarter] = useState<number>(initialQaPeriod.quarter);

  const [selectedUserId, setSelectedUserId] = useState<string>(
    initialDashboard.monthly_snapshots[0]?.app_user_id ?? initialDashboard.access.app_user_id,
  );
  const [activeTab, setActiveTab] = useState<KpiTabId>("monthly");
  const [showOpsWidgets, setShowOpsWidgets] = useState<boolean>(
    initialDashboard.access.is_telesale,
  );
  const [loadingMonthly, setLoadingMonthly] = useState(false);
  const [loadingQa, setLoadingQa] = useState(false);
  const [recomputing, setRecomputing] = useState(false);

  const fetchMonthly = useCallback(
    async (targetMonth: string) => {
      setLoadingMonthly(true);
      try {
        const res = await fetch(
          `/api/kpi/telesale/monthly?period_month=${encodeURIComponent(targetMonth)}`,
          { method: "GET", credentials: "same-origin", cache: "no-store" },
        );
        const json = (await res.json().catch(() => null)) as ApiEnvelope<TelesaleKpiMonthlyDashboardPayload> | null;
        if (!res.ok || !json?.ok || !json.data) {
          notify.error({
            title: "Không tải được bảng điểm KPI tháng",
            description: resolveTelesaleKpiErrorMessage(json?.code ?? json?.error),
          });
          return;
        }
        setDashboard(json.data);
        setSelectedUserId((prev) => {
          if (json.data!.monthly_snapshots.some((s) => s.app_user_id === prev)) return prev;
          return json.data!.monthly_snapshots[0]?.app_user_id ?? json.data!.access.app_user_id;
        });
      } catch {
        notify.error({ title: "Lỗi kết nối máy chủ KPI" });
      } finally {
        setLoadingMonthly(false);
      }
    },
    [notify],
  );

  const fetchQuarterlyAnnual = useCallback(
    async (year: number, quarter: number) => {
      setLoadingQa(true);
      try {
        const res = await fetch(
          `/api/kpi/telesale/quarterly-annual?year=${year}&quarter=${quarter}`,
          { method: "GET", credentials: "same-origin", cache: "no-store" },
        );
        const json = (await res.json().catch(() => null)) as ApiEnvelope<TelesaleKpiQuarterlyAnnualPayload> | null;
        if (!res.ok || !json?.ok || !json.data) {
          notify.error({
            title: "Không tải được báo cáo Quý / Lương Tháng 13",
            description: resolveTelesaleKpiErrorMessage(json?.code ?? json?.error),
          });
          return;
        }
        setQuarterlyAnnual(json.data);
      } catch {
        notify.error({ title: "Lỗi kết nối máy chủ KPI" });
      } finally {
        setLoadingQa(false);
      }
    },
    [notify],
  );

  const handleMonthChange = async (nextMonth: string) => {
    if (!/^\d{4}-\d{2}$/.test(nextMonth)) return;
    setPeriodMonth(nextMonth);
    const { year, quarter } = parseYearAndQuarterFromMonth(nextMonth);
    setQaYear(year);
    setQaQuarter(quarter);
    await Promise.all([fetchMonthly(nextMonth), fetchQuarterlyAnnual(year, quarter)]);
  };

  const handleQaPeriodChange = async (nextYear: number, nextQuarter: number) => {
    setQaYear(nextYear);
    setQaQuarter(nextQuarter);
    await fetchQuarterlyAnnual(nextYear, nextQuarter);
  };

  const handleReloadAll = useCallback(async () => {
    await Promise.all([fetchMonthly(periodMonth), fetchQuarterlyAnnual(qaYear, qaQuarter)]);
  }, [fetchMonthly, fetchQuarterlyAnnual, periodMonth, qaQuarter, qaYear]);

  const handleRecompute = async () => {
    if (recomputing) return;
    setRecomputing(true);
    try {
      const res = await fetch("/api/kpi/telesale/recompute", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ period_month: periodMonth }),
      });
      const json = (await res.json().catch(() => null)) as ApiEnvelope<{
        computed_count?: number;
      }> | null;
      if (!res.ok || !json?.ok) {
        notify.error({
          title: "Chưa tính lại được KPI",
          description: resolveTelesaleKpiErrorMessage(json?.code ?? json?.error),
        });
        return;
      }
      notify.success({
        title: `Đã tính lại KPI cho ${json.data?.computed_count ?? 0} nhân sự Telesale`,
      });
      await handleReloadAll();
    } catch {
      notify.error({ title: "Lỗi kết nối máy chủ" });
    } finally {
      setRecomputing(false);
    }
  };

  const stageMeta = getRolloutStageMeta(dashboard.policy.rollout_stage);
  const exportHref = `/api/kpi/telesale/export?period_month=${encodeURIComponent(periodMonth)}`;

  const tabs: Array<{ id: KpiTabId; label: string; icon: typeof BarChart3 }> = [
    { id: "monthly", label: "Bảng điểm & Thu nhập tháng", icon: BarChart3 },
    { id: "quarterly", label: "Quý, LCB 3 tháng & Lương T13", icon: CalendarDays },
    {
      id: "adjustments",
      label: `Điều chỉnh & Kỷ luật (${dashboard.adjustments.length})`,
      icon: ShieldAlert,
    },
    { id: "policy", label: `Quy chế KPI (v${dashboard.policy.version})`, icon: Settings },
  ];

  return (
    <PageShell dataTestId="telesale-kpi-workspace">
      <PageHeader
        eyebrow="Tự động hóa Đánh giá KPI · CRM Telesale"
        title="KPI Telesale"
        badge={
          <StatusBadge tone={stageMeta.tone}>
            {stageMeta.stepBadge} · {stageMeta.label}
          </StatusBadge>
        }
        description={`Tự động tổng hợp điểm 6 tiêu chí, hoa hồng LĐ đạt công, phụ cấp và dự tính Lương Tháng 13. Dữ liệu cập nhật đến ${formatVnDate(dashboard.as_of_date)}.`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="kpi-period-month" className="sr-only">
              Chọn tháng đánh giá KPI
            </label>
            <input
              id="kpi-period-month"
              type="month"
              value={periodMonth}
              onChange={(e) => void handleMonthChange(e.target.value)}
              className="h-9 rounded-xl border border-border bg-surface px-3 text-xs font-medium text-foreground"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={loadingMonthly}
              onClick={() => void handleReloadAll()}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Làm mới</span>
            </Button>
            {dashboard.access.can_manage_kpi ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={recomputing}
                onClick={() => void handleRecompute()}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tính lại KPI</span>
              </Button>
            ) : null}
            <a
              href={exportHref}
              data-testid="kpi-export-excel-link"
              className={buttonClasses({ variant: "primary", size: "sm" })}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Xuất Excel</span>
            </a>
          </div>
        }
      />

      {/* Rollout Stage Context Banner + Toggleable Daily Ops */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/80 bg-surface-muted/40 px-4 py-3">
        <p className="text-xs text-muted min-w-0 flex-1">
          <strong className="text-[var(--navy)]">
            {stageMeta.stepBadge} — {stageMeta.label}:
          </strong>{" "}
          {stageMeta.description}
        </p>
        {dashboard.access.is_telesale || dashboard.access.can_manage_kpi ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={showOpsWidgets}
            onClick={() => setShowOpsWidgets((v) => !v)}
          >
            <HeartHandshake className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{showOpsWidgets ? "Thu gọn việc hôm nay" : "Mở CS sau nhận việc & XN 21h"}</span>
          </Button>
        ) : null}
      </section>

      {showOpsWidgets ? <TelesaleCrmOpsWidgets /> : null}

      {/* Accessible Tab Bar */}
      <nav
        role="tablist"
        aria-label="Các mục đánh giá KPI Telesale"
        className="flex flex-wrap gap-1.5 rounded-2xl border border-border bg-surface p-1.5"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`kpi-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold transition-colors",
                active
                  ? "bg-primary text-white shadow-xs"
                  : "text-muted hover:bg-surface-muted hover:text-[var(--navy)]",
              )}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Active Tab Panel */}
      {activeTab === "monthly" ? (
        <TelesaleKpiMonthlyTab
          access={dashboard.access}
          policy={dashboard.policy}
          snapshots={dashboard.monthly_snapshots}
          dailySnapshots={dashboard.daily_snapshots}
          selectedUserId={selectedUserId}
          onSelectUserId={setSelectedUserId}
          onReload={handleReloadAll}
        />
      ) : activeTab === "quarterly" ? (
        <TelesaleKpiQuarterlyTab
          access={dashboard.access}
          policy={dashboard.policy}
          data={quarterlyAnnual}
          year={qaYear}
          quarter={qaQuarter}
          loading={loadingQa}
          onChangePeriod={(y, q) => void handleQaPeriodChange(y, q)}
          onReload={handleReloadAll}
        />
      ) : activeTab === "adjustments" ? (
        <TelesaleKpiAdjustmentsTab
          access={dashboard.access}
          periodMonth={dashboard.period_month}
          snapshots={dashboard.monthly_snapshots}
          adjustments={dashboard.adjustments}
          defaultTargetUserId={selectedUserId}
          onReload={handleReloadAll}
        />
      ) : (
        <TelesaleKpiPolicyTab
          key={`policy-v${dashboard.policy.version}`}
          access={dashboard.access}
          policy={dashboard.policy}
          onReload={handleReloadAll}
        />
      )}
    </PageShell>
  );
}

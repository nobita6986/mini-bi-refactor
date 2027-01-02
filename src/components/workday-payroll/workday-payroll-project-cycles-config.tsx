"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CalendarClock,
  CheckCircle2,
  Plus,
  RefreshCw,
  Settings,
  SlidersHorizontal,
} from "lucide-react";

import type {
  ProjectCycleType,
  ProjectPayCycleConfig,
  ProjectPayPeriod,
  ProjectPaySubperiod,
  ProjectPayTrack,
} from "@/lib/workday-payroll/contract";
import { formatVnDate } from "@/lib/vn-date-format";
import { EmptyState } from "@/components/reporting/empty-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  ISO_WEEKDAY_OPTIONS,
  formatProjectCycleTrackSummary,
  formatWeekdaysSummary,
  toggleWeekdaySelection,
  type WorkdayProjectOption,
} from "./workday-payroll-ui-model";
import styles from "./workday-payroll.module.css";

type EditableSubperiod = {
  subperiod_id?: string | null;
  week_index: number;
  label: string;
  start_date: string;
  end_date: string;
  status: "OPEN" | "CLOSED";
};

const DEFAULT_CYCLE_CONFIG: ProjectPayCycleConfig = {
  temp_cycle_type: "CALENDAR_MONTH",
  temp_cycle_anchor_day: 1,
  perm_cycle_type: "CUSTOM_ANCHOR_DAY",
  perm_cycle_anchor_day: 26,
  perm_fee_duration_days: 90,
  weekly_payroll_enabled: true,
  weekly_holdback_workdays: 3,
  advance_allowed_weekdays: null,
  weekly_payroll_allowed_weekdays: null,
};

function defaultCurrentPeriodMonth(): string {
  const now = new Date(Date.now() + 7 * 60 * 60 * 1000);
  return now.toISOString().slice(0, 7);
}

export function WorkdayPayrollProjectCyclesConfig({
  projects,
  initialProjectId = "",
  canManage = false,
}: {
  projects: readonly WorkdayProjectOption[];
  initialProjectId?: string;
  canManage?: boolean;
}) {
  const notify = useNotify();
  const [projectId, setProjectId] = useState<string>(
    initialProjectId || projects[0]?.project_id || "",
  );
  const [periodMonth, setPeriodMonth] = useState<string>(defaultCurrentPeriodMonth);
  const [newTrack, setNewTrack] = useState<ProjectPayTrack>("TEMPORARY");
  const [customStartDate, setCustomStartDate] = useState<string>("");
  const [customEndDate, setCustomEndDate] = useState<string>("");

  const [loading, setLoading] = useState<boolean>(false);
  const [savingConfig, setSavingConfig] = useState<boolean>(false);
  const [savingPeriod, setSavingPeriod] = useState<boolean>(false);
  const [savingSubperiodsId, setSavingSubperiodsId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [config, setConfig] = useState<ProjectPayCycleConfig>(DEFAULT_CYCLE_CONFIG);
  const [projectVersion, setProjectVersion] = useState<number>(1);
  const [payPeriods, setPayPeriods] = useState<ProjectPayPeriod[]>([]);
  const [editingSubperiods, setEditingSubperiods] = useState<
    Record<string, EditableSubperiod[]>
  >({});

  const loadProjectData = useCallback(async (targetProjectId: string) => {
    if (!targetProjectId) {
      setPayPeriods([]);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const [periodsRes, detailRes] = await Promise.all([
        fetch(
          `/api/workday-payroll/project-cycles?project_id=${encodeURIComponent(targetProjectId)}`,
          { method: "GET", credentials: "same-origin", cache: "no-store" },
        ),
        fetch(`/api/projects/${encodeURIComponent(targetProjectId)}`, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        }).catch(() => null),
      ]);

      const periodsJson = (await periodsRes.json().catch(() => null)) as {
        ok?: boolean;
        data?: { periods?: ProjectPayPeriod[] };
        message?: string;
      } | null;

      if (!periodsRes.ok || !periodsJson?.ok) {
        setErrorMsg(periodsJson?.message ?? "Không tải được danh sách chu kỳ dự án.");
        return;
      }
      const list = Array.isArray(periodsJson.data?.periods)
        ? periodsJson.data!.periods!
        : [];
      setPayPeriods(list);

      const nextDrafts: Record<string, EditableSubperiod[]> = {};
      for (const p of list) {
        nextDrafts[p.project_pay_period_id] = (p.subperiods ?? []).map((sp: ProjectPaySubperiod) => ({
          subperiod_id: sp.subperiod_id,
          week_index: sp.week_index,
          label: sp.label,
          start_date: sp.start_date,
          end_date: sp.end_date,
          status: sp.status,
        }));
      }
      setEditingSubperiods(nextDrafts);

      if (detailRes && detailRes.ok) {
        const detailJson = (await detailRes.json().catch(() => null)) as {
          ok?: boolean;
          data?: { profile?: Record<string, unknown> };
        } | null;
        const prof = detailJson?.data?.profile;
        if (prof && typeof prof === "object") {
          setProjectVersion(Number(prof.version ?? 1));
          setConfig({
            temp_cycle_type:
              (prof.temp_cycle_type as ProjectCycleType) ?? "CALENDAR_MONTH",
            temp_cycle_anchor_day: Number(prof.temp_cycle_anchor_day ?? 1),
            perm_cycle_type:
              (prof.perm_cycle_type as ProjectCycleType) ?? "CUSTOM_ANCHOR_DAY",
            perm_cycle_anchor_day: Number(prof.perm_cycle_anchor_day ?? 26),
            perm_fee_duration_days: Number(prof.perm_fee_duration_days ?? 90),
            weekly_payroll_enabled:
              typeof prof.weekly_payroll_enabled === "boolean"
                ? prof.weekly_payroll_enabled
                : true,
            weekly_holdback_workdays: Number(prof.weekly_holdback_workdays ?? 3),
            advance_allowed_weekdays: Array.isArray(prof.advance_allowed_weekdays)
              ? (prof.advance_allowed_weekdays as number[])
              : null,
            weekly_payroll_allowed_weekdays: Array.isArray(
              prof.weekly_payroll_allowed_weekdays,
            )
              ? (prof.weekly_payroll_allowed_weekdays as number[])
              : null,
          });
        }
      } else if (list[0]?.project_cycle_config) {
        setConfig(list[0].project_cycle_config);
      }
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi tải cấu hình chu kỳ dự án.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadProjectData(projectId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, loadProjectData]);

  const handleSaveConfig = async () => {
    if (!projectId) return;
    setSavingConfig(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/workday-payroll/project-cycles", {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          config_update: true,
          project_id: projectId,
          expected_version: projectVersion,
          ...config,
          reason: "Cập nhật chu kỳ Công–Lương từ tab Quản lý Chu kỳ",
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { config?: ProjectPayCycleConfig & { version?: number } };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không lưu được cấu hình chu kỳ dự án.");
        return;
      }
      if (json.data?.config?.version !== undefined) {
        setProjectVersion(Number(json.data.config.version));
      }
      notify.success({ title: "Đã lưu cấu hình chu kỳ dự án" });
      await loadProjectData(projectId);
    } catch {
      setErrorMsg("Mất kết nối khi lưu cấu hình chu kỳ.");
    } finally {
      setSavingConfig(false);
    }
  };

  const handleCreateOrAutoSplitPeriod = async (options?: {
    existingPeriod?: ProjectPayPeriod;
    autoGenerate?: boolean;
  }) => {
    const targetProject = options?.existingPeriod?.project_id ?? projectId;
    const targetTrack = options?.existingPeriod?.labor_track ?? newTrack;
    const targetMonth = options?.existingPeriod?.period_month ?? periodMonth;
    if (!targetProject || !/^\d{4}-(0[1-9]|1[0-2])$/.test(targetMonth)) {
      setErrorMsg("Vui lòng chọn dự án và kỳ tháng hợp lệ (YYYY-MM).");
      return;
    }
    setSavingPeriod(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/workday-payroll/project-cycles", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          project_pay_period_id: options?.existingPeriod?.project_pay_period_id ?? null,
          project_id: targetProject,
          labor_track: targetTrack,
          period_month: targetMonth,
          cycle_start_date:
            options?.existingPeriod?.cycle_start_date ?? (customStartDate || null),
          cycle_end_date:
            options?.existingPeriod?.cycle_end_date ?? (customEndDate || null),
          status: options?.existingPeriod?.status ?? "OPEN",
          auto_generate_subperiods: options?.autoGenerate ?? true,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể tạo kỳ / tự chia tuần con.");
        return;
      }
      notify.success({
        title: options?.existingPeriod
          ? `Đã tự chia Tuần 1..5 cho ${targetMonth} (${targetTrack === "TEMPORARY" ? "Thời vụ" : "Chính thức"})`
          : `Đã tạo kỳ ${targetMonth} & chia Tuần 1..5`,
      });
      setCustomStartDate("");
      setCustomEndDate("");
      await loadProjectData(projectId);
    } catch {
      setErrorMsg("Mất kết nối khi tạo chu kỳ dự án.");
    } finally {
      setSavingPeriod(false);
    }
  };

  const handleSaveSubperiods = async (period: ProjectPayPeriod) => {
    const items = editingSubperiods[period.project_pay_period_id] ?? [];
    if (items.length === 0) {
      setErrorMsg("Cần ít nhất 1 tuần con trước khi lưu.");
      return;
    }
    setSavingSubperiodsId(period.project_pay_period_id);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/project-cycles/${encodeURIComponent(period.project_pay_period_id)}/subperiods`,
        {
          method: "PUT",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ subperiods: items }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không lưu được danh sách tuần con.");
        return;
      }
      notify.success({ title: `Đã lưu tuần con kỳ ${period.period_month}` });
      await loadProjectData(projectId);
    } catch {
      setErrorMsg("Mất kết nối khi lưu tuần con.");
    } finally {
      setSavingSubperiodsId(null);
    }
  };

  const updateSubperiodField = (
    periodId: string,
    index: number,
    patch: Partial<EditableSubperiod>,
  ) => {
    setEditingSubperiods((prev) => {
      const list = [...(prev[periodId] ?? [])];
      if (!list[index]) return prev;
      list[index] = { ...list[index], ...patch };
      return { ...prev, [periodId]: list };
    });
  };

  const addSubperiodRow = (period: ProjectPayPeriod) => {
    setEditingSubperiods((prev) => {
      const current = [...(prev[period.project_pay_period_id] ?? [])];
      if (current.length >= 6) return prev;
      const nextWeek = current.length + 1;
      current.push({
        week_index: nextWeek,
        label: `Tháng ${period.period_month.slice(5, 7)}/${period.period_month.slice(0, 4)} · Tuần ${nextWeek}`,
        start_date: period.cycle_start_date,
        end_date: period.cycle_end_date,
        status: "OPEN",
      });
      return { ...prev, [period.project_pay_period_id]: current };
    });
  };

  const selectedProjectName = useMemo(
    () => projects.find((p) => p.project_id === projectId)?.project_name ?? projectId,
    [projects, projectId],
  );

  return (
    <div className="space-y-4" data-testid="wp-project-cycles-config">
      {/* Compact Selector Bar */}
      <section className={styles.panelCard}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className={styles.field}>
              <label htmlFor="wp-cfg-project" className={styles.fieldLabel}>
                Dự án cấu hình
              </label>
              <select
                id="wp-cfg-project"
                data-testid="wp-cfg-project-select"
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
            <div className="flex flex-wrap items-center gap-2 pb-1 text-xs text-muted">
              <StatusBadge tone="info">
                TV: {formatProjectCycleTrackSummary(config, "TEMPORARY")}
              </StatusBadge>
              <StatusBadge tone="primary">
                CT: {formatProjectCycleTrackSummary(config, "PERMANENT")} · Phí{" "}
                {config.perm_fee_duration_days}d
              </StatusBadge>
            </div>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={loading}
            onClick={() => void loadProjectData(projectId)}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Tải lại</span>
          </Button>
        </div>
      </section>

      {errorMsg ? (
        <StatusBanner tone="error" role="alert">
          <p className="text-xs">{errorMsg}</p>
        </StatusBanner>
      ) : null}

      {/* Card 1: Separate TEMPORARY & PERMANENT track configuration */}
      <section className={styles.panelCard} data-testid="wp-cycle-config-form">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-primary" aria-hidden="true" />
            <h3 className="text-sm font-bold text-[var(--navy)]">
              Chu kỳ Công–Lương · {selectedProjectName}
            </h3>
          </div>
          {canManage ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={savingConfig}
              data-testid="wp-cycle-config-save-btn"
              onClick={() => void handleSaveConfig()}
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Lưu cấu hình chu kỳ</span>
            </Button>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* Track 1: TEMPORARY */}
          <div className="space-y-2.5 rounded-xl border border-border p-3">
            <div className="text-xs font-bold text-[var(--navy)]">
              Luồng Thời vụ (TEMPORARY)
            </div>
            <div className={styles.field}>
              <label htmlFor="wp-cfg-temp-type" className={styles.fieldLabel}>
                Kiểu chu kỳ
              </label>
              <select
                id="wp-cfg-temp-type"
                data-testid="wp-cfg-temp-type"
                className={styles.control}
                disabled={!canManage}
                value={config.temp_cycle_type}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    temp_cycle_type: e.target.value as ProjectCycleType,
                  }))
                }
              >
                <option value="CALENDAR_MONTH">Tháng dương lịch (01 → cuối tháng)</option>
                <option value="CUSTOM_ANCHOR_DAY">Ngày chốt tùy chỉnh (1..28)</option>
              </select>
            </div>
            <div className={styles.field}>
              <label htmlFor="wp-cfg-temp-anchor" className={styles.fieldLabel}>
                Ngày chốt Thời vụ (1–28)
              </label>
              <input
                id="wp-cfg-temp-anchor"
                data-testid="wp-cfg-temp-anchor"
                type="number"
                min={1}
                max={28}
                disabled={!canManage || config.temp_cycle_type === "CALENDAR_MONTH"}
                className={styles.control}
                value={config.temp_cycle_anchor_day}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    temp_cycle_anchor_day: Math.max(1, Math.min(28, Number(e.target.value) || 1)),
                  }))
                }
              />
            </div>
          </div>

          {/* Track 2: PERMANENT */}
          <div className="space-y-2.5 rounded-xl border border-border p-3">
            <div className="text-xs font-bold text-[var(--navy)]">
              Luồng Chính thức (PERMANENT)
            </div>
            <div className={styles.field}>
              <label htmlFor="wp-cfg-perm-type" className={styles.fieldLabel}>
                Kiểu chu kỳ
              </label>
              <select
                id="wp-cfg-perm-type"
                data-testid="wp-cfg-perm-type"
                className={styles.control}
                disabled={!canManage}
                value={config.perm_cycle_type}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    perm_cycle_type: e.target.value as ProjectCycleType,
                  }))
                }
              >
                <option value="CUSTOM_ANCHOR_DAY">Ngày chốt tùy chỉnh (VD: 26 / 20)</option>
                <option value="CALENDAR_MONTH">Tháng dương lịch (01 → cuối tháng)</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className={styles.field}>
                <label htmlFor="wp-cfg-perm-anchor" className={styles.fieldLabel}>
                  Ngày chốt CT (1–28)
                </label>
                <input
                  id="wp-cfg-perm-anchor"
                  data-testid="wp-cfg-perm-anchor"
                  type="number"
                  min={1}
                  max={28}
                  disabled={!canManage || config.perm_cycle_type === "CALENDAR_MONTH"}
                  className={styles.control}
                  value={config.perm_cycle_anchor_day}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      perm_cycle_anchor_day: Math.max(
                        1,
                        Math.min(28, Number(e.target.value) || 26),
                      ),
                    }))
                  }
                />
              </div>
              <div className={styles.field}>
                <label htmlFor="wp-cfg-perm-fee-days" className={styles.fieldLabel}>
                  Hạn phí (ngày)
                </label>
                <input
                  id="wp-cfg-perm-fee-days"
                  data-testid="wp-cfg-perm-fee-days"
                  type="number"
                  min={30}
                  max={365}
                  disabled={!canManage}
                  className={styles.control}
                  value={config.perm_fee_duration_days}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      perm_fee_duration_days: Math.max(
                        30,
                        Math.min(365, Number(e.target.value) || 90),
                      ),
                    }))
                  }
                />
              </div>
            </div>
            {canManage ? (
              <div className="flex items-center gap-1.5">
                {[90, 180].map((d) => (
                  <button
                    key={d}
                    type="button"
                    data-testid={`wp-cfg-fee-preset-${d}`}
                    onClick={() =>
                      setConfig((prev) => ({ ...prev, perm_fee_duration_days: d }))
                    }
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      config.perm_fee_duration_days === d
                        ? "border-primary bg-primary text-white"
                        : "border-border bg-surface text-foreground"
                    }`}
                  >
                    {d} ngày
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {/* Track 3: Weekly Holdback & Allowed Weekdays */}
          <div className="space-y-2.5 rounded-xl border border-border p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-[var(--navy)]">
                Lương tuần &amp; Lịch ngày
              </span>
              <label className="inline-flex items-center gap-1.5 text-xs">
                <input
                  type="checkbox"
                  data-testid="wp-cfg-weekly-enabled"
                  disabled={!canManage}
                  checked={config.weekly_payroll_enabled}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      weekly_payroll_enabled: e.target.checked,
                    }))
                  }
                />
                <span>Bật lương tuần</span>
              </label>
            </div>
            <div className={styles.field}>
              <label htmlFor="wp-cfg-holdback" className={styles.fieldLabel}>
                Số công gối mặc định (0–14)
              </label>
              <input
                id="wp-cfg-holdback"
                data-testid="wp-cfg-holdback"
                type="number"
                min={0}
                max={14}
                disabled={!canManage}
                className={styles.control}
                value={config.weekly_holdback_workdays}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    weekly_holdback_workdays: Math.max(
                      0,
                      Math.min(14, Number(e.target.value) || 0),
                    ),
                  }))
                }
              />
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-medium text-muted">
                Lịch ứng lương ({formatWeekdaysSummary(config.advance_allowed_weekdays)})
              </div>
              <div className="flex flex-wrap gap-1">
                {ISO_WEEKDAY_OPTIONS.map((w) => {
                  const active = (config.advance_allowed_weekdays ?? []).includes(w.value);
                  return (
                    <button
                      key={`adv-${w.value}`}
                      type="button"
                      disabled={!canManage}
                      data-testid={`wp-cfg-adv-day-${w.value}`}
                      onClick={() =>
                        setConfig((prev) => ({
                          ...prev,
                          advance_allowed_weekdays: toggleWeekdaySelection(
                            prev.advance_allowed_weekdays,
                            w.value,
                          ),
                        }))
                      }
                      className={`h-7 min-w-8 rounded-md border px-1.5 text-[11px] font-semibold ${
                        active
                          ? "border-primary bg-primary text-white"
                          : "border-border bg-surface text-foreground"
                      }`}
                    >
                      {w.short}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-medium text-muted">
                Lịch lương tuần ({formatWeekdaysSummary(config.weekly_payroll_allowed_weekdays)})
              </div>
              <div className="flex flex-wrap gap-1">
                {ISO_WEEKDAY_OPTIONS.map((w) => {
                  const active = (config.weekly_payroll_allowed_weekdays ?? []).includes(
                    w.value,
                  );
                  return (
                    <button
                      key={`wk-${w.value}`}
                      type="button"
                      disabled={!canManage}
                      data-testid={`wp-cfg-weekly-day-${w.value}`}
                      onClick={() =>
                        setConfig((prev) => ({
                          ...prev,
                          weekly_payroll_allowed_weekdays: toggleWeekdaySelection(
                            prev.weekly_payroll_allowed_weekdays,
                            w.value,
                          ),
                        }))
                      }
                      className={`h-7 min-w-8 rounded-md border px-1.5 text-[11px] font-semibold ${
                        active
                          ? "border-primary bg-primary text-white"
                          : "border-border bg-surface text-foreground"
                      }`}
                    >
                      {w.short}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Card 2: Project Pay Periods + 1-click Auto-split Tuần 1..5 */}
      <section className={styles.panelCard} data-testid="wp-pay-periods-section">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-primary" aria-hidden="true" />
            <h3 className="text-sm font-bold text-[var(--navy)]">
              Kỳ Công–Lương &amp; Tuần con 1..5
            </h3>
          </div>
        </div>

        {canManage ? (
          <div className="mb-4 grid grid-cols-1 gap-2.5 rounded-xl border border-border bg-surface-subtle p-3 sm:grid-cols-2 lg:grid-cols-[10rem_9rem_9.5rem_9.5rem_auto] lg:items-end">
            <div className={styles.field}>
              <label htmlFor="wp-new-period-track" className={styles.fieldLabel}>
                Luồng
              </label>
              <select
                id="wp-new-period-track"
                data-testid="wp-new-period-track"
                className={styles.control}
                value={newTrack}
                onChange={(e) => setNewTrack(e.target.value as ProjectPayTrack)}
              >
                <option value="TEMPORARY">Thời vụ</option>
                <option value="PERMANENT">Chính thức</option>
              </select>
            </div>
            <div className={styles.field}>
              <label htmlFor="wp-new-period-month" className={styles.fieldLabel}>
                Tháng (YYYY-MM)
              </label>
              <input
                id="wp-new-period-month"
                data-testid="wp-new-period-month"
                type="month"
                className={styles.control}
                value={periodMonth}
                onChange={(e) => setPeriodMonth(e.target.value)}
              />
            </div>
            <div className={styles.field}>
              <label htmlFor="wp-new-period-start" className={styles.fieldLabel}>
                Từ ngày (tùy chọn)
              </label>
              <input
                id="wp-new-period-start"
                type="date"
                className={styles.control}
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value)}
              />
            </div>
            <div className={styles.field}>
              <label htmlFor="wp-new-period-end" className={styles.fieldLabel}>
                Đến ngày (tùy chọn)
              </label>
              <input
                id="wp-new-period-end"
                type="date"
                className={styles.control}
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value)}
              />
            </div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={savingPeriod}
              data-testid="wp-auto-split-create-btn"
              onClick={() => void handleCreateOrAutoSplitPeriod({ autoGenerate: true })}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tự chia Tuần 1..5</span>
            </Button>
          </div>
        ) : null}

        {payPeriods.length === 0 ? (
          <EmptyState
            title="Chưa có kỳ công–lương dự án"
            description="Chọn luồng Thời vụ/Chính thức và tháng rồi bấm «Tự chia Tuần 1..5» để khởi tạo."
          />
        ) : (
          <div className="space-y-4">
            {payPeriods.map((period) => {
              const subDrafts = editingSubperiods[period.project_pay_period_id] ?? [];
              const isSavingSubs = savingSubperiodsId === period.project_pay_period_id;
              return (
                <div
                  key={period.project_pay_period_id}
                  data-testid={`wp-pay-period-card-${period.project_pay_period_id}`}
                  className="rounded-xl border border-border p-3 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-bold text-[var(--navy)]">
                        {period.period_month}
                      </span>
                      <StatusBadge
                        tone={period.labor_track === "TEMPORARY" ? "info" : "primary"}
                      >
                        {period.labor_track === "TEMPORARY" ? "Thời vụ" : "Chính thức"}
                      </StatusBadge>
                      <StatusBadge tone={period.status === "OPEN" ? "success" : "neutral"}>
                        {period.status}
                      </StatusBadge>
                      <span className="font-mono text-xs text-muted">
                        {formatVnDate(period.cycle_start_date)} →{" "}
                        {formatVnDate(period.cycle_end_date)}
                      </span>
                    </div>
                    {canManage && period.status === "OPEN" ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          loading={savingPeriod}
                          data-testid={`wp-auto-split-existing-${period.project_pay_period_id}`}
                          onClick={() =>
                            void handleCreateOrAutoSplitPeriod({
                              existingPeriod: period,
                              autoGenerate: true,
                            })
                          }
                        >
                          Tự chia Tuần 1..5
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => addSubperiodRow(period)}
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Thêm tuần</span>
                        </Button>
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          loading={isSavingSubs}
                          data-testid={`wp-save-subperiods-${period.project_pay_period_id}`}
                          onClick={() => void handleSaveSubperiods(period)}
                        >
                          Lưu tuần con
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {subDrafts.length > 0 ? (
                    <DataTableContainer>
                      <table className="w-full min-w-[640px] text-left text-xs">
                        <thead>
                          <tr className="border-b border-border text-[11px] uppercase text-muted">
                            <th className="px-2 py-1.5 w-16">Tuần</th>
                            <th className="px-2 py-1.5">Nhãn hiển thị</th>
                            <th className="px-2 py-1.5 w-36">Từ ngày</th>
                            <th className="px-2 py-1.5 w-36">Đến ngày</th>
                            <th className="px-2 py-1.5 w-28">Trạng thái</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/70">
                          {subDrafts.map((sp, idx) => (
                            <tr key={sp.subperiod_id ?? `new-${idx}`}>
                              <td className="px-2 py-1.5 font-mono font-semibold">
                                W{sp.week_index}
                              </td>
                              <td className="px-2 py-1.5">
                                <input
                                  type="text"
                                  disabled={!canManage || sp.status === "CLOSED"}
                                  className="h-8 w-full rounded-lg border border-border bg-surface px-2 text-xs"
                                  value={sp.label}
                                  onChange={(e) =>
                                    updateSubperiodField(period.project_pay_period_id, idx, {
                                      label: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className="px-2 py-1.5">
                                <input
                                  type="date"
                                  disabled={!canManage || sp.status === "CLOSED"}
                                  className="h-8 w-full rounded-lg border border-border bg-surface px-2 text-xs"
                                  value={sp.start_date}
                                  onChange={(e) =>
                                    updateSubperiodField(period.project_pay_period_id, idx, {
                                      start_date: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className="px-2 py-1.5">
                                <input
                                  type="date"
                                  disabled={!canManage || sp.status === "CLOSED"}
                                  className="h-8 w-full rounded-lg border border-border bg-surface px-2 text-xs"
                                  value={sp.end_date}
                                  onChange={(e) =>
                                    updateSubperiodField(period.project_pay_period_id, idx, {
                                      end_date: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className="px-2 py-1.5">
                                <select
                                  disabled={!canManage}
                                  className="h-8 w-full rounded-lg border border-border bg-surface px-2 text-xs"
                                  value={sp.status}
                                  onChange={(e) =>
                                    updateSubperiodField(period.project_pay_period_id, idx, {
                                      status: e.target.value === "CLOSED" ? "CLOSED" : "OPEN",
                                    })
                                  }
                                >
                                  <option value="OPEN">OPEN</option>
                                  <option value="CLOSED">CLOSED</option>
                                </select>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </DataTableContainer>
                  ) : (
                    <p className="text-xs text-muted">
                      Chưa chia tuần con. Bấm «Tự chia Tuần 1..5» để sinh tự động gọn trong kỳ.
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

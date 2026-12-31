"use client";

import { useEffect, useMemo, useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";

import {
  WORKDAY_LABOR_TYPES,
  WORKDAY_POLICY_OPERATORS,
  type PayrollCompanyAlias,
  type PayrollRecruiterAlias,
  type RecruiterDirectoryOption,
  type WorkdayLaborType,
  type WorkdayPolicyMetricKey,
  type WorkdayPolicyOperator,
  type WorkdayReconPeriod,
  type WorkdayReconPolicy,
  type WorkdayReconPolicyRule,
} from "@/lib/workday-payroll/contract";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import { formatVnDate } from "@/lib/vn-date-format";
import { EmptyState } from "@/components/reporting/empty-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  filterRecruiterAliasesList,
  formatRecruiterAliasTargetLabel,
  formatVndCompact,
  WORKDAY_LABOR_TYPE_LABELS,
  WORKDAY_POLICY_METRIC_LABELS,
  type WorkdayProjectOption,
  type WorkdayUserOption,
} from "./workday-payroll-ui-model";
import styles from "./workday-payroll.module.css";

const METRIC_KEYS: readonly WorkdayPolicyMetricKey[] = [
  "total_workdays",
  "hc_workdays",
  "cn_workdays",
  "holiday_workdays",
  "prev_month_workdays",
  "total_hours",
];

// ---------------------------------------------------------------------------
// Tab 3: Periods
// ---------------------------------------------------------------------------

export function WorkdayPeriodsTab({
  periods,
  onReload,
}: {
  periods: readonly WorkdayReconPeriod[];
  onReload: () => Promise<void>;
}) {
  const notify = useNotify();
  const [periodCode, setPeriodCode] = useState("");
  const [label, setLabel] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!periodCode.trim() || !label.trim() || !startDate || !endDate) {
      setErr("Vui lòng nhập đầy đủ mã kỳ, nhãn kỳ, ngày bắt đầu và kết thúc.");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/workday-payroll/periods", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          period_code: periodCode.trim(),
          label: label.trim(),
          default_start_date: startDate,
          default_end_date: endDate,
          status: "OPEN",
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErr(json?.message ?? "Không thể tạo kỳ đối soát công.");
        return;
      }
      setPeriodCode("");
      setLabel("");
      setStartDate("");
      setEndDate("");
      notify.success({ title: "Đã tạo kỳ đối soát công mới" });
      await onReload();
    } catch {
      setErr("Mất kết nối khi tạo kỳ đối soát.");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleStatus = async (period: WorkdayReconPeriod) => {
    setBusy(true);
    setErr(null);
    const nextStatus = period.status === "OPEN" ? "CLOSED" : "OPEN";
    try {
      const res = await fetch(
        `/api/workday-payroll/periods/${encodeURIComponent(period.period_id)}`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ status: nextStatus }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErr(json?.message ?? "Không cập nhật được trạng thái kỳ.");
        return;
      }
      notify.success({
        title: `Đã chuyển kỳ ${period.period_code} sang ${nextStatus}`,
      });
      await onReload();
    } catch {
      setErr("Mất kết nối khi cập nhật kỳ.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="workday-periods-tab">
      <StatusBanner
        tone="info"
        title="Kỳ đối soát công độc lập với Kỳ công nợ Vendor"
      >
        <p className="text-xs">
          Kỳ đối soát công (`workday_recon_periods`) quản lý chu kỳ bảng công nhà máy và
          hoàn toàn độc lập với Kỳ công nợ đối tác (`finance_accounting_periods`).
        </p>
      </StatusBanner>

      <form onSubmit={handleCreate} className={styles.panelCard}>
        <h3 className="mb-3 text-sm font-bold text-[var(--navy)]">
          Tạo Kỳ đối soát công mới
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5 lg:items-end">
          <div className={styles.field}>
            <label htmlFor="wp-period-code" className={styles.fieldLabel}>
              Mã kỳ *
            </label>
            <input
              id="wp-period-code"
              type="text"
              className={styles.control}
              placeholder="VD: 2026-10"
              value={periodCode}
              onChange={(e) => setPeriodCode(e.target.value)}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="wp-period-label" className={styles.fieldLabel}>
              Tên kỳ *
            </label>
            <input
              id="wp-period-label"
              type="text"
              className={styles.control}
              placeholder="VD: Kỳ công Tháng 10/2026"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="wp-period-start" className={styles.fieldLabel}>
              Từ ngày *
            </label>
            <input
              id="wp-period-start"
              type="date"
              className={styles.control}
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="wp-period-end" className={styles.fieldLabel}>
              Đến ngày *
            </label>
            <input
              id="wp-period-end"
              type="date"
              className={styles.control}
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </div>
          <Button type="submit" variant="primary" loading={busy}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Tạo kỳ công</span>
          </Button>
        </div>
        {err ? (
          <div className="mt-3">
            <StatusBanner tone="error" role="alert">
              <p className="text-xs">{err}</p>
            </StatusBanner>
          </div>
        ) : null}
      </form>

      <section className={styles.panelCard}>
        {periods.length === 0 ? (
          <EmptyState
            title="Chưa có kỳ đối soát công"
            description="Tạo kỳ công đầu tiên để bắt đầu tiếp nhận bảng công."
          />
        ) : (
          <DataTableContainer>
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                  <th className="px-3 py-2">Mã kỳ</th>
                  <th className="px-3 py-2">Tên kỳ</th>
                  <th className="px-3 py-2">Khoảng ngày mặc định</th>
                  <th className="px-3 py-2">Trạng thái</th>
                  <th className="px-3 py-2 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {periods.map((p) => (
                  <tr key={p.period_id}>
                    <td className="px-3 py-2 font-mono font-semibold text-[var(--navy)]">
                      {p.period_code}
                    </td>
                    <td className="px-3 py-2 font-medium">{p.label}</td>
                    <td className="px-3 py-2 font-mono text-muted">
                      {formatVnDate(p.default_start_date)} → {formatVnDate(p.default_end_date)}
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge tone={p.status === "OPEN" ? "success" : "neutral"}>
                        {p.status}
                      </StatusBadge>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => void handleToggleStatus(p)}
                      >
                        {p.status === "OPEN" ? "Đóng kỳ (CLOSE)" : "Mở lại kỳ (OPEN)"}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 4: Company Aliases
// ---------------------------------------------------------------------------

export function WorkdayCompanyAliasesTab({
  aliases,
  projects,
  onReload,
}: {
  aliases: readonly PayrollCompanyAlias[];
  projects: readonly WorkdayProjectOption[];
  onReload: () => Promise<void>;
}) {
  const notify = useNotify();
  const { shortName } = useOrgBranding();
  const [rawAlias, setRawAlias] = useState("");
  const [projectId, setProjectId] = useState(projects[0]?.project_id ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleAdd = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!rawAlias.trim() || !projectId.trim()) {
      setErr("Vui lòng nhập tên công ty trên Excel và chọn dự án chuẩn.");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/workday-payroll/company-aliases", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          raw_alias: rawAlias.trim(),
          project_id: projectId.trim(),
          active: true,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErr(json?.message ?? "Không lưu được ánh xạ công ty.");
        return;
      }
      setRawAlias("");
      notify.success({ title: "Đã lưu ánh xạ công ty" });
      await onReload();
    } catch {
      setErr("Mất kết nối khi lưu ánh xạ công ty.");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (aliasId: string) => {
    setBusy(true);
    try {
      const res = await fetch(
        `/api/workday-payroll/company-aliases/${encodeURIComponent(aliasId)}`,
        { method: "DELETE", credentials: "same-origin" },
      );
      if (res.ok) {
        notify.success({ title: "Đã xóa ánh xạ công ty" });
        await onReload();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="workday-company-aliases-tab">
      <form onSubmit={handleAdd} className={styles.panelCard}>
        <h3 className="mb-3 text-sm font-bold text-[var(--navy)]">
          Thêm Ánh xạ Tên Công ty trên Excel → Dự án {shortName}
        </h3>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)_auto] md:items-end">
          <div className={styles.field}>
            <label htmlFor="wp-co-raw" className={styles.fieldLabel}>
              Tên Công ty trên Excel *
            </label>
            <input
              id="wp-co-raw"
              type="text"
              className={styles.control}
              placeholder="VD: Công ty TNHH Foxconn Bắc Giang"
              value={rawAlias}
              onChange={(e) => setRawAlias(e.target.value)}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="wp-co-project" className={styles.fieldLabel}>
              Dự án {shortName} *
            </label>
            <select
              id="wp-co-project"
              className={styles.control}
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              <option value="">-- Chọn dự án --</option>
              {projects.map((p) => (
                <option key={p.project_id} value={p.project_id}>
                  {p.project_name} ({p.project_id})
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" variant="primary" loading={busy}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Thêm ánh xạ</span>
          </Button>
        </div>
        {err ? (
          <div className="mt-3">
            <StatusBanner tone="error" role="alert">
              <p className="text-xs">{err}</p>
            </StatusBanner>
          </div>
        ) : null}
      </form>

      <section className={styles.panelCard}>
        {aliases.length === 0 ? (
          <EmptyState
            title="Chưa có ánh xạ công ty"
            description="Thêm tên gọi viết tắt/biến thể từ file nhà máy để hệ thống tự động định tuyến về dự án."
          />
        ) : (
          <DataTableContainer>
            <table className="w-full min-w-[600px] text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                  <th className="px-3 py-2">Tên gốc Excel</th>
                  <th className="px-3 py-2">Khóa chuẩn hóa</th>
                  <th className="px-3 py-2">Dự án ánh xạ</th>
                  <th className="px-3 py-2 text-right">Xóa</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {aliases.map((a) => (
                  <tr key={a.alias_id ?? a.normalized_alias}>
                    <td className="px-3 py-2 font-medium text-foreground">
                      {a.raw_alias}
                    </td>
                    <td className="px-3 py-2 font-mono text-muted">{a.normalized_alias}</td>
                    <td className="px-3 py-2">
                      <span className="font-semibold text-[var(--navy)]">
                        {a.project_name || a.project_id}
                      </span>
                      <span className="ml-1.5 font-mono text-muted">({a.project_id})</span>
                    </td>
                    <td className="px-3 py-2 text-right">
                      {a.alias_id ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          aria-label={`Xóa ánh xạ ${a.raw_alias}`}
                          onClick={() => void handleDelete(a.alias_id!)}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 5: Recruiter Aliases
// ---------------------------------------------------------------------------

export function WorkdayRecruiterAliasesTab({
  aliases,
  users,
  onReload,
}: {
  aliases: readonly PayrollRecruiterAlias[];
  users: readonly WorkdayUserOption[];
  onReload: () => Promise<void>;
}) {
  const notify = useNotify();
  const { shortName } = useOrgBranding();
  const [rawAlias, setRawAlias] = useState("");
  const [mode, setMode] = useState<"RECRUITER" | "SYSTEM_POOL">("RECRUITER");
  const [targetRecruiterId, setTargetRecruiterId] = useState("");
  const [targetUserId, setTargetUserId] = useState(users[0]?.app_user_id ?? "");
  const [recruiterDirectory, setRecruiterDirectory] = useState<RecruiterDirectoryOption[]>(
    [],
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [providerFilter, setProviderFilter] = useState<
    "ALL" | "INTERNAL" | "VENDOR" | "SYSTEM_POOL"
  >("ALL");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/workday-payroll/recruiter-aliases?include_directory=true", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          json: {
            ok?: boolean;
            data?: { recruiter_options?: RecruiterDirectoryOption[] };
          } | null,
        ) => {
          if (cancelled || !json?.ok) return;
          const opts = Array.isArray(json.data?.recruiter_options)
            ? json.data!.recruiter_options!
            : [];
          setRecruiterDirectory(opts);
        },
      )
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredAliases = useMemo(
    () =>
      filterRecruiterAliasesList(aliases, {
        search: searchQuery,
        providerFilter,
      }),
    [aliases, searchQuery, providerFilter],
  );

  const handleAdd = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!rawAlias.trim()) {
      setErr("Vui lòng nhập tên/mã người tuyển trên file bảng công.");
      return;
    }
    const useDirectory = recruiterDirectory.length > 0;
    if (mode === "RECRUITER" && useDirectory && !targetRecruiterId.trim()) {
      setErr("Vui lòng chọn đích Nội bộ hoặc Vendor (hoặc chuyển sang SYSTEM_POOL).");
      return;
    }
    if (mode === "RECRUITER" && !useDirectory && !targetUserId.trim()) {
      setErr("Vui lòng chọn nhân sự nội bộ hoặc chuyển sang SYSTEM_POOL.");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const payload =
        mode === "SYSTEM_POOL"
          ? {
              raw_alias: rawAlias.trim(),
              pool_code: "SYSTEM_POOL",
              alias_source: "MANUAL",
              active: true,
            }
          : useDirectory
            ? {
                raw_alias: rawAlias.trim(),
                target_recruiter_id: targetRecruiterId.trim(),
                alias_source: "MANUAL",
                active: true,
              }
            : {
                raw_alias: rawAlias.trim(),
                target_app_user_id: targetUserId.trim(),
                alias_source: "MANUAL",
                active: true,
              };

      const res = await fetch("/api/workday-payroll/recruiter-aliases", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErr(json?.message ?? "Không lưu được ánh xạ người tuyển / Vendor.");
        return;
      }
      setRawAlias("");
      notify.success({ title: "Đã lưu ánh xạ người tuyển / Vendor" });
      await onReload();
    } catch {
      setErr("Mất kết nối khi lưu ánh xạ người tuyển.");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (aliasId: string) => {
    setBusy(true);
    try {
      const res = await fetch(
        `/api/workday-payroll/recruiter-aliases/${encodeURIComponent(aliasId)}`,
        { method: "DELETE", credentials: "same-origin" },
      );
      if (res.ok) {
        notify.success({ title: "Đã xóa ánh xạ người tuyển" });
        await onReload();
      }
    } finally {
      setBusy(false);
    }
  };

  const useDirectory = recruiterDirectory.length > 0;

  return (
    <div className="space-y-4" data-testid="workday-recruiter-aliases-tab">
      <form onSubmit={handleAdd} className={styles.panelCard}>
        <h3 className="mb-3 text-sm font-bold text-[var(--navy)]">
          Từ điển Người tuyển &amp; Vendor ({shortName} nội bộ + Vendor + SYSTEM_POOL)
        </h3>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_13rem_minmax(0,18rem)_auto] lg:items-end">
          <div className={styles.field}>
            <label htmlFor="wp-rec-raw" className={styles.fieldLabel}>
              Tên / Mã trên file BCC (VD: Hải HR1, TRƯỜNG HR1/2) *
            </label>
            <input
              id="wp-rec-raw"
              data-testid="wp-recruiter-alias-raw-input"
              type="text"
              className={styles.control}
              placeholder="VD: Hải HR1, ANH HR3, Vendor ABC..."
              value={rawAlias}
              onChange={(e) => setRawAlias(e.target.value)}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="wp-rec-mode" className={styles.fieldLabel}>
              Loại đích
            </label>
            <select
              id="wp-rec-mode"
              data-testid="wp-recruiter-alias-mode-select"
              className={styles.control}
              value={mode}
              onChange={(e) =>
                setMode(e.target.value === "SYSTEM_POOL" ? "SYSTEM_POOL" : "RECRUITER")
              }
            >
              <option value="RECRUITER">Người tuyển (Nội bộ / Vendor)</option>
              <option value="SYSTEM_POOL">SYSTEM_POOL (HR/MKT/CTV)</option>
            </select>
          </div>
          <div className={styles.field}>
            <label htmlFor="wp-rec-user" className={styles.fieldLabel}>
              {mode === "RECRUITER"
                ? useDirectory
                  ? `Đích chuẩn ${shortName} / Vendor *`
                  : `Tài khoản ${shortName} *`
                : "Nguồn hệ thống"}
            </label>
            {mode === "RECRUITER" ? (
              useDirectory ? (
                <select
                  id="wp-rec-user"
                  data-testid="wp-recruiter-alias-target-select"
                  className={styles.control}
                  value={targetRecruiterId}
                  onChange={(e) => setTargetRecruiterId(e.target.value)}
                >
                  <option value="">-- Chọn đích Nội bộ hoặc Vendor --</option>
                  {recruiterDirectory.map((opt) => (
                    <option key={opt.recruiter_id} value={opt.recruiter_id}>
                      {opt.provider_type === "vendor" ? "[Vendor] " : `[${shortName}] `}
                      {opt.display_name}
                      {opt.personnel_code ? ` (${opt.personnel_code})` : ""}
                    </option>
                  ))}
                </select>
              ) : (
                <select
                  id="wp-rec-user"
                  data-testid="wp-recruiter-alias-target-select"
                  className={styles.control}
                  value={targetUserId}
                  onChange={(e) => setTargetUserId(e.target.value)}
                >
                  <option value="">-- Chọn nhân sự --</option>
                  {users.map((u) => (
                    <option key={u.app_user_id} value={u.app_user_id}>
                      {u.display_name}
                      {u.employee_code ? ` (${u.employee_code})` : ""}
                    </option>
                  ))}
                </select>
              )
            ) : (
              <div className="flex h-10 items-center rounded-xl border border-border bg-surface-muted px-3 text-xs font-semibold text-muted">
                SYSTEM_POOL
              </div>
            )}
          </div>
          <Button type="submit" variant="primary" loading={busy}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Lưu ánh xạ</span>
          </Button>
        </div>
        {err ? (
          <div className="mt-3">
            <StatusBanner tone="error" role="alert">
              <p className="text-xs">{err}</p>
            </StatusBanner>
          </div>
        ) : null}
      </form>

      <section className={styles.panelCard}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "ALL", label: `Tất cả (${aliases.length})` },
                { id: "INTERNAL", label: `${shortName} nội bộ` },
                { id: "VENDOR", label: "Vendor" },
                { id: "SYSTEM_POOL", label: "SYSTEM_POOL" },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                data-testid={`wp-recruiter-filter-${f.id.toLowerCase()}`}
                aria-pressed={providerFilter === f.id}
                onClick={() => setProviderFilter(f.id)}
                className={`h-8 rounded-lg border px-2.5 text-xs font-medium ${
                  providerFilter === f.id
                    ? "border-primary bg-primary text-white"
                    : "border-border bg-surface text-foreground"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-64">
            <Search
              className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              data-testid="wp-recruiter-alias-search"
              placeholder="Tìm alias, tên nhân sự, Vendor..."
              className="h-8 w-full rounded-lg border border-border bg-surface pl-8 pr-2.5 text-xs"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        {filteredAliases.length === 0 ? (
          <EmptyState
            title="Không tìm thấy ánh xạ phù hợp"
            description="Khai báo bí danh tuyển dụng (Nội bộ/Vendor/SYSTEM_POOL) hoặc điều chỉnh bộ lọc tìm kiếm."
          />
        ) : (
          <DataTableContainer>
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                  <th className="px-3 py-2">Tên / Mã gốc</th>
                  <th className="px-3 py-2">Khóa chuẩn hóa</th>
                  <th className="px-3 py-2">Đích chuẩn (Nội bộ / Vendor)</th>
                  <th className="px-3 py-2">Nguồn</th>
                  <th className="px-3 py-2 text-right">Xóa</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {filteredAliases.map((a) => (
                  <tr key={a.alias_id ?? a.normalized_alias}>
                    <td className="px-3 py-2 font-medium text-foreground">
                      {a.raw_alias}
                    </td>
                    <td className="px-3 py-2 font-mono text-muted">{a.normalized_alias}</td>
                    <td className="px-3 py-2">
                      {a.pool_code === "SYSTEM_POOL" ? (
                        <StatusBadge tone="neutral">SYSTEM_POOL</StatusBadge>
                      ) : (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge
                            tone={a.provider_type === "vendor" ? "warning" : "info"}
                          >
                            {a.provider_type === "vendor" ? "Vendor" : shortName}
                          </StatusBadge>
                          <span className="font-semibold text-[var(--navy)]">
                            {formatRecruiterAliasTargetLabel(a)}
                          </span>
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px] text-muted">
                      {a.alias_source ?? "MANUAL"}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {a.alias_id ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          aria-label={`Xóa ánh xạ ${a.raw_alias}`}
                          onClick={() => void handleDelete(a.alias_id!)}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 6: Immutable Policies
// ---------------------------------------------------------------------------

export function WorkdayPoliciesTab({
  policies,
  projects,
  onReload,
}: {
  policies: readonly WorkdayReconPolicy[];
  projects: readonly WorkdayProjectOption[];
  onReload: () => Promise<void>;
}) {
  const notify = useNotify();
  const [projectId, setProjectId] = useState(projects[0]?.project_id ?? "");
  const [laborType, setLaborType] = useState<WorkdayLaborType>("TEMPORARY");
  const [effectiveFrom, setEffectiveFrom] = useState("2026-10-01");
  const [cutoffStartDay, setCutoffStartDay] = useState("1");
  const [carryoverDays, setCarryoverDays] = useState("0");
  const [dailyRate, setDailyRate] = useState("");
  const [rules, setRules] = useState<WorkdayReconPolicyRule[]>([
    {
      rule_code: "MIN_WORKDAYS_FULL_FEE",
      label: "Đủ công chuẩn tính phí",
      metric: "total_workdays",
      operator: ">=",
      threshold: 22,
      required: true,
    },
  ]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleCreateVersion = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cutoff = Number(cutoffStartDay);
    const carryover = Number(carryoverDays);
    if (!projectId.trim() || !effectiveFrom) {
      setErr("Vui lòng chọn dự án và ngày hiệu lực.");
      return;
    }
    if (!Number.isInteger(cutoff) || cutoff < 1 || cutoff > 28) {
      setErr("Ngày bắt đầu chu kỳ chốt (cutoff_start_day) phải từ 1 đến 28.");
      return;
    }
    if (!Number.isInteger(carryover) || carryover < 0 || carryover > 15) {
      setErr("Số ngày gối đầu từ tháng trước phải từ 0 đến 15.");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const rateNum = dailyRate.trim() ? Number(dailyRate.trim()) : null;
      const res = await fetch("/api/workday-payroll/policies", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          project_id: projectId.trim(),
          labor_type: laborType,
          effective_from: effectiveFrom,
          cutoff_start_day: cutoff,
          carryover_prev_month_days: carryover,
          daily_standard_rate_vnd:
            rateNum !== null && Number.isFinite(rateNum) && rateNum >= 0 ? rateNum : null,
          rules,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErr(json?.message ?? "Không tạo được phiên bản chính sách.");
        return;
      }
      notify.success({ title: "Đã phát hành phiên bản chính sách công mới" });
      await onReload();
    } catch {
      setErr("Mất kết nối khi lưu phiên bản chính sách.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="workday-policies-tab">
      <StatusBanner
        tone="info"
        title="Chính sách đối soát công bất biến theo phiên bản (Immutable Versioning)"
      >
        <p className="text-xs">
          Mọi thay đổi quy tắc chốt công đều tạo phiên bản v1 → v2 mới nhằm giữ nguyên
          tính nhất quán kiểm toán cho các kỳ đã đối soát trước đó.
        </p>
      </StatusBanner>

      <form onSubmit={handleCreateVersion} className={styles.panelCard}>
        <h3 className="mb-3 text-sm font-bold text-[var(--navy)]">
          Phát hành phiên bản Chính sách Dự án mới
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className={styles.field}>
            <label htmlFor="wp-pol-project" className={styles.fieldLabel}>
              Dự án *
            </label>
            <select
              id="wp-pol-project"
              className={styles.control}
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              <option value="">-- Chọn dự án --</option>
              {projects.map((p) => (
                <option key={p.project_id} value={p.project_id}>
                  {p.project_name} ({p.project_id})
                </option>
              ))}
            </select>
          </div>
          <div className={styles.field}>
            <label htmlFor="wp-pol-labor" className={styles.fieldLabel}>
              Loại lao động
            </label>
            <select
              id="wp-pol-labor"
              className={styles.control}
              value={laborType}
              onChange={(e) => setLaborType(e.target.value as WorkdayLaborType)}
            >
              {WORKDAY_LABOR_TYPES.map((lt) => (
                <option key={lt} value={lt}>
                  {WORKDAY_LABOR_TYPE_LABELS[lt]}
                </option>
              ))}
            </select>
          </div>
          <div className={styles.field}>
            <label htmlFor="wp-pol-eff" className={styles.fieldLabel}>
              Ngày hiệu lực *
            </label>
            <input
              id="wp-pol-eff"
              type="date"
              className={styles.control}
              value={effectiveFrom}
              onChange={(e) => setEffectiveFrom(e.target.value)}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="wp-pol-cutoff" className={styles.fieldLabel}>
              Ngày chốt bắt đầu kỳ (1..28)
            </label>
            <input
              id="wp-pol-cutoff"
              type="number"
              min={1}
              max={28}
              className={styles.control}
              value={cutoffStartDay}
              onChange={(e) => setCutoffStartDay(e.target.value)}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="wp-pol-carryover" className={styles.fieldLabel}>
              Số ngày gối đầu tháng trước (0..15)
            </label>
            <input
              id="wp-pol-carryover"
              type="number"
              min={0}
              max={15}
              className={styles.control}
              value={carryoverDays}
              onChange={(e) => setCarryoverDays(e.target.value)}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="wp-pol-rate" className={styles.fieldLabel}>
              Đơn giá chuẩn / ngày (VNĐ, tùy chọn)
            </label>
            <input
              id="wp-pol-rate"
              type="number"
              min={0}
              step={1}
              className={styles.control}
              placeholder="VD: 350000"
              value={dailyRate}
              onChange={(e) => setDailyRate(e.target.value)}
            />
          </div>
        </div>

        {/* Dynamic Rules */}
        <div className="mt-4 space-y-2 rounded-xl border border-border bg-surface-muted p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--navy)]">
              Điều kiện kiểm tra ngưỡng công ({rules.length})
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                setRules((prev) => [
                  ...prev,
                  {
                    rule_code: `RULE_${prev.length + 1}`,
                    label: `Ngưỡng #${prev.length + 1}`,
                    metric: "total_workdays",
                    operator: ">=",
                    threshold: 15,
                  },
                ])
              }
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Thêm điều kiện</span>
            </Button>
          </div>
          {rules.map((rule, idx) => (
            <div
              key={`${rule.rule_code}-${idx}`}
              className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-surface p-2 sm:grid-cols-[minmax(0,1fr)_10rem_5.5rem_7rem_auto] sm:items-center"
            >
              <input
                type="text"
                className={styles.control}
                placeholder="Tên quy tắc"
                value={rule.label}
                onChange={(e) =>
                  setRules((prev) =>
                    prev.map((r, i) => (i === idx ? { ...r, label: e.target.value } : r)),
                  )
                }
              />
              <select
                className={styles.control}
                value={rule.metric}
                onChange={(e) =>
                  setRules((prev) =>
                    prev.map((r, i) =>
                      i === idx
                        ? { ...r, metric: e.target.value as WorkdayPolicyMetricKey }
                        : r,
                    ),
                  )
                }
              >
                {METRIC_KEYS.map((mk) => (
                  <option key={mk} value={mk}>
                    {WORKDAY_POLICY_METRIC_LABELS[mk]}
                  </option>
                ))}
              </select>
              <select
                className={styles.control}
                value={rule.operator}
                onChange={(e) =>
                  setRules((prev) =>
                    prev.map((r, i) =>
                      i === idx
                        ? { ...r, operator: e.target.value as WorkdayPolicyOperator }
                        : r,
                    ),
                  )
                }
              >
                {WORKDAY_POLICY_OPERATORS.map((op) => (
                  <option key={op} value={op}>
                    {op}
                  </option>
                ))}
              </select>
              <input
                type="number"
                step="0.5"
                className={styles.control}
                value={rule.threshold}
                onChange={(e) =>
                  setRules((prev) =>
                    prev.map((r, i) =>
                      i === idx ? { ...r, threshold: Number(e.target.value) || 0 } : r,
                    ),
                  )
                }
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="Xóa điều kiện"
                onClick={() => setRules((prev) => prev.filter((_, i) => i !== idx))}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          ))}
        </div>

        {err ? (
          <div className="mt-3">
            <StatusBanner tone="error" role="alert">
              <p className="text-xs">{err}</p>
            </StatusBanner>
          </div>
        ) : null}

        <div className="mt-3 flex justify-end">
          <Button type="submit" variant="primary" loading={busy}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Tạo phiên bản chính sách mới</span>
          </Button>
        </div>
      </form>

      <section className={styles.panelCard}>
        {policies.length === 0 ? (
          <EmptyState
            title="Chưa có chính sách đối soát"
            description="Phát hành phiên bản chính sách đầu tiên theo dự án và loại lao động."
          />
        ) : (
          <DataTableContainer>
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                  <th className="px-3 py-2">Dự án</th>
                  <th className="px-3 py-2">Hình thức</th>
                  <th className="px-3 py-2">Phiên bản</th>
                  <th className="px-3 py-2">Chốt / Gối đầu</th>
                  <th className="px-3 py-2">Đơn giá chuẩn</th>
                  <th className="px-3 py-2">Quy tắc ngưỡng</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {policies.map((pol) => (
                  <tr key={pol.policy_id}>
                    <td className="px-3 py-2 font-semibold text-[var(--navy)]">
                      {pol.project_id}
                    </td>
                    <td className="px-3 py-2">
                      {WORKDAY_LABOR_TYPE_LABELS[pol.labor_type as WorkdayLaborType] ??
                        pol.labor_type}
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge tone="primary">v{pol.version}</StatusBadge>
                      <div className="mt-0.5 text-[11px] text-muted">
                        Từ {formatVnDate(pol.effective_from)}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      Ngày {pol.cutoff_start_day} · Gối {pol.carryover_prev_month_days} ngày
                    </td>
                    <td className="px-3 py-2 font-mono">
                      {formatVndCompact(pol.daily_standard_rate_vnd)}
                    </td>
                    <td className="px-3 py-2">
                      {pol.rules.length === 0 ? (
                        <span className="text-muted">Không có quy tắc phụ</span>
                      ) : (
                        <ul className="space-y-0.5">
                          {pol.rules.map((r) => (
                            <li key={r.rule_code}>
                              {r.label}: {WORKDAY_POLICY_METRIC_LABELS[r.metric] ?? r.metric}{" "}
                              <strong>
                                {r.operator} {r.threshold}
                              </strong>
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>
        )}
      </section>
    </div>
  );
}

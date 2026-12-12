"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { Calendar, Lock, LockOpen, Pencil, Plus, Trash2 } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { VnDateField } from "@/components/ui/vn-date-field";
import type {
  FinanceAccountingPeriod,
  FinancePartnerSafeAccountingPeriod,
} from "@/lib/vendor-finance/vendor-finance-contract";
import {
  buildAccountingPeriodsUrl,
  buildCloseAccountingPeriodRequest,
  buildCloseAccountingPeriodUrl,
  buildCreateAccountingPeriodRequest,
  buildCreateAccountingPeriodUrl,
  buildDeleteAccountingPeriodRequest,
  buildDeleteAccountingPeriodUrl,
  buildReopenAccountingPeriodRequest,
  buildReopenAccountingPeriodUrl,
  buildUpdateAccountingPeriodRequest,
  buildUpdateAccountingPeriodUrl,
  classifyVendorFinanceError,
  createClientIdempotencyKey,
  formatVietnamDateLabel,
  parseAccountingPeriodDeleteEnvelope,
  parseAccountingPeriodMutationEnvelope,
  parseAccountingPeriodsEnvelope,
} from "@/lib/vendor-finance/ui-model";

export type FinancePeriodFilterSelection =
  | { mode: "all" }
  | { mode: "month"; month: string }
  | { mode: "period"; period_id: string }
  | { mode: "custom"; from_date: string; to_date: string };

export function resolveCurrentMonthRangeFromIso(isoDate: string): {
  month: string;
  start_date: string;
  end_date: string;
} {
  const safe = /^\d{4}-\d{2}-\d{2}$/.test(isoDate)
    ? isoDate
    : new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date());
  const year = Number(safe.slice(0, 4));
  const monthNum = Number(safe.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
  const month = safe.slice(0, 7);
  return {
    month,
    start_date: `${month}-01`,
    end_date: `${month}-${String(lastDay).padStart(2, "0")}`,
  };
}

const PERIOD_FILTER_CONTROL_CLASS =
  "block w-full min-w-0 max-w-full min-h-10 rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40";

export function FinancePeriodFilterControls({
  periods,
  selection,
  todayIso,
  allowAllOption = false,
  allowMonthOption = true,
  compact = false,
  onChange,
}: {
  periods: readonly FinancePartnerSafeAccountingPeriod[];
  selection: FinancePeriodFilterSelection;
  todayIso: string;
  allowAllOption?: boolean;
  allowMonthOption?: boolean;
  compact?: boolean;
  onChange: (next: FinancePeriodFilterSelection) => void;
}) {
  const currentMonth = resolveCurrentMonthRangeFromIso(todayIso);
  const selectValue =
    selection.mode === "period"
      ? `period:${selection.period_id}`
      : selection.mode === "custom"
        ? "custom"
        : selection.mode === "all"
          ? "all"
          : "month";

  const handleModeChange = (raw: string) => {
    if (raw === "all") {
      onChange({ mode: "all" });
      return;
    }
    if (raw === "month") {
      onChange({ mode: "month", month: currentMonth.month });
      return;
    }
    if (raw === "custom") {
      onChange({
        mode: "custom",
        from_date:
          selection.mode === "custom" ? selection.from_date : currentMonth.start_date,
        to_date: selection.mode === "custom" ? selection.to_date : currentMonth.end_date,
      });
      return;
    }
    if (raw.startsWith("period:")) {
      const pid = raw.slice("period:".length);
      if (pid) {
        onChange({ mode: "period", period_id: pid });
      }
    }
  };

  return (
    <div
      className="grid w-full min-w-0 max-w-full grid-cols-1 gap-2 sm:flex sm:w-auto sm:flex-row sm:flex-wrap sm:items-end"
      data-testid="vfin-period-filter-controls"
    >
      <div className="flex min-w-0 max-w-full flex-col gap-1">
        <label className="text-xs font-medium text-muted">Kỳ công nợ</label>
        <select
          aria-label="Kỳ công nợ"
          data-testid="vfin-period-select"
          value={selectValue}
          onChange={(e) => handleModeChange(e.target.value)}
          className={`${PERIOD_FILTER_CONTROL_CLASS} sm:w-auto`}
        >
          {allowAllOption ? <option value="all">Toàn thời gian</option> : null}
          {allowMonthOption ? <option value="month">Theo tháng</option> : null}
          {periods.map((p) => (
            <option key={p.period_id} value={`period:${p.period_id}`}>
              {p.label} ({formatVietnamDateLabel(p.start_date)} – {formatVietnamDateLabel(p.end_date)}) · {p.status === "CLOSED" ? "Đã khóa" : "Đang mở"}
            </option>
          ))}
          <option value="custom">Tùy chọn khoảng ngày</option>
        </select>
      </div>

      {allowMonthOption && selection.mode === "month" ? (
        <div className="flex min-w-0 max-w-full flex-col gap-1">
          <label className="text-xs font-medium text-muted">Tháng đối chiếu</label>
          <input
            type="month"
            aria-label="Tháng đối chiếu"
            data-testid="vfin-period-month-input"
            value={selection.month}
            onChange={(e) => {
              if (e.target.value) {
                onChange({ mode: "month", month: e.target.value });
              }
            }}
            className={`${PERIOD_FILTER_CONTROL_CLASS} font-mono sm:w-auto`}
          />
        </div>
      ) : null}

      {selection.mode === "custom" ? (
        <div
          className={`grid min-w-0 max-w-full grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-end ${compact ? "" : ""}`}
        >
          <div className="flex min-w-0 max-w-full flex-col gap-1">
            <label className="text-xs font-medium text-muted">Từ ngày</label>
            <VnDateField
              aria-label="Từ ngày"
              data-testid="vfin-period-from-date-input"
              value={selection.from_date}
              onChange={(iso) =>
                onChange({
                  mode: "custom",
                  from_date: iso,
                  to_date: selection.to_date,
                })
              }
              className={`${PERIOD_FILTER_CONTROL_CLASS} font-mono`}
            />
          </div>
          <div className="flex min-w-0 max-w-full flex-col gap-1">
            <label className="text-xs font-medium text-muted">Đến ngày</label>
            <VnDateField
              aria-label="Đến ngày"
              data-testid="vfin-period-to-date-input"
              value={selection.to_date}
              onChange={(iso) =>
                onChange({
                  mode: "custom",
                  from_date: selection.from_date,
                  to_date: iso,
                })
              }
              className={`${PERIOD_FILTER_CONTROL_CLASS} font-mono`}
            />
          </div>
        </div>
      ) : null}

      <div className="flex min-h-10 w-full items-center sm:w-auto">
        <Button
          type="button"
          variant={
            selection.mode === "month" && selection.month === currentMonth.month
              ? "primary"
              : "secondary"
          }
          size="sm"
          data-testid="vfin-period-current-month-btn"
          className="w-full sm:w-auto shrink-0"
          onClick={() =>
            allowMonthOption
              ? onChange({ mode: "month", month: currentMonth.month })
              : onChange({
                  mode: "custom",
                  from_date: currentMonth.start_date,
                  to_date: currentMonth.end_date,
                })
          }
        >
          <Calendar className="h-3.5 w-3.5" aria-hidden />
          Tháng hiện tại
        </Button>
      </div>
    </div>
  );
}

export function FinanceAccountingPeriodManagerDialog({
  open,
  onOpenChange,
  defaultToday,
  onPeriodsChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultToday: string;
  onPeriodsChanged: () => void;
}) {
  const descriptionId = useId();
  const notify = useNotify();
  const currentMonth = resolveCurrentMonthRangeFromIso(defaultToday);

  const [periods, setPeriods] = useState<FinanceAccountingPeriod[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [label, setLabel] = useState(`Kỳ ${currentMonth.month.slice(5, 7)}/${currentMonth.month.slice(0, 4)}`);
  const [labelManuallyEdited, setLabelManuallyEdited] = useState(false);
  const [startDate, setStartDate] = useState(currentMonth.start_date);
  const [endDate, setEndDate] = useState(currentMonth.end_date);
  const [createKey, setCreateKey] = useState(() => createClientIdempotencyKey());
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [pendingAction, setPendingAction] = useState<{
    mode: "close" | "reopen" | "delete";
    period: FinanceAccountingPeriod;
    reason: string;
    idempotencyKey: string;
  } | null>(null);
  const [editingPeriod, setEditingPeriod] = useState<{
    period: FinanceAccountingPeriod;
    label: string;
    startDate: string;
    endDate: string;
    reason: string;
    idempotencyKey: string;
  } | null>(null);
  const [mutatingPeriodId, setMutatingPeriodId] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const controller = new AbortController();

    async function loadPeriods() {
      await Promise.resolve();
      if (cancelled) return;
      setLoading(true);
      setLoadError(null);
      try {
        const res = await fetch(buildAccountingPeriodsUrl(), {
          method: "GET",
          signal: controller.signal,
          cache: "no-store",
        });
        const json: unknown = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok) {
          setLoadError(classifyVendorFinanceError(json, res.status).message);
          setLoading(false);
          return;
        }
        const parsed = parseAccountingPeriodsEnvelope(json);
        if (!parsed) {
          setLoadError("Phản hồi danh sách kỳ công nợ không hợp lệ.");
          setLoading(false);
          return;
        }
        const fullPeriods = parsed.periods.filter(
          (p): p is FinanceAccountingPeriod => "version" in p,
        );
        setPeriods(fullPeriods);
        setLoading(false);
      } catch (err) {
        if (cancelled || (err instanceof DOMException && err.name === "AbortError")) {
          return;
        }
        setLoadError("Không thể tải danh sách kỳ công nợ.");
        setLoading(false);
      }
    }

    void loadPeriods();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [open, reloadNonce]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setActionError(null);
    const built = buildCreateAccountingPeriodRequest({
      label,
      start_date: startDate,
      end_date: endDate,
      idempotency_key: createKey,
    });
    if (!built.ok) {
      setActionError(built.message);
      return;
    }

    setCreating(true);
    try {
      const res = await fetch(buildCreateAccountingPeriodUrl(), {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        if (classified.shouldRotateIdempotencyKey) {
          setCreateKey(createClientIdempotencyKey());
        }
        setActionError(classified.message);
        setCreating(false);
        return;
      }
      const parsed = parseAccountingPeriodMutationEnvelope(json);
      if (!parsed) {
        setActionError("Phản hồi tạo kỳ công nợ không hợp lệ.");
        setCreating(false);
        return;
      }
      setCreating(false);
      setCreateKey(createClientIdempotencyKey());
      notify.success({
        title: `Đã tạo kỳ ${parsed.period.label}`,
        description: `${parsed.period.period_code} (${formatVietnamDateLabel(parsed.period.start_date)} – ${formatVietnamDateLabel(parsed.period.end_date)})`,
      });
      setReloadNonce((n) => n + 1);
      onPeriodsChanged();
    } catch {
      setActionError("Mất kết nối mạng khi tạo kỳ công nợ.");
      setCreating(false);
    }
  };

  const handleConfirmPeriodStateChange = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!pendingAction) return;
    setActionError(null);

    const { mode, period, reason, idempotencyKey } = pendingAction;
    if (mode === "delete") {
      const built = buildDeleteAccountingPeriodRequest({
        expected_version: period.version,
        reason,
        idempotency_key: idempotencyKey,
      });
      if (!built.ok) {
        setActionError(built.message);
        return;
      }
      setMutatingPeriodId(period.period_id);
      try {
        const res = await fetch(buildDeleteAccountingPeriodUrl(period.period_id), {
          method: "POST",
          headers: built.request.headers,
          body: JSON.stringify(built.request.body),
        });
        const json: unknown = await res.json().catch(() => null);
        if (!res.ok) {
          const classified = classifyVendorFinanceError(json, res.status);
          if (classified.shouldRotateIdempotencyKey) {
            setPendingAction((cur) =>
              cur ? { ...cur, idempotencyKey: createClientIdempotencyKey() } : null,
            );
          }
          setActionError(classified.message);
          setMutatingPeriodId(null);
          return;
        }
        const parsed = parseAccountingPeriodDeleteEnvelope(json);
        if (!parsed) {
          setActionError("Phản hồi xóa kỳ công nợ không hợp lệ.");
          setMutatingPeriodId(null);
          return;
        }
        setMutatingPeriodId(null);
        setPendingAction(null);
        notify.success({
          title: `Đã xóa kỳ rỗng ${parsed.deleted_label}`,
          description: `Mã kỳ hệ thống đã thu hồi: ${parsed.deleted_period_code}`,
        });
        setReloadNonce((n) => n + 1);
        onPeriodsChanged();
      } catch {
        setActionError("Mất kết nối mạng khi xóa kỳ công nợ.");
        setMutatingPeriodId(null);
      }
      return;
    }

    const built =
      mode === "close"
        ? buildCloseAccountingPeriodRequest({
            expected_version: period.version,
            reason,
            idempotency_key: idempotencyKey,
          })
        : buildReopenAccountingPeriodRequest({
            expected_version: period.version,
            reason,
            idempotency_key: idempotencyKey,
          });
    if (!built.ok) {
      setActionError(built.message);
      return;
    }

    setMutatingPeriodId(period.period_id);
    try {
      const url =
        mode === "close"
          ? buildCloseAccountingPeriodUrl(period.period_id)
          : buildReopenAccountingPeriodUrl(period.period_id);
      const res = await fetch(url, {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        if (classified.shouldRotateIdempotencyKey) {
          setPendingAction((cur) =>
            cur ? { ...cur, idempotencyKey: createClientIdempotencyKey() } : null,
          );
        }
        setActionError(classified.message);
        setMutatingPeriodId(null);
        return;
      }
      const parsed = parseAccountingPeriodMutationEnvelope(json);
      if (!parsed) {
        setActionError("Phản hồi cập nhật trạng thái kỳ công nợ không hợp lệ.");
        setMutatingPeriodId(null);
        return;
      }
      setMutatingPeriodId(null);
      setPendingAction(null);
      notify.success({
        title:
          mode === "close"
            ? `Đã khóa sổ kỳ ${parsed.period.label}`
            : `Đã mở lại kỳ ${parsed.period.label}`,
      });
      setReloadNonce((n) => n + 1);
      onPeriodsChanged();
    } catch {
      setActionError("Mất kết nối mạng khi cập nhật trạng thái kỳ công nợ.");
      setMutatingPeriodId(null);
    }
  };

  const handleConfirmPeriodEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingPeriod) return;
    setActionError(null);

    const { period, label: editLabel, startDate: editStart, endDate: editEnd, reason, idempotencyKey } =
      editingPeriod;
    const built = buildUpdateAccountingPeriodRequest({
      expected_version: period.version,
      label: editLabel,
      start_date: editStart,
      end_date: editEnd,
      reason,
      idempotency_key: idempotencyKey,
    });
    if (!built.ok) {
      setActionError(built.message);
      return;
    }

    setMutatingPeriodId(period.period_id);
    try {
      const res = await fetch(buildUpdateAccountingPeriodUrl(period.period_id), {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        if (classified.shouldRotateIdempotencyKey) {
          setEditingPeriod((cur) =>
            cur ? { ...cur, idempotencyKey: createClientIdempotencyKey() } : null,
          );
        }
        setActionError(classified.message);
        setMutatingPeriodId(null);
        return;
      }
      const parsed = parseAccountingPeriodMutationEnvelope(json);
      if (!parsed) {
        setActionError("Phản hồi cập nhật kỳ công nợ không hợp lệ.");
        setMutatingPeriodId(null);
        return;
      }
      setMutatingPeriodId(null);
      setEditingPeriod(null);
      notify.success({
        title: `Đã cập nhật kỳ ${parsed.period.label}`,
        description: `${parsed.period.period_code} (${formatVietnamDateLabel(parsed.period.start_date)} – ${formatVietnamDateLabel(parsed.period.end_date)})`,
      });
      setReloadNonce((n) => n + 1);
      onPeriodsChanged();
    } catch {
      setActionError("Mất kết nối mạng khi cập nhật kỳ công nợ.");
      setMutatingPeriodId(null);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (creating || mutatingPeriodId) return;
        if (!next) {
          setPendingAction(null);
          setEditingPeriod(null);
          setActionError(null);
        }
        onOpenChange(next);
      }}
      closeDisabled={creating || mutatingPeriodId !== null}
      title="Quản lý kỳ công nợ toàn hệ thống"
      description="Chỉ Quản trị viên toàn quyền (Full Admin) mới được tạo, chỉnh sửa, xóa kỳ rỗng, khóa sổ hoặc mở lại kỳ công nợ. Mỗi khoảng ngày chỉ thuộc 1 kỳ duy nhất (có thể chia 1 tháng thành nhiều kỳ nối tiếp không chồng lấn)."
      descriptionId={descriptionId}
      dataTestId="vfin-period-manager-dialog"
    >
      <div className="space-y-4">
        {actionError ? (
          <Alert tone="error" role="alert" title="Thao tác kỳ công nợ chưa thành công">
            <p>{actionError}</p>
          </Alert>
        ) : null}

        <form
          onSubmit={(e) => void handleCreate(e)}
          className="space-y-3 rounded-xl border border-border bg-surface-muted/40 p-3.5"
          noValidate
        >
          <p className="text-sm font-semibold text-foreground">Tạo kỳ công nợ mới</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-muted">Tên hiển thị *</label>
              <input
                type="text"
                data-testid="vfin-period-create-label"
                value={label}
                disabled={creating}
                onChange={(e) => {
                  setLabel(e.target.value);
                  setLabelManuallyEdited(true);
                  setActionError(null);
                  setCreateKey(createClientIdempotencyKey());
                }}
                placeholder="Kỳ 12/2026"
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm text-foreground"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-muted">Từ ngày *</label>
              <VnDateField
                data-testid="vfin-period-create-start"
                value={startDate}
                required
                disabled={creating}
                onChange={(iso) => {
                  setStartDate(iso);
                  if (!labelManuallyEdited && /^\d{4}-\d{2}-\d{2}$/.test(iso)) {
                    setLabel(`Kỳ ${iso.slice(5, 7)}/${iso.slice(0, 4)}`);
                  }
                  setActionError(null);
                  setCreateKey(createClientIdempotencyKey());
                }}
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 font-mono text-sm text-foreground"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-muted">Đến ngày *</label>
              <VnDateField
                data-testid="vfin-period-create-end"
                value={endDate}
                required
                disabled={creating}
                onChange={(iso) => {
                  setEndDate(iso);
                  setActionError(null);
                  setCreateKey(createClientIdempotencyKey());
                }}
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 font-mono text-sm text-foreground"
              />
            </div>
          </div>
          <p className="text-[11px] text-muted">
            Mã kỳ được hệ thống tự động sinh thống nhất theo tháng của Từ ngày (ví dụ{" "}
            <span className="font-mono">2026-12</span> hoặc{" "}
            <span className="font-mono">2026-12-2</span> nếu chia tháng thành nhiều kỳ không trùng ngày).
          </p>
          <div className="flex justify-end">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={creating}
              disabled={creating}
              data-testid="vfin-period-create-submit"
            >
              <Plus className="h-4 w-4" aria-hidden />
              Tạo kỳ công nợ
            </Button>
          </div>
        </form>

        {editingPeriod ? (
          <form
            onSubmit={(e) => void handleConfirmPeriodEdit(e)}
            className="space-y-3 rounded-xl border border-primary/40 bg-primary/5 p-3.5"
            data-testid="vfin-period-edit-form"
            noValidate
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-foreground">
                Sửa kỳ công nợ ({editingPeriod.period.label})
              </p>
              <span className="font-mono text-xs text-muted">
                Mã hệ thống: {editingPeriod.period.period_code} ·{" "}
                {editingPeriod.period.entry_count ?? 0} bút toán
              </span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-muted">Tên hiển thị *</label>
                <input
                  type="text"
                  data-testid="vfin-period-edit-label"
                  value={editingPeriod.label}
                  disabled={mutatingPeriodId !== null}
                  onChange={(e) =>
                    setEditingPeriod((cur) =>
                      cur
                        ? {
                            ...cur,
                            label: e.target.value,
                            idempotencyKey: createClientIdempotencyKey(),
                          }
                        : null,
                    )
                  }
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm text-foreground"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-muted">Từ ngày *</label>
                <VnDateField
                  data-testid="vfin-period-edit-start"
                  value={editingPeriod.startDate}
                  required
                  disabled={
                    mutatingPeriodId !== null || (editingPeriod.period.entry_count ?? 0) > 0
                  }
                  onChange={(iso) =>
                    setEditingPeriod((cur) =>
                      cur
                        ? {
                            ...cur,
                            startDate: iso,
                            idempotencyKey: createClientIdempotencyKey(),
                          }
                        : null,
                    )
                  }
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 font-mono text-sm text-foreground"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-muted">Đến ngày *</label>
                <VnDateField
                  data-testid="vfin-period-edit-end"
                  value={editingPeriod.endDate}
                  required
                  disabled={
                    mutatingPeriodId !== null || (editingPeriod.period.entry_count ?? 0) > 0
                  }
                  onChange={(iso) =>
                    setEditingPeriod((cur) =>
                      cur
                        ? {
                            ...cur,
                            endDate: iso,
                            idempotencyKey: createClientIdempotencyKey(),
                          }
                        : null,
                    )
                  }
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 font-mono text-sm text-foreground"
                />
              </div>
            </div>
            {(editingPeriod.period.entry_count ?? 0) > 0 ? (
              <p className="text-[11px] text-amber-700 dark:text-amber-300">
                Kỳ đã có {editingPeriod.period.entry_count} bút toán gắn vào nên khóa đổi Từ ngày / Đến ngày; vẫn sửa được Tên hiển thị.
              </p>
            ) : (
              <p className="text-[11px] text-muted">
                Mã kỳ do hệ thống giữ cố định thống nhất (không sửa tay). Nếu đổi Từ ngày sang tháng khác khi kỳ chưa có bút toán, hệ thống tự cập nhật Mã kỳ tương ứng.
              </p>
            )}
            <div className="space-y-1">
              <label className="block text-xs font-medium text-muted">
                Lý do chỉnh sửa (không bắt buộc)
              </label>
              <input
                type="text"
                data-testid="vfin-period-edit-reason"
                value={editingPeriod.reason}
                disabled={mutatingPeriodId !== null}
                onChange={(e) =>
                  setEditingPeriod((cur) =>
                    cur
                      ? {
                          ...cur,
                          reason: e.target.value,
                          idempotencyKey: createClientIdempotencyKey(),
                        }
                      : null,
                  )
                }
                placeholder="Ví dụ: Điều chỉnh tên kỳ hoặc tách nửa đầu tháng…"
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={mutatingPeriodId !== null}
                onClick={() => setEditingPeriod(null)}
              >
                Hủy
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={mutatingPeriodId !== null}
                disabled={mutatingPeriodId !== null}
                data-testid="vfin-period-edit-submit-btn"
              >
                Lưu thay đổi
              </Button>
            </div>
          </form>
        ) : null}

        {pendingAction ? (
          <form
            onSubmit={(e) => void handleConfirmPeriodStateChange(e)}
            className="space-y-3 rounded-xl border border-amber-300 bg-amber-50/60 p-3.5 dark:border-amber-800/60 dark:bg-amber-950/30"
            data-testid={
              pendingAction.mode === "delete"
                ? "vfin-period-delete-confirm-form"
                : "vfin-period-state-confirm-form"
            }
          >
            <p className="text-sm font-semibold text-foreground">
              {pendingAction.mode === "close"
                ? `Xác nhận khóa sổ kỳ ${pendingAction.period.label}`
                : pendingAction.mode === "delete"
                  ? `Xác nhận xóa kỳ rỗng ${pendingAction.period.label} (chưa có bút toán)`
                  : `Xác nhận mở lại kỳ ${pendingAction.period.label}`}
            </p>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-foreground">
                {pendingAction.mode === "close"
                  ? "Lý do khóa kỳ (không bắt buộc)"
                  : pendingAction.mode === "delete"
                    ? "Lý do xóa kỳ (không bắt buộc)"
                    : "Lý do mở lại kỳ (bắt buộc) *"}
              </label>
              <input
                type="text"
                data-testid="vfin-period-state-reason-input"
                value={pendingAction.reason}
                disabled={mutatingPeriodId !== null}
                onChange={(e) =>
                  setPendingAction((cur) =>
                    cur ? { ...cur, reason: e.target.value } : null,
                  )
                }
                placeholder={
                  pendingAction.mode === "close"
                    ? "Ví dụ: Chốt công nợ cuối tháng"
                    : pendingAction.mode === "delete"
                      ? "Ví dụ: Tạo nhầm khoảng ngày trước khi hạch toán"
                      : "Ghi rõ lý do mở lại kỳ để hạch toán bổ sung…"
                }
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={mutatingPeriodId !== null}
                onClick={() => setPendingAction(null)}
              >
                Hủy
              </Button>
              <Button
                type="submit"
                variant={
                  pendingAction.mode === "close" || pendingAction.mode === "delete"
                    ? "danger"
                    : "primary"
                }
                size="sm"
                loading={mutatingPeriodId !== null}
                disabled={mutatingPeriodId !== null}
                data-testid="vfin-period-state-submit-btn"
              >
                {pendingAction.mode === "close"
                  ? "Xác nhận khóa kỳ"
                  : pendingAction.mode === "delete"
                    ? "Xác nhận xóa kỳ"
                    : "Xác nhận mở lại kỳ"}
              </Button>
            </div>
          </form>
        ) : null}

        {loading ? (
          <p className="py-4 text-center text-sm text-muted">Đang tải danh sách kỳ công nợ…</p>
        ) : loadError ? (
          <Alert tone="error" title="Không tải được kỳ công nợ">
            <p>{loadError}</p>
          </Alert>
        ) : periods.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted">
            Chưa có kỳ công nợ nào được thiết lập.
          </p>
        ) : (
          <div className="max-h-72 overflow-y-auto rounded-xl border border-border">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 border-b border-border bg-surface-muted text-muted">
                <tr>
                  <th className="px-3 py-2 font-semibold">Tên kỳ & thông tin</th>
                  <th className="px-3 py-2 font-semibold">Khoảng ngày</th>
                  <th className="px-3 py-2 font-semibold">Trạng thái</th>
                  <th className="px-3 py-2 font-semibold text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border bg-surface">
                {periods.map((p) => {
                  const entryCount = p.entry_count ?? 0;
                  return (
                    <tr key={p.period_id}>
                      <td className="px-3 py-2">
                        <div className="font-semibold text-foreground">{p.label}</div>
                        <div className="text-[11px] text-muted">
                          <span className="font-mono">Mã: {p.period_code}</span> · {entryCount} bút toán
                        </div>
                        {p.status === "CLOSED" && p.close_reason ? (
                          <div className="mt-0.5 text-[11px] text-muted">
                            Lý do khóa: {p.close_reason}
                          </div>
                        ) : p.status === "OPEN" && p.reopen_reason ? (
                          <div className="mt-0.5 text-[11px] text-muted">
                            Lý do mở lại: {p.reopen_reason}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 font-mono text-foreground">
                        {formatVietnamDateLabel(p.start_date)} – {formatVietnamDateLabel(p.end_date)}
                      </td>
                      <td className="px-3 py-2">
                        <StatusBadge tone={p.status === "CLOSED" ? "warning" : "success"}>
                          {p.status === "CLOSED" ? "Đã khóa" : "Đang mở"}
                        </StatusBadge>
                      </td>
                      <td className="px-3 py-2 text-right">
                        {p.status === "OPEN" ? (
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={mutatingPeriodId !== null}
                              data-testid={`vfin-period-edit-${p.period_code}`}
                              onClick={() => {
                                setActionError(null);
                                setPendingAction(null);
                                setEditingPeriod({
                                  period: p,
                                  label: p.label,
                                  startDate: p.start_date,
                                  endDate: p.end_date,
                                  reason: "",
                                  idempotencyKey: createClientIdempotencyKey(),
                                });
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden />
                              Sửa
                            </Button>
                            {entryCount === 0 ? (
                              <Button
                                type="button"
                                variant="danger"
                                size="sm"
                                disabled={mutatingPeriodId !== null}
                                data-testid={`vfin-period-delete-${p.period_code}`}
                                onClick={() => {
                                  setActionError(null);
                                  setEditingPeriod(null);
                                  setPendingAction({
                                    mode: "delete",
                                    period: p,
                                    reason: "",
                                    idempotencyKey: createClientIdempotencyKey(),
                                  });
                                }}
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden />
                                Xóa
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={mutatingPeriodId !== null}
                              data-testid={`vfin-period-close-${p.period_code}`}
                              onClick={() => {
                                setActionError(null);
                                setEditingPeriod(null);
                                setPendingAction({
                                  mode: "close",
                                  period: p,
                                  reason: "",
                                  idempotencyKey: createClientIdempotencyKey(),
                                });
                              }}
                            >
                              <Lock className="h-3.5 w-3.5" aria-hidden />
                              Khóa kỳ
                            </Button>
                          </div>
                        ) : (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={mutatingPeriodId !== null}
                            data-testid={`vfin-period-reopen-${p.period_code}`}
                            onClick={() => {
                              setActionError(null);
                              setEditingPeriod(null);
                              setPendingAction({
                                mode: "reopen",
                                period: p,
                                reason: "",
                                idempotencyKey: createClientIdempotencyKey(),
                              });
                            }}
                          >
                            <LockOpen className="h-3.5 w-3.5" aria-hidden />
                            Mở lại kỳ
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </FormDialog>
  );
}

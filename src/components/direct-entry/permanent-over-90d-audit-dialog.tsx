"use client";

import { useCallback, useEffect, useId, useMemo, useState, type RefObject } from "react";
import { Dialog } from "radix-ui";

import { WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT } from "@/components/app-shell/transfer-notifications-control";
import { buttonClasses } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import { VnDateField } from "@/components/ui/vn-date-field";
import { hcmTodayDate } from "@/lib/direct-entry/change-request-proposal-builders";
import { formatVnDate } from "@/lib/vn-date-format";

const API_URL = "/api/direct-entry/workers/permanent-over-90d";
const DEFAULT_REASON =
  "Hết hạn hưởng hoa hồng — NLĐ Chính thức làm việc liên tục quá 90 ngày";

export type PermanentOver90dCandidateRow = {
  entry_id: string;
  entry_version: number;
  employee_code: string;
  full_name: string;
  project_id: string;
  project_name: string;
  recruiter_name: string;
  first_work_date: string | null;
  continuous_on_since: string;
  continuous_days: number;
  had_prior_off: boolean;
};

type AuditListPayload = {
  evaluation_date: string;
  min_days: number;
  scope: "all" | "managed" | "team";
  total_count: number;
  items: PermanentOver90dCandidateRow[];
};

type PermanentOver90dAuditDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  openerRef: RefObject<HTMLElement | null>;
  onCompleted: () => Promise<void> | void;
};

const buttonClass = buttonClasses({ variant: "secondary", size: "sm" });
const primaryClass = buttonClasses({ variant: "primary", size: "sm" });
const inputClass =
  "w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60";

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .trim();
}

function errorMessageFromResponse(status: number, code?: string): string {
  if (status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (status === 403 || code === "PERMANENT_OVER_90D_DENIED") {
    return "Bạn không có quyền rà soát và chuyển trạng thái NLĐ Chính thức > 90 ngày.";
  }
  if (code === "PRIVILEGED_EDIT_STATE_LOCKED") {
    return "Hồ sơ đang trong trạng thái khóa duyệt, không thể cập nhật.";
  }
  if (code === "PERMANENT_OVER_90D_NOT_ELIGIBLE") {
    return "NLĐ không còn đủ điều kiện Chính thức làm liên tục > 90 ngày (có thể đã chuyển OFF).";
  }
  if (code === "INTAKE_PENDING_CANNOT_OFFBOARD") {
    return "Hồ sơ đang chờ xác nhận tiếp nhận, chưa thể chuyển OFF.";
  }
  if (code === "VERSION_CONFLICT") {
    return "Hồ sơ vừa được người khác cập nhật. Hãy bấm Rà soát lại.";
  }
  if (code === "PERMANENT_OVER_90D_INPUT_INVALID") {
    return "Ngày hiệu lực hoặc lý do không hợp lệ (ngày hiệu lực phải từ ngày bắt đầu ON liên tục đến hôm nay).";
  }
  return "Không thể xử lý yêu cầu lúc này. Vui lòng thử lại.";
}

export function PermanentOver90dAuditDialog({
  open,
  onOpenChange,
  openerRef,
  onCompleted,
}: PermanentOver90dAuditDialogProps) {
  const notify = useNotify();
  const today = hcmTodayDate();
  const effectiveDateId = useId();
  const reasonId = useId();
  const suppressCrmId = useId();
  const projectFilterId = useId();
  const searchId = useId();

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [data, setData] = useState<AuditListPayload | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [projectFilter, setProjectFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [effectiveDate, setEffectiveDate] = useState(today);
  const [effectiveDateValid, setEffectiveDateValid] = useState(true);
  const [reason, setReason] = useState(DEFAULT_REASON);
  const [suppressCrm, setSuppressCrm] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [runFailures, setRunFailures] = useState<Array<{ label: string; reason: string }>>([]);

  const fetchCandidates = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setRunFailures([]);
    try {
      const response = await fetch(API_URL, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => null)) as
        | ({ ok: true } & AuditListPayload)
        | { ok: false; code?: string }
        | null;
      if (!response.ok || !payload || payload.ok !== true) {
        const code = payload && !payload.ok ? payload.code : undefined;
        setLoadError(errorMessageFromResponse(response.status, code));
        setData(null);
        setSelectedIds(new Set());
        return;
      }
      setData(payload);
      setSelectedIds(new Set(payload.items.map((item) => item.entry_id)));
      setEffectiveDate(payload.evaluation_date || today);
    } catch {
      setLoadError("Mất kết nối máy chủ khi rà soát danh sách NLĐ Chính thức > 90 ngày.");
      setData(null);
      setSelectedIds(new Set());
    } finally {
      setLoading(false);
    }
  }, [today]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const loadInitial = async () => {
      setLoading(true);
      setLoadError(null);
      setRunFailures([]);
      setProjectFilter("");
      setSearchQuery("");
      setReason(DEFAULT_REASON);
      setSuppressCrm(true);
      try {
        const response = await fetch(API_URL, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
        if (cancelled) return;
        const payload = (await response.json().catch(() => null)) as
          | ({ ok: true } & AuditListPayload)
          | { ok: false; code?: string }
          | null;
        if (cancelled) return;
        if (!response.ok || !payload || payload.ok !== true) {
          const code = payload && !payload.ok ? payload.code : undefined;
          setLoadError(errorMessageFromResponse(response.status, code));
          setData(null);
          setSelectedIds(new Set());
          return;
        }
        setData(payload);
        setSelectedIds(new Set(payload.items.map((item) => item.entry_id)));
        setEffectiveDate(payload.evaluation_date || today);
      } catch {
        if (cancelled) return;
        setLoadError("Mất kết nối máy chủ khi rà soát danh sách NLĐ Chính thức > 90 ngày.");
        setData(null);
        setSelectedIds(new Set());
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void loadInitial();
    return () => {
      cancelled = true;
    };
  }, [open, today]);

  const projectOptions = useMemo(() => {
    if (!data) return [];
    const counts = new Map<string, { id: string; name: string; count: number }>();
    for (const item of data.items) {
      const existing = counts.get(item.project_id);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(item.project_id, {
          id: item.project_id,
          name: item.project_name,
          count: 1,
        });
      }
    }
    return Array.from(counts.values()).sort((a, b) =>
      a.name.localeCompare(b.name, "vi"),
    );
  }, [data]);

  const filteredItems = useMemo(() => {
    if (!data) return [];
    const q = normalizeSearch(searchQuery);
    return data.items.filter((item) => {
      if (projectFilter !== "" && item.project_id !== projectFilter) return false;
      if (q === "") return true;
      const haystack = normalizeSearch(
        `${item.full_name} ${item.employee_code} ${item.project_name} ${item.recruiter_name}`,
      );
      return haystack.includes(q);
    });
  }, [data, projectFilter, searchQuery]);

  const allFilteredSelected =
    filteredItems.length > 0 &&
    filteredItems.every((item) => selectedIds.has(item.entry_id));

  function toggleRow(entryId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(entryId)) next.delete(entryId);
      else next.add(entryId);
      return next;
    });
  }

  function toggleAllFiltered() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const item of filteredItems) next.delete(item.entry_id);
      } else {
        for (const item of filteredItems) next.add(item.entry_id);
      }
      return next;
    });
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting || !data) return;
    const trimmedReason = reason.trim();
    if (!trimmedReason || !effectiveDateValid || !effectiveDate) return;

    const targets = data.items.filter((item) => selectedIds.has(item.entry_id));
    if (targets.length === 0) return;

    setSubmitting(true);
    setProgress({ done: 0, total: targets.length });
    setRunFailures([]);

    let succeeded = 0;
    const failures: Array<{ label: string; reason: string }> = [];

    for (let index = 0; index < targets.length; index += 1) {
      const row = targets[index];
      try {
        const response = await fetch(API_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": crypto.randomUUID(),
          },
          credentials: "same-origin",
          body: JSON.stringify({
            entry_id: row.entry_id,
            expected_entry_version: row.entry_version,
            effective_date: effectiveDate,
            reason: trimmedReason,
            suppress_crm: suppressCrm,
          }),
        });
        const payload = (await response.json().catch(() => null)) as
          | { ok: true; entry_id: string; version: number }
          | { ok: false; code?: string }
          | null;
        if (response.ok && payload && payload.ok === true) {
          succeeded += 1;
        } else {
          const code = payload && !payload.ok ? payload.code : undefined;
          failures.push({
            label: `${row.full_name} (${row.employee_code})`,
            reason: errorMessageFromResponse(response.status, code),
          });
        }
      } catch {
        failures.push({
          label: `${row.full_name} (${row.employee_code})`,
          reason: "Mất kết nối mạng khi cập nhật hồ sơ.",
        });
      }
      setProgress({ done: index + 1, total: targets.length });
    }

    setSubmitting(false);

    if (succeeded > 0) {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT));
      }
      await onCompleted();
    }

    if (failures.length === 0) {
      notify.success({
        title: `Đã chuyển ON → OFF cho ${succeeded} NLĐ Chính thức làm liên tục quá 90 ngày.`,
        dedupeKey: "worker-permanent-over-90d-ok",
      });
      onOpenChange(false);
    } else {
      setRunFailures(failures);
      notify.error({
        title:
          succeeded > 0
            ? `Đã chuyển OFF ${succeeded}/${targets.length} NLĐ; ${failures.length} hồ sơ không thể chuyển.`
            : `Không thể chuyển OFF (${failures.length} lỗi). Kiểm tra chi tiết trong hộp thoại.`,
        dedupeKey: "worker-permanent-over-90d-err",
      });
      await fetchCandidates();
    }
  }

  const selectedCount = data
    ? data.items.filter((item) => selectedIds.has(item.entry_id)).length
    : 0;

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!submitting) onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[1px]" />
        <Dialog.Content
          data-testid="worker-permanent-over-90d-dialog"
          onCloseAutoFocus={(event) => {
            const opener = openerRef.current;
            if (opener && opener.isConnected) {
              event.preventDefault();
              opener.focus();
            }
          }}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-4xl -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-border border-t-2 border-t-primary bg-surface text-foreground shadow-[var(--shadow-dialog)] outline-none"
        >
          <form
            className="flex min-h-0 w-full flex-col"
            onSubmit={(event) => void handleSubmit(event)}
          >
            <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border bg-surface px-4 py-4 sm:px-5">
              <div>
                <Dialog.Title className="text-lg font-semibold text-navy">
                  Rà soát NLĐ Chính thức làm việc liên tục quá 90 ngày
                </Dialog.Title>
                <Dialog.Description className="mt-0.5 text-xs text-muted">
                  Chuyển trạng thái ON → OFF cho NLĐ Chính thức đã làm việc liên tục không gián đoạn quá 90 ngày theo chế độ giới hạn hưởng hoa hồng.
                </Dialog.Description>
              </div>
              <button
                type="button"
                aria-label="Đóng hộp thoại rà soát"
                disabled={submitting}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-xl text-muted hover:bg-muted/10 hover:text-foreground disabled:opacity-50"
                onClick={() => onOpenChange(false)}
              >
                ×
              </button>
            </header>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-surface-muted px-4 py-4 sm:px-5">
              {loading ? (
                <div
                  role="status"
                  className="rounded-xl border border-border bg-surface p-6 text-center text-sm text-muted"
                >
                  Đang rà soát danh sách NLĐ Chính thức làm việc liên tục quá 90 ngày…
                </div>
              ) : loadError !== null ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200"
                >
                  <span>{loadError}</span>
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() => void fetchCandidates()}
                  >
                    Thử lại
                  </button>
                </div>
              ) : data !== null && data.total_count === 0 ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
                  <p className="font-medium">
                    Không có NLĐ Chính thức nào làm việc liên tục quá {data.min_days} ngày tính đến{" "}
                    {formatVnDate(data.evaluation_date)}.
                  </p>
                  <p className="mt-1 text-xs opacity-85">
                    Hệ thống chỉ rà soát hồ sơ Chính thức đang trạng thái ON và chưa từng gián đoạn OFF trong hơn 90 ngày gần nhất.
                  </p>
                </div>
              ) : data !== null ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50/90 px-4 py-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
                    <div>
                      <span className="font-semibold">
                        Tìm thấy {data.total_count.toLocaleString("vi-VN")} NLĐ Chính thức
                      </span>{" "}
                      đang ON liên tục quá {data.min_days} ngày tính đến{" "}
                      <span className="font-medium">{formatVnDate(data.evaluation_date)}</span>.
                      <p className="mt-0.5 text-xs opacity-85">
                        Chỉ tính NLĐ Chính thức (không gồm Thời vụ / Gia công). NLĐ từng OFF và đi làm lại chưa đủ trên 90 ngày liên tục đã được loại trừ tự động.
                      </p>
                    </div>
                    <button
                      type="button"
                      className={buttonClass}
                      disabled={submitting || loading}
                      onClick={() => void fetchCandidates()}
                    >
                      Rà soát lại
                    </button>
                  </div>

                  {runFailures.length > 0 ? (
                    <div
                      role="alert"
                      className="rounded-xl border border-red-300 bg-red-50 p-3 text-xs text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200"
                    >
                      <p className="font-semibold">
                        {runFailures.length} hồ sơ chưa chuyển được:
                      </p>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4">
                        {runFailures.slice(0, 8).map((item, idx) => (
                          <li key={idx}>
                            <strong>{item.label}:</strong> {item.reason}
                          </li>
                        ))}
                        {runFailures.length > 8 ? (
                          <li>… và {runFailures.length - 8} hồ sơ khác.</li>
                        ) : null}
                      </ul>
                    </div>
                  ) : null}

                  {/* Filter + selection bar */}
                  <div className="grid gap-3 rounded-xl border border-border bg-surface p-3 sm:grid-cols-12 sm:items-end">
                    <div className="sm:col-span-5">
                      <label htmlFor={projectFilterId} className="mb-1 block text-xs font-medium text-muted">
                        Lọc theo dự án
                      </label>
                      <select
                        id={projectFilterId}
                        className={inputClass}
                        value={projectFilter}
                        disabled={submitting}
                        onChange={(event) => setProjectFilter(event.target.value)}
                      >
                        <option value="">
                          Tất cả dự án ({data.total_count})
                        </option>
                        {projectOptions.map((project) => (
                          <option key={project.id} value={project.id}>
                            {project.name} ({project.count})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-5">
                      <label htmlFor={searchId} className="mb-1 block text-xs font-medium text-muted">
                        Tìm nhanh trong kết quả
                      </label>
                      <input
                        id={searchId}
                        type="search"
                        className={inputClass}
                        placeholder="Tên NLĐ, mã NLĐ, người tuyển…"
                        value={searchQuery}
                        disabled={submitting}
                        onChange={(event) => setSearchQuery(event.target.value)}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 sm:col-span-2 sm:justify-end">
                      <span className="text-xs font-medium text-navy">
                        Chọn {selectedCount}/{data.total_count}
                      </span>
                    </div>
                  </div>

                  {/* Candidates table */}
                  <div className="overflow-hidden rounded-xl border border-border bg-surface shadow-[var(--shadow-card)]">
                    <div className="max-h-72 overflow-auto">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead className="sticky top-0 z-10 border-b border-border bg-surface-muted text-muted">
                          <tr>
                            <th className="w-9 px-3 py-2">
                              <input
                                type="checkbox"
                                aria-label="Chọn tất cả NLĐ đang hiển thị"
                                checked={allFilteredSelected}
                                disabled={submitting || filteredItems.length === 0}
                                onChange={toggleAllFiltered}
                              />
                            </th>
                            <th className="px-3 py-2 font-semibold">Người lao động</th>
                            <th className="px-3 py-2 font-semibold">Dự án</th>
                            <th className="px-3 py-2 font-semibold">Người tuyển</th>
                            <th className="px-3 py-2 font-semibold">ON liên tục từ</th>
                            <th className="px-3 py-2 text-right font-semibold">Số ngày</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {filteredItems.length === 0 ? (
                            <tr>
                              <td colSpan={6} className="px-3 py-6 text-center text-muted">
                                Không có NLĐ nào khớp bộ lọc tìm kiếm.
                              </td>
                            </tr>
                          ) : (
                            filteredItems.map((item) => {
                              const checked = selectedIds.has(item.entry_id);
                              return (
                                <tr
                                  key={item.entry_id}
                                  className={
                                    checked
                                      ? "bg-primary/5 hover:bg-primary/10"
                                      : "hover:bg-surface-muted/60"
                                  }
                                >
                                  <td className="px-3 py-2 align-top">
                                    <input
                                      type="checkbox"
                                      aria-label={`Chọn ${item.full_name} (${item.employee_code})`}
                                      checked={checked}
                                      disabled={submitting}
                                      onChange={() => toggleRow(item.entry_id)}
                                    />
                                  </td>
                                  <td className="px-3 py-2 align-top">
                                    <div className="font-medium text-foreground">{item.full_name}</div>
                                    <div className="text-[11px] text-muted">{item.employee_code}</div>
                                  </td>
                                  <td className="px-3 py-2 align-top text-foreground">
                                    {item.project_name}
                                  </td>
                                  <td className="px-3 py-2 align-top text-muted">
                                    {item.recruiter_name || "—"}
                                  </td>
                                  <td className="px-3 py-2 align-top">
                                    <div className="text-foreground">
                                      {formatVnDate(item.continuous_on_since)}
                                    </div>
                                    {item.had_prior_off ? (
                                      <div className="text-[10px] text-amber-700 dark:text-amber-400">
                                        Từ lần quay lại
                                      </div>
                                    ) : null}
                                  </td>
                                  <td className="px-3 py-2 text-right align-top">
                                    <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">
                                      {item.continuous_days} ngày
                                    </span>
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Transition settings */}
                  <div className="space-y-3 rounded-xl border border-border bg-surface p-4 shadow-[var(--shadow-card)]">
                    <div className="grid gap-3 sm:grid-cols-12">
                      <div className="sm:col-span-4">
                        <label
                          htmlFor={effectiveDateId}
                          className="mb-1 block text-xs font-medium text-navy"
                        >
                          Ngày hiệu lực chuyển OFF *
                        </label>
                        <VnDateField
                          id={effectiveDateId}
                          value={effectiveDate}
                          max={today}
                          disabled={submitting}
                          showCalendarButton
                          calendarButtonAriaLabel="Chọn ngày hiệu lực chuyển OFF"
                          className={inputClass}
                          onValidityChange={setEffectiveDateValid}
                          onChange={setEffectiveDate}
                        />
                      </div>
                      <div className="sm:col-span-8">
                        <label
                          htmlFor={reasonId}
                          className="mb-1 block text-xs font-medium text-navy"
                        >
                          Lý do chuyển OFF *
                        </label>
                        <input
                          id={reasonId}
                          type="text"
                          required
                          maxLength={1000}
                          disabled={submitting}
                          className={inputClass}
                          value={reason}
                          onChange={(event) => setReason(event.target.value)}
                        />
                      </div>
                    </div>

                    <label
                      htmlFor={suppressCrmId}
                      className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-surface-muted/60 p-3 text-xs"
                    >
                      <input
                        id={suppressCrmId}
                        type="checkbox"
                        className="mt-0.5"
                        checked={suppressCrm}
                        disabled={submitting}
                        onChange={(event) => setSuppressCrm(event.target.checked)}
                      />
                      <span>
                        <strong className="text-foreground">
                          Không đẩy sang CRM tuyển lại (khuyến nghị)
                        </strong>
                        <span className="block text-muted">
                          NLĐ Chính thức vẫn đang làm việc bình thường tại nhà máy, chỉ chuyển OFF trên BI để dừng tính hoa hồng sau 90 ngày liên tục.
                        </span>
                      </span>
                    </label>

                    {submitting ? (
                      <p
                        role="status"
                        aria-live="polite"
                        className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200"
                      >
                        Đang chuyển ON → OFF: {progress.done}/{progress.total} hồ sơ… Vui lòng không đóng cửa sổ.
                      </p>
                    ) : null}
                  </div>
                </>
              ) : null}
            </div>

            <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-surface px-4 py-3 sm:px-5">
              <span className="text-xs text-muted">
                {data && data.total_count > 0
                  ? `Đang chọn ${selectedCount.toLocaleString("vi-VN")} / ${data.total_count.toLocaleString("vi-VN")} NLĐ`
                  : ""}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className={buttonClass}
                  disabled={submitting}
                  onClick={() => onOpenChange(false)}
                >
                  Đóng
                </button>
                {data && data.total_count > 0 ? (
                  <button
                    type="submit"
                    data-testid="worker-permanent-over-90d-submit"
                    className={primaryClass}
                    disabled={
                      submitting ||
                      selectedCount === 0 ||
                      reason.trim() === "" ||
                      !effectiveDateValid ||
                      effectiveDate === ""
                    }
                    aria-busy={submitting}
                  >
                    {submitting
                      ? `Đang xử lý (${progress.done}/${progress.total})…`
                      : `Chuyển ON → OFF (${selectedCount} NLĐ)`}
                  </button>
                ) : null}
              </div>
            </footer>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

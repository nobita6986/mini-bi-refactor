"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Building2, Camera, Clock, RefreshCw, Search } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { sanitizeWorkerSensitiveText } from "@/lib/worker-portal/ui-helpers";
import {
  WorkerPortalEmpty,
  WorkerPortalForbidden,
  WorkerPortalLoading,
  WorkerPortalNetworkError,
  WorkerPortalSessionExpired,
  formatWorkerDateVi,
} from "./worker-portal-shell";

export type AttendancePhotoState = "AVAILABLE" | "EXPIRED" | "NONE";
export type AttendanceShiftStatus = "COMPLETED" | "MISSING_CHECKOUT" | "OPEN";

export type AttendanceShift = {
  readonly event_id: string;
  readonly checkout_event_id: string | null;
  readonly project: string;
  readonly recorded_at: string;
  readonly checkout_at: string | null;
  readonly checkin_photo_state: AttendancePhotoState;
  readonly checkout_photo_state: AttendancePhotoState;
  readonly status: AttendanceShiftStatus;
};

export type AttendanceHistoryPage = {
  readonly items: readonly AttendanceShift[];
  readonly has_more: boolean;
};

export type AttendanceHistoryFetchResult =
  | { ok: true; data: AttendanceHistoryPage }
  | {
      ok: false;
      kind: "session_expired" | "forbidden" | "network_error" | "error";
      message: string;
    };

export type WorkerAttendanceHistoryLoadState =
  | { kind: "loading" }
  | { kind: "loaded"; items: readonly AttendanceShift[]; hasMore: boolean; page: number }
  | { kind: "session_expired"; message: string }
  | { kind: "forbidden"; message: string }
  | { kind: "network_error" | "error"; message: string };

const PHOTO_BASE_PATH = "/api/worker/attendance/photos/";
const EXPIRED_PHOTO_MESSAGE = "Ảnh chấm công chỉ hiển thị trong 60 ngày.";

const SHIFT_STATUS_META: Readonly<
  Record<AttendanceShiftStatus, { readonly label: string; readonly tone: BadgeTone }>
> = Object.freeze({
  COMPLETED: { label: "Đủ lượt", tone: "success" },
  OPEN: { label: "Đang trong ca", tone: "info" },
  MISSING_CHECKOUT: { label: "Thiếu lượt Ra", tone: "warning" },
});

const STATUS_MESSAGES: Record<string, string> = {
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  WORKER_FORBIDDEN: "Tài khoản này không có quyền truy cập lịch sử chấm công NLĐ.",
  WORKER_ATTENDANCE_DISABLED: "Chức năng tra cứu chấm công hiện chưa được bật.",
};

export async function fetchWorkerAttendanceHistoryPage(
  page: number,
  signal?: AbortSignal,
): Promise<AttendanceHistoryFetchResult> {
  try {
    const response = await fetch(`/api/worker/attendance/history?page=${page}`, {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      signal,
      headers: { Accept: "application/json" },
    });
    const payload = (await response.json().catch(() => null)) as
      | (AttendanceHistoryPage & { code?: string })
      | null;
    if (response.status === 401 || payload?.code === "UNAUTHENTICATED") {
      return {
        ok: false,
        kind: "session_expired",
        message: STATUS_MESSAGES.UNAUTHENTICATED,
      };
    }
    if (response.status === 403 || payload?.code === "WORKER_FORBIDDEN") {
      return {
        ok: false,
        kind: "forbidden",
        message: STATUS_MESSAGES.WORKER_FORBIDDEN,
      };
    }
    if (!response.ok || !payload || !Array.isArray(payload.items)) {
      const code = typeof payload?.code === "string" ? payload.code : "";
      return {
        ok: false,
        kind: "error",
        message: STATUS_MESSAGES[code] ?? "Chưa tải được dữ liệu chấm công.",
      };
    }
    return {
      ok: true,
      data: {
        items: payload.items,
        has_more: Boolean(payload.has_more),
      },
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }
    return {
      ok: false,
      kind: "network_error",
      message: "Không kết nối được máy chủ. Vui lòng kiểm tra mạng và thử lại.",
    };
  }
}

export function filterAttendanceShifts(
  shifts: readonly AttendanceShift[],
  filters: {
    readonly project?: string;
    readonly status?: "ALL" | AttendanceShiftStatus;
    readonly query?: string;
  },
): readonly AttendanceShift[] {
  const projectFilter = filters.project && filters.project !== "ALL" ? filters.project : null;
  const statusFilter = filters.status && filters.status !== "ALL" ? filters.status : null;
  const normalizedQuery = filters.query?.trim().toLowerCase() ?? "";

  return shifts.filter((shift) => {
    if (projectFilter && shift.project !== projectFilter) return false;
    if (statusFilter && shift.status !== statusFilter) return false;
    if (normalizedQuery) {
      const haystack = [
        shift.project,
        formatWorkerDateVi(shift.recorded_at),
        formatWorkerDateVi(shift.checkout_at),
        SHIFT_STATUS_META[shift.status].label,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(normalizedQuery)) return false;
    }
    return true;
  });
}

function mergeUniqueShifts(
  existing: readonly AttendanceShift[],
  incoming: readonly AttendanceShift[],
): readonly AttendanceShift[] {
  const map = new Map<string, AttendanceShift>();
  for (const item of existing) map.set(item.event_id, item);
  for (const item of incoming) map.set(item.event_id, item);
  return Array.from(map.values());
}

function AttendancePhotoLink({
  state,
  eventId,
  label,
}: {
  state: AttendancePhotoState;
  eventId: string;
  label: string;
}) {
  if (state !== "AVAILABLE") return null;
  return (
    <a
      href={`${PHOTO_BASE_PATH}${encodeURIComponent(eventId)}`}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border bg-surface-muted px-3 py-1 text-xs font-medium text-primary transition hover:border-primary/40 hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
    >
      <Camera className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>{label}</span>
    </a>
  );
}

export function WorkerAttendanceView({
  initialState,
  fetchHistory = fetchWorkerAttendanceHistoryPage,
}: {
  initialState?: WorkerAttendanceHistoryLoadState;
  fetchHistory?: (
    page: number,
    signal?: AbortSignal,
  ) => Promise<AttendanceHistoryFetchResult>;
}) {
  const [state, setState] = useState<WorkerAttendanceHistoryLoadState>(
    initialState ?? { kind: "loading" },
  );
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [query, setQuery] = useState("");
  const [projectFilter, setProjectFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState<"ALL" | AttendanceShiftStatus>("ALL");

  const reload = useCallback(() => {
    setState({ kind: "loading" });
    setLoadMoreError(null);
    setReloadToken((value) => value + 1);
  }, []);

  useEffect(() => {
    if (initialState && reloadToken === 0) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const result = await fetchHistory(1, controller.signal);
        if (controller.signal.aborted) return;
        if (!result.ok) {
          setState({ kind: result.kind, message: result.message });
          return;
        }
        setState({
          kind: "loaded",
          items: result.data.items,
          hasMore: result.data.has_more,
          page: 1,
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setState({
          kind: "network_error",
          message: "Không tải được dữ liệu chấm công.",
        });
      }
    })();
    return () => controller.abort();
  }, [fetchHistory, initialState, reloadToken]);

  async function handleLoadMore() {
    if (state.kind !== "loaded" || !state.hasMore || loadingMore) return;
    const nextPage = state.page + 1;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const result = await fetchHistory(nextPage);
      if (!result.ok) {
        setLoadMoreError(result.message);
        return;
      }
      setState((prev) => {
        if (prev.kind !== "loaded") return prev;
        return {
          kind: "loaded",
          items: mergeUniqueShifts(prev.items, result.data.items),
          hasMore: result.data.has_more,
          page: nextPage,
        };
      });
    } finally {
      setLoadingMore(false);
    }
  }

  const allItems = useMemo(
    () => (state.kind === "loaded" ? state.items : []),
    [state],
  );

  const distinctProjects = useMemo(() => {
    const names = new Set<string>();
    for (const item of allItems) {
      if (item.project.trim()) names.add(item.project);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, "vi"));
  }, [allItems]);

  const effectiveProjectFilter =
    projectFilter !== "ALL" && distinctProjects.includes(projectFilter)
      ? projectFilter
      : "ALL";

  const filteredItems = useMemo(
    () =>
      filterAttendanceShifts(allItems, {
        project: effectiveProjectFilter,
        status: statusFilter,
        query,
      }),
    [allItems, effectiveProjectFilter, statusFilter, query],
  );

  const completedCount = useMemo(
    () => allItems.filter((item) => item.status === "COMPLETED").length,
    [allItems],
  );

  const hasActiveFilters =
    effectiveProjectFilter !== "ALL" || statusFilter !== "ALL" || query.trim() !== "";

  return (
    <div className="flex flex-col gap-4">
      <Alert tone="info" title="Tra cứu lịch sử chấm công toàn hệ thống">
        <p>
          Cổng web hiển thị toàn bộ lịch sử các lượt chấm công Vào / Ra đã ghi nhận
          xuyên suốt mọi dự án bạn từng tham gia, kể cả khi đã chuyển sang dự án mới.
          Ảnh chấm công được giữ để đối chiếu trong vòng 60 ngày.
        </p>
      </Alert>

      {state.kind === "loading" ? (
        <WorkerPortalLoading label="Đang tải lịch sử chấm công…" />
      ) : null}

      {state.kind === "session_expired" ? (
        <WorkerPortalSessionExpired
          nextPath="/worker/attendance"
          message={state.message}
        />
      ) : null}

      {state.kind === "forbidden" ? (
        <WorkerPortalForbidden message={state.message} />
      ) : null}

      {state.kind === "network_error" || state.kind === "error" ? (
        <WorkerPortalNetworkError
          title="Không tải được lịch sử chấm công"
          message={state.message}
          onRetry={reload}
        />
      ) : null}

      {state.kind === "loaded" && allItems.length === 0 ? (
        <WorkerPortalEmpty
          title="Chưa có lượt chấm công nào"
          description="Khi có lượt chấm công được ghi nhận tại dự án, toàn bộ lịch sử qua từng dự án sẽ hiển thị tại đây để bạn tra cứu."
          action={
            <Button type="button" variant="secondary" onClick={reload}>
              <RefreshCw className="h-4 w-4" aria-hidden />
              <span>Làm mới</span>
            </Button>
          }
        />
      ) : null}

      {state.kind === "loaded" && allItems.length > 0 ? (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Card className="p-4">
              <p className="text-xs font-medium uppercase tracking-wider text-muted">
                Tổng ca đã tải
              </p>
              <p className="mt-1 font-mono text-2xl font-bold text-[var(--navy)]">
                {allItems.length}
              </p>
            </Card>
            <Card className="p-4">
              <p className="text-xs font-medium uppercase tracking-wider text-muted">
                Ca đủ lượt Vào / Ra
              </p>
              <p className="mt-1 font-mono text-2xl font-bold text-primary">
                {completedCount}
              </p>
            </Card>
            <Card className="p-4">
              <p className="text-xs font-medium uppercase tracking-wider text-muted">
                Dự án đã ghi nhận
              </p>
              <p className="mt-1 font-mono text-2xl font-bold text-[var(--navy)]">
                {distinctProjects.length}
              </p>
            </Card>
          </div>

          <Card>
            <CardHeader
              title="Lịch sử chấm công"
              description="Tìm kiếm và lọc các lượt chấm công theo từng dự án hoặc trạng thái."
              action={
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <Clock className="h-4 w-4" aria-hidden />
                </span>
              }
            />

            <div className="mb-4 grid grid-cols-1 gap-2.5 sm:grid-cols-12">
              <div className="relative sm:col-span-5">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                  aria-hidden
                />
                <input
                  type="search"
                  data-testid="attendance-search-input"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Tìm theo dự án hoặc ngày…"
                  aria-label="Tìm theo tên dự án hoặc ngày chấm công"
                  className="min-h-11 w-full rounded-xl border border-border bg-surface pl-9 pr-3 text-sm text-foreground outline-none transition focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/40"
                />
              </div>

              <div className="sm:col-span-3">
                <select
                  data-testid="attendance-project-filter"
                  aria-label="Lọc theo dự án"
                  value={effectiveProjectFilter}
                  onChange={(event) => setProjectFilter(event.target.value)}
                  className="min-h-11 w-full rounded-xl border border-border bg-surface px-3 text-sm text-foreground outline-none transition focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  <option value="ALL">Tất cả dự án ({distinctProjects.length})</option>
                  {distinctProjects.map((projectName) => (
                    <option key={projectName} value={projectName}>
                      {sanitizeWorkerSensitiveText(projectName)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <select
                  data-testid="attendance-status-filter"
                  aria-label="Lọc theo trạng thái ca"
                  value={statusFilter}
                  onChange={(event) =>
                    setStatusFilter(event.target.value as "ALL" | AttendanceShiftStatus)
                  }
                  className="min-h-11 w-full rounded-xl border border-border bg-surface px-3 text-sm text-foreground outline-none transition focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  <option value="ALL">Tất cả trạng thái</option>
                  <option value="COMPLETED">Đủ lượt</option>
                  <option value="OPEN">Đang trong ca</option>
                  <option value="MISSING_CHECKOUT">Thiếu lượt Ra</option>
                </select>
              </div>

              <div className="sm:col-span-2">
                <Button
                  type="button"
                  variant="secondary"
                  className="min-h-11 w-full"
                  onClick={reload}
                >
                  <RefreshCw className="h-4 w-4" aria-hidden />
                  <span>Làm mới</span>
                </Button>
              </div>
            </div>

            {filteredItems.length === 0 ? (
              <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border py-8 text-center">
                <p className="text-sm text-muted">
                  Không có lượt chấm công nào khớp với bộ lọc hiện tại.
                </p>
                {hasActiveFilters ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setQuery("");
                      setProjectFilter("ALL");
                      setStatusFilter("ALL");
                    }}
                  >
                    Xóa bộ lọc
                  </Button>
                ) : null}
              </div>
            ) : (
              <ul
                data-testid="worker-attendance-history-list"
                className="flex flex-col gap-3"
              >
                {filteredItems.map((shift) => {
                  const statusMeta = SHIFT_STATUS_META[shift.status];
                  return (
                    <li
                      key={shift.event_id}
                      className="rounded-xl border border-border/80 bg-surface p-3.5 transition hover:border-border sm:p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                            <Building2 className="h-4 w-4" aria-hidden />
                          </span>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-[var(--navy)] sm:text-base">
                              {sanitizeWorkerSensitiveText(shift.project)}
                            </p>
                          </div>
                        </div>
                        <StatusBadge tone={statusMeta.tone} dot>
                          {statusMeta.label}
                        </StatusBadge>
                      </div>

                      <dl className="mt-3 grid grid-cols-1 gap-2 border-t border-border/60 pt-3 text-sm sm:grid-cols-2">
                        <div className="flex items-center justify-between gap-2 sm:justify-start">
                          <dt className="text-xs font-medium text-muted">Giờ Vào:</dt>
                          <dd className="font-mono font-medium text-foreground">
                            {formatWorkerDateVi(shift.recorded_at)}
                          </dd>
                        </div>
                        <div className="flex items-center justify-between gap-2 sm:justify-start">
                          <dt className="text-xs font-medium text-muted">Giờ Ra:</dt>
                          <dd className="font-mono font-medium text-foreground">
                            {shift.checkout_at
                              ? formatWorkerDateVi(shift.checkout_at)
                              : shift.status === "OPEN"
                                ? "Đang trong ca"
                                : "Thiếu lượt Ra"}
                          </dd>
                        </div>
                      </dl>

                      {shift.checkin_photo_state === "EXPIRED" ? (
                        <p className="mt-2.5 text-xs text-muted">{EXPIRED_PHOTO_MESSAGE}</p>
                      ) : shift.checkin_photo_state === "AVAILABLE" ||
                        (shift.checkout_event_id &&
                          shift.checkout_photo_state === "AVAILABLE") ? (
                        <div className="mt-3 flex flex-wrap gap-2">
                          <AttendancePhotoLink
                            state={shift.checkin_photo_state}
                            eventId={shift.event_id}
                            label="Xem ảnh Vào"
                          />
                          {shift.checkout_event_id ? (
                            <AttendancePhotoLink
                              state={shift.checkout_photo_state}
                              eventId={shift.checkout_event_id}
                              label="Xem ảnh Ra"
                            />
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}

            {loadMoreError ? (
              <p role="alert" className="mt-3 text-xs text-status-danger-text">
                {loadMoreError}
              </p>
            ) : null}

            {state.hasMore ? (
              <div className="mt-4 flex justify-center">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={loadingMore}
                  onClick={() => void handleLoadMore()}
                  className="min-h-11"
                >
                  {loadingMore ? "Đang tải thêm…" : "Tải thêm lượt cũ hơn"}
                </Button>
              </div>
            ) : null}
          </Card>
        </>
      ) : null}
    </div>
  );
}

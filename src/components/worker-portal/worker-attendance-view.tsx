"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Building2, Camera, Clock, RefreshCw, Search } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { FormDialog } from "@/components/ui/form-dialog";
import { cn } from "@/lib/utils";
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
export type AttendancePhotoKind = "checkin" | "checkout";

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

export type AttendancePhotoFetchResult =
  | { ok: true; objectUrl: string }
  | {
      ok: false;
      kind: "session_expired" | "expired" | "error";
      message: string;
    };

type AttendancePopupSelection = {
  readonly shift: AttendanceShift;
  readonly photoKind: AttendancePhotoKind;
};

type AttendancePopupPhotoState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "loaded"; objectUrl: string }
  | {
      kind: "session_expired" | "expired" | "error";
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

const SHIFT_DATE_VI = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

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

function formatShiftDateVi(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value.trim());
  if (Number.isNaN(parsed.getTime())) {
    return formatWorkerDateVi(value);
  }
  return SHIFT_DATE_VI.format(parsed);
}

function formatCheckoutDisplay(shift: AttendanceShift): string {
  if (shift.checkout_at) return formatWorkerDateVi(shift.checkout_at);
  return shift.status === "OPEN" ? "Đang trong ca" : "Thiếu lượt Ra";
}

function revokeObjectUrlSafe(url: string | null | undefined) {
  if (url && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(url);
  }
}

export async function fetchWorkerAttendancePhoto(
  eventId: string,
  signal?: AbortSignal,
): Promise<AttendancePhotoFetchResult> {
  try {
    const response = await fetch(`${PHOTO_BASE_PATH}${encodeURIComponent(eventId)}`, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (response.status === 401) {
      return {
        ok: false,
        kind: "session_expired",
        message: STATUS_MESSAGES.UNAUTHENTICATED,
      };
    }
    if (response.status === 410) {
      return {
        ok: false,
        kind: "expired",
        message: EXPIRED_PHOTO_MESSAGE,
      };
    }

    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (!response.ok || contentType.includes("application/json")) {
      const payload = (await response.json().catch(() => null)) as { code?: unknown } | null;
      const code = typeof payload?.code === "string" ? payload.code : "";
      if (code === "UNAUTHENTICATED") {
        return {
          ok: false,
          kind: "session_expired",
          message: STATUS_MESSAGES.UNAUTHENTICATED,
        };
      }
      if (code === "WORKER_ATTENDANCE_PHOTO_EXPIRED") {
        return {
          ok: false,
          kind: "expired",
          message: EXPIRED_PHOTO_MESSAGE,
        };
      }
      return {
        ok: false,
        kind: "error",
        message: "Chưa tải được ảnh chấm công. Vui lòng thử lại.",
      };
    }

    const blob = await response.blob();
    if (!blob || blob.size === 0) {
      return {
        ok: false,
        kind: "error",
        message: "Chưa tải được ảnh chấm công. Vui lòng thử lại.",
      };
    }
    return { ok: true, objectUrl: URL.createObjectURL(blob) };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }
    return {
      ok: false,
      kind: "error",
      message: "Chưa tải được ảnh chấm công. Vui lòng thử lại.",
    };
  }
}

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

function AttendancePhotoButton({
  state,
  label,
  testId,
  onOpen,
}: {
  state: AttendancePhotoState;
  label: string;
  testId: string;
  onOpen: (triggerButton: HTMLButtonElement) => void;
}) {
  if (state !== "AVAILABLE") return null;
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      data-testid={testId}
      onClick={(event) => onOpen(event.currentTarget)}
      className="bg-surface-muted text-primary hover:border-primary/40 hover:bg-primary/10"
    >
      <Camera className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>{label}</span>
    </Button>
  );
}

export function WorkerAttendanceView({
  initialState,
  fetchHistory = fetchWorkerAttendanceHistoryPage,
  fetchPhoto = fetchWorkerAttendancePhoto,
}: {
  initialState?: WorkerAttendanceHistoryLoadState;
  fetchHistory?: (
    page: number,
    signal?: AbortSignal,
  ) => Promise<AttendanceHistoryFetchResult>;
  fetchPhoto?: (
    eventId: string,
    signal?: AbortSignal,
  ) => Promise<AttendancePhotoFetchResult>;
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

  const [popup, setPopup] = useState<AttendancePopupSelection | null>(null);
  const [photoState, setPhotoState] = useState<AttendancePopupPhotoState>({ kind: "idle" });

  const triggerButtonRef = useRef<HTMLButtonElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);

  const cleanupActivePhotoRequest = useCallback(() => {
    requestSeqRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (objectUrlRef.current) {
      revokeObjectUrlSafe(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }, []);

  useEffect(() => cleanupActivePhotoRequest, [cleanupActivePhotoRequest]);

  const loadPhotoForEvent = useCallback(
    async (eventId: string) => {
      cleanupActivePhotoRequest();
      const seq = requestSeqRef.current;
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setPhotoState({ kind: "loading" });

      try {
        const result = await fetchPhoto(eventId, controller.signal);
        if (controller.signal.aborted || requestSeqRef.current !== seq) {
          if (result.ok) revokeObjectUrlSafe(result.objectUrl);
          return;
        }
        abortControllerRef.current = null;
        if (!result.ok) {
          setPhotoState({ kind: result.kind, message: result.message });
          return;
        }
        objectUrlRef.current = result.objectUrl;
        setPhotoState({ kind: "loaded", objectUrl: result.objectUrl });
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        if (controller.signal.aborted || requestSeqRef.current !== seq) {
          return;
        }
        abortControllerRef.current = null;
        setPhotoState({
          kind: "error",
          message: "Chưa tải được ảnh chấm công. Vui lòng thử lại.",
        });
      }
    },
    [cleanupActivePhotoRequest, fetchPhoto],
  );

  const openPhotoPopup = useCallback(
    (
      shift: AttendanceShift,
      photoKind: AttendancePhotoKind,
      triggerButton: HTMLButtonElement,
    ) => {
      const eventId =
        photoKind === "checkin" ? shift.event_id : shift.checkout_event_id;
      const availability =
        photoKind === "checkin"
          ? shift.checkin_photo_state
          : shift.checkout_photo_state;
      if (!eventId || availability !== "AVAILABLE") return;

      triggerButtonRef.current = triggerButton;
      setPopup({ shift, photoKind });
      void loadPhotoForEvent(eventId);
    },
    [loadPhotoForEvent],
  );

  const handleSwitchPhotoKind = useCallback(
    (nextKind: AttendancePhotoKind) => {
      if (!popup || popup.photoKind === nextKind) return;
      const nextEventId =
        nextKind === "checkin"
          ? popup.shift.event_id
          : popup.shift.checkout_event_id;
      const nextAvailability =
        nextKind === "checkin"
          ? popup.shift.checkin_photo_state
          : popup.shift.checkout_photo_state;
      if (!nextEventId || nextAvailability !== "AVAILABLE") return;

      setPopup({ shift: popup.shift, photoKind: nextKind });
      void loadPhotoForEvent(nextEventId);
    },
    [loadPhotoForEvent, popup],
  );

  const closePhotoPopup = useCallback(() => {
    cleanupActivePhotoRequest();
    setPopup(null);
    setPhotoState({ kind: "idle" });
  }, [cleanupActivePhotoRequest]);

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
                  const hasAvailableCheckin = shift.checkin_photo_state === "AVAILABLE";
                  const hasAvailableCheckout = Boolean(
                    shift.checkout_event_id && shift.checkout_photo_state === "AVAILABLE",
                  );
                  const hasExpiredPhoto =
                    shift.checkin_photo_state === "EXPIRED" ||
                    shift.checkout_photo_state === "EXPIRED";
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
                            {formatCheckoutDisplay(shift)}
                          </dd>
                        </div>
                      </dl>

                      {hasAvailableCheckin || hasAvailableCheckout ? (
                        <div className="mt-3 flex flex-wrap gap-2">
                          <AttendancePhotoButton
                            state={shift.checkin_photo_state}
                            label="Xem ảnh Vào"
                            testId={`view-checkin-photo-${shift.event_id}`}
                            onOpen={(button) => openPhotoPopup(shift, "checkin", button)}
                          />
                          {shift.checkout_event_id ? (
                            <AttendancePhotoButton
                              state={shift.checkout_photo_state}
                              label="Xem ảnh Ra"
                              testId={`view-checkout-photo-${shift.event_id}`}
                              onOpen={(button) => openPhotoPopup(shift, "checkout", button)}
                            />
                          ) : null}
                        </div>
                      ) : null}

                      {hasExpiredPhoto ? (
                        <p className="mt-2.5 text-xs text-muted">{EXPIRED_PHOTO_MESSAGE}</p>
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

      <FormDialog
        open={popup !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            closePhotoPopup();
          }
        }}
        title="Ảnh & chi tiết ca chấm công"
        description={
          popup
            ? `${sanitizeWorkerSensitiveText(popup.shift.project)} — ${
                popup.photoKind === "checkin" ? "Ảnh Vào" : "Ảnh Ra"
              }`
            : undefined
        }
        descriptionId="worker-attendance-photo-dialog-desc"
        dataTestId="worker-attendance-photo-dialog"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          triggerButtonRef.current?.focus({ preventScroll: true });
        }}
      >
        {popup ? (
          <div className="flex flex-col gap-4">
            {popup.shift.checkin_photo_state === "AVAILABLE" &&
            popup.shift.checkout_event_id &&
            popup.shift.checkout_photo_state === "AVAILABLE" ? (
              <div
                role="group"
                aria-label="Chọn ảnh Vào hoặc ảnh Ra"
                className="inline-flex self-start rounded-full border border-border bg-surface-muted p-1"
              >
                <button
                  type="button"
                  data-testid="attendance-photo-switch-checkin"
                  aria-pressed={popup.photoKind === "checkin"}
                  onClick={() => handleSwitchPhotoKind("checkin")}
                  className={cn(
                    "min-h-9 rounded-full px-3.5 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                    popup.photoKind === "checkin"
                      ? "bg-primary text-on-primary shadow-xs"
                      : "text-muted hover:text-foreground",
                  )}
                >
                  Ảnh Vào
                </button>
                <button
                  type="button"
                  data-testid="attendance-photo-switch-checkout"
                  aria-pressed={popup.photoKind === "checkout"}
                  onClick={() => handleSwitchPhotoKind("checkout")}
                  className={cn(
                    "min-h-9 rounded-full px-3.5 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                    popup.photoKind === "checkout"
                      ? "bg-primary text-on-primary shadow-xs"
                      : "text-muted hover:text-foreground",
                  )}
                >
                  Ảnh Ra
                </button>
              </div>
            ) : null}

            <div className="overflow-hidden rounded-xl border border-border bg-surface-muted">
              {photoState.kind === "loading" ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex min-h-[220px] flex-col items-center justify-center gap-2.5 p-6 text-center"
                >
                  <span
                    aria-hidden="true"
                    className="h-6 w-6 animate-spin rounded-full border-2 border-primary/30 border-t-primary motion-reduce:animate-none"
                  />
                  <p className="text-sm text-muted">Đang tải ảnh chấm công…</p>
                </div>
              ) : null}

              {photoState.kind === "loaded" ? (
                <div className="flex items-center justify-center bg-surface-muted p-2">
                  {/* eslint-disable-next-line @next/next/no-img-element -- blob: object URL tải theo phiên nội bộ, không đi qua next/image optimizer */}
                  <img
                    src={photoState.objectUrl}
                    alt={
                      popup.photoKind === "checkin"
                        ? "Ảnh chấm công Vào"
                        : "Ảnh chấm công Ra"
                    }
                    className="max-h-[52dvh] w-full rounded-lg object-contain"
                  />
                </div>
              ) : null}

              {photoState.kind === "session_expired" ? (
                <div
                  role="alert"
                  aria-live="polite"
                  className="flex flex-col gap-3 bg-amber-50 p-4 text-amber-950 dark:bg-amber-950/60 dark:text-amber-100"
                >
                  <div className="space-y-1">
                    <p className="text-sm font-semibold">Phiên đăng nhập đã hết hạn</p>
                    <p className="text-sm">{photoState.message}</p>
                  </div>
                  <div>
                    <Link
                      href="/login?next=/worker/attendance"
                      className={buttonClasses({ variant: "primary", className: "min-h-11" })}
                    >
                      Đăng nhập lại
                    </Link>
                  </div>
                </div>
              ) : null}

              {photoState.kind === "expired" ? (
                <div
                  role="status"
                  className="flex min-h-[140px] items-center justify-center p-6 text-center text-sm text-muted"
                >
                  <p>{EXPIRED_PHOTO_MESSAGE}</p>
                </div>
              ) : null}

              {photoState.kind === "error" ? (
                <div
                  role="alert"
                  aria-live="polite"
                  className="flex flex-col gap-3 bg-status-danger-bg p-4 text-status-danger-text"
                >
                  <p className="text-sm">{photoState.message}</p>
                  <div>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        const targetEventId =
                          popup.photoKind === "checkin"
                            ? popup.shift.event_id
                            : popup.shift.checkout_event_id;
                        if (targetEventId) {
                          void loadPhotoForEvent(targetEventId);
                        }
                      }}
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                      <span>Thử tải lại</span>
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>

            <dl className="grid grid-cols-1 gap-2.5 rounded-xl border border-border/80 bg-surface p-3.5 text-sm sm:grid-cols-2">
              <div className="sm:col-span-2">
                <dt className="text-xs font-medium text-muted">Dự án</dt>
                <dd className="mt-0.5 font-semibold text-[var(--navy)]">
                  {sanitizeWorkerSensitiveText(popup.shift.project)}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-muted">Ngày ca</dt>
                <dd className="mt-0.5 font-mono font-medium text-foreground">
                  {formatShiftDateVi(popup.shift.recorded_at)}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-muted">Trạng thái</dt>
                <dd className="mt-1">
                  <StatusBadge tone={SHIFT_STATUS_META[popup.shift.status].tone} dot>
                    {SHIFT_STATUS_META[popup.shift.status].label}
                  </StatusBadge>
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-muted">Giờ Vào</dt>
                <dd className="mt-0.5 font-mono font-medium text-foreground">
                  {formatWorkerDateVi(popup.shift.recorded_at)}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-muted">Giờ Ra</dt>
                <dd className="mt-0.5 font-mono font-medium text-foreground">
                  {formatCheckoutDisplay(popup.shift)}
                </dd>
              </div>
            </dl>
          </div>
        ) : null}
      </FormDialog>
    </div>
  );
}

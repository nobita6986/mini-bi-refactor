"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Briefcase,
  CalendarRange,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Lock,
} from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  fetchWorkerPortalEpisodeDetail,
  fetchWorkerPortalEpisodes,
  type WorkerPortalClientResult,
  type WorkerPortalEpisodeDetail,
  type WorkerPortalEpisodeList,
} from "@/lib/worker-portal/client";
import { sanitizeWorkerSensitiveText } from "@/lib/worker-portal/ui-helpers";
import {
  WorkerEmploymentStatusBadge,
  WorkerPortalEmpty,
  WorkerPortalForbidden,
  WorkerPortalLoading,
  WorkerPortalNetworkError,
  WorkerPortalSessionExpired,
  WorkerPortalShell,
  formatWorkerDateVi,
} from "./worker-portal-shell";

export type WorkerHistoryLoadState =
  | { kind: "loading" }
  | { kind: "empty" }
  | { kind: "loaded"; data: WorkerPortalEpisodeList }
  | { kind: "network_error"; message: string }
  | { kind: "session_expired"; message: string }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string };

type DetailEntryState =
  | { kind: "loading" }
  | { kind: "loaded"; detail: WorkerPortalEpisodeDetail }
  | { kind: "error"; message: string };

export function resolveWorkerHistoryLoadState(
  result: WorkerPortalClientResult<WorkerPortalEpisodeList>,
): WorkerHistoryLoadState {
  if (result.ok) {
    return result.data.episodes.length > 0
      ? { kind: "loaded", data: result.data }
      : { kind: "empty" };
  }
  switch (result.kind) {
    case "session_expired":
      return { kind: "session_expired", message: result.message };
    case "forbidden":
      return { kind: "forbidden", message: result.message };
    case "network_error":
      return { kind: "network_error", message: result.message };
    case "disabled":
      if (result.code === "WORKER_EPISODE_NOT_FOUND") {
        return { kind: "empty" };
      }
      return { kind: "error", message: result.message };
    default:
      return { kind: "error", message: result.message };
  }
}

export function WorkerHistoryView({
  attendanceEnabled = false,
  initialState,
  fetchEpisodes = fetchWorkerPortalEpisodes,
  fetchEpisodeDetail = fetchWorkerPortalEpisodeDetail,
}: {
  attendanceEnabled?: boolean;
  initialState?: WorkerHistoryLoadState;
  fetchEpisodes?: (params?: {
    page?: number;
    pageSize?: number;
  }) => Promise<WorkerPortalClientResult<WorkerPortalEpisodeList>>;
  fetchEpisodeDetail?: (
    entryId: string,
  ) => Promise<WorkerPortalClientResult<WorkerPortalEpisodeDetail>>;
}) {
  const [page, setPage] = useState(1);
  const [state, setState] = useState<WorkerHistoryLoadState>(
    initialState ?? { kind: "loading" },
  );
  const [reloadToken, setReloadToken] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailsById, setDetailsById] = useState<Record<string, DetailEntryState>>(
    {},
  );

  const reload = useCallback(() => {
    setState({ kind: "loading" });
    setReloadToken((value) => value + 1);
  }, []);

  useEffect(() => {
    if (initialState && reloadToken === 0 && page === 1) return;
    let active = true;
    void (async () => {
      const result = await fetchEpisodes({ page, pageSize: 25 });
      if (!active) return;
      setState(resolveWorkerHistoryLoadState(result));
    })();
    return () => {
      active = false;
    };
  }, [fetchEpisodes, initialState, page, reloadToken]);

  async function toggleDetail(entryId: string) {
    if (expandedId === entryId) {
      setExpandedId(null);
      return;
    }
    setExpandedId(entryId);
    if (detailsById[entryId]?.kind === "loaded") {
      return;
    }
    setDetailsById((prev) => ({ ...prev, [entryId]: { kind: "loading" } }));
    const res = await fetchEpisodeDetail(entryId);
    if (res.ok) {
      setDetailsById((prev) => ({
        ...prev,
        [entryId]: { kind: "loaded", detail: res.data },
      }));
    } else {
      setDetailsById((prev) => ({
        ...prev,
        [entryId]: {
          kind: "error",
          message: sanitizeWorkerSensitiveText(res.message),
        },
      }));
    }
  }

  const totalPages =
    state.kind === "loaded"
      ? Math.max(1, Math.ceil(state.data.total / state.data.page_size))
      : 1;

  return (
    <WorkerPortalShell
      title="Lịch sử làm việc"
      description="Danh sách các đợt làm việc đã xác minh và diễn biến trạng thái theo dữ liệu hệ thống."
      badge={
        <StatusBadge tone="neutral">
          <Lock className="h-3 w-3" aria-hidden />
          <span>Chỉ đọc</span>
        </StatusBadge>
      }
      activeTab="history"
      attendanceEnabled={attendanceEnabled}
    >
      <Alert tone="info" title="Lịch sử làm việc đã xác minh">
        <p>
          Chỉ các đợt làm việc đã xác minh thuộc tài khoản của bạn mới hiển thị tại đây. Nếu
          cần đối chiếu ngày vào làm hoặc dự án, vui lòng liên hệ quản lý dự án.
        </p>
      </Alert>

      {state.kind === "loading" ? (
        <WorkerPortalLoading label="Đang tải lịch sử làm việc…" />
      ) : null}

      {state.kind === "empty" ? (
        <WorkerPortalEmpty
          title="Chưa có đợt làm việc đã xác minh"
          description="Khi hồ sơ đợt làm việc của bạn được xác minh, thông tin dự án và thời gian làm việc sẽ hiển thị tại đây."
        />
      ) : null}

      {state.kind === "session_expired" ? (
        <WorkerPortalSessionExpired
          nextPath="/worker/history"
          message={state.message}
        />
      ) : null}

      {state.kind === "forbidden" ? (
        <WorkerPortalForbidden message={state.message} />
      ) : null}

      {state.kind === "network_error" || state.kind === "error" ? (
        <WorkerPortalNetworkError
          title="Không tải được lịch sử làm việc"
          message={state.message}
          onRetry={reload}
        />
      ) : null}

      {state.kind === "loaded" ? (
        <div className="flex flex-col gap-4" data-worker-history-list="true">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium uppercase tracking-wider text-muted">
              Tổng cộng {state.data.total} đợt làm việc đã xác minh
            </p>
            {totalPages > 1 ? (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => {
                    setState({ kind: "loading" });
                    setPage((value) => Math.max(1, value - 1));
                  }}
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
                  Trước
                </Button>
                <span className="font-mono text-xs text-muted">
                  Trang {page}/{totalPages}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page >= totalPages}
                  onClick={() => {
                    setState({ kind: "loading" });
                    setPage((value) => Math.min(totalPages, value + 1));
                  }}
                >
                  Sau
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                </Button>
              </div>
            ) : null}
          </div>

          {state.data.episodes.map((episode, index) => {
            const periodLabel = `${formatWorkerDateVi(episode.first_work_date)} → ${
              episode.leave_date
                ? formatWorkerDateVi(episode.leave_date)
                : "Đến nay"
            }`;
            const orderNumber =
              (state.data.page - 1) * state.data.page_size + index + 1;
            const isExpanded = expandedId === episode.entry_id;
            const detailState = detailsById[episode.entry_id];

            return (
              <Card key={episode.entry_id} className="space-y-4">
                <article
                  aria-label={`Đợt làm việc ${orderNumber}: ${sanitizeWorkerSensitiveText(episode.project_name)}`}
                  className="space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2.5">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 text-xs font-medium text-primary">
                        <Briefcase className="h-3.5 w-3.5 shrink-0" aria-hidden />
                        <span>Đợt #{orderNumber}</span>
                      </div>
                      <h2 className="break-words text-base font-semibold tracking-tight text-[var(--navy)]">
                        {sanitizeWorkerSensitiveText(episode.project_name)}
                      </h2>
                    </div>
                    <WorkerEmploymentStatusBadge status={episode.employment_status} />
                  </div>

                  <dl className="grid gap-2.5 rounded-xl border border-border/60 bg-surface-muted/40 p-3 text-sm sm:grid-cols-3">
                    <div>
                      <dt className="text-xs text-muted">Mã nhân viên đợt</dt>
                      <dd className="mt-0.5 break-all font-mono font-semibold text-foreground">
                        {sanitizeWorkerSensitiveText(episode.employee_code)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted">Hình thức lao động</dt>
                      <dd className="mt-0.5 font-medium text-foreground">
                        {episode.labor_type_display
                          ? sanitizeWorkerSensitiveText(episode.labor_type_display)
                          : "Chưa cập nhật"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted">Thời gian</dt>
                      <dd className="mt-0.5 flex items-center gap-1.5 font-medium text-foreground">
                        <CalendarRange
                          className="h-3.5 w-3.5 shrink-0 text-muted"
                          aria-hidden
                        />
                        <span>{periodLabel}</span>
                      </dd>
                    </div>
                  </dl>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs text-muted">
                    <span>
                      Xác minh lúc: {formatWorkerDateVi(episode.verified_at)}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-expanded={isExpanded}
                      onClick={() => void toggleDetail(episode.entry_id)}
                    >
                      {isExpanded ? (
                        <>
                          <ChevronUp className="h-3.5 w-3.5" aria-hidden />
                          Thu gọn chi tiết
                        </>
                      ) : (
                        <>
                          <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                          Xem chi tiết đợt
                        </>
                      )}
                    </Button>
                  </div>

                  {isExpanded && detailState ? (
                    <div
                      className="space-y-3 rounded-xl border border-border bg-surface-muted/30 p-3 text-xs sm:text-sm"
                      data-testid={`worker-episode-detail-${episode.entry_id}`}
                    >
                      {detailState.kind === "loading" ? (
                        <p role="status" className="text-muted">
                          Đang tải chi tiết đợt làm việc…
                        </p>
                      ) : null}

                      {detailState.kind === "error" ? (
                        <Alert tone="error" role="alert" title="Không tải được chi tiết">
                          <p>{detailState.message}</p>
                        </Alert>
                      ) : null}

                      {detailState.kind === "loaded" ? (
                        <div className="space-y-3">
                          <dl className="grid gap-2 sm:grid-cols-2">
                            {detailState.detail.team_name ? (
                              <div>
                                <dt className="text-xs text-muted">Đội / Nhóm</dt>
                                <dd className="font-medium text-foreground">
                                  {sanitizeWorkerSensitiveText(
                                    detailState.detail.team_name,
                                  )}
                                </dd>
                              </div>
                            ) : null}
                            {detailState.detail.recruiter_name ? (
                              <div>
                                <dt className="text-xs text-muted">Người phụ trách</dt>
                                <dd className="font-medium text-foreground">
                                  {sanitizeWorkerSensitiveText(
                                    detailState.detail.recruiter_name,
                                  )}
                                </dd>
                              </div>
                            ) : null}
                            {detailState.detail.payment ? (
                              <div className="sm:col-span-2">
                                <dt className="text-xs text-muted">Tài khoản thanh toán</dt>
                                <dd className="font-mono text-foreground">
                                  {[
                                    detailState.detail.payment.bank_name,
                                    detailState.detail.payment.account_number_masked,
                                    detailState.detail.payment.account_holder_name,
                                  ]
                                    .filter(Boolean)
                                    .map((part) => sanitizeWorkerSensitiveText(part))
                                    .join(" · ") || "Đã khai báo"}
                                </dd>
                              </div>
                            ) : null}
                          </dl>

                          {detailState.detail.employment_status_history.length > 0 ? (
                            <div className="space-y-1.5 border-t border-border/60 pt-2.5">
                              <p className="text-xs font-semibold uppercase tracking-wider text-muted">
                                Diễn biến trạng thái làm việc (
                                {detailState.detail.employment_status_history.length})
                              </p>
                              <ol className="space-y-1.5">
                                {detailState.detail.employment_status_history.map(
                                  (ev) => (
                                    <li
                                      key={ev.event_id}
                                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-surface px-3 py-2 text-xs"
                                    >
                                      <div className="flex flex-wrap items-center gap-2">
                                        <WorkerEmploymentStatusBadge status={ev.status} />
                                        {ev.leave_reason_text ? (
                                          <span className="text-muted">
                                            {sanitizeWorkerSensitiveText(
                                              ev.leave_reason_text,
                                            )}
                                          </span>
                                        ) : null}
                                      </div>
                                      <span className="font-mono text-muted">
                                        {ev.effective_date
                                          ? formatWorkerDateVi(ev.effective_date)
                                          : formatWorkerDateVi(ev.applied_at)}
                                      </span>
                                    </li>
                                  ),
                                )}
                              </ol>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </article>
              </Card>
            );
          })}
        </div>
      ) : null}
    </WorkerPortalShell>
  );
}

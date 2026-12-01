"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Briefcase, CalendarRange, Lock } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  fetchWorkerPortalHistory,
  type WorkerPortalClientResult,
} from "@/lib/worker-portal/client";
import {
  sanitizeWorkerSensitiveText,
  type WorkerPortalEpisode,
  type WorkerPortalHistory,
} from "@/lib/worker-portal/contract";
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
  | { kind: "loaded"; episodes: readonly WorkerPortalEpisode[] }
  | { kind: "network_error"; message: string }
  | { kind: "session_expired"; message: string }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string };

export function filterVerifiedWorkerEpisodes(
  episodes: readonly WorkerPortalEpisode[],
): readonly WorkerPortalEpisode[] {
  return episodes.filter((episode) => episode.verified === true);
}

export function resolveWorkerHistoryLoadState(
  result: WorkerPortalClientResult<WorkerPortalHistory>,
): WorkerHistoryLoadState {
  if (result.ok) {
    const verified = filterVerifiedWorkerEpisodes(result.data.episodes);
    return verified.length > 0
      ? { kind: "loaded", episodes: verified }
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
      if (
        result.code === "ENTRY_NOT_FOUND" ||
        result.code === "WORKER_NOT_FOUND"
      ) {
        return { kind: "empty" };
      }
      return { kind: "error", message: result.message };
    case "stale_profile":
    case "error":
      return { kind: "error", message: result.message };
  }
}

export function WorkerHistoryView({
  attendanceEnabled = false,
  initialState,
  fetchHistory = fetchWorkerPortalHistory,
}: {
  attendanceEnabled?: boolean;
  initialState?: WorkerHistoryLoadState;
  fetchHistory?: () => Promise<WorkerPortalClientResult<WorkerPortalHistory>>;
}) {
  const [state, setState] = useState<WorkerHistoryLoadState>(
    initialState ?? { kind: "loading" },
  );
  const [reloadToken, setReloadToken] = useState(0);

  const reload = useCallback(() => {
    setState({ kind: "loading" });
    setReloadToken((value) => value + 1);
  }, []);

  useEffect(() => {
    if (initialState && reloadToken === 0) return;
    let active = true;
    void (async () => {
      const result = await fetchHistory();
      if (!active) return;
      setState(resolveWorkerHistoryLoadState(result));
    })();
    return () => {
      active = false;
    };
  }, [fetchHistory, initialState, reloadToken]);

  return (
    <WorkerPortalShell
      title="Lịch sử làm việc"
      description="Danh sách các đợt làm việc đã xác minh và lịch sử chuyển dự án của bạn."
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
          Chỉ các đợt làm việc đã được xác minh trên hệ thống mới hiển thị tại đây.
          Nếu có sai lệch ngày vào làm hoặc dự án, vui lòng liên hệ quản lý dự án.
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
          <p className="text-xs font-medium uppercase tracking-wider text-muted">
            Tổng cộng {state.episodes.length} đợt làm việc đã xác minh
          </p>

          {state.episodes.map((episode, index) => {
            const transfers = episode.project_transfers ?? [];
            const periodLabel = `${formatWorkerDateVi(episode.first_work_date)} → ${
              episode.leave_date
                ? formatWorkerDateVi(episode.leave_date)
                : "Đến nay"
            }`;
            return (
              <Card key={episode.entry_id} className="space-y-4">
                <article
                  aria-label={`Đợt làm việc ${index + 1}: ${sanitizeWorkerSensitiveText(episode.project_display)}`}
                  className="space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2.5">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 text-xs font-medium text-primary">
                        <Briefcase className="h-3.5 w-3.5 shrink-0" aria-hidden />
                        <span>Đợt #{index + 1}</span>
                      </div>
                      <h2 className="text-base font-semibold tracking-tight text-[var(--navy)] break-words">
                        {sanitizeWorkerSensitiveText(episode.project_display)}
                      </h2>
                    </div>
                    <WorkerEmploymentStatusBadge status={episode.status} />
                  </div>

                  <dl className="grid gap-2.5 rounded-xl border border-border/60 bg-surface-muted/40 p-3 text-sm sm:grid-cols-3">
                    <div>
                      <dt className="text-xs text-muted">Mã nhân viên đợt</dt>
                      <dd className="mt-0.5 font-mono font-semibold text-foreground break-all">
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

                  {transfers.length > 0 ? (
                    <div className="space-y-2 border-t border-border/60 pt-3">
                      <p className="text-xs font-semibold uppercase tracking-wider text-muted">
                        Mốc chuyển dự án ({transfers.length})
                      </p>
                      <ol className="space-y-2">
                        {transfers.map((transfer, transferIdx) => (
                          <li
                            key={`${episode.entry_id}-transfer-${transferIdx}`}
                            className="flex flex-col gap-1 rounded-lg border border-border/60 bg-surface px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between sm:text-sm"
                          >
                            <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                              <span>
                                {sanitizeWorkerSensitiveText(
                                  transfer.from_project_display,
                                )}
                              </span>
                              <ArrowRight
                                className="h-3.5 w-3.5 shrink-0 text-primary"
                                aria-hidden
                              />
                              <span>
                                {sanitizeWorkerSensitiveText(
                                  transfer.to_project_display,
                                )}
                              </span>
                            </div>
                            <span className="font-mono text-xs text-muted">
                              {formatWorkerDateVi(transfer.changed_at)}
                            </span>
                          </li>
                        ))}
                      </ol>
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

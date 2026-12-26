"use client";
/* eslint-disable @next/next/no-img-element */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Banknote,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Image as ImageIcon,
  Lock,
  RefreshCw,
  Wallet,
} from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  ImageLightboxDialog,
  type ImageLightboxTarget,
} from "@/components/ui/image-lightbox-dialog";
import {
  fetchWorkerPortalSalaryAdvances,
  type WorkerPortalClientResult,
  type WorkerPortalSalaryAdvanceEvidenceKind,
  type WorkerPortalSalaryAdvanceItem,
  type WorkerPortalSalaryAdvanceList,
} from "@/lib/worker-portal/client";
import {
  WorkerPortalEmpty,
  WorkerPortalForbidden,
  WorkerPortalLoading,
  WorkerPortalNetworkError,
  WorkerPortalSessionExpired,
  WorkerPortalShell,
  formatWorkerDateVi,
} from "./worker-portal-shell";

export type WorkerSalaryAdvancesLoadState =
  | { kind: "loading" }
  | { kind: "loaded"; data: WorkerPortalSalaryAdvanceList }
  | { kind: "network_error"; message: string }
  | { kind: "session_expired"; message: string }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string };

export function resolveWorkerSalaryAdvancesLoadState(
  result: WorkerPortalClientResult<WorkerPortalSalaryAdvanceList>,
): WorkerSalaryAdvancesLoadState {
  if (result.ok) {
    return { kind: "loaded", data: result.data };
  }
  switch (result.kind) {
    case "session_expired":
      return { kind: "session_expired", message: result.message };
    case "forbidden":
      return { kind: "forbidden", message: result.message };
    case "network_error":
      return { kind: "network_error", message: result.message };
    default:
      return { kind: "error", message: result.message };
  }
}

export function formatSalaryAdvanceVnd(rawAmount: string): string {
  try {
    const value = BigInt(rawAmount);
    const formatted = value
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return `${formatted} ₫`;
  } catch {
    return `${rawAmount} ₫`;
  }
}

export function formatSalaryAdvanceMonthVi(month: string): string {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!match) return month;
  return `Tháng ${match[2]}/${match[1]}`;
}

export function formatEvidenceSizeLabel(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  const kb = sizeBytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function resolveSalaryAdvanceStatusMeta(
  item: Pick<WorkerPortalSalaryAdvanceItem, "is_disbursed" | "request_state">,
): {
  label: string;
  tone: "success" | "info" | "warning" | "danger" | "neutral";
} {
  if (item.is_disbursed) {
    return { label: "Đã nhận ứng", tone: "success" };
  }
  switch (item.request_state) {
    case "APPROVED":
      return { label: "Đã duyệt (chờ chi)", tone: "info" };
    case "HANDLED_EXTERNALLY":
      return { label: "Đã xử lý ngoài", tone: "neutral" };
    case "REJECTED":
      return { label: "Từ chối", tone: "danger" };
    case "NEEDS_INFO":
      return { label: "Cần bổ sung", tone: "warning" };
    case "OPEN":
    default:
      return { label: "Chờ duyệt", tone: "warning" };
  }
}

export function resolveEvidenceKindLabel(
  kind: WorkerPortalSalaryAdvanceEvidenceKind,
): string {
  return kind === "BANK_TRANSFER_RECEIPT"
    ? "Biên lai chuyển khoản"
    : "Ảnh trao tiền mặt";
}

function formatPaymentMethodLabel(method: "CASH" | "BANK_TRANSFER"): string {
  return method === "BANK_TRANSFER" ? "Chuyển khoản" : "Tiền mặt";
}

export function WorkerSalaryAdvancesWorkspace({
  attendanceEnabled = false,
  initialState,
  fetchSalaryAdvances = fetchWorkerPortalSalaryAdvances,
}: {
  attendanceEnabled?: boolean;
  initialState?: WorkerSalaryAdvancesLoadState;
  fetchSalaryAdvances?: (params?: {
    month?: string | null;
    page?: number;
    pageSize?: number;
  }) => Promise<WorkerPortalClientResult<WorkerPortalSalaryAdvanceList>>;
}) {
  const [selectedMonth, setSelectedMonth] = useState<string>("ALL");
  const [page, setPage] = useState(1);
  const [state, setState] = useState<WorkerSalaryAdvancesLoadState>(
    initialState ?? { kind: "loading" },
  );
  const [reloadToken, setReloadToken] = useState(0);
  const [lightboxTarget, setLightboxTarget] =
    useState<ImageLightboxTarget | null>(null);
  const skipInitialRef = useRef(Boolean(initialState));

  const reload = useCallback(() => {
    setState({ kind: "loading" });
    setReloadToken((value) => value + 1);
  }, []);

  useEffect(() => {
    if (skipInitialRef.current) {
      skipInitialRef.current = false;
      return;
    }
    let active = true;
    void (async () => {
      const result = await fetchSalaryAdvances({
        month: selectedMonth === "ALL" ? null : selectedMonth,
        page,
        pageSize: 25,
      });
      if (!active) return;
      setState(resolveWorkerSalaryAdvancesLoadState(result));
    })();
    return () => {
      active = false;
    };
  }, [fetchSalaryAdvances, page, reloadToken, selectedMonth]);

  const handleSelectMonth = (month: string) => {
    if (month === selectedMonth) return;
    setState({ kind: "loading" });
    setSelectedMonth(month);
    setPage(1);
  };

  const totalPages =
    state.kind === "loaded"
      ? Math.max(1, Math.ceil(state.data.total / state.data.page_size))
      : 1;

  return (
    <WorkerPortalShell
      title="Lịch sử ứng lương"
      description="Theo dõi các phiếu tạm ứng lương, trạng thái chi trả và ảnh chứng từ đã xác nhận."
      badge={
        <StatusBadge tone="neutral">
          <Lock className="h-3 w-3" aria-hidden />
          <span>Chỉ đọc</span>
        </StatusBadge>
      }
      activeTab="salary-advances"
      attendanceEnabled={attendanceEnabled}
    >
      <Alert tone="info" title="Minh bạch tạm ứng lương">
        <p>
          Chỉ các phiếu ứng lương thuộc hồ sơ đã xác minh của bạn mới hiển thị
          tại đây. Bấm vào ảnh chứng từ để phóng to và đối chiếu.
        </p>
      </Alert>

      {state.kind === "loading" ? (
        <WorkerPortalLoading label="Đang tải lịch sử ứng lương…" />
      ) : null}

      {state.kind === "session_expired" ? (
        <WorkerPortalSessionExpired
          nextPath="/worker/salary-advances"
          message={state.message}
        />
      ) : null}

      {state.kind === "forbidden" ? (
        <WorkerPortalForbidden message={state.message} />
      ) : null}

      {state.kind === "network_error" || state.kind === "error" ? (
        <WorkerPortalNetworkError
          title="Không tải được lịch sử ứng lương"
          message={state.message}
          onRetry={reload}
        />
      ) : null}

      {state.kind === "loaded" ? (
        <div
          className="flex flex-col gap-4"
          data-worker-salary-advances="true"
        >
          {/* KPI Summary Cards */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Card className="p-4">
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-medium text-muted">
                  Tổng đã nhận ứng
                </span>
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" aria-hidden />
                </span>
              </div>
              <p className="mt-2 font-mono text-lg font-semibold tabular-nums text-foreground">
                {formatSalaryAdvanceVnd(
                  state.data.summary.disbursed_amount_vnd,
                )}
              </p>
              <p className="mt-0.5 text-xs text-muted">
                {state.data.summary.disbursed_count} phiếu đã chi
              </p>
            </Card>

            <Card className="p-4">
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-medium text-muted">Đã duyệt</span>
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Wallet className="h-4 w-4" aria-hidden />
                </span>
              </div>
              <p className="mt-2 font-mono text-lg font-semibold tabular-nums text-foreground">
                {formatSalaryAdvanceVnd(
                  state.data.summary.approved_amount_vnd,
                )}
              </p>
              <p className="mt-0.5 text-xs text-muted">
                {state.data.summary.approved_count} phiếu đã duyệt
              </p>
            </Card>

            <Card className="p-4">
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-medium text-muted">
                  Tháng này
                </span>
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-500/10 text-sky-700 dark:text-sky-400">
                  <CalendarDays className="h-4 w-4" aria-hidden />
                </span>
              </div>
              <p className="mt-2 font-mono text-lg font-semibold tabular-nums text-foreground">
                {formatSalaryAdvanceVnd(
                  state.data.summary.this_month_amount_vnd,
                )}
              </p>
              <p className="mt-0.5 text-xs text-muted">
                Đã duyệt / xử lý trong tháng
              </p>
            </Card>

            <Card className="p-4">
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-medium text-muted">
                  Chờ xử lý
                </span>
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-400">
                  <Clock className="h-4 w-4" aria-hidden />
                </span>
              </div>
              <p className="mt-2 font-mono text-lg font-semibold tabular-nums text-foreground">
                {state.data.summary.pending_count}
              </p>
              <p className="mt-0.5 text-xs text-muted">
                Phiếu đang chờ xem xét
              </p>
            </Card>
          </div>

          {/* Month Filter & Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <label
                htmlFor="worker-sa-month-select"
                className="text-xs font-medium uppercase tracking-wider text-muted"
              >
                Kỳ tháng:
              </label>
              <select
                id="worker-sa-month-select"
                value={selectedMonth}
                onChange={(event) => handleSelectMonth(event.target.value)}
                className="h-8 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="ALL">Tất cả các tháng</option>
                {state.data.available_months.map((m) => (
                  <option key={m} value={m}>
                    {formatSalaryAdvanceMonthVi(m)}
                  </option>
                ))}
              </select>

              {state.data.available_months.length > 0 ? (
                <div className="hidden flex-wrap items-center gap-1.5 sm:flex">
                  <button
                    type="button"
                    onClick={() => handleSelectMonth("ALL")}
                    className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                      selectedMonth === "ALL"
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-surface text-muted hover:text-foreground"
                    }`}
                  >
                    Tất cả
                  </button>
                  {state.data.available_months.slice(0, 6).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => handleSelectMonth(m)}
                      className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                        selectedMonth === m
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-surface text-muted hover:text-foreground"
                      }`}
                    >
                      {formatSalaryAdvanceMonthVi(m)}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs text-muted">
                {state.data.total} phiếu
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={reload}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                Làm mới
              </Button>
            </div>
          </div>

          {/* Empty State */}
          {state.data.items.length === 0 ? (
            <WorkerPortalEmpty
              title={
                selectedMonth === "ALL"
                  ? "Chưa có phiếu tạm ứng lương"
                  : `Không có phiếu ứng lương trong ${formatSalaryAdvanceMonthVi(selectedMonth)}`
              }
              description={
                selectedMonth === "ALL"
                  ? "Khi có yêu cầu tạm ứng lương thuộc hồ sơ đã xác minh của bạn, thông tin và ảnh chứng từ sẽ hiển thị tại đây."
                  : "Hãy chọn tháng khác hoặc xem tất cả các tháng để kiểm tra lịch sử ứng lương."
              }
            />
          ) : (
            <div className="flex flex-col gap-3">
              {state.data.items.map((item) => {
                const status = resolveSalaryAdvanceStatusMeta(item);
                const isBank = item.payment_method === "BANK_TRANSFER";
                return (
                  <Card
                    key={item.request_id}
                    className="p-4"
                    data-voucher-code={item.voucher_code}
                  >
                    <div className="flex flex-col gap-3">
                      {/* Header Row */}
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-semibold text-foreground">
                              {item.voucher_code}
                            </span>
                            <StatusBadge tone={status.tone} dot>
                              {status.label}
                            </StatusBadge>
                          </div>
                          <p className="mt-1 text-xs text-muted">
                            {item.project_name} · Mã NV:{" "}
                            <span className="font-mono text-foreground">
                              {item.employee_code}
                            </span>
                          </p>
                        </div>

                        <div className="text-right">
                          <p className="font-mono text-lg font-bold tabular-nums text-foreground">
                            {formatSalaryAdvanceVnd(item.requested_amount_vnd)}
                          </p>
                          <p className="text-xs text-muted">
                            Ngày: {formatWorkerDateVi(item.effective_date)}
                          </p>
                        </div>
                      </div>

                      {/* Metadata Row */}
                      <div className="flex flex-wrap items-center gap-2 border-t border-border/70 pt-2.5 text-xs text-muted">
                        <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/30 px-2 py-0.5 font-medium text-foreground">
                          {isBank ? (
                            <CreditCard className="h-3.5 w-3.5" aria-hidden />
                          ) : (
                            <Banknote className="h-3.5 w-3.5" aria-hidden />
                          )}
                          {formatPaymentMethodLabel(item.payment_method)}
                        </span>
                        {item.disbursed_at ? (
                          <span>
                            Đã chi lúc:{" "}
                            <span className="font-medium text-foreground">
                              {formatWorkerDateVi(item.disbursed_at)}
                            </span>
                          </span>
                        ) : item.decided_at ? (
                          <span>
                            Duyệt lúc:{" "}
                            <span className="font-medium text-foreground">
                              {formatWorkerDateVi(item.decided_at)}
                            </span>
                          </span>
                        ) : (
                          <span>
                            Tạo lúc:{" "}
                            <span className="font-medium text-foreground">
                              {formatWorkerDateVi(item.created_at)}
                            </span>
                          </span>
                        )}
                      </div>

                      {/* Evidence Photos */}
                      {item.evidence_photos.length > 0 ? (
                        <div className="border-t border-border/70 pt-2.5">
                          <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted">
                            <ImageIcon className="h-3.5 w-3.5" aria-hidden />
                            <span>
                              Ảnh chứng từ ({item.evidence_photos.length})
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-6">
                            {item.evidence_photos.map((photo) => {
                              const kindLabel = resolveEvidenceKindLabel(
                                photo.evidence_kind,
                              );
                              const title = `${item.voucher_code} — ${kindLabel} (v${photo.version})`;
                              const subtitle = `${formatSalaryAdvanceVnd(item.requested_amount_vnd)} · ${formatEvidenceSizeLabel(photo.size_bytes)} · ${formatWorkerDateVi(photo.uploaded_at)}`;
                              return (
                                <button
                                  key={`${item.request_id}-ev-${photo.version}`}
                                  type="button"
                                  onClick={() =>
                                    setLightboxTarget({
                                      src: photo.preview_url,
                                      alt: title,
                                      title,
                                      subtitle,
                                    })
                                  }
                                  className="group relative overflow-hidden rounded-lg border border-border bg-muted/30 text-left transition hover:border-primary focus:outline-none focus:ring-2 focus:ring-primary/40"
                                >
                                  <img
                                    src={photo.preview_url}
                                    alt={title}
                                    loading="lazy"
                                    className="h-24 w-full object-cover transition-transform duration-150 group-hover:scale-105"
                                  />
                                  <div className="flex items-center justify-between gap-1 bg-surface/95 px-2 py-1 text-[10px] text-muted">
                                    <span className="truncate font-medium text-foreground">
                                      v{photo.version}
                                    </span>
                                    <span className="shrink-0">
                                      {formatEvidenceSizeLabel(
                                        photo.size_bytes,
                                      )}
                                    </span>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}

          {/* Pagination */}
          {totalPages > 1 ? (
            <div className="flex items-center justify-end gap-2 pt-1">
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
      ) : null}

      <ImageLightboxDialog
        target={lightboxTarget}
        onClose={() => setLightboxTarget(null)}
      />
    </WorkerPortalShell>
  );
}

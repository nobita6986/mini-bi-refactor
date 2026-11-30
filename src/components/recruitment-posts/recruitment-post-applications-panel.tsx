"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { JOB_APPLICATIONS_CHANGED_EVENT } from "@/components/app-shell/application-notifications-control";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DATA_TABLE_CLASS,
  DATA_TABLE_HEAD_CLASS,
  DATA_TABLE_ROW_CLASS,
  DATA_TABLE_TD_CLASS,
  DATA_TABLE_TH_CLASS,
  DataTableContainer,
} from "@/components/ui/data-table";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { FormDialog } from "@/components/ui/form-dialog";
import { OffsetPager } from "@/components/ui/offset-pager";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  APPLICATION_EXPORT_ROW_LIMIT,
  APPLICATION_READ_STATUSES,
  DEFAULT_APPLICATION_PAGE_SIZE,
  projectApplicationList,
  projectApplicationOpen,
  type ApplicationListItem,
  type ApplicationOpenResponse,
  type ApplicationPostOption,
  type ApplicationReadStatus,
} from "@/lib/recruitment-posts/applications-contract";
import {
  RECRUITMENT_POST_STATUS_BADGE_LABELS,
  classifyRecruitmentPostAccessLoss,
  createLatestRequestTracker,
  formatRecruitmentPostTimestampVi,
  type LatestRequestTracker,
  type RecruitmentPostAccessLossKind,
} from "@/lib/recruitment-posts/recruitment-post-ui-model";

const FILTER_SELECT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-surface px-2.5 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-60";

const FILTER_DATE_INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-surface px-2.5 text-sm font-mono tabular-nums text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-60";

export const APPLICATION_MASKED_PII_LABEL = "Mở đơn để xem thông tin";

export type ApplicationsInboxFilterState = {
  readonly briefId: string;
  readonly dateFrom: string;
  readonly dateTo: string;
  readonly readStatus: ApplicationReadStatus;
};

export const EMPTY_APPLICATIONS_INBOX_FILTERS: ApplicationsInboxFilterState =
  Object.freeze({
    briefId: "",
    dateFrom: "",
    dateTo: "",
    readStatus: "ALL",
  });

export type ApplicationsPanelInitialTestState = {
  readonly filters?: ApplicationsInboxFilterState;
  readonly page?: number;
  readonly items?: ApplicationListItem[];
  readonly postOptions?: ApplicationPostOption[];
  readonly totalCount?: number;
  readonly totalPages?: number;
  readonly unreadCount?: number;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly exporting?: boolean;
  readonly exportError?: string | null;
  readonly openedApplication?: ApplicationOpenResponse["application"] | null;
  readonly openingId?: string | null;
  readonly openError?: string | null;
};

function hasActiveApplicationFilters(
  filters: ApplicationsInboxFilterState,
): boolean {
  return (
    filters.briefId !== "" ||
    filters.dateFrom !== "" ||
    filters.dateTo !== "" ||
    filters.readStatus !== "ALL"
  );
}

function buildApplicationsListQueryUrl(
  filters: ApplicationsInboxFilterState,
  page: number,
): string {
  const params = new URLSearchParams();
  if (filters.briefId) params.set("brief_id", filters.briefId);
  if (filters.dateFrom) params.set("date_from", filters.dateFrom);
  if (filters.dateTo) params.set("date_to", filters.dateTo);
  if (filters.readStatus !== "ALL") params.set("read_status", filters.readStatus);
  if (page > 1) params.set("page", String(page));
  params.set("page_size", String(DEFAULT_APPLICATION_PAGE_SIZE));
  const qs = params.toString();
  return qs
    ? `/api/recruitment-posts/applications?${qs}`
    : "/api/recruitment-posts/applications";
}

function extractFilenameFromHeader(headerValue: string | null): string {
  if (headerValue) {
    const match = /filename\*?=(?:UTF-8''|")?([^";]+)"?/i.exec(headerValue);
    if (match?.[1]) {
      const cleaned = match[1].trim();
      if (cleaned.length > 0 && !cleaned.includes("/") && !cleaned.includes("\\")) {
        return cleaned;
      }
    }
  }
  return `don-ung-tuyen-${new Date().toISOString().slice(0, 10)}.xlsx`;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

function readErrorCode(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const code = (payload as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

export function RecruitmentPostApplicationsPanel({
  initialApplicationId = null,
  onAccessRevoked,
  initialStateForTest,
}: {
  initialApplicationId?: string | null;
  onAccessRevoked: (loss: RecruitmentPostAccessLossKind) => void;
  initialStateForTest?: ApplicationsPanelInitialTestState;
}) {
  const [filters, setFilters] = useState<ApplicationsInboxFilterState>(
    () => initialStateForTest?.filters ?? EMPTY_APPLICATIONS_INBOX_FILTERS,
  );
  const [page, setPage] = useState<number>(() => initialStateForTest?.page ?? 1);
  const [items, setItems] = useState<ApplicationListItem[]>(
    () => initialStateForTest?.items ?? [],
  );
  const [postOptions, setPostOptions] = useState<ApplicationPostOption[]>(
    () => initialStateForTest?.postOptions ?? [],
  );
  const [totalCount, setTotalCount] = useState<number>(
    () => initialStateForTest?.totalCount ?? 0,
  );
  const [totalPages, setTotalPages] = useState<number>(
    () => initialStateForTest?.totalPages ?? 1,
  );
  const [unreadCount, setUnreadCount] = useState<number>(
    () => initialStateForTest?.unreadCount ?? 0,
  );
  const [loading, setLoading] = useState<boolean>(
    () => initialStateForTest?.loading ?? true,
  );
  const [error, setError] = useState<string | null>(
    () => initialStateForTest?.error ?? null,
  );
  const [exporting, setExporting] = useState<boolean>(
    () => initialStateForTest?.exporting ?? false,
  );
  const [exportError, setExportError] = useState<string | null>(
    () => initialStateForTest?.exportError ?? null,
  );
  const [openedApplication, setOpenedApplication] = useState<
    ApplicationOpenResponse["application"] | null
  >(() => initialStateForTest?.openedApplication ?? null);
  const [openingId, setOpeningId] = useState<string | null>(
    () => initialStateForTest?.openingId ?? null,
  );
  const [openError, setOpenError] = useState<string | null>(
    () => initialStateForTest?.openError ?? null,
  );

  const listTrackerRef = useRef<LatestRequestTracker | null>(null);
  const listInFlightRef = useRef(false);
  const itemsCountRef = useRef(items.length);
  const filtersRef = useRef(filters);
  const pageRef = useRef(page);
  const lastDeepLinkedIdRef = useRef<string | null>(null);

  useEffect(() => {
    itemsCountRef.current = items.length;
  }, [items.length]);

  useEffect(() => {
    filtersRef.current = filters;
    pageRef.current = page;
  }, [filters, page]);

  const getListTracker = () => {
    if (!listTrackerRef.current) {
      listTrackerRef.current = createLatestRequestTracker();
    }
    return listTrackerRef.current;
  };

  const loadApplications = useCallback(
    async (nextFilters: ApplicationsInboxFilterState, nextPage: number) => {
      if (nextFilters.dateFrom && nextFilters.dateTo && nextFilters.dateFrom > nextFilters.dateTo) {
        listInFlightRef.current = false;
        setLoading(false);
        setError("Ngày bắt đầu không được lớn hơn ngày kết thúc.");
        return;
      }

      const ticket = getListTracker().begin();
      listInFlightRef.current = true;
      setLoading(true);
      setError(null);

      try {
        const response = await fetch(
          buildApplicationsListQueryUrl(nextFilters, nextPage),
          {
            method: "GET",
            cache: "no-store",
            credentials: "same-origin",
            signal: ticket.signal,
          },
        );
        if (!ticket.isCurrent()) return;

        const rawPayload = (await response.json().catch(() => null)) as {
          ok?: unknown;
          data?: unknown;
        } | null;
        if (!ticket.isCurrent()) return;

        const errorCode = readErrorCode(rawPayload);
        const accessLoss = classifyRecruitmentPostAccessLoss(
          response.status,
          errorCode,
        );
        if (accessLoss) {
          listInFlightRef.current = false;
          onAccessRevoked(accessLoss);
          return;
        }

        if (!response.ok || !rawPayload || rawPayload.ok !== true) {
          listInFlightRef.current = false;
          setLoading(false);
          setError("Không thể tải danh sách đơn ứng tuyển lúc này.");
          return;
        }

        const projected = projectApplicationList(rawPayload.data);
        if (!projected) {
          listInFlightRef.current = false;
          setLoading(false);
          setError("Dữ liệu đơn ứng tuyển trả về không hợp lệ.");
          return;
        }

        listInFlightRef.current = false;
        setLoading(false);
        setError(null);
        setItems(projected.items);
        setPostOptions(projected.post_options);
        setTotalCount(projected.pagination.total_count);
        setTotalPages(Math.max(1, projected.pagination.total_pages));
        setUnreadCount(projected.unread_count);
      } catch (err) {
        if (
          (err instanceof DOMException && err.name === "AbortError") ||
          !ticket.isCurrent()
        ) {
          return;
        }
        listInFlightRef.current = false;
        setLoading(false);
        setError("Không thể kết nối để tải đơn ứng tuyển. Vui lòng thử lại.");
      }
    },
    [onAccessRevoked],
  );

  useEffect(() => {
    if (initialStateForTest) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadApplications(filters, page);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [filters, page, loadApplications, initialStateForTest]);

  useEffect(() => {
    return () => {
      listTrackerRef.current?.cancelAll();
    };
  }, []);

  const handleOpenApplication = useCallback(
    async (applicationId: string) => {
      if (!applicationId || openingId === applicationId) return;
      setOpeningId(applicationId);
      setOpenError(null);

      try {
        const response = await fetch(
          `/api/recruitment-posts/applications/${encodeURIComponent(applicationId)}/open`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: "{}",
          },
        );
        const rawPayload = (await response.json().catch(() => null)) as {
          ok?: unknown;
          data?: unknown;
        } | null;

        const errorCode = readErrorCode(rawPayload);
        const accessLoss = classifyRecruitmentPostAccessLoss(
          response.status,
          errorCode,
        );
        if (accessLoss) {
          onAccessRevoked(accessLoss);
          return;
        }

        if (response.status === 404 || errorCode === "APPLICATION_NOT_FOUND") {
          setOpenError("Không tìm thấy đơn ứng tuyển này hoặc bạn không có quyền xem.");
          return;
        }

        if (!response.ok || !rawPayload || rawPayload.ok !== true) {
          setOpenError("Chưa thể mở chi tiết đơn ứng tuyển. Vui lòng thử lại.");
          return;
        }

        const projected = projectApplicationOpen(rawPayload.data);
        if (!projected) {
          setOpenError("Dữ liệu chi tiết đơn ứng tuyển không hợp lệ.");
          return;
        }

        const hadInFlightList = listInFlightRef.current;
        getListTracker().cancelAll();
        listInFlightRef.current = false;

        setOpenedApplication(projected.application);
        setUnreadCount(projected.unread_count);
        setItems((prev) =>
          prev.map((row) =>
            row.application_id === projected.application.application_id
              ? projected.application
              : row,
          ),
        );
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent(JOB_APPLICATIONS_CHANGED_EVENT));
        }
        if (hadInFlightList || itemsCountRef.current === 0) {
          void loadApplications(filtersRef.current, pageRef.current);
        }
      } catch {
        setOpenError("Lỗi kết nối khi mở đơn ứng tuyển. Vui lòng thử lại.");
      } finally {
        setOpeningId(null);
      }
    },
    [loadApplications, onAccessRevoked, openingId],
  );

  useEffect(() => {
    if (initialStateForTest) return;
    const normalized = initialApplicationId?.trim() || null;
    if (!normalized) {
      lastDeepLinkedIdRef.current = null;
      return;
    }
    if (lastDeepLinkedIdRef.current === normalized) return;
    lastDeepLinkedIdRef.current = normalized;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void handleOpenApplication(normalized);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [initialApplicationId, handleOpenApplication, initialStateForTest]);

  const handleExportExcel = useCallback(async () => {
    if (exporting) return;
    setExporting(true);
    setExportError(null);

    try {
      const response = await fetch("/api/recruitment-posts/applications/export", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          brief_id: filters.briefId || null,
          date_from: filters.dateFrom || null,
          date_to: filters.dateTo || null,
          read_status: filters.readStatus,
        }),
      });

      if (!response.ok) {
        const rawPayload = await response.json().catch(() => null);
        const errorCode = readErrorCode(rawPayload);
        const accessLoss = classifyRecruitmentPostAccessLoss(
          response.status,
          errorCode,
        );
        if (accessLoss) {
          onAccessRevoked(accessLoss);
          return;
        }
        if (errorCode === "APPLICATION_EXPORT_ROW_LIMIT_EXCEEDED") {
          setExportError(
            `Số lượng đơn vượt quá giới hạn xuất ${APPLICATION_EXPORT_ROW_LIMIT.toLocaleString("vi-VN")} dòng. Vui lòng thu hẹp bộ lọc.`,
          );
          return;
        }
        setExportError("Không thể xuất file Excel lúc này. Vui lòng thử lại.");
        return;
      }

      const blob = await response.blob();
      const filename = extractFilenameFromHeader(
        response.headers.get("content-disposition"),
      );
      triggerBlobDownload(blob, filename);
    } catch {
      setExportError("Lỗi kết nối khi xuất file Excel. Vui lòng thử lại.");
    } finally {
      setExporting(false);
    }
  }, [exporting, filters, onAccessRevoked]);

  const hasFilters = useMemo(
    () => hasActiveApplicationFilters(filters),
    [filters],
  );

  return (
    <div data-testid="recruitment-posts-applications-panel" className="space-y-4">
      <FilterToolbar
        dataTestId="applications-filter-toolbar"
        actions={
          <>
            {hasFilters ? (
              <Button
                type="button"
                variant="secondary"
                size="md"
                data-testid="applications-clear-filters"
                onClick={() => {
                  setFilters(EMPTY_APPLICATIONS_INBOX_FILTERS);
                  setPage(1);
                }}
              >
                Xóa bộ lọc
              </Button>
            ) : null}
            <Button
              type="button"
              variant="primary"
              size="md"
              data-testid="applications-export-excel"
              loading={exporting}
              disabled={exporting}
              onClick={() => void handleExportExcel()}
            >
              {exporting ? "Đang xuất Excel…" : "Xuất Excel"}
            </Button>
          </>
        }
        summary={
          <span>
            Tổng{" "}
            <strong className="font-mono tabular-nums text-foreground">
              {totalCount}
            </strong>{" "}
            đơn ứng tuyển ·{" "}
            <strong className="font-mono tabular-nums text-primary">
              {unreadCount}
            </strong>{" "}
            chưa đọc
          </span>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <label
              htmlFor="applications-filter-post"
              className="font-medium text-muted"
            >
              Tin tuyển
            </label>
            <select
              id="applications-filter-post"
              data-testid="applications-filter-post"
              value={filters.briefId}
              onChange={(event) => {
                setFilters((prev) => ({ ...prev, briefId: event.target.value }));
                setPage(1);
              }}
              className={FILTER_SELECT_CLASS}
            >
              <option value="">Tất cả tin tuyển</option>
              {postOptions.map((option) => (
                <option key={option.brief_id} value={option.brief_id}>
                  {option.customer_name} · {option.industrial_park_name}
                  {option.status === "WITHDRAWN" ? " (Đã rút)" : ""} (
                  {option.application_count})
                </option>
              ))}
            </select>
          </div>

          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <label
              htmlFor="applications-filter-date-from"
              className="font-medium text-muted"
            >
              Từ ngày
            </label>
            <input
              id="applications-filter-date-from"
              data-testid="applications-filter-date-from"
              type="date"
              value={filters.dateFrom}
              max={filters.dateTo || undefined}
              onChange={(event) => {
                setFilters((prev) => ({
                  ...prev,
                  dateFrom: event.target.value,
                }));
                setPage(1);
              }}
              className={FILTER_DATE_INPUT_CLASS}
            />
          </div>

          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <label
              htmlFor="applications-filter-date-to"
              className="font-medium text-muted"
            >
              Đến ngày
            </label>
            <input
              id="applications-filter-date-to"
              data-testid="applications-filter-date-to"
              type="date"
              value={filters.dateTo}
              min={filters.dateFrom || undefined}
              onChange={(event) => {
                setFilters((prev) => ({
                  ...prev,
                  dateTo: event.target.value,
                }));
                setPage(1);
              }}
              className={FILTER_DATE_INPUT_CLASS}
            />
          </div>

          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <label
              htmlFor="applications-filter-read-status"
              className="font-medium text-muted"
            >
              Trạng thái đọc
            </label>
            <select
              id="applications-filter-read-status"
              data-testid="applications-filter-read-status"
              value={filters.readStatus}
              onChange={(event) => {
                const next = event.target.value as ApplicationReadStatus;
                if ((APPLICATION_READ_STATUSES as readonly string[]).includes(next)) {
                  setFilters((prev) => ({ ...prev, readStatus: next }));
                  setPage(1);
                }
              }}
              className={FILTER_SELECT_CLASS}
            >
              <option value="ALL">Tất cả</option>
              <option value="UNREAD">Chưa đọc</option>
              <option value="READ">Đã đọc</option>
            </select>
          </div>
        </div>
      </FilterToolbar>

      {exportError ? (
        <StatusBanner
          tone="error"
          title="Không thể xuất Excel đơn ứng tuyển"
          dataTestId="applications-export-error"
        >
          {exportError}
        </StatusBanner>
      ) : null}

      {openError ? (
        <StatusBanner
          tone="error"
          title="Không thể mở đơn ứng tuyển"
          dataTestId="applications-open-error"
        >
          {openError}
        </StatusBanner>
      ) : null}

      {error ? (
        <StatusBanner
          tone="error"
          title="Không thể tải đơn ứng tuyển"
          dataTestId="applications-list-error"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{error}</span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void loadApplications(filters, page)}
            >
              Thử lại
            </Button>
          </div>
        </StatusBanner>
      ) : null}

      {loading ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="applications-loading"
          className="rounded-xl border border-border bg-surface p-8 text-center text-sm text-muted"
        >
          Đang tải danh sách đơn ứng tuyển…
        </div>
      ) : null}

      {!loading && !error && items.length === 0 ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="applications-empty"
          className="rounded-xl border border-border bg-surface p-8 text-center text-sm text-muted"
        >
          {hasFilters
            ? "Không có đơn ứng tuyển nào khớp bộ lọc hiện tại."
            : "Chưa có ứng viên nào nộp đơn qua cổng việc làm cho các tin tuyển của bạn."}
        </div>
      ) : null}

      {!loading && items.length > 0 ? (
        <DataTableContainer
          dataTestId="applications-table-container"
          footer={
            <OffsetPager
              page={page}
              pageCount={totalPages}
              total={totalCount}
              onPageChange={(nextPage) => setPage(nextPage)}
            />
          }
        >
          <table className={DATA_TABLE_CLASS}>
            <thead className={DATA_TABLE_HEAD_CLASS}>
              <tr>
                <th className={DATA_TABLE_TH_CLASS}>Tin tuyển</th>
                <th className={DATA_TABLE_TH_CLASS}>Họ và tên</th>
                <th className={DATA_TABLE_TH_CLASS}>Số điện thoại</th>
                <th className={DATA_TABLE_TH_CLASS}>Thời điểm gửi</th>
                <th className={DATA_TABLE_TH_CLASS}>Trạng thái đọc</th>
                <th className={DATA_TABLE_TH_CLASS}>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const isUnread = item.read_at === null;
                const isOpening = openingId === item.application_id;
                return (
                  <tr
                    key={item.application_id}
                    data-testid={`application-row-${item.application_id}`}
                    className={DATA_TABLE_ROW_CLASS}
                  >
                    <td data-label="Tin tuyển" className={DATA_TABLE_TD_CLASS}>
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-foreground">
                            {item.customer_name}
                          </span>
                          {item.post_status === "WITHDRAWN" ? (
                            <Badge tone="neutral">Đã rút</Badge>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted">
                          {item.industrial_park_name} · {item.province_name}
                        </p>
                      </div>
                    </td>
                    <td data-label="Họ và tên" className={DATA_TABLE_TD_CLASS}>
                      {isUnread || item.applicant_name === null ? (
                        <span className="italic text-muted">
                          {APPLICATION_MASKED_PII_LABEL}
                        </span>
                      ) : (
                        <span className="font-medium text-foreground">
                          {item.applicant_name}
                        </span>
                      )}
                    </td>
                    <td data-label="Số điện thoại" className={DATA_TABLE_TD_CLASS}>
                      {isUnread || item.applicant_phone === null ? (
                        <span className="italic text-muted">
                          {APPLICATION_MASKED_PII_LABEL}
                        </span>
                      ) : (
                        <a
                          href={`tel:${item.applicant_phone}`}
                          className="font-mono tabular-nums font-semibold text-primary hover:underline"
                        >
                          {item.applicant_phone}
                        </a>
                      )}
                    </td>
                    <td data-label="Thời điểm gửi" className={DATA_TABLE_TD_CLASS}>
                      <span className="font-mono tabular-nums text-xs text-muted">
                        {formatRecruitmentPostTimestampVi(item.submitted_at)}
                      </span>
                    </td>
                    <td data-label="Trạng thái đọc" className={DATA_TABLE_TD_CLASS}>
                      <Badge tone={isUnread ? "warning" : "success"} dot>
                        {isUnread ? "Chưa đọc" : "Đã đọc"}
                      </Badge>
                    </td>
                    <td data-label="Thao tác" className={DATA_TABLE_TD_CLASS}>
                      <Button
                        type="button"
                        size="sm"
                        variant={isUnread ? "primary" : "secondary"}
                        data-testid={`application-open-btn-${item.application_id}`}
                        loading={isOpening}
                        disabled={isOpening}
                        onClick={() => void handleOpenApplication(item.application_id)}
                      >
                        {isOpening
                          ? "Đang mở…"
                          : isUnread
                            ? "Mở đơn"
                            : "Xem chi tiết"}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </DataTableContainer>
      ) : null}

      <FormDialog
        open={openedApplication !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setOpenedApplication(null);
        }}
        title="Chi tiết đơn ứng tuyển"
        description={
          openedApplication
            ? `${openedApplication.customer_name} · ${openedApplication.industrial_park_name} · ${openedApplication.province_name}`
            : undefined
        }
        descriptionId="application-detail-dialog-description"
        closeAriaLabel="Đóng chi tiết đơn ứng tuyển"
        dataTestId="application-detail-dialog"
      >
        {openedApplication ? (
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-lg bg-surface-muted/75 px-3 py-2">
              <dt className="text-[11px] uppercase tracking-wider text-muted">
                Họ và tên
              </dt>
              <dd className="mt-0.5 text-sm font-semibold text-foreground">
                {openedApplication.applicant_name}
              </dd>
            </div>
            <div className="rounded-lg bg-surface-muted/75 px-3 py-2">
              <dt className="text-[11px] uppercase tracking-wider text-muted">
                Số điện thoại
              </dt>
              <dd className="mt-0.5 text-sm font-mono tabular-nums font-semibold">
                <a
                  href={`tel:${openedApplication.applicant_phone}`}
                  className="text-primary hover:underline"
                >
                  {openedApplication.applicant_phone}
                </a>
              </dd>
            </div>
            <div className="rounded-lg bg-surface-muted/75 px-3 py-2 sm:col-span-2">
              <dt className="text-[11px] uppercase tracking-wider text-muted">
                Tin tuyển
              </dt>
              <dd className="mt-0.5 text-sm text-foreground">
                {openedApplication.customer_name} ·{" "}
                {openedApplication.industrial_park_name} ·{" "}
                {openedApplication.province_name}
              </dd>
            </div>
            <div className="rounded-lg bg-surface-muted/75 px-3 py-2">
              <dt className="text-[11px] uppercase tracking-wider text-muted">
                Trạng thái tin
              </dt>
              <dd className="mt-1">
                <Badge
                  tone={
                    openedApplication.post_status === "PUBLISHED"
                      ? "success"
                      : "neutral"
                  }
                >
                  {RECRUITMENT_POST_STATUS_BADGE_LABELS[
                    openedApplication.post_status
                  ]}
                </Badge>
              </dd>
            </div>
            <div className="rounded-lg bg-surface-muted/75 px-3 py-2">
              <dt className="text-[11px] uppercase tracking-wider text-muted">
                Thời điểm gửi
              </dt>
              <dd className="mt-0.5 text-sm font-mono tabular-nums text-foreground">
                {formatRecruitmentPostTimestampVi(openedApplication.submitted_at)}
              </dd>
            </div>
            <div className="rounded-lg bg-surface-muted/75 px-3 py-2 sm:col-span-2">
              <dt className="text-[11px] uppercase tracking-wider text-muted">
                Thời điểm đã đọc
              </dt>
              <dd className="mt-0.5 text-sm font-mono tabular-nums text-foreground">
                {formatRecruitmentPostTimestampVi(openedApplication.read_at)}
              </dd>
            </div>
          </dl>
        ) : null}
      </FormDialog>
    </div>
  );
}

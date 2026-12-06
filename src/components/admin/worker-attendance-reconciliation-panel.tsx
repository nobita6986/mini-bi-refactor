"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useRouter } from "next/navigation";

import { ResponsiveTableRegion } from "@/components/partner/partner-ui-shared";
import { EmptyState } from "@/components/reporting/empty-state";
import { ErrorState } from "@/components/reporting/error-state";
import { Alert } from "@/components/ui/alert";
import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import {
  DATA_TABLE_HEAD_CLASS,
  DATA_TABLE_ROW_CLASS,
  DATA_TABLE_TD_CLASS,
  DATA_TABLE_TH_CLASS,
} from "@/components/ui/data-table";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { useNotify } from "@/components/ui/notify-provider";
import { OffsetPager } from "@/components/ui/offset-pager";
import {
  ATTENDANCE_BUSINESS_TIMEZONE,
  ATTENDANCE_REPORT_MAX_RANGE_DAYS,
  firstDayOfIsoMonth,
  getVietnamTodayIsoDate,
  isValidIsoCalendarDate,
  shiftIsoDateDays,
} from "@/lib/attendance/attendance-report-contract";
import { cn } from "@/lib/utils";
import {
  WORKER_ATTENDANCE_REPORT_DEFAULT_PAGE_SIZE,
  WORKER_ATTENDANCE_SHIFT_STATUSES,
  WORKER_ATTENDANCE_SHIFT_STATUS_LABELS,
  formatWorkerShiftDateVi,
  formatWorkerShiftTimeVi,
  type WorkerAttendanceReconciliationPage,
  type WorkerAttendanceReconciliationProjectOption,
  type WorkerAttendanceShiftStatus,
} from "@/lib/worker-attendance/reconciliation-contract";

type FilterState = {
  fromDate: string;
  toDate: string;
  projectId: string;
  search: string;
  status: "" | WorkerAttendanceShiftStatus;
};

type AppliedFilterState = FilterState & {
  page: number;
};

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; data: WorkerAttendanceReconciliationPage }
  | { kind: "denied"; detail: string }
  | { kind: "error"; detail: string };

const FILTER_CONTROL_CLASS =
  "block min-h-11 sm:min-h-10 w-full min-w-0 max-w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground " +
  "placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 " +
  "disabled:cursor-not-allowed disabled:opacity-60";

const VI_INTEGER = new Intl.NumberFormat("vi-VN");
const SAFE_XLSX_FILENAME_RE = /^[A-Za-z0-9._-]+\.xlsx$/;

const SHIFT_STATUS_TONES: Readonly<Record<WorkerAttendanceShiftStatus, BadgeTone>> = {
  COMPLETED: "success",
  OPEN: "info",
  MISSING_CHECKOUT: "danger",
  PROJECT_CHANGED_MID_SHIFT: "warning",
};

function extractApiErrorCode(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null || !("code" in payload)) {
    return null;
  }
  const code = (payload as { code: unknown }).code;
  return typeof code === "string" && code.trim() !== "" ? code.trim() : null;
}

function validateDateRange(fromDate: string, toDate: string): string | null {
  if (!isValidIsoCalendarDate(fromDate) || !isValidIsoCalendarDate(toDate)) {
    return "Ngày lọc không hợp lệ (định dạng dd/mm/yyyy).";
  }
  if (fromDate > toDate) {
    return "Ngày bắt đầu không được lớn hơn ngày kết thúc.";
  }
  const startMs = Date.parse(`${fromDate}T00:00:00Z`);
  const endMs = Date.parse(`${toDate}T00:00:00Z`);
  const diffDays = Math.round((endMs - startMs) / 86_400_000);
  if (diffDays > ATTENDANCE_REPORT_MAX_RANGE_DAYS) {
    return `Khoảng ngày tra cứu tối đa là ${ATTENDANCE_REPORT_MAX_RANGE_DAYS} ngày.`;
  }
  return null;
}

function buildReconciliationParams(
  filters: FilterState,
  pagination?: { page: number; pageSize: number },
): URLSearchParams {
  const params = new URLSearchParams({
    from_date: filters.fromDate,
    to_date: filters.toDate,
  });
  if (filters.projectId !== "") {
    params.set("project_id", filters.projectId);
  }
  const trimmedSearch = filters.search.trim();
  if (trimmedSearch !== "") {
    params.set("search", trimmedSearch);
  }
  if (filters.status !== "") {
    params.set("status", filters.status);
  }
  if (pagination) {
    params.set("page", String(pagination.page));
    params.set("page_size", String(pagination.pageSize));
  }
  return params;
}

function mapWorkerAttendanceApiError(
  status: number,
  code: string | null,
  isExport = false,
): string {
  if (status === 403 || code === "WORKER_ATTENDANCE_ACCESS_DENIED" || code === "ACTOR_DISABLED") {
    return "Bạn không có quyền truy cập báo cáo chấm công NLĐ hoặc dự án đã chọn.";
  }
  if (status === 422 || code === "WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED") {
    return "Số ca vượt quá giới hạn xuất Excel tối đa (10.000 dòng). Vui lòng thu hẹp bộ lọc ngày hoặc dự án.";
  }
  if (code === "WORKER_ATTENDANCE_RANGE_INVALID") {
    return `Khoảng ngày lọc không hợp lệ (tối đa ${ATTENDANCE_REPORT_MAX_RANGE_DAYS} ngày).`;
  }
  if (status === 400 || code === "WORKER_ATTENDANCE_INVALID" || code === "WORKER_ATTENDANCE_PAGINATION_INVALID") {
    return "Tham số lọc không hợp lệ. Vui lòng kiểm tra lại ngày, dự án hoặc từ khóa tìm kiếm.";
  }
  if (status === 404 || code === "NOT_FOUND") {
    return "Tính năng báo cáo chấm công NLĐ hiện đang tắt trên hệ thống.";
  }
  return isExport
    ? "Không thể xuất tệp Excel chấm công NLĐ. Vui lòng thử lại."
    : "Không thể tải báo cáo chấm công NLĐ. Vui lòng thử lại.";
}

function resolveExportFilename(
  contentDisposition: string | null,
  fromDate: string,
  toDate: string,
): string {
  const match = contentDisposition?.match(/filename="?([^";]+)"?/i);
  const candidate = match?.[1]?.trim() ?? "";
  if (SAFE_XLSX_FILENAME_RE.test(candidate) && !candidate.includes("..")) {
    return candidate;
  }
  return `cham-cong-nld-${fromDate}_${toDate}.xlsx`;
}

function isReconciliationPagePayload(
  payload: unknown,
): payload is { ok: true } & WorkerAttendanceReconciliationPage {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "ok" in payload &&
    (payload as { ok: unknown }).ok === true &&
    "items" in payload &&
    Array.isArray((payload as { items: unknown }).items) &&
    "summary" in payload &&
    "pagination" in payload
  );
}

export type WorkerAttendanceReconciliationPanelProps = {
  loginRedirectPath?: string;
  initialPageData?: WorkerAttendanceReconciliationPage | null;
};

export function WorkerAttendanceReconciliationPanel({
  loginRedirectPath = "/admin/attendance",
  initialPageData = null,
}: WorkerAttendanceReconciliationPanelProps) {
  const router = useRouter();
  const notify = useNotify();
  const baseId = useId();
  const tableCaptionId = `${baseId}-table-caption`;

  const today = getVietnamTodayIsoDate();
  const defaultFrom = shiftIsoDateDays(today, -6);

  const initialFilters: FilterState = {
    fromDate: initialPageData?.from_date ?? defaultFrom,
    toDate: initialPageData?.to_date ?? today,
    projectId: initialPageData?.project_id ?? "",
    search: initialPageData?.search ?? "",
    status: initialPageData?.status ?? "",
  };

  const [draft, setDraft] = useState<FilterState>(initialFilters);
  const [applied, setApplied] = useState<AppliedFilterState>({
    ...initialFilters,
    page: initialPageData?.pagination.page ?? 1,
  });
  const [reloadToken, setReloadToken] = useState(0);
  const [filterError, setFilterError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const [loadState, setLoadState] = useState<LoadState>(
    initialPageData
      ? { kind: "ready", data: initialPageData }
      : { kind: "loading" },
  );
  const [lastData, setLastData] = useState<WorkerAttendanceReconciliationPage | null>(
    initialPageData,
  );
  const [knownProjects, setKnownProjects] = useState<
    readonly WorkerAttendanceReconciliationProjectOption[]
  >(initialPageData?.available_projects ?? []);
  const skipInitialFetchRef = useRef(Boolean(initialPageData));

  useEffect(() => {
    if (skipInitialFetchRef.current) {
      skipInitialFetchRef.current = false;
      return;
    }

    const controller = new AbortController();
    void (async () => {
      const params = buildReconciliationParams(applied, {
        page: applied.page,
        pageSize: WORKER_ATTENDANCE_REPORT_DEFAULT_PAGE_SIZE,
      });

      try {
        const response = await fetch(
          `/api/worker-attendance/reconciliation?${params.toString()}`,
          {
            method: "GET",
            cache: "no-store",
            credentials: "same-origin",
            signal: controller.signal,
            headers: { Accept: "application/json" },
          },
        );
        if (controller.signal.aborted) return;

        if (response.status === 401) {
          router.replace(`/login?next=${encodeURIComponent(loginRedirectPath)}`);
          return;
        }

        const payload: unknown = await response.json().catch(() => null);
        const code = extractApiErrorCode(payload);

        if (response.status === 403) {
          setLoadState({
            kind: "denied",
            detail: mapWorkerAttendanceApiError(response.status, code),
          });
          return;
        }

        if (response.ok && isReconciliationPagePayload(payload)) {
          setLastData(payload);
          if (Array.isArray(payload.available_projects) && payload.available_projects.length > 0) {
            setKnownProjects(payload.available_projects);
          }
          setLoadState({ kind: "ready", data: payload });
          return;
        }

        setLoadState({
          kind: "error",
          detail: mapWorkerAttendanceApiError(response.status, code),
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setLoadState({
          kind: "error",
          detail: "Không thể kết nối máy chủ để tải báo cáo chấm công NLĐ.",
        });
      }
    })();

    return () => controller.abort();
  }, [applied, loginRedirectPath, reloadToken, router]);

  const activeData = loadState.kind === "ready" ? loadState.data : lastData;
  const isFetching = loadState.kind === "loading";
  const projects =
    activeData?.available_projects && activeData.available_projects.length > 0
      ? activeData.available_projects
      : knownProjects;

  const requestReload = useCallback(() => {
    setExportError(null);
    setLoadState({ kind: "loading" });
    setReloadToken((v) => v + 1);
  }, []);

  function commitFilters(next: FilterState) {
    setFilterError(null);
    setExportError(null);
    setLoadState({ kind: "loading" });
    setApplied({ ...next, page: 1 });
  }

  function handlePreset(preset: "today" | "7d" | "30d" | "month") {
    const currentToday = getVietnamTodayIsoDate();
    let nextFrom = currentToday;
    if (preset === "7d") nextFrom = shiftIsoDateDays(currentToday, -6);
    else if (preset === "30d") nextFrom = shiftIsoDateDays(currentToday, -29);
    else if (preset === "month") nextFrom = firstDayOfIsoMonth(currentToday);

    const nextDraft: FilterState = {
      ...draft,
      fromDate: nextFrom,
      toDate: currentToday,
    };
    setDraft(nextDraft);
    commitFilters(nextDraft);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validationError = validateDateRange(draft.fromDate, draft.toDate);
    if (validationError) {
      setFilterError(validationError);
      return;
    }
    commitFilters(draft);
  }

  function handleReset() {
    const currentToday = getVietnamTodayIsoDate();
    const reset: FilterState = {
      fromDate: shiftIsoDateDays(currentToday, -6),
      toDate: currentToday,
      projectId: "",
      search: "",
      status: "",
    };
    setDraft(reset);
    commitFilters(reset);
  }

  async function handleExportExcel() {
    if (exporting) return;
    const validationError = validateDateRange(applied.fromDate, applied.toDate);
    if (validationError) {
      setFilterError(validationError);
      return;
    }

    setExporting(true);
    setExportError(null);
    const params = buildReconciliationParams(applied);

    try {
      const response = await fetch(
        `/api/worker-attendance/reconciliation/export?${params.toString()}`,
        {
          method: "GET",
          cache: "no-store",
          credentials: "same-origin",
        },
      );

      if (response.status === 401) {
        router.replace(`/login?next=${encodeURIComponent(loginRedirectPath)}`);
        return;
      }

      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null);
        const code = extractApiErrorCode(payload);
        const msg = mapWorkerAttendanceApiError(response.status, code, true);
        setExportError(msg);
        notify.error({ title: "Không thể xuất Excel", description: msg });
        return;
      }

      const blob = await response.blob();
      const filename = resolveExportFilename(
        response.headers.get("content-disposition"),
        applied.fromDate,
        applied.toDate,
      );
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);

      notify.success({
        title: "Đã xuất Excel chấm công NLĐ",
        description: `Tệp ${filename} đã được tải xuống.`,
      });
    } catch {
      const msg = "Không thể kết nối máy chủ khi xuất Excel chấm công NLĐ.";
      setExportError(msg);
      notify.error({ title: "Lỗi xuất Excel", description: msg });
    } finally {
      setExporting(false);
    }
  }

  if (loadState.kind === "denied") {
    return <ErrorState title="Không có quyền truy cập" detail={loadState.detail} />;
  }

  if (loadState.kind === "error" && !activeData) {
    return (
      <div className="space-y-4">
        <ErrorState title="Không tải được báo cáo chấm công NLĐ" detail={loadState.detail} />
        <div>
          <Button type="button" variant="secondary" onClick={requestReload}>
            Thử tải lại
          </Button>
        </div>
      </div>
    );
  }

  const summary = activeData?.summary;
  const pagination = activeData?.pagination;
  const items = activeData?.items ?? [];

  return (
    <div className="space-y-5" data-testid="worker-attendance-reconciliation-panel">
      <form onSubmit={handleSubmit}>
        <FilterToolbar
          dataTestId="worker-attendance-filter-toolbar"
          summary={
            <>
              <span>
                Kỳ lọc:{" "}
                <strong className="font-mono text-foreground">
                  {formatWorkerShiftDateVi(activeData?.from_date ?? applied.fromDate)}
                </strong>{" "}
                –{" "}
                <strong className="font-mono text-foreground">
                  {formatWorkerShiftDateVi(activeData?.to_date ?? applied.toDate)}
                </strong>
              </span>
              <span>Múi giờ nghiệp vụ: {ATTENDANCE_BUSINESS_TIMEZONE}</span>
            </>
          }
        >
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor={`${baseId}-from`} className="text-xs font-medium text-muted">
                  Từ ngày
                </label>
                <input
                  id={`${baseId}-from`}
                  type="date"
                  value={draft.fromDate}
                  onChange={(event) =>
                    setDraft((cur) => ({ ...cur, fromDate: event.target.value }))
                  }
                  className={FILTER_CONTROL_CLASS}
                />
              </div>

              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor={`${baseId}-to`} className="text-xs font-medium text-muted">
                  Đến ngày
                </label>
                <input
                  id={`${baseId}-to`}
                  type="date"
                  value={draft.toDate}
                  onChange={(event) =>
                    setDraft((cur) => ({ ...cur, toDate: event.target.value }))
                  }
                  className={FILTER_CONTROL_CLASS}
                />
              </div>

              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor={`${baseId}-project`} className="text-xs font-medium text-muted">
                  Dự án
                </label>
                <select
                  id={`${baseId}-project`}
                  value={draft.projectId}
                  onChange={(event) =>
                    setDraft((cur) => ({ ...cur, projectId: event.target.value }))
                  }
                  className={FILTER_CONTROL_CLASS}
                >
                  <option value="">Tất cả dự án</option>
                  {projects.map((project) => (
                    <option key={project.project_id} value={project.project_id}>
                      {project.display_name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor={`${baseId}-status`} className="text-xs font-medium text-muted">
                  Trạng thái
                </label>
                <select
                  id={`${baseId}-status`}
                  value={draft.status}
                  onChange={(event) =>
                    setDraft((cur) => ({
                      ...cur,
                      status: event.target.value as "" | WorkerAttendanceShiftStatus,
                    }))
                  }
                  className={FILTER_CONTROL_CLASS}
                >
                  <option value="">Tất cả</option>
                  {WORKER_ATTENDANCE_SHIFT_STATUSES.map((statusKey) => (
                    <option key={statusKey} value={statusKey}>
                      {WORKER_ATTENDANCE_SHIFT_STATUS_LABELS[statusKey]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor={`${baseId}-search`} className="text-xs font-medium text-muted">
                  Tên hoặc Mã NLĐ
                </label>
                <input
                  id={`${baseId}-search`}
                  type="search"
                  enterKeyHint="search"
                  maxLength={100}
                  placeholder="Nhập tên hoặc mã NLĐ…"
                  value={draft.search}
                  onChange={(event) =>
                    setDraft((cur) => ({ ...cur, search: event.target.value }))
                  }
                  className={FILTER_CONTROL_CLASS}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isFetching}
                  onClick={() => handlePreset("today")}
                >
                  Hôm nay
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isFetching}
                  onClick={() => handlePreset("7d")}
                >
                  7 ngày
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isFetching}
                  onClick={() => handlePreset("30d")}
                >
                  30 ngày
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isFetching}
                  onClick={() => handlePreset("month")}
                >
                  Tháng này
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={isFetching}
                >
                  Áp dụng
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={isFetching}
                  onClick={handleReset}
                >
                  Đặt lại
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={isFetching}
                  onClick={requestReload}
                >
                  Làm mới
                </Button>
                <Button
                  type="button"
                  variant="soft"
                  size="sm"
                  loading={exporting}
                  disabled={isFetching && !activeData}
                  onClick={handleExportExcel}
                >
                  {exporting ? "Đang xuất..." : "Xuất Excel"}
                </Button>
              </div>
            </div>
          </div>
        </FilterToolbar>
      </form>

      {filterError ? (
        <Alert tone="error" role="alert" title="Bộ lọc chưa hợp lệ">
          <p>{filterError}</p>
        </Alert>
      ) : null}

      {exportError ? (
        <Alert tone="error" role="alert" title="Không thể xuất tệp Excel">
          <p>{exportError}</p>
        </Alert>
      ) : null}

      {loadState.kind === "error" ? (
        <Alert tone="error" role="alert" title="Không thể làm mới dữ liệu">
          <p>{loadState.detail}</p>
        </Alert>
      ) : null}

      {/* Summary KPI cards */}
      <section aria-label="Tổng hợp ca chấm công NLĐ">
        {summary ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <Card className="p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-muted">
                Tổng số ca
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
                {VI_INTEGER.format(summary.total_shifts)}
              </p>
            </Card>
            <Card className="p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-muted">
                Đủ lượt
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                {VI_INTEGER.format(summary.completed_count)}
              </p>
            </Card>
            <Card className="p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-muted">
                Đang trong ca
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-sky-700 dark:text-sky-300">
                {VI_INTEGER.format(summary.open_count)}
              </p>
            </Card>
            <Card className="p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-muted">
                Thiếu lượt Ra
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-rose-700 dark:text-rose-300">
                {VI_INTEGER.format(summary.missing_checkout_count)}
              </p>
            </Card>
            <Card className="col-span-2 p-4 sm:col-span-1">
              <p className="text-xs font-medium uppercase tracking-wide text-muted">
                Đổi dự án giữa ca
              </p>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-amber-700 dark:text-amber-300">
                {VI_INTEGER.format(summary.project_changed_mid_shift_count)}
              </p>
            </Card>
          </div>
        ) : (
          <Card className="p-4">
            <p className="text-sm text-muted">Đang tải số liệu tổng hợp ca chấm công…</p>
          </Card>
        )}
      </section>

      {/* Reconciliation Table */}
      <Card>
        <CardHeader
          title="Bảng đối soát chấm công Người lao động"
          description="Hiển thị dự án lịch sử tại thời điểm chấm Vào, giờ Vào/Ra theo GMT+7 và trạng thái ca làm việc."
        />

        {!activeData && isFetching ? (
          <p role="status" aria-live="polite" className="py-8 text-center text-sm text-muted">
            Đang tải danh sách ca chấm công NLĐ…
          </p>
        ) : items.length === 0 ? (
          <EmptyState
            title="Không có ca chấm công NLĐ phù hợp"
            description="Thử mở rộng khoảng ngày hoặc đặt lại bộ lọc dự án, trạng thái và từ khóa tìm kiếm."
          />
        ) : (
          <>
            <ResponsiveTableRegion
              captionId={tableCaptionId}
              caption="Danh sách đối soát ca chấm công Người lao động"
            >
              <thead className={cn(DATA_TABLE_HEAD_CLASS, "sticky top-0 z-10")}>
                <tr>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Ngày chấm
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Mã NLĐ
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Họ tên
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Dự án
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Giờ Vào
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Giờ Ra
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Trạng thái
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const currentProjectDiffers =
                    Boolean(item.current_entry_project_display_name) &&
                    item.current_entry_project_display_name !== item.project_display_name;
                  const statusTone = SHIFT_STATUS_TONES[item.shift_status] ?? "neutral";
                  const statusLabel =
                    WORKER_ATTENDANCE_SHIFT_STATUS_LABELS[item.shift_status] ??
                    item.shift_status;

                  return (
                    <tr key={item.checkin_event_id} className={DATA_TABLE_ROW_CLASS}>
                      <td data-label="Ngày chấm" className={DATA_TABLE_TD_CLASS}>
                        <span className="font-mono text-sm font-medium tabular-nums text-foreground">
                          {formatWorkerShiftDateVi(item.shift_business_date)}
                        </span>
                      </td>
                      <td data-label="Mã NLĐ" className={DATA_TABLE_TD_CLASS}>
                        <span className="font-mono text-xs sm:text-sm text-foreground">
                          {item.employee_code_snapshot || "—"}
                        </span>
                      </td>
                      <td
                        data-label="Họ tên"
                        data-card-header="true"
                        className={DATA_TABLE_TD_CLASS}
                      >
                        <span className="font-medium text-foreground">
                          {item.worker_full_name || "—"}
                        </span>
                      </td>
                      <td data-label="Dự án" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-0.5">
                          <p className="font-medium text-foreground">
                            {item.project_display_name}
                          </p>
                          {currentProjectDiffers ? (
                            <p
                              className={cn(
                                "text-xs",
                                item.project_changed_mid_shift
                                  ? "text-amber-700 dark:text-amber-300"
                                  : "text-muted",
                              )}
                            >
                              {item.project_changed_mid_shift
                                ? `Đổi dự án giữa ca → ${item.current_entry_project_display_name}`
                                : `Dự án hiện tại: ${item.current_entry_project_display_name}`}
                            </p>
                          ) : null}
                        </div>
                      </td>
                      <td data-label="Giờ Vào" className={DATA_TABLE_TD_CLASS}>
                        <span className="font-mono text-sm tabular-nums text-foreground">
                          {formatWorkerShiftTimeVi(item.checkin_at, item.shift_business_date)}
                        </span>
                      </td>
                      <td data-label="Giờ Ra" className={DATA_TABLE_TD_CLASS}>
                        <span className="font-mono text-sm tabular-nums text-foreground">
                          {formatWorkerShiftTimeVi(item.checkout_at, item.shift_business_date)}
                        </span>
                      </td>
                      <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                        <StatusBadge tone={statusTone} dot>
                          {statusLabel}
                        </StatusBadge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </ResponsiveTableRegion>

            {pagination ? (
              <OffsetPager
                page={pagination.page}
                pageCount={Math.max(1, pagination.total_pages)}
                total={pagination.total_count}
                disabled={isFetching}
                ariaLabel="Phân trang danh sách ca chấm công NLĐ"
                onPageChange={(nextPage) => {
                  setLoadState({ kind: "loading" });
                  setApplied((current) => ({ ...current, page: nextPage }));
                }}
              />
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}

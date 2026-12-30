"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BellRing,
  Copy,
  Edit3,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Smartphone,
  XCircle,
} from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { useNotify } from "@/components/ui/notify-provider";
import { OffsetPager } from "@/components/ui/offset-pager";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import type {
  WorkerNotifCampaignStatus,
  WorkerNotifCategory,
  WorkerNotifFilterOptionsDto,
  WorkerNotificationCampaignDto,
  WorkerNotificationCampaignSummary,
} from "@/lib/worker-notifications/contract";

import { CampaignComposerDialog } from "./campaign-composer-dialog";
import {
  CAMPAIGN_CATEGORY_FILTER_OPTIONS,
  CAMPAIGN_CATEGORY_META,
  CAMPAIGN_STATUS_FILTER_OPTIONS,
  CAMPAIGN_STATUS_META,
  EMPTY_CAMPAIGN_LIST_FILTERS,
  EMPTY_CAMPAIGN_SUMMARY,
  buildAdminCampaignListUrl,
  formatAudienceSummary,
  formatCtrPercent,
  formatVnDateTime,
  workerNotifUiErrorMessage,
  type CampaignListFilters,
  type QuietHoursInfo,
} from "./worker-notifications-ui-model";

const FILTER_CONTROL_CLASS =
  "h-11 min-h-11 w-full min-w-0 rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-60";

const EMPTY_FILTER_OPTIONS: WorkerNotifFilterOptionsDto = {
  provinces: [],
  projects: [],
};

export function WorkerNotificationsWorkspace({
  initialCampaignsForTest,
  initialSummaryForTest,
  initialQuietHoursForTest,
  initialFilterOptionsForTest,
}: {
  initialCampaignsForTest?: WorkerNotificationCampaignDto[];
  initialSummaryForTest?: WorkerNotificationCampaignSummary;
  initialQuietHoursForTest?: QuietHoursInfo | null;
  initialFilterOptionsForTest?: WorkerNotifFilterOptionsDto;
} = {}) {
  const notify = useNotify();

  const [filters, setFilters] = useState<CampaignListFilters>(
    EMPTY_CAMPAIGN_LIST_FILTERS,
  );
  const [qInput, setQInput] = useState("");

  const [items, setItems] = useState<WorkerNotificationCampaignDto[]>(
    () => initialCampaignsForTest ?? [],
  );
  const [summary, setSummary] = useState<WorkerNotificationCampaignSummary>(
    () => initialSummaryForTest ?? EMPTY_CAMPAIGN_SUMMARY,
  );
  const [total, setTotal] = useState(
    () => initialCampaignsForTest?.length ?? 0,
  );
  const [quietHours, setQuietHours] = useState<QuietHoursInfo | null>(
    () => initialQuietHoursForTest ?? null,
  );
  const [filterOptions, setFilterOptions] = useState<WorkerNotifFilterOptionsDto>(
    () => initialFilterOptionsForTest ?? EMPTY_FILTER_OPTIONS,
  );
  const metaLoadedRef = useRef(Boolean(initialFilterOptionsForTest));

  const [loading, setLoading] = useState(!initialCampaignsForTest);
  const [listError, setListError] = useState<string | null>(null);
  const [busyCampaignId, setBusyCampaignId] = useState<string | null>(null);

  const [composerOpen, setComposerOpen] = useState(false);
  const [composerSessionKey, setComposerSessionKey] = useState(0);
  const [editingCampaign, setEditingCampaign] =
    useState<WorkerNotificationCampaignDto | null>(null);
  const [duplicateCampaign, setDuplicateCampaign] =
    useState<WorkerNotificationCampaignDto | null>(null);

  const listAbortRef = useRef<AbortController | null>(null);

  const loadCampaigns = useCallback(async (activeFilters: CampaignListFilters) => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;

    setLoading(true);
    setListError(null);

    const includeMeta = !metaLoadedRef.current;
    const url = buildAdminCampaignListUrl(activeFilters, { includeMeta });

    try {
      const response = await fetch(url, {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;

      const payload = (await response.json().catch(() => null)) as
        | {
            ok?: boolean;
            items?: WorkerNotificationCampaignDto[];
            summary?: WorkerNotificationCampaignSummary;
            total?: number;
            quiet_hours?: QuietHoursInfo;
            filter_options?: WorkerNotifFilterOptionsDto;
            code?: string;
          }
        | null;
      if (controller.signal.aborted) return;

      if (!response.ok || !payload?.ok || !Array.isArray(payload.items)) {
        setLoading(false);
        setListError(workerNotifUiErrorMessage(payload?.code));
        return;
      }

      setItems(payload.items);
      setSummary(payload.summary ?? EMPTY_CAMPAIGN_SUMMARY);
      setTotal(typeof payload.total === "number" ? payload.total : payload.items.length);
      if (payload.quiet_hours) {
        setQuietHours(payload.quiet_hours);
      }
      if (payload.filter_options) {
        setFilterOptions(payload.filter_options);
        metaLoadedRef.current = true;
      }
      setLoading(false);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError" || controller.signal.aborted) {
        return;
      }
      setLoading(false);
      setListError(workerNotifUiErrorMessage("WORKER_NOTIF_UNAVAILABLE"));
    }
  }, []);

  useEffect(() => {
    if (initialCampaignsForTest) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadCampaigns(filters);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [filters, loadCampaigns, initialCampaignsForTest]);

  useEffect(() => {
    return () => {
      listAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const trimmed = qInput.trim();
    if (trimmed === filters.q) return;
    const timer = window.setTimeout(() => {
      setFilters((prev) =>
        prev.q === trimmed ? prev : { ...prev, q: trimmed, page: 1 },
      );
    }, 300);
    return () => {
      window.clearTimeout(timer);
    };
  }, [qInput, filters.q]);

  const handleOpenCreate = () => {
    setEditingCampaign(null);
    setDuplicateCampaign(null);
    setComposerSessionKey((k) => k + 1);
    setComposerOpen(true);
  };

  const handleOpenEdit = (campaign: WorkerNotificationCampaignDto) => {
    setDuplicateCampaign(null);
    setEditingCampaign(campaign);
    setComposerSessionKey((k) => k + 1);
    setComposerOpen(true);
  };

  const handleOpenDuplicate = (campaign: WorkerNotificationCampaignDto) => {
    setEditingCampaign(null);
    setDuplicateCampaign(campaign);
    setComposerSessionKey((k) => k + 1);
    setComposerOpen(true);
  };

  const handleCancelScheduled = async (campaign: WorkerNotificationCampaignDto) => {
    setBusyCampaignId(campaign.campaign_id);
    try {
      const response = await fetch(
        `/api/admin/worker-notifications/${encodeURIComponent(campaign.campaign_id)}/cancel`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expected_version: campaign.version }),
        },
      );
      const payload = (await response.json().catch(() => null)) as
        | { ok?: boolean; code?: string }
        | null;
      if (!response.ok || !payload?.ok) {
        notify.error({ title: workerNotifUiErrorMessage(payload?.code) });
        return;
      }
      notify.success({ title: `Đã hủy lịch gửi chiến dịch "${campaign.title}".` });
      void loadCampaigns(filters);
    } catch {
      notify.error({ title: workerNotifUiErrorMessage("WORKER_NOTIF_UNAVAILABLE") });
    } finally {
      setBusyCampaignId(null);
    }
  };

  const handleQuickTestSend = async (campaign: WorkerNotificationCampaignDto) => {
    setBusyCampaignId(campaign.campaign_id);
    try {
      const response = await fetch(
        `/api/admin/worker-notifications/${encodeURIComponent(campaign.campaign_id)}/test-send`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      const payload = (await response.json().catch(() => null)) as
        | {
            ok?: boolean;
            target_device_count?: number;
            delivery?: { sent?: number };
            code?: string;
          }
        | null;
      if (!response.ok || !payload?.ok) {
        notify.error({ title: workerNotifUiErrorMessage(payload?.code) });
        return;
      }
      notify.success({
        title: `Đã gửi thử "${campaign.title}"`,
        description: `Gửi tới ${payload.delivery?.sent ?? 0}/${payload.target_device_count ?? 0} thiết bị.`,
      });
    } catch {
      notify.error({ title: workerNotifUiErrorMessage("WORKER_NOTIF_UNAVAILABLE") });
    } finally {
      setBusyCampaignId(null);
    }
  };

  const handleResetFilters = () => {
    setQInput("");
    setFilters(EMPTY_CAMPAIGN_LIST_FILTERS);
  };

  const pageCount = Math.max(1, Math.ceil(total / filters.pageSize));
  const overallCtr = formatCtrPercent(
    summary.total_opens,
    summary.total_sent_deliveries,
  );
  const hasActiveFilter =
    Boolean(filters.q) || Boolean(filters.status) || Boolean(filters.category);

  return (
    <PageShell dataTestId="worker-notifications-workspace">
      <PageHeader
        eyebrow="Tuyển dụng · App Việc làm"
        title="Thông báo App Việc làm"
        badge={
          <StatusBadge tone="primary" dot>
            Tách biệt với Bản tin nội bộ
          </StatusBadge>
        }
        description="Gửi thông báo việc hot, phúc lợi và sự kiện tới người lao động & khách vãng lai trên App Việc làm. Theo dõi phễu chuyển đổi từ Đã gửi → Đã mở → Đã ứng tuyển."
        actions={
          <>
            <Button
              variant="outline"
              disabled={loading}
              onClick={() => void loadCampaigns(filters)}
            >
              <RefreshCw
                className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              <span>Làm mới</span>
            </Button>
            <Button
              variant="primary"
              data-testid="worker-notif-create-button"
              onClick={handleOpenCreate}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Tạo thông báo mới</span>
            </Button>
          </>
        }
      />

      {/* Quiet Hours active notice */}
      {quietHours?.is_active ? (
        <StatusBanner
          tone="warning"
          dataTestId="worker-notif-global-quiet-hours"
          title={`Đang trong khung giờ yên tĩnh (${quietHours.window_label})`}
        >
          Các chiến dịch quảng bá bấm gửi ngay trong khung giờ này sẽ tự động hẹn giờ
          vào <strong>{formatVnDateTime(quietHours.next_allowed_at)}</strong> (trừ khi
          chọn bỏ qua giờ yên tĩnh). Thông báo cá nhân công–lương vẫn gửi tức thì.
        </StatusBanner>
      ) : null}

      {/* KPI Funnel Strip */}
      <section
        aria-label="Tổng quan phễu thông báo"
        className="grid grid-cols-2 gap-3 lg:grid-cols-4"
      >
        <Card className="p-4">
          <p className="text-xs font-medium text-muted">Tổng chiến dịch</p>
          <p
            data-testid="worker-notif-kpi-total"
            className="mt-1 font-mono text-2xl font-bold tabular-nums text-[var(--navy)]"
          >
            {summary.total_campaigns.toLocaleString("vi-VN")}
          </p>
          <p className="mt-1 text-xs text-muted">
            {summary.scheduled_campaigns} hẹn giờ · {summary.draft_campaigns} nháp
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-muted">Lượt đã gửi thành công</p>
          <p
            data-testid="worker-notif-kpi-sent"
            className="mt-1 font-mono text-2xl font-bold tabular-nums text-[var(--navy)]"
          >
            {summary.total_sent_deliveries.toLocaleString("vi-VN")}
          </p>
          <p className="mt-1 text-xs text-muted">
            Trên {summary.sent_campaigns.toLocaleString("vi-VN")} chiến dịch đã phát
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-muted">Lượt đã mở (CTR %)</p>
          <p
            data-testid="worker-notif-kpi-opens"
            className="mt-1 font-mono text-2xl font-bold tabular-nums text-primary"
          >
            {summary.total_opens.toLocaleString("vi-VN")}
            <span className="ml-2 text-sm font-semibold">({overallCtr})</span>
          </p>
          <p className="mt-1 text-xs text-muted">Đo bằng sự kiện chạm mở trên App</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-muted">Lượt đã ứng tuyển</p>
          <p
            data-testid="worker-notif-kpi-applies"
            className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-300"
          >
            {summary.total_applies.toLocaleString("vi-VN")}
          </p>
          <p className="mt-1 text-xs text-muted">Gắn trực tiếp qua campaign_id</p>
        </Card>
      </section>

      {/* Search & Status/Category Filter Toolbar */}
      <FilterToolbar
        dataTestId="worker-notif-filter-toolbar"
        summary={
          <>
            <span>
              Hiển thị <strong className="text-foreground">{items.length}</strong> /{" "}
              <strong className="text-foreground">{total}</strong> chiến dịch
            </span>
            <span>Giới hạn chống làm phiền: tối đa 2 tin quảng bá / ngày / thiết bị</span>
          </>
        }
      >
        <search aria-label="Tìm kiếm và lọc chiến dịch thông báo App Việc làm">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setFilters((prev) => ({ ...prev, q: qInput.trim(), page: 1 }));
            }}
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12 lg:items-end"
          >
            <div className="sm:col-span-2 lg:col-span-5 space-y-1">
              <label
                htmlFor="worker-notif-filter-q"
                className="block text-xs font-medium text-muted"
              >
                Từ khóa (tiêu đề, nội dung, đường dẫn)
              </label>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                  aria-hidden="true"
                />
                <input
                  id="worker-notif-filter-q"
                  data-testid="worker-notif-filter-q"
                  type="search"
                  value={qInput}
                  onChange={(e) => setQInput(e.target.value)}
                  placeholder="Tìm kiếm có hoặc không dấu…"
                  className={`${FILTER_CONTROL_CLASS} pl-9`}
                />
              </div>
            </div>

            <div className="lg:col-span-3 space-y-1">
              <label
                htmlFor="worker-notif-filter-status"
                className="block text-xs font-medium text-muted"
              >
                Trạng thái
              </label>
              <select
                id="worker-notif-filter-status"
                data-testid="worker-notif-filter-status"
                value={filters.status}
                onChange={(e) =>
                  setFilters((prev) => ({
                    ...prev,
                    status: e.target.value as "" | WorkerNotifCampaignStatus,
                    page: 1,
                  }))
                }
                className={FILTER_CONTROL_CLASS}
              >
                {CAMPAIGN_STATUS_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.value || "ALL"} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-2 space-y-1">
              <label
                htmlFor="worker-notif-filter-category"
                className="block text-xs font-medium text-muted"
              >
                Phân loại
              </label>
              <select
                id="worker-notif-filter-category"
                data-testid="worker-notif-filter-category"
                value={filters.category}
                onChange={(e) =>
                  setFilters((prev) => ({
                    ...prev,
                    category: e.target.value as "" | WorkerNotifCategory,
                    page: 1,
                  }))
                }
                className={FILTER_CONTROL_CLASS}
              >
                {CAMPAIGN_CATEGORY_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.value || "ALL"} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2 lg:col-span-2">
              <Button
                type="submit"
                variant="primary"
                className="h-11 min-h-11 flex-1"
                data-testid="worker-notif-filter-submit"
              >
                Tìm
              </Button>
              {hasActiveFilter ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-11 min-h-11 px-3"
                  onClick={handleResetFilters}
                  aria-label="Xóa bộ lọc"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                </Button>
              ) : null}
            </div>
          </form>
        </search>
      </FilterToolbar>

      {/* Error banner */}
      {listError ? (
        <StatusBanner
          tone="error"
          dataTestId="worker-notif-list-error"
          onDismiss={() => setListError(null)}
        >
          {listError}
        </StatusBanner>
      ) : null}

      {/* Campaign List & Funnel Table */}
      <Card className="p-0 overflow-hidden">
        {loading ? (
          <div
            data-testid="worker-notif-loading"
            className="flex items-center justify-center gap-2 py-16 text-sm text-muted"
          >
            <RefreshCw className="h-4 w-4 animate-spin text-primary" aria-hidden="true" />
            <span>Đang tải danh sách chiến dịch thông báo…</span>
          </div>
        ) : items.length === 0 ? (
          <div
            data-testid="worker-notif-empty"
            className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center"
          >
            <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <BellRing className="h-6 w-6" aria-hidden="true" />
            </span>
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-[var(--navy)]">
                Chưa có chiến dịch thông báo nào
              </h2>
              <p className="max-w-md text-xs sm:text-sm text-muted">
                {hasActiveFilter
                  ? "Không tìm thấy chiến dịch khớp bộ lọc hiện tại. Hãy thử bỏ lọc hoặc đổi từ khóa."
                  : "Bắt đầu tạo thông báo Job Hot hoặc chương trình phúc lợi để đẩy tới App Việc làm."}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {hasActiveFilter ? (
                <Button variant="outline" onClick={handleResetFilters}>
                  Xóa bộ lọc
                </Button>
              ) : null}
              <Button variant="primary" onClick={handleOpenCreate}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Tạo thông báo mới</span>
              </Button>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table
              data-testid="worker-notif-funnel-table"
              className="r22-report-table w-full min-w-[920px] border-collapse text-left text-sm"
            >
              <thead>
                <tr className="border-b border-border bg-surface-muted/60 text-xs font-semibold uppercase tracking-wide text-muted">
                  <th className="px-4 py-3">Chiến dịch &amp; Nội dung</th>
                  <th className="px-3 py-3">Trạng thái &amp; Thời gian</th>
                  <th className="px-3 py-3 text-right">Đã gửi</th>
                  <th className="px-3 py-3 text-right">Đã mở (CTR %)</th>
                  <th className="px-3 py-3 text-right">Đã ứng tuyển</th>
                  <th className="px-4 py-3 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {items.map((campaign) => {
                  const statusMeta = CAMPAIGN_STATUS_META[campaign.status];
                  const categoryMeta = CAMPAIGN_CATEGORY_META[campaign.category];
                  const isBusy = busyCampaignId === campaign.campaign_id;
                  const canEdit =
                    campaign.status === "DRAFT" || campaign.status === "SCHEDULED";
                  const canCancel = campaign.status === "SCHEDULED";
                  const ctrText =
                    typeof campaign.ctr_percent === "number" &&
                    Number.isFinite(campaign.ctr_percent)
                      ? `${campaign.ctr_percent.toFixed(1)}%`
                      : formatCtrPercent(campaign.open_count, campaign.sent_count);

                  return (
                    <tr
                      key={campaign.campaign_id}
                      data-testid={`worker-notif-row-${campaign.campaign_id}`}
                      className="transition-colors hover:bg-surface-muted/35"
                    >
                      <td className="max-w-md px-4 py-3.5 align-top">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge tone={categoryMeta.tone}>
                            {categoryMeta.label}
                          </StatusBadge>
                          <code className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-[11px] text-primary">
                            {campaign.deep_link_path}
                          </code>
                        </div>
                        <p className="mt-1.5 font-semibold text-[var(--navy)] break-words">
                          {campaign.title}
                        </p>
                        <p className="mt-0.5 line-clamp-2 text-xs text-muted break-words">
                          {campaign.body}
                        </p>
                        <p className="mt-1.5 text-[11px] text-muted">
                          Đối tượng:{" "}
                          <span className="font-medium text-foreground">
                            {formatAudienceSummary(
                              campaign.target_audience,
                              filterOptions,
                            )}
                          </span>
                        </p>
                        {campaign.last_error ? (
                          <p className="mt-1 flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-300">
                            <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span>{campaign.last_error}</span>
                          </p>
                        ) : null}
                      </td>

                      <td className="whitespace-nowrap px-3 py-3.5 align-top">
                        <StatusBadge
                          tone={statusMeta.tone}
                          dot
                          dataTestId={`worker-notif-status-${campaign.campaign_id}`}
                        >
                          {statusMeta.label}
                        </StatusBadge>
                        <div className="mt-1.5 space-y-0.5 text-[11px] text-muted font-mono tabular-nums">
                          {campaign.status === "SCHEDULED" && campaign.scheduled_at ? (
                            <p>Hẹn: {formatVnDateTime(campaign.scheduled_at)}</p>
                          ) : campaign.sent_at ? (
                            <p>Phát: {formatVnDateTime(campaign.sent_at)}</p>
                          ) : (
                            <p>Tạo: {formatVnDateTime(campaign.created_at)}</p>
                          )}
                          {campaign.created_by_display_name ? (
                            <p className="font-sans text-muted">
                              Bởi: {campaign.created_by_display_name}
                            </p>
                          ) : null}
                        </div>
                      </td>

                      {/* Funnel col 1: Đã gửi */}
                      <td className="whitespace-nowrap px-3 py-3.5 text-right align-top font-mono tabular-nums">
                        <p className="font-semibold text-[var(--navy)]">
                          {campaign.sent_count.toLocaleString("vi-VN")}
                          {campaign.target_count > 0 ? (
                            <span className="text-xs font-normal text-muted">
                              {" "}
                              / {campaign.target_count.toLocaleString("vi-VN")}
                            </span>
                          ) : null}
                        </p>
                        {campaign.failed_count > 0 ? (
                          <p className="text-[11px] text-rose-600 dark:text-rose-300">
                            Lỗi: {campaign.failed_count.toLocaleString("vi-VN")}
                          </p>
                        ) : null}
                      </td>

                      {/* Funnel col 2: Đã mở (CTR %) */}
                      <td className="whitespace-nowrap px-3 py-3.5 text-right align-top font-mono tabular-nums">
                        <p className="font-semibold text-primary">
                          {campaign.open_count.toLocaleString("vi-VN")}
                        </p>
                        <p className="text-[11px] text-muted">CTR {ctrText}</p>
                      </td>

                      {/* Funnel col 3: Đã ứng tuyển */}
                      <td className="whitespace-nowrap px-3 py-3.5 text-right align-top font-mono tabular-nums">
                        <p className="font-semibold text-emerald-700 dark:text-emerald-300">
                          {campaign.apply_count.toLocaleString("vi-VN")}
                        </p>
                      </td>

                      {/* Row actions */}
                      <td className="px-4 py-3.5 text-right align-top">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {canEdit ? (
                            <Button
                              size="sm"
                              variant="outline"
                              data-testid={`worker-notif-edit-${campaign.campaign_id}`}
                              disabled={isBusy}
                              onClick={() => handleOpenEdit(campaign)}
                            >
                              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Sửa</span>
                            </Button>
                          ) : null}
                          {canCancel ? (
                            <Button
                              size="sm"
                              variant="danger-outline"
                              data-testid={`worker-notif-cancel-${campaign.campaign_id}`}
                              loading={isBusy}
                              disabled={isBusy}
                              onClick={() => void handleCancelScheduled(campaign)}
                            >
                              <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Hủy hẹn giờ</span>
                            </Button>
                          ) : null}
                          {campaign.status === "DRAFT" ? (
                            <Button
                              size="sm"
                              variant="soft"
                              data-testid={`worker-notif-open-send-${campaign.campaign_id}`}
                              disabled={isBusy}
                              onClick={() => handleOpenEdit(campaign)}
                            >
                              <Send className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Gửi</span>
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            variant="ghost"
                            title="Gửi thử về thiết bị thử nghiệm"
                            data-testid={`worker-notif-test-${campaign.campaign_id}`}
                            disabled={isBusy}
                            onClick={() => void handleQuickTestSend(campaign)}
                          >
                            <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Gửi thử</span>
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            title="Nhân bản thành chiến dịch mới"
                            data-testid={`worker-notif-duplicate-${campaign.campaign_id}`}
                            disabled={isBusy}
                            onClick={() => handleOpenDuplicate(campaign)}
                          >
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Nhân bản</span>
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {!loading && total > 0 ? (
          <div className="px-4 pb-4">
            <OffsetPager
              page={filters.page}
              pageCount={pageCount}
              total={total}
              pageSize={filters.pageSize}
              pageSizeOptions={[10, 20, 50]}
              pageSizeUnitLabel="chiến dịch / trang"
              onPageSizeChange={(nextSize) =>
                setFilters((prev) => ({ ...prev, pageSize: nextSize, page: 1 }))
              }
              onPageChange={(nextPage) =>
                setFilters((prev) => ({ ...prev, page: nextPage }))
              }
            />
          </div>
        ) : null}
      </Card>

      <CampaignComposerDialog
        key={composerSessionKey}
        open={composerOpen}
        onOpenChange={setComposerOpen}
        editingCampaign={editingCampaign}
        duplicateFrom={duplicateCampaign}
        filterOptions={filterOptions}
        quietHours={quietHours}
        onSaved={() => void loadCampaigns(filters)}
      />
    </PageShell>
  );
}

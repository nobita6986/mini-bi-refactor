"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Plus,
  RefreshCw,
  Search,
  XCircle,
} from "lucide-react";

import {
  APPROVAL_DEFAULT_LIMIT,
  projectApprovalCountsResult,
  projectApprovalInboxResult,
  projectApprovalTemplatesResult,
  type ApprovalCountsResult,
  type ApprovalInboxItem,
  type ApprovalInboxResult,
  type ApprovalInboxTab,
  type ApprovalRequestRecord,
  type ApprovalTemplate,
} from "@/lib/approvals/contract";
import { APPROVAL_NOTIFICATIONS_CHANGED_EVENT } from "@/components/app-shell/transfer-notifications-control";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import { formatVnDateTime } from "@/lib/vn-date-format";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import {
  CatalogFilterCombobox,
  type CatalogFilterOption,
} from "@/components/ui/catalog-filter-combobox";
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
import { useNotify } from "@/components/ui/notify-provider";
import { OffsetPager } from "@/components/ui/offset-pager";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import { cn } from "@/lib/utils";
import {
  APPROVAL_REQUEST_STATUS_LABELS,
  APPROVAL_SOURCE_FILTER_OPTIONS,
  APPROVAL_TAB_ITEMS,
  buildApprovalHubPageHref,
  buildApprovalInboxApiUrl,
  buildQuickActionRequest,
  collectProjectFilterOptions,
  extractMetaDisplayRows,
  formatApprovalAmountVnd,
  isDynamicEngineInboxItem,
  parseApprovalHubTabParam,
  resolveApprovalSourceLabel,
  resolveApprovalStatusTone,
  resolveAvailableQuickActions,
  type ApprovalBranchCatalogItem,
  type QuickActionIntent,
} from "./approval-hub-ui-model";
import { ApprovalCreateDialog } from "./approval-create-dialog";
import { ApprovalDelegationsDialog } from "./approval-delegations-dialog";
import { ApprovalDynamicDetailDrawer } from "./approval-dynamic-detail-drawer";
import { ApprovalReconCreateDialog } from "./approval-recon-create-dialog";
import styles from "./approval-hub.module.css";

export type ApprovalHubWorkspaceProps = {
  initialTab?: ApprovalInboxTab;
  initialSourceKind?: string | null;
  initialProjectId?: string | null;
  initialBranchId?: string | null;
  initialSearch?: string | null;
  initialRequestId?: string | null;
  initialInbox?: ApprovalInboxResult | null;
  initialCounts?: ApprovalCountsResult | null;
  initialTemplates?: ApprovalTemplate[] | null;
  initialBranchesForTest?: readonly ApprovalBranchCatalogItem[] | null;
  initialError?: string | null;
};

function makeClientIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `ahub-${crypto.randomUUID()}`;
  }
  return `ahub-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function emptyCounts(): ApprovalCountsResult {
  return {
    action_required_total: 0,
    my_submitted_open: 0,
    monitoring_total: 0,
    by_source: {
      SALARY_ADVANCE: 0,
      LEAVE_REQUEST: 0,
      ATTENDANCE_EXPLANATION: 0,
      CRM_DISPUTE: 0,
      CHANGE_REQUEST: 0,
      WORK_REPORT: 0,
    },
  };
}

export function ApprovalHubWorkspace({
  initialTab = "ACTION_REQUIRED",
  initialSourceKind = null,
  initialProjectId = null,
  initialBranchId = null,
  initialSearch = null,
  initialRequestId = null,
  initialInbox = null,
  initialCounts = null,
  initialTemplates = null,
  initialBranchesForTest = null,
  initialError = null,
}: ApprovalHubWorkspaceProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const notify = useNotify();
  const branding = useOrgBranding();

  const [tabState, setTabState] = useState<ApprovalInboxTab>(initialTab);
  const urlTabParam = searchParams.get("tab");
  const tab = urlTabParam ? parseApprovalHubTabParam(urlTabParam) : tabState;
  const [sourceKind, setSourceKind] = useState<string>(initialSourceKind ?? "");
  const [projectId, setProjectId] = useState<string>(initialProjectId ?? "");
  const [branchId, setBranchId] = useState<string>(
    () => searchParams.get("branch_id") ?? initialBranchId ?? "",
  );
  const [branchOptions, setBranchOptions] = useState<ApprovalBranchCatalogItem[]>(() =>
    initialBranchesForTest ? [...initialBranchesForTest] : [],
  );
  const [searchInput, setSearchInput] = useState<string>(initialSearch ?? "");
  const [appliedSearch, setAppliedSearch] = useState<string>(initialSearch ?? "");
  const [offset, setOffset] = useState<number>(initialInbox?.offset ?? 0);

  const [inbox, setInbox] = useState<ApprovalInboxResult | null>(initialInbox);
  const [counts, setCounts] = useState<ApprovalCountsResult | null>(initialCounts);
  const [templates, setTemplates] = useState<ApprovalTemplate[]>(
    initialTemplates ?? [],
  );
  const [loading, setLoading] = useState<boolean>(initialInbox === null && !initialError);
  const [errorMsg, setErrorMsg] = useState<string | null>(initialError);

  const urlRequestIdParam = searchParams.get("requestId");
  const [selectedItem, setSelectedItem] = useState<ApprovalInboxItem | null>(null);
  const [dynamicRequestIdState, setDynamicRequestIdState] = useState<string | null>(
    initialRequestId,
  );
  const [dismissedUrlRequestId, setDismissedUrlRequestId] = useState<string | null>(
    null,
  );
  const dynamicRequestId =
    dynamicRequestIdState ??
    (urlRequestIdParam && urlRequestIdParam !== dismissedUrlRequestId
      ? urlRequestIdParam
      : null);
  const setDynamicRequestId = useCallback(
    (nextId: string | null) => {
      setDynamicRequestIdState(nextId);
      if (nextId === null && urlRequestIdParam) {
        setDismissedUrlRequestId(urlRequestIdParam);
        const nextParams = new URLSearchParams(searchParams.toString());
        nextParams.delete("requestId");
        const nextQuery = nextParams.toString();
        router.replace(nextQuery ? `/approvals?${nextQuery}` : "/approvals", {
          scroll: false,
        });
      } else if (nextId !== null) {
        setDismissedUrlRequestId(null);
      }
    },
    [router, searchParams, urlRequestIdParam],
  );

  const [createOpen, setCreateOpen] = useState<boolean>(
    () => searchParams.get("create") === "1",
  );
  const [reconCreateOpen, setReconCreateOpen] = useState<boolean>(false);
  const [editingRequest, setEditingRequest] =
    useState<ApprovalRequestRecord | null>(null);
  const [delegationsOpen, setDelegationsOpen] = useState<boolean>(false);

  const [quickNote, setQuickNote] = useState<string>("");
  const [quickBusy, setQuickBusy] = useState<boolean>(false);
  const [quickError, setQuickError] = useState<string | null>(null);
  const quickIdemRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const requestSeqRef = useRef<number>(0);
  const didHydrateRef = useRef<boolean>(initialInbox !== null || initialError !== null);

  useEffect(() => {
    if (templates.length > 0) return;
    let cancelled = false;
    void fetch("/api/approvals/templates", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { ok?: boolean; data?: unknown } | null) => {
        if (cancelled || !json?.ok) return;
        const projected = projectApprovalTemplatesResult(json.data);
        if (projected) setTemplates(projected);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [templates.length]);

  useEffect(() => {
    if (initialBranchesForTest !== null || branchOptions.length > 0) return;
    let cancelled = false;
    void fetch("/api/branches", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: unknown) => {
        if (cancelled || !payload || typeof payload !== "object") return;
        const rec = payload as Record<string, unknown>;
        const data =
          rec.ok === true && rec.data && typeof rec.data === "object"
            ? (rec.data as Record<string, unknown>)
            : rec;
        const rawItems = Array.isArray(data.items) ? data.items : [];
        const loaded: ApprovalBranchCatalogItem[] = rawItems
          .filter(
            (b): b is Record<string, unknown> => Boolean(b && typeof b === "object"),
          )
          .map((b) => ({
            branch_id: String(b.branch_id ?? ""),
            branch_code: String(b.branch_code ?? ""),
            display_name: String(b.display_name ?? ""),
            branch_kind: b.branch_kind === "HO" ? ("HO" as const) : ("BRANCH" as const),
            active: b.active !== false,
          }))
          .filter((b) => b.branch_id.length > 0);
        setBranchOptions(loaded);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [branchOptions.length, initialBranchesForTest]);

  const fetchHubData = useCallback(
    async (opts: {
      targetTab: ApprovalInboxTab;
      targetSourceKind: string;
      targetProjectId: string;
      targetBranchId: string;
      targetSearch: string;
      targetOffset: number;
    }) => {
      const seq = ++requestSeqRef.current;
      setLoading(true);
      setErrorMsg(null);

      const inboxUrl = buildApprovalInboxApiUrl({
        tab: opts.targetTab,
        source_kind: opts.targetSourceKind || null,
        project_id: opts.targetProjectId || null,
        branch_id: opts.targetBranchId || null,
        search: opts.targetSearch || null,
        limit: APPROVAL_DEFAULT_LIMIT,
        offset: opts.targetOffset,
      });

      try {
        const [inboxRes, countsRes] = await Promise.all([
          fetch(inboxUrl, {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
          }),
          fetch("/api/approvals/counts", {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
          }).catch(() => null),
        ]);

        if (seq !== requestSeqRef.current) return;

        const inboxJson = (await inboxRes.json().catch(() => null)) as {
          ok?: boolean;
          data?: unknown;
          message?: string;
        } | null;

        if (!inboxRes.ok || !inboxJson?.ok) {
          setErrorMsg(
            typeof inboxJson?.message === "string" && inboxJson.message
              ? inboxJson.message
              : "Không thể tải danh sách phê duyệt. Vui lòng thử lại.",
          );
          setLoading(false);
          return;
        }

        const projectedInbox = projectApprovalInboxResult(inboxJson.data);
        if (!projectedInbox) {
          setErrorMsg("Dữ liệu phê duyệt trả về không hợp lệ.");
          setLoading(false);
          return;
        }
        setInbox(projectedInbox);

        if (countsRes && countsRes.ok) {
          const countsJson = (await countsRes.json().catch(() => null)) as {
            ok?: boolean;
            data?: unknown;
          } | null;
          if (countsJson?.ok) {
            const projectedCounts = projectApprovalCountsResult(countsJson.data);
            if (projectedCounts) setCounts(projectedCounts);
          }
        }
      } catch {
        if (seq !== requestSeqRef.current) return;
        setErrorMsg("Mất kết nối khi tải Trung tâm Phê duyệt.");
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (didHydrateRef.current) {
      didHydrateRef.current = false;
      return;
    }
    void fetchHubData({
      targetTab: tab,
      targetSourceKind: sourceKind,
      targetProjectId: projectId,
      targetBranchId: branchId,
      targetSearch: appliedSearch,
      targetOffset: offset,
    });
  }, [tab, sourceKind, projectId, branchId, appliedSearch, offset, fetchHubData]);

  const handleSelectTab = (nextTab: ApprovalInboxTab) => {
    if (nextTab === tab) return;
    didHydrateRef.current = false;
    setTabState(nextTab);
    setOffset(0);
    router.replace(
      buildApprovalHubPageHref({
        tab: nextTab,
        source_kind: sourceKind || null,
        project_id: projectId || null,
        branch_id: branchId || null,
        search: appliedSearch || null,
      }),
      { scroll: false },
    );
  };

  const handleRefresh = () => {
    void fetchHubData({
      targetTab: tab,
      targetSourceKind: sourceKind,
      targetProjectId: projectId,
      targetBranchId: branchId,
      targetSearch: appliedSearch,
      targetOffset: offset,
    });
  };

  const handleSearchSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    didHydrateRef.current = false;
    setOffset(0);
    setAppliedSearch(searchInput.trim());
  };

  const handleOpenDetail = (item: ApprovalInboxItem) => {
    if (isDynamicEngineInboxItem(item)) {
      setSelectedItem(null);
      setDynamicRequestId(item.source_id);
      return;
    }
    setDynamicRequestId(null);
    setSelectedItem(item);
    setQuickNote("");
    setQuickError(null);
    quickIdemRef.current = null;
  };

  const handleQuickAction = async (intent: QuickActionIntent) => {
    if (!selectedItem || quickBusy) return;
    const fingerprint = `${selectedItem.item_uid}:${intent}:${quickNote.trim()}`;
    if (quickIdemRef.current?.fingerprint !== fingerprint) {
      quickIdemRef.current = { fingerprint, key: makeClientIdempotencyKey() };
    }

    const spec = buildQuickActionRequest(
      selectedItem,
      intent,
      quickNote,
      quickIdemRef.current.key,
    );
    if (!spec.ok) {
      setQuickError(spec.message);
      return;
    }

    setQuickBusy(true);
    setQuickError(null);
    try {
      const response = await fetch(spec.endpoint, {
        method: spec.method,
        credentials: "same-origin",
        headers: spec.headers,
        body: JSON.stringify(spec.body),
      });
      const json = (await response.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        code?: string;
      } | null;

      if (!response.ok || json?.ok === false) {
        const msg =
          typeof json?.message === "string" && json.message
            ? json.message
            : typeof json?.code === "string" && json.code
              ? `Không thể xử lý (${json.code}). Vui lòng mở màn hình chi tiết để kiểm tra.`
              : "Không thể hoàn tất thao tác. Vui lòng thử lại.";
        setQuickError(msg);
        notify.error({ title: "Chưa xử lý được phiếu", description: msg });
        return;
      }

      const actionLabel = intent === "APPROVE" ? "Đã phê duyệt" : "Đã từ chối";
      notify.success({
        title: `${actionLabel} · ${selectedItem.title}`,
      });
      setSelectedItem(null);
      setQuickNote("");
      quickIdemRef.current = null;
      await fetchHubData({
        targetTab: tab,
        targetSourceKind: sourceKind,
        targetProjectId: projectId,
        targetBranchId: branchId,
        targetSearch: appliedSearch,
        targetOffset: offset,
      });
    } catch {
      const msg = "Mất kết nối máy chủ khi gửi quyết định. Bạn có thể thử lại an toàn.";
      setQuickError(msg);
      notify.error({ title: "Lỗi kết nối", description: msg });
    } finally {
      setQuickBusy(false);
    }
  };

  const resolvedCounts = counts ?? emptyCounts();
  const items = useMemo(() => inbox?.items ?? [], [inbox]);
  const projectOptions = useMemo(
    () => collectProjectFilterOptions(items, projectId),
    [items, projectId],
  );
  const branchComboboxOptions = useMemo<CatalogFilterOption[]>(
    () =>
      branchOptions.map((b) => ({
        id: b.branch_id,
        label:
          b.branch_kind === "HO"
            ? `${b.display_name} (${b.branch_code} · HO)`
            : `${b.display_name} (${b.branch_code})`,
        keywords: `${b.branch_code} ${b.branch_kind}`,
      })),
    [branchOptions],
  );
  const currentPage = Math.floor(offset / APPROVAL_DEFAULT_LIMIT) + 1;
  const totalCount = inbox?.total_count ?? 0;
  const pageCount = Math.max(1, Math.ceil(totalCount / APPROVAL_DEFAULT_LIMIT));

  const detailMetaRows = useMemo(
    () => (selectedItem ? extractMetaDisplayRows(selectedItem.meta) : []),
    [selectedItem],
  );
  const detailQuickCapabilities = useMemo(
    () => (selectedItem ? resolveAvailableQuickActions(selectedItem) : null),
    [selectedItem],
  );

  return (
    <PageShell dataTestId="approval-hub-workspace">
      <PageHeader
        title="Phê duyệt tập trung"
        badge={
          resolvedCounts.action_required_total > 0 ? (
            <StatusBadge
              tone="primary"
              dataTestId="approval-hub-header-badge"
            >
              {resolvedCounts.action_required_total.toLocaleString("vi-VN")} cần duyệt
            </StatusBadge>
          ) : null
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              data-testid="approval-hub-create-btn"
              onClick={() => {
                setEditingRequest(null);
                setCreateOpen(true);
              }}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tạo đề xuất mới</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="approval-hub-recon-create-btn"
              onClick={() => setReconCreateOpen(true)}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tạo yêu cầu đối soát công</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="approval-hub-delegations-btn"
              onClick={() => setDelegationsOpen(true)}
            >
              <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Ủy quyền duyệt</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={loading}
              data-testid="approval-hub-refresh-btn"
              onClick={handleRefresh}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Làm mới</span>
            </Button>
          </div>
        }
      />

      <section aria-label="Tóm tắt phê duyệt" className={styles.summaryStrip}>
        {APPROVAL_TAB_ITEMS.map((item) => {
          const isActive = tab === item.id;
          const count = resolvedCounts[item.countKey];
          return (
            <button
              key={item.id}
              type="button"
              data-active={isActive ? "true" : "false"}
              data-testid={`approval-hub-summary-${item.id}`}
              className={styles.summaryCard}
              onClick={() => handleSelectTab(item.id)}
            >
              <span className={styles.summaryLabel}>{item.label}</span>
              <span className={styles.summaryValue}>
                {count.toLocaleString("vi-VN")}
              </span>
            </button>
          );
        })}
      </section>

      <div className={styles.tabBar}>
        <div
          role="tablist"
          aria-label="Phân loại hộp thư phê duyệt"
          data-testid="approval-hub-tablist"
          className={styles.tabList}
        >
          {APPROVAL_TAB_ITEMS.map((item) => {
            const isSelected = tab === item.id;
            const count = resolvedCounts[item.countKey];
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-testid={`approval-hub-tab-${item.id}`}
                className={styles.tabButton}
                onClick={() => handleSelectTab(item.id)}
              >
                <span>{item.label}</span>
                <span className={styles.tabCount}>
                  {count.toLocaleString("vi-VN")}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <FilterToolbar
        dataTestId="approval-hub-filters"
        summary={
          <>
            <span>
              Hiển thị{" "}
              <strong className="text-[var(--navy)]">
                {items.length.toLocaleString("vi-VN")}
              </strong>{" "}
              / {totalCount.toLocaleString("vi-VN")} phiếu
            </span>
            {(sourceKind || projectId || branchId || appliedSearch) && (
              <button
                type="button"
                className="text-xs font-medium text-primary hover:underline"
                onClick={() => {
                  didHydrateRef.current = false;
                  setSourceKind("");
                  setProjectId("");
                  setBranchId("");
                  setSearchInput("");
                  setAppliedSearch("");
                  setOffset(0);
                }}
              >
                Xóa bộ lọc
              </button>
            )}
          </>
        }
        actions={
          <Button
            type="submit"
            form="approval-hub-filter-form"
            variant="secondary"
            size="sm"
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Tìm kiếm</span>
          </Button>
        }
      >
        <form
          id="approval-hub-filter-form"
          className={styles.filterGrid}
          onSubmit={handleSearchSubmit}
        >
          <div className={styles.filterField}>
            <label htmlFor="approval-filter-source" className={styles.filterLabel}>
              Loại phiếu
            </label>
            <select
              id="approval-filter-source"
              data-testid="approval-hub-filter-source"
              className={styles.filterControl}
              value={sourceKind}
              onChange={(event) => {
                didHydrateRef.current = false;
                setSourceKind(event.target.value);
                setOffset(0);
              }}
            >
              {APPROVAL_SOURCE_FILTER_OPTIONS.map((option) => (
                <option key={option.value || "ALL"} value={option.value}>
                  {option.value ? resolveApprovalSourceLabel(option.value, branding) : option.label}
                </option>
              ))}
              {templates
                .filter(
                  (tpl) =>
                    tpl.is_active &&
                    !APPROVAL_SOURCE_FILTER_OPTIONS.some((o) => o.value === tpl.template_code),
                )
                .map((tpl) => (
                  <option key={tpl.template_code} value={tpl.template_code}>
                    {tpl.name}
                  </option>
                ))}
            </select>
          </div>

          <CatalogFilterCombobox
            id="approval-filter-branch"
            dataTestId="approval-hub-filter-branch"
            label="Chi nhánh / HO"
            allLabel="Tất cả chi nhánh & HO"
            allowClear
            placeholder="Gõ tìm chi nhánh…"
            labelClassName={styles.filterLabel}
            inputClassName={styles.filterControl}
            options={branchComboboxOptions}
            value={branchId}
            onChange={(nextBranchId) => {
              didHydrateRef.current = false;
              setBranchId(nextBranchId);
              setOffset(0);
            }}
          />

          <div className={styles.filterField}>
            <label htmlFor="approval-filter-project" className={styles.filterLabel}>
              Dự án
            </label>
            <select
              id="approval-filter-project"
              data-testid="approval-hub-filter-project"
              className={styles.filterControl}
              value={projectId}
              onChange={(event) => {
                didHydrateRef.current = false;
                setProjectId(event.target.value);
                setOffset(0);
              }}
            >
              <option value="">Tất cả dự án</option>
              {projectOptions.map((opt) => (
                <option key={opt.project_id} value={opt.project_id}>
                  {opt.project_name}
                </option>
              ))}
            </select>
          </div>

          <div className={styles.filterField}>
            <label htmlFor="approval-filter-search" className={styles.filterLabel}>
              Tìm kiếm
            </label>
            <input
              id="approval-filter-search"
              data-testid="approval-hub-filter-search"
              type="search"
              className={styles.filterControl}
              placeholder="Tên nhân sự, NLĐ, tiêu đề hoặc mã phiếu..."
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
            />
          </div>
        </form>
      </FilterToolbar>

      {errorMsg ? (
        <StatusBanner tone="error" title="Không tải được danh sách phê duyệt">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs">{errorMsg}</p>
            <Button type="button" variant="outline" size="sm" onClick={handleRefresh}>
              Thử lại
            </Button>
          </div>
        </StatusBanner>
      ) : null}

      <DataTableContainer
        dataTestId="approval-hub-table"
        footer={
          totalCount > APPROVAL_DEFAULT_LIMIT || offset > 0 ? (
            <OffsetPager
              page={currentPage}
              pageCount={pageCount}
              total={totalCount}
              disabled={loading}
              previousDisabled={loading || currentPage <= 1}
              nextDisabled={loading || !inbox?.has_more}
              onPageChange={(nextPage) => {
                didHydrateRef.current = false;
                setOffset((nextPage - 1) * APPROVAL_DEFAULT_LIMIT);
              }}
            />
          ) : undefined
        }
      >
        {items.length === 0 ? (
          <div
            data-testid="approval-hub-empty"
            className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-center"
          >
            <ClipboardCheck className="h-8 w-8 text-muted" aria-hidden="true" />
            <p className="text-sm font-semibold text-[var(--navy)]">
              {loading
                ? "Đang tải danh sách phê duyệt..."
                : "Không có phiếu nào phù hợp"}
            </p>
            <p className="max-w-md text-xs text-muted">
              {tab === "ACTION_REQUIRED"
                ? "Bạn đã xử lý hết các yêu cầu cần phê duyệt trong phạm vi quyền hiện tại."
                : "Thử thay đổi bộ lọc loại phiếu, dự án hoặc từ khóa tìm kiếm."}
            </p>
          </div>
        ) : (
          <table className={DATA_TABLE_CLASS}>
            <thead className={DATA_TABLE_HEAD_CLASS}>
              <tr>
                <th className={DATA_TABLE_TH_CLASS}>Phiếu yêu cầu</th>
                <th className={DATA_TABLE_TH_CLASS}>Loại</th>
                <th className={DATA_TABLE_TH_CLASS}>Người gửi</th>
                <th className={DATA_TABLE_TH_CLASS}>Dự án</th>
                <th className={DATA_TABLE_TH_CLASS}>Số tiền</th>
                <th className={DATA_TABLE_TH_CLASS}>Trạng thái</th>
                <th className={DATA_TABLE_TH_CLASS}>Cập nhật</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const amountLabel = formatApprovalAmountVnd(item.amount_vnd);
                return (
                  <tr
                    key={item.item_uid}
                    data-testid={`approval-hub-row-${item.item_uid}`}
                    className={cn(DATA_TABLE_ROW_CLASS, styles.inboxRow)}
                    onClick={() => handleOpenDetail(item)}
                  >
                    <td data-label="Phiếu yêu cầu" className={DATA_TABLE_TD_CLASS}>
                      <button
                        type="button"
                        className={cn(styles.titleCell, "w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 rounded-md")}
                        onClick={(event) => {
                          event.stopPropagation();
                          handleOpenDetail(item);
                        }}
                      >
                        <span className={styles.itemTitle}>{item.title}</span>
                        {item.subtitle ? (
                          <span className={styles.itemSubtitle}>{item.subtitle}</span>
                        ) : null}
                      </button>
                    </td>
                    <td data-label="Loại" className={DATA_TABLE_TD_CLASS}>
                      <StatusBadge tone="neutral">
                        {resolveApprovalSourceLabel(item.source_kind, branding)}
                      </StatusBadge>
                    </td>
                    <td data-label="Người gửi" className={DATA_TABLE_TD_CLASS}>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-foreground">
                          {item.requester_name || "—"}
                        </p>
                        {item.requester_code ? (
                          <p className="text-xs text-muted tabular-nums">
                            {item.requester_code}
                          </p>
                        ) : null}
                      </div>
                    </td>
                    <td data-label="Dự án" className={DATA_TABLE_TD_CLASS}>
                      <span className="text-sm text-foreground">
                        {item.project_name || item.project_id || "—"}
                      </span>
                    </td>
                    <td data-label="Số tiền" className={DATA_TABLE_TD_CLASS}>
                      {amountLabel ? (
                        <span className={styles.amountText}>{amountLabel}</span>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                      <StatusBadge
                        tone={resolveApprovalStatusTone(item.status_code)}
                        dot={item.action_required}
                      >
                        {isDynamicEngineInboxItem(item)
                          ? (APPROVAL_REQUEST_STATUS_LABELS[item.status_code] ??
                            item.status_label)
                          : item.status_label}
                      </StatusBadge>
                    </td>
                    <td data-label="Cập nhật" className={DATA_TABLE_TD_CLASS}>
                      <span className="text-xs text-muted tabular-nums whitespace-nowrap">
                        {formatVnDateTime(item.updated_at, "—")}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </DataTableContainer>

      <FormDialog
        open={selectedItem !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !quickBusy) {
            setSelectedItem(null);
            setQuickError(null);
          }
        }}
        closeDisabled={quickBusy}
        dataTestId="approval-hub-detail-dialog"
        title={selectedItem ? selectedItem.title : "Chi tiết phiếu phê duyệt"}
        description={
          selectedItem
            ? `${resolveApprovalSourceLabel(selectedItem.source_kind, branding)} · ${selectedItem.status_label}`
            : undefined
        }
      >
        {selectedItem ? (
          <div className={styles.drawerBody}>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="neutral">
                {resolveApprovalSourceLabel(selectedItem.source_kind, branding)}
              </StatusBadge>
              <StatusBadge
                tone={resolveApprovalStatusTone(selectedItem.status_code)}
                dot={selectedItem.action_required}
              >
                {selectedItem.status_label}
              </StatusBadge>
              {formatApprovalAmountVnd(selectedItem.amount_vnd) ? (
                <StatusBadge tone="primary">
                  {formatApprovalAmountVnd(selectedItem.amount_vnd)}
                </StatusBadge>
              ) : null}
            </div>

            {selectedItem.subtitle ? (
              <p className="text-sm text-foreground">{selectedItem.subtitle}</p>
            ) : null}

            <div className={styles.drawerMetaGrid}>
              <div className={styles.metaPair}>
                <span className={styles.metaLabel}>Người gửi</span>
                <span className={styles.metaValue}>
                  {selectedItem.requester_name || "—"}
                  {selectedItem.requester_code ? ` (${selectedItem.requester_code})` : ""}
                </span>
              </div>
              <div className={styles.metaPair}>
                <span className={styles.metaLabel}>Dự án</span>
                <span className={styles.metaValue}>
                  {selectedItem.project_name || selectedItem.project_id || "—"}
                </span>
              </div>
              <div className={styles.metaPair}>
                <span className={styles.metaLabel}>Tạo lúc</span>
                <span className={styles.metaValue}>
                  {formatVnDateTime(selectedItem.created_at, "—")}
                </span>
              </div>
              <div className={styles.metaPair}>
                <span className={styles.metaLabel}>Cập nhật</span>
                <span className={styles.metaValue}>
                  {formatVnDateTime(selectedItem.updated_at, "—")}
                </span>
              </div>
              {detailMetaRows.map((row) => (
                <div key={row.key} className={styles.metaPair}>
                  <span className={styles.metaLabel}>{row.label}</span>
                  <span className={styles.metaValue}>{row.value}</span>
                </div>
              ))}
            </div>

            {detailQuickCapabilities &&
            (detailQuickCapabilities.canApprove || detailQuickCapabilities.canReject) ? (
              <div className={styles.quickActionBox}>
                <div className="space-y-1">
                  <label
                    htmlFor="approval-quick-action-note"
                    className="text-xs font-semibold text-[var(--navy)]"
                  >
                    Xử lý nhanh
                  </label>
                  <textarea
                    id="approval-quick-action-note"
                    data-testid="approval-hub-quick-note"
                    className={styles.quickActionTextarea}
                    placeholder={detailQuickCapabilities.notePlaceholder}
                    value={quickNote}
                    disabled={quickBusy}
                    onChange={(event) => {
                      setQuickNote(event.target.value);
                      if (quickError) setQuickError(null);
                    }}
                  />
                </div>

                {quickError ? (
                  <StatusBanner tone="error" role="alert">
                    <p className="text-xs">{quickError}</p>
                  </StatusBanner>
                ) : null}

                <div className={styles.drawerFooterActions}>
                  <Link
                    href={selectedItem.deep_link_path}
                    data-testid="approval-hub-deep-link"
                    className={buttonClasses({ variant: "outline", size: "sm" })}
                  >
                    <span>Mở màn hình chi tiết</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>

                  <div className={styles.quickDecisionButtons}>
                    {detailQuickCapabilities.canReject ? (
                      <Button
                        type="button"
                        variant="danger-outline"
                        size="sm"
                        loading={quickBusy}
                        data-testid="approval-hub-reject-btn"
                        onClick={() => void handleQuickAction("REJECT")}
                      >
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{detailQuickCapabilities.rejectLabel}</span>
                      </Button>
                    ) : null}
                    {detailQuickCapabilities.canApprove ? (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        loading={quickBusy}
                        data-testid="approval-hub-approve-btn"
                        onClick={() => void handleQuickAction("APPROVE")}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{detailQuickCapabilities.approveLabel}</span>
                      </Button>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : (
              <div className={styles.quickActionBox}>
                <p className="text-xs text-muted">
                  Phiếu này cần kiểm tra chứng từ/chi tiết hoặc đang ở trạng thái theo dõi. Mở màn hình chi tiết của phân hệ để xử lý đầy đủ.
                </p>
                <div className={styles.drawerFooterActions}>
                  <Link
                    href={selectedItem.deep_link_path}
                    data-testid="approval-hub-deep-link"
                    className={buttonClasses({ variant: "primary", size: "sm" })}
                  >
                    <span>Mở màn hình xử lý chi tiết</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </div>
              </div>
            )}
          </div>
        ) : null}
      </FormDialog>

      <ApprovalCreateDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        templates={templates}
        editingRequest={editingRequest}
        initialBranchId={branchId || null}
        initialBranchesForTest={initialBranchesForTest ?? undefined}
        onCompleted={(reqId) => {
          if (typeof window !== "undefined") {
            window.dispatchEvent(new Event(APPROVAL_NOTIFICATIONS_CHANGED_EVENT));
          }
          setDynamicRequestId(reqId);
          handleRefresh();
        }}
      />

      <ApprovalDynamicDetailDrawer
        requestId={dynamicRequestId}
        open={dynamicRequestId !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDynamicRequestId(null);
        }}
        onMutated={() => {
          if (typeof window !== "undefined") {
            window.dispatchEvent(new Event(APPROVAL_NOTIFICATIONS_CHANGED_EVENT));
          }
          handleRefresh();
        }}
        onEditRequest={(req) => {
          setEditingRequest(req);
          setCreateOpen(true);
        }}
        onOpenRelatedRequest={(relatedId) => setDynamicRequestId(relatedId)}
      />

      <ApprovalDelegationsDialog
        open={delegationsOpen}
        onOpenChange={setDelegationsOpen}
        templates={templates}
      />

      <ApprovalReconCreateDialog
        open={reconCreateOpen}
        onOpenChange={setReconCreateOpen}
        onCompleted={() => {
          if (typeof window !== "undefined") {
            window.dispatchEvent(new Event(APPROVAL_NOTIFICATIONS_CHANGED_EVENT));
          }
          handleRefresh();
        }}
        onOpenRequest={(reqId) => setDynamicRequestId(reqId)}
      />
    </PageShell>
  );
}

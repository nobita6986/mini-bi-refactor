"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  Camera,
  CheckCircle2,
  EyeOff,
  Lock,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  X,
} from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormDialog } from "@/components/ui/form-dialog";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import { formatWorkerDateVi } from "@/components/worker-portal/worker-portal-shell";
import type {
  WorkerComplaintBiAccess,
  WorkerComplaintBiDetail,
  WorkerComplaintBiListItem,
  WorkerComplaintBiListPayload,
  WorkerComplaintCategory,
  WorkerComplaintMessageVisibility,
  WorkerComplaintRoutingTier,
  WorkerComplaintStatus,
} from "@/lib/worker-complaints/contract";
import {
  WORKER_COMPLAINT_CATEGORY_OPTIONS,
  computeBiComplaintEscalateFingerprint,
  computeBiComplaintUpdateFingerprint,
  getComplaintCategoryLabel,
  getComplaintRoutingTierMeta,
  getComplaintStatusMeta,
  resolveMemoizedIdempotencyKey,
} from "@/lib/worker-complaints/ui-model";

const PAGE_LIMIT = 20;

const BI_STATUS_OPTIONS: ReadonlyArray<{
  readonly value: WorkerComplaintStatus;
  readonly label: string;
}> = [
  { value: "OPEN", label: "Mới tiếp nhận" },
  { value: "IN_PROGRESS", label: "Đang xử lý" },
  { value: "RESOLVED", label: "Đã giải quyết" },
  { value: "REJECTED", label: "Từ chối" },
];

export function InternalWorkerComplaintsWorkspace({
  initialAccess,
  initialData = null,
  initialDetail = null,
}: {
  initialAccess: WorkerComplaintBiAccess;
  initialData?: WorkerComplaintBiListPayload | null;
  initialDetail?: WorkerComplaintBiDetail | null;
}) {
  const [access, setAccess] = useState<WorkerComplaintBiAccess>(initialAccess);
  const [data, setData] = useState<WorkerComplaintBiListPayload | null>(initialData);
  const [loading, setLoading] = useState<boolean>(initialData === null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState<WorkerComplaintStatus | "">("");
  const [categoryFilter, setCategoryFilter] = useState<WorkerComplaintCategory | "">("");
  const [projectDraft, setProjectDraft] = useState("");
  const [projectApplied, setProjectApplied] = useState("");
  const [routingFilter, setRoutingFilter] = useState<WorkerComplaintRoutingTier | "">("");
  const [searchDraft, setSearchDraft] = useState("");
  const [searchApplied, setSearchApplied] = useState("");
  const [offset, setOffset] = useState(0);

  // Detail drawer state
  const [selectedId, setSelectedId] = useState<string | null>(initialDetail?.complaint_id ?? null);
  const [detail, setDetail] = useState<WorkerComplaintBiDetail | null>(initialDetail);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<{ url: string; label: string } | null>(null);

  // Update status/resolution state
  const [editStatus, setEditStatus] = useState<WorkerComplaintStatus>(
    initialDetail?.status ?? "OPEN",
  );
  const [editSummary, setEditSummary] = useState<string>(
    initialDetail?.resolution_summary ?? "",
  );
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [confirmEscalate, setConfirmEscalate] = useState(false);
  const updateIdemRef = useRef<{ readonly fingerprint: string; readonly key: string } | null>(null);
  const escalateIdemRef = useRef<{ readonly fingerprint: string; readonly key: string } | null>(null);

  // Messaging state
  const [msgVisibility, setMsgVisibility] = useState<WorkerComplaintMessageVisibility>("PUBLIC");
  const [msgBody, setMsgBody] = useState("");
  const [msgBusy, setMsgBusy] = useState(false);
  const [msgError, setMsgError] = useState<string | null>(null);
  const msgIdemRef = useRef<{ readonly fingerprint: string; readonly key: string } | null>(null);

  // Monotonic sequence & abort guards for list and detail fetches
  const listSeqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      listAbortRef.current?.abort();
      detailAbortRef.current?.abort();
    };
  }, []);

  const statusSelectId = useId();
  const categorySelectId = useId();
  const projectFilterId = useId();
  const routingSelectId = useId();
  const searchInputId = useId();
  const editStatusId = useId();
  const editSummaryId = useId();
  const msgBodyId = useId();

  const requestList = useCallback(
    async (
      signal?: AbortSignal,
    ): Promise<
      | { ok: true; payload: WorkerComplaintBiListPayload }
      | { ok: false; aborted: true }
      | { ok: false; aborted: false; message: string }
    > => {
      try {
        const sp = new URLSearchParams();
        if (statusFilter) sp.set("status", statusFilter);
        if (categoryFilter) sp.set("category", categoryFilter);
        if (projectApplied.trim()) sp.set("project_id", projectApplied.trim());
        if (routingFilter && (routingFilter !== "HR_BOD_ONLY" || access.can_view_hr_bod_only)) {
          sp.set("routing_tier", routingFilter);
        }
        if (searchApplied.trim()) sp.set("search", searchApplied.trim());
        sp.set("limit", String(PAGE_LIMIT));
        sp.set("offset", String(offset));

        const res = await fetch(`/api/worker-complaints?${sp.toString()}`, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          signal,
        });
        if (signal?.aborted) {
          return { ok: false, aborted: true };
        }
        const json = (await res.json().catch(() => null)) as
          | (WorkerComplaintBiListPayload & { message?: string })
          | null;
        if (!res.ok || !json || !Array.isArray(json.items)) {
          return {
            ok: false,
            aborted: false,
            message: json?.message ?? "Không tải được danh sách khiếu nại NLĐ.",
          };
        }
        return { ok: true, payload: json };
      } catch {
        if (signal?.aborted) {
          return { ok: false, aborted: true };
        }
        return {
          ok: false,
          aborted: false,
          message: "Mất kết nối máy chủ khi tải danh sách khiếu nại NLĐ.",
        };
      }
    },
    [
      statusFilter,
      categoryFilter,
      projectApplied,
      routingFilter,
      searchApplied,
      offset,
      access.can_view_hr_bod_only,
    ],
  );

  const fetchList = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const seq = ++listSeqRef.current;

    setLoading(true);
    setLoadError(null);
    const result = await requestList(controller.signal);
    if (seq !== listSeqRef.current || controller.signal.aborted) {
      return;
    }
    if (!result.ok) {
      if (!result.aborted) setLoadError(result.message);
    } else {
      setData(result.payload);
      if (result.payload.access) setAccess(result.payload.access);
    }
    setLoading(false);
  }, [requestList]);

  useEffect(() => {
    if (initialData !== null) return;
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const seq = ++listSeqRef.current;

    void (async () => {
      const result = await requestList(controller.signal);
      if (seq !== listSeqRef.current || controller.signal.aborted) return;
      if (!result.ok) {
        if (!result.aborted) setLoadError(result.message);
      } else {
        setLoadError(null);
        setData(result.payload);
        if (result.payload.access) setAccess(result.payload.access);
      }
      setLoading(false);
    })();
    return () => {
      controller.abort();
    };
  }, [initialData, requestList]);

  const openComplaintDetail = useCallback(async (complaintId: string) => {
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;
    const seq = ++detailSeqRef.current;

    setSelectedId(complaintId);
    setDetail(null);
    setDetailLoading(true);
    setDetailError(null);
    setUpdateError(null);
    setConfirmEscalate(false);
    setMsgBody("");
    setMsgError(null);
    setMsgVisibility("PUBLIC");
    updateIdemRef.current = null;
    escalateIdemRef.current = null;
    msgIdemRef.current = null;
    try {
      const res = await fetch(`/api/worker-complaints/${encodeURIComponent(complaintId)}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });
      if (seq !== detailSeqRef.current || controller.signal.aborted) return;
      const json = (await res.json().catch(() => null)) as
        | { complaint?: WorkerComplaintBiDetail; access?: WorkerComplaintBiAccess; message?: string }
        | null;
      if (seq !== detailSeqRef.current || controller.signal.aborted) return;
      if (!res.ok || !json?.complaint) {
        setDetail(null);
        setDetailError(json?.message ?? "Không tải được chi tiết khiếu nại.");
        return;
      }
      setDetail(json.complaint);
      setEditStatus(json.complaint.status);
      setEditSummary(json.complaint.resolution_summary ?? "");
      if (json.access) setAccess(json.access);
    } catch {
      if (seq !== detailSeqRef.current || controller.signal.aborted) return;
      setDetail(null);
      setDetailError("Mất kết nối khi tải chi tiết khiếu nại.");
    } finally {
      if (seq === detailSeqRef.current && !controller.signal.aborted) {
        setDetailLoading(false);
      }
    }
  }, []);

  async function handleSaveUpdate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || !detail.can_update_status || updateBusy) return;
    const fingerprint = computeBiComplaintUpdateFingerprint({
      complaintId: detail.complaint_id,
      expectedVersion: detail.version,
      status: editStatus,
      resolutionSummary: editSummary,
    });
    updateIdemRef.current = resolveMemoizedIdempotencyKey(
      updateIdemRef.current,
      fingerprint,
      "bicu",
    );

    setUpdateBusy(true);
    setUpdateError(null);
    try {
      const res = await fetch(
        `/api/worker-complaints/${encodeURIComponent(detail.complaint_id)}`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": updateIdemRef.current.key,
          },
          body: JSON.stringify({
            expected_version: detail.version,
            status: editStatus,
            resolution_summary: editSummary.trim() === "" ? null : editSummary.trim(),
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as
        | { complaint?: WorkerComplaintBiDetail; code?: string; message?: string }
        | null;
      if (!res.ok || !json?.complaint) {
        setUpdateError(
          json?.message ?? "Không cập nhật được trạng thái khiếu nại. Vui lòng thử lại.",
        );
        return;
      }
      updateIdemRef.current = null;
      setDetail(json.complaint);
      setEditStatus(json.complaint.status);
      setEditSummary(json.complaint.resolution_summary ?? "");
      setBanner({
        tone: "success",
        text: `Đã cập nhật khiếu nại ${json.complaint.complaint_code} sang "${getComplaintStatusMeta(json.complaint.status).label}".`,
      });
      void fetchList();
    } catch {
      setUpdateError("Mất kết nối khi cập nhật khiếu nại.");
    } finally {
      setUpdateBusy(false);
    }
  }

  async function handleEscalateToHrBod() {
    if (!detail || !detail.can_escalate_to_hr_bod || detail.routing_tier === "HR_BOD_ONLY" || updateBusy) {
      return;
    }
    const fingerprint = computeBiComplaintEscalateFingerprint({
      complaintId: detail.complaint_id,
      expectedVersion: detail.version,
    });
    escalateIdemRef.current = resolveMemoizedIdempotencyKey(
      escalateIdemRef.current,
      fingerprint,
      "bice",
    );

    setUpdateBusy(true);
    setUpdateError(null);
    try {
      const res = await fetch(
        `/api/worker-complaints/${encodeURIComponent(detail.complaint_id)}`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": escalateIdemRef.current.key,
          },
          body: JSON.stringify({
            expected_version: detail.version,
            escalate_to_hr_bod: true,
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as
        | { complaint?: WorkerComplaintBiDetail; message?: string }
        | null;
      if (!res.ok || !json?.complaint) {
        setUpdateError(json?.message ?? "Chưa thể chuyển cấp bảo mật HR/BoD.");
        return;
      }
      escalateIdemRef.current = null;
      setDetail(json.complaint);
      setConfirmEscalate(false);
      setBanner({
        tone: "success",
        text: `Đã chuyển ${json.complaint.complaint_code} sang chế độ bảo mật HR/BoD (ẩn với QLDA).`,
      });
      void fetchList();
    } catch {
      setUpdateError("Mất kết nối khi chuyển cấp bảo mật.");
    } finally {
      setUpdateBusy(false);
    }
  }

  async function handleSendBiMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || msgBusy) return;
    const trimmed = msgBody.replace(/\r\n?/g, "\n").trim();
    if (trimmed.length < 1 || trimmed.length > 4000) {
      setMsgError("Nội dung cần từ 1 đến 4.000 ký tự.");
      return;
    }

    const fingerprint = `${detail.complaint_id}:${msgVisibility}:${trimmed}`;
    msgIdemRef.current = resolveMemoizedIdempotencyKey(msgIdemRef.current, fingerprint, "bicm");

    setMsgBusy(true);
    setMsgError(null);
    try {
      const res = await fetch(
        `/api/worker-complaints/${encodeURIComponent(detail.complaint_id)}/messages`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": msgIdemRef.current.key,
          },
          body: JSON.stringify({
            body: trimmed,
            visibility: msgVisibility,
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as
        | { message?: WorkerComplaintBiDetail["messages"][number] | string }
        | null;
      if (!res.ok || !json?.message || typeof json.message === "string") {
        setMsgError(
          typeof json?.message === "string"
            ? json.message
            : "Không gửi được phản hồi / ghi chú lúc này.",
        );
        return;
      }
      const added = json.message;
      setDetail((prev) => {
        if (!prev) return prev;
        if (prev.messages.some((m) => m.message_id === added.message_id)) return prev;
        return { ...prev, messages: [...prev.messages, added] };
      });
      setMsgBody("");
      msgIdemRef.current = null;
      void fetchList();
    } catch {
      setMsgError("Mất kết nối khi gửi phản hồi.");
    } finally {
      setMsgBusy(false);
    }
  }

  function handleApplySearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProjectApplied(projectDraft.trim());
    setSearchApplied(searchDraft.trim());
    setOffset(0);
  }

  function handleResetFilters() {
    setStatusFilter("");
    setCategoryFilter("");
    setProjectDraft("");
    setProjectApplied("");
    setRoutingFilter("");
    setSearchDraft("");
    setSearchApplied("");
    setOffset(0);
  }

  const counts = data?.counts ?? {
    total: 0,
    open: 0,
    in_progress: 0,
    resolved: 0,
    rejected: 0,
  };
  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));
  const currentPage = Math.floor(offset / PAGE_LIMIT) + 1;

  const canEscalateDetail = Boolean(
    detail && detail.can_escalate_to_hr_bod && detail.routing_tier !== "HR_BOD_ONLY",
  );

  return (
    <PageShell dataTestId="bi-worker-complaints-workspace">
      <PageHeader
        eyebrow="Vận hành NLĐ"
        title="Khiếu nại NLĐ"
        description="Tiếp nhận, xử lý và phản hồi khiếu nại từ Người lao động theo đúng tuyến phân quyền bảo mật."
        badge={
          access.can_view_hr_bod_only ? (
            <StatusBadge tone="primary" dataTestId="bi-complaints-scope-badge">
              <Lock className="h-3 w-3" aria-hidden />
              <span>Toàn công ty (gồm Bảo mật HR/BoD)</span>
            </StatusBadge>
          ) : (
            <StatusBadge tone="neutral" dataTestId="bi-complaints-scope-badge">
              <span>
                Phạm vi QLDA ({access.managed_project_ids.length} dự án · Ẩn hồ sơ HR/BoD)
              </span>
            </StatusBadge>
          )
        }
        actions={
          <Button variant="secondary" size="sm" onClick={() => void fetchList()} disabled={loading}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            <span>Tải lại</span>
          </Button>
        }
      />

      {banner ? (
        <StatusBanner tone={banner.tone} onDismiss={() => setBanner(null)}>
          {banner.text}
        </StatusBanner>
      ) : null}

      {/* Summary counters */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5" data-testid="bi-complaints-counts">
        {[
          { key: "" as const, label: "Tổng cộng", count: counts.total, tone: "text-[var(--navy)]" },
          { key: "OPEN" as const, label: "Mới tiếp nhận", count: counts.open, tone: "text-sky-700 dark:text-sky-300" },
          { key: "IN_PROGRESS" as const, label: "Đang xử lý", count: counts.in_progress, tone: "text-amber-700 dark:text-amber-300" },
          { key: "RESOLVED" as const, label: "Đã giải quyết", count: counts.resolved, tone: "text-emerald-700 dark:text-emerald-300" },
          { key: "REJECTED" as const, label: "Từ chối", count: counts.rejected, tone: "text-rose-700 dark:text-rose-300" },
        ].map((tile) => {
          const active = statusFilter === tile.key;
          return (
            <button
              key={tile.label}
              type="button"
              onClick={() => {
                setStatusFilter(tile.key);
                setOffset(0);
              }}
              className={
                active
                  ? "rounded-2xl border border-primary bg-[var(--selected-bg)] px-4 py-3 text-left shadow-2xs transition-colors"
                  : "rounded-2xl border border-border/80 bg-surface px-4 py-3 text-left shadow-[var(--shadow-card)] transition-colors hover:border-primary/40"
              }
            >
              <div className="text-xs font-medium text-muted">{tile.label}</div>
              <div className={`mt-1 font-mono text-2xl font-bold tabular-nums ${tile.tone}`}>
                {tile.count}
              </div>
            </button>
          );
        })}
      </div>

      {/* Filters */}
      <Card>
        <form
          onSubmit={handleApplySearch}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6"
          data-testid="bi-complaints-filters"
        >
          <div className="flex flex-col gap-1">
            <label htmlFor={statusSelectId} className="text-xs font-medium text-muted">
              Trạng thái
            </label>
            <select
              id={statusSelectId}
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as WorkerComplaintStatus | "");
                setOffset(0);
              }}
              className="min-h-10 rounded-xl border border-border bg-surface px-3 text-sm text-foreground"
            >
              <option value="">Tất cả trạng thái</option>
              {BI_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={categorySelectId} className="text-xs font-medium text-muted">
              Phân loại
            </label>
            <select
              id={categorySelectId}
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value as WorkerComplaintCategory | "");
                setOffset(0);
              }}
              className="min-h-10 rounded-xl border border-border bg-surface px-3 text-sm text-foreground"
            >
              <option value="">Tất cả loại</option>
              {WORKER_COMPLAINT_CATEGORY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={projectFilterId} className="text-xs font-medium text-muted">
              Mã dự án
            </label>
            {!access.can_view_hr_bod_only && access.managed_project_ids.length > 0 ? (
              <select
                id={projectFilterId}
                value={projectApplied}
                onChange={(e) => {
                  setProjectDraft(e.target.value);
                  setProjectApplied(e.target.value);
                  setOffset(0);
                }}
                className="min-h-10 rounded-xl border border-border bg-surface px-3 text-sm text-foreground"
              >
                <option value="">Tất cả dự án phụ trách</option>
                {access.managed_project_ids.map((pid) => (
                  <option key={pid} value={pid}>
                    {pid}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id={projectFilterId}
                type="text"
                value={projectDraft}
                onChange={(e) => setProjectDraft(e.target.value)}
                placeholder="VD: chflex"
                className="min-h-10 rounded-xl border border-border bg-surface px-3 text-sm text-foreground"
              />
            )}
          </div>

          {access.can_view_hr_bod_only ? (
            <div className="flex flex-col gap-1">
              <label htmlFor={routingSelectId} className="text-xs font-medium text-muted">
                Tuyến bảo mật
              </label>
              <select
                id={routingSelectId}
                data-testid="bi-complaints-routing-filter"
                value={routingFilter}
                onChange={(e) => {
                  setRoutingFilter(e.target.value as WorkerComplaintRoutingTier | "");
                  setOffset(0);
                }}
                className="min-h-10 rounded-xl border border-border bg-surface px-3 text-sm text-foreground"
              >
                <option value="">Tất cả tuyến</option>
                <option value="PROJECT_AND_HR">QLDA &amp; Nhân sự</option>
                <option value="HR_BOD_ONLY">Bảo mật HR/BoD</option>
              </select>
            </div>
          ) : null}

          <div className={access.can_view_hr_bod_only ? "flex flex-col gap-1 lg:col-span-2" : "flex flex-col gap-1 lg:col-span-3"}>
            <label htmlFor={searchInputId} className="text-xs font-medium text-muted">
              Tìm kiếm (mã KN, tiêu đề, tên/mã NLĐ)
            </label>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                <input
                  id={searchInputId}
                  type="search"
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  placeholder="KN-202612-..., tên NLĐ…"
                  className="min-h-10 w-full rounded-xl border border-border bg-surface pl-9 pr-3 text-sm text-foreground"
                />
              </div>
              <Button type="submit" variant="primary" size="sm">
                Lọc
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={handleResetFilters}>
                Đặt lại
              </Button>
            </div>
          </div>
        </form>
      </Card>

      {/* Table */}
      <Card>
        {loadError ? (
          <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-800 dark:text-rose-200">
            {loadError}
          </div>
        ) : loading && items.length === 0 ? (
          <p role="status" className="py-8 text-center text-sm text-muted">
            Đang tải hộp thư khiếu nại NLĐ…
          </p>
        ) : items.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted">
            Không có khiếu nại nào phù hợp với bộ lọc hiện tại.
          </p>
        ) : (
          <>
            <div
              tabIndex={0}
              role="region"
              aria-label="Danh sách khiếu nại NLĐ"
              className="overflow-x-auto rounded-xl border border-border/80"
              aria-busy={loading || undefined}
            >
              <table className="w-full min-w-[920px] border-collapse text-left text-sm">
                <thead className="bg-surface-muted/70 text-xs font-semibold text-muted">
                  <tr>
                    <th scope="col" className="px-3.5 py-2.5">Mã KN</th>
                    <th scope="col" className="px-3.5 py-2.5">Người lao động</th>
                    <th scope="col" className="px-3.5 py-2.5">Phân loại / Tuyến</th>
                    <th scope="col" className="px-3.5 py-2.5">Dự án</th>
                    <th scope="col" className="px-3.5 py-2.5">Tiêu đề</th>
                    <th scope="col" className="px-3.5 py-2.5">Trạng thái</th>
                    <th scope="col" className="px-3.5 py-2.5">Tệp / Trao đổi</th>
                    <th scope="col" className="px-3.5 py-2.5">Ngày tạo</th>
                    <th scope="col" className="px-3.5 py-2.5 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {items.map((item: WorkerComplaintBiListItem) => {
                    const statusMeta = getComplaintStatusMeta(item.status);
                    const tierMeta = getComplaintRoutingTierMeta(item.routing_tier);
                    return (
                      <tr key={item.complaint_id} className="hover:bg-surface-muted/35">
                        <td className="px-3.5 py-2.5 font-mono text-xs font-semibold text-primary">
                          {item.complaint_code}
                        </td>
                        <td className="px-3.5 py-2.5">
                          <div className="font-medium text-foreground">{item.worker_display_name}</div>
                          <div className="font-mono text-xs text-muted">
                            {item.worker_code ?? "—"}
                            {item.cccd_masked ? ` · ${item.cccd_masked}` : ""}
                          </div>
                        </td>
                        <td className="px-3.5 py-2.5">
                          <div className="flex flex-wrap gap-1.5">
                            <StatusBadge tone="neutral">
                              {getComplaintCategoryLabel(item.category)}
                            </StatusBadge>
                            {item.routing_tier === "HR_BOD_ONLY" ? (
                              <StatusBadge tone={tierMeta.tone}>
                                <Lock className="h-3 w-3" aria-hidden />
                                <span>{tierMeta.label}</span>
                              </StatusBadge>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-3.5 py-2.5 text-xs text-foreground">
                          {item.project_name ?? item.project_id ?? "—"}
                        </td>
                        <td className="max-w-[300px] px-3.5 py-2.5">
                          <div className="truncate font-semibold text-foreground" title={item.title}>
                            {item.title}
                          </div>
                        </td>
                        <td className="px-3.5 py-2.5">
                          <StatusBadge tone={statusMeta.tone} dot>
                            {statusMeta.label}
                          </StatusBadge>
                        </td>
                        <td className="px-3.5 py-2.5 text-xs text-muted">
                          <div className="flex items-center gap-2.5">
                            <span className="inline-flex items-center gap-1" title="Ảnh bằng chứng">
                              <Camera className="h-3.5 w-3.5" aria-hidden />
                              {item.photo_count}
                            </span>
                            <span className="inline-flex items-center gap-1" title="Phản hồi công khai">
                              <MessageSquare className="h-3.5 w-3.5" aria-hidden />
                              {item.message_count}
                            </span>
                            {item.internal_message_count > 0 ? (
                              <span
                                className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300"
                                title="Ghi chú nội bộ"
                              >
                                <EyeOff className="h-3.5 w-3.5" aria-hidden />
                                {item.internal_message_count}
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-3.5 py-2.5 text-xs text-muted whitespace-nowrap">
                          {formatWorkerDateVi(item.created_at)}
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          <Button
                            variant="soft"
                            size="sm"
                            data-testid={`bi-complaint-open-${item.complaint_code}`}
                            onClick={() => void openComplaintDetail(item.complaint_id)}
                          >
                            Xem &amp; xử lý
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {totalPages > 1 ? (
              <div className="mt-3 flex items-center justify-between gap-3 text-xs text-muted">
                <span>
                  Trang {currentPage} / {totalPages} ({total} khiếu nại)
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={offset <= 0 || loading}
                    onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_LIMIT))}
                  >
                    Trang trước
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={offset + PAGE_LIMIT >= total || loading}
                    onClick={() => setOffset((prev) => prev + PAGE_LIMIT)}
                  >
                    Trang sau
                  </Button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </Card>

      {/* Detail & Handling Drawer */}
      <FormDialog
        open={selectedId !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && (updateBusy || msgBusy)) return;
          if (!nextOpen) {
            detailAbortRef.current?.abort();
            detailSeqRef.current += 1;
            setDetailLoading(false);
            setSelectedId(null);
            setLightboxPhoto(null);
            updateIdemRef.current = null;
            escalateIdemRef.current = null;
            msgIdemRef.current = null;
          }
        }}
        title={detail ? `${detail.complaint_code} — ${detail.title}` : "Chi tiết khiếu nại NLĐ"}
        description={
          detail
            ? `${detail.worker_display_name}${detail.worker_code ? ` (${detail.worker_code})` : ""} · Tạo lúc ${formatWorkerDateVi(detail.created_at)}`
            : undefined
        }
        closeDisabled={updateBusy || msgBusy}
        contentClassName="sm:w-[min(54rem,calc(100vw-2rem))]"
        dataTestId="bi-complaint-detail-dialog"
      >
        {detailLoading ? (
          <p role="status" className="py-8 text-center text-sm text-muted">
            Đang tải chi tiết khiếu nại…
          </p>
        ) : detailError ? (
          <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-800 dark:text-rose-200">
            {detailError}
          </div>
        ) : detail ? (
          <div className="flex flex-col gap-5">
            {/* Badges & metadata */}
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={getComplaintStatusMeta(detail.status).tone} dot>
                {getComplaintStatusMeta(detail.status).label}
              </StatusBadge>
              <StatusBadge tone="neutral">
                {getComplaintCategoryLabel(detail.category)}
              </StatusBadge>
              <StatusBadge tone={getComplaintRoutingTierMeta(detail.routing_tier).tone}>
                {detail.routing_tier === "HR_BOD_ONLY" ? <Lock className="h-3 w-3" aria-hidden /> : null}
                <span>{getComplaintRoutingTierMeta(detail.routing_tier).label}</span>
              </StatusBadge>
              {detail.project_name ? (
                <StatusBadge tone="neutral">{detail.project_name}</StatusBadge>
              ) : null}
              <span className="ml-auto font-mono text-xs text-muted">v{detail.version}</span>
            </div>

            <dl className="grid grid-cols-1 gap-2 rounded-2xl border border-border/70 bg-surface-muted/35 p-3.5 text-xs sm:grid-cols-3">
              <div>
                <dt className="text-muted">Người lao động</dt>
                <dd className="mt-0.5 font-semibold text-foreground">
                  {detail.worker_display_name}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Mã NLĐ / CCCD</dt>
                <dd className="mt-0.5 font-mono text-foreground">
                  {detail.worker_code ?? "—"} {detail.cccd_masked ? `· ${detail.cccd_masked}` : ""}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Cập nhật gần nhất</dt>
                <dd className="mt-0.5 text-foreground">{formatWorkerDateVi(detail.updated_at)}</dd>
              </div>
            </dl>

            {/* Description */}
            <div className="rounded-2xl border border-border/80 bg-surface p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                Nội dung khiếu nại
              </h3>
              <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                {detail.description}
              </p>
            </div>

            {/* Photos */}
            {detail.photos.length > 0 ? (
              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                  Ảnh bằng chứng ({detail.photos.length})
                </h3>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  {detail.photos.map((photo, index) => (
                    <button
                      key={photo.photo_id}
                      type="button"
                      onClick={() =>
                        setLightboxPhoto({
                          url: photo.url,
                          label: `Ảnh bằng chứng ${index + 1} (${detail.complaint_code})`,
                        })
                      }
                      className="overflow-hidden rounded-xl border border-border bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={photo.url}
                        alt={`Ảnh bằng chứng ${index + 1}`}
                        className="h-28 w-full object-cover"
                      />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Update status / resolution + Escalate to HR/BoD */}
            {detail.can_update_status ? (
              <div className="rounded-2xl border border-border/80 bg-surface-muted/35 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[var(--navy)]">
                    Cập nhật trạng thái &amp; kết quả xử lý
                  </h3>
                  {canEscalateDetail ? (
                    confirmEscalate ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-rose-700 dark:text-rose-300">
                          Chuyển sang bảo mật HR/BoD (QLDA sẽ bị ẩn)?
                        </span>
                        <Button
                          variant="danger"
                          size="sm"
                          loading={updateBusy}
                          data-testid="bi-complaint-escalate-confirm"
                          onClick={() => void handleEscalateToHrBod()}
                        >
                          Xác nhận chuyển cấp
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={updateBusy}
                          onClick={() => setConfirmEscalate(false)}
                        >
                          Hủy
                        </Button>
                      </div>
                    ) : (
                      <Button
                        variant="danger-outline"
                        size="sm"
                        data-testid="bi-complaint-escalate-btn"
                        disabled={updateBusy}
                        onClick={() => setConfirmEscalate(true)}
                      >
                        <ShieldAlert className="h-3.5 w-3.5" aria-hidden />
                        <span>Chuyển cấp bảo mật HR/BoD</span>
                      </Button>
                    )
                  ) : null}
                </div>

                <form
                  onSubmit={(e) => void handleSaveUpdate(e)}
                  className="mt-3 flex flex-col gap-3"
                  noValidate
                >
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1">
                      <label htmlFor={editStatusId} className="text-xs font-medium text-foreground">
                        Trạng thái xử lý
                      </label>
                      <select
                        id={editStatusId}
                        value={editStatus}
                        disabled={updateBusy}
                        onChange={(e) => setEditStatus(e.target.value as WorkerComplaintStatus)}
                        className="min-h-10 rounded-xl border border-border bg-surface px-3 text-sm text-foreground"
                      >
                        {BI_STATUS_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor={editSummaryId} className="text-xs font-medium text-foreground">
                      Tóm tắt kết quả xử lý (hiển thị cho NLĐ khi cập nhật)
                    </label>
                    <textarea
                      id={editSummaryId}
                      rows={3}
                      maxLength={2000}
                      disabled={updateBusy}
                      value={editSummary}
                      onChange={(e) => setEditSummary(e.target.value)}
                      placeholder="Ghi ngắn gọn kết quả xác minh hoặc hướng xử lý…"
                      className="rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground"
                    />
                  </div>

                  {updateError ? (
                    <div
                      role="alert"
                      className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-800 dark:text-rose-200"
                    >
                      {updateError}
                    </div>
                  ) : null}

                  <div className="flex justify-end">
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      loading={updateBusy}
                      data-testid="bi-complaint-save-status-btn"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                      <span>{updateBusy ? "Đang lưu…" : "Lưu cập nhật"}</span>
                    </Button>
                  </div>
                </form>
              </div>
            ) : null}

            {/* 2-way messaging: PUBLIC vs INTERNAL_ONLY */}
            <div className="flex flex-col gap-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                Lịch sử trao đổi &amp; ghi chú nội bộ ({detail.messages.length})
              </h3>

              {detail.messages.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border px-3.5 py-3 text-xs text-muted">
                  Chưa có phản hồi hay ghi chú nội bộ nào.
                </p>
              ) : (
                <div
                  className="flex max-h-72 flex-col gap-2.5 overflow-y-auto rounded-2xl border border-border/70 bg-surface-muted/30 p-3"
                  data-testid="bi-complaint-messages"
                >
                  {detail.messages.map((msg) => {
                    const isInternal = msg.visibility === "INTERNAL_ONLY";
                    const isWorker = msg.sender_kind === "WORKER";
                    return (
                      <div
                        key={msg.message_id}
                        data-visibility={msg.visibility}
                        className={
                          isInternal
                            ? "rounded-2xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5"
                            : isWorker
                              ? "mr-auto max-w-[90%] rounded-2xl border border-border bg-surface px-3.5 py-2.5"
                              : "ml-auto max-w-[90%] rounded-2xl border border-primary/25 bg-[var(--selected-bg)] px-3.5 py-2.5"
                        }
                      >
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
                          <span className="font-semibold text-foreground">
                            {msg.sender_display_label}
                          </span>
                          {isInternal ? (
                            <StatusBadge tone="warning">
                              <EyeOff className="h-3 w-3" aria-hidden />
                              <span>Ghi chú nội bộ (ẩn với NLĐ)</span>
                            </StatusBadge>
                          ) : (
                            <StatusBadge tone="info">Công khai với NLĐ</StatusBadge>
                          )}
                          <span className="ml-auto">{formatWorkerDateVi(msg.created_at)}</span>
                        </div>
                        <p className="mt-1.5 whitespace-pre-wrap text-sm text-foreground">
                          {msg.body}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Message Composer with PUBLIC / INTERNAL_ONLY tabs */}
              <form
                onSubmit={(e) => void handleSendBiMessage(e)}
                className="flex flex-col gap-2.5 rounded-2xl border border-border/80 bg-surface p-3.5"
                noValidate
              >
                <div
                  role="tablist"
                  aria-label="Chọn chế độ hiển thị tin nhắn"
                  className="flex flex-wrap gap-2"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={msgVisibility === "PUBLIC"}
                    data-testid="bi-msg-tab-PUBLIC"
                    onClick={() => setMsgVisibility("PUBLIC")}
                    className={
                      msgVisibility === "PUBLIC"
                        ? "inline-flex min-h-9 items-center gap-1.5 rounded-full bg-primary px-3.5 py-1 text-xs font-semibold text-on-primary"
                        : "inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border bg-surface-muted px-3.5 py-1 text-xs font-medium text-muted hover:text-foreground"
                    }
                  >
                    <MessageSquare className="h-3.5 w-3.5" aria-hidden />
                    <span>Phản hồi NLĐ (Công khai)</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={msgVisibility === "INTERNAL_ONLY"}
                    data-testid="bi-msg-tab-INTERNAL_ONLY"
                    onClick={() => setMsgVisibility("INTERNAL_ONLY")}
                    className={
                      msgVisibility === "INTERNAL_ONLY"
                        ? "inline-flex min-h-9 items-center gap-1.5 rounded-full bg-amber-600 px-3.5 py-1 text-xs font-semibold text-white"
                        : "inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border bg-surface-muted px-3.5 py-1 text-xs font-medium text-muted hover:text-foreground"
                    }
                  >
                    <EyeOff className="h-3.5 w-3.5" aria-hidden />
                    <span>Ghi chú nội bộ (Ẩn với NLĐ)</span>
                  </button>
                </div>

                <label htmlFor={msgBodyId} className="sr-only">
                  Nội dung tin nhắn
                </label>
                <textarea
                  id={msgBodyId}
                  rows={3}
                  maxLength={4000}
                  disabled={msgBusy}
                  value={msgBody}
                  onChange={(e) => {
                    setMsgBody(e.target.value);
                    if (msgError) setMsgError(null);
                  }}
                  placeholder={
                    msgVisibility === "INTERNAL_ONLY"
                      ? "Ghi chú nội bộ giữa HR / BoD / QLDA (NLĐ tuyệt đối không thấy)…"
                      : "Nhập phản hồi gửi tới Người lao động…"
                  }
                  className="rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground"
                />

                {msgError ? (
                  <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-300">
                    {msgError}
                  </p>
                ) : null}

                <div className="flex justify-end">
                  <Button
                    type="submit"
                    variant={msgVisibility === "INTERNAL_ONLY" ? "secondary" : "primary"}
                    size="sm"
                    loading={msgBusy}
                    data-testid="bi-msg-submit-btn"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden />
                    <span>
                      {msgBusy
                        ? "Đang gửi…"
                        : msgVisibility === "INTERNAL_ONLY"
                          ? "Lưu ghi chú nội bộ"
                          : "Gửi phản hồi cho NLĐ"}
                    </span>
                  </Button>
                </div>
              </form>
            </div>
          </div>
        ) : null}
      </FormDialog>

      {/* Lightbox */}
      <FormDialog
        open={lightboxPhoto !== null}
        onOpenChange={(open) => {
          if (!open) setLightboxPhoto(null);
        }}
        title={lightboxPhoto?.label ?? "Xem ảnh bằng chứng"}
        contentClassName="sm:w-[min(52rem,calc(100vw-2rem))]"
      >
        {lightboxPhoto ? (
          <div className="flex flex-col items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={lightboxPhoto.url}
              alt={lightboxPhoto.label}
              className="max-h-[70dvh] w-auto rounded-xl border border-border object-contain"
            />
            <Button variant="secondary" size="sm" onClick={() => setLightboxPhoto(null)}>
              <X className="h-4 w-4" aria-hidden />
              <span>Đóng ảnh</span>
            </Button>
          </div>
        ) : null}
      </FormDialog>
    </PageShell>
  );
}

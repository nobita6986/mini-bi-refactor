"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ExternalLink, RefreshCw, Search, UserPlus } from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { formatWorkerDateVi } from "@/components/worker-portal/worker-portal-shell";
import type {
  WorkerReferralBiItem,
  WorkerReferralProgressStatus,
  WorkerReferralSourceMode,
  WorkerReferralsBiListPayload,
} from "@/lib/worker-referrals/contract";
import {
  buildInternalCrmLeadHref,
  getReferralProgressMeta,
  getReferralSourceMeta,
} from "@/lib/worker-referrals/ui-model";

const PAGE_LIMIT = 30;

export function InternalWorkerReferralsWorkspace({
  initialData = null,
}: {
  initialData?: WorkerReferralsBiListPayload | null;
} = {}) {
  const [data, setData] = useState<WorkerReferralsBiListPayload | null>(initialData);
  const [loading, setLoading] = useState<boolean>(initialData === null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<WorkerReferralProgressStatus | "">("");
  const [sourceFilter, setSourceFilter] = useState<WorkerReferralSourceMode | "">("");
  const [projectDraft, setProjectDraft] = useState("");
  const [projectApplied, setProjectApplied] = useState("");
  const [searchDraft, setSearchDraft] = useState("");
  const [searchApplied, setSearchApplied] = useState("");
  const [offset, setOffset] = useState(0);

  const listSeqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      listAbortRef.current?.abort();
    };
  }, []);

  const statusId = useId();
  const sourceId = useId();
  const projectId = useId();
  const searchId = useId();

  const requestReferrals = useCallback(
    async (
      signal?: AbortSignal,
    ): Promise<
      | { ok: true; payload: WorkerReferralsBiListPayload }
      | { ok: false; aborted: true }
      | { ok: false; aborted: false; message: string }
    > => {
      try {
        const sp = new URLSearchParams();
        if (statusFilter) sp.set("status", statusFilter);
        if (sourceFilter) sp.set("source_mode", sourceFilter);
        if (projectApplied.trim()) sp.set("project_id", projectApplied.trim());
        if (searchApplied.trim()) sp.set("search", searchApplied.trim());
        sp.set("limit", String(PAGE_LIMIT));
        sp.set("offset", String(offset));

        const res = await fetch(`/api/worker-referrals?${sp.toString()}`, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          signal,
        });
        if (signal?.aborted) {
          return { ok: false, aborted: true };
        }
        const json = (await res.json().catch(() => null)) as
          | (WorkerReferralsBiListPayload & { message?: string })
          | null;
        if (!res.ok || !json || !Array.isArray(json.items)) {
          return {
            ok: false,
            aborted: false,
            message: json?.message ?? "Không tải được danh sách giới thiệu NLĐ.",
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
          message: "Mất kết nối máy chủ khi tải danh sách giới thiệu NLĐ.",
        };
      }
    },
    [statusFilter, sourceFilter, projectApplied, searchApplied, offset],
  );

  const fetchReferrals = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const seq = ++listSeqRef.current;

    setLoading(true);
    setLoadError(null);
    const result = await requestReferrals(controller.signal);
    if (seq !== listSeqRef.current || controller.signal.aborted) {
      return;
    }
    if (!result.ok) {
      if (!result.aborted) setLoadError(result.message);
    } else {
      setData(result.payload);
    }
    setLoading(false);
  }, [requestReferrals]);

  useEffect(() => {
    if (initialData !== null) return;
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const seq = ++listSeqRef.current;

    void (async () => {
      const result = await requestReferrals(controller.signal);
      if (seq !== listSeqRef.current || controller.signal.aborted) return;
      if (!result.ok) {
        if (!result.aborted) setLoadError(result.message);
      } else {
        setLoadError(null);
        setData(result.payload);
      }
      setLoading(false);
    })();
    return () => {
      controller.abort();
    };
  }, [initialData, requestReferrals]);

  function handleSearchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProjectApplied(projectDraft.trim());
    setSearchApplied(searchDraft.trim());
    setOffset(0);
  }

  function handleResetFilters() {
    setStatusFilter("");
    setSourceFilter("");
    setProjectDraft("");
    setProjectApplied("");
    setSearchDraft("");
    setSearchApplied("");
    setOffset(0);
  }

  const counts = data?.counts ?? {
    total: 0,
    submitted: 0,
    contacting: 0,
    hired: 0,
    not_eligible: 0,
  };
  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));
  const currentPage = Math.floor(offset / PAGE_LIMIT) + 1;

  return (
    <PageShell dataTestId="bi-worker-referrals-workspace">
      <PageHeader
        title="Giới thiệu NLĐ"
        badge={
          <StatusBadge tone="primary">
            <UserPlus className="h-3 w-3" aria-hidden />
            <span>{counts.total} lượt giới thiệu</span>
          </StatusBadge>
        }
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void fetchReferrals()}
            disabled={loading}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            <span>Tải lại</span>
          </Button>
        }
      />

      {/* Progress KPI Tiles */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5" data-testid="bi-referrals-counts">
        {[
          { key: "" as const, label: "Tổng cộng", count: counts.total, tone: "text-[var(--navy)]" },
          { key: "SUBMITTED" as const, label: "Đã tiếp nhận", count: counts.submitted, tone: "text-sky-700 dark:text-sky-300" },
          { key: "CONTACTING" as const, label: "Đang liên hệ", count: counts.contacting, tone: "text-amber-700 dark:text-amber-300" },
          { key: "HIRED" as const, label: "Đã đi làm", count: counts.hired, tone: "text-emerald-700 dark:text-emerald-300" },
          { key: "NOT_ELIGIBLE" as const, label: "Chưa phù hợp", count: counts.not_eligible, tone: "text-muted" },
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
          onSubmit={handleSearchSubmit}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5"
          data-testid="bi-referrals-filters"
        >
          <div className="flex flex-col gap-1">
            <label htmlFor={statusId} className="text-xs font-medium text-muted">
              Tiến độ CRM
            </label>
            <select
              id={statusId}
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as WorkerReferralProgressStatus | "");
                setOffset(0);
              }}
              className="min-h-10 rounded-xl border border-border bg-surface px-3 text-sm text-foreground"
            >
              <option value="">Tất cả trạng thái</option>
              <option value="SUBMITTED">Đã tiếp nhận</option>
              <option value="CONTACTING">Đang liên hệ</option>
              <option value="HIRED">Đã đi làm</option>
              <option value="NOT_ELIGIBLE">Chưa phù hợp</option>
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={sourceId} className="text-xs font-medium text-muted">
              Kênh giới thiệu
            </label>
            <select
              id={sourceId}
              value={sourceFilter}
              onChange={(e) => {
                setSourceFilter(e.target.value as WorkerReferralSourceMode | "");
                setOffset(0);
              }}
              className="min-h-10 rounded-xl border border-border bg-surface px-3 text-sm text-foreground"
            >
              <option value="">Tất cả kênh</option>
              <option value="DIRECT_FORM">Gửi trực tiếp</option>
              <option value="REFERRAL_LINK">Qua link</option>
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={projectId} className="text-xs font-medium text-muted">
              Mã dự án
            </label>
            <input
              id={projectId}
              type="text"
              value={projectDraft}
              onChange={(e) => setProjectDraft(e.target.value)}
              placeholder="VD: chflex"
              className="min-h-10 rounded-xl border border-border bg-surface px-3 text-sm text-foreground"
            />
          </div>

          <div className="flex flex-col gap-1 lg:col-span-2">
            <label htmlFor={searchId} className="text-xs font-medium text-muted">
              Tìm kiếm (người giới thiệu, mã GT-..., ứng viên)
            </label>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                  aria-hidden
                />
                <input
                  id={searchId}
                  type="search"
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  placeholder="Tên NLĐ, mã GT-..., tên ứng viên…"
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

      {/* Referrals Table */}
      <Card>
        {loadError ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-800 dark:text-rose-200"
          >
            {loadError}
          </div>
        ) : loading && items.length === 0 ? (
          <p role="status" className="py-8 text-center text-sm text-muted">
            Đang tải danh sách giới thiệu NLĐ…
          </p>
        ) : items.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted">
            Chưa có lượt giới thiệu nào khớp với bộ lọc hiện tại.
          </p>
        ) : (
          <>
            <div
              tabIndex={0}
              role="region"
              aria-label="Danh sách giới thiệu NLĐ"
              className="overflow-x-auto rounded-xl border border-border/80"
              aria-busy={loading || undefined}
            >
              <table className="w-full min-w-[920px] border-collapse text-left text-sm">
                <thead className="bg-surface-muted/70 text-xs font-semibold text-muted">
                  <tr>
                    <th scope="col" className="px-3.5 py-2.5">Người giới thiệu</th>
                    <th scope="col" className="px-3.5 py-2.5">Ứng viên</th>
                    <th scope="col" className="px-3.5 py-2.5">Kênh</th>
                    <th scope="col" className="px-3.5 py-2.5">Tin tuyển dụng / Dự án</th>
                    <th scope="col" className="px-3.5 py-2.5">Tiến độ CRM</th>
                    <th scope="col" className="px-3.5 py-2.5">Ngày tạo</th>
                    <th scope="col" className="px-3.5 py-2.5 text-right">CRM Lead</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {items.map((item: WorkerReferralBiItem) => {
                    const progress = getReferralProgressMeta(item.progress_status);
                    const source = getReferralSourceMeta(item.source_mode);
                    const crmHref = buildInternalCrmLeadHref(item);
                    return (
                      <tr key={item.referral_id} className="hover:bg-surface-muted/35">
                        <td className="px-3.5 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                            <span>{item.referred_by_worker_name}</span>
                            {item.referred_by_account_origin === "SELF_REGISTERED" ? (
                              <StatusBadge tone="info">Tự đăng ký</StatusBadge>
                            ) : null}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-xs text-muted">
                            <span>{item.referred_by_worker_code ?? "—"}</span>
                            <span className="rounded bg-primary/10 px-1.5 py-0.5 font-semibold text-primary">
                              {item.referral_code_used}
                            </span>
                            {item.referred_by_registration_phone ? (
                              <span>{item.referred_by_registration_phone}</span>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-3.5 py-2.5">
                          <div className="font-medium text-foreground">{item.candidate_name}</div>
                          <div className="font-mono text-xs text-muted">
                            {item.candidate_phone_masked}
                          </div>
                          {item.note ? (
                            <div
                              className="mt-0.5 max-w-[220px] truncate text-xs text-muted"
                              title={item.note}
                            >
                              Ghi chú: {item.note}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3.5 py-2.5">
                          <StatusBadge tone={source.tone}>{source.label}</StatusBadge>
                        </td>
                        <td className="px-3.5 py-2.5 text-xs">
                          <div className="font-medium text-foreground">
                            {item.job_title ?? "Tư vấn chung"}
                          </div>
                          {item.project_name || item.project_id ? (
                            <div className="text-muted">
                              {item.project_name ?? item.project_id}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3.5 py-2.5">
                          <StatusBadge tone={progress.tone} dot>
                            {progress.label}
                          </StatusBadge>
                        </td>
                        <td className="px-3.5 py-2.5 text-xs text-muted whitespace-nowrap">
                          {formatWorkerDateVi(item.created_at)}
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          <Link
                            href={crmHref}
                            data-testid={`bi-referral-crm-link-${item.referral_id}`}
                            className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-primary/35 bg-[var(--selected-bg)] px-3 py-1 text-xs font-semibold text-primary transition-colors hover:bg-primary hover:text-on-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                          >
                            <span>Mở CRM Lead</span>
                            <ExternalLink className="h-3 w-3" aria-hidden />
                          </Link>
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
                  Trang {currentPage} / {totalPages} ({total} lượt giới thiệu)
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
    </PageShell>
  );
}

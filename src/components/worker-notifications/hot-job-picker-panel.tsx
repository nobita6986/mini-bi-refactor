"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Building2, MapPin, Search, Sparkles, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import type {
  HotJobPickerItemDto,
  WorkerNotifFilterOptionsDto,
} from "@/lib/worker-notifications/contract";

import {
  buildHotJobsPickerUrl,
  formatHotJobIncomeSummary,
  workerNotifUiErrorMessage,
} from "./worker-notifications-ui-model";

export function HotJobPickerPanel({
  provinces,
  onSelectJob,
  onClose,
}: {
  provinces: WorkerNotifFilterOptionsDto["provinces"];
  onSelectJob: (job: HotJobPickerItemDto, applyProvinceFilter: boolean) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [provinceId, setProvinceId] = useState("");
  const [applyProvinceFilter, setApplyProvinceFilter] = useState(true);
  const [items, setItems] = useState<HotJobPickerItemDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const loadHotJobs = useCallback(async (q: string, provId: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);

    try {
      const res = await fetch(
        buildHotJobsPickerUrl({ q, provinceId: provId, limit: 20 }),
        {
          method: "GET",
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;

      const payload = (await res.json().catch(() => null)) as
        | { ok?: boolean; items?: HotJobPickerItemDto[]; code?: string }
        | null;
      if (controller.signal.aborted) return;

      if (!res.ok || !payload?.ok || !Array.isArray(payload.items)) {
        setLoading(false);
        setError(workerNotifUiErrorMessage(payload?.code));
        return;
      }

      setItems(payload.items);
      setLoading(false);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError" || controller.signal.aborted) {
        return;
      }
      setLoading(false);
      setError(workerNotifUiErrorMessage("WORKER_NOTIF_UNAVAILABLE"));
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadHotJobs(query, provinceId);
    }, 200);
    return () => {
      window.clearTimeout(timer);
    };
  }, [query, provinceId, loadHotJobs]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  return (
    <div
      data-testid="worker-notif-hot-job-picker"
      className="rounded-2xl border border-primary/30 bg-primary/[0.04] p-3.5 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-[var(--navy)]">
            Chọn nhanh từ Job Hot đang tuyển
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng bộ chọn Job Hot"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-foreground"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
        <div className="relative sm:col-span-7">
          <label htmlFor="hot-job-picker-search" className="sr-only">
            Tìm việc hot (hỗ trợ không dấu)
          </label>
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            id="hot-job-picker-search"
            data-testid="hot-job-picker-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Tìm tên công ty, KCN, tỉnh (gõ có hoặc không dấu)…"
            className="h-10 w-full rounded-xl border border-border bg-surface pl-9 pr-3 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/40"
          />
        </div>
        <div className="sm:col-span-5">
          <label htmlFor="hot-job-picker-province" className="sr-only">
            Lọc Job Hot theo Tỉnh/Thành
          </label>
          <select
            id="hot-job-picker-province"
            data-testid="hot-job-picker-province"
            value={provinceId}
            onChange={(e) => setProvinceId(e.target.value)}
            className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/40"
          >
            <option value="">Tất cả Tỉnh/Thành</option>
            {provinces.map((p) => (
              <option key={p.province_id} value={p.province_id}>
                {p.display_name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <label className="flex items-center gap-2 text-xs text-muted">
        <input
          type="checkbox"
          checked={applyProvinceFilter}
          onChange={(e) => setApplyProvinceFilter(e.target.checked)}
          className="h-4 w-4 rounded border-border accent-primary"
        />
        <span>Tự động lọc đối tượng nhận tin theo Tỉnh/Thành của tin tuyển dụng này</span>
      </label>

      {error ? (
        <p role="alert" className="text-xs text-rose-600 dark:text-rose-300">
          {error}
        </p>
      ) : null}

      <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
        {loading ? (
          <p className="py-4 text-center text-xs text-muted">Đang tìm Job Hot…</p>
        ) : items.length === 0 ? (
          <p className="py-4 text-center text-xs text-muted">
            Không tìm thấy tin tuyển dụng công khai nào khớp từ khóa.
          </p>
        ) : (
          items.map((job) => (
            <div
              key={job.brief_id}
              data-testid={`hot-job-option-${job.brief_id}`}
              className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-sm font-semibold text-[var(--navy)]">
                    <Building2 className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                    {job.customer_name}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-surface-muted px-2 py-0.5 text-[11px] text-muted">
                    <MapPin className="h-3 w-3" aria-hidden="true" />
                    {job.province_name}
                    {job.industrial_park_name ? ` · ${job.industrial_park_name}` : ""}
                  </span>
                </div>
                <p className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  {formatHotJobIncomeSummary(job)}
                  {typeof job.expected_headcount === "number" && job.expected_headcount > 0
                    ? ` · Cần ${job.expected_headcount} NLĐ`
                    : ""}
                </p>
                <p className="truncate font-mono text-[11px] text-muted">
                  {job.deep_link_path}
                </p>
              </div>
              <Button
                size="sm"
                variant="soft"
                data-testid={`hot-job-select-${job.brief_id}`}
                onClick={() => onSelectJob(job, applyProvinceFilter)}
              >
                Điền nhanh
              </Button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

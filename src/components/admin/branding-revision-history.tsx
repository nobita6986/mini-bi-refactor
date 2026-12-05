"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { BRANDING_REVISION_PAGE_SIZE } from "@/lib/appearance/contract";

type Revision = { revisionId: string; revisionNumber: number };

type HistoryPage<TRow> = {
  version: number;
  rows: TRow[];
  hasMore: boolean;
};

export function useBrandingRevisionHistory<TRow extends Revision>(
  endpoint: string,
  version: number | undefined,
  recent: TRow[] | undefined,
) {
  const [older, setOlder] = useState<HistoryPage<TRow> | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const page = older?.version === version ? older : null;
  const revisions = [...(recent ?? []), ...(page?.rows ?? [])];
  const before = revisions.at(-1)?.revisionNumber;
  const hasMore = (page?.hasMore ?? recent?.length === BRANDING_REVISION_PAGE_SIZE)
    && before !== undefined && before > 1;

  async function loadMore() {
    if (pending || !hasMore || version === undefined) return;
    setError(null);
    setPending(true);
    try {
      const response = await fetch(`${endpoint}?before_revision_number=${before}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      const body = (await response.json()) as {
        ok?: boolean;
        data?: {
          branding?: { version: number };
          active?: { version: number };
          revisions: TRow[];
        };
      };
      if (!response.ok || !body.ok || !Array.isArray(body.data?.revisions)) {
        setError("Không thể tải các phiên bản cũ hơn.");
        return;
      }
      const { branding, active, revisions: rows } = body.data;
      if ((branding?.version ?? active?.version) !== version) {
        setError("Lịch sử đã thay đổi. Bấm Tải lại để xem danh sách mới nhất.");
        return;
      }
      setOlder({
        version,
        rows: [...(page?.rows ?? []), ...rows],
        hasMore: rows.length === BRANDING_REVISION_PAGE_SIZE,
      });
    } catch {
      setError("Không thể tải các phiên bản cũ hơn.");
    } finally {
      setPending(false);
    }
  }

  return { revisions, hasMore, pending, error, loadMore };
}

export function BrandingRevisionHistoryMore({
  history,
  disabled,
}: {
  history: Pick<ReturnType<typeof useBrandingRevisionHistory>, "hasMore" | "pending" | "error" | "loadMore">;
  disabled: boolean;
}) {
  if (!history.hasMore) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        disabled={disabled || history.pending}
        loading={history.pending}
        onClick={history.loadMore}
      >
        {history.pending ? "Đang tải..." : "Xem thêm phiên bản cũ"}
      </Button>
      {history.error ? <p className="text-sm text-muted" role="status">{history.error}</p> : null}
    </div>
  );
}

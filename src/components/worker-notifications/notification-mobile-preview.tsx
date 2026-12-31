"use client";

import { useState } from "react";
import { Bell, ImageOff, Link2, Smartphone } from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import type { WorkerNotifCategory } from "@/lib/worker-notifications/contract";

import { CAMPAIGN_CATEGORY_META } from "./worker-notifications-ui-model";

export function NotificationMobilePreview({
  title,
  body,
  category,
  imageUrl,
  ctaLabel,
  deepLinkPath,
}: {
  title: string;
  body: string;
  category: WorkerNotifCategory;
  imageUrl: string;
  ctaLabel: string;
  deepLinkPath: string;
}) {
  const { brandName } = useOrgBranding();
  const [failedImageUrl, setFailedImageUrl] = useState<string | null>(null);
  const categoryMeta = CAMPAIGN_CATEGORY_META[category];

  const displayTitle = title.trim() || "Tiêu đề thông báo sẽ hiển thị tại đây";
  const displayBody =
    body.trim() ||
    "Mô tả quyền lợi, mức thu nhập, địa điểm làm việc hoặc thông tin ưu đãi dành cho người lao động…";
  const displayCta = ctaLabel.trim() || "Xem chi tiết";
  const cleanImageUrl = imageUrl.trim();
  const hasImage = cleanImageUrl.length > 0 && failedImageUrl !== cleanImageUrl;
  const appLabel = `Việc làm ${brandName}`;

  return (
    <div
      data-testid="worker-notif-mobile-preview"
      className="space-y-4 rounded-2xl border border-border/80 bg-surface-muted/40 p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted">
          <Smartphone className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          <span>Xem trước trực tiếp trên điện thoại</span>
        </div>
        <StatusBadge tone={categoryMeta.tone}>{categoryMeta.label}</StatusBadge>
      </div>

      {/* Android BigPictureStyle Preview */}
      <div
        data-testid="worker-notif-preview-android"
        className="rounded-2xl border border-border bg-surface p-3.5 shadow-sm"
      >
        <div className="mb-2 flex items-center justify-between gap-2 text-[11px] text-muted">
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary/15 text-primary">
              <Bell className="h-3 w-3" aria-hidden="true" />
            </span>
            <span>{appLabel}</span>
            <span aria-hidden="true">·</span>
            <span>Vừa xong</span>
          </div>
          <span className="rounded bg-surface-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase text-muted">
            Android · BigPicture
          </span>
        </div>

        <p className="text-sm font-semibold leading-snug text-[var(--navy)] break-words">
          {displayTitle}
        </p>
        <p className="mt-1 line-clamp-3 text-xs leading-relaxed text-muted break-words">
          {displayBody}
        </p>

        {cleanImageUrl ? (
          hasImage ? (
            <div className="mt-2.5 overflow-hidden rounded-xl border border-border/70 bg-surface-muted">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={cleanImageUrl}
                alt="Ảnh banner xem trước trên Android"
                onError={() => setFailedImageUrl(cleanImageUrl)}
                className="h-32 w-full object-cover"
              />
            </div>
          ) : (
            <div className="mt-2.5 flex items-center gap-2 rounded-xl border border-dashed border-amber-400/70 bg-amber-50/70 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
              <ImageOff className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Không tải được ảnh banner từ URL hiện tại.</span>
            </div>
          )
        ) : null}

        <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/60 pt-2">
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary">
            {displayCta}
          </span>
          <span className="truncate font-mono text-[10px] text-muted">
            vlmb_promo
          </span>
        </div>
      </div>

      {/* iOS Lock Screen Alert Preview */}
      <div
        data-testid="worker-notif-preview-ios"
        className="rounded-2xl border border-border/80 bg-surface/95 p-3.5 shadow-sm"
      >
        <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-muted">
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-primary text-on-primary">
              <Bell className="h-3 w-3" aria-hidden="true" />
            </span>
            <span>{appLabel}</span>
          </div>
          <span className="rounded bg-surface-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase text-muted">
            iOS · Alert
          </span>
        </div>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold leading-snug text-[var(--navy)] break-words">
              {displayTitle}
            </p>
            <p className="mt-0.5 line-clamp-3 text-xs leading-relaxed text-muted break-words">
              {displayBody}
            </p>
          </div>
          {hasImage ? (
            <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-border/70 bg-surface-muted">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={cleanImageUrl}
                alt="Ảnh thu nhỏ iOS"
                className="h-full w-full object-cover"
              />
            </div>
          ) : null}
        </div>
      </div>

      {/* Deep Link destination pill */}
      <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-surface px-3 py-2 text-xs text-muted">
        <Link2 className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
        <span className="shrink-0 font-medium text-foreground">Mở khi chạm:</span>
        <code className="truncate font-mono text-[11px] text-primary">
          {deepLinkPath.trim() || "/viec-lam"}
        </code>
      </div>
    </div>
  );
}

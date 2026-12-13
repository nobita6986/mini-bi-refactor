"use client";

import { Images, Lock, Star } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import {
  buildProjectMediaPhotoUrl,
  buildPublicProjectPhotoUrl,
} from "@/lib/project-hub/project-hub-media-contract";
import { cn } from "@/lib/utils";

import {
  ProjectMediaLightbox,
  type ProjectMediaLightboxItem,
} from "./project-media-lightbox";

export type ProjectMediaGalleryPhotoInput = {
  photo_id: string;
  album_id?: string;
  caption?: string | null;
  width?: number;
  height?: number;
  is_cover?: boolean;
  sort_order?: number;
  url?: string;
};

export type ProjectMediaGalleryAlbumInput = {
  album_id: string;
  title: string;
  description?: string | null;
  is_public?: boolean;
  sort_order?: number;
  photo_count?: number;
  photos: readonly ProjectMediaGalleryPhotoInput[];
};

export type ProjectMediaGalleryViewerProps = {
  albums: readonly ProjectMediaGalleryAlbumInput[];
  projectId?: string;
  projectName?: string;
  showPrivacyBadge?: boolean;
  variant?: "bi" | "portal";
  emptyMessage?: ReactNode;
  onLightboxOpenChange?: (open: boolean) => void;
  dataTestIdPrefix?: string;
  resolvePhotoUrl?: (photo: ProjectMediaGalleryPhotoInput) => string;
};

type FlattenedPhotoEntry = {
  photo: ProjectMediaGalleryPhotoInput;
  album: ProjectMediaGalleryAlbumInput;
  url: string;
};

export function ProjectMediaGalleryViewer({
  albums,
  projectId,
  projectName,
  showPrivacyBadge = false,
  variant = "bi",
  emptyMessage,
  onLightboxOpenChange,
  dataTestIdPrefix = "project-media",
  resolvePhotoUrl,
}: ProjectMediaGalleryViewerProps) {
  const [selectedAlbumId, setSelectedAlbumId] = useState<string>("ALL");
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const activeAlbumId = useMemo(() => {
    if (selectedAlbumId === "ALL") return "ALL";
    return albums.some((album) => album.album_id === selectedAlbumId)
      ? selectedAlbumId
      : "ALL";
  }, [albums, selectedAlbumId]);

  const activeAlbum = useMemo(
    () =>
      activeAlbumId === "ALL"
        ? null
        : (albums.find((album) => album.album_id === activeAlbumId) ?? null),
    [activeAlbumId, albums],
  );

  const totalPhotoCount = useMemo(
    () => albums.reduce((sum, album) => sum + album.photos.length, 0),
    [albums],
  );

  const visibleEntries = useMemo<FlattenedPhotoEntry[]>(() => {
    const sourceAlbums = activeAlbum ? [activeAlbum] : albums;
    const out: FlattenedPhotoEntry[] = [];
    for (const album of sourceAlbums) {
      for (const photo of album.photos) {
        const url = resolvePhotoUrl
          ? resolvePhotoUrl(photo)
          : photo.url ||
            (projectId
              ? buildProjectMediaPhotoUrl(projectId, photo.photo_id)
              : buildPublicProjectPhotoUrl(photo.photo_id));
        out.push({ photo, album, url });
      }
    }
    return out;
  }, [activeAlbum, albums, projectId, resolvePhotoUrl]);

  const lightboxItems = useMemo<ProjectMediaLightboxItem[]>(
    () =>
      visibleEntries.map(({ photo, album, url }) => ({
        photoId: photo.photo_id,
        url,
        caption: photo.caption ?? null,
        albumTitle: album.title,
        isPublic: showPrivacyBadge ? album.is_public : undefined,
        width: photo.width,
        height: photo.height,
      })),
    [showPrivacyBadge, visibleEntries],
  );

  const openLightbox = (index: number) => {
    setLightboxIndex(index);
    onLightboxOpenChange?.(true);
  };

  const closeLightbox = () => {
    setLightboxIndex(null);
    onLightboxOpenChange?.(false);
  };

  const isPortal = variant === "portal";

  if (albums.length === 0 || totalPhotoCount === 0) {
    return (
      <div
        data-testid={`${dataTestIdPrefix}-empty`}
        className={cn(
          "flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-8 text-center text-sm",
          isPortal
            ? "border-[var(--hud-border)] bg-[var(--hud-surface-elevated)] text-[var(--hud-muted)]"
            : "border-border bg-surface-muted/60 text-muted",
        )}
      >
        <Images className="h-6 w-6 opacity-60" aria-hidden="true" />
        <div>
          {emptyMessage ??
            (projectName
              ? `Chưa có ảnh nào cho dự án ${projectName}.`
              : "Chưa có ảnh dự án nào.")}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid={`${dataTestIdPrefix}-gallery-viewer`}
      className="min-w-0 max-w-full space-y-3"
    >
      {/* Album Filter Chip Bar */}
      <div
        role="tablist"
        aria-label="Lọc ảnh theo album"
        data-testid={`${dataTestIdPrefix}-album-chips`}
        className="flex max-w-full items-center gap-2 overflow-x-auto pb-1 scrollbar-thin"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeAlbumId === "ALL"}
          onClick={() => setSelectedAlbumId("ALL")}
          data-testid={`${dataTestIdPrefix}-chip-all`}
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition focus-visible:outline-none focus-visible:ring-2",
            activeAlbumId === "ALL"
              ? isPortal
                ? "border-[var(--hud-primary)] bg-[var(--hud-primary)] text-[var(--hud-on-primary)]"
                : "border-primary bg-primary text-on-primary"
              : isPortal
                ? "border-[var(--hud-border)] bg-[var(--hud-surface-elevated)] text-[var(--hud-text)] hover:border-[var(--hud-primary)]"
                : "border-border bg-surface text-[var(--navy)] hover:border-primary/50 hover:bg-surface-muted",
          )}
        >
          <span>Tất cả ({totalPhotoCount})</span>
        </button>

        {albums.map((album) => {
          const isSelected = activeAlbumId === album.album_id;
          const count = album.photo_count ?? album.photos.length;
          const isInternal = showPrivacyBadge && album.is_public === false;
          return (
            <button
              key={album.album_id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => setSelectedAlbumId(album.album_id)}
              data-testid={`${dataTestIdPrefix}-chip-${album.album_id}`}
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition focus-visible:outline-none focus-visible:ring-2",
                isSelected
                  ? isPortal
                    ? "border-[var(--hud-primary)] bg-[var(--hud-primary)] text-[var(--hud-on-primary)]"
                    : "border-primary bg-primary text-on-primary"
                  : isPortal
                    ? "border-[var(--hud-border)] bg-[var(--hud-surface-elevated)] text-[var(--hud-text)] hover:border-[var(--hud-primary)]"
                    : "border-border bg-surface text-[var(--navy)] hover:border-primary/50 hover:bg-surface-muted",
              )}
            >
              <span>
                {album.title} ({count})
              </span>
              {isInternal ? (
                <span
                  data-testid={`${dataTestIdPrefix}-chip-private-${album.album_id}`}
                  className={cn(
                    "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold",
                    isSelected
                      ? "bg-white/20 text-white"
                      : "border border-amber-500/30 bg-amber-500/12 text-amber-800 dark:text-amber-200",
                  )}
                >
                  <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                  Nội bộ
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {activeAlbum?.description ? (
        <p
          className={cn(
            "text-xs break-words",
            isPortal ? "text-[var(--hud-muted)]" : "text-muted",
          )}
        >
          {activeAlbum.description}
        </p>
      ) : null}

      {/* Thumbnail Grid */}
      {visibleEntries.length === 0 ? (
        <div
          className={cn(
            "rounded-xl border border-dashed px-4 py-6 text-center text-xs",
            isPortal
              ? "border-[var(--hud-border)] text-[var(--hud-muted)]"
              : "border-border text-muted",
          )}
        >
          Album này chưa có ảnh nào.
        </div>
      ) : (
        <div
          data-testid={`${dataTestIdPrefix}-grid`}
          className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 sm:gap-3"
        >
          {visibleEntries.map(({ photo, album, url }, idx) => {
            const isInternal = showPrivacyBadge && album.is_public === false;
            return (
              <button
                key={photo.photo_id}
                type="button"
                onClick={() => openLightbox(idx)}
                data-testid={`${dataTestIdPrefix}-thumb-${photo.photo_id}`}
                className={cn(
                  "group relative flex min-w-0 flex-col overflow-hidden rounded-xl border text-left transition focus-visible:outline-none focus-visible:ring-2",
                  isPortal
                    ? "border-[var(--hud-border)] bg-[var(--hud-surface-elevated)] hover:border-[var(--hud-primary)] focus-visible:ring-[var(--hud-primary)]/40"
                    : "border-border bg-surface hover:border-primary/60 focus-visible:ring-ring/40",
                )}
              >
                <div className="relative aspect-[4/3] w-full overflow-hidden bg-slate-900/10">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={url}
                    alt={photo.caption || album.title || "Ảnh dự án"}
                    loading="lazy"
                    className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.03]"
                  />
                  {!isPortal && photo.is_cover ? (
                    <span
                      data-testid={`${dataTestIdPrefix}-cover-badge-${photo.photo_id}`}
                      className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-primary/90 px-2 py-0.5 text-[10px] font-semibold text-on-primary shadow-sm"
                    >
                      <Star className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                      Ảnh bìa
                    </span>
                  ) : null}
                  {isInternal ? (
                    <span
                      data-testid={`${dataTestIdPrefix}-private-badge-${photo.photo_id}`}
                      className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-slate-950/75 px-2 py-0.5 text-[10px] font-medium text-amber-200"
                    >
                      <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                      Chỉ nội bộ
                    </span>
                  ) : null}
                </div>
                {photo.caption ? (
                  <div
                    className={cn(
                      "w-full truncate px-2.5 py-1.5 text-xs",
                      isPortal ? "text-[var(--hud-text)]" : "text-foreground",
                    )}
                    title={photo.caption}
                  >
                    {photo.caption}
                  </div>
                ) : null}
              </button>
            );
          })}
        </div>
      )}

      <ProjectMediaLightbox
        open={lightboxIndex !== null}
        items={lightboxItems}
        currentIndex={lightboxIndex ?? 0}
        onIndexChange={(nextIndex) => setLightboxIndex(nextIndex)}
        onClose={closeLightbox}
        dataTestIdPrefix={dataTestIdPrefix}
      />
    </div>
  );
}

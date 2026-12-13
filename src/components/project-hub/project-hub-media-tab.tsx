"use client";

import {
  ArrowRightLeft,
  FolderPlus,
  ImagePlus,
  Lock,
  Pencil,
  RefreshCw,
  Star,
  Trash2,
  Upload,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from "react";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  PROJECT_MEDIA_ALBUM_DESCRIPTION_MAX_LENGTH,
  PROJECT_MEDIA_ALBUM_TITLE_MAX_LENGTH,
  PROJECT_MEDIA_CAPTION_MAX_LENGTH,
  PROJECT_MEDIA_MAX_DIMENSION,
  PROJECT_MEDIA_MAX_FILES_PER_UPLOAD,
  PROJECT_MEDIA_MAX_FILE_BYTES,
  PROJECT_MEDIA_SORT_ORDER_MAX,
  PROJECT_MEDIA_SORT_ORDER_MIN,
  PROJECT_MEDIA_WEBP_QUALITY,
  buildProjectMediaPhotoUrl,
  projectProjectHubMediaOverview,
  projectProjectMediaAlbumSummary,
  type ProjectHubMediaOverview,
  type ProjectMediaAlbum,
  type ProjectMediaDeleteMode,
  type ProjectMediaPhoto,
} from "@/lib/project-hub/project-hub-media-contract";
import { cn } from "@/lib/utils";

import styles from "./project-hub.module.css";
import {
  classifyProjectHubApiFailure,
  extractProjectHubEnvelopeData,
} from "./project-hub-ui-model";
import { ProjectMediaGalleryViewer } from "./project-media-gallery-viewer";
import {
  ProjectMediaLightbox,
  type ProjectMediaLightboxItem,
} from "./project-media-lightbox";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 " +
  "disabled:cursor-not-allowed disabled:opacity-60";

const TEXTAREA_CLASS =
  "w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 " +
  "disabled:cursor-not-allowed disabled:opacity-60";

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

const PRECOMPRESS_THRESHOLD_BYTES = 2 * 1024 * 1024;

type MediaDialogState =
  | { kind: "none" }
  | { kind: "upload" }
  | { kind: "create-album" }
  | { kind: "edit-album"; album: ProjectMediaAlbum }
  | { kind: "delete-album"; album: ProjectMediaAlbum }
  | { kind: "edit-caption"; photo: ProjectMediaPhoto }
  | { kind: "move-photo"; photo: ProjectMediaPhoto }
  | { kind: "delete-photo"; photo: ProjectMediaPhoto };

function extractRegisteredAlbumId(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const rec = payload as Record<string, unknown>;
  if (rec.ok !== true || typeof rec.data !== "object" || rec.data === null) return null;
  const dataRec = rec.data as Record<string, unknown>;
  const album = projectProjectMediaAlbumSummary(dataRec.album);
  return album?.album_id ?? null;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function requestProjectMediaOverview(
  projectId: string,
  signal?: AbortSignal,
): Promise<
  | { ok: true; data: ProjectHubMediaOverview }
  | { ok: false; aborted: true }
  | { ok: false; aborted: false; message: string }
> {
  try {
    const res = await fetch(
      `/api/projects/${encodeURIComponent(projectId)}/media`,
      {
        method: "GET",
        cache: "no-store",
        signal,
        headers: { Accept: "application/json" },
      },
    );
    const payload: unknown = await res.json().catch(() => null);
    if (signal?.aborted) return { ok: false, aborted: true };

    if (!res.ok) {
      return {
        ok: false,
        aborted: false,
        message: classifyProjectHubApiFailure(res.status, payload).message,
      };
    }

    const parsed = extractProjectHubEnvelopeData(
      payload,
      projectProjectHubMediaOverview,
    );
    if (!parsed) {
      return {
        ok: false,
        aborted: false,
        message: "Dữ liệu thư viện ảnh không đúng định dạng quy định.",
      };
    }

    return { ok: true, data: parsed };
  } catch {
    if (signal?.aborted) return { ok: false, aborted: true };
    return {
      ok: false,
      aborted: false,
      message: "Không thể kết nối máy chủ để tải thư viện ảnh.",
    };
  }
}

async function maybeCompressImageFile(file: File): Promise<File> {
  if (
    typeof document === "undefined" ||
    typeof window === "undefined" ||
    file.size <= PRECOMPRESS_THRESHOLD_BYTES
  ) {
    return file;
  }

  let objectUrl: string | null = null;
  try {
    objectUrl = URL.createObjectURL(file);
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("image_decode_failed"));
      img.src = objectUrl!;
    });

    const naturalW = image.naturalWidth || image.width;
    const naturalH = image.naturalHeight || image.height;
    if (!naturalW || !naturalH) return file;

    const scale = Math.min(
      1,
      PROJECT_MEDIA_MAX_DIMENSION / Math.max(naturalW, naturalH),
    );
    const targetW = Math.max(1, Math.round(naturalW * scale));
    const targetH = Math.max(1, Math.round(naturalH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(image, 0, 0, targetW, targetH);

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/webp", PROJECT_MEDIA_WEBP_QUALITY / 100);
    });
    if (!blob || blob.size === 0 || blob.size >= file.size) return file;

    const baseName = file.name.replace(/\.[^.]+$/, "") || "photo";
    return new File([blob], `${baseName}.webp`, { type: "image/webp" });
  } catch {
    return file;
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

export function ProjectHubMediaTab({
  projectId,
  projectName,
  canManageMedia,
  initialMedia,
  onMediaUpdated,
}: {
  projectId: string;
  projectName: string;
  canManageMedia: boolean;
  initialMedia?: ProjectHubMediaOverview | null;
  onMediaUpdated?: (next: ProjectHubMediaOverview) => void;
}) {
  const notify = useNotify();
  const [overview, setOverview] = useState<ProjectHubMediaOverview | null>(
    initialMedia ?? null,
  );
  const [loading, setLoading] = useState(initialMedia === undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedAlbumId, setSelectedAlbumId] = useState<string>("ALL");
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const [dialog, setDialog] = useState<MediaDialogState>({ kind: "none" });
  const [busy, setBusy] = useState(false);
  const [togglingAlbumId, setTogglingAlbumId] = useState<string | null>(null);
  const [coverBusyPhotoId, setCoverBusyPhotoId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Album create / edit draft
  const [albumTitle, setAlbumTitle] = useState("");
  const [albumDescription, setAlbumDescription] = useState("");
  const [albumSortOrder, setAlbumSortOrder] = useState("0");
  const [albumIsPublic, setAlbumIsPublic] = useState(true);

  // Delete album draft
  const [deleteMode, setDeleteMode] = useState<ProjectMediaDeleteMode>("MOVE_PHOTOS");
  const [targetAlbumId, setTargetAlbumId] = useState("");

  // Upload draft
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [uploadMode, setUploadMode] = useState<"existing" | "new">("existing");
  const [uploadAlbumId, setUploadAlbumId] = useState("");
  const [newAlbumTitle, setNewAlbumTitle] = useState("");
  const [newAlbumIsPublic, setNewAlbumIsPublic] = useState(true);
  const [uploadCaption, setUploadCaption] = useState("");
  const [uploadDragging, setUploadDragging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);

  // Photo caption / move draft
  const [photoCaption, setPhotoCaption] = useState("");
  const [photoTargetAlbumId, setPhotoTargetAlbumId] = useState("");

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const requestSeqRef = useRef(0);
  const onMediaUpdatedRef = useRef(onMediaUpdated);

  useEffect(() => {
    onMediaUpdatedRef.current = onMediaUpdated;
  }, [onMediaUpdated]);

  const fetchMedia = useCallback(
    async (signal?: AbortSignal) => {
      const seq = ++requestSeqRef.current;
      const result = await requestProjectMediaOverview(projectId, signal);
      if (signal?.aborted || seq !== requestSeqRef.current) return;
      if (!result.ok) {
        if (!result.aborted) {
          setLoadError(result.message);
          setLoading(false);
        }
        return;
      }
      setOverview(result.data);
      onMediaUpdatedRef.current?.(result.data);
      setLoadError(null);
      setLoading(false);
    },
    [projectId],
  );

  useEffect(() => {
    if (initialMedia !== undefined) return;
    const controller = new AbortController();
    const seq = ++requestSeqRef.current;
    void requestProjectMediaOverview(projectId, controller.signal).then(
      (result) => {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        if (!result.ok) {
          if (!result.aborted) {
            setLoadError(result.message);
            setLoading(false);
          }
          return;
        }
        setOverview(result.data);
        onMediaUpdatedRef.current?.(result.data);
        setLoadError(null);
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [initialMedia, projectId]);

  const albums = useMemo(() => overview?.albums ?? [], [overview?.albums]);

  const activeAlbumId = useMemo(() => {
    if (selectedAlbumId === "ALL") return "ALL";
    return albums.some((a) => a.album_id === selectedAlbumId)
      ? selectedAlbumId
      : "ALL";
  }, [albums, selectedAlbumId]);

  const visibleAlbums = useMemo(
    () =>
      activeAlbumId === "ALL"
        ? albums
        : albums.filter((a) => a.album_id === activeAlbumId),
    [activeAlbumId, albums],
  );

  const lightboxItems = useMemo<ProjectMediaLightboxItem[]>(() => {
    const items: ProjectMediaLightboxItem[] = [];
    for (const album of visibleAlbums) {
      for (const photo of album.photos) {
        items.push({
          photoId: photo.photo_id,
          url: buildProjectMediaPhotoUrl(projectId, photo.photo_id),
          caption: photo.caption,
          albumTitle: album.title,
          isPublic: album.is_public,
          width: photo.width,
          height: photo.height,
        });
      }
    }
    return items;
  }, [projectId, visibleAlbums]);

  const photoIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    lightboxItems.forEach((item, idx) => map.set(item.photoId, idx));
    return map;
  }, [lightboxItems]);

  const closeDialog = () => {
    if (busy) return;
    setDialog({ kind: "none" });
    setFormError(null);
    setUploadProgress(null);
  };

  const openUploadDialog = () => {
    const hasAlbums = albums.length > 0;
    const defaultAlbumId =
      activeAlbumId !== "ALL" ? activeAlbumId : (albums[0]?.album_id ?? "");
    setUploadFiles([]);
    setUploadMode(hasAlbums ? "existing" : "new");
    setUploadAlbumId(defaultAlbumId);
    setNewAlbumTitle("");
    setNewAlbumIsPublic(true);
    setUploadCaption("");
    setUploadProgress(null);
    setFormError(null);
    setDialog({ kind: "upload" });
  };

  const openCreateAlbumDialog = () => {
    setAlbumTitle("");
    setAlbumDescription("");
    setAlbumSortOrder("0");
    setAlbumIsPublic(true);
    setFormError(null);
    setDialog({ kind: "create-album" });
  };

  const openEditAlbumDialog = (album: ProjectMediaAlbum) => {
    setAlbumTitle(album.title);
    setAlbumDescription(album.description ?? "");
    setAlbumSortOrder(String(album.sort_order));
    setAlbumIsPublic(album.is_public);
    setFormError(null);
    setDialog({ kind: "edit-album", album });
  };

  const openDeleteAlbumDialog = (album: ProjectMediaAlbum) => {
    const others = albums.filter((a) => a.album_id !== album.album_id);
    if (album.photos.length === 0) {
      setDeleteMode("EMPTY_ONLY");
      setTargetAlbumId("");
    } else if (others.length > 0) {
      setDeleteMode("MOVE_PHOTOS");
      setTargetAlbumId(others[0].album_id);
    } else {
      setDeleteMode("DELETE_WITH_PHOTOS");
      setTargetAlbumId("");
    }
    setFormError(null);
    setDialog({ kind: "delete-album", album });
  };

  const openEditCaptionDialog = (photo: ProjectMediaPhoto) => {
    setPhotoCaption(photo.caption ?? "");
    setFormError(null);
    setDialog({ kind: "edit-caption", photo });
  };

  const openMovePhotoDialog = (photo: ProjectMediaPhoto) => {
    const firstOther = albums.find((a) => a.album_id !== photo.album_id);
    setPhotoTargetAlbumId(firstOther?.album_id ?? "");
    setFormError(null);
    setDialog({ kind: "move-photo", photo });
  };

  const appendSelectedFiles = (incoming: FileList | File[]) => {
    const rejected: string[] = [];
    const valid: File[] = [];
    for (const file of Array.from(incoming)) {
      if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
        rejected.push(`${file.name} (chỉ hỗ trợ JPEG, PNG, WebP)`);
        continue;
      }
      valid.push(file);
    }
    setUploadFiles((prev) => {
      const merged = [...prev, ...valid];
      if (merged.length > PROJECT_MEDIA_MAX_FILES_PER_UPLOAD) {
        setFormError(
          `Mỗi lần tải tối đa ${PROJECT_MEDIA_MAX_FILES_PER_UPLOAD} ảnh.`,
        );
        return merged.slice(0, PROJECT_MEDIA_MAX_FILES_PER_UPLOAD);
      }
      setFormError(
        rejected.length > 0 ? `Bỏ qua tệp không hợp lệ: ${rejected.join(", ")}` : null,
      );
      return merged;
    });
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setUploadDragging(false);
    if (busy || !event.dataTransfer?.files?.length) return;
    appendSelectedFiles(event.dataTransfer.files);
  };

  const handleUploadSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setFormError(null);

    if (uploadFiles.length === 0) {
      setFormError("Vui lòng chọn ít nhất 1 tệp ảnh (JPEG, PNG hoặc WebP).");
      return;
    }

    if (uploadMode === "existing" && !uploadAlbumId) {
      setFormError("Vui lòng chọn album đích.");
      return;
    }

    const trimmedNewTitle = newAlbumTitle.trim();
    if (uploadMode === "new") {
      if (!trimmedNewTitle) {
        setFormError("Vui lòng nhập tên album mới.");
        return;
      }
      if (trimmedNewTitle.length > PROJECT_MEDIA_ALBUM_TITLE_MAX_LENGTH) {
        setFormError(
          `Tên album tối đa ${PROJECT_MEDIA_ALBUM_TITLE_MAX_LENGTH} ký tự.`,
        );
        return;
      }
    }

    const trimmedCaption = uploadCaption.trim();
    if (trimmedCaption.length > PROJECT_MEDIA_CAPTION_MAX_LENGTH) {
      setFormError(
        `Chú thích tối đa ${PROJECT_MEDIA_CAPTION_MAX_LENGTH} ký tự.`,
      );
      return;
    }

    setBusy(true);
    let resolvedAlbumId = uploadMode === "existing" ? uploadAlbumId : "";
    let uploadedCount = 0;

    try {
      for (let i = 0; i < uploadFiles.length; i += 1) {
        const rawFile = uploadFiles[i];
        setUploadProgress({ current: i + 1, total: uploadFiles.length });
        const preparedFile = await maybeCompressImageFile(rawFile);

        if (preparedFile.size > PROJECT_MEDIA_MAX_FILE_BYTES) {
          throw new Error(
            `Tệp "${rawFile.name}" vượt quá giới hạn 10 MB sau nén.`,
          );
        }

        const fd = new FormData();
        fd.set("file", preparedFile);
        if (resolvedAlbumId) {
          fd.set("album_id", resolvedAlbumId);
        } else {
          fd.set("new_album_title", trimmedNewTitle);
          fd.set("new_album_is_public", String(newAlbumIsPublic));
        }
        if (trimmedCaption) {
          fd.set("caption", trimmedCaption);
        }

        const res = await fetch(
          `/api/projects/${encodeURIComponent(projectId)}/media/photos`,
          {
            method: "POST",
            body: fd,
          },
        );
        const payload: unknown = await res.json().catch(() => null);
        if (!res.ok) {
          const failure = classifyProjectHubApiFailure(res.status, payload);
          throw new Error(failure.message);
        }

        const nextAlbumId = extractRegisteredAlbumId(payload);
        if (!resolvedAlbumId && nextAlbumId) {
          resolvedAlbumId = nextAlbumId;
        }
        uploadedCount += 1;
      }

      setBusy(false);
      setUploadProgress(null);
      setDialog({ kind: "none" });
      if (resolvedAlbumId) {
        setSelectedAlbumId(resolvedAlbumId);
      }
      notify.success({ title: `Đã tải lên ${uploadedCount} ảnh thành công` });
      await fetchMedia();
    } catch (err) {
      setBusy(false);
      setUploadProgress(null);
      const msg =
        err instanceof Error && err.message
          ? err.message
          : "Không thể tải ảnh lên máy chủ.";
      if (uploadedCount > 0) {
        setFormError(
          `Đã tải ${uploadedCount}/${uploadFiles.length} ảnh. Dừng tại ảnh tiếp theo: ${msg}`,
        );
        await fetchMedia();
      } else {
        setFormError(msg);
      }
    }
  };

  const handleAlbumFormSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (
      busy ||
      (dialog.kind !== "create-album" && dialog.kind !== "edit-album")
    ) {
      return;
    }
    setFormError(null);

    const title = albumTitle.trim();
    if (!title || title.length > PROJECT_MEDIA_ALBUM_TITLE_MAX_LENGTH) {
      setFormError(
        `Tên album bắt buộc (tối đa ${PROJECT_MEDIA_ALBUM_TITLE_MAX_LENGTH} ký tự).`,
      );
      return;
    }

    const description = albumDescription.trim() || null;
    if (
      description &&
      description.length > PROJECT_MEDIA_ALBUM_DESCRIPTION_MAX_LENGTH
    ) {
      setFormError(
        `Mô tả tối đa ${PROJECT_MEDIA_ALBUM_DESCRIPTION_MAX_LENGTH} ký tự.`,
      );
      return;
    }

    const sortOrder = Number(albumSortOrder.trim() || "0");
    if (
      !Number.isSafeInteger(sortOrder) ||
      sortOrder < PROJECT_MEDIA_SORT_ORDER_MIN ||
      sortOrder > PROJECT_MEDIA_SORT_ORDER_MAX
    ) {
      setFormError(
        `Thứ tự hiển thị phải là số nguyên từ ${PROJECT_MEDIA_SORT_ORDER_MIN} đến ${PROJECT_MEDIA_SORT_ORDER_MAX}.`,
      );
      return;
    }

    setBusy(true);
    try {
      const isCreate = dialog.kind === "create-album";
      const url = isCreate
        ? `/api/projects/${encodeURIComponent(projectId)}/media/albums`
        : `/api/projects/${encodeURIComponent(projectId)}/media/albums/${dialog.album.album_id}`;
      const body = isCreate
        ? {
            title,
            description,
            is_public: albumIsPublic,
            sort_order: sortOrder,
          }
        : {
            expected_version: dialog.album.version,
            patch: {
              title,
              description,
              is_public: albumIsPublic,
              sort_order: sortOrder,
            },
          };

      const res = await fetch(url, {
        method: isCreate ? "POST" : "PATCH",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyProjectHubApiFailure(res.status, payload);
        setFormError(failure.message);
        setBusy(false);
        return;
      }

      setBusy(false);
      setDialog({ kind: "none" });
      notify.success({
        title: isCreate ? "Đã tạo album ảnh mới" : "Đã cập nhật album ảnh",
      });
      await fetchMedia();
    } catch {
      setBusy(false);
      setFormError("Mất kết nối mạng khi lưu thông tin album.");
    }
  };

  const handleToggleAlbumPublic = async (album: ProjectMediaAlbum) => {
    if (togglingAlbumId || busy) return;
    setTogglingAlbumId(album.album_id);
    try {
      const nextPublic = !album.is_public;
      const res = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/media/albums/${album.album_id}`,
        {
          method: "PATCH",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            expected_version: album.version,
            patch: { is_public: nextPublic },
          }),
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyProjectHubApiFailure(res.status, payload);
        notify.error({ title: failure.message });
        setTogglingAlbumId(null);
        return;
      }

      notify.success({
        title: nextPublic
          ? `Đã bật hiển thị ngoài cổng việc làm cho "${album.title}"`
          : `Đã chuyển "${album.title}" sang Chỉ nội bộ`,
      });
      setTogglingAlbumId(null);
      await fetchMedia();
    } catch {
      setTogglingAlbumId(null);
      notify.error({ title: "Không thể cập nhật trạng thái hiển thị album." });
    }
  };

  const handleDeleteAlbumSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || dialog.kind !== "delete-album") return;
    setFormError(null);

    if (deleteMode === "MOVE_PHOTOS" && !targetAlbumId) {
      setFormError("Vui lòng chọn album đích để chuyển ảnh.");
      return;
    }

    setBusy(true);
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/media/albums/${dialog.album.album_id}`,
        {
          method: "DELETE",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            expected_version: dialog.album.version,
            mode: deleteMode,
            target_album_id:
              deleteMode === "MOVE_PHOTOS" ? targetAlbumId : null,
          }),
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyProjectHubApiFailure(res.status, payload);
        setFormError(failure.message);
        setBusy(false);
        return;
      }

      if (selectedAlbumId === dialog.album.album_id) {
        setSelectedAlbumId("ALL");
      }
      setBusy(false);
      setDialog({ kind: "none" });
      notify.success({ title: `Đã xóa album "${dialog.album.title}"` });
      await fetchMedia();
    } catch {
      setBusy(false);
      setFormError("Mất kết nối mạng khi xóa album.");
    }
  };

  const handleSetCover = async (photo: ProjectMediaPhoto) => {
    if (photo.is_cover || coverBusyPhotoId || busy) return;
    setCoverBusyPhotoId(photo.photo_id);
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/media/photos/${photo.photo_id}`,
        {
          method: "PATCH",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ is_cover: true }),
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyProjectHubApiFailure(res.status, payload);
        notify.error({ title: failure.message });
        setCoverBusyPhotoId(null);
        return;
      }
      notify.success({ title: "Đã đặt làm ảnh bìa dự án" });
      setCoverBusyPhotoId(null);
      await fetchMedia();
    } catch {
      setCoverBusyPhotoId(null);
      notify.error({ title: "Không thể cập nhật ảnh bìa dự án." });
    }
  };

  const handleEditCaptionSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || dialog.kind !== "edit-caption") return;
    setFormError(null);

    const caption = photoCaption.trim() || null;
    if (caption && caption.length > PROJECT_MEDIA_CAPTION_MAX_LENGTH) {
      setFormError(
        `Chú thích tối đa ${PROJECT_MEDIA_CAPTION_MAX_LENGTH} ký tự.`,
      );
      return;
    }

    setBusy(true);
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/media/photos/${dialog.photo.photo_id}`,
        {
          method: "PATCH",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ caption }),
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyProjectHubApiFailure(res.status, payload);
        setFormError(failure.message);
        setBusy(false);
        return;
      }

      setBusy(false);
      setDialog({ kind: "none" });
      notify.success({ title: "Đã cập nhật chú thích ảnh" });
      await fetchMedia();
    } catch {
      setBusy(false);
      setFormError("Mất kết nối mạng khi cập nhật chú thích.");
    }
  };

  const handleMovePhotoSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || dialog.kind !== "move-photo") return;
    setFormError(null);

    if (!photoTargetAlbumId) {
      setFormError("Vui lòng chọn album đích.");
      return;
    }

    setBusy(true);
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/media/photos/${dialog.photo.photo_id}`,
        {
          method: "PATCH",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ album_id: photoTargetAlbumId }),
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyProjectHubApiFailure(res.status, payload);
        setFormError(failure.message);
        setBusy(false);
        return;
      }

      setBusy(false);
      setDialog({ kind: "none" });
      notify.success({ title: "Đã chuyển ảnh sang album mới" });
      await fetchMedia();
    } catch {
      setBusy(false);
      setFormError("Mất kết nối mạng khi chuyển album.");
    }
  };

  const handleDeletePhotoSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || dialog.kind !== "delete-photo") return;
    setFormError(null);
    setBusy(true);

    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/media/photos/${dialog.photo.photo_id}`,
        {
          method: "DELETE",
          cache: "no-store",
          headers: { Accept: "application/json" },
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyProjectHubApiFailure(res.status, payload);
        setFormError(failure.message);
        setBusy(false);
        return;
      }

      setBusy(false);
      setDialog({ kind: "none" });
      notify.success({ title: "Đã xóa ảnh khỏi thư viện" });
      await fetchMedia();
    } catch {
      setBusy(false);
      setFormError("Mất kết nối mạng khi xóa ảnh.");
    }
  };

  if (loading && !overview) {
    return (
      <section
        className={cn(styles.surfacePanel, "p-6 text-center text-sm text-muted")}
        role="status"
        data-testid="project-media-loading"
      >
        Đang tải thư viện ảnh dự án…
      </section>
    );
  }

  if (loadError && !overview) {
    return (
      <section className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}>
        <StatusBanner tone="error" title="Không tải được thư viện ảnh">
          {loadError}
        </StatusBanner>
        <div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              setLoading(true);
              void fetchMedia();
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Thử lại
          </Button>
        </div>
      </section>
    );
  }

  const totalPhotoCount = overview?.total_photo_count ?? 0;
  const otherAlbumsForDelete =
    dialog.kind === "delete-album"
      ? albums.filter((a) => a.album_id !== dialog.album.album_id)
      : [];
  const otherAlbumsForMove =
    dialog.kind === "move-photo"
      ? albums.filter((a) => a.album_id !== dialog.photo.album_id)
      : [];

  return (
    <section
      className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-4")}
      data-testid="project-hub-media-tab"
    >
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-[var(--navy)] sm:text-lg">
            Thư viện ảnh dự án
          </h2>
          <p className="text-xs text-muted tabular-nums">
            {totalPhotoCount} ảnh · {albums.length} album
          </p>
        </div>

        {canManageMedia ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={openCreateAlbumDialog}
              data-testid="project-media-create-album-btn"
            >
              <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
              Tạo album
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={openUploadDialog}
              data-testid="project-media-upload-btn"
            >
              <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
              Tải ảnh lên
            </Button>
          </div>
        ) : null}
      </div>

      {loadError ? (
        <StatusBanner tone="warning" title="Không thể đồng bộ thư viện ảnh mới nhất">
          {loadError}
        </StatusBanner>
      ) : null}

      {/* Non-manager read-only viewer */}
      {!canManageMedia ? (
        <ProjectMediaGalleryViewer
          albums={albums}
          projectId={projectId}
          projectName={projectName}
          showPrivacyBadge
          variant="bi"
          dataTestIdPrefix="project-hub-media"
        />
      ) : (
        <>
          {/* Album Filter Chip Bar */}
          {albums.length > 0 ? (
            <div
              role="tablist"
              aria-label="Lọc ảnh theo album"
              data-testid="project-hub-media-album-chips"
              className="flex max-w-full items-center gap-2 overflow-x-auto pb-1 scrollbar-thin"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeAlbumId === "ALL"}
                onClick={() => setSelectedAlbumId("ALL")}
                data-testid="project-hub-media-chip-all"
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                  activeAlbumId === "ALL"
                    ? "border-primary bg-primary text-on-primary"
                    : "border-border bg-surface text-[var(--navy)] hover:border-primary/50 hover:bg-surface-muted",
                )}
              >
                Tất cả ({totalPhotoCount})
              </button>

              {albums.map((album) => {
                const isSelected = activeAlbumId === album.album_id;
                return (
                  <button
                    key={album.album_id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setSelectedAlbumId(album.album_id)}
                    data-testid={`project-hub-media-chip-${album.album_id}`}
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                      isSelected
                        ? "border-primary bg-primary text-on-primary"
                        : "border-border bg-surface text-[var(--navy)] hover:border-primary/50 hover:bg-surface-muted",
                    )}
                  >
                    <span>
                      {album.title} ({album.photo_count})
                    </span>
                    {!album.is_public ? (
                      <span
                        data-testid={`project-hub-media-chip-private-${album.album_id}`}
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
          ) : null}

          {/* Empty State when no albums */}
          {albums.length === 0 ? (
            <div
              data-testid="project-hub-media-empty"
              className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-surface-muted/60 px-4 py-10 text-center"
            >
              <p className="text-sm text-muted">
                Chưa có album ảnh nào cho dự án {projectName}.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={openCreateAlbumDialog}
                >
                  <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  Tạo album đầu tiên
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={openUploadDialog}
                >
                  <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                  Tải ảnh lên
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {visibleAlbums.map((album) => {
                const isToggling = togglingAlbumId === album.album_id;
                return (
                  <div
                    key={album.album_id}
                    data-testid={`project-media-album-card-${album.album_id}`}
                    className={cn(styles.mutedPanel, "p-3 sm:p-4 space-y-3")}
                  >
                    {/* Album Card Header */}
                    <div className="flex flex-col gap-3 border-b border-border/70 pb-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-[var(--navy)] sm:text-base break-words">
                            {album.title}
                          </h3>
                          <StatusBadge tone="neutral">
                            {album.photo_count} ảnh
                          </StatusBadge>
                          {!album.is_public ? (
                            <StatusBadge
                              tone="warning"
                              dataTestId={`project-media-album-private-badge-${album.album_id}`}
                            >
                              <Lock className="h-3 w-3" aria-hidden="true" />
                              Chỉ nội bộ
                            </StatusBadge>
                          ) : (
                            <StatusBadge tone="success">
                              Công khai cổng việc làm
                            </StatusBadge>
                          )}
                        </div>
                        {album.description ? (
                          <p className="text-xs text-muted break-words">
                            {album.description}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={album.is_public}
                          disabled={isToggling || busy}
                          onClick={() => void handleToggleAlbumPublic(album)}
                          data-testid={`project-media-album-public-switch-${album.album_id}`}
                          className="inline-flex min-h-9 items-center gap-2 rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium text-[var(--navy)] transition hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              "inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors",
                              album.is_public
                                ? "bg-emerald-600 justify-end"
                                : "bg-slate-300 dark:bg-slate-600 justify-start",
                            )}
                          >
                            <span className="h-3 w-3 rounded-full bg-white shadow-xs" />
                          </span>
                          <span>Hiển thị ngoài cổng việc làm</span>
                        </button>

                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => openEditAlbumDialog(album)}
                          data-testid={`project-media-edit-album-${album.album_id}`}
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          Sửa
                        </Button>

                        <Button
                          type="button"
                          variant="danger-outline"
                          size="sm"
                          disabled={busy}
                          onClick={() => openDeleteAlbumDialog(album)}
                          data-testid={`project-media-delete-album-${album.album_id}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Xóa album
                        </Button>
                      </div>
                    </div>

                    {/* Photos Grid */}
                    {album.photos.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-border bg-surface/70 px-3 py-6 text-center text-xs text-muted">
                        Album này chưa có ảnh nào. Bấm &ldquo;Tải ảnh lên&rdquo; để bổ sung.
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 sm:gap-3">
                        {album.photos.map((photo) => {
                          const imgUrl = buildProjectMediaPhotoUrl(
                            projectId,
                            photo.photo_id,
                          );
                          const lbIdx = photoIndexMap.get(photo.photo_id) ?? 0;
                          const isCoverBusy = coverBusyPhotoId === photo.photo_id;
                          return (
                            <article
                              key={photo.photo_id}
                              data-testid={`project-media-photo-card-${photo.photo_id}`}
                              className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-2xs"
                            >
                              <button
                                type="button"
                                onClick={() => setLightboxIndex(lbIdx)}
                                data-testid={`project-media-thumb-${photo.photo_id}`}
                                className="group relative aspect-[4/3] w-full overflow-hidden bg-slate-900/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={imgUrl}
                                  alt={
                                    photo.caption || album.title || "Ảnh dự án"
                                  }
                                  loading="lazy"
                                  className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.03]"
                                />
                                {photo.is_cover ? (
                                  <span
                                    data-testid={`project-media-cover-badge-${photo.photo_id}`}
                                    className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-primary/90 px-2 py-0.5 text-[10px] font-semibold text-on-primary shadow-sm"
                                  >
                                    <Star
                                      className="h-2.5 w-2.5 fill-current"
                                      aria-hidden="true"
                                    />
                                    Ảnh bìa
                                  </span>
                                ) : null}
                                {!album.is_public ? (
                                  <span
                                    data-testid={`project-media-private-badge-${photo.photo_id}`}
                                    className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-slate-950/75 px-2 py-0.5 text-[10px] font-medium text-amber-200"
                                  >
                                    <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                                    Chỉ nội bộ
                                  </span>
                                ) : null}
                              </button>

                              <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                                <p
                                  className={cn(
                                    "truncate text-xs",
                                    photo.caption
                                      ? "text-foreground"
                                      : "italic text-muted",
                                  )}
                                  title={photo.caption ?? undefined}
                                >
                                  {photo.caption || "Chưa có chú thích"}
                                </p>

                                <div className="flex flex-wrap items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={
                                      photo.is_cover || isCoverBusy || busy
                                    }
                                    onClick={() => void handleSetCover(photo)}
                                    data-testid={`project-media-set-cover-${photo.photo_id}`}
                                    className={cn(
                                      "inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                                      photo.is_cover
                                        ? "border-primary/30 bg-primary/10 text-primary cursor-default"
                                        : "border-border bg-surface-muted text-[var(--navy)] hover:border-primary/50 disabled:opacity-50",
                                    )}
                                  >
                                    <Star
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                    {photo.is_cover ? "Ảnh bìa" : "Đặt bìa"}
                                  </button>

                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => openEditCaptionDialog(photo)}
                                    data-testid={`project-media-edit-caption-${photo.photo_id}`}
                                    aria-label="Sửa chú thích ảnh"
                                    className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-muted px-2 py-1 text-[11px] font-medium text-[var(--navy)] transition hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
                                  >
                                    <Pencil
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                    Chú thích
                                  </button>

                                  {albums.length > 1 ? (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => openMovePhotoDialog(photo)}
                                      data-testid={`project-media-move-photo-${photo.photo_id}`}
                                      aria-label="Chuyển ảnh sang album khác"
                                      className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-muted px-2 py-1 text-[11px] font-medium text-[var(--navy)] transition hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
                                    >
                                      <ArrowRightLeft
                                        className="h-3 w-3"
                                        aria-hidden="true"
                                      />
                                      Chuyển
                                    </button>
                                  ) : null}

                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      setDialog({
                                        kind: "delete-photo",
                                        photo,
                                      })
                                    }
                                    data-testid={`project-media-delete-photo-${photo.photo_id}`}
                                    aria-label="Xóa ảnh"
                                    className="inline-flex items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-700 transition hover:bg-rose-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 dark:text-rose-200 disabled:opacity-50"
                                  >
                                    <Trash2
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                    Xóa
                                  </button>
                                </div>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <ProjectMediaLightbox
            open={lightboxIndex !== null}
            items={lightboxItems}
            currentIndex={lightboxIndex ?? 0}
            onIndexChange={(nextIndex) => setLightboxIndex(nextIndex)}
            onClose={() => setLightboxIndex(null)}
            dataTestIdPrefix="project-hub-media"
          />
        </>
      )}

      {/* Upload Photos Dialog */}
      <FormDialog
        open={dialog.kind === "upload"}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) closeDialog();
        }}
        closeDisabled={busy}
        dataTestId="project-media-upload-dialog"
        title="Tải ảnh dự án lên"
        description="Hỗ trợ JPEG, PNG, WebP (tối đa 10 MB/ảnh, tối đa 20 ảnh/lần)."
      >
        <form onSubmit={handleUploadSubmit} className="space-y-4">
          {formError ? (
            <StatusBanner tone="error" title="Không thể tải ảnh">
              {formError}
            </StatusBanner>
          ) : null}

          {uploadProgress ? (
            <StatusBanner
              tone="info"
              title={`Đang tải ${uploadProgress.current}/${uploadProgress.total} ảnh…`}
            >
              Vui lòng giữ hộp thoại mở cho đến khi hoàn tất.
            </StatusBanner>
          ) : null}

          <div
            role="button"
            tabIndex={0}
            data-dragging={uploadDragging ? "true" : "false"}
            onClick={() => {
              if (!busy) fileInputRef.current?.click();
            }}
            onKeyDown={(e) => {
              if (!busy && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              if (!busy) setUploadDragging(true);
            }}
            onDragLeave={() => setUploadDragging(false)}
            onDrop={handleDrop}
            className={styles.mediaDropzone}
            data-testid="project-media-upload-dropzone"
          >
            <Upload className="h-6 w-6 text-primary" aria-hidden="true" />
            <div className="text-sm font-medium text-[var(--navy)]">
              Kéo thả ảnh vào đây hoặc bấm để chọn tệp
            </div>
            <p className="text-xs text-muted">
              Ảnh lớn hơn 2 MB sẽ được tự động tối ưu kích thước trước khi tải lên.
            </p>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp"
              disabled={busy}
              className="hidden"
              data-testid="project-media-file-input"
              onChange={(e) => {
                if (e.target.files?.length) {
                  appendSelectedFiles(e.target.files);
                  e.target.value = "";
                }
              }}
            />
          </div>

          {uploadFiles.length > 0 ? (
            <div className="max-h-36 space-y-1.5 overflow-y-auto rounded-lg border border-border bg-surface-muted/60 p-2.5">
              {uploadFiles.map((file, idx) => (
                <div
                  key={`${file.name}-${file.size}-${idx}`}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <span className="truncate font-medium text-foreground">
                    {file.name} ({formatFileSize(file.size)})
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      setUploadFiles((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="shrink-0 rounded px-1.5 py-0.5 text-muted hover:text-rose-600"
                    aria-label={`Bỏ chọn ${file.name}`}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <div className="space-y-2">
            <span className="block text-sm font-medium text-foreground">
              Đích lưu trữ album
            </span>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                disabled={busy || albums.length === 0}
                onClick={() => setUploadMode("existing")}
                className={cn(
                  "rounded-lg border px-3 py-2 text-left text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50",
                  uploadMode === "existing"
                    ? "border-primary bg-[var(--selected-bg)] text-primary"
                    : "border-border bg-surface text-foreground",
                )}
              >
                Chọn Album có sẵn
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setUploadMode("new")}
                className={cn(
                  "rounded-lg border px-3 py-2 text-left text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50",
                  uploadMode === "new"
                    ? "border-primary bg-[var(--selected-bg)] text-primary"
                    : "border-border bg-surface text-foreground",
                )}
              >
                Tạo Album mới ngay
              </button>
            </div>
          </div>

          {uploadMode === "existing" ? (
            <div className="flex flex-col gap-1">
              <label
                htmlFor="upload-album-select"
                className="text-sm font-medium text-foreground"
              >
                Album <span className="text-rose-600">*</span>
              </label>
              <select
                id="upload-album-select"
                className={INPUT_CLASS}
                value={uploadAlbumId}
                disabled={busy}
                onChange={(e) => setUploadAlbumId(e.target.value)}
              >
                {albums.map((a) => (
                  <option key={a.album_id} value={a.album_id}>
                    {a.title} ({a.photo_count} ảnh)
                    {!a.is_public ? " — Chỉ nội bộ" : ""}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="space-y-3 rounded-lg border border-border bg-surface-muted/50 p-3">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="upload-new-album-title"
                  className="text-sm font-medium text-foreground"
                >
                  Tên album mới <span className="text-rose-600">*</span>
                </label>
                <input
                  id="upload-new-album-title"
                  className={INPUT_CLASS}
                  maxLength={PROJECT_MEDIA_ALBUM_TITLE_MAX_LENGTH}
                  placeholder="Ví dụ: Khu vực nhà xưởng / Ký túc xá"
                  value={newAlbumTitle}
                  disabled={busy}
                  onChange={(e) => setNewAlbumTitle(e.target.value)}
                />
              </div>

              <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={newAlbumIsPublic}
                  disabled={busy}
                  onChange={(e) => setNewAlbumIsPublic(e.target.checked)}
                  className="h-4 w-4 accent-[var(--primary)]"
                />
                <span>Hiển thị ngoài cổng việc làm</span>
              </label>
            </div>
          )}

          <div className="flex flex-col gap-1">
            <label
              htmlFor="upload-caption"
              className="text-sm font-medium text-foreground"
            >
              Chú thích ảnh (tùy chọn)
            </label>
            <input
              id="upload-caption"
              className={INPUT_CLASS}
              maxLength={PROJECT_MEDIA_CAPTION_MAX_LENGTH}
              placeholder="Mô tả ngắn cho loạt ảnh này…"
              value={uploadCaption}
              disabled={busy}
              onChange={(e) => setUploadCaption(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={closeDialog}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={busy}
              data-testid="project-media-upload-submit"
            >
              {uploadProgress
                ? `Đang tải ${uploadProgress.current}/${uploadProgress.total}…`
                : `Tải lên (${uploadFiles.length})`}
            </Button>
          </div>
        </form>
      </FormDialog>

      {/* Create / Edit Album Dialog */}
      <FormDialog
        open={dialog.kind === "create-album" || dialog.kind === "edit-album"}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) closeDialog();
        }}
        closeDisabled={busy}
        dataTestId="project-media-album-dialog"
        title={
          dialog.kind === "edit-album"
            ? `Sửa album — ${dialog.album.title}`
            : "Tạo album ảnh mới"
        }
      >
        <form onSubmit={handleAlbumFormSubmit} className="space-y-4">
          {formError ? (
            <StatusBanner tone="error" title="Không thể lưu album">
              {formError}
            </StatusBanner>
          ) : null}

          <div className="flex flex-col gap-1">
            <label
              htmlFor="album-title-input"
              className="text-sm font-medium text-foreground"
            >
              Tên album <span className="text-rose-600">*</span>
            </label>
            <input
              id="album-title-input"
              className={INPUT_CLASS}
              required
              maxLength={PROJECT_MEDIA_ALBUM_TITLE_MAX_LENGTH}
              value={albumTitle}
              disabled={busy}
              onChange={(e) => setAlbumTitle(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="album-desc-input"
              className="text-sm font-medium text-foreground"
            >
              Mô tả (tùy chọn)
            </label>
            <textarea
              id="album-desc-input"
              rows={3}
              className={TEXTAREA_CLASS}
              maxLength={PROJECT_MEDIA_ALBUM_DESCRIPTION_MAX_LENGTH}
              value={albumDescription}
              disabled={busy}
              onChange={(e) => setAlbumDescription(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:items-end">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="album-sort-input"
                className="text-sm font-medium text-foreground"
              >
                Thứ tự hiển thị
              </label>
              <input
                id="album-sort-input"
                type="number"
                min={PROJECT_MEDIA_SORT_ORDER_MIN}
                max={PROJECT_MEDIA_SORT_ORDER_MAX}
                className={INPUT_CLASS}
                value={albumSortOrder}
                disabled={busy}
                onChange={(e) => setAlbumSortOrder(e.target.value)}
              />
            </div>

            <label className="flex min-h-11 items-center gap-2 rounded-lg border border-border bg-surface-muted/50 px-3 text-sm text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={albumIsPublic}
                disabled={busy}
                onChange={(e) => setAlbumIsPublic(e.target.checked)}
                className="h-4 w-4 accent-[var(--primary)]"
              />
              <span>Hiển thị ngoài cổng việc làm</span>
            </label>
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={closeDialog}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              {busy ? "Đang lưu…" : "Lưu album"}
            </Button>
          </div>
        </form>
      </FormDialog>

      {/* Delete Album Dialog */}
      <FormDialog
        open={dialog.kind === "delete-album"}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) closeDialog();
        }}
        closeDisabled={busy}
        dataTestId="project-media-delete-album-dialog"
        title={
          dialog.kind === "delete-album"
            ? `Xóa album "${dialog.album.title}"`
            : "Xóa album"
        }
      >
        {dialog.kind === "delete-album" ? (
          <form onSubmit={handleDeleteAlbumSubmit} className="space-y-4">
            {formError ? (
              <StatusBanner tone="error" title="Không thể xóa album">
                {formError}
              </StatusBanner>
            ) : null}

            {dialog.album.photos.length === 0 ? (
              <p className="text-sm text-muted">
                Album này chưa có ảnh nào. Xác nhận xóa album?
              </p>
            ) : (
              <div className="space-y-3">
                <StatusBanner tone="warning" title="Album đang có ảnh">
                  Album này hiện có {dialog.album.photos.length} ảnh. Vui lòng chọn
                  cách xử lý ảnh trước khi xóa.
                </StatusBanner>

                <label className="flex items-start gap-2 rounded-lg border border-border p-3 text-sm cursor-pointer">
                  <input
                    type="radio"
                    name="delete-album-mode"
                    checked={deleteMode === "MOVE_PHOTOS"}
                    disabled={busy || otherAlbumsForDelete.length === 0}
                    onChange={() => setDeleteMode("MOVE_PHOTOS")}
                    className="mt-1 accent-[var(--primary)]"
                  />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="font-medium text-foreground">
                      Chuyển ảnh sang album khác
                    </div>
                    {otherAlbumsForDelete.length === 0 ? (
                      <p className="text-xs text-muted">
                        Không có album khác để chuyển ảnh sang.
                      </p>
                    ) : deleteMode === "MOVE_PHOTOS" ? (
                      <select
                        className={INPUT_CLASS}
                        value={targetAlbumId}
                        disabled={busy}
                        onChange={(e) => setTargetAlbumId(e.target.value)}
                      >
                        {otherAlbumsForDelete.map((a) => (
                          <option key={a.album_id} value={a.album_id}>
                            {a.title} ({a.photo_count} ảnh)
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                </label>

                <label className="flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/5 p-3 text-sm cursor-pointer">
                  <input
                    type="radio"
                    name="delete-album-mode"
                    checked={deleteMode === "DELETE_WITH_PHOTOS"}
                    disabled={busy}
                    onChange={() => setDeleteMode("DELETE_WITH_PHOTOS")}
                    className="mt-1 accent-rose-600"
                  />
                  <div>
                    <div className="font-medium text-rose-700 dark:text-rose-200">
                      Xóa album kèm tất cả ảnh
                    </div>
                    <p className="text-xs text-muted">
                      Toàn bộ {dialog.album.photos.length} ảnh trong album sẽ bị xóa vĩnh viễn.
                    </p>
                  </div>
                </label>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={closeDialog}
              >
                Hủy
              </Button>
              <Button type="submit" variant="danger" loading={busy}>
                {busy ? "Đang xóa…" : "Xác nhận xóa"}
              </Button>
            </div>
          </form>
        ) : null}
      </FormDialog>

      {/* Edit Photo Caption Dialog */}
      <FormDialog
        open={dialog.kind === "edit-caption"}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) closeDialog();
        }}
        closeDisabled={busy}
        dataTestId="project-media-edit-caption-dialog"
        title="Sửa chú thích ảnh"
      >
        <form onSubmit={handleEditCaptionSubmit} className="space-y-4">
          {formError ? (
            <StatusBanner tone="error" title="Không thể lưu chú thích">
              {formError}
            </StatusBanner>
          ) : null}
          <div className="flex flex-col gap-1">
            <label
              htmlFor="photo-caption-input"
              className="text-sm font-medium text-foreground"
            >
              Chú thích
            </label>
            <input
              id="photo-caption-input"
              className={INPUT_CLASS}
              maxLength={PROJECT_MEDIA_CAPTION_MAX_LENGTH}
              value={photoCaption}
              disabled={busy}
              onChange={(e) => setPhotoCaption(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={closeDialog}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              {busy ? "Đang lưu…" : "Lưu chú thích"}
            </Button>
          </div>
        </form>
      </FormDialog>

      {/* Move Photo Dialog */}
      <FormDialog
        open={dialog.kind === "move-photo"}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) closeDialog();
        }}
        closeDisabled={busy}
        dataTestId="project-media-move-photo-dialog"
        title="Chuyển ảnh sang album khác"
      >
        <form onSubmit={handleMovePhotoSubmit} className="space-y-4">
          {formError ? (
            <StatusBanner tone="error" title="Không thể chuyển ảnh">
              {formError}
            </StatusBanner>
          ) : null}
          <div className="flex flex-col gap-1">
            <label
              htmlFor="move-photo-album-select"
              className="text-sm font-medium text-foreground"
            >
              Album đích
            </label>
            <select
              id="move-photo-album-select"
              className={INPUT_CLASS}
              value={photoTargetAlbumId}
              disabled={busy}
              onChange={(e) => setPhotoTargetAlbumId(e.target.value)}
            >
              {otherAlbumsForMove.map((a) => (
                <option key={a.album_id} value={a.album_id}>
                  {a.title} ({a.photo_count} ảnh)
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={closeDialog}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              {busy ? "Đang chuyển…" : "Chuyển ảnh"}
            </Button>
          </div>
        </form>
      </FormDialog>

      {/* Delete Photo Dialog */}
      <FormDialog
        open={dialog.kind === "delete-photo"}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) closeDialog();
        }}
        closeDisabled={busy}
        dataTestId="project-media-delete-photo-dialog"
        title="Xóa ảnh khỏi thư viện"
      >
        <form onSubmit={handleDeletePhotoSubmit} className="space-y-4">
          {formError ? (
            <StatusBanner tone="error" title="Không thể xóa ảnh">
              {formError}
            </StatusBanner>
          ) : null}
          <p className="text-sm text-muted">
            Bạn có chắc muốn xóa vĩnh viễn ảnh này khỏi dự án?
          </p>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={closeDialog}
            >
              Hủy
            </Button>
            <Button type="submit" variant="danger" loading={busy}>
              {busy ? "Đang xóa…" : "Xóa ảnh"}
            </Button>
          </div>
        </form>
      </FormDialog>
    </section>
  );
}

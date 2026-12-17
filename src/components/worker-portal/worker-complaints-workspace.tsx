"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import {
  AlertTriangle,
  Building2,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Lock,
  MessageSquare,
  Phone,
  Plus,
  Send,
  ShieldCheck,
  Trash2,
  UserCheck,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";

import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormDialog } from "@/components/ui/form-dialog";
import { StatusBanner } from "@/components/ui/status-banner";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import { formatHotlineHref } from "@/lib/appearance/contract";
import {
  WORKER_COMPLAINT_MAX_PHOTOS,
  type WorkerComplaintCreateCategory,
  type WorkerComplaintDetail,
  type WorkerComplaintListItem,
  type WorkerComplaintStatus,
  type WorkerComplaintsListPayload,
} from "@/lib/worker-complaints/contract";
import {
  compressComplaintPhotoForUpload,
  computeComplaintFormFingerprint,
  computeWorkerComplaintAppealFingerprint,
  createClientIdempotencyKey,
  formatPhoneTelHref,
  formatPhotoSizeMb,
  getComplaintCategoryLabel,
  isComplaintClosedStatus,
  validateComplaintPhotoCandidate,
  validateWorkerComplaintAppealReason,
  validateWorkerComplaintDraft,
} from "@/lib/worker-complaints/ui-model";
import {
  WorkerPortalForbidden,
  WorkerPortalLoading,
  WorkerPortalNetworkError,
  WorkerPortalSessionExpired,
  formatWorkerDateVi,
} from "./worker-portal-shell";

export type WorkerComplaintsLoadState =
  | { kind: "loading" }
  | { kind: "loaded"; payload: WorkerComplaintsListPayload }
  | { kind: "session_expired"; message: string }
  | { kind: "forbidden"; message: string }
  | { kind: "network_error"; message: string };

type LocalComplaintPhoto = {
  id: string;
  file: File;
  previewUrl: string;
  signature: string;
};

type WorkerComplaintCategoryCard = {
  readonly value: WorkerComplaintCreateCategory;
  readonly label: string;
  readonly hint: string;
  readonly icon: LucideIcon;
  readonly iconTone: string;
};

const PAGE_LIMIT = 20;

const WORKER_COMPLAINT_PLAIN_STATUS_META: Readonly<
  Record<WorkerComplaintStatus, { readonly label: string; readonly tone: BadgeTone }>
> = {
  OPEN: { label: "Mới gửi", tone: "info" },
  IN_PROGRESS: { label: "Đang xử lý", tone: "warning" },
  RESOLVED: { label: "Đã xong", tone: "success" },
  REJECTED: { label: "Từ chối", tone: "danger" },
};

function getWorkerPlainStatusMeta(status: string): {
  readonly label: string;
  readonly tone: BadgeTone;
} {
  return (
    WORKER_COMPLAINT_PLAIN_STATUS_META[status as WorkerComplaintStatus] ?? {
      label: status,
      tone: "neutral",
    }
  );
}

const STATUS_FILTER_PILLS: ReadonlyArray<{
  readonly value: WorkerComplaintStatus | "ALL";
  readonly label: string;
  readonly countKey: keyof WorkerComplaintsListPayload["counts"];
}> = [
  { value: "ALL", label: "Tất cả", countKey: "total" },
  { value: "OPEN", label: "Mới gửi", countKey: "open" },
  { value: "IN_PROGRESS", label: "Đang xử lý", countKey: "in_progress" },
  { value: "RESOLVED", label: "Đã xong", countKey: "resolved" },
  { value: "REJECTED", label: "Từ chối", countKey: "rejected" },
];

const WORKER_COMPLAINT_CATEGORY_CARDS: readonly WorkerComplaintCategoryCard[] = [
  {
    value: "ATTENDANCE",
    label: "Chấm công",
    hint: "Thiếu công, sai giờ làm",
    icon: Clock,
    iconTone: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
  },
  {
    value: "PAYROLL_ADVANCE",
    label: "Lương & Ứng lương",
    hint: "Sai lương, chậm ứng tiền",
    icon: Wallet,
    iconTone: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  },
  {
    value: "WORKPLACE_ENVIRONMENT",
    label: "Môi trường làm việc",
    hint: "Xưởng, ăn ở, an toàn",
    icon: Building2,
    iconTone: "bg-amber-500/12 text-amber-700 dark:text-amber-300",
  },
  {
    value: "PROJECT_MANAGER",
    label: "Quản lý dự án",
    hint: "Gửi riêng cấp trên (bảo mật)",
    icon: ShieldCheck,
    iconTone: "bg-primary/12 text-primary",
  },
];

export function WorkerComplaintsWorkspace({
  initialState,
  initialDetail = null,
  initialCreateOpen = false,
  initialCategory = "ATTENDANCE",
  initialEntryId = "",
}: {
  initialState?: WorkerComplaintsLoadState;
  initialDetail?: WorkerComplaintDetail | null;
  initialCreateOpen?: boolean;
  initialCategory?: WorkerComplaintCreateCategory;
  initialEntryId?: string;
} = {}) {
  const { supportHotline } = useOrgBranding();
  const [state, setState] = useState<WorkerComplaintsLoadState>(
    initialState ?? { kind: "loading" },
  );
  const [statusFilter, setStatusFilter] = useState<WorkerComplaintStatus | "ALL">("ALL");
  const [offset, setOffset] = useState(0);
  const [listBusy, setListBusy] = useState(false);
  const [banner, setBanner] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  // Create modal state
  const [createOpen, setCreateOpen] = useState(initialCreateOpen);
  const [category, setCategory] = useState<WorkerComplaintCreateCategory>(initialCategory);
  const [entryId, setEntryId] = useState(() => {
    const wanted = initialEntryId.trim().toLowerCase();
    if (!wanted || initialState?.kind !== "loaded") return "";
    return (
      initialState.payload.episodes.find(
        (ep) => ep.entry_id.toLowerCase() === wanted,
      )?.entry_id ?? ""
    );
  });
  const pendingDeepLinkEntryIdRef = useRef<string>(
    initialState?.kind === "loaded" ? "" : initialEntryId.trim().toLowerCase(),
  );
  const deepLinkUrlCleanedRef = useRef(false);
  const [description, setDescription] = useState("");
  const [photos, setPhotos] = useState<LocalComplaintPhoto[]>([]);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);

  const createIdemRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const photosRef = useRef<LocalComplaintPhoto[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Detail dialog state
  const [selectedId, setSelectedId] = useState<string | null>(initialDetail?.complaint_id ?? null);
  const [detail, setDetail] = useState<WorkerComplaintDetail | null>(initialDetail);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<{ url: string; label: string } | null>(null);

  // Reply state
  const [replyBody, setReplyBody] = useState("");
  const [replyBusy, setReplyBusy] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const replyIdemRef = useRef<{ fingerprint: string; key: string } | null>(null);

  // Appeal to BoD state
  const [appealOpen, setAppealOpen] = useState(false);
  const [appealReason, setAppealReason] = useState("");
  const [appealBusy, setAppealBusy] = useState(false);
  const [appealError, setAppealError] = useState<string | null>(null);
  const appealIdemRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const categoryGroupId = useId();
  const episodeFieldId = useId();
  const descFieldId = useId();
  const descHintId = useId();
  const photoFieldId = useId();
  const replyFieldId = useId();
  const appealFieldId = useId();

  const listSeqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    photosRef.current = photos;
  }, [photos]);

  useEffect(() => {
    return () => {
      listAbortRef.current?.abort();
      detailAbortRef.current?.abort();
      for (const item of photosRef.current) {
        URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  const isPmComplaint = category === "PROJECT_MANAGER";

  const clearDeepLinkQueryOnce = useCallback(() => {
    if (deepLinkUrlCleanedRef.current || typeof window === "undefined") return;
    deepLinkUrlCleanedRef.current = true;
    const sp = new URLSearchParams(window.location.search);
    if (!sp.has("compose") && !sp.has("category") && !sp.has("entry_id")) return;
    sp.delete("compose");
    sp.delete("category");
    sp.delete("entry_id");
    const nextSearch = sp.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    try {
      window.history.replaceState(null, "", nextUrl);
    } catch {
      // Ignore history restriction in embedded webviews
    }
  }, []);

  useEffect(() => {
    if (state.kind !== "loaded") return;
    if (initialCreateOpen) {
      clearDeepLinkQueryOnce();
    }
    const pending = pendingDeepLinkEntryIdRef.current;
    if (!pending) return;
    pendingDeepLinkEntryIdRef.current = "";
    const matched = state.payload.episodes.find(
      (ep) => ep.entry_id.toLowerCase() === pending,
    );
    if (matched) {
      setEntryId(matched.entry_id);
    }
  }, [state, initialCreateOpen, clearDeepLinkQueryOnce]);

  const openCreateModal = useCallback((nextCategory?: WorkerComplaintCreateCategory) => {
    if (nextCategory) {
      setCategory(nextCategory);
    }
    setCreateError(null);
    setPhotoError(null);
    setCreateOpen(true);
  }, []);

  const fetchComplaintsPage = useCallback(
    async (
      nextStatus: WorkerComplaintStatus | "ALL",
      nextOffset: number,
      signal?: AbortSignal,
    ): Promise<WorkerComplaintsLoadState | null> => {
      try {
        const sp = new URLSearchParams();
        if (nextStatus !== "ALL") sp.set("status", nextStatus);
        sp.set("limit", String(PAGE_LIMIT));
        sp.set("offset", String(nextOffset));
        const res = await fetch(`/api/worker/complaints?${sp.toString()}`, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          signal,
        });
        if (signal?.aborted) return null;
        if (res.status === 401) {
          return {
            kind: "session_expired",
            message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
          };
        }
        if (res.status === 403) {
          return {
            kind: "forbidden",
            message: "Chỉ tài khoản Người lao động đang hoạt động mới dùng được mục này.",
          };
        }
        const json = (await res.json().catch(() => null)) as
          | (WorkerComplaintsListPayload & { message?: string })
          | null;
        if (signal?.aborted) return null;
        if (!res.ok || !json || !Array.isArray(json.items)) {
          return {
            kind: "network_error",
            message: json?.message ?? "Chưa tải được danh sách khiếu nại. Bạn thử tải lại nhé.",
          };
        }
        return { kind: "loaded", payload: json };
      } catch {
        if (signal?.aborted) return null;
        return {
          kind: "network_error",
          message: "Không có kết nối mạng. Bạn kiểm tra lại mạng rồi thử lại nhé.",
        };
      }
    },
    [],
  );

  const loadComplaints = useCallback(
    async (nextStatus: WorkerComplaintStatus | "ALL", nextOffset: number) => {
      listAbortRef.current?.abort();
      const controller = new AbortController();
      listAbortRef.current = controller;
      const seq = ++listSeqRef.current;

      setListBusy(true);
      const nextState = await fetchComplaintsPage(nextStatus, nextOffset, controller.signal);
      if (seq !== listSeqRef.current || controller.signal.aborted || nextState === null) {
        return;
      }
      setState(nextState);
      setListBusy(false);
    },
    [fetchComplaintsPage],
  );

  useEffect(() => {
    if (initialState) return;
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const seq = ++listSeqRef.current;

    void (async () => {
      const nextState = await fetchComplaintsPage(statusFilter, offset, controller.signal);
      if (seq !== listSeqRef.current || controller.signal.aborted || nextState === null) {
        return;
      }
      setState(nextState);
      setListBusy(false);
    })();
    return () => {
      controller.abort();
    };
  }, [initialState, fetchComplaintsPage, statusFilter, offset]);

  const loadComplaintDetail = useCallback(async (complaintId: string) => {
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;
    const seq = ++detailSeqRef.current;

    setSelectedId(complaintId);
    setDetail(null);
    setDetailLoading(true);
    setDetailError(null);
    setReplyBody("");
    setReplyError(null);
    replyIdemRef.current = null;
    setAppealOpen(false);
    setAppealReason("");
    setAppealError(null);
    appealIdemRef.current = null;
    try {
      const res = await fetch(`/api/worker/complaints/${encodeURIComponent(complaintId)}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });
      if (seq !== detailSeqRef.current || controller.signal.aborted) return;
      if (res.status === 401) {
        setSelectedId(null);
        setState({
          kind: "session_expired",
          message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
        });
        return;
      }
      const json = (await res.json().catch(() => null)) as
        | { complaint?: WorkerComplaintDetail; message?: string }
        | null;
      if (seq !== detailSeqRef.current || controller.signal.aborted) return;
      if (!res.ok || !json?.complaint) {
        setDetail(null);
        setDetailError(json?.message ?? "Chưa mở được chi tiết phiếu này. Bạn thử lại nhé.");
        return;
      }
      setDetail(json.complaint);
    } catch {
      if (seq !== detailSeqRef.current || controller.signal.aborted) return;
      setDetail(null);
      setDetailError("Mất kết nối mạng. Bạn thử mở lại nhé.");
    } finally {
      if (seq === detailSeqRef.current && !controller.signal.aborted) {
        setDetailLoading(false);
      }
    }
  }, []);

  function resetCreateForm() {
    for (const p of photos) {
      URL.revokeObjectURL(p.previewUrl);
    }
    setCategory("ATTENDANCE");
    setEntryId("");
    setDescription("");
    setPhotos([]);
    setPhotoError(null);
    setCreateError(null);
    createIdemRef.current = null;
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function handleSelectPhotos(event: ChangeEvent<HTMLInputElement>) {
    const selectedFiles = Array.from(event.target.files ?? []);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (selectedFiles.length === 0) return;

    setPhotoError(null);
    const nextPhotos: LocalComplaintPhoto[] = [...photos];
    for (const file of selectedFiles) {
      const validationError = validateComplaintPhotoCandidate(file, nextPhotos.length);
      if (validationError) {
        setPhotoError(validationError);
        break;
      }
      const signature = `${file.name}:${file.size}:${file.lastModified}:${file.type}`;
      nextPhotos.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        previewUrl: URL.createObjectURL(file),
        signature,
      });
    }
    setPhotos(nextPhotos);
  }

  function handleRemovePhoto(photoId: string) {
    setPhotoError(null);
    setPhotos((prev) => {
      const target = prev.find((p) => p.id === photoId);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.id !== photoId);
    });
  }

  async function handleCreateSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (createBusy) return;

    const draftErr = validateWorkerComplaintDraft({
      description,
      photoCount: photos.length,
    });
    if (draftErr) {
      setCreateError(draftErr);
      return;
    }

    const fingerprint = computeComplaintFormFingerprint({
      category,
      entryId,
      description,
      photoSignatures: photos.map((p) => p.signature),
    });
    if (!createIdemRef.current || createIdemRef.current.fingerprint !== fingerprint) {
      createIdemRef.current = {
        fingerprint,
        key: createClientIdempotencyKey("wc"),
      };
    }
    const idemKey = createIdemRef.current.key;

    setCreateBusy(true);
    setCreateError(null);
    try {
      const formData = new FormData();
      formData.append("category", category);
      formData.append("description", description.trim());
      if (entryId.trim() !== "") {
        formData.append("entry_id", entryId.trim());
      }
      for (const item of photos) {
        const compressed = await compressComplaintPhotoForUpload(item.file);
        formData.append("photos", compressed);
      }

      const res = await fetch("/api/worker/complaints", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Idempotency-Key": idemKey,
        },
        body: formData,
      });

      if (res.status === 401) {
        setCreateOpen(false);
        setState({
          kind: "session_expired",
          message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
        });
        return;
      }

      const json = (await res.json().catch(() => null)) as
        | { complaint?: WorkerComplaintDetail; message?: string; code?: string }
        | null;

      if (!res.ok || !json?.complaint) {
        if (json?.code === "WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT") {
          createIdemRef.current = null;
        }
        setCreateError(json?.message ?? "Chưa gửi được. Bạn kiểm tra lại rồi bấm gửi nhé.");
        return;
      }

      const created = json.complaint;
      resetCreateForm();
      setCreateOpen(false);
      setBanner({
        tone: "success",
        text: `Đã gửi khiếu nại thành công (${created.complaint_code}). Công ty sẽ kiểm tra và trả lời sớm.`,
      });
      setStatusFilter("ALL");
      setOffset(0);
      await loadComplaints("ALL", 0);
      setSelectedId(created.complaint_id);
      setDetail(created);
    } catch {
      setCreateError("Mất kết nối mạng. Nội dung bạn viết vẫn còn nguyên, hãy bấm gửi lại nhé.");
    } finally {
      setCreateBusy(false);
    }
  }

  async function handleSendReply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || replyBusy || isComplaintClosedStatus(detail.status)) return;
    const trimmed = replyBody.replace(/\r\n?/g, "\n").trim();
    if (trimmed.length < 1 || trimmed.length > 4000) {
      setReplyError("Bạn hãy viết nội dung trước khi gửi (tối đa 4.000 ký tự).");
      return;
    }

    const fingerprint = `${detail.complaint_id}:${trimmed}`;
    if (!replyIdemRef.current || replyIdemRef.current.fingerprint !== fingerprint) {
      replyIdemRef.current = {
        fingerprint,
        key: createClientIdempotencyKey("wcm"),
      };
    }
    const idemKey = replyIdemRef.current.key;

    setReplyBusy(true);
    setReplyError(null);
    try {
      const res = await fetch(
        `/api/worker/complaints/${encodeURIComponent(detail.complaint_id)}/messages`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idemKey,
          },
          body: JSON.stringify({ body: trimmed }),
        },
      );
      const json = (await res.json().catch(() => null)) as
        | { message?: WorkerComplaintDetail["messages"][number] | string; code?: string }
        | null;

      if (!res.ok || !json?.message || typeof json.message === "string") {
        setReplyError(
          typeof json?.message === "string"
            ? json.message
            : "Chưa gửi được tin nhắn. Bạn thử lại nhé.",
        );
        return;
      }

      const added = json.message;
      setDetail((prev) => {
        if (!prev) return prev;
        if (prev.messages.some((m) => m.message_id === added.message_id)) return prev;
        return { ...prev, messages: [...prev.messages, added] };
      });
      setReplyBody("");
      replyIdemRef.current = null;
      void loadComplaints(statusFilter, offset);
    } catch {
      setReplyError("Mất kết nối mạng. Bạn thử gửi lại nhé.");
    } finally {
      setReplyBusy(false);
    }
  }

  async function handleSubmitAppeal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || appealBusy || !detail.can_appeal) return;
    const validationErr = validateWorkerComplaintAppealReason(appealReason);
    if (validationErr) {
      setAppealError(validationErr);
      return;
    }

    const trimmed = appealReason.replace(/\r\n?/g, "\n").trim();
    const fingerprint = computeWorkerComplaintAppealFingerprint({
      complaintId: detail.complaint_id,
      reason: trimmed,
    });
    if (!appealIdemRef.current || appealIdemRef.current.fingerprint !== fingerprint) {
      appealIdemRef.current = {
        fingerprint,
        key: createClientIdempotencyKey("wca"),
      };
    }
    const idemKey = appealIdemRef.current.key;

    setAppealBusy(true);
    setAppealError(null);
    try {
      const res = await fetch(
        `/api/worker/complaints/${encodeURIComponent(detail.complaint_id)}/appeal`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idemKey,
          },
          body: JSON.stringify({ reason: trimmed }),
        },
      );
      if (res.status === 401) {
        setSelectedId(null);
        setState({
          kind: "session_expired",
          message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
        });
        return;
      }
      const json = (await res.json().catch(() => null)) as
        | {
            ok?: boolean;
            data?: { idempotent_replay?: boolean; complaint?: WorkerComplaintDetail };
            complaint?: WorkerComplaintDetail;
            code?: string;
            message?: string;
          }
        | null;
      const updated = json?.data?.complaint ?? json?.complaint ?? null;
      if (!res.ok || !updated) {
        if (json?.code === "WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT") {
          appealIdemRef.current = null;
        }
        setAppealError(json?.message ?? "Chưa gửi được yêu cầu lên Ban Giám đốc. Bạn thử lại nhé.");
        return;
      }
      setDetail(updated);
      setAppealOpen(false);
      setAppealReason("");
      appealIdemRef.current = null;
      setBanner({
        tone: "success",
        text: `Đã chuyển phiếu ${updated.complaint_code} lên Ban Giám đốc xem xét (ẩn hoàn toàn với Quản lý dự án).`,
      });
      void loadComplaints(statusFilter, offset);
    } catch {
      setAppealError("Mất kết nối mạng. Bạn hãy bấm gửi lại nhé.");
    } finally {
      setAppealBusy(false);
    }
  }

  const episodes = useMemo(
    () => (state.kind === "loaded" ? state.payload.episodes : []),
    [state],
  );

  if (state.kind === "loading") {
    return (
      <div className="flex flex-col gap-4">
        <header className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-[var(--navy)] sm:text-3xl">
            Khiếu nại của tôi
          </h1>
          <p className="text-sm text-muted sm:text-base">
            Gặp vấn đề về chấm công, lương hay công việc? Gửi ngay để công ty hỗ trợ.
          </p>
        </header>
        <WorkerPortalLoading label="Đang tải danh sách khiếu nại…" />
      </div>
    );
  }
  if (state.kind === "session_expired") {
    return <WorkerPortalSessionExpired nextPath="/worker/complaints" message={state.message} />;
  }
  if (state.kind === "forbidden") {
    return <WorkerPortalForbidden message={state.message} />;
  }
  if (state.kind === "network_error") {
    return (
      <WorkerPortalNetworkError
        message={state.message}
        onRetry={() => void loadComplaints(statusFilter, offset)}
      />
    );
  }

  const { payload } = state;
  const totalPages = Math.max(1, Math.ceil(payload.total / PAGE_LIMIT));
  const currentPage = Math.floor(offset / PAGE_LIMIT) + 1;
  const detailClosed = detail ? isComplaintClosedStatus(detail.status) : false;
  const detailHotlineDisplay = detail ? (detail.hotline_phone ?? supportHotline).trim() : "";
  const detailHotlineHref = detail?.hotline_tel
    ? formatHotlineHref(detail.hotline_tel)
    : detailHotlineDisplay
      ? formatHotlineHref(detailHotlineDisplay)
      : "";

  return (
    <div className="flex flex-col gap-4 sm:gap-5" data-testid="worker-complaints-workspace">
      {banner ? (
        <StatusBanner tone={banner.tone} onDismiss={() => setBanner(null)}>
          {banner.text}
        </StatusBanner>
      ) : null}

      {/* Single clean header card + plain status filters */}
      <Card className="p-4 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            <h1 className="text-2xl font-bold tracking-tight text-[var(--navy)] sm:text-3xl">
              Khiếu nại của tôi
            </h1>
            <p className="text-sm text-muted sm:text-base">
              Gặp vấn đề về chấm công, lương hay công việc? Gửi ngay để công ty hỗ trợ.
            </p>
          </div>
          <Button
            variant="primary"
            data-testid="worker-complaint-create-btn"
            onClick={() => openCreateModal()}
            className="min-h-11 w-full shrink-0 px-5 text-base font-semibold sm:w-auto"
          >
            <Plus className="h-5 w-5" aria-hidden />
            <span>Gửi khiếu nại</span>
          </Button>
        </div>

        <div
          role="tablist"
          aria-label="Lọc khiếu nại theo trạng thái"
          className="mt-4 flex flex-wrap items-center gap-2 border-t border-border/60 pt-4"
        >
          {STATUS_FILTER_PILLS.map((pill) => {
            const active = statusFilter === pill.value;
            const count = payload.counts[pill.countKey];
            return (
              <button
                key={pill.value}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`worker-complaint-filter-${pill.value}`}
                onClick={() => {
                  setStatusFilter(pill.value);
                  setOffset(0);
                }}
                className={
                  active
                    ? "inline-flex min-h-11 items-center gap-2 rounded-full border border-primary bg-primary px-4 py-2 text-sm font-semibold text-on-primary shadow-[0_6px_14px_-8px_var(--primary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                    : "inline-flex min-h-11 items-center gap-2 rounded-full border border-border bg-surface-muted/60 px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                }
              >
                <span>{pill.label}</span>
                <span
                  className={
                    active
                      ? "rounded-full bg-white/20 px-2 py-0.5 font-mono text-xs font-semibold tabular-nums"
                      : "rounded-full bg-surface px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-muted"
                  }
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </Card>

      {/* Complaints list or warm empty state */}
      {payload.items.length === 0 ? (
        statusFilter === "ALL" ? (
          <Card className="p-5 sm:p-6" data-testid="worker-complaints-empty-quick-start">
            <div className="mx-auto max-w-2xl text-center">
              <h2 className="text-lg font-bold text-[var(--navy)] sm:text-xl">
                Bạn chưa gửi khiếu nại nào
              </h2>
              <p className="mt-1.5 text-sm text-muted sm:text-base">
                Chọn nhanh vấn đề bạn đang gặp bên dưới để gửi ngay cho công ty:
              </p>
            </div>

            <div
              className="mx-auto mt-5 grid max-w-2xl grid-cols-1 gap-3 sm:grid-cols-2"
              data-testid="worker-complaint-quick-categories"
            >
              {WORKER_COMPLAINT_CATEGORY_CARDS.map((card) => {
                const Icon = card.icon;
                return (
                  <button
                    key={card.value}
                    type="button"
                    data-testid={`worker-complaint-quick-pick-${card.value}`}
                    onClick={() => openCreateModal(card.value)}
                    className="flex min-h-[76px] items-center gap-3.5 rounded-2xl border border-border/80 bg-surface p-4 text-left shadow-[var(--shadow-card)] transition hover:border-primary/60 hover:bg-[var(--selected-bg)]/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    <span
                      className={`inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${card.iconTone}`}
                      aria-hidden
                    >
                      <Icon className="h-6 w-6" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-base font-semibold text-[var(--navy)]">
                        {card.label}
                      </span>
                      <span className="mt-0.5 block text-sm text-muted">
                        {card.hint}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </Card>
        ) : (
          <Card className="p-6 text-center">
            <p className="text-base font-semibold text-[var(--navy)]">
              Chưa có phiếu nào ở mục này
            </p>
            <p className="mt-1 text-sm text-muted">
              Bấm nút bên dưới để xem tất cả khiếu nại bạn đã gửi.
            </p>
            <div className="mt-4">
              <Button
                variant="secondary"
                className="min-h-11 px-5 text-sm font-semibold"
                onClick={() => {
                  setStatusFilter("ALL");
                  setOffset(0);
                }}
              >
                Xem tất cả
              </Button>
            </div>
          </Card>
        )
      ) : (
        <div
          className="grid grid-cols-1 gap-3.5"
          aria-busy={listBusy || undefined}
          data-testid="worker-complaints-list"
        >
          {payload.items.map((item: WorkerComplaintListItem) => {
            const statusMeta = getWorkerPlainStatusMeta(item.status);
            const isConfidential =
              item.routing_tier === "HR_BOD_ONLY" || item.is_confidential_to_pm;
            return (
              <article
                key={item.complaint_id}
                data-testid={`worker-complaint-card-${item.complaint_code}`}
                className="rounded-2xl border border-border/80 bg-surface p-4 shadow-[var(--shadow-card)] transition-colors hover:border-primary/45 sm:p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone={statusMeta.tone} dot>
                      {statusMeta.label}
                    </StatusBadge>
                    <StatusBadge tone="neutral">
                      {getComplaintCategoryLabel(item.category)}
                    </StatusBadge>
                    {isConfidential ? (
                      <StatusBadge tone="success">
                        <Lock className="h-3 w-3" aria-hidden />
                        <span>Gửi riêng cấp trên</span>
                      </StatusBadge>
                    ) : null}
                    {(item.appeal_count ?? 0) >= 1 ? (
                      <StatusBadge tone="danger">
                        <AlertTriangle className="h-3 w-3" aria-hidden />
                        <span>Đã chuyển Ban Giám đốc</span>
                      </StatusBadge>
                    ) : null}
                  </div>
                  <span className="text-xs font-medium text-muted sm:text-sm">
                    {formatWorkerDateVi(item.created_at)}
                  </span>
                </div>

                <h2 className="mt-2.5 text-base font-semibold leading-snug text-[var(--navy)] sm:text-lg">
                  {item.title}
                </h2>

                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-muted">
                  <span className="font-mono text-xs font-semibold text-primary">
                    {item.complaint_code}
                  </span>
                  {item.project_name ? (
                    <span className="text-foreground/90">{item.project_name}</span>
                  ) : null}
                  {item.assigned_handler_name ? (
                    <span className="inline-flex items-center gap-1 text-foreground/90">
                      <UserCheck className="h-3.5 w-3.5 text-primary" aria-hidden />
                      <span>Đang xử lý: {item.assigned_handler_name}</span>
                    </span>
                  ) : null}
                  <span className="inline-flex items-center gap-1.5">
                    <Camera className="h-4 w-4" aria-hidden />
                    {item.photo_count} ảnh
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <MessageSquare className="h-4 w-4" aria-hidden />
                    {item.message_count} tin nhắn
                  </span>
                </div>

                {item.resolution_summary ? (
                  <p className="mt-3 rounded-xl border border-emerald-500/25 bg-emerald-500/8 px-3.5 py-2.5 text-[15px] leading-relaxed text-foreground">
                    <strong className="font-semibold">Kết quả:</strong>{" "}
                    {item.resolution_summary}
                  </p>
                ) : null}

                <div className="mt-3.5 flex justify-end">
                  <Button
                    variant="soft"
                    data-testid={`worker-complaint-open-${item.complaint_code}`}
                    onClick={() => void loadComplaintDetail(item.complaint_id)}
                    className="min-h-11 px-4 text-sm font-semibold sm:text-[15px]"
                  >
                    Xem &amp; nhắn tin
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {totalPages > 1 ? (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-border/70 bg-surface px-4 py-3 text-sm text-muted">
          <span>
            Trang {currentPage} / {totalPages}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              className="min-h-10 px-3.5"
              disabled={offset <= 0 || listBusy}
              onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_LIMIT))}
            >
              Trang trước
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="min-h-10 px-3.5"
              disabled={offset + PAGE_LIMIT >= payload.total || listBusy}
              onClick={() => setOffset((prev) => prev + PAGE_LIMIT)}
            >
              Trang sau
            </Button>
          </div>
        </div>
      ) : null}

      {/* Ultra-simple Creation Modal */}
      <FormDialog
        open={createOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && createBusy) return;
          setCreateOpen(nextOpen);
          if (!nextOpen) {
            clearDeepLinkQueryOnce();
            setCreateError(null);
            setPhotoError(null);
          }
        }}
        title="Gửi khiếu nại"
        description="Chọn việc bạn cần hỗ trợ rồi kể ngắn gọn, công ty sẽ kiểm tra và trả lời sớm."
        closeDisabled={createBusy}
        contentClassName="sm:w-[min(42rem,calc(100vw-2rem))]"
        dataTestId="worker-complaint-create-dialog"
      >
        <form onSubmit={(e) => void handleCreateSubmit(e)} className="flex flex-col gap-5" noValidate>
          {/* Step 1: 4 big 2x2 visual icon radio cards */}
          <fieldset className="flex flex-col gap-2.5" disabled={createBusy}>
            <legend className="text-base font-semibold text-foreground">
              Bạn cần hỗ trợ việc gì? <span className="text-rose-600" aria-hidden="true">*</span>
            </legend>

            <div
              className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
              data-testid="worker-complaint-category-cards"
            >
              {WORKER_COMPLAINT_CATEGORY_CARDS.map((card) => {
                const Icon = card.icon;
                const selected = category === card.value;
                const radioId = `${categoryGroupId}-${card.value}`;
                return (
                  <div key={card.value} className="relative">
                    <input
                      id={radioId}
                      type="radio"
                      name="category"
                      value={card.value}
                      checked={selected}
                      onChange={() => {
                        setCategory(card.value);
                        if (createError) setCreateError(null);
                      }}
                      className="peer sr-only"
                    />
                    <label
                      htmlFor={radioId}
                      data-testid={`worker-complaint-cat-${card.value}`}
                      className={
                        selected
                          ? "flex min-h-[76px] cursor-pointer items-center gap-3 rounded-2xl border-2 border-primary bg-[var(--selected-bg)] p-3.5 shadow-[0_6px_16px_-10px_var(--primary)] transition peer-focus-visible:ring-2 peer-focus-visible:ring-ring/50"
                          : "flex min-h-[76px] cursor-pointer items-center gap-3 rounded-2xl border border-border bg-surface p-3.5 transition hover:border-primary/45 hover:bg-surface-muted/50 peer-focus-visible:ring-2 peer-focus-visible:ring-ring/50"
                      }
                    >
                      <span
                        className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${card.iconTone}`}
                        aria-hidden
                      >
                        <Icon className="h-5 w-5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[15px] font-semibold leading-snug text-[var(--navy)]">
                          {card.label}
                        </span>
                        <span className="mt-0.5 block text-xs leading-snug text-muted sm:text-[13px]">
                          {card.hint}
                        </span>
                      </span>
                      <span
                        aria-hidden
                        className={
                          selected
                            ? "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-on-primary"
                            : "inline-flex h-6 w-6 shrink-0 rounded-full border-2 border-border bg-surface"
                        }
                      >
                        {selected ? <Check className="h-3.5 w-3.5" /> : null}
                      </span>
                    </label>
                  </div>
                );
              })}
            </div>
          </fieldset>

          {isPmComplaint ? (
            <div
              data-testid="worker-complaint-pm-confidential-note"
              className="flex items-start gap-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5 text-sm leading-relaxed text-emerald-950 dark:text-emerald-100"
            >
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden />
              <span>
                Phiếu này chỉ gửi riêng cho cấp trên, Quản lý dự án sẽ không xem được.
              </span>
            </div>
          ) : null}

          {episodes.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={episodeFieldId} className="text-base font-semibold text-foreground">
                Nơi làm việc (không bắt buộc)
              </label>
              <select
                id={episodeFieldId}
                name="entry_id"
                value={entryId}
                disabled={createBusy}
                onChange={(e) => setEntryId(e.target.value)}
                className="min-h-12 rounded-xl border border-border bg-surface px-3.5 py-2.5 text-base text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
              >
                <option value="">Không chọn</option>
                {episodes.map((ep) => (
                  <option key={ep.entry_id} value={ep.entry_id}>
                    {ep.project_name} ({ep.employee_code} · từ {formatWorkerDateVi(ep.first_work_date)})
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {/* Step 2: Single big textarea */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={descFieldId} className="text-base font-semibold text-foreground">
                Kể ngắn gọn việc bạn gặp phải <span className="text-rose-600" aria-hidden="true">*</span>
              </label>
              <span className="font-mono text-xs text-muted">
                {description.trim().length}/4000
              </span>
            </div>
            <textarea
              id={descFieldId}
              name="description"
              rows={4}
              maxLength={4000}
              required
              aria-describedby={descHintId}
              aria-invalid={createError ? "true" : undefined}
              disabled={createBusy}
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                if (createError) setCreateError(null);
              }}
              placeholder="Ví dụ: Ngày 15/12 tôi có đi làm ca ngày nhưng chưa thấy tính công..."
              className="min-h-[120px] rounded-xl border border-border bg-surface px-3.5 py-3 text-base leading-relaxed text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
            />
            <span id={descHintId} className="text-xs text-muted">
              Viết rõ ngày giờ hoặc sự việc (ít nhất 10 ký tự).
            </span>
          </div>

          {/* Step 3: Photo picker (up to 10 photos) */}
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={photoFieldId} className="text-base font-semibold text-foreground">
                Thêm ảnh chụp (nếu có, tối đa {WORKER_COMPLAINT_MAX_PHOTOS} ảnh)
              </label>
              <span className="font-mono text-xs font-medium text-muted">
                {photos.length}/{WORKER_COMPLAINT_MAX_PHOTOS} ảnh
              </span>
            </div>

            <div>
              <input
                ref={fileInputRef}
                id={photoFieldId}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                disabled={createBusy || photos.length >= WORKER_COMPLAINT_MAX_PHOTOS}
                onChange={handleSelectPhotos}
                className="sr-only"
              />
              <Button
                type="button"
                variant="secondary"
                disabled={createBusy || photos.length >= WORKER_COMPLAINT_MAX_PHOTOS}
                onClick={() => fileInputRef.current?.click()}
                className="min-h-12 w-full border-dashed px-4 text-base font-medium sm:w-auto"
              >
                <Camera className="h-5 w-5 text-primary" aria-hidden />
                <span>Chọn ảnh chụp</span>
              </Button>
            </div>

            {photoError ? (
              <p role="alert" className="text-sm font-medium text-rose-600 dark:text-rose-300">
                {photoError}
              </p>
            ) : null}

            {photos.length > 0 ? (
              <ul
                className="grid grid-cols-3 gap-2.5 sm:grid-cols-5"
                data-testid="worker-complaint-photo-previews"
              >
                {photos.map((photo, idx) => (
                  <li
                    key={photo.id}
                    className="relative overflow-hidden rounded-xl border border-border bg-surface-muted"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={photo.previewUrl}
                      alt={`Ảnh đã chọn ${idx + 1}`}
                      className="h-24 w-full object-cover"
                    />
                    <div className="flex items-center justify-between gap-1 px-2 py-1 text-xs text-muted">
                      <span className="truncate">{formatPhotoSizeMb(photo.file.size)}</span>
                      <button
                        type="button"
                        aria-label={`Xóa ảnh ${idx + 1}`}
                        disabled={createBusy}
                        onClick={() => handleRemovePhoto(photo.id)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-full text-rose-600 hover:bg-rose-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          {createError ? (
            <div
              role="alert"
              data-testid="worker-complaint-create-error"
              className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm font-medium text-rose-800 dark:text-rose-200"
            >
              {createError}
            </div>
          ) : null}

          <div className="flex flex-col-reverse gap-2.5 border-t border-border pt-4 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="secondary"
              disabled={createBusy}
              onClick={() => setCreateOpen(false)}
              className="min-h-12 px-5 text-base"
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={createBusy}
              data-testid="worker-complaint-submit-btn"
              className="min-h-12 px-6 text-base font-semibold"
            >
              <Send className="h-4 w-4" aria-hidden />
              <span>{createBusy ? "Đang gửi…" : "Gửi ngay"}</span>
            </Button>
          </div>
        </form>
      </FormDialog>

      {/* Complaint Detail Dialog */}
      <FormDialog
        open={selectedId !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            detailAbortRef.current?.abort();
            detailSeqRef.current += 1;
            setDetailLoading(false);
            setSelectedId(null);
            setLightboxPhoto(null);
            replyIdemRef.current = null;
            setAppealOpen(false);
            setAppealReason("");
            setAppealError(null);
            appealIdemRef.current = null;
          }
        }}
        title={detail ? detail.title : "Chi tiết khiếu nại"}
        description={
          detail
            ? `${detail.complaint_code} · Gửi lúc ${formatWorkerDateVi(detail.created_at)}`
            : undefined
        }
        contentClassName="sm:w-[min(46rem,calc(100vw-2rem))]"
        dataTestId="worker-complaint-detail-dialog"
      >
        {detailLoading ? (
          <WorkerPortalLoading label="Đang tải chi tiết khiếu nại…" />
        ) : detailError ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-800 dark:text-rose-200"
          >
            {detailError}
          </div>
        ) : detail ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={getWorkerPlainStatusMeta(detail.status).tone} dot>
                {getWorkerPlainStatusMeta(detail.status).label}
              </StatusBadge>
              <StatusBadge tone="neutral">
                {getComplaintCategoryLabel(detail.category)}
              </StatusBadge>
              {detail.routing_tier === "HR_BOD_ONLY" || detail.is_confidential_to_pm ? (
                <StatusBadge tone="success">
                  <Lock className="h-3 w-3" aria-hidden />
                  <span>Gửi riêng cấp trên</span>
                </StatusBadge>
              ) : null}
              {(detail.appeal_count ?? 0) >= 1 ? (
                <StatusBadge tone="danger" dataTestId="worker-complaint-appealed-badge">
                  <AlertTriangle className="h-3 w-3" aria-hidden />
                  <span>Đã chuyển lên Ban Giám đốc (ẩn với QLDA)</span>
                </StatusBadge>
              ) : null}
              {detail.project_name ? (
                <StatusBadge tone="neutral">{detail.project_name}</StatusBadge>
              ) : null}
            </div>

            {/* V2 Transparency: Nơi tiếp nhận & Người xử lý */}
            <div
              data-testid="worker-complaint-routing-card"
              className="rounded-2xl border border-primary/25 bg-[var(--selected-bg)]/55 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--navy)]">
                  Nơi tiếp nhận &amp; Người xử lý
                </h3>
                {detailHotlineDisplay ? (
                  detailHotlineHref ? (
                    <a
                      href={detailHotlineHref}
                      data-testid="worker-complaint-hotline-link"
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-primary/35 bg-surface px-3 py-1 text-xs font-semibold text-primary shadow-2xs transition hover:bg-primary hover:text-on-primary"
                    >
                      <Phone className="h-3.5 w-3.5" aria-hidden />
                      <span>Hotline {detailHotlineDisplay}</span>
                    </a>
                  ) : (
                    <span
                      data-testid="worker-complaint-hotline-link"
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-primary/35 bg-surface px-3 py-1 text-xs font-semibold text-primary shadow-2xs"
                    >
                      <Phone className="h-3.5 w-3.5" aria-hidden />
                      <span>Hotline {detailHotlineDisplay}</span>
                    </span>
                  )
                ) : null}
              </div>

              {detail.routing_tier === "HR_BOD_ONLY" || detail.is_confidential_to_pm ? (
                <p className="mt-2 text-sm leading-relaxed text-foreground">
                  <Lock className="mr-1.5 inline h-4 w-4 text-emerald-700 dark:text-emerald-300" aria-hidden />
                  Gửi riêng Phòng Nhân sự &amp; Ban Điều hành (Quản lý dự án không xem được)
                  {detailHotlineDisplay ? (
                    <>
                      {" "}· Hotline{" "}
                      {detailHotlineHref ? (
                        <a
                          href={detailHotlineHref}
                          className="font-semibold text-primary underline underline-offset-2"
                        >
                          {detailHotlineDisplay}
                        </a>
                      ) : (
                        <span className="font-semibold text-foreground">{detailHotlineDisplay}</span>
                      )}
                    </>
                  ) : null}
                </p>
              ) : (
                <div className="mt-2 space-y-2 text-sm text-foreground">
                  <p className="text-muted">
                    {detail.recipients_summary ?? "Quản lý dự án & Phòng Nhân sự / Ban Điều hành"}
                  </p>
                  {detail.project_managers && detail.project_managers.length > 0 ? (
                    <div className="space-y-1.5" data-testid="worker-complaint-project-managers">
                      <p className="text-xs font-semibold text-muted">Quản lý dự án tiếp nhận:</p>
                      <ul className="flex flex-col gap-1.5">
                        {detail.project_managers.map((pm, idx) => {
                          const telHref = formatPhoneTelHref(pm.phone);
                          return (
                            <li
                              key={`${pm.display_name}-${idx}`}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-surface px-3 py-2"
                            >
                              <span className="font-medium text-foreground">
                                {pm.display_name}{" "}
                                <span className="text-xs font-normal text-muted">
                                  ({pm.role_label})
                                </span>
                              </span>
                              {telHref && pm.phone ? (
                                <a
                                  href={telHref}
                                  className="inline-flex min-h-8 items-center gap-1 rounded-full bg-emerald-600/12 px-3 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-600/20 dark:text-emerald-200"
                                >
                                  <Phone className="h-3.5 w-3.5" aria-hidden />
                                  <span>Gọi {pm.phone}</span>
                                </a>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ) : null}
                </div>
              )}

              {detail.assigned_handler ? (
                <div
                  data-testid="worker-complaint-assigned-handler"
                  className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-surface px-3 py-2 text-sm"
                >
                  <span className="inline-flex items-center gap-1.5 text-foreground">
                    <UserCheck className="h-4 w-4 text-primary" aria-hidden />
                    <span>
                      <strong>Đang giải quyết:</strong> {detail.assigned_handler.display_name} (
                      {detail.assigned_handler.role_label})
                    </span>
                  </span>
                  {formatPhoneTelHref(detail.assigned_handler.phone) &&
                  detail.assigned_handler.phone ? (
                    <a
                      href={formatPhoneTelHref(detail.assigned_handler.phone)!}
                      className="inline-flex min-h-8 items-center gap-1 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary hover:bg-primary/20"
                    >
                      <Phone className="h-3.5 w-3.5" aria-hidden />
                      <span>Gọi {detail.assigned_handler.phone}</span>
                    </a>
                  ) : null}
                </div>
              ) : null}

              {detailClosed && detail.resolved_by_handler ? (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/8 px-3 py-2 text-sm">
                  <span className="text-foreground">
                    <strong>Người chốt kết quả:</strong> {detail.resolved_by_handler.display_name} (
                    {detail.resolved_by_handler.role_label})
                  </span>
                  {formatPhoneTelHref(detail.resolved_by_handler.phone) &&
                  detail.resolved_by_handler.phone ? (
                    <a
                      href={formatPhoneTelHref(detail.resolved_by_handler.phone)!}
                      className="inline-flex min-h-8 items-center gap-1 rounded-full bg-emerald-600/15 px-3 py-1 text-xs font-semibold text-emerald-800 dark:text-emerald-200"
                    >
                      <Phone className="h-3.5 w-3.5" aria-hidden />
                      <span>Gọi {detail.resolved_by_handler.phone}</span>
                    </a>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="rounded-2xl border border-border/80 bg-surface-muted/40 p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                Nội dung bạn đã gửi
              </h3>
              <p className="mt-1.5 whitespace-pre-wrap text-[15px] leading-relaxed text-foreground">
                {detail.description}
              </p>
            </div>

            {detail.resolution_summary ? (
              <div
                data-testid="worker-complaint-resolution"
                className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4"
              >
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-emerald-800 dark:text-emerald-200">
                  <CheckCircle2 className="h-4 w-4" aria-hidden />
                  <span>Kết quả xử lý</span>
                  {detail.resolved_at ? (
                    <span className="ml-auto font-normal normal-case">
                      {formatWorkerDateVi(detail.resolved_at)}
                    </span>
                  ) : null}
                </div>
                <p className="mt-1.5 whitespace-pre-wrap text-[15px] leading-relaxed text-foreground">
                  {detail.resolution_summary}
                </p>
              </div>
            ) : null}

            {detail.photos.length > 0 ? (
              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                  Ảnh đã gửi ({detail.photos.length})
                </h3>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  {detail.photos.map((photo, index) => (
                    <button
                      key={photo.photo_id}
                      type="button"
                      onClick={() =>
                        setLightboxPhoto({
                          url: photo.url,
                          label: `Ảnh ${index + 1} (${detail.complaint_code})`,
                        })
                      }
                      className="group overflow-hidden rounded-xl border border-border bg-surface-muted text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={photo.url}
                        alt={`Ảnh đã gửi ${index + 1}`}
                        className="h-28 w-full object-cover transition-transform group-hover:scale-[1.02]"
                      />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {/* 2-way chat bubbles */}
            <div className="flex flex-col gap-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                Trao đổi với công ty ({detail.messages.length})
              </h3>

              {detail.messages.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border px-4 py-3 text-sm text-muted">
                  Chưa có tin nhắn nào. Khi công ty trả lời, tin nhắn sẽ hiện ở đây.
                </p>
              ) : (
                <div
                  className="flex max-h-72 flex-col gap-2.5 overflow-y-auto rounded-2xl border border-border/70 bg-surface-muted/30 p-3"
                  data-testid="worker-complaint-messages"
                >
                  {detail.messages.map((msg) => {
                    const isWorker = msg.sender_kind === "WORKER";
                    return (
                      <div
                        key={msg.message_id}
                        className={
                          isWorker
                            ? "ml-auto max-w-[88%] rounded-2xl border border-primary/25 bg-[var(--selected-bg)] px-4 py-3"
                            : "mr-auto max-w-[88%] rounded-2xl border border-border bg-surface px-4 py-3"
                        }
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-foreground">
                              {isWorker ? "Bạn" : msg.sender_display_label}
                            </span>
                            {!isWorker && msg.sender_phone && formatPhoneTelHref(msg.sender_phone) ? (
                              <a
                                href={formatPhoneTelHref(msg.sender_phone)!}
                                className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary hover:bg-primary/20"
                              >
                                <Phone className="h-3 w-3" aria-hidden />
                                <span>{msg.sender_phone}</span>
                              </a>
                            ) : null}
                          </div>
                          <span>{formatWorkerDateVi(msg.created_at)}</span>
                        </div>
                        <p className="mt-1 whitespace-pre-wrap text-[15px] leading-relaxed text-foreground">
                          {msg.body}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}

              {detailClosed ? (
                <div className="flex flex-col gap-3">
                  <div
                    data-testid="worker-complaint-reply-closed"
                    className="rounded-xl border border-border bg-surface-muted px-4 py-3 text-sm text-muted"
                  >
                    Phiếu này đã đóng ({getWorkerPlainStatusMeta(detail.status).label}).
                  </div>

                  {detail.can_appeal ? (
                    <div
                      data-testid="worker-complaint-appeal-box"
                      className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4"
                    >
                      <p className="text-sm font-semibold text-[var(--navy)]">
                        Chưa hài lòng với kết quả giải quyết?
                      </p>
                      <p className="mt-1 text-sm text-muted">
                        Bạn có thể gửi thẳng phiếu này lên Ban Giám đốc xem xét lại. Phiếu sẽ được
                        bảo mật và Quản lý dự án sẽ không xem được.
                      </p>
                      <p className="mt-1.5 text-xs font-medium text-amber-900 dark:text-amber-200">
                        Lưu ý: Mỗi khiếu nại chỉ được gửi Ban Giám đốc xem xét 1 lần, kết luận của
                        Ban Giám đốc là kết luận cuối cùng.
                      </p>

                      {!appealOpen ? (
                        <div className="mt-3">
                          <Button
                            type="button"
                            variant="danger-outline"
                            data-testid="worker-complaint-appeal-toggle-btn"
                            onClick={() => {
                              setAppealOpen(true);
                              setAppealError(null);
                            }}
                            className="min-h-11 px-4 text-sm font-semibold"
                          >
                            <AlertTriangle className="h-4 w-4" aria-hidden />
                            <span>Chưa thỏa đáng — Gửi lên Ban Giám đốc xem xét</span>
                          </Button>
                        </div>
                      ) : (
                        <form
                          onSubmit={(e) => void handleSubmitAppeal(e)}
                          data-testid="worker-complaint-appeal-form"
                          className="mt-3 flex flex-col gap-2.5"
                          noValidate
                        >
                          <label
                            htmlFor={appealFieldId}
                            className="text-sm font-semibold text-foreground"
                          >
                            Lý do bạn chưa thỏa đáng <span className="text-rose-600">*</span>
                          </label>
                          <textarea
                            id={appealFieldId}
                            name="appeal_reason"
                            rows={3}
                            maxLength={2000}
                            disabled={appealBusy}
                            value={appealReason}
                            onChange={(e) => {
                              setAppealReason(e.target.value);
                              if (appealError) setAppealError(null);
                            }}
                            placeholder="Ví dụ: Tôi vẫn chưa nhận đủ tiền công ngày 15/12, mong Ban Giám đốc kiểm tra giúp..."
                            className="rounded-xl border border-border bg-surface px-3.5 py-2.5 text-base leading-relaxed text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
                          />
                          {appealError ? (
                            <p
                              role="alert"
                              className="text-sm font-medium text-rose-600 dark:text-rose-300"
                            >
                              {appealError}
                            </p>
                          ) : null}
                          <div className="flex flex-wrap justify-end gap-2">
                            <Button
                              type="button"
                              variant="secondary"
                              disabled={appealBusy}
                              onClick={() => {
                                setAppealOpen(false);
                                setAppealError(null);
                              }}
                              className="min-h-11 px-4"
                            >
                              Hủy
                            </Button>
                            <Button
                              type="submit"
                              variant="danger"
                              loading={appealBusy}
                              data-testid="worker-complaint-appeal-submit-btn"
                              className="min-h-11 px-5 font-semibold"
                            >
                              <Send className="h-4 w-4" aria-hidden />
                              <span>{appealBusy ? "Đang gửi…" : "Gửi lên Ban Giám đốc"}</span>
                            </Button>
                          </div>
                        </form>
                      )}
                    </div>
                  ) : (detail.appeal_count ?? 0) >= 1 ? (
                    <div
                      data-testid="worker-complaint-appeal-final"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-foreground"
                    >
                      <span>
                        Đã được Ban Điều hành xem xét và chốt kết quả
                        {detailHotlineDisplay ? (
                          <>
                            {" "}· Hotline{" "}
                            <strong>{detailHotlineDisplay}</strong>
                          </>
                        ) : null}
                      </span>
                      {detailHotlineHref ? (
                        <a
                          href={detailHotlineHref}
                          className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-emerald-600/15 px-3 py-1 text-xs font-semibold text-emerald-800 dark:text-emerald-200"
                        >
                          <Phone className="h-3.5 w-3.5" aria-hidden />
                          <span>Gọi ngay</span>
                        </a>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : (
                <form
                  onSubmit={(e) => void handleSendReply(e)}
                  className="flex flex-col gap-2.5"
                  noValidate
                >
                  <label htmlFor={replyFieldId} className="text-sm font-medium text-foreground">
                    Nhắn thêm cho công ty
                  </label>
                  <textarea
                    id={replyFieldId}
                    name="reply_body"
                    rows={3}
                    maxLength={4000}
                    disabled={replyBusy}
                    value={replyBody}
                    onChange={(e) => {
                      setReplyBody(e.target.value);
                      if (replyError) setReplyError(null);
                    }}
                    placeholder="Nhắn thêm cho công ty..."
                    className="rounded-xl border border-border bg-surface px-3.5 py-2.5 text-base leading-relaxed text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
                  />
                  {replyError ? (
                    <p role="alert" className="text-sm font-medium text-rose-600 dark:text-rose-300">
                      {replyError}
                    </p>
                  ) : null}
                  <div className="flex justify-end">
                    <Button
                      type="submit"
                      variant="primary"
                      loading={replyBusy}
                      data-testid="worker-complaint-reply-submit"
                      className="min-h-11 px-5 text-base font-semibold"
                    >
                      <Send className="h-4 w-4" aria-hidden />
                      <span>{replyBusy ? "Đang gửi…" : "Gửi"}</span>
                    </Button>
                  </div>
                </form>
              )}
            </div>
          </div>
        ) : null}
      </FormDialog>

      {/* Lightbox preview */}
      <FormDialog
        open={lightboxPhoto !== null}
        onOpenChange={(open) => {
          if (!open) setLightboxPhoto(null);
        }}
        title={lightboxPhoto?.label ?? "Xem ảnh"}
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
            <Button
              type="button"
              variant="secondary"
              className="min-h-11 px-5"
              onClick={() => setLightboxPhoto(null)}
            >
              <X className="h-4 w-4" aria-hidden />
              <span>Đóng ảnh</span>
            </Button>
          </div>
        ) : null}
      </FormDialog>
    </div>
  );
}

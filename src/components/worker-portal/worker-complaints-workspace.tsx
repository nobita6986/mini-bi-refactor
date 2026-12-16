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
  Camera,
  CheckCircle2,
  Lock,
  MessageSquare,
  Plus,
  Send,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { FormDialog } from "@/components/ui/form-dialog";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  WORKER_COMPLAINT_MAX_PHOTOS,
  type WorkerComplaintCategory,
  type WorkerComplaintDetail,
  type WorkerComplaintListItem,
  type WorkerComplaintStatus,
  type WorkerComplaintsListPayload,
} from "@/lib/worker-complaints/contract";
import {
  WORKER_COMPLAINT_CATEGORY_OPTIONS,
  computeComplaintFormFingerprint,
  createClientIdempotencyKey,
  formatPhotoSizeMb,
  getComplaintCategoryLabel,
  getComplaintRoutingTierMeta,
  getComplaintStatusMeta,
  isComplaintClosedStatus,
  isConfidentialLockedByCategory,
  resolveEffectiveConfidentiality,
  validateComplaintPhotoCandidate,
  validateWorkerComplaintDraft,
} from "@/lib/worker-complaints/ui-model";
import {
  WorkerPortalEmpty,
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

const PAGE_LIMIT = 20;

const STATUS_FILTER_PILLS: ReadonlyArray<{
  readonly value: WorkerComplaintStatus | "ALL";
  readonly label: string;
  readonly countKey: keyof WorkerComplaintsListPayload["counts"];
}> = [
  { value: "ALL", label: "Tất cả", countKey: "total" },
  { value: "OPEN", label: "Mới tiếp nhận", countKey: "open" },
  { value: "IN_PROGRESS", label: "Đang xử lý", countKey: "in_progress" },
  { value: "RESOLVED", label: "Đã giải quyết", countKey: "resolved" },
  { value: "REJECTED", label: "Từ chối", countKey: "rejected" },
];

export function WorkerComplaintsWorkspace({
  initialState,
  initialDetail = null,
  initialCreateOpen = false,
  initialCategory = "ATTENDANCE",
}: {
  initialState?: WorkerComplaintsLoadState;
  initialDetail?: WorkerComplaintDetail | null;
  initialCreateOpen?: boolean;
  initialCategory?: WorkerComplaintCategory;
} = {}) {
  const [state, setState] = useState<WorkerComplaintsLoadState>(
    initialState ?? { kind: "loading" },
  );
  const [statusFilter, setStatusFilter] = useState<WorkerComplaintStatus | "ALL">("ALL");
  const [offset, setOffset] = useState(0);
  const [listBusy, setListBusy] = useState(false);
  const [banner, setBanner] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  // Create modal state
  const [createOpen, setCreateOpen] = useState(initialCreateOpen);
  const [category, setCategory] = useState<WorkerComplaintCategory>(initialCategory);
  const [entryId, setEntryId] = useState("");
  const [confidentialRequested, setConfidentialRequested] = useState(false);
  const [title, setTitle] = useState("");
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

  const categoryFieldId = useId();
  const episodeFieldId = useId();
  const confidentialFieldId = useId();
  const titleFieldId = useId();
  const descFieldId = useId();
  const photoFieldId = useId();
  const replyFieldId = useId();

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

  const effectiveConfidential = resolveEffectiveConfidentiality(category, confidentialRequested);
  const confidentialLocked = isConfidentialLockedByCategory(category);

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
            message: "Chỉ tài khoản Người lao động đang hoạt động mới được gửi và xem khiếu nại.",
          };
        }
        const json = (await res.json().catch(() => null)) as
          | (WorkerComplaintsListPayload & { message?: string })
          | null;
        if (signal?.aborted) return null;
        if (!res.ok || !json || !Array.isArray(json.items)) {
          return {
            kind: "network_error",
            message: json?.message ?? "Không tải được danh sách khiếu nại lúc này.",
          };
        }
        return { kind: "loaded", payload: json };
      } catch {
        if (signal?.aborted) return null;
        return {
          kind: "network_error",
          message: "Không thể kết nối máy chủ để tải danh sách khiếu nại.",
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
        setDetailError(json?.message ?? "Không tải được chi tiết khiếu nại.");
        return;
      }
      setDetail(json.complaint);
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

  function resetCreateForm() {
    for (const p of photos) {
      URL.revokeObjectURL(p.previewUrl);
    }
    setCategory("ATTENDANCE");
    setEntryId("");
    setConfidentialRequested(false);
    setTitle("");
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
      title,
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
      confidential: effectiveConfidential,
      title,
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
      formData.append("title", title.trim());
      formData.append("description", description.trim());
      if (entryId.trim() !== "") {
        formData.append("entry_id", entryId.trim());
      }
      formData.append("is_confidential_to_pm", effectiveConfidential ? "true" : "false");
      for (const item of photos) {
        formData.append("photos", item.file);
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
        setCreateError(json?.message ?? "Chưa gửi được khiếu nại. Vui lòng kiểm tra lại và thử lại.");
        return;
      }

      const created = json.complaint;
      resetCreateForm();
      setCreateOpen(false);
      setBanner({
        tone: "success",
        text: `Đã tiếp nhận khiếu nại ${created.complaint_code}. Bạn có thể theo dõi tiến độ và trao đổi ngay bên dưới.`,
      });
      setStatusFilter("ALL");
      setOffset(0);
      await loadComplaints("ALL", 0);
      setSelectedId(created.complaint_id);
      setDetail(created);
    } catch {
      setCreateError("Mất kết nối mạng khi gửi khiếu nại. Dữ liệu đã nhập vẫn được giữ nguyên.");
    } finally {
      setCreateBusy(false);
    }
  }

  async function handleSendReply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || replyBusy || isComplaintClosedStatus(detail.status)) return;
    const trimmed = replyBody.replace(/\r\n?/g, "\n").trim();
    if (trimmed.length < 1 || trimmed.length > 4000) {
      setReplyError("Nội dung phản hồi cần từ 1 đến 4.000 ký tự.");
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
            : "Chưa gửi được phản hồi. Vui lòng thử lại.",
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
      setReplyError("Mất kết nối khi gửi phản hồi. Vui lòng thử lại.");
    } finally {
      setReplyBusy(false);
    }
  }

  const episodes = useMemo(
    () => (state.kind === "loaded" ? state.payload.episodes : []),
    [state],
  );

  if (state.kind === "loading") {
    return <WorkerPortalLoading label="Đang tải danh sách khiếu nại / phản ánh…" />;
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

  return (
    <div className="flex flex-col gap-4" data-testid="worker-complaints-workspace">
      {banner ? (
        <StatusBanner tone={banner.tone} onDismiss={() => setBanner(null)}>
          {banner.text}
        </StatusBanner>
      ) : null}

      {/* Top action & status filters */}
      <Card>
        <CardHeader
          title="Khiếu nại & Phản ánh của tôi"
          description="Mọi phản ánh đều được tiếp nhận và theo dõi minh bạch. Khiếu nại liên quan Quản lý dự án luôn được chuyển thẳng HR / Ban Giám đốc và ẩn tuyệt đối với QLDA."
          action={
            <Button
              variant="primary"
              data-testid="worker-complaint-create-btn"
              onClick={() => {
                setCreateError(null);
                setCreateOpen(true);
              }}
            >
              <Plus className="h-4 w-4" aria-hidden />
              <span>Gửi khiếu nại mới</span>
            </Button>
          }
        />

        <div
          role="tablist"
          aria-label="Lọc theo trạng thái khiếu nại"
          className="flex flex-wrap items-center gap-2"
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
                    ? "inline-flex min-h-10 items-center gap-2 rounded-full border border-primary bg-primary px-3.5 py-1.5 text-xs sm:text-sm font-semibold text-on-primary shadow-[0_6px_14px_-8px_var(--primary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                    : "inline-flex min-h-10 items-center gap-2 rounded-full border border-border bg-surface-muted/60 px-3.5 py-1.5 text-xs sm:text-sm font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                }
              >
                <span>{pill.label}</span>
                <span
                  className={
                    active
                      ? "rounded-full bg-white/20 px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums"
                      : "rounded-full bg-surface px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-muted"
                  }
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </Card>

      {/* Complaints list */}
      {payload.items.length === 0 ? (
        <WorkerPortalEmpty
          title={
            statusFilter === "ALL"
              ? "Bạn chưa có khiếu nại / phản ánh nào"
              : "Không có khiếu nại nào ở trạng thái này"
          }
          description={
            statusFilter === "ALL"
              ? "Khi gặp vấn đề về chấm công, lương, ứng lương, môi trường làm việc hoặc quản lý dự án, hãy bấm 'Gửi khiếu nại mới' để được hỗ trợ kịp thời."
              : "Hãy chọn bộ lọc 'Tất cả' để xem các khiếu nại ở trạng thái khác."
          }
        />
      ) : (
        <div
          className="grid grid-cols-1 gap-3"
          aria-busy={listBusy || undefined}
          data-testid="worker-complaints-list"
        >
          {payload.items.map((item: WorkerComplaintListItem) => {
            const statusMeta = getComplaintStatusMeta(item.status);
            const routingMeta = getComplaintRoutingTierMeta(item.routing_tier);
            const isConfidential =
              item.routing_tier === "HR_BOD_ONLY" || item.is_confidential_to_pm;
            return (
              <article
                key={item.complaint_id}
                data-testid={`worker-complaint-card-${item.complaint_code}`}
                className="rounded-2xl border border-border/80 bg-surface p-4 shadow-[var(--shadow-card)] transition-colors hover:border-primary/45"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-primary">
                      {item.complaint_code}
                    </span>
                    <StatusBadge tone={statusMeta.tone} dot>
                      {statusMeta.label}
                    </StatusBadge>
                    <StatusBadge tone="neutral">
                      {getComplaintCategoryLabel(item.category)}
                    </StatusBadge>
                    {isConfidential ? (
                      <StatusBadge tone={routingMeta.tone}>
                        <Lock className="h-3 w-3" aria-hidden />
                        <span>{routingMeta.label}</span>
                      </StatusBadge>
                    ) : null}
                  </div>
                  <span className="text-xs text-muted">
                    {formatWorkerDateVi(item.created_at)}
                  </span>
                </div>

                <h3 className="mt-2 text-base font-semibold text-[var(--navy)]">
                  {item.title}
                </h3>

                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                  {item.project_name ? (
                    <span>
                      Dự án: <strong className="font-medium text-foreground">{item.project_name}</strong>
                    </span>
                  ) : null}
                  <span className="inline-flex items-center gap-1">
                    <Camera className="h-3.5 w-3.5" aria-hidden />
                    {item.photo_count} ảnh
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <MessageSquare className="h-3.5 w-3.5" aria-hidden />
                    {item.message_count} phản hồi
                  </span>
                </div>

                {item.resolution_summary ? (
                  <p className="mt-2.5 rounded-xl border border-emerald-500/20 bg-emerald-500/8 px-3 py-2 text-xs text-foreground">
                    <strong className="font-semibold">Kết quả xử lý:</strong>{" "}
                    {item.resolution_summary}
                  </p>
                ) : null}

                <div className="mt-3 flex justify-end">
                  <Button
                    variant="soft"
                    size="sm"
                    data-testid={`worker-complaint-open-${item.complaint_code}`}
                    onClick={() => void loadComplaintDetail(item.complaint_id)}
                  >
                    Xem chi tiết &amp; trao đổi
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {totalPages > 1 ? (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-border/70 bg-surface px-4 py-2.5 text-xs text-muted">
          <span>
            Trang {currentPage} / {totalPages} ({payload.total} khiếu nại)
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={offset <= 0 || listBusy}
              onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_LIMIT))}
            >
              Trang trước
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={offset + PAGE_LIMIT >= payload.total || listBusy}
              onClick={() => setOffset((prev) => prev + PAGE_LIMIT)}
            >
              Trang sau
            </Button>
          </div>
        </div>
      ) : null}

      {/* Create Complaint Dialog */}
      <FormDialog
        open={createOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && createBusy) return;
          setCreateOpen(nextOpen);
          if (!nextOpen) {
            setCreateError(null);
            setPhotoError(null);
          }
        }}
        title="Gửi khiếu nại / phản ánh"
        description="Mô tả rõ sự việc và đính kèm tối đa 3 ảnh bằng chứng (nếu có) để HR / QLDA xác minh nhanh."
        closeDisabled={createBusy}
        contentClassName="sm:w-[min(42rem,calc(100vw-2rem))]"
        dataTestId="worker-complaint-create-dialog"
      >
        <form onSubmit={(e) => void handleCreateSubmit(e)} className="flex flex-col gap-4" noValidate>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={categoryFieldId} className="text-sm font-medium text-foreground">
              Loại khiếu nại <span className="text-rose-600">*</span>
            </label>
            <select
              id={categoryFieldId}
              name="category"
              value={category}
              disabled={createBusy}
              onChange={(e) => setCategory(e.target.value as WorkerComplaintCategory)}
              className="min-h-11 rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
            >
              {WORKER_COMPLAINT_CATEGORY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted">
              {WORKER_COMPLAINT_CATEGORY_OPTIONS.find((opt) => opt.value === category)?.hint}
            </p>
          </div>

          {episodes.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={episodeFieldId} className="text-sm font-medium text-foreground">
                Đợt làm việc liên quan (tùy chọn)
              </label>
              <select
                id={episodeFieldId}
                name="entry_id"
                value={entryId}
                disabled={createBusy}
                onChange={(e) => setEntryId(e.target.value)}
                className="min-h-11 rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
              >
                <option value="">Không gắn đợt làm việc cụ thể</option>
                {episodes.map((ep) => (
                  <option key={ep.entry_id} value={ep.entry_id}>
                    {ep.project_name} ({ep.employee_code} · từ {formatWorkerDateVi(ep.first_work_date)})
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div
            data-testid="worker-complaint-confidential-box"
            className={
              effectiveConfidential
                ? "rounded-xl border border-primary/35 bg-[var(--selected-bg)] p-3.5"
                : "rounded-xl border border-border bg-surface-muted/50 p-3.5"
            }
          >
            <label
              htmlFor={confidentialFieldId}
              className="flex cursor-pointer items-start gap-3 text-sm font-medium text-foreground"
            >
              <input
                id={confidentialFieldId}
                type="checkbox"
                name="is_confidential_to_pm"
                checked={effectiveConfidential}
                disabled={createBusy || confidentialLocked}
                onChange={(e) => setConfidentialRequested(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-border accent-primary"
              />
              <span className="flex flex-col gap-1">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldAlert className="h-4 w-4 text-primary shrink-0" aria-hidden />
                  <span>Gửi bảo mật trực tiếp HR / Ban Giám đốc (ẩn với QLDA)</span>
                </span>
                <span className="text-xs font-normal text-muted">
                  {confidentialLocked
                    ? "Bắt buộc bật & khóa bảo mật: Khiếu nại liên quan Quản lý dự án được chuyển thẳng tới HR / Ban Giám đốc và QLDA dự án sẽ không bao giờ nhìn thấy."
                    : "Khi bật, khiếu nại sẽ chuyển thẳng HR / Ban Giám đốc và QLDA dự án không có quyền xem."}
                </span>
              </span>
            </label>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={titleFieldId} className="text-sm font-medium text-foreground">
                Tiêu đề <span className="text-rose-600">*</span>
              </label>
              <span className="font-mono text-[11px] text-muted">{title.trim().length}/200</span>
            </div>
            <input
              id={titleFieldId}
              name="title"
              type="text"
              maxLength={200}
              required
              disabled={createBusy}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (createError) setCreateError(null);
              }}
              placeholder="Ví dụ: Thiếu 2 ngày công ca đêm tuần vừa rồi"
              className="min-h-11 rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={descFieldId} className="text-sm font-medium text-foreground">
                Nội dung chi tiết <span className="text-rose-600">*</span>
              </label>
              <span className="font-mono text-[11px] text-muted">
                {description.trim().length}/4000
              </span>
            </div>
            <textarea
              id={descFieldId}
              name="description"
              rows={5}
              maxLength={4000}
              required
              disabled={createBusy}
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                if (createError) setCreateError(null);
              }}
              placeholder="Ghi rõ ngày giờ, ca làm việc, tình huống cụ thể để bộ phận tiếp nhận xử lý chính xác (tối thiểu 10 ký tự)…"
              className="rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
            />
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={photoFieldId} className="text-sm font-medium text-foreground">
                Ảnh bằng chứng (tối đa {WORKER_COMPLAINT_MAX_PHOTOS} ảnh, mỗi ảnh ≤ 10 MB)
              </label>
              <span className="font-mono text-xs text-muted">
                {photos.length}/{WORKER_COMPLAINT_MAX_PHOTOS} ảnh
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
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
                variant="secondary"
                size="sm"
                disabled={createBusy || photos.length >= WORKER_COMPLAINT_MAX_PHOTOS}
                onClick={() => fileInputRef.current?.click()}
              >
                <Camera className="h-4 w-4" aria-hidden />
                <span>Chọn ảnh (JPG / PNG / WebP)</span>
              </Button>
            </div>

            {photoError ? (
              <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-300">
                {photoError}
              </p>
            ) : null}

            {photos.length > 0 ? (
              <ul className="grid grid-cols-3 gap-2.5" data-testid="worker-complaint-photo-previews">
                {photos.map((photo, idx) => (
                  <li
                    key={photo.id}
                    className="relative overflow-hidden rounded-xl border border-border bg-surface-muted"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={photo.previewUrl}
                      alt={`Ảnh đính kèm ${idx + 1}`}
                      className="h-24 w-full object-cover"
                    />
                    <div className="flex items-center justify-between gap-1 px-2 py-1 text-[11px] text-muted">
                      <span className="truncate">{formatPhotoSizeMb(photo.file.size)}</span>
                      <button
                        type="button"
                        aria-label={`Xóa ảnh ${idx + 1}`}
                        disabled={createBusy}
                        onClick={() => handleRemovePhoto(photo.id)}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-full text-rose-600 hover:bg-rose-500/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden />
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
              className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs font-medium text-rose-800 dark:text-rose-200"
            >
              {createError}
            </div>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
            <Button
              variant="secondary"
              disabled={createBusy}
              onClick={() => setCreateOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={createBusy}
              data-testid="worker-complaint-submit-btn"
            >
              <Send className="h-4 w-4" aria-hidden />
              <span>{createBusy ? "Đang gửi…" : "Gửi khiếu nại"}</span>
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
          }
        }}
        title={detail ? `${detail.complaint_code} — ${detail.title}` : "Chi tiết khiếu nại"}
        description={
          detail
            ? `${getComplaintCategoryLabel(detail.category)} · Gửi lúc ${formatWorkerDateVi(detail.created_at)}`
            : undefined
        }
        contentClassName="sm:w-[min(46rem,calc(100vw-2rem))]"
        dataTestId="worker-complaint-detail-dialog"
      >
        {detailLoading ? (
          <WorkerPortalLoading label="Đang tải chi tiết khiếu nại…" />
        ) : detailError ? (
          <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-800 dark:text-rose-200">
            {detailError}
          </div>
        ) : detail ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={getComplaintStatusMeta(detail.status).tone} dot>
                {getComplaintStatusMeta(detail.status).label}
              </StatusBadge>
              <StatusBadge tone="neutral">
                {getComplaintCategoryLabel(detail.category)}
              </StatusBadge>
              {detail.routing_tier === "HR_BOD_ONLY" || detail.is_confidential_to_pm ? (
                <StatusBadge tone="primary">
                  <Lock className="h-3 w-3" aria-hidden />
                  <span>Bảo mật HR/BoD</span>
                </StatusBadge>
              ) : null}
              {detail.project_name ? (
                <StatusBadge tone="neutral">{detail.project_name}</StatusBadge>
              ) : null}
            </div>

            <div className="rounded-2xl border border-border/80 bg-surface-muted/40 p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                Nội dung phản ánh
              </h3>
              <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-foreground">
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
                  <span>Tóm tắt kết quả xử lý</span>
                  {detail.resolved_at ? (
                    <span className="ml-auto font-normal normal-case">
                      {formatWorkerDateVi(detail.resolved_at)}
                    </span>
                  ) : null}
                </div>
                <p className="mt-1.5 whitespace-pre-wrap text-sm text-foreground">
                  {detail.resolution_summary}
                </p>
              </div>
            ) : null}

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
                      className="group overflow-hidden rounded-xl border border-border bg-surface-muted text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={photo.url}
                        alt={`Ảnh bằng chứng ${index + 1}`}
                        className="h-28 w-full object-cover transition-transform group-hover:scale-[1.02]"
                      />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {/* 2-way PUBLIC messages */}
            <div className="flex flex-col gap-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                Trao đổi phản hồi ({detail.messages.length})
              </h3>

              {detail.messages.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border px-3.5 py-3 text-xs text-muted">
                  Chưa có phản hồi nào. Bộ phận tiếp nhận sẽ phản hồi trực tiếp tại đây.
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
                            ? "ml-auto max-w-[88%] rounded-2xl border border-primary/25 bg-[var(--selected-bg)] px-3.5 py-2.5"
                            : "mr-auto max-w-[88%] rounded-2xl border border-border bg-surface px-3.5 py-2.5"
                        }
                      >
                        <div className="flex items-center justify-between gap-3 text-[11px] text-muted">
                          <span className="font-semibold text-foreground">
                            {msg.sender_display_label}
                          </span>
                          <span>{formatWorkerDateVi(msg.created_at)}</span>
                        </div>
                        <p className="mt-1 whitespace-pre-wrap text-sm text-foreground">
                          {msg.body}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}

              {detailClosed ? (
                <div
                  data-testid="worker-complaint-reply-closed"
                  className="rounded-xl border border-border bg-surface-muted px-3.5 py-2.5 text-xs text-muted"
                >
                  Khiếu nại đã đóng ({getComplaintStatusMeta(detail.status).label}), không thể gửi thêm phản hồi.
                </div>
              ) : (
                <form
                  onSubmit={(e) => void handleSendReply(e)}
                  className="flex flex-col gap-2"
                  noValidate
                >
                  <label htmlFor={replyFieldId} className="text-xs font-medium text-foreground">
                    Gửi thêm thông tin / phản hồi
                  </label>
                  <textarea
                    id={replyFieldId}
                    rows={3}
                    maxLength={4000}
                    disabled={replyBusy}
                    value={replyBody}
                    onChange={(e) => {
                      setReplyBody(e.target.value);
                      if (replyError) setReplyError(null);
                    }}
                    placeholder="Nhập nội dung phản hồi cho bộ phận xử lý…"
                    className="rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
                  />
                  {replyError ? (
                    <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-300">
                      {replyError}
                    </p>
                  ) : null}
                  <div className="flex justify-end">
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      loading={replyBusy}
                      data-testid="worker-complaint-reply-submit"
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden />
                      <span>{replyBusy ? "Đang gửi…" : "Gửi phản hồi"}</span>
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
    </div>
  );
}

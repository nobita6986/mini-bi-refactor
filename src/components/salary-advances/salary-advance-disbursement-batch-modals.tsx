"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  ExternalLink,
  ImagePlus,
  Layers,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { StatusBanner } from "@/components/ui/status-banner";
import type {
  SalaryAdvanceDisbursementBatch,
  SalaryAdvanceRequestSummary,
} from "@/lib/salary-advance/salary-advance-contract";
import {
  formatDateTimeVi,
  formatVndAmount,
  formatVndAmountInWordsVi,
  getPaymentMethodMeta,
  resolveSalaryAdvanceActorDisplayName,
  salaryAdvanceErrorMessage,
} from "@/lib/salary-advance/salary-advance-ui-model";

const ACCEPTED_BILL_MIMES = new Set(["image/jpeg", "image/jpg", "image/png"]);
const MAX_BILL_BYTES = 10 * 1024 * 1024;
const MAX_BATCH_BILLS = 10;

function generateBatchIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `sa-batch-${crypto.randomUUID()}`;
  }
  return `sa-batch-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function sumBigIntAmounts(amounts: ReadonlyArray<string>): string {
  let total = BigInt(0);
  for (const raw of amounts) {
    if (/^\d+$/.test(raw)) {
      total += BigInt(raw);
    }
  }
  return total.toString();
}

export function buildDisbursementBatchBillUrl(
  batchId: string,
  cacheBust?: string | null,
  billId?: string | null,
): string {
  const base = `/api/salary-advance/disbursement-batches/${encodeURIComponent(batchId)}/bill`;
  const params = new URLSearchParams();
  if (billId) params.set("bill_id", billId);
  if (cacheBust) params.set("v", cacheBust);
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function buildDisbursementBatchPrintUrl(batchId: string): string {
  return `/salary-advances/disbursement-batches/${encodeURIComponent(batchId)}/print`;
}

// =============================================================================
// 1. Create Disbursement Batch Modal (Gom chi & Up bill chung)
// =============================================================================
export function CreateDisbursementBatchModal({
  open,
  onClose,
  selectedRequests,
  onRemoveRequest,
  onSuccess,
  onZoomImage,
}: {
  open: boolean;
  onClose: () => void;
  selectedRequests: SalaryAdvanceRequestSummary[];
  onRemoveRequest: (requestId: string) => void;
  onSuccess: (batch: SalaryAdvanceDisbursementBatch) => void;
  onZoomImage: (src: string, alt: string, caption?: string) => void;
}) {
  const defaultRecipient = useMemo(() => {
    const uniqueCreators = new Map<string, string>();
    for (const req of selectedRequests) {
      if (req.created_by_user_id) {
        uniqueCreators.set(
          req.created_by_user_id,
          resolveSalaryAdvanceActorDisplayName(req.created_by_display_name),
        );
      }
    }
    if (uniqueCreators.size === 1) {
      return Array.from(uniqueCreators.values())[0] ?? "";
    }
    if (uniqueCreators.size > 1) {
      return Array.from(uniqueCreators.values()).join(", ");
    }
    return "";
  }, [selectedRequests]);

  const totalAmountVnd = useMemo(
    () => sumBigIntAmounts(selectedRequests.map((r) => r.requested_amount_vnd)),
    [selectedRequests],
  );

  const [recipientName, setRecipientName] = useState("");
  const [note, setNote] = useState("");
  const [billItems, setBillItems] = useState<
    Array<{ file: File; previewUrl: string }>
  >([]);
  const billItemsRef = useRef<Array<{ file: File; previewUrl: string }>>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const idempotencyKeyRef = useRef<string | null>(null);

  useEffect(() => {
    billItemsRef.current = billItems;
  }, [billItems]);

  useEffect(() => {
    return () => {
      for (const item of billItemsRef.current) {
        URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    idempotencyKeyRef.current = generateBatchIdempotencyKey();
    queueMicrotask(() => {
      setRecipientName(defaultRecipient);
      setNote("");
      setBillItems((prev) => {
        for (const item of prev) URL.revokeObjectURL(item.previewUrl);
        return [];
      });
      setErrorMsg(null);
    });
  }, [open, defaultRecipient]);

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (picked.length === 0) return;

    const remaining = MAX_BATCH_BILLS - billItems.length;
    if (remaining <= 0 || picked.length > remaining) {
      setErrorMsg(
        `Mỗi đợt chi gộp hỗ trợ tối đa ${MAX_BATCH_BILLS} ảnh bill (còn chọn thêm được ${Math.max(0, remaining)} ảnh).`,
      );
      return;
    }

    const nextAdditions: Array<{ file: File; previewUrl: string }> = [];
    for (const file of picked) {
      if (!ACCEPTED_BILL_MIMES.has((file.type || "").toLowerCase())) {
        for (const added of nextAdditions) URL.revokeObjectURL(added.previewUrl);
        setErrorMsg("Chỉ hỗ trợ ảnh bill định dạng JPEG hoặc PNG.");
        return;
      }
      if (file.size < 1 || file.size > MAX_BILL_BYTES) {
        for (const added of nextAdditions) URL.revokeObjectURL(added.previewUrl);
        setErrorMsg("Mỗi ảnh bill không được vượt quá 10MB.");
        return;
      }
      nextAdditions.push({ file, previewUrl: URL.createObjectURL(file) });
    }

    setErrorMsg(null);
    setBillItems((prev) => [...prev, ...nextAdditions]);
  };

  const handleRemoveBillItem = (index: number) => {
    setBillItems((prev) => {
      const target = prev[index];
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((_, idx) => idx !== index);
    });
  };

  const handleSubmit = async () => {
    if (selectedRequests.length === 0) {
      setErrorMsg("Vui lòng chọn ít nhất 1 đơn ứng lương để gom chi.");
      return;
    }
    const trimmedRecipient = recipientName.trim();
    if (!trimmedRecipient) {
      setErrorMsg("Vui lòng nhập tên người nhận tiền gộp (thường là QLDA).");
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);

    try {
      const idemKey =
        idempotencyKeyRef.current ?? generateBatchIdempotencyKey();
      idempotencyKeyRef.current = idemKey;

      const formData = new FormData();
      formData.set(
        "request_ids",
        JSON.stringify(selectedRequests.map((r) => r.request_id)),
      );
      formData.set("recipient_display_name", trimmedRecipient);
      if (note.trim().length > 0) {
        formData.set("note", note.trim());
      }
      formData.set("idempotency_key", idemKey);
      for (const item of billItems) {
        formData.append("bills", item.file);
      }

      const response = await fetch("/api/salary-advance/disbursement-batches", {
        method: "POST",
        headers: {
          "Idempotency-Key": idemKey,
        },
        body: formData,
      });

      const json = (await response.json().catch(() => null)) as {
        ok?: boolean;
        data?: { batch?: SalaryAdvanceDisbursementBatch };
        code?: string;
      } | null;

      if (!response.ok || !json?.ok || !json.data?.batch) {
        setErrorMsg(
          salaryAdvanceErrorMessage(json?.code ?? "SALARY_ADVANCE_UNAVAILABLE"),
        );
        setSubmitting(false);
        return;
      }

      idempotencyKeyRef.current = null;
      setSubmitting(false);
      onSuccess(json.data.batch);
      onClose();
    } catch {
      setErrorMsg("Không thể kết nối máy chủ khi tạo đợt chi gộp.");
      setSubmitting(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) onClose();
      }}
      closeDisabled={submitting}
      title="Gom chi & Đính kèm bill chuyển tiền chung"
      description="Xác nhận chi gộp cho nhiều đơn ứng lương đã duyệt (thường chuyển về QLDA) và đính kèm 1 hoặc nhiều ảnh bill chuyển tiền / phiếu chi."
      contentClassName="sm:w-[min(46rem,calc(100vw-2rem))]"
      dataTestId="salary-advance-create-batch-modal"
    >
      <div className="space-y-4">
        {errorMsg ? (
          <StatusBanner
            tone="error"
            title="Không thể tạo đợt chi gộp"
            onDismiss={() => setErrorMsg(null)}
          >
            {errorMsg}
          </StatusBanner>
        ) : null}

        {/* Total Summary Highlight */}
        <div className="rounded-xl border border-[var(--color-primary)]/30 bg-[var(--color-primary)]/5 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-secondary)]">
              Tổng tiền chi gộp ({selectedRequests.length} đơn)
            </p>
            <p className="text-xs text-[var(--color-text-secondary)] italic mt-0.5">
              Bằng chữ: {formatVndAmountInWordsVi(totalAmountVnd)}
            </p>
          </div>
          <p
            data-testid="salary-advance-batch-total-amount"
            className="font-mono text-xl font-bold tabular-nums text-[var(--color-primary)]"
          >
            {formatVndAmount(totalAmountVnd)}
          </p>
        </div>

        {/* Recipient & Note */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="sa-batch-recipient"
              className="text-xs font-semibold text-[var(--color-text-primary)]"
            >
              Người nhận tiền gộp (QLDA / Người đề nghị) *
            </label>
            <input
              id="sa-batch-recipient"
              data-testid="salary-advance-batch-recipient-input"
              type="text"
              maxLength={200}
              value={recipientName}
              onChange={(e) => setRecipientName(e.target.value)}
              placeholder="VD: Nguyễn Văn A (QLDA)"
              className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm text-[var(--color-text-primary)]"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label
              htmlFor="sa-batch-note"
              className="text-xs font-semibold text-[var(--color-text-primary)]"
            >
              Ghi chú / Mã giao dịch (FT) (tùy chọn)
            </label>
            <input
              id="sa-batch-note"
              data-testid="salary-advance-batch-note-input"
              type="text"
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="VD: VCB FT26360123456 — Chuyển tiền ứng đợt sáng"
              className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm text-[var(--color-text-primary)]"
            />
          </div>
        </div>

        {/* Optional Shared Bill Image(s) Upload (up to 10 images) */}
        <div className="rounded-xl border border-dashed border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-[var(--color-text-primary)]">
                Ảnh bill chuyển tiền / phiếu chi (chọn nhiều ảnh · tối đa {MAX_BATCH_BILLS} ảnh)
              </p>
              <p className="text-[11px] text-[var(--color-text-secondary)]">
                Hỗ trợ đính kèm nhiều lệnh chuyển khoản cho cùng 1 đợt chi (JPEG/PNG, mỗi ảnh ≤ 10MB).
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/jpeg,image/png"
                onChange={handleFileChange}
                className="hidden"
                data-testid="salary-advance-batch-bill-input"
              />
              <Button
                variant="secondary"
                size="sm"
                type="button"
                disabled={billItems.length >= MAX_BATCH_BILLS}
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus className="h-4 w-4" aria-hidden="true" />
                {billItems.length > 0
                  ? `Chọn thêm ảnh (${billItems.length}/${MAX_BATCH_BILLS})`
                  : "Chọn ảnh bill"}
              </Button>
              {billItems.length > 0 ? (
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={() => {
                    setBillItems((prev) => {
                      for (const item of prev) URL.revokeObjectURL(item.previewUrl);
                      return [];
                    });
                    if (fileInputRef.current) fileInputRef.current.value = "";
                  }}
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                  Xóa hết
                </Button>
              ) : null}
            </div>
          </div>

          {billItems.length > 0 ? (
            <div
              className="flex flex-wrap items-start gap-2.5"
              data-testid="salary-advance-batch-selected-bills"
            >
              {billItems.map((item, idx) => (
                <div
                  key={`${item.file.name}-${item.file.size}-${idx}`}
                  className="relative flex flex-col rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5 w-28"
                >
                  <button
                    type="button"
                    onClick={() =>
                      onZoomImage(
                        item.previewUrl,
                        `Ảnh bill #${idx + 1}`,
                        item.file.name,
                      )
                    }
                    className="relative h-20 w-full overflow-hidden rounded-md bg-[var(--color-surface-subtle)] hover:opacity-90"
                    title="Bấm để phóng to ảnh bill"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={item.previewUrl}
                      alt={`Xem trước ảnh bill #${idx + 1}`}
                      className="h-full w-full object-cover"
                    />
                    <span className="absolute bottom-0.5 right-0.5 rounded bg-black/70 px-1 text-[10px] font-semibold text-white">
                      #{idx + 1}
                    </span>
                  </button>
                  <div className="mt-1 flex items-center justify-between gap-1 text-[10px]">
                    <span className="truncate text-[var(--color-text-secondary)]">
                      {item.file.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveBillItem(idx)}
                      className="shrink-0 rounded p-0.5 text-rose-600 hover:bg-rose-500/10"
                      aria-label={`Gỡ ảnh ${item.file.name}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>

        {/* Selected Requests List */}
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-[var(--color-text-primary)]">
            Danh sách đơn ứng lương trong đợt chi ({selectedRequests.length})
          </p>
          <div className="max-h-56 overflow-y-auto rounded-lg border border-[var(--color-border)] divide-y divide-[var(--color-border)]">
            {selectedRequests.map((req, idx) => (
              <div
                key={req.request_id}
                className="flex items-center justify-between gap-2 px-3 py-2 text-xs bg-[var(--color-surface)]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[11px] text-[var(--color-text-secondary)]">
                      #{idx + 1}
                    </span>
                    <span className="truncate font-semibold text-[var(--color-text-primary)]">
                      {req.worker_display_name}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--color-text-secondary)]">
                      ({req.worker_employee_code})
                    </span>
                  </div>
                  <p className="truncate text-[11px] text-[var(--color-text-secondary)]">
                    {req.project_display_name} · QLDA:{" "}
                    {resolveSalaryAdvanceActorDisplayName(
                      req.created_by_display_name,
                    )}{" "}
                    · {getPaymentMethodMeta(req.payment_method).shortLabel}
                    {req.disbursed_at ? " · Đã đánh dấu chi trước đó" : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono font-bold tabular-nums text-[var(--color-primary)]">
                    {formatVndAmount(req.requested_amount_vnd)}
                  </span>
                  {selectedRequests.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => onRemoveRequest(req.request_id)}
                      className="rounded p-1 text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] hover:text-red-600"
                      title="Bỏ đơn này khỏi đợt chi"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--color-border)] pt-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            disabled={submitting}
          >
            Hủy
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={submitting}
            disabled={submitting || selectedRequests.length === 0}
            onClick={() => void handleSubmit()}
            data-testid="salary-advance-confirm-create-batch-btn"
          >
            <Receipt className="h-4 w-4" aria-hidden="true" />
            {billItems.length > 0
              ? `Xác nhận chi gộp & Up ${billItems.length} bill (${selectedRequests.length} đơn)`
              : `Xác nhận chi gộp (${selectedRequests.length} đơn)`}
          </Button>
        </div>
      </div>
    </FormDialog>
  );
}

// =============================================================================
// 2. Disbursement Batches Manager Modal (Xem, Sửa đơn, Đổi bill, Hủy đợt, In bill gộp)
// =============================================================================
export function DisbursementBatchesManagerModal({
  open,
  onClose,
  focusBatchId = null,
  onSelectRequest,
  onBatchMutated,
  onZoomImage,
}: {
  open: boolean;
  onClose: () => void;
  focusBatchId?: string | null;
  onSelectRequest: (requestId: string) => void;
  onBatchMutated: () => void;
  onZoomImage: (src: string, alt: string, caption?: string) => void;
}) {
  const [batches, setBatches] = useState<SalaryAdvanceDisbursementBatch[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [expandedBatchId, setExpandedBatchId] = useState<string | null>(null);
  const [uploadingBillBatchId, setUploadingBillBatchId] = useState<
    string | null
  >(null);
  const [deletingBatchId, setDeletingBatchId] = useState<string | null>(null);
  const [confirmDeleteBatchId, setConfirmDeleteBatchId] = useState<
    string | null
  >(null);
  const [billCacheNonce, setBillCacheNonce] = useState<Record<string, string>>(
    {},
  );

  // Edit batch items / recipient / note state
  const [editingBatch, setEditingBatch] =
    useState<SalaryAdvanceDisbursementBatch | null>(null);
  const [editSelectedIds, setEditSelectedIds] = useState<string[]>([]);
  const [editRecipientName, setEditRecipientName] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editCandidateRequests, setEditCandidateRequests] = useState<
    SalaryAdvanceRequestSummary[]
  >([]);
  const [editCandidateSearch, setEditCandidateSearch] = useState("");
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  const billUploadInputRef = useRef<HTMLInputElement | null>(null);
  const pendingBillTargetBatchRef = useRef<string | null>(null);

  const loadBatches = useCallback(async (search: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const sp = new URLSearchParams();
      sp.set("limit", "50");
      if (search.trim()) {
        sp.set("search", search.trim());
      }
      const res = await fetch(
        `/api/salary-advance/disbursement-batches?${sp.toString()}`,
        { method: "GET", cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { batches?: SalaryAdvanceDisbursementBatch[] };
        code?: string;
      } | null;

      if (!res.ok || !json?.ok || !Array.isArray(json.data?.batches)) {
        setErrorMsg(
          salaryAdvanceErrorMessage(json?.code ?? "SALARY_ADVANCE_UNAVAILABLE"),
        );
        setLoading(false);
        return;
      }

      setBatches(json.data.batches);
      setLoading(false);
    } catch {
      setErrorMsg("Không thể tải danh sách đợt chi gộp.");
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    queueMicrotask(() => {
      setSuccessMsg(null);
      setEditingBatch(null);
      setConfirmDeleteBatchId(null);
      if (focusBatchId) {
        setExpandedBatchId(focusBatchId);
      }
      void loadBatches("");
    });
  }, [open, focusBatchId, loadBatches]);

  const handleOpenEditBatch = async (batch: SalaryAdvanceDisbursementBatch) => {
    setEditingBatch(batch);
    setEditSelectedIds(batch.items.map((item) => item.request_id));
    setEditRecipientName(batch.recipient_display_name);
    setEditNote(batch.note ?? "");
    setEditCandidateSearch("");
    setErrorMsg(null);
    setSuccessMsg(null);
    setLoadingCandidates(true);

    try {
      // Load eligible APPROVED unbatched requests so accountant can add missed requests
      const res = await fetch(
        "/api/salary-advance/requests?queue=ACCOUNTANT&request_state=APPROVED&page_size=100",
        { method: "GET", cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { requests?: SalaryAdvanceRequestSummary[] };
      } | null;
      if (res.ok && json?.ok && Array.isArray(json.data?.requests)) {
        const currentIds = new Set(batch.items.map((i) => i.request_id));
        const available = json.data.requests.filter(
          (r) =>
            r.can_add_to_disbursement_batch === true &&
            !r.disbursed_at &&
            !currentIds.has(r.request_id),
        );
        setEditCandidateRequests(available);
      } else {
        setEditCandidateRequests([]);
      }
    } catch {
      setEditCandidateRequests([]);
    } finally {
      setLoadingCandidates(false);
    }
  };

  const handleSaveBatchEdit = async () => {
    if (!editingBatch) return;
    if (editSelectedIds.length === 0) {
      setErrorMsg(
        "Đợt chi gộp phải có ít nhất 1 đơn. Nếu muốn gỡ hết, hãy dùng nút «Hủy đợt».",
      );
      return;
    }
    setSavingEdit(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/salary-advance/disbursement-batches/${encodeURIComponent(editingBatch.batch_id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            request_ids: editSelectedIds,
            recipient_display_name: editRecipientName.trim() || null,
            note: editNote.trim() || null,
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { batch?: SalaryAdvanceDisbursementBatch };
        code?: string;
      } | null;

      if (!res.ok || !json?.ok || !json.data?.batch) {
        setErrorMsg(
          salaryAdvanceErrorMessage(json?.code ?? "SALARY_ADVANCE_UNAVAILABLE"),
        );
        setSavingEdit(false);
        return;
      }

      const updated = json.data.batch;
      setBatches((prev) =>
        prev.map((b) => (b.batch_id === updated.batch_id ? updated : b)),
      );
      setEditingBatch(null);
      setExpandedBatchId(updated.batch_id);
      setSuccessMsg(
        `Đã cập nhật đợt ${updated.batch_code}: ${updated.request_count} đơn · Tổng ${formatVndAmount(updated.total_amount_vnd)}.`,
      );
      onBatchMutated();
      setSavingEdit(false);
    } catch {
      setErrorMsg("Không thể lưu thay đổi đợt chi gộp.");
      setSavingEdit(false);
    }
  };

  const handleTriggerBillUpload = (batchId: string) => {
    pendingBillTargetBatchRef.current = batchId;
    if (billUploadInputRef.current) {
      billUploadInputRef.current.value = "";
      billUploadInputRef.current.click();
    }
  };

  const handleBillUploadChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const picked = Array.from(event.target.files ?? []);
    const targetBatchId = pendingBillTargetBatchRef.current;
    event.target.value = "";
    if (picked.length === 0 || !targetBatchId) return;

    const targetBatch = batches.find((b) => b.batch_id === targetBatchId);
    const existingCount =
      targetBatch?.bill_count ??
      targetBatch?.bills?.length ??
      (targetBatch?.has_bill ? 1 : 0);
    if (existingCount + picked.length > MAX_BATCH_BILLS) {
      setErrorMsg(
        `Mỗi đợt chi gộp tối đa ${MAX_BATCH_BILLS} ảnh bill (đã có ${existingCount} ảnh).`,
      );
      return;
    }

    for (const file of picked) {
      if (!ACCEPTED_BILL_MIMES.has((file.type || "").toLowerCase())) {
        setErrorMsg("Chỉ hỗ trợ ảnh bill định dạng JPEG hoặc PNG.");
        return;
      }
      if (file.size < 1 || file.size > MAX_BILL_BYTES) {
        setErrorMsg("Mỗi ảnh bill không được vượt quá 10MB.");
        return;
      }
    }

    setUploadingBillBatchId(targetBatchId);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const formData = new FormData();
      for (const file of picked) {
        formData.append("bills", file);
      }
      const res = await fetch(
        `/api/salary-advance/disbursement-batches/${encodeURIComponent(targetBatchId)}/bill`,
        {
          method: "POST",
          body: formData,
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { batch?: SalaryAdvanceDisbursementBatch };
        code?: string;
      } | null;

      if (!res.ok || !json?.ok || !json.data?.batch) {
        setErrorMsg(
          salaryAdvanceErrorMessage(json?.code ?? "SALARY_ADVANCE_UNAVAILABLE"),
        );
        setUploadingBillBatchId(null);
        return;
      }

      const updated = json.data.batch;
      setBatches((prev) =>
        prev.map((b) => (b.batch_id === updated.batch_id ? updated : b)),
      );
      setBillCacheNonce((prev) => ({
        ...prev,
        [updated.batch_id]: String(Date.now()),
      }));
      setSuccessMsg(
        `Đã tải thêm ${picked.length} ảnh bill cho đợt ${updated.batch_code} (tổng ${updated.bill_count ?? updated.bills?.length ?? 1} ảnh).`,
      );
      onBatchMutated();
      setUploadingBillBatchId(null);
    } catch {
      setErrorMsg("Không thể tải ảnh bill chuyển tiền lên máy chủ.");
      setUploadingBillBatchId(null);
    }
  };

  const handleDeleteBatch = async (batch: SalaryAdvanceDisbursementBatch) => {
    setDeletingBatchId(batch.batch_id);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(
        `/api/salary-advance/disbursement-batches/${encodeURIComponent(batch.batch_id)}`,
        { method: "DELETE" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { deleted_batch_code?: string; unlinked_request_count?: number };
        code?: string;
      } | null;

      if (!res.ok || !json?.ok) {
        setErrorMsg(
          salaryAdvanceErrorMessage(json?.code ?? "SALARY_ADVANCE_UNAVAILABLE"),
        );
        setDeletingBatchId(null);
        return;
      }

      setBatches((prev) => prev.filter((b) => b.batch_id !== batch.batch_id));
      setConfirmDeleteBatchId(null);
      setSuccessMsg(
        `Đã hủy đợt ${batch.batch_code} và gỡ liên kết ${json.data?.unlinked_request_count ?? batch.request_count} đơn để chọn lại đúng bill.`,
      );
      onBatchMutated();
      setDeletingBatchId(null);
    } catch {
      setErrorMsg("Không thể hủy đợt chi gộp.");
      setDeletingBatchId(null);
    }
  };

  const filteredCandidates = useMemo(() => {
    const q = editCandidateSearch.trim().toLowerCase();
    if (!q) return editCandidateRequests;
    return editCandidateRequests.filter((r) => {
      const hay = [
        r.worker_display_name,
        r.worker_employee_code,
        r.project_display_name,
        r.created_by_display_name,
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [editCandidateRequests, editCandidateSearch]);

  const editPreviewTotalVnd = useMemo(() => {
    if (!editingBatch) return "0";
    const amountById = new Map<string, string>();
    for (const item of editingBatch.items) {
      amountById.set(item.request_id, item.amount_vnd);
    }
    for (const cand of editCandidateRequests) {
      amountById.set(cand.request_id, cand.requested_amount_vnd);
    }
    return sumBigIntAmounts(
      editSelectedIds.map((id) => amountById.get(id) ?? "0"),
    );
  }, [editingBatch, editCandidateRequests, editSelectedIds]);

  return (
    <FormDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      title={
        editingBatch
          ? `Chỉnh sửa đợt chi gộp ${editingBatch.batch_code}`
          : "Quản lý đợt chi gộp & Bill chuyển tiền"
      }
      description={
        editingBatch
          ? "Gỡ bớt đơn chọn nhầm hoặc tích thêm đơn đã duyệt bị sót; tổng tiền sẽ tự động tính lại."
          : "Theo dõi đối chiếu 1 bill chuyển tiền chung ↔ nhiều đơn ứng lương NLĐ, sửa đơn chọn sai và in phiếu chi gộp."
      }
      contentClassName="sm:w-[min(58rem,calc(100vw-2rem))]"
      dataTestId="salary-advance-batches-manager-modal"
    >
      <input
        ref={billUploadInputRef}
        type="file"
        multiple
        accept="image/jpeg,image/png"
        onChange={(e) => void handleBillUploadChange(e)}
        className="hidden"
        data-testid="salary-advance-replace-batch-bill-input"
      />

      <div className="space-y-3">
        {errorMsg ? (
          <StatusBanner
            tone="error"
            title="Có lỗi xảy ra"
            onDismiss={() => setErrorMsg(null)}
          >
            {errorMsg}
          </StatusBanner>
        ) : null}

        {successMsg ? (
          <StatusBanner
            tone="success"
            title="Thành công"
            onDismiss={() => setSuccessMsg(null)}
          >
            {successMsg}
          </StatusBanner>
        ) : null}

        {editingBatch ? (
          /* ================= EDIT BATCH MODE ================= */
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-xs font-semibold text-[var(--color-text-primary)]">
                  Người nhận tiền gộp (QLDA)
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={editRecipientName}
                  onChange={(e) => setEditRecipientName(e.target.value)}
                  className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs font-semibold text-[var(--color-text-primary)]">
                  Ghi chú / Mã giao dịch (FT)
                </label>
                <input
                  type="text"
                  maxLength={1000}
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  placeholder="Ghi chú chuyển khoản..."
                  className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm"
                />
              </div>
            </div>

            {/* Current items in batch (toggle to remove mistaken items) */}
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-[var(--color-text-primary)]">
                Các đơn hiện đang thuộc đợt {editingBatch.batch_code} (bỏ tích để gỡ đơn chọn nhầm)
              </p>
              <div className="max-h-48 overflow-y-auto rounded-lg border border-[var(--color-border)] divide-y divide-[var(--color-border)]">
                {editingBatch.items.map((item) => {
                  const checked = editSelectedIds.includes(item.request_id);
                  return (
                    <label
                      key={item.request_id}
                      className={`flex items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer ${
                        checked
                          ? "bg-[var(--color-surface)]"
                          : "bg-red-50/60 dark:bg-red-950/20 line-through opacity-75"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            setEditSelectedIds((prev) =>
                              prev.includes(item.request_id)
                                ? prev.filter((id) => id !== item.request_id)
                                : [...prev, item.request_id],
                            );
                          }}
                          className="h-4 w-4 rounded border-[var(--color-border)] accent-[var(--color-primary)]"
                        />
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-[var(--color-text-primary)]">
                            {item.worker_display_name}{" "}
                            <span className="font-mono font-normal text-[var(--color-text-secondary)]">
                              ({item.worker_employee_code})
                            </span>
                          </p>
                          <p className="truncate text-[11px] text-[var(--color-text-secondary)]">
                            {item.project_display_name} · QLDA:{" "}
                            {resolveSalaryAdvanceActorDisplayName(
                              item.created_by_display_name,
                            )}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono font-bold tabular-nums text-[var(--color-primary)]">
                        {formatVndAmount(item.amount_vnd)}
                      </span>
                    </label>
                  );
                })}
              </div>
              <p className="text-[11px] text-[var(--color-text-secondary)]">
                Lưu ý: Đơn bị gỡ khỏi đợt (nếu chưa có ảnh minh chứng) sẽ tự động hoàn về trạng thái <strong>Chờ chi tiền</strong> để bạn gom vào đúng bill khác.
              </p>
            </div>

            {/* Add missed eligible APPROVED requests */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-[var(--color-text-primary)]">
                  Thêm đơn đã duyệt chưa gom bill ({filteredCandidates.length} đơn khả dụng)
                </p>
                <div className="relative w-full sm:w-64">
                  <Search className="h-3.5 w-3.5 text-[var(--color-text-secondary)] absolute left-2.5 top-2.5" />
                  <input
                    type="search"
                    value={editCandidateSearch}
                    onChange={(e) => setEditCandidateSearch(e.target.value)}
                    placeholder="Lọc theo tên NLĐ, dự án, QLDA..."
                    className="h-8 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] pl-8 pr-2.5 text-xs"
                  />
                </div>
              </div>
              <div className="max-h-48 overflow-y-auto rounded-lg border border-[var(--color-border)] divide-y divide-[var(--color-border)]">
                {loadingCandidates ? (
                  <p className="p-3 text-xs text-[var(--color-text-secondary)]">
                    Đang tải các đơn đã duyệt chưa gom bill...
                  </p>
                ) : filteredCandidates.length === 0 ? (
                  <p className="p-3 text-xs text-[var(--color-text-secondary)]">
                    Không có thêm đơn đã duyệt nào chưa thuộc đợt chi gộp.
                  </p>
                ) : (
                  filteredCandidates.map((cand) => {
                    const checked = editSelectedIds.includes(cand.request_id);
                    return (
                      <label
                        key={cand.request_id}
                        className={`flex items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer ${
                          checked
                            ? "bg-[var(--color-primary)]/5"
                            : "bg-[var(--color-surface)] hover:bg-[var(--color-surface-subtle)]"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              setEditSelectedIds((prev) =>
                                prev.includes(cand.request_id)
                                  ? prev.filter((id) => id !== cand.request_id)
                                  : [...prev, cand.request_id],
                              );
                            }}
                            className="h-4 w-4 rounded border-[var(--color-border)] accent-[var(--color-primary)]"
                          />
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-[var(--color-text-primary)]">
                              <Plus className="inline h-3 w-3 mr-0.5 text-[var(--color-primary)]" />
                              {cand.worker_display_name}{" "}
                              <span className="font-mono font-normal text-[var(--color-text-secondary)]">
                                ({cand.worker_employee_code})
                              </span>
                            </p>
                            <p className="truncate text-[11px] text-[var(--color-text-secondary)]">
                              {cand.project_display_name} · QLDA:{" "}
                              {resolveSalaryAdvanceActorDisplayName(
                                cand.created_by_display_name,
                              )}{" "}
                              · {formatDateTimeVi(cand.created_at)}
                            </p>
                          </div>
                        </div>
                        <span className="shrink-0 font-mono font-bold tabular-nums text-[var(--color-primary)]">
                          {formatVndAmount(cand.requested_amount_vnd)}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        ) : (
          /* ================= LIST BATCHES MODE ================= */
          <>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="h-4 w-4 text-[var(--color-text-secondary)] absolute left-3 top-2.5" />
                <input
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void loadBatches(searchInput);
                    }
                  }}
                  placeholder="Tìm mã đợt (CHI-...), tên QLDA, NLĐ, dự án, mã FT..."
                  className="h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] pl-9 pr-3 text-sm"
                  data-testid="salary-advance-batches-search-input"
                />
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void loadBatches(searchInput)}
                loading={loading}
              >
                Tìm kiếm
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSearchInput("");
                  void loadBatches("");
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Làm mới
              </Button>
            </div>

            {loading ? (
              <div className="py-10 text-center text-sm text-[var(--color-text-secondary)]">
                Đang tải danh sách đợt chi gộp...
              </div>
            ) : batches.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--color-border)] py-10 px-4 text-center space-y-1.5">
                <Layers className="h-7 w-7 mx-auto text-[var(--color-text-secondary)]/60" />
                <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                  Chưa có đợt chi gộp nào
                </p>
                <p className="text-xs text-[var(--color-text-secondary)]">
                  Tích chọn nhiều đơn «Đã chấp thuận» ở cột trái rồi bấm «Gom chi &amp; Up bill» để tạo đợt chi gộp.
                </p>
              </div>
            ) : (
              <div className="max-h-[60vh] overflow-y-auto space-y-2.5 pr-1">
                {batches.map((batch) => {
                  const isExpanded = expandedBatchId === batch.batch_id;
                  const billUrl = buildDisbursementBatchBillUrl(
                    batch.batch_id,
                    billCacheNonce[batch.batch_id] ?? batch.bill_uploaded_at,
                  );
                  const isUploadingThis =
                    uploadingBillBatchId === batch.batch_id;
                  const isDeletingThis = deletingBatchId === batch.batch_id;
                  const isConfirmingDelete =
                    confirmDeleteBatchId === batch.batch_id;

                  return (
                    <div
                      key={batch.batch_id}
                      data-testid={`salary-advance-batch-card-${batch.batch_id}`}
                      className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] overflow-hidden"
                    >
                      <div className="p-3.5 flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-[var(--color-primary)]/10 text-[var(--color-primary)]">
                              {batch.batch_code}
                            </span>
                            <StatusBadge tone="info">
                              {batch.request_count} đơn
                            </StatusBadge>
                            {batch.has_bill ? (
                              <StatusBadge tone="success">
                                <CheckCircle2 className="h-3 w-3 mr-0.5 inline" />
                                Đã có{" "}
                                {batch.bill_count ??
                                  batch.bills?.length ??
                                  1}{" "}
                                ảnh bill
                              </StatusBadge>
                            ) : (
                              <StatusBadge tone="warning">
                                Chưa up bill
                              </StatusBadge>
                            )}
                          </div>

                          <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                            Chi cho: {batch.recipient_display_name}
                          </p>
                          <p className="text-xs text-[var(--color-text-secondary)]">
                            Người chi:{" "}
                            {resolveSalaryAdvanceActorDisplayName(
                              batch.disbursed_by_display_name,
                            )}{" "}
                            · Lúc: {formatDateTimeVi(batch.disbursed_at)}
                            {batch.note ? ` · Ghi chú: ${batch.note}` : ""}
                          </p>
                        </div>

                        <div className="text-right shrink-0 space-y-1.5">
                          <p className="font-mono text-base font-bold tabular-nums text-[var(--color-primary)]">
                            {formatVndAmount(batch.total_amount_vnd)}
                          </p>
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {batch.has_bill ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() =>
                                  onZoomImage(
                                    billUrl,
                                    `Bill chuyển tiền ${batch.batch_code}`,
                                    `${batch.batch_code} · Chi cho ${batch.recipient_display_name} · ${formatVndAmount(batch.total_amount_vnd)}`,
                                  )
                                }
                                data-testid={`salary-advance-batch-view-bill-${batch.batch_id}`}
                              >
                                <Receipt className="h-3.5 w-3.5" />
                                Xem bill
                              </Button>
                            ) : null}

                            <a
                              href={buildDisbursementBatchPrintUrl(
                                batch.batch_id,
                              )}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-subtle)]"
                              data-testid={`salary-advance-batch-print-link-${batch.batch_id}`}
                            >
                              <Printer className="h-3.5 w-3.5" />
                              In bill gộp
                            </a>

                            {batch.can_manage ? (
                              <>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  loading={isUploadingThis}
                                  disabled={
                                    isUploadingThis ||
                                    (batch.bill_count ??
                                      batch.bills?.length ??
                                      (batch.has_bill ? 1 : 0)) >=
                                      MAX_BATCH_BILLS
                                  }
                                  onClick={() =>
                                    handleTriggerBillUpload(batch.batch_id)
                                  }
                                  data-testid={`salary-advance-batch-upload-bill-${batch.batch_id}`}
                                >
                                  <Upload className="h-3.5 w-3.5" />
                                  {batch.has_bill ? "Thêm bill" : "Up bill"}
                                </Button>

                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() =>
                                    void handleOpenEditBatch(batch)
                                  }
                                  data-testid={`salary-advance-batch-edit-btn-${batch.batch_id}`}
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                  Sửa đơn
                                </Button>

                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() =>
                                    setConfirmDeleteBatchId(
                                      isConfirmingDelete
                                        ? null
                                        : batch.batch_id,
                                    )
                                  }
                                  className="text-red-600 hover:text-red-700"
                                  data-testid={`salary-advance-batch-delete-btn-${batch.batch_id}`}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                  Hủy đợt
                                </Button>
                              </>
                            ) : null}

                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                setExpandedBatchId(
                                  isExpanded ? null : batch.batch_id,
                                )
                              }
                            >
                              {isExpanded ? (
                                <>
                                  Thu gọn <ChevronUp className="h-3.5 w-3.5" />
                                </>
                              ) : (
                                <>
                                  {batch.items.length} đơn{" "}
                                  <ChevronDown className="h-3.5 w-3.5" />
                                </>
                              )}
                            </Button>
                          </div>
                        </div>
                      </div>

                      {batch.has_bill ? (
                        <div className="px-3.5 pb-3 flex flex-wrap items-center gap-2">
                          {(batch.bills && batch.bills.length > 0
                            ? batch.bills
                            : [
                                {
                                  bill_id: "",
                                  uploaded_at: batch.bill_uploaded_at ?? "",
                                  uploaded_by_display_name:
                                    batch.bill_uploaded_by_display_name ?? "",
                                },
                              ]
                          ).map((billEntry, idx) => {
                            const thumbUrl = buildDisbursementBatchBillUrl(
                              batch.batch_id,
                              billCacheNonce[batch.batch_id] ??
                                billEntry.uploaded_at ??
                                batch.bill_uploaded_at,
                              billEntry.bill_id || null,
                            );
                            return (
                              <button
                                key={billEntry.bill_id || `legacy-${idx}`}
                                type="button"
                                onClick={() =>
                                  onZoomImage(
                                    thumbUrl,
                                    `Bill chuyển tiền ${batch.batch_code} #${idx + 1}`,
                                    `${batch.batch_code} · Ảnh #${idx + 1} · Chi cho ${batch.recipient_display_name} · ${formatVndAmount(batch.total_amount_vnd)}`,
                                  )
                                }
                                title="Bấm để phóng to ảnh bill"
                                className="group relative h-16 w-16 overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] hover:border-[var(--color-primary)]"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={thumbUrl}
                                  alt={`Bill ${batch.batch_code} #${idx + 1}`}
                                  className="h-full w-full object-cover"
                                />
                                <span className="absolute bottom-0.5 right-0.5 rounded bg-black/75 px-1 text-[10px] font-semibold text-white">
                                  #{idx + 1}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : null}

                      {isConfirmingDelete ? (
                        <div className="px-3.5 py-2.5 border-t border-red-200 bg-red-50/70 dark:bg-red-950/30 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="text-red-800 dark:text-red-200">
                            Xác nhận hủy đợt <strong>{batch.batch_code}</strong>? Các đơn trong đợt sẽ được tách ra để bạn gom lại đúng bill.
                          </span>
                          <div className="flex items-center gap-2">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setConfirmDeleteBatchId(null)}
                              disabled={isDeletingThis}
                            >
                              Thôi
                            </Button>
                            <Button
                              variant="danger"
                              size="sm"
                              loading={isDeletingThis}
                              onClick={() => void handleDeleteBatch(batch)}
                              data-testid={`salary-advance-batch-confirm-delete-${batch.batch_id}`}
                            >
                              Xác nhận hủy đợt
                            </Button>
                          </div>
                        </div>
                      ) : null}

                      {isExpanded ? (
                        <div className="border-t border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3.5 py-2.5 space-y-2">
                          <div className="overflow-x-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]">
                            <table className="w-full text-xs">
                              <thead>
                                <tr className="border-b border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-left text-[11px] text-[var(--color-text-secondary)]">
                                  <th className="px-2.5 py-1.5 font-medium">#</th>
                                  <th className="px-2.5 py-1.5 font-medium">
                                    Người lao động
                                  </th>
                                  <th className="px-2.5 py-1.5 font-medium">
                                    Dự án
                                  </th>
                                  <th className="px-2.5 py-1.5 font-medium">
                                    QLDA đề nghị
                                  </th>
                                  <th className="px-2.5 py-1.5 font-medium">
                                    Hình thức
                                  </th>
                                  <th className="px-2.5 py-1.5 font-medium text-right">
                                    Số tiền
                                  </th>
                                  <th className="px-2.5 py-1.5 font-medium text-right">
                                    Mở
                                  </th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[var(--color-border)]">
                                {batch.items.map((item, idx) => (
                                  <tr
                                    key={item.request_id}
                                    className="hover:bg-[var(--color-surface-subtle)]"
                                  >
                                    <td className="px-2.5 py-1.5 font-mono text-[11px] text-[var(--color-text-secondary)]">
                                      {idx + 1}
                                    </td>
                                    <td className="px-2.5 py-1.5">
                                      <span className="font-semibold text-[var(--color-text-primary)]">
                                        {item.worker_display_name}
                                      </span>{" "}
                                      <span className="font-mono text-[11px] text-[var(--color-text-secondary)]">
                                        ({item.worker_employee_code})
                                      </span>
                                    </td>
                                    <td className="px-2.5 py-1.5 text-[var(--color-text-secondary)]">
                                      {item.project_display_name}
                                    </td>
                                    <td className="px-2.5 py-1.5 text-[var(--color-text-secondary)]">
                                      {resolveSalaryAdvanceActorDisplayName(
                                        item.created_by_display_name,
                                      )}
                                    </td>
                                    <td className="px-2.5 py-1.5">
                                      {
                                        getPaymentMethodMeta(
                                          item.payment_method,
                                        ).shortLabel
                                      }
                                    </td>
                                    <td className="px-2.5 py-1.5 text-right font-mono font-bold tabular-nums text-[var(--color-primary)]">
                                      {formatVndAmount(item.amount_vnd)}
                                    </td>
                                    <td className="px-2.5 py-1.5 text-right">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          onSelectRequest(item.request_id);
                                          onClose();
                                        }}
                                        className="inline-flex items-center gap-1 text-[var(--color-primary)] hover:underline font-medium"
                                      >
                                        Xem
                                        <ExternalLink className="h-3 w-3" />
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        <div className="border-t border-[var(--color-border)] pt-3">
          {editingBatch ? (
            <div className="flex flex-wrap items-center justify-between gap-2 w-full">
              <div className="text-xs text-[var(--color-text-secondary)]">
                Đã chọn <strong>{editSelectedIds.length}</strong> đơn · Tổng mới:{" "}
                <strong className="font-mono text-[var(--color-primary)]">
                  {formatVndAmount(editPreviewTotalVnd)}
                </strong>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setEditingBatch(null)}
                  disabled={savingEdit}
                >
                  Quay lại danh sách
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  loading={savingEdit}
                  disabled={savingEdit || editSelectedIds.length === 0}
                  onClick={() => void handleSaveBatchEdit()}
                  data-testid="salary-advance-save-batch-edit-btn"
                >
                  Lưu thay đổi đợt chi ({editSelectedIds.length} đơn)
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex justify-end">
              <Button variant="secondary" size="sm" onClick={onClose}>
                Đóng
              </Button>
            </div>
          )}
        </div>
      </div>
    </FormDialog>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  MessageSquare,
  Paperclip,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";

import {
  projectApprovalRequestDetailResult,
  type ApprovalRequestDetailResult,
  type ApprovalRequestRecord,
  type ApprovalTaskAction,
} from "@/lib/approvals/contract";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import { formatVnDateTime } from "@/lib/vn-date-format";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  AI_PRECHECK_VERDICT_META,
  APPROVAL_NODE_TYPE_LABELS,
  APPROVAL_REQUEST_STATUS_LABELS,
  computeSettlementDelta,
  extractAiPrecheckCardData,
  extractDynamicBlueprintSteps,
  formatApprovalAmountVnd,
  isWorkdayReconTemplate,
  resolveApprovalSourceLabel,
  resolveApprovalStatusTone,
  type WorkdayReconDetailPayload,
} from "./approval-hub-ui-model";
import { ApprovalReconComparisonSection } from "./approval-recon-comparison-section";
import styles from "./approval-hub.module.css";

function newUuidKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const hex = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, "0");
  return `${hex().slice(0, 8)}-${hex().slice(0, 4)}-4${hex().slice(0, 3)}-a${hex().slice(0, 3)}-${hex()}${hex().slice(0, 4)}`;
}

export function ApprovalDynamicDetailDrawer({
  requestId,
  open,
  onOpenChange,
  initialDetail = null,
  initialReconData = null,
  onMutated,
  onEditRequest,
  onOpenRelatedRequest,
}: {
  requestId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialDetail?: ApprovalRequestDetailResult | null;
  initialReconData?: WorkdayReconDetailPayload | null;
  onMutated: () => void;
  onEditRequest: (request: ApprovalRequestRecord) => void;
  onOpenRelatedRequest?: (relatedRequestId: string) => void;
}) {
  const branding = useOrgBranding();
  const notify = useNotify();
  const [detail, setDetail] = useState<ApprovalRequestDetailResult | null>(initialDetail);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reconData, setReconData] = useState<WorkdayReconDetailPayload | null>(
    initialReconData,
  );
  const [reconLoading, setReconLoading] = useState<boolean>(false);
  const [reconError, setReconError] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [decisionNote, setDecisionNote] = useState<string>("");
  const [disbursedAmount, setDisbursedAmount] = useState<string>("");
  const [disbursementMethod, setDisbursementMethod] = useState<string>("CHUYEN_KHOAN");
  const [disbursementReference, setDisbursementReference] = useState<string>("");
  const [earlyCloseOnDisburse, setEarlyCloseOnDisburse] = useState<boolean>(false);
  const [settledAmount, setSettledAmount] = useState<string>("");
  const [commentText, setCommentText] = useState<string>("");
  const [aiBusy, setAiBusy] = useState<boolean>(false);
  const [aiFeedback, setAiFeedback] = useState<{
    tone: "info" | "warning" | "error";
    text: string;
  } | null>(null);
  const [copiedPartnerDraft, setCopiedPartnerDraft] = useState<boolean>(false);
  const seqRef = useRef(0);

  const syncFormDefaults = useCallback((next: ApprovalRequestDetailResult) => {
    setDisbursedAmount(
      next.request.disbursed_amount_vnd ??
        String(Math.round(Number(next.request.amount_vnd || 0))),
    );
    setSettledAmount(
      next.request.settled_amount_vnd ??
        next.request.disbursed_amount_vnd ??
        String(Math.round(Number(next.request.amount_vnd || 0))),
    );
    setEarlyCloseOnDisburse(Boolean(next.request.early_close_on_disburse));
    setDecisionNote("");
    setActionError(null);
  }, []);

  const loadReconItems = useCallback(async (targetId: string) => {
    setReconLoading(true);
    setReconError(null);
    try {
      const res = await fetch(
        `/api/approvals/requests/${encodeURIComponent(targetId)}/recon-items`,
        { method: "GET", credentials: "same-origin", cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: WorkdayReconDetailPayload;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setReconError(json?.message ?? "Không tải được chứng từ đối chiếu 2 cột.");
        return;
      }
      setReconData(json.data);
    } catch {
      setReconError("Mất kết nối khi tải dữ liệu đối chiếu 2 cột.");
    } finally {
      setReconLoading(false);
    }
  }, []);

  const loadDetail = useCallback(
    async (targetId: string) => {
      const seq = ++seqRef.current;
      setLoading(true);
      setLoadError(null);
      try {
        const res = await fetch(
          `/api/approvals/requests/${encodeURIComponent(targetId)}`,
          { method: "GET", credentials: "same-origin", cache: "no-store" },
        );
        if (seq !== seqRef.current) return;
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: unknown;
          message?: string;
        } | null;
        if (!res.ok || !json?.ok) {
          setLoadError(json?.message ?? "Không thể tải chi tiết phiếu phê duyệt.");
          return;
        }
        const projected = projectApprovalRequestDetailResult(json.data);
        if (!projected) {
          setLoadError("Dữ liệu chi tiết phiếu không hợp lệ.");
          return;
        }
        setDetail(projected);
        syncFormDefaults(projected);
        if (isWorkdayReconTemplate(projected.request.template_code)) {
          void loadReconItems(targetId);
        } else {
          setReconData(null);
        }
      } catch {
        if (seq === seqRef.current) {
          setLoadError("Mất kết nối khi tải chi tiết phiếu.");
        }
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [syncFormDefaults, loadReconItems],
  );

  useEffect(() => {
    if (!open || !requestId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      if (initialDetail && initialDetail.request.request_id === requestId) {
        setDetail(initialDetail);
        syncFormDefaults(initialDetail);
        return;
      }
      void loadDetail(requestId);
    });
    return () => {
      cancelled = true;
    };
  }, [open, requestId, initialDetail, loadDetail, syncFormDefaults]);

  const stepperNodes = useMemo(
    () =>
      detail ? extractDynamicBlueprintSteps(detail.request, detail.tasks) : [],
    [detail],
  );

  const settlementPreview = useMemo(() => {
    if (!detail) return null;
    const baseDisbursed =
      detail.request.disbursed_amount_vnd ?? detail.request.amount_vnd;
    return computeSettlementDelta(baseDisbursed, settledAmount);
  }, [detail, settledAmount]);

  const handleTaskDecision = async (action: ApprovalTaskAction) => {
    if (!detail?.my_pending_task || busy) return;
    const cleanNote = decisionNote.trim();
    if ((action === "REJECT" || action === "REQUEST_CHANGES") && !cleanNote) {
      setActionError("Vui lòng nhập ghi chú/lý do trước khi từ chối hoặc yêu cầu sửa.");
      return;
    }

    const payload: Record<string, unknown> = {};
    if (action === "DISBURSE") {
      const amt = Number(disbursedAmount);
      if (!Number.isFinite(amt) || amt < 0) {
        setActionError("Số tiền thực chi không hợp lệ.");
        return;
      }
      payload.disbursed_amount_vnd = Math.round(amt);
      if (disbursementMethod.trim()) {
        payload.disbursement_method = disbursementMethod.trim();
      }
      if (disbursementReference.trim()) {
        payload.disbursement_reference = disbursementReference.trim();
      }
      payload.early_close_on_disburse = earlyCloseOnDisburse;
    } else if (action === "SUBMIT_EVIDENCE") {
      const amt = Number(settledAmount);
      if (!Number.isFinite(amt) || amt < 0) {
        setActionError("Số tiền thực chi quyết toán không hợp lệ.");
        return;
      }
      payload.settled_amount_vnd = Math.round(amt);
    }

    setBusy(true);
    setActionError(null);
    try {
      const res = await fetch(
        `/api/approvals/requests/${encodeURIComponent(detail.request.request_id)}/tasks/${encodeURIComponent(detail.my_pending_task.task_id)}/decision`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            expected_version: detail.request.version,
            action,
            note: cleanNote || null,
            idempotency_key: newUuidKey(),
            payload,
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        data?: { child_supplement_request_id?: string | null };
      } | null;
      if (!res.ok || !json?.ok) {
        const msg = json?.message ?? "Không thể thực hiện thao tác trên bước này.";
        setActionError(msg);
        notify.error({ title: "Thao tác thất bại", description: msg });
        return;
      }
      const supplementId = json.data?.child_supplement_request_id;
      notify.success({
        title: supplementId
          ? "Đã hoàn tất quyết toán & tự động sinh phiếu chi bù qua BoD"
          : `Đã xử lý bước · ${detail.request.request_code}`,
      });
      await loadDetail(detail.request.request_id);
      onMutated();
    } catch {
      setActionError("Mất kết nối máy chủ khi gửi quyết định.");
    } finally {
      setBusy(false);
    }
  };

  const handleRequestTransition = async (kind: "SUBMIT" | "WITHDRAW") => {
    if (!detail || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const endpoint =
        kind === "SUBMIT"
          ? `/api/approvals/requests/${encodeURIComponent(detail.request.request_id)}/submit`
          : `/api/approvals/requests/${encodeURIComponent(detail.request.request_id)}/withdraw`;
      const body =
        kind === "SUBMIT"
          ? { expected_version: detail.request.version, idempotency_key: newUuidKey() }
          : { expected_version: detail.request.version, note: decisionNote.trim() || null };
      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setActionError(json?.message ?? "Không thể chuyển trạng thái phiếu.");
        return;
      }
      notify.success({
        title: kind === "SUBMIT" ? "Đã gửi duyệt phiếu" : "Đã rút phiếu đề xuất",
      });
      await loadDetail(detail.request.request_id);
      onMutated();
    } catch {
      setActionError("Mất kết nối máy chủ.");
    } finally {
      setBusy(false);
    }
  };

  const handleAddComment = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!detail || busy) return;
    const clean = commentText.trim();
    if (!clean) return;
    setBusy(true);
    setActionError(null);
    try {
      const res = await fetch(
        `/api/approvals/requests/${encodeURIComponent(detail.request.request_id)}/comments`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ note: clean }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setActionError(json?.message ?? "Không thể gửi bình luận.");
        return;
      }
      setCommentText("");
      await loadDetail(detail.request.request_id);
    } catch {
      setActionError("Mất kết nối khi gửi bình luận.");
    } finally {
      setBusy(false);
    }
  };

  const handleUploadAttachment = async (file: File) => {
    if (!detail || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append(
        "attachment_kind",
        detail.my_pending_task?.node_type === "ACTION_DISBURSE"
          ? "UNC_RECEIPT"
          : detail.my_pending_task?.node_type === "ACTION_SUBMIT_EVIDENCE"
            ? "VAT_INVOICE"
            : "SUPPORTING_DOC",
      );
      if (detail.my_pending_task?.task_id) {
        fd.append("task_id", detail.my_pending_task.task_id);
      }
      const res = await fetch(
        `/api/approvals/requests/${encodeURIComponent(detail.request.request_id)}/attachments`,
        { method: "POST", credentials: "same-origin", body: fd },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setActionError(json?.message ?? "Tải tệp đính kèm thất bại.");
        return;
      }
      notify.success({ title: `Đã tải lên ${file.name}` });
      await loadDetail(detail.request.request_id);
    } catch {
      setActionError("Mất kết nối khi tải tệp.");
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAttachment = async (attachmentId: string) => {
    if (!detail || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const res = await fetch(
        `/api/approvals/requests/${encodeURIComponent(detail.request.request_id)}/attachments/${encodeURIComponent(attachmentId)}`,
        { method: "DELETE", credentials: "same-origin" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setActionError(json?.message ?? "Không thể xóa tệp đính kèm.");
        return;
      }
      await loadDetail(detail.request.request_id);
    } catch {
      setActionError("Mất kết nối khi xóa tệp.");
    } finally {
      setBusy(false);
    }
  };

  const handleRetryAi = async () => {
    if (!detail || aiBusy) return;
    setAiBusy(true);
    setAiFeedback(null);
    try {
      const res = await fetch(
        `/api/approvals/requests/${encodeURIComponent(detail.request.request_id)}/retry-ai`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ idempotency_key: newUuidKey() }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { dispatched?: boolean; status?: string; message?: string };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setAiFeedback({
          tone: "warning",
          text:
            json?.message ??
            "Không gọi được dịch vụ AI lúc này; quy trình duyệt thủ công vẫn hoạt động bình thường.",
        });
        return;
      }
      setAiFeedback({
        tone: json.data?.dispatched === false ? "warning" : "info",
        text:
          json.data?.message ??
          "Đã gửi yêu cầu phân tích lại tới hrp-n8n. Kết quả sẽ tự cập nhật khi hoàn tất.",
      });
      await loadDetail(detail.request.request_id);
    } catch {
      setAiFeedback({
        tone: "warning",
        text: "Mất kết nối hoặc quá thời gian chờ AI; luồng phê duyệt của bạn không bị chặn.",
      });
    } finally {
      setAiBusy(false);
    }
  };

  const handleCopyPartnerDraft = async (draftText: string) => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(draftText);
      }
      setCopiedPartnerDraft(true);
      notify.success({ title: "Đã sao chép mẫu tin nhắn đối tác" });
    } catch {
      setAiFeedback({
        tone: "warning",
        text: "Trình duyệt chưa cấp quyền clipboard; vui lòng sao chép thủ công trong khung.",
      });
    }
  };

  const req = detail?.request ?? null;
  const aiPrecheck = useMemo(
    () => (detail ? extractAiPrecheckCardData(detail, reconData, branding) : null),
    [detail, reconData, branding],
  );
  const pendingTask = detail?.my_pending_task ?? null;
  const allowed = new Set(detail?.allowed_actions ?? []);
  const lineItems = Array.isArray(req?.form_data?.items)
    ? (req.form_data.items as Array<Record<string, unknown>>)
    : [];

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      closeDisabled={busy}
      dataTestId="approval-dynamic-detail-dialog"
      contentClassName="sm:w-[min(52rem,calc(100vw-2rem))]"
      title={req ? `${req.request_code} · ${req.title}` : "Chi tiết phiếu phê duyệt"}
      description={
        req
          ? `${resolveApprovalSourceLabel(req.template_code, branding)} · ${APPROVAL_REQUEST_STATUS_LABELS[req.status] ?? req.status}`
          : undefined
      }
    >
      {loading && !detail ? (
        <p className="py-6 text-center text-sm text-muted">Đang tải chi tiết phiếu...</p>
      ) : loadError ? (
        <StatusBanner tone="error" title="Không tải được chi tiết phiếu">
          <p className="text-xs">{loadError}</p>
        </StatusBanner>
      ) : detail && req ? (
        <div className={styles.drawerBody}>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="neutral">
              {resolveApprovalSourceLabel(req.template_code, branding)}
            </StatusBadge>
            <StatusBadge tone={resolveApprovalStatusTone(req.status)}>
              {APPROVAL_REQUEST_STATUS_LABELS[req.status] ?? req.status}
            </StatusBadge>
            <StatusBadge tone="primary">
              {formatApprovalAmountVnd(req.amount_vnd) ?? "0\u00A0₫"}
            </StatusBadge>
            {req.current_iteration > 1 ? (
              <StatusBadge tone="info">Vòng nộp #{req.current_iteration}</StatusBadge>
            ) : null}
          </div>

          {req.summary ? (
            <p className="whitespace-pre-line text-sm text-foreground">{req.summary}</p>
          ) : null}

          <div className={styles.drawerMetaGrid}>
            <div className={styles.metaPair}>
              <span className={styles.metaLabel}>Người đề xuất</span>
              <span className={styles.metaValue}>
                {req.requester_name || "—"}
                {req.requester_code ? ` (${req.requester_code})` : ""}
              </span>
            </div>
            <div className={styles.metaPair}>
              <span className={styles.metaLabel}>Dự án / Phòng ban</span>
              <span className={styles.metaValue}>
                {req.project_name || req.project_id || req.department_name || "—"}
              </span>
            </div>
            {req.disbursed_amount_vnd !== null ? (
              <div className={styles.metaPair}>
                <span className={styles.metaLabel}>Đã chi thực tế</span>
                <span className={styles.metaValue}>
                  {formatApprovalAmountVnd(req.disbursed_amount_vnd)}
                </span>
              </div>
            ) : null}
            {req.settled_amount_vnd !== null ? (
              <div className={styles.metaPair}>
                <span className={styles.metaLabel}>Quyết toán chứng từ</span>
                <span className={styles.metaValue}>
                  {formatApprovalAmountVnd(req.settled_amount_vnd)}
                </span>
              </div>
            ) : null}
            <div className={styles.metaPair}>
              <span className={styles.metaLabel}>Cập nhật lúc</span>
              <span className={styles.metaValue}>
                {formatVnDateTime(req.updated_at, "—")}
              </span>
            </div>
          </div>

          {req.parent_request_id ? (
            <StatusBanner tone="info" title="Phiếu chi bù từ quyết toán">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span>Phiếu này được sinh tự động do quyết toán vượt số tạm ứng đã chi.</span>
                {onOpenRelatedRequest ? (
                  <button
                    type="button"
                    className="font-semibold text-primary hover:underline"
                    onClick={() => onOpenRelatedRequest(req.parent_request_id!)}
                  >
                    Xem phiếu gốc →
                  </button>
                ) : null}
              </div>
            </StatusBanner>
          ) : null}

          {detail.child_requests.length > 0 ? (
            <div className="space-y-1.5 rounded-xl border border-border bg-surface-muted p-3">
              <p className="text-xs font-semibold text-[var(--navy)]">
                Phiếu chi bù liên quan ({detail.child_requests.length})
              </p>
              {detail.child_requests.map((child) => (
                <div
                  key={child.request_id}
                  className="flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <span>
                    <strong>{child.request_code}</strong> · {child.title} (
                    {formatApprovalAmountVnd(child.amount_vnd)})
                  </span>
                  {onOpenRelatedRequest ? (
                    <button
                      type="button"
                      className="font-semibold text-primary hover:underline"
                      onClick={() => onOpenRelatedRequest(child.request_id)}
                    >
                      Mở phiếu →
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          {lineItems.length > 0 ? (
            <div className="space-y-2 rounded-xl border border-border bg-surface p-3">
              <p className="text-xs font-semibold text-[var(--navy)]">
                Chi tiết hạng mục ({lineItems.length})
              </p>
              <div className="space-y-1">
                {lineItems.map((item, idx) => {
                  const qty = Number(item.qty ?? 1);
                  const unitPrice = Number(item.unit_price_vnd ?? 0);
                  return (
                    <div
                      key={idx}
                      className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 py-1 text-xs last:border-b-0"
                    >
                      <span className="font-medium text-foreground">
                        {String(item.title ?? `Hạng mục #${idx + 1}`)} × {qty}
                      </span>
                      <span className="font-semibold tabular-nums">
                        {formatApprovalAmountVnd(qty * unitPrice) ?? "—"}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {aiPrecheck ? (
            <section
              data-testid="approval-ai-precheck-card"
              className="space-y-2 rounded-xl border border-border bg-surface-muted p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
                  <StatusBadge tone={AI_PRECHECK_VERDICT_META[aiPrecheck.verdict].tone}>
                    {AI_PRECHECK_VERDICT_META[aiPrecheck.verdict].label}
                  </StatusBadge>
                  {aiPrecheck.analyzed_at ? (
                    <span className="text-[11px] text-muted">
                      Phân tích lúc {formatVnDateTime(aiPrecheck.analyzed_at, "")}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    loading={aiBusy}
                    data-testid="approval-retry-ai-btn"
                    onClick={() => void handleRetryAi()}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Gọi lại AI</span>
                  </Button>
                  {aiPrecheck.partner_message_draft ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-testid="approval-copy-partner-msg-btn"
                      onClick={() =>
                        void handleCopyPartnerDraft(aiPrecheck.partner_message_draft!)
                      }
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {copiedPartnerDraft
                          ? "Đã sao chép"
                          : "Sao chép mẫu tin nhắn đối tác"}
                      </span>
                    </Button>
                  ) : null}
                </div>
              </div>

              {aiPrecheck.summary ? (
                <p className="text-xs font-medium text-foreground">{aiPrecheck.summary}</p>
              ) : null}

              {aiPrecheck.findings.length > 0 ? (
                <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted">
                  {aiPrecheck.findings.map((finding, idx) => (
                    <li key={idx}>{finding}</li>
                  ))}
                </ul>
              ) : null}

              {aiPrecheck.partner_message_draft ? (
                <pre className="whitespace-pre-wrap rounded-lg border border-border/70 bg-surface p-2 font-sans text-[11px] text-muted">
                  {aiPrecheck.partner_message_draft}
                </pre>
              ) : null}

              {aiFeedback ? (
                <StatusBanner
                  tone={aiFeedback.tone === "error" ? "error" : aiFeedback.tone}
                >
                  <p className="text-xs">{aiFeedback.text}</p>
                </StatusBanner>
              ) : null}
            </section>
          ) : null}

          {isWorkdayReconTemplate(req.template_code) ? (
            <ApprovalReconComparisonSection
              requestId={req.request_id}
              requestStatus={req.status}
              reconData={reconData}
              loading={reconLoading}
              errorMsg={reconError}
              onMutated={() => {
                void loadDetail(req.request_id);
                onMutated();
              }}
            />
          ) : null}

          {/* Dynamic Node Stepper */}
          <section
            aria-label="Tiến trình phê duyệt theo Node"
            data-testid="approval-dynamic-stepper"
            className="space-y-2"
          >
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--navy)]">
              Lộ trình xử lý động ({stepperNodes.length} bước)
            </h3>
            <ol className="space-y-2">
              {stepperNodes.map((step) => {
                const allSkipped =
                  step.tasks.length > 0 &&
                  step.tasks.every((t) => t.status === "SKIPPED");
                const anyApproved = step.tasks.some(
                  (t) =>
                    t.status === "APPROVED" ||
                    t.status === "DISBURSED" ||
                    t.status === "COMPLETED",
                );
                const anyRejected = step.tasks.some((t) => t.status === "REJECTED");
                return (
                  <li
                    key={step.node_key}
                    data-testid={`approval-stepper-node-${step.node_key}`}
                    className={
                      step.isCurrent
                        ? "rounded-xl border border-primary bg-[var(--selected-bg)] p-3"
                        : "rounded-xl border border-border bg-surface p-3"
                    }
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-surface-muted text-xs font-bold text-[var(--navy)] tabular-nums">
                          {step.node_position}
                        </span>
                        <span className="text-sm font-semibold text-[var(--navy)]">
                          {step.title}
                        </span>
                        <StatusBadge tone="neutral">
                          {APPROVAL_NODE_TYPE_LABELS[
                            step.node_type as keyof typeof APPROVAL_NODE_TYPE_LABELS
                          ] ?? step.node_type}
                        </StatusBadge>
                        {step.requires_bod_role ? (
                          <StatusBadge tone="primary">BoD</StatusBadge>
                        ) : null}
                      </div>
                      <div>
                        {allSkipped ? (
                          <StatusBadge tone="neutral">SKIPPED</StatusBadge>
                        ) : anyRejected ? (
                          <StatusBadge tone="danger">Từ chối</StatusBadge>
                        ) : anyApproved ? (
                          <StatusBadge tone="success">Đã xong</StatusBadge>
                        ) : step.isCurrent ? (
                          <StatusBadge tone="warning" dot>
                            Đang chờ xử lý
                          </StatusBadge>
                        ) : (
                          <StatusBadge tone="neutral">Chờ tới lượt</StatusBadge>
                        )}
                      </div>
                    </div>

                    {step.tasks.length > 0 ? (
                      <div className="mt-2 space-y-1 border-t border-border/60 pt-2 text-xs">
                        {step.tasks.map((task) => (
                          <div
                            key={task.task_id}
                            className="flex flex-wrap items-center justify-between gap-2"
                          >
                            <span className="text-foreground">
                              {task.assignee_name || task.resolved_source_kind || "Hệ thống"}
                              {task.assignee_code ? ` (${task.assignee_code})` : ""}
                              {task.delegated_from_app_user_id ? " · Ủy quyền" : ""}
                            </span>
                            <span className="text-muted">
                              {task.status === "SKIPPED"
                                ? `Bỏ qua (${task.skip_reason ?? "SKIPPED"})`
                                : task.decided_at
                                  ? `${task.status} · ${formatVnDateTime(task.decided_at, "")}`
                                  : task.due_at
                                    ? `Hạn ${formatVnDateTime(task.due_at, "")}`
                                    : task.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          </section>

          {/* Pending Task Action Box */}
          {pendingTask ? (
            <section
              data-testid="approval-dynamic-task-actions"
              className={styles.quickActionBox}
            >
              <p className="text-xs font-semibold text-[var(--navy)]">
                Nhiệm vụ của bạn tại bước: {pendingTask.node_title}
              </p>

              {pendingTask.node_type === "ACTION_DISBURSE" ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div className={styles.filterField}>
                      <label htmlFor="disburse-amount" className={styles.filterLabel}>
                        Số tiền thực chi (VNĐ)
                      </label>
                      <input
                        id="disburse-amount"
                        data-testid="approval-disburse-amount-input"
                        type="number"
                        min={0}
                        className={styles.filterControl}
                        value={disbursedAmount}
                        disabled={busy}
                        onChange={(e) => setDisbursedAmount(e.target.value)}
                      />
                    </div>
                    <div className={styles.filterField}>
                      <label htmlFor="disburse-method" className={styles.filterLabel}>
                        Phương thức
                      </label>
                      <select
                        id="disburse-method"
                        className={styles.filterControl}
                        value={disbursementMethod}
                        disabled={busy}
                        onChange={(e) => setDisbursementMethod(e.target.value)}
                      >
                        <option value="CHUYEN_KHOAN">Chuyển khoản (UNC)</option>
                        <option value="TIEN_MAT">Tiền mặt</option>
                      </select>
                    </div>
                    <div className={styles.filterField}>
                      <label htmlFor="disburse-ref" className={styles.filterLabel}>
                        Số UNC / Mã giao dịch
                      </label>
                      <input
                        id="disburse-ref"
                        type="text"
                        className={styles.filterControl}
                        placeholder="VD: UNC-2026-0091"
                        value={disbursementReference}
                        disabled={busy}
                        onChange={(e) => setDisbursementReference(e.target.value)}
                      />
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="approval-early-close-checkbox"
                      checked={earlyCloseOnDisburse}
                      disabled={busy}
                      onChange={(e) => setEarlyCloseOnDisburse(e.target.checked)}
                    />
                    <span>Đủ chứng từ gốc — đóng việc luôn sau khi chi (bỏ qua bước hoàn hóa đơn)</span>
                  </label>
                </div>
              ) : null}

              {pendingTask.node_type === "ACTION_SUBMIT_EVIDENCE" ? (
                <div className="space-y-2">
                  <div className={styles.filterField}>
                    <label htmlFor="settled-amount" className={styles.filterLabel}>
                      Số tiền quyết toán theo hóa đơn (VNĐ)
                    </label>
                    <input
                      id="settled-amount"
                      data-testid="approval-settled-amount-input"
                      type="number"
                      min={0}
                      className={styles.filterControl}
                      value={settledAmount}
                      disabled={busy}
                      onChange={(e) => setSettledAmount(e.target.value)}
                    />
                  </div>
                  {settlementPreview ? (
                    <StatusBanner
                      tone={
                        settlementPreview.kind === "SUPPLEMENT"
                          ? "warning"
                          : settlementPreview.kind === "REFUND"
                            ? "info"
                            : "success"
                      }
                    >
                      <p className="text-xs">
                        {settlementPreview.kind === "SUPPLEMENT"
                          ? `Vượt dự toán ${formatApprovalAmountVnd(settlementPreview.deltaVnd)}: hệ thống sẽ tự động sinh phiếu chi bù chuyển qua BoD duyệt.`
                          : settlementPreview.kind === "REFUND"
                            ? `Thừa tạm ứng ${formatApprovalAmountVnd(Math.abs(settlementPreview.deltaVnd))}: người đề xuất hoàn quỹ lại cho Kế toán.`
                            : "Khớp đúng số tiền đã chi."}
                      </p>
                    </StatusBanner>
                  ) : null}
                </div>
              ) : null}

              <textarea
                data-testid="approval-dynamic-decision-note"
                className={styles.quickActionTextarea}
                placeholder="Ghi chú xử lý (bắt buộc khi Yêu cầu sửa hoặc Từ chối)..."
                value={decisionNote}
                disabled={busy}
                onChange={(e) => {
                  setDecisionNote(e.target.value);
                  if (actionError) setActionError(null);
                }}
              />

              {actionError ? (
                <StatusBanner tone="error" role="alert">
                  <p className="text-xs">{actionError}</p>
                </StatusBanner>
              ) : null}

              <div className={styles.quickDecisionButtons}>
                {pendingTask.node_type === "ACTION_DISBURSE" ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={busy}
                    data-testid="approval-disburse-submit-btn"
                    onClick={() => void handleTaskDecision("DISBURSE")}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Xác nhận đã chi tiền</span>
                  </Button>
                ) : pendingTask.node_type === "ACTION_SUBMIT_EVIDENCE" ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={busy}
                    data-testid="approval-submit-evidence-btn"
                    onClick={() => void handleTaskDecision("SUBMIT_EVIDENCE")}
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Nộp chứng từ quyết toán</span>
                  </Button>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      loading={busy}
                      data-testid="approval-dynamic-approve-btn"
                      onClick={() => void handleTaskDecision("APPROVE")}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Phê duyệt</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      loading={busy}
                      data-testid="approval-dynamic-request-changes-btn"
                      onClick={() => void handleTaskDecision("REQUEST_CHANGES")}
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Yêu cầu sửa</span>
                    </Button>
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="sm"
                      loading={busy}
                      data-testid="approval-dynamic-reject-btn"
                      onClick={() => void handleTaskDecision("REJECT")}
                    >
                      <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Từ chối</span>
                    </Button>
                  </>
                )}
              </div>
            </section>
          ) : null}

          {/* Requester Lifecycle Actions */}
          {(allowed.has("SUBMIT") ||
            allowed.has("WITHDRAW") ||
            req.status === "DRAFT" ||
            req.status === "CHANGES_REQUESTED") && (
            <div className="flex flex-wrap items-center gap-2">
              {req.status === "DRAFT" || req.status === "CHANGES_REQUESTED" ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  data-testid="approval-dynamic-edit-btn"
                  onClick={() => {
                    onOpenChange(false);
                    onEditRequest(req);
                  }}
                >
                  <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {req.status === "CHANGES_REQUESTED"
                      ? "Sửa & Gửi lại"
                      : "Chỉnh sửa nháp"}
                  </span>
                </Button>
              ) : null}
              {allowed.has("SUBMIT") ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  loading={busy}
                  onClick={() => void handleRequestTransition("SUBMIT")}
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Gửi duyệt</span>
                </Button>
              ) : null}
              {allowed.has("WITHDRAW") ? (
                <Button
                  type="button"
                  variant="danger-outline"
                  size="sm"
                  loading={busy}
                  onClick={() => void handleRequestTransition("WITHDRAW")}
                >
                  <span>Rút phiếu</span>
                </Button>
              ) : null}
            </div>
          )}

          {/* Attachments */}
          <section className="space-y-2 rounded-xl border border-border bg-surface p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--navy)]">
                Chứng từ đính kèm ({detail.attachments.length})
              </span>
              <label className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-surface-muted px-3 text-xs font-medium text-[var(--navy)] hover:border-primary">
                <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tải thêm tệp</span>
                <input
                  type="file"
                  accept="application/pdf,image/jpeg,image/png,image/webp"
                  className="sr-only"
                  disabled={busy}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleUploadAttachment(file);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>
            {detail.attachments.length === 0 ? (
              <p className="text-xs text-muted">Chưa có chứng từ đính kèm.</p>
            ) : (
              <div className="space-y-1.5">
                {detail.attachments.map((att) => (
                  <div
                    key={att.attachment_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">
                        {att.file_name}
                      </p>
                      <p className="text-[11px] text-muted">
                        {att.attachment_kind} · {Math.max(1, Math.round(att.byte_size / 1024))} KB
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <a
                        href={`/api/approvals/requests/${encodeURIComponent(req.request_id)}/attachments/${encodeURIComponent(att.attachment_id)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={buttonClasses({ variant: "outline", size: "sm" })}
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Tải về</span>
                      </a>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Xóa ${att.file_name}`}
                        disabled={busy}
                        onClick={() => void handleDeleteAttachment(att.attachment_id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Iterations & Comments */}
          {detail.iterations.length > 0 ? (
            <section className="space-y-1.5 rounded-xl border border-border bg-surface-muted p-3">
              <p className="text-xs font-semibold text-[var(--navy)]">
                Lịch sử các vòng nộp ({detail.iterations.length})
              </p>
              {detail.iterations.map((it) => (
                <div
                  key={it.iteration_id}
                  className="flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <span>
                    <strong>Iteration #{it.iteration_no}</strong> · {it.status}
                  </span>
                  <span className="text-muted">
                    {formatVnDateTime(it.submitted_at, "—")}
                  </span>
                </div>
              ))}
            </section>
          ) : null}

          <section className="space-y-2 rounded-xl border border-border bg-surface p-3">
            <p className="text-xs font-semibold text-[var(--navy)]">
              Nhật ký & Bình luận ({detail.events.length})
            </p>
            <div className="max-h-44 space-y-1.5 overflow-y-auto">
              {detail.events.map((ev) => (
                <div
                  key={ev.event_id}
                  className="border-b border-border/60 pb-1.5 text-xs last:border-b-0"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">
                      {ev.actor_name || ev.actor_kind} · {ev.event_type}
                    </span>
                    <span className="text-[11px] text-muted">
                      {formatVnDateTime(ev.created_at, "")}
                    </span>
                  </div>
                  {ev.note ? <p className="mt-0.5 text-muted">{ev.note}</p> : null}
                </div>
              ))}
            </div>

            <form onSubmit={handleAddComment} className="flex gap-2 pt-1">
              <input
                type="text"
                className={styles.filterControl}
                placeholder="Thêm bình luận trao đổi..."
                value={commentText}
                disabled={busy}
                onChange={(e) => setCommentText(e.target.value)}
              />
              <Button type="submit" variant="secondary" size="sm" loading={busy}>
                <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Gửi</span>
              </Button>
            </form>
          </section>
        </div>
      ) : null}
    </FormDialog>
  );
}

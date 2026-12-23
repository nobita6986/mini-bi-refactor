"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Boxes,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  ExternalLink,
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
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";
import { ApprovalAssetIntakeDialog } from "@/components/assets/approval-asset-intake-dialog";
import { normalizePendingIntakesResponse } from "@/components/assets/assets-ui-model";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  formatFinancePct,
  formatFinanceVnd,
  formatPeriodMonthLabel,
  hcmCurrentPeriodMonth,
  isValidPeriodMonth,
  shiftPeriodMonth,
} from "../branch-finance/branch-finance-ui-model";
import {
  AI_PRECHECK_VERDICT_META,
  APPROVAL_NODE_TYPE_LABELS,
  APPROVAL_REQUEST_STATUS_LABELS,
  ASSET_DISPOSAL_KIND_LABELS,
  PROCUREMENT_ITEM_KIND_LABELS,
  computeSettlementDelta,
  extractAiPrecheckCardData,
  extractDynamicBlueprintSteps,
  extractPendingAssetIntakeLines,
  formatApprovalActorKindLabel,
  formatApprovalAmountVnd,
  formatApprovalAttachmentKindLabel,
  formatApprovalEventTypeLabel,
  formatApprovalIterationStatusLabel,
  formatApprovalSpendBandLabel,
  formatApprovalTaskStatusLabel,
  formatDryRunSkipReason,
  isWorkdayReconTemplate,
  normalizeApprovalBranchSpendContext,
  resolveApprovalCostCategoryLabel,
  resolveApprovalSourceLabel,
  resolveApprovalStatusTone,
  resolveProcurementScopeSummary,
  type ApprovalBranchSpendContextView,
  type ApprovalPendingAssetIntakeLine,
  type AssetDisposalKind,
  type ProcurementItemKind,
  type WorkdayReconDetailPayload,
} from "./approval-hub-ui-model";
import { ApprovalReconComparisonSection } from "./approval-recon-comparison-section";
import styles from "./approval-hub.module.css";

function newUuidKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const hex = () =>
    Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .padStart(8, "0");
  return `${hex().slice(0, 8)}-${hex().slice(0, 4)}-4${hex().slice(0, 3)}-a${hex().slice(0, 3)}-${hex()}${hex().slice(0, 4)}`;
}

type RequestWithBranchFields = ApprovalRequestRecord & {
  branch_id?: string | null;
  branch_code?: string | null;
  branch_name?: string | null;
};

export function ApprovalDynamicDetailDrawer({
  requestId,
  open,
  onOpenChange,
  initialDetail = null,
  initialReconData = null,
  initialSpendContext = null,
  onMutated,
  onEditRequest = () => undefined,
  onOpenRelatedRequest,
  onOpenAssetIntake,
  renderAssetIntakeSlot,
  initialAssetIntakeOpenForTest = false,
}: {
  requestId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialDetail?: ApprovalRequestDetailResult | null;
  initialReconData?: WorkdayReconDetailPayload | null;
  initialSpendContext?: ApprovalBranchSpendContextView | null;
  onMutated: () => void;
  onEditRequest?: (request: ApprovalRequestRecord) => void;
  onOpenRelatedRequest?: (relatedRequestId: string) => void;
  onOpenAssetIntake?: (line: ApprovalPendingAssetIntakeLine) => void;
  renderAssetIntakeSlot?: (ctx: {
    requestId: string;
    branchId: string | null;
    lines: ApprovalPendingAssetIntakeLine[];
    onCompleted: () => void;
  }) => ReactNode;
  initialAssetIntakeOpenForTest?: boolean;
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

  // Phase 4 Branch Spend Context & Duplicate Detector state
  const [spendContext, setSpendContext] =
    useState<ApprovalBranchSpendContextView | null>(initialSpendContext);
  const [spendPeriodMonth, setSpendPeriodMonth] = useState<string>(
    () => initialSpendContext?.period_month || hcmCurrentPeriodMonth(),
  );
  const [spendLoading, setSpendLoading] = useState<boolean>(false);
  const spendSeqRef = useRef(0);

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
  const [intakeReloadTick, setIntakeReloadTick] = useState<number>(0);
  const [intakeModalState, setIntakeModalState] = useState<{
    open: boolean;
    selectedLine: ApprovalPendingAssetIntakeLine | null;
  }>(() => ({ open: initialAssetIntakeOpenForTest, selectedLine: null }));
  const [serverPendingLineIndexes, setServerPendingLineIndexes] =
    useState<ReadonlySet<number> | null>(null);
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

  const loadSpendContext = useCallback(
    async (targetRequestId: string, targetPeriod?: string) => {
      const sSeq = ++spendSeqRef.current;
      setSpendLoading(true);
      try {
        const qs =
          targetPeriod && isValidPeriodMonth(targetPeriod)
            ? `?period_month=${encodeURIComponent(targetPeriod)}`
            : "";
        const res = await fetch(
          `/api/approvals/requests/${encodeURIComponent(targetRequestId)}/spend-context${qs}`,
          { method: "GET", credentials: "same-origin", cache: "no-store" },
        );
        if (sSeq !== spendSeqRef.current) return;
        if (!res.ok) {
          // Regular staff without finance/branch-manager authority receive 403 -> fail-silent per Plan §3.3
          setSpendContext(null);
          return;
        }
        const json: unknown = await res.json().catch(() => null);
        const normalized = normalizeApprovalBranchSpendContext(json);
        setSpendContext(normalized);
        if (normalized && isValidPeriodMonth(normalized.period_month)) {
          setSpendPeriodMonth(normalized.period_month);
        }
      } catch {
        if (sSeq === spendSeqRef.current) {
          setSpendContext(null);
        }
      } finally {
        if (sSeq === spendSeqRef.current) {
          setSpendLoading(false);
        }
      }
    },
    [],
  );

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

  const resolveRequestBranchId = (r: RequestWithBranchFields | null): string | null => {
    if (!r) return null;
    if (typeof r.branch_id === "string" && r.branch_id.trim()) return r.branch_id.trim();
    const fd = r.form_data;
    if (fd && typeof fd.branch_id === "string" && fd.branch_id.trim()) {
      return fd.branch_id.trim();
    }
    if (fd && typeof fd.from_branch_id === "string" && fd.from_branch_id.trim()) {
      return fd.from_branch_id.trim();
    }
    return null;
  };

  const loadPendingIntakeStatus = useCallback(
    async (targetRequestId: string, branchId: string | null) => {
      try {
        const qs = branchId ? `?branch_id=${encodeURIComponent(branchId)}` : "";
        const res = await fetch(`/api/assets/pending-intakes${qs}`, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
        if (res.status === 403 || res.status === 401) {
          setServerPendingLineIndexes(new Set());
          return;
        }
        if (!res.ok) return;
        const payload: unknown = await res.json().catch(() => null);
        const parsed = normalizePendingIntakesResponse(payload);
        if (!parsed) return;
        const remaining = new Set<number>();
        for (const entry of parsed) {
          if (entry.request_id === targetRequestId) {
            remaining.add(entry.line_index);
          }
        }
        setServerPendingLineIndexes(remaining);
      } catch {
        // Fail open to extracted lines when helper endpoint is temporarily unreachable
      }
    },
    [],
  );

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
        // Preserve branch_id/branch_code/branch_name if returned on raw request payload
        const rawData =
          json.data && typeof json.data === "object"
            ? (json.data as Record<string, unknown>)
            : {};
        const rawReq =
          rawData.request && typeof rawData.request === "object"
            ? (rawData.request as Record<string, unknown>)
            : {};
        const enrichedReq = projected.request as RequestWithBranchFields;
        if (typeof rawReq.branch_id === "string" && rawReq.branch_id.trim()) {
          enrichedReq.branch_id = rawReq.branch_id.trim();
        }
        if (typeof rawReq.branch_code === "string" && rawReq.branch_code.trim()) {
          enrichedReq.branch_code = rawReq.branch_code.trim();
        }
        if (typeof rawReq.branch_name === "string" && rawReq.branch_name.trim()) {
          enrichedReq.branch_name = rawReq.branch_name.trim();
        }

        setDetail(projected);
        syncFormDefaults(projected);

        if (isWorkdayReconTemplate(projected.request.template_code)) {
          void loadReconItems(targetId);
        } else {
          setReconData(null);
        }

        const resolvedBranch = resolveRequestBranchId(enrichedReq);
        if (resolvedBranch) {
          void loadSpendContext(targetId);
        } else {
          setSpendContext(null);
        }

        if (extractPendingAssetIntakeLines(enrichedReq).length > 0) {
          void loadPendingIntakeStatus(targetId, resolvedBranch);
        } else {
          setServerPendingLineIndexes(null);
        }
      } catch {
        if (seq === seqRef.current) {
          setLoadError("Mất kết nối khi tải chi tiết phiếu.");
        }
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [syncFormDefaults, loadReconItems, loadSpendContext, loadPendingIntakeStatus],
  );

  useEffect(() => {
    if (!open || !requestId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      if (initialDetail && initialDetail.request.request_id === requestId) {
        setDetail(initialDetail);
        setServerPendingLineIndexes(null);
        syncFormDefaults(initialDetail);
        if (initialSpendContext) {
          setSpendContext(initialSpendContext);
        }
        return;
      }
      void loadDetail(requestId);
    });
    return () => {
      cancelled = true;
    };
  }, [open, requestId, initialDetail, initialSpendContext, loadDetail, syncFormDefaults]);

  useEffect(() => {
    if (intakeReloadTick === 0 || !open || !requestId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadDetail(requestId);
    });
    return () => {
      cancelled = true;
    };
  }, [intakeReloadTick, loadDetail, open, requestId]);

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
          "Đã gửi yêu cầu phân tích lại. Kết quả sẽ tự cập nhật khi hoàn tất.",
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

  const req = (detail?.request ?? null) as RequestWithBranchFields | null;
  const reqBranchId = resolveRequestBranchId(req);
  const procurementScopeSummary = useMemo(
    () =>
      req && req.template_code === "PROCUREMENT_EXPENSE"
        ? resolveProcurementScopeSummary(req, spendContext?.branch_name)
        : null,
    [req, spendContext?.branch_name],
  );
  const aiPrecheck = useMemo(
    () => (detail ? extractAiPrecheckCardData(detail, reconData, branding) : null),
    [detail, reconData, branding],
  );
  const pendingIntakeLines = useMemo(() => {
    if (!req) return [];
    const extracted = extractPendingAssetIntakeLines(req);
    if (serverPendingLineIndexes === null) return extracted;
    return extracted.filter((line) => serverPendingLineIndexes.has(line.line_index));
  }, [req, serverPendingLineIndexes]);

  const pendingTask = detail?.my_pending_task ?? null;
  const allowed = new Set(detail?.allowed_actions ?? []);
  const lineItems = Array.isArray(req?.form_data?.items)
    ? (req.form_data.items as Array<Record<string, unknown>>)
    : [];

  const sixMonthMax = useMemo(() => {
    let max = 1;
    for (const pt of spendContext?.six_month_spend ?? []) {
      const sum = pt.opex_vnd + pt.capex_vnd;
      if (sum > max) max = sum;
    }
    return max;
  }, [spendContext?.six_month_spend]);

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      closeDisabled={busy}
      dataTestId="approval-dynamic-detail-dialog"
      contentClassName="sm:w-[min(56rem,calc(100vw-2rem))]"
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
            {req.branch_name || spendContext?.branch_name ? (
              <StatusBadge tone="info">
                Đơn vị: {req.branch_name || spendContext?.branch_name}
              </StatusBadge>
            ) : null}
            {procurementScopeSummary && procurementScopeSummary.scope !== "BRANCH_HO" ? (
              <StatusBadge tone="neutral">
                {procurementScopeSummary.scopeLabel}
                {procurementScopeSummary.targetLabel
                  ? `: ${procurementScopeSummary.targetLabel}`
                  : ""}
              </StatusBadge>
            ) : null}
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
              <span className={styles.metaLabel}>Chi nhánh / Dự án / Phòng ban</span>
              <span className={styles.metaValue}>
                {[
                  req.branch_name || spendContext?.branch_name,
                  req.project_name || req.project_id,
                  req.department_name,
                ]
                  .filter(Boolean)
                  .join(" · ") || "—"}
              </span>
            </div>
            {procurementScopeSummary ? (
              <div className={styles.metaPair} data-testid="approval-detail-procurement-scope">
                <span className={styles.metaLabel}>Phạm vi mua sắm</span>
                <span className={styles.metaValue}>
                  {procurementScopeSummary.scopeLabel}
                  {procurementScopeSummary.targetLabel
                    ? ` · ${procurementScopeSummary.targetLabel}`
                    : ""}
                </span>
              </div>
            ) : null}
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

          {/* ASSET_TRANSFER & ASSET_DISPOSAL summary blocks */}
          {req.template_code === "ASSET_TRANSFER" ? (
            <div
              className="rounded-xl border border-border bg-surface-muted p-3 text-xs space-y-1"
              data-testid="approval-detail-asset-transfer-summary"
            >
              <p className="font-semibold text-[var(--navy)]">
                Chi tiết luân chuyển tài sản
              </p>
              <p className="text-foreground">
                Mã tài sản:{" "}
                <strong className="font-mono">
                  {String(req.form_data?.asset_code ?? req.form_data?.asset_id ?? "—")}
                </strong>
              </p>
              {typeof req.form_data?.reason === "string" && req.form_data.reason ? (
                <p className="text-muted">Lý do: {req.form_data.reason}</p>
              ) : null}
            </div>
          ) : null}

          {req.template_code === "ASSET_DISPOSAL" ? (
            <div
              className="rounded-xl border border-border bg-surface-muted p-3 text-xs space-y-1"
              data-testid="approval-detail-asset-disposal-summary"
            >
              <p className="font-semibold text-[var(--navy)]">
                Chi tiết thanh lý / ghi giảm tài sản
              </p>
              <p className="text-foreground">
                Mã tài sản:{" "}
                <strong className="font-mono">
                  {String(req.form_data?.asset_code ?? req.form_data?.asset_id ?? "—")}
                </strong>{" "}
                · Hình thức:{" "}
                <strong>
                  {ASSET_DISPOSAL_KIND_LABELS[
                    String(req.form_data?.disposal_kind ?? "LIQUIDATE") as AssetDisposalKind
                  ] ?? String(req.form_data?.disposal_kind ?? "—")}
                </strong>
              </p>
              {typeof req.form_data?.reason === "string" && req.form_data.reason ? (
                <p className="text-muted">Hiện trạng &amp; lý do: {req.form_data.reason}</p>
              ) : null}
            </div>
          ) : null}

          {/* Phase 3/4: 1-Click Asset Warehouse Intake & Person Handover CTA on Disbursed / Completed Procurement */}
          {pendingIntakeLines.length > 0 ? (
            <section
              data-testid="approval-asset-intake-cta"
              className="space-y-2.5 rounded-xl border border-primary/35 bg-[var(--selected-bg)] p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Boxes className="h-4 w-4 text-primary" aria-hidden="true" />
                  <div>
                    <p className="text-xs font-semibold text-[var(--navy)]">
                      Tài sản chờ nhập Kho Chi nhánh / Bàn giao Cá nhân ({pendingIntakeLines.length} dòng)
                    </p>
                    <p className="text-[11px] text-muted">
                      Phiếu mua sắm đã duyệt chi — bấm ghi nhận thẻ tài sản vào kho đơn vị hoặc bàn giao thẳng cho nhân sự trong 1 bước.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    data-testid="approval-open-intake-modal-btn"
                    onClick={() => {
                      const firstLine = pendingIntakeLines[0] ?? null;
                      setIntakeModalState({ open: true, selectedLine: firstLine });
                      if (firstLine && onOpenAssetIntake) {
                        onOpenAssetIntake(firstLine);
                      }
                    }}
                  >
                    <Boxes className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Ghi nhận vào Kho Chi nhánh / Giao cá nhân</span>
                  </Button>
                  <Link
                    href={`/assets?tab=pending-intakes${reqBranchId ? `&branch_id=${encodeURIComponent(reqBranchId)}` : ""}`}
                    className={buttonClasses({ variant: "soft", size: "sm" })}
                    data-testid="approval-asset-intake-link"
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Mở Kho &amp; Tài sản</span>
                  </Link>
                </div>
              </div>

              <div className="space-y-1.5">
                {pendingIntakeLines.map((line) => (
                  <div
                    key={line.line_index}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-surface px-3 py-1.5 text-xs"
                  >
                    <div className="space-y-0.5">
                      <span className="font-semibold text-foreground">
                        {line.item_name} × {line.quantity}
                      </span>
                      <div className="text-[11px] text-muted">
                        {PROCUREMENT_ITEM_KIND_LABELS[line.item_kind]} ·{" "}
                        {resolveApprovalCostCategoryLabel(line.cost_category_code)}
                        {line.intended_recipient_name
                          ? ` · Dự kiến giao: ${line.intended_recipient_name}`
                          : ""}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="soft"
                      size="sm"
                      data-testid={`approval-open-intake-modal-btn-${line.line_index}`}
                      onClick={() => {
                        setIntakeModalState({ open: true, selectedLine: line });
                        onOpenAssetIntake?.(line);
                      }}
                    >
                      <Boxes className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Ghi nhận vào Kho Chi nhánh / Giao cá nhân</span>
                    </Button>
                  </div>
                ))}
              </div>

              <ApprovalAssetIntakeDialog
                open={intakeModalState.open}
                onClose={() => setIntakeModalState({ open: false, selectedLine: null })}
                item={
                  intakeModalState.selectedLine ??
                  pendingIntakeLines[0] ??
                  null
                }
                items={pendingIntakeLines}
                requestId={req.request_id}
                branchId={reqBranchId}
                onCompleted={() => {
                  const completedLine =
                    intakeModalState.selectedLine ?? pendingIntakeLines[0] ?? null;
                  if (completedLine) {
                    setServerPendingLineIndexes((prev) => {
                      const base =
                        prev ??
                        new Set(pendingIntakeLines.map((entry) => entry.line_index));
                      const next = new Set(base);
                      next.delete(completedLine.line_index);
                      return next;
                    });
                  }
                  setIntakeReloadTick((n) => n + 1);
                  onMutated();
                }}
              />

              {renderAssetIntakeSlot
                ? renderAssetIntakeSlot({
                    requestId: req.request_id,
                    branchId: reqBranchId,
                    lines: pendingIntakeLines,
                    onCompleted: () => {
                      setIntakeReloadTick((n) => n + 1);
                      onMutated();
                    },
                  })
                : null}
            </section>
          ) : null}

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
              <div className="space-y-1.5">
                {lineItems.map((item, idx) => {
                  const qty = Number(item.quantity ?? item.qty ?? 1);
                  const unitPrice = Number(item.unit_price_vnd ?? 0);
                  const label = String(item.name ?? item.title ?? `Hạng mục #${idx + 1}`);
                  const rawKind =
                    typeof item.item_kind === "string"
                      ? (item.item_kind as ProcurementItemKind)
                      : null;
                  const rawCat =
                    typeof item.cost_category_code === "string"
                      ? item.cost_category_code
                      : null;
                  const recipientLabel =
                    typeof item.intended_recipient_name === "string" &&
                    item.intended_recipient_name
                      ? item.intended_recipient_name
                      : null;
                  return (
                    <div
                      key={idx}
                      className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 py-1.5 text-xs last:border-b-0"
                    >
                      <div className="space-y-0.5">
                        <span className="font-medium text-foreground">
                          {label} × {qty}
                        </span>
                        {rawKind || rawCat || recipientLabel ? (
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                            {rawKind && PROCUREMENT_ITEM_KIND_LABELS[rawKind] ? (
                              <span>{PROCUREMENT_ITEM_KIND_LABELS[rawKind]}</span>
                            ) : null}
                            {rawCat ? (
                              <span>· {resolveApprovalCostCategoryLabel(rawCat)}</span>
                            ) : null}
                            {recipientLabel ? (
                              <span className="text-primary">
                                · Dự kiến cấp: {recipientLabel}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                      <span className="font-semibold tabular-nums">
                        {formatApprovalAmountVnd(qty * unitPrice) ?? "—"}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* Phase 4: Branch Spend Context, Warehouse Stock Availability & 12-Month SQL Duplicate Detector */}
          {spendContext || (reqBranchId && spendLoading) ? (
            <section
              data-testid="approval-branch-spend-context-panel"
              className="space-y-3 rounded-xl border border-border bg-surface-muted p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wide text-[var(--navy)]">
                    Bối cảnh chi phí &amp; Cảnh báo tồn kho / mua trùng
                  </h3>
                  {spendContext ? (
                    <p className="text-[11px] text-muted">
                      Đơn vị: <strong>{spendContext.branch_name}</strong> (
                      {spendContext.branch_code}) ·{" "}
                      {formatPeriodMonthLabel(spendContext.period_month)}
                    </p>
                  ) : null}
                </div>

                <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface p-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Kỳ trước"
                    disabled={spendLoading}
                    onClick={() => {
                      const nextP = shiftPeriodMonth(spendPeriodMonth, -1);
                      setSpendPeriodMonth(nextP);
                      void loadSpendContext(req.request_id, nextP);
                    }}
                  >
                    <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                  </Button>
                  <select
                    aria-label="Chọn kỳ đối chiếu chi phí"
                    data-testid="spend-context-period-input"
                    className="h-7 rounded border border-transparent bg-transparent px-2 text-xs font-semibold text-[var(--navy)] focus:border-primary focus:outline-none"
                    value={spendPeriodMonth}
                    disabled={spendLoading}
                    onChange={(e) => {
                      if (isValidPeriodMonth(e.target.value)) {
                        setSpendPeriodMonth(e.target.value);
                        void loadSpendContext(req.request_id, e.target.value);
                      }
                    }}
                  >
                    {Array.from({ length: 16 }, (_, idx) =>
                      shiftPeriodMonth(spendPeriodMonth, idx - 12),
                    ).map((m) => (
                      <option key={m} value={m}>
                        {formatPeriodMonthLabel(m)}
                      </option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Kỳ sau"
                    disabled={spendLoading}
                    onClick={() => {
                      const nextP = shiftPeriodMonth(spendPeriodMonth, 1);
                      setSpendPeriodMonth(nextP);
                      void loadSpendContext(req.request_id, nextP);
                    }}
                  >
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Button>
                </div>
              </div>

              {spendLoading && !spendContext ? (
                <p className="py-3 text-center text-xs text-muted">
                  Đang đối chiếu hạn mức kỳ, tồn kho và lịch sử đề xuất 12 tháng…
                </p>
              ) : spendContext ? (
                <div className="space-y-3">
                  {/* 1. What-If Projection Card (FULL_FINANCE vs BRANCH_OPS strict gating) */}
                  <div
                    className="space-y-2 rounded-lg border border-border bg-surface p-3"
                    data-testid="spend-context-what-if-card"
                  >
                    {spendContext.access_tier === "FULL_FINANCE" ? (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-[var(--navy)]">
                            Chiếu thử Thu – Chi kỳ nếu duyệt phiếu này
                          </span>
                          <StatusBadge
                            tone={
                              spendContext.what_if.band === "RED"
                                ? "danger"
                                : spendContext.what_if.band === "AMBER"
                                  ? "warning"
                                  : "success"
                            }
                            dataTestId="spend-context-band-badge"
                          >
                            {formatApprovalSpendBandLabel(
                              spendContext.what_if.band,
                              formatFinancePct(spendContext.what_if.ratio_pct),
                            )}
                          </StatusBadge>
                        </div>

                        <div className="h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                          <div
                            className={
                              spendContext.what_if.band === "RED"
                                ? "h-full rounded-full bg-rose-600"
                                : spendContext.what_if.band === "AMBER"
                                  ? "h-full rounded-full bg-amber-500"
                                  : "h-full rounded-full bg-emerald-600"
                            }
                            style={{
                              width: `${Math.min(100, Math.max(4, spendContext.what_if.ratio_pct ?? 0))}%`,
                            }}
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
                          <div>
                            <div className="text-[11px] text-muted">
                              {spendContext.what_if.baseline_label}
                            </div>
                            <div className="font-mono font-semibold text-foreground tabular-nums">
                              {formatFinanceVnd(spendContext.what_if.baseline_ceiling_vnd)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-muted">Đã chi trong kỳ</div>
                            <div className="font-mono text-foreground tabular-nums">
                              {formatFinanceVnd(spendContext.what_if.spent_in_period_vnd)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-muted">Chờ duyệt khác</div>
                            <div className="font-mono text-foreground tabular-nums">
                              {formatFinanceVnd(spendContext.what_if.other_pending_vnd)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-muted">Phiếu hiện tại</div>
                            <div className="font-mono font-semibold text-primary tabular-nums">
                              {formatFinanceVnd(spendContext.what_if.current_request_vnd)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-muted">Dự kiến sau duyệt</div>
                            <div className="font-mono font-bold text-[var(--navy)] tabular-nums">
                              {formatFinanceVnd(spendContext.what_if.projected_total_vnd)}
                            </div>
                          </div>
                        </div>
                      </>
                    ) : (
                      /* BRANCH_OPS: ONLY OPEX + CAPEX totals, zero Revenue / Ceiling / Profit-Loss leaked */
                      <div
                        className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4"
                        data-testid="spend-context-branch-ops-summary"
                      >
                        <div>
                          <div className="text-[11px] text-muted">
                            Tổng chi đã phát sinh trong kỳ
                          </div>
                          <div className="font-mono font-semibold text-foreground tabular-nums">
                            {formatFinanceVnd(spendContext.what_if.spent_in_period_vnd)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted">Phiếu chờ duyệt khác</div>
                          <div className="font-mono text-foreground tabular-nums">
                            {formatFinanceVnd(spendContext.what_if.other_pending_vnd)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted">Phiếu hiện tại</div>
                          <div className="font-mono font-semibold text-primary tabular-nums">
                            {formatFinanceVnd(spendContext.what_if.current_request_vnd)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted">
                            Tổng chi dự kiến sau duyệt
                          </div>
                          <div className="font-mono font-bold text-[var(--navy)] tabular-nums">
                            {formatFinanceVnd(spendContext.what_if.projected_total_vnd)}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* 2. Warehouse Stock Availability Matches (Branch & HO) */}
                  {spendContext.stock_matches.length > 0 ? (
                    <div
                      className="space-y-1.5 rounded-lg border border-border bg-surface p-3"
                      data-testid="spend-context-stock-matches"
                    >
                      <p className="text-xs font-semibold text-[var(--navy)]">
                        Đối chiếu Tồn kho thực tế tại Chi nhánh &amp; Kho HO ({spendContext.stock_matches.length})
                      </p>
                      <div className="space-y-1.5">
                        {spendContext.stock_matches.map((st, idx) => (
                          <div
                            key={`${st.asset_code}-${idx}`}
                            className="flex flex-wrap items-center justify-between gap-2 text-xs"
                          >
                            <div>
                              <span className="font-mono font-semibold text-foreground">
                                {st.asset_code}
                              </span>{" "}
                              <span>· {st.display_name}</span>{" "}
                              <span className="text-[11px] text-muted">
                                ({resolveApprovalCostCategoryLabel(st.cost_category_code)})
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <StatusBadge
                                tone={st.branch_in_stock_qty > 0 ? "warning" : "neutral"}
                              >
                                Kho CN trống: {st.branch_in_stock_qty}
                              </StatusBadge>
                              <StatusBadge tone="neutral">
                                Đang dùng tại CN: {st.branch_in_use_qty}
                              </StatusBadge>
                              {st.ho_in_stock_qty > 0 ? (
                                <StatusBadge tone="info">
                                  Kho HO trống: {st.ho_in_stock_qty} (có thể điều chuyển)
                                </StatusBadge>
                              ) : null}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {/* 3. 12-Month SQL Duplicate / Similar Purchase Alerts */}
                  {spendContext.duplicate_alerts.length > 0 ? (
                    <div
                      className="space-y-1.5 rounded-lg border border-amber-500/40 bg-surface p-3"
                      data-testid="spend-context-duplicate-alerts"
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--navy)]">
                        <AlertTriangle
                          className="h-3.5 w-3.5 text-amber-600"
                          aria-hidden="true"
                        />
                        <span>
                          Cảnh báo mua trùng / cùng nhóm chức năng 12 tháng gần nhất ({spendContext.duplicate_alerts.length})
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {spendContext.duplicate_alerts.map((dup, idx) => (
                          <div
                            key={`${dup.prior_request_id}-${idx}`}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 px-2.5 py-1.5 text-xs"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <StatusBadge
                                tone={
                                  dup.severity === "HIGH_MATCH" ? "danger" : "warning"
                                }
                              >
                                {dup.severity === "HIGH_MATCH"
                                  ? "Trùng từ khóa cao"
                                  : "Cùng danh mục"}
                              </StatusBadge>
                              <span className="font-semibold text-foreground">
                                {dup.prior_item_name || dup.prior_title}
                              </span>
                              <span className="text-muted">
                                ({dup.prior_request_code} ·{" "}
                                {formatFinanceVnd(dup.amount_vnd)}
                                {dup.submitted_at
                                  ? ` · ${formatVnDate(dup.submitted_at)}`
                                  : ""}
                                )
                              </span>
                            </div>
                            {onOpenRelatedRequest && dup.prior_request_id ? (
                              <button
                                type="button"
                                className="font-semibold text-primary hover:underline"
                                onClick={() => onOpenRelatedRequest(dup.prior_request_id)}
                              >
                                Xem phiếu cũ →
                              </button>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {/* 4. Other Proposals in Same Period + 6-Month Mini Spend Bars */}
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div
                      className="space-y-1.5 rounded-lg border border-border bg-surface p-3"
                      data-testid="spend-context-period-requests"
                    >
                      <p className="text-xs font-semibold text-[var(--navy)]">
                        Đề xuất khác của đơn vị trong kỳ ({spendContext.period_requests.length})
                      </p>
                      {spendContext.period_requests.length === 0 ? (
                        <p className="text-[11px] text-muted">
                          Không có phiếu đề xuất nào khác của đơn vị trong kỳ này.
                        </p>
                      ) : (
                        <div className="max-h-36 space-y-1 overflow-y-auto">
                          {spendContext.period_requests.map((pr) => (
                            <div
                              key={pr.request_id}
                              className="flex flex-wrap items-center justify-between gap-1.5 border-b border-border/50 py-1 text-xs last:border-b-0"
                            >
                              <div className="min-w-0 truncate">
                                {onOpenRelatedRequest ? (
                                  <button
                                    type="button"
                                    className="font-semibold text-primary hover:underline"
                                    onClick={() => onOpenRelatedRequest(pr.request_id)}
                                  >
                                    {pr.request_code}
                                  </button>
                                ) : (
                                  <strong>{pr.request_code}</strong>
                                )}{" "}
                                <span className="text-foreground">· {pr.title}</span>
                              </div>
                              <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums">
                                {formatFinanceVnd(pr.amount_vnd)} (
                                {APPROVAL_REQUEST_STATUS_LABELS[pr.status] ?? pr.status})
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div
                      className="space-y-2 rounded-lg border border-border bg-surface p-3"
                      data-testid="spend-context-six-month-bars"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--navy)]">
                          <BarChart3 className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                          Tổng chi 6 tháng gần nhất
                        </span>
                        <Link
                          href={`/branches/${encodeURIComponent(spendContext.branch_id)}?tab=finance`}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                        >
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          Mở chi nhánh
                        </Link>
                      </div>
                      {spendContext.six_month_spend.length === 0 ? (
                        <p className="text-[11px] text-muted">Chưa có dữ liệu 6 tháng.</p>
                      ) : (
                        <div className="grid grid-cols-6 items-end gap-1.5 pt-1">
                          {spendContext.six_month_spend.map((pt) => {
                            const sum = pt.opex_vnd + pt.capex_vnd;
                            const h = Math.max(4, Math.round((sum / sixMonthMax) * 48));
                            return (
                              <div
                                key={pt.period_month}
                                className="flex flex-col items-center gap-1"
                              >
                                <div className="flex h-13 w-full items-end justify-center border-b border-border/70">
                                  <div
                                    className="w-3 rounded-t bg-primary/85"
                                    style={{ height: `${sum > 0 ? h : 2}px` }}
                                    title={`${formatPeriodMonthLabel(pt.period_month)}: Chi vận hành ${formatFinanceVnd(pt.opex_vnd)} + Chi đầu tư ${formatFinanceVnd(pt.capex_vnd)}`}
                                  />
                                </div>
                                <span className="font-mono text-[10px] text-muted">
                                  {pt.period_month.slice(5)}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ) : null}
            </section>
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
                          <StatusBadge tone="neutral">Bỏ qua</StatusBadge>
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
                                ? `Bỏ qua (${formatDryRunSkipReason(task.skip_reason)})`
                                : task.decided_at
                                  ? `${formatApprovalTaskStatusLabel(task.status)} · ${formatVnDateTime(task.decided_at, "")}`
                                  : task.due_at
                                    ? `Hạn ${formatVnDateTime(task.due_at, "")}`
                                    : formatApprovalTaskStatusLabel(task.status)}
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
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                    <input
                      type="checkbox"
                      data-testid="approval-early-close-checkbox"
                      checked={earlyCloseOnDisburse}
                      disabled={busy}
                      onChange={(e) => setEarlyCloseOnDisburse(e.target.checked)}
                    />
                    <span>
                      Đủ chứng từ gốc — đóng việc luôn sau khi chi (bỏ qua bước hoàn hóa đơn)
                    </span>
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
                        {formatApprovalAttachmentKindLabel(att.attachment_kind)} ·{" "}
                        {Math.max(1, Math.round(att.byte_size / 1024))} KB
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
                    <strong>Lần trình #{it.iteration_no}</strong> ·{" "}
                    {formatApprovalIterationStatusLabel(it.status)}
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
              Nhật ký &amp; Bình luận ({detail.events.length})
            </p>
            <div className="max-h-44 space-y-1.5 overflow-y-auto">
              {(() => {
                const grouped: Array<{
                  key: string;
                  actor: string;
                  eventLabel: string;
                  count: number;
                  createdAt: string;
                  note: string | null;
                }> = [];
                for (const ev of detail.events) {
                  const actor = ev.actor_name || formatApprovalActorKindLabel(ev.actor_kind);
                  const eventLabel = formatApprovalEventTypeLabel(ev.event_type);
                  const prev = grouped[grouped.length - 1];
                  if (
                    ev.event_type === "TASK_CREATED" &&
                    prev &&
                    prev.eventLabel === eventLabel &&
                    prev.actor === actor &&
                    (prev.note ?? "") === (ev.note ?? "") &&
                    prev.createdAt.slice(0, 16) === ev.created_at.slice(0, 16)
                  ) {
                    prev.count += 1;
                  } else {
                    grouped.push({
                      key: ev.event_id,
                      actor,
                      eventLabel,
                      count: 1,
                      createdAt: ev.created_at,
                      note: ev.note,
                    });
                  }
                }
                return grouped.map((ev) => (
                  <div
                    key={ev.key}
                    className="border-b border-border/60 pb-1.5 text-xs last:border-b-0"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">
                        {ev.actor} · {ev.eventLabel}
                        {ev.count > 1 ? ` (${ev.count} người nhận)` : ""}
                      </span>
                      <span className="text-[11px] text-muted">
                        {formatVnDateTime(ev.createdAt, "")}
                      </span>
                    </div>
                    {ev.note ? <p className="mt-0.5 text-muted">{ev.note}</p> : null}
                  </div>
                ));
              })()}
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

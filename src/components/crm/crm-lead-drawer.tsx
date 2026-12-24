"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Lock,
  MessageSquare,
  Phone,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  UserCheck,
  X,
} from "lucide-react";
import { Dialog } from "radix-ui";

import { VnDateField } from "@/components/ui/vn-date-field";

import {
  canActorMutateCycleTags,
  CRM_AGENT_STOP_CARE_REASON_CODES,
  CRM_ATTEMPT_CHANNELS,
  CRM_ATTEMPT_OUTCOMES,
  CRM_MUTABLE_STAGES,
  CRM_STOP_CARE_REASON_LABELS,
  formatCrmAssignmentOriginLabel,
  formatCrmAttemptOutcomeLabel,
  type AcknowledgeIntakeMismatchResult,
  type CrmAccess,
  type CrmAgentStopCareReasonCode,
  type CrmAppointment,
  type CrmAppointmentKind,
  type CrmAppointmentStatus,
  type CrmAttemptChannel,
  type CrmAttemptDirection,
  type CrmAttemptOutcome,
  type CrmCareCycleDetail,
  type CrmCatalogs,
  type CrmMutableStage,
  type CrmQueueState,
  type CrmRecheckCycleDisputeResult,
  type CrmTier1CccdConvertResult,
  type ManageStopCareResult,
} from "@/lib/crm/crm-contract";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import { cn } from "@/lib/utils";
import {
  crmApiFetch,
  crmJsonRequest,
  formatCrmAdsSummary,
  formatCrmMatchNoteVi,
  formatHcmDateOnly,
  formatHcmDateTime,
  getOffboardingOriginBadge,
  newIdempotencyKey,
} from "./crm-client-helpers";
import {
  CRM_CHANNEL_LABELS,
  CRM_MEANINGFUL_OUTCOMES,
  CRM_OUTCOME_LABELS,
  CRM_SOURCE_LABELS,
  CRM_STAGE_LABELS,
  isOverdueIso,
  presetIsoOffsetHours,
  presetTodayAfternoonIso,
  presetTomorrowMorningIso,
  toLocalDatetimeInputValue,
  toTelHref,
  toZaloHref,
  vnLocalDatetimeToIso,
} from "./crm-quick-log-popover";
import { CrmProjectFilterCombobox } from "./crm-project-filter-combobox";
import { CrmTagBadge, CrmTagPickerPopover } from "./crm-tag-badge";
import {
  CrmInboxMessageBubble,
  CrmReclaimContextBanner,
  CrmReleaseToQueueControl,
  crmInboxErrorMessage,
  formatPriorityCountdownBadge,
  resolveInboxWindowStatus,
  type CrmCyclePriorityReclaimFields,
  type CrmInboxThreadPayload,
} from "./crm-inbox-workspace";
import { CrmDisputeDialog } from "./crm-dispute-dialog";
import styles from "./crm-shared.module.css";

const TIER_LABELS: Readonly<Record<string, string>> = {
  TIER1_WORKER_ID: "Khớp tự động theo CCCD",
  TIER2_HANDOFF_PHONE: "Khớp theo lịch hẹn SĐT",
  TIER3_MANAGER_RECONCILED: "Quản lý duyệt đối soát",
};

const CONVERSION_STATUS_LABELS: Readonly<Record<string, string>> = {
  WAITING_ENTRY: "Chờ QLDA nhập hồ sơ",
  PENDING_RECONCILE: "Chờ Quản lý đối soát",
  CONFIRMED: "Đã ghi công chính thức",
  REJECTED: "Đã từ chối đối soát",
};

const APPT_KIND_LABELS: Readonly<Record<CrmAppointmentKind, string>> = {
  CALLBACK: "Hẹn gọi lại",
  INTERVIEW: "Hẹn phỏng vấn",
};

const APPT_STATUS_LABELS: Readonly<Record<CrmAppointmentStatus, string>> = {
  SCHEDULED: "Đã lên lịch",
  COMPLETED: "Đã hoàn thành",
  NO_SHOW: "Không đến / Trễ hẹn",
  CANCELLED: "Đã hủy",
};

export function CrmLeadInboxPanel({
  careCycleId,
  contactId,
  phoneMasked,
  hasPhone,
  canManageCrm,
  queueState,
  onMutated,
  initialThread,
}: {
  careCycleId: string;
  contactId: string;
  phoneMasked: boolean;
  hasPhone: boolean;
  canManageCrm: boolean;
  queueState: CrmQueueState;
  onMutated?: () => void;
  initialThread?: CrmInboxThreadPayload | null;
}) {
  const notify = useNotify();
  const [thread, setThread] = useState<CrmInboxThreadPayload | null>(
    initialThread ?? null,
  );
  const [loading, setLoading] = useState(initialThread === undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const [sendingReply, setSendingReply] = useState(false);
  const [sendingZns, setSendingZns] = useState(false);
  const [znsSuccess, setZnsSuccess] = useState<string | null>(null);

  const loadThread = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const res = await crmApiFetch<CrmInboxThreadPayload>(
      `/api/crm/inbox/thread?care_cycle_id=${encodeURIComponent(careCycleId)}&limit=15`,
    );
    setLoading(false);
    if (!res.ok) {
      setLoadError(crmInboxErrorMessage(res.code, res.message));
      setThread(null);
      return;
    }
    setThread(res.data);
  }, [careCycleId]);

  useEffect(() => {
    if (initialThread !== undefined) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setZnsSuccess(null);
        setReplyText("");
        void loadThread();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [careCycleId, initialThread, loadThread]);

  const windowStatus = useMemo(
    () => (thread ? resolveInboxWindowStatus(thread) : null),
    [thread],
  );

  const canInteract = canManageCrm || (!phoneMasked && queueState === "ASSIGNED");
  const canReply = Boolean(
    thread?.conversation && windowStatus?.canSendMessage && canInteract,
  );
  const canSendZns = Boolean(hasPhone && !phoneMasked && canInteract);

  const handleSendQuickReply = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!thread?.conversation) return;
    const text = replyText.trim();
    if (!text) return;
    setSendingReply(true);
    const key = newIdempotencyKey("drawer_msg");
    const res = await crmJsonRequest<Record<string, unknown>>(
      `/api/crm/inbox/conversations/${thread.conversation.conversation_id}/messages`,
      {
        method: "POST",
        idempotencyKey: key,
        body: {
          body_text: text,
          content_type: "TEXT",
          idempotency_key: key,
        },
      },
    );
    setSendingReply(false);
    if (!res.ok) {
      notify.error({
        title: "Chưa gửi được tin nhắn",
        description: crmInboxErrorMessage(res.code, res.message),
      });
      return;
    }
    setReplyText("");
    notify.success({ title: "Đã gửi tin nhắn tới ứng viên" });
    await loadThread();
    onMutated?.();
  };

  const handleSendZnsInvite = async () => {
    setSendingZns(true);
    setZnsSuccess(null);
    const key = newIdempotencyKey("drawer_zns");
    const res = await crmJsonRequest<Record<string, unknown>>(
      "/api/crm/inbox/zns-invite",
      {
        method: "POST",
        idempotencyKey: key,
        body: {
          care_cycle_id: careCycleId,
          contact_id: contactId,
          channel_account_id:
            thread?.conversation?.channel_kind === "ZALO_OA"
              ? thread.conversation.channel_account_id
              : undefined,
          idempotency_key: key,
        },
      },
    );
    setSendingZns(false);
    if (!res.ok) {
      notify.error({
        title: "Gửi lời mời ZNS thất bại",
        description: crmInboxErrorMessage(res.code, res.message),
      });
      return;
    }
    const msg = "Đã gửi lời mời tư vấn Zalo OA (ZNS) thành công.";
    setZnsSuccess(msg);
    notify.success({ title: msg });
    await loadThread();
    onMutated?.();
  };

  const recentMessages = thread?.messages ? thread.messages.slice(-8) : [];

  return (
    <section
      className="rounded-2xl border border-border bg-surface p-4 space-y-3"
      data-testid="drawer-inbox-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <MessageSquare className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-[var(--navy)]">
            Hội thoại Zalo OA / FB
          </h3>
          {thread?.conversation ? (
            <StatusBadge tone="info">
              {thread.conversation.channel_kind === "ZALO_OA" ? "Zalo OA" : "Facebook"}
            </StatusBadge>
          ) : null}
        </div>
        {thread?.conversation ? (
          <Link
            href={`/crm/inbox?conversationId=${thread.conversation.conversation_id}`}
            data-testid="drawer-open-full-inbox-link"
            className="inline-flex min-h-9 items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-3 py-1 text-xs font-semibold text-primary hover:bg-primary/15"
          >
            <span>Mở trong Hộp thư đầy đủ</span>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        ) : null}
      </div>

      {loading ? (
        <div className="h-20 animate-pulse rounded-xl bg-surface-muted" />
      ) : loadError ? (
        <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
          {loadError}
        </p>
      ) : thread?.conversation ? (
        <div className="space-y-2.5">
          {windowStatus ? (
            <div
              className={cn(
                "flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs font-medium",
                windowStatus.tone === "expired"
                  ? "border-rose-500/35 bg-rose-500/10 text-rose-800 dark:text-rose-200"
                  : windowStatus.tone === "handover"
                    ? "border-amber-500/35 bg-amber-500/10 text-amber-900 dark:text-amber-200"
                    : "border-emerald-500/35 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200",
              )}
            >
              <span>{windowStatus.primaryText}</span>
              {windowStatus.showZnsCta ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  loading={sendingZns}
                  disabled={!canSendZns}
                  data-testid="drawer-zns-invite-btn"
                  onClick={() => void handleSendZnsInvite()}
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Gửi lời mời tư vấn Zalo OA (ZNS)</span>
                </Button>
              ) : null}
            </div>
          ) : null}

          <div
            className="flex max-h-60 flex-col gap-2 overflow-y-auto rounded-xl border border-border bg-surface-muted p-2.5"
            data-testid="drawer-inbox-messages"
          >
            {recentMessages.length === 0 ? (
              <p className="py-3 text-center text-xs text-muted">
                Chưa có tin nhắn gần đây.
              </p>
            ) : (
              recentMessages.map((msg) => (
                <CrmInboxMessageBubble
                  key={msg.message_id}
                  message={msg}
                  customerFallbackName={thread.conversation?.external_display_name}
                  phoneMasked={thread.phone_masked}
                />
              ))
            )}
          </div>

          <form
            onSubmit={(e) => void handleSendQuickReply(e)}
            data-testid="drawer-inbox-reply-form"
            className="flex items-center gap-2"
          >
            <input
              type="text"
              disabled={!canReply || sendingReply}
              data-testid="drawer-inbox-reply-input"
              aria-label="Trả lời nhanh qua Zalo OA hoặc Facebook"
              placeholder={
                canReply
                  ? "Nhắn nhanh tới ứng viên..."
                  : "Nhận chăm sóc hoặc mở lại cửa sổ ZNS để nhắn tin"
              }
              className="min-h-10 min-w-0 flex-1 rounded-xl border border-border bg-surface px-3 py-1.5 text-xs text-foreground"
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={sendingReply}
              disabled={!canReply || !replyText.trim()}
              data-testid="drawer-inbox-reply-send"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Gửi</span>
            </Button>
          </form>
        </div>
      ) : (
        <div
          className="space-y-2.5 rounded-xl border border-dashed border-border bg-surface-muted p-3 text-xs"
          data-testid="drawer-zns-empty-state"
        >
          <p className="text-muted">
            Ứng viên chưa có hội thoại Zalo OA / Facebook Fanpage. Gửi lời mời ZNS kèm nút kết nối để mở luồng chat OA.
          </p>
          {znsSuccess ? (
            <p className="flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{znsSuccess}</span>
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={sendingZns}
              disabled={!canSendZns}
              data-testid="drawer-zns-invite-btn"
              onClick={() => void handleSendZnsInvite()}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Gửi lời mời tư vấn Zalo OA (ZNS)</span>
            </Button>
            {!canSendZns ? (
              <span className="text-[11px] text-muted">
                {phoneMasked || (!canManageCrm && queueState !== "ASSIGNED")
                  ? "Nhận chăm sóc hồ sơ trước khi gửi ZNS."
                  : "Cần có số điện thoại hợp lệ để gửi ZNS."}
              </span>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}

export function CrmLeadDrawer({
  careCycleId,
  orderedIds = [],
  catalogs,
  access,
  initialFocusSection,
  initialDetail,
  initialReleaseOpen = false,
  initialStopCareOpen = false,
  onClose,
  onSelectCycleId,
  onMutated,
}: {
  careCycleId: string | null;
  orderedIds?: readonly string[];
  catalogs: CrmCatalogs | null;
  access: CrmAccess | null;
  initialFocusSection?: "convert" | null;
  initialDetail?: CrmCareCycleDetail | null;
  initialReleaseOpen?: boolean;
  initialStopCareOpen?: boolean;
  onClose: () => void;
  onSelectCycleId?: (nextId: string) => void;
  onMutated: () => void;
}) {
  const notify = useNotify();
  const [detail, setDetail] = useState<CrmCareCycleDetail | null>(
    initialDetail ?? null,
  );
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const skipInitialDetailFetchRef = useRef(initialDetail !== undefined);

  // Interaction log form state
  const [channel, setChannel] = useState<CrmAttemptChannel>("CALL");
  const [direction, setDirection] = useState<CrmAttemptDirection>("OUTBOUND");
  const [outcome, setOutcome] = useState<CrmAttemptOutcome>("CONNECTED_INTERESTED");
  const [nextStage, setNextStage] = useState<string>("");
  const [nextDueInput, setNextDueInput] = useState<string>("");
  const [summaryNote, setSummaryNote] = useState<string>("");
  const [markDnc, setMarkDnc] = useState(false);
  const [dncReason, setDncReason] = useState("");
  const [savingAttempt, setSavingAttempt] = useState(false);

  const convertSectionRef = useRef<HTMLElement | null>(null);
  const cccdInputRef = useRef<HTMLInputElement | null>(null);
  const tier1ProjectSelectRef = useRef<HTMLButtonElement | null>(null);

  // Convert block (Tier 1 CCCD 12-digit / linked CCCD_12 handoff)
  const [cccd, setCccd] = useState("");
  const [displayName, setDisplayName] = useState(() => initialDetail?.contact.full_name ?? "");
  const [tier1Dob, setTier1Dob] = useState("");
  const [tier1Gender, setTier1Gender] = useState(() => {
    const g = (initialDetail?.contact.gender ?? "").trim().toUpperCase();
    if (g === "MALE" || g === "NAM") return "MALE";
    if (g === "FEMALE" || g === "NỮ" || g === "NU") return "FEMALE";
    if (g === "OTHER" || g === "KHÁC" || g === "KHAC") return "OTHER";
    return "";
  });
  const [tier1Phone, setTier1Phone] = useState("");
  const [tier1Address, setTier1Address] = useState("");
  const [tier1ProjectId, setTier1ProjectId] = useState(
    () =>
      initialDetail?.cycle.target_project_id ??
      initialDetail?.contact.desired_project_id ??
      "",
  );
  const [tier1ProjectError, setTier1ProjectError] = useState<string | null>(null);
  const [tier1Note, setTier1Note] = useState("");
  const [savingTier1, setSavingTier1] = useState(false);

  // Callback / Interview appointment form
  const [apptKind, setApptKind] = useState<CrmAppointmentKind>("INTERVIEW");
  const [apptAtInput, setApptAtInput] = useState(() =>
    toLocalDatetimeInputValue(new Date(presetTodayAfternoonIso())),
  );
  const [apptProjectId, setApptProjectId] = useState("");
  const [apptHandoffPhone, setApptHandoffPhone] = useState("");
  const [apptNote, setApptNote] = useState("");
  const [savingAppt, setSavingAppt] = useState(false);
  const [disputeOpen, setDisputeOpen] = useState(false);
  const [acknowledgingMismatch, setAcknowledgingMismatch] = useState(false);

  const [claiming, setClaiming] = useState(false);
  const [tagging, setTagging] = useState(false);

  // Stop-Care Proposal state
  const [stopCareOpen, setStopCareOpen] = useState(initialStopCareOpen);
  const [stopCareReason, setStopCareReason] = useState<CrmAgentStopCareReasonCode>(
    CRM_AGENT_STOP_CARE_REASON_CODES[0],
  );
  const [stopCareNote, setStopCareNote] = useState("");
  const [stopCareBusy, setStopCareBusy] = useState(false);

  const loadDetail = useCallback(async (id: string) => {
    setLoading(true);
    setLoadError(null);
    const res = await crmApiFetch<CrmCareCycleDetail>(`/api/crm/leads/${id}`);
    setLoading(false);
    if (!res.ok) {
      setDetail(null);
      setLoadError(res.message);
      return;
    }
    setDetail(res.data);
    // Sync form defaults from loaded record
    const primaryPhone =
      res.data.phones.find((p) => p.is_primary)?.phone_normalized ??
      res.data.phones[0]?.phone_normalized ??
      "";
    const defaultProj =
      res.data.cycle.target_project_id ?? res.data.contact.desired_project_id ?? "";
    const normalizedGender = (() => {
      const g = (res.data.contact.gender ?? "").trim().toUpperCase();
      if (g === "MALE" || g === "NAM") return "MALE";
      if (g === "FEMALE" || g === "NỮ" || g === "NU") return "FEMALE";
      if (g === "OTHER" || g === "KHÁC" || g === "KHAC") return "OTHER";
      return "";
    })();
    setDisplayName(res.data.contact.full_name);
    setTier1Dob("");
    setTier1Gender(normalizedGender);
    setTier1Phone("");
    setTier1Address("");
    setTier1ProjectId(defaultProj);
    setTier1ProjectError(null);
    setApptProjectId(defaultProj);
    setApptHandoffPhone(res.data.cycle.phone_masked ? "" : primaryPhone);
    setApptAtInput(toLocalDatetimeInputValue(new Date(presetTodayAfternoonIso())));
    setNextStage("");
    setNextDueInput("");
    setSummaryNote("");
    setMarkDnc(false);
    setDncReason("");
    setCccd("");
    setTier1Note("");
    setApptNote("");
    setStopCareOpen(false);
    setStopCareReason(CRM_AGENT_STOP_CARE_REASON_CODES[0]);
    setStopCareNote("");
  }, []);

  useEffect(() => {
    if (!careCycleId) return;
    if (skipInitialDetailFetchRef.current) {
      skipInitialDetailFetchRef.current = false;
      return;
    }
    let active = true;
    void (async () => {
      await Promise.resolve();
      if (active) await loadDetail(careCycleId);
    })();
    return () => {
      active = false;
    };
  }, [careCycleId, loadDetail]);

  useEffect(() => {
    if (!detail || initialFocusSection !== "convert") return;
    const timer = setTimeout(() => {
      convertSectionRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
      (cccdInputRef.current ?? tier1ProjectSelectRef.current)?.focus();
    }, 60);
    return () => clearTimeout(timer);
  }, [detail, initialFocusSection]);

  const navIndex = useMemo(() => {
    if (!careCycleId || orderedIds.length === 0) return -1;
    return orderedIds.indexOf(careCycleId);
  }, [careCycleId, orderedIds]);

  const prevId = navIndex > 0 ? orderedIds[navIndex - 1] : null;
  const nextId =
    navIndex >= 0 && navIndex < orderedIds.length - 1 ? orderedIds[navIndex + 1] : null;

  const projectNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of catalogs?.projects ?? []) {
      map.set(p.project_id, p.display_name);
    }
    return map;
  }, [catalogs]);

  const primaryPhone = useMemo(() => {
    if (!detail || detail.cycle.phone_masked) return null;
    return (
      detail.phones.find((p) => p.is_primary)?.phone_normalized ??
      detail.phones[0]?.phone_normalized ??
      null
    );
  }, [detail]);

  const maskedPhoneDisplay = useMemo(() => {
    if (!detail) return "—";
    if (!detail.cycle.phone_masked) return primaryPhone ?? "Chưa có SĐT";
    const first = detail.phones[0]?.phone_normalized;
    return first || "09****xxxx";
  }, [detail, primaryPhone]);

  const timelineItems = useMemo(() => {
    if (!detail) return [];
    type Entry = {
      id: string;
      atIso: string;
      kind: "SOURCE" | "ATTEMPT" | "APPOINTMENT" | "CONVERSION";
      title: string;
      subtitle: string | null;
      tone: "neutral" | "primary" | "warning" | "success" | "danger";
    };
    const list: Entry[] = [];
    for (const src of detail.lead_sources) {
      const srcAds = formatCrmAdsSummary({
        rawContext: src.raw_context,
      });
      const srcSubtitleParts = [
        srcAds?.pageName ? `Trang: ${srcAds.pageName}` : null,
        srcAds?.entryTypeLabel ?? null,
        srcAds?.headline ? `Quảng cáo: ${srcAds.headline}` : null,
      ].filter((part): part is string => Boolean(part));
      list.push({
        id: `src-${src.lead_source_id}`,
        atIso: src.captured_at,
        kind: "SOURCE",
        title: `Nguồn: ${CRM_SOURCE_LABELS[src.source_channel] ?? src.source_channel}`,
        subtitle:
          srcSubtitleParts.length > 0 ? srcSubtitleParts.join(" · ") : null,
        tone: "primary",
      });
    }
    for (const att of detail.attempts) {
      const outcomeLabel = formatCrmAttemptOutcomeLabel(att.outcome_code);
      const chLabel = CRM_CHANNEL_LABELS[att.channel] ?? att.channel;
      list.push({
        id: `att-${att.attempt_id}`,
        atIso: att.created_at,
        kind: "ATTEMPT",
        title: `${chLabel} (${att.direction === "INBOUND" ? "Khách gọi/nhắn" : "Gọi/nhắn ra"}) · ${outcomeLabel}`,
        subtitle: [
          att.actor_display_name,
          att.summary_note,
          att.next_action_due_at
            ? `Hẹn: ${formatHcmDateTime(att.next_action_due_at)}`
            : null,
        ]
          .filter(Boolean)
          .join(" — "),
        tone: att.is_meaningful_two_way ? "success" : "neutral",
      });
    }
    for (const appt of detail.appointments) {
      const proj = appt.target_project_id
        ? projectNameById.get(appt.target_project_id) ?? appt.target_project_id
        : null;
      list.push({
        id: `appt-${appt.appointment_id}`,
        atIso: appt.scheduled_at,
        kind: "APPOINTMENT",
        title: `${APPT_KIND_LABELS[appt.appointment_kind]} · ${APPT_STATUS_LABELS[appt.status]}`,
        subtitle: [proj, appt.note].filter(Boolean).join(" — ") || null,
        tone:
          appt.status === "COMPLETED"
            ? "success"
            : appt.status === "NO_SHOW" || appt.status === "CANCELLED"
              ? "danger"
              : "warning",
      });
    }
    for (const cv of detail.conversions) {
      const proj = cv.target_project_id
        ? projectNameById.get(cv.target_project_id) ?? cv.target_project_id
        : null;
      list.push({
        id: `conv-${cv.conversion_id}`,
        atIso: cv.confirmed_at ?? cv.reconciled_at ?? cv.protection_expires_at,
        kind: "CONVERSION",
        title: `${TIER_LABELS[cv.match_tier] ?? cv.match_tier} · ${CONVERSION_STATUS_LABELS[cv.status] ?? cv.status}`,
        subtitle: [
          proj,
          cv.handoff_note,
          formatCrmMatchNoteVi(cv.match_confidence_note),
          formatCrmMatchNoteVi(cv.reconcile_reason),
        ]
          .filter(Boolean)
          .join(" — "),
        tone: cv.status === "CONFIRMED" ? "success" : cv.status === "REJECTED" ? "danger" : "warning",
      });
    }
    return list.sort((a, b) => Date.parse(b.atIso) - Date.parse(a.atIso));
  }, [detail, projectNameById]);

  const handleCopyPhone = async () => {
    if (!primaryPhone) return;
    try {
      await navigator.clipboard.writeText(primaryPhone);
      notify.success({ title: "Đã sao chép số điện thoại" });
    } catch {
      notify.error({ title: "Không sao chép được số điện thoại" });
    }
  };

  const canManageCrm = Boolean(access?.can_manage_crm);

  const selectableStages = useMemo(
    () =>
      canManageCrm
        ? CRM_MUTABLE_STAGES
        : CRM_MUTABLE_STAGES.filter((st) => st !== "CLOSED_NO_CONVERT"),
    [canManageCrm],
  );

  const selectableOutcomes = useMemo(
    () =>
      canManageCrm
        ? CRM_ATTEMPT_OUTCOMES
        : CRM_ATTEMPT_OUTCOMES.filter((code) => code !== "CONNECTED_DO_NOT_CONTACT"),
    [canManageCrm],
  );

  const handleClaim = async () => {
    if (!detail || !canManageCrm) return;
    setClaiming(true);
    const key = newIdempotencyKey("claim");
    const res = await crmJsonRequest<{ affected_count: number }>("/api/crm/leads/assign", {
      method: "POST",
      body: {
        action: "CLAIM",
        care_cycle_ids: [detail.cycle.care_cycle_id],
        pool_bucket: "ALL",
        idempotency_key: key,
      },
      idempotencyKey: key,
    });
    setClaiming(false);
    if (!res.ok) {
      notify.error({ title: "Nhận chăm sóc thất bại", description: res.message });
      return;
    }
    if (res.data.affected_count === 0) {
      notify.warning({ title: "Lead này vừa được nhân viên khác nhận" });
    } else {
      notify.success({ title: "Đã nhận chăm sóc lead" });
    }
    await loadDetail(detail.cycle.care_cycle_id);
    onMutated();
  };

  const handleProposeStopCare = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!detail) return;
    setStopCareBusy(true);
    const key = newIdempotencyKey("propose_stop");
    const res = await crmJsonRequest<ManageStopCareResult>("/api/crm/leads/stop-care", {
      method: "POST",
      idempotencyKey: key,
      body: {
        action: "PROPOSE_STOP_CARE",
        care_cycle_ids: [detail.cycle.care_cycle_id],
        reason_code: stopCareReason,
        note: stopCareNote.trim() || null,
        idempotency_key: key,
      },
    });
    setStopCareBusy(false);
    if (!res.ok) {
      notify.error({
        title: "Chưa gửi được đề xuất ngừng chăm sóc",
        description: res.message,
      });
      return;
    }
    notify.success({
      title: "Đã gửi đề xuất ngừng chăm sóc",
      description: "Quản lý sẽ xem xét và duyệt tại mục Quản lý CRM.",
    });
    setStopCareOpen(false);
    setStopCareNote("");
    await loadDetail(detail.cycle.care_cycle_id);
    onMutated();
  };

  const handleCancelStopCareProposal = async () => {
    if (!detail) return;
    setStopCareBusy(true);
    const key = newIdempotencyKey("cancel_stop");
    const res = await crmJsonRequest<ManageStopCareResult>("/api/crm/leads/stop-care", {
      method: "POST",
      idempotencyKey: key,
      body: {
        action: "CANCEL_STOP_CARE_PROPOSAL",
        care_cycle_ids: [detail.cycle.care_cycle_id],
        idempotency_key: key,
      },
    });
    setStopCareBusy(false);
    if (!res.ok) {
      notify.error({
        title: "Chưa hủy được đề xuất ngừng chăm sóc",
        description: res.message,
      });
      return;
    }
    notify.success({ title: "Đã hủy đề xuất ngừng chăm sóc" });
    await loadDetail(detail.cycle.care_cycle_id);
    onMutated();
  };

  const handleToggleTag = async (tagId: string, nextSelected: boolean) => {
    if (!detail) return;
    const existing = (detail.cycle.tags ?? []).map((t) => t.tag_id);
    const nextIds = nextSelected
      ? Array.from(new Set([...existing, tagId]))
      : existing.filter((id) => id !== tagId);

    setTagging(true);
    const key = newIdempotencyKey("tag");
    const res = await crmJsonRequest<{ updated_count: number }>("/api/crm/leads/tags", {
      method: "POST",
      body: {
        care_cycle_ids: [detail.cycle.care_cycle_id],
        tag_ids: nextIds,
        mode: "SET",
        idempotency_key: key,
      },
      idempotencyKey: key,
    });
    setTagging(false);
    if (!res.ok) {
      notify.error({ title: "Không cập nhật được tag", description: res.message });
      return;
    }
    await loadDetail(detail.cycle.care_cycle_id);
    onMutated();
  };

  const saveAttempt = async (advanceAfter: boolean) => {
    if (!detail) return;
    setSavingAttempt(true);
    const nextActionDueAt = nextDueInput ? vnLocalDatetimeToIso(nextDueInput) : null;
    const isDnc = canManageCrm && (markDnc || outcome === "CONNECTED_DO_NOT_CONTACT");
    const safeOutcome: CrmAttemptOutcome =
      !canManageCrm && outcome === "CONNECTED_DO_NOT_CONTACT"
        ? "CONNECTED_NOT_INTERESTED"
        : outcome;
    const safeNextStage =
      !canManageCrm && nextStage === "CLOSED_NO_CONVERT" ? "" : nextStage;
    const key = newIdempotencyKey("attempt");
    const body = {
      expected_version: detail.cycle.version,
      channel,
      direction,
      outcome_code: safeOutcome,
      is_meaningful_two_way: CRM_MEANINGFUL_OUTCOMES.has(safeOutcome),
      summary_note: summaryNote.trim() ? summaryNote.trim() : null,
      next_action_due_at: nextActionDueAt,
      new_stage: (safeNextStage || null) as CrmMutableStage | null,
      mark_do_not_contact: isDnc,
      dnc_reason: isDnc ? dncReason.trim() || summaryNote.trim() || "Ngừng liên hệ" : null,
      idempotency_key: key,
    };

    const res = await crmJsonRequest<Record<string, unknown>>(
      `/api/crm/leads/${detail.cycle.care_cycle_id}/attempts`,
      { method: "POST", body, idempotencyKey: key },
    );
    setSavingAttempt(false);
    if (!res.ok) {
      notify.error({ title: "Chưa lưu được tương tác", description: res.message });
      if (res.code === "VERSION_CONFLICT") {
        await loadDetail(detail.cycle.care_cycle_id);
        onMutated();
      }
      return;
    }

    notify.success({ title: "Đã lưu tương tác chăm sóc" });
    onMutated();
    if (advanceAfter && nextId && onSelectCycleId) {
      onSelectCycleId(nextId);
    } else {
      await loadDetail(detail.cycle.care_cycle_id);
    }
  };

  const linkedWorkerProfile = detail?.linked_worker_profile ?? null;
  const hasLinkedCccd12 = Boolean(linkedWorkerProfile?.has_cccd_12);

  const handleSaveTier1 = async () => {
    if (!detail) return;
    const projectId = tier1ProjectId.trim();
    if (!projectId) {
      const msg = "Vui lòng chọn dự án bàn giao vào làm.";
      setTier1ProjectError(msg);
      notify.error({ title: "Thiếu dự án bàn giao", description: msg });
      return;
    }
    setTier1ProjectError(null);

    let body: Record<string, unknown>;
    const key = newIdempotencyKey("tier1");
    if (hasLinkedCccd12) {
      body = {
        use_linked_worker_cccd: true,
        cccd: null,
        display_name: null,
        target_project_id: projectId,
        note: tier1Note.trim() || null,
        idempotency_key: key,
      };
    } else {
      const digits = cccd.replace(/[\s.-]+/g, "");
      if (!/^[0-9]{12}$/.test(digits) || digits === "000000000000") {
        notify.error({ title: "CCCD không hợp lệ", description: "Vui lòng nhập đủ 12 chữ số CCCD." });
        return;
      }
      if (!displayName.trim()) {
        notify.error({ title: "Thiếu họ tên công nhân" });
        return;
      }
      if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(tier1Dob.trim())) {
        notify.error({
          title: "Thiếu ngày sinh",
          description: "Vui lòng nhập ngày sinh hợp lệ trước khi bàn giao sang dự án.",
        });
        return;
      }
      if (!tier1Gender.trim()) {
        notify.error({
          title: "Thiếu giới tính",
          description: "Vui lòng chọn giới tính trước khi bàn giao sang dự án.",
        });
        return;
      }
      body = {
        cccd: digits,
        display_name: displayName.trim(),
        date_of_birth: tier1Dob.trim(),
        gender: tier1Gender.trim(),
        phone: tier1Phone.trim() || null,
        address: tier1Address.trim() || null,
        target_project_id: projectId,
        note: tier1Note.trim() || null,
        idempotency_key: key,
      };
    }

    setSavingTier1(true);
    const res = await crmJsonRequest<CrmTier1CccdConvertResult>(
      `/api/crm/leads/${detail.cycle.care_cycle_id}/convert-tier1`,
      {
        method: "POST",
        body,
        idempotencyKey: key,
      },
    );
    setSavingTier1(false);
    if (!res.ok) {
      if (res.code === "TARGET_PROJECT_REQUIRED") {
        setTier1ProjectError(res.message);
      }
      notify.error({ title: "Bàn giao QLDA chưa thành công", description: res.message });
      return;
    }
    notify.success({
      title: res.data.worker_code
        ? `Đã bàn giao hồ sơ ${res.data.worker_code} cho QLDA`
        : "Đã bàn giao QLDA tiếp nhận",
    });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("bi:crm-notifications-changed"));
    }
    await loadDetail(detail.cycle.care_cycle_id);
    onMutated();
  };

  const handleSaveAppointment = async () => {
    if (!detail) return;
    const scheduledIso = vnLocalDatetimeToIso(apptAtInput);
    if (!scheduledIso) {
      notify.error({ title: "Vui lòng chọn thời gian hẹn" });
      return;
    }
    setSavingAppt(true);
    const key = newIdempotencyKey("appt");
    const res = await crmJsonRequest<Record<string, unknown>>(
      `/api/crm/leads/${detail.cycle.care_cycle_id}/appointments`,
      {
        method: "POST",
        body: {
          appointment_kind: apptKind,
          status: "SCHEDULED",
          scheduled_at: scheduledIso,
          target_project_id: apptProjectId || null,
          handoff_phone:
            apptKind === "INTERVIEW" ? apptHandoffPhone.trim() || null : null,
          note: apptNote.trim() || null,
          idempotency_key: key,
        },
        idempotencyKey: key,
      },
    );
    setSavingAppt(false);
    if (!res.ok) {
      notify.error({ title: "Chưa lưu được lịch hẹn", description: res.message });
      return;
    }
    notify.success({
      title:
        apptKind === "INTERVIEW"
          ? "Đã đặt lịch hẹn phỏng vấn"
          : "Đã tạo lịch hẹn gọi lại",
    });
    if (apptKind === "INTERVIEW" && typeof window !== "undefined") {
      window.dispatchEvent(new Event("bi:crm-notifications-changed"));
    }
    setApptNote("");
    await loadDetail(detail.cycle.care_cycle_id);
    onMutated();
  };

  const handleUpdateApptStatus = async (
    appt: CrmAppointment,
    nextStatus: CrmAppointmentStatus,
  ) => {
    if (!detail) return;
    const key = newIdempotencyKey("apstat");
    const res = await crmJsonRequest<Record<string, unknown>>(
      `/api/crm/leads/${detail.cycle.care_cycle_id}/appointments`,
      {
        method: "POST",
        body: {
          appointment_id: appt.appointment_id,
          expected_version: appt.version,
          appointment_kind: appt.appointment_kind,
          status: nextStatus,
          scheduled_at: appt.scheduled_at,
          target_project_id: appt.target_project_id,
          target_industrial_park_id: appt.target_industrial_park_id,
          handoff_phone: appt.handoff_phone_normalized,
          note: appt.note,
          idempotency_key: key,
        },
        idempotencyKey: key,
      },
    );
    if (!res.ok) {
      notify.error({ title: "Không cập nhật được lịch hẹn", description: res.message });
      return;
    }
    notify.success({ title: `Đã cập nhật: ${APPT_STATUS_LABELS[nextStatus]}` });
    await loadDetail(detail.cycle.care_cycle_id);
    onMutated();
  };

  const handleAcknowledgeDrawerMismatch = async () => {
    if (!detail || acknowledgingMismatch) return;
    setAcknowledgingMismatch(true);
    const key = newIdempotencyKey("drawer_ack_mismatch");
    const res = await crmJsonRequest<AcknowledgeIntakeMismatchResult>(
      `/api/crm/leads/${detail.cycle.care_cycle_id}/acknowledge-mismatch`,
      {
        method: "POST",
        idempotencyKey: key,
        body: { idempotency_key: key },
      },
    );
    setAcknowledgingMismatch(false);
    if (!res.ok) {
      notify.error({
        title: "Chưa xác nhận được kết quả tiếp nhận",
        description: res.message,
      });
      return;
    }
    notify.success({
      title: "Đã đồng ý kết quả tiếp nhận — hoàn tất hồ sơ",
    });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("bi:crm-notifications-changed"));
    }
    onMutated();
    await loadDetail(detail.cycle.care_cycle_id);
  };

  const [recheckingDispute, setRecheckingDispute] = useState(false);

  const handleRecheckDrawerDispute = async () => {
    if (!detail || recheckingDispute) return;
    setRecheckingDispute(true);
    const key = newIdempotencyKey("drawer_recheck_dispute");
    const res = await crmJsonRequest<CrmRecheckCycleDisputeResult>(
      `/api/crm/leads/${detail.cycle.care_cycle_id}/recheck-dispute`,
      {
        method: "POST",
        idempotencyKey: key,
        body: { idempotency_key: key },
      },
    );
    setRecheckingDispute(false);
    if (!res.ok) {
      notify.error({
        title: "Chưa kiểm tra lại được trạng thái khiếu nại",
        description: res.message,
      });
      return;
    }
    if (res.data.settled) {
      notify.success({
        title:
          res.data.outcome === "CLOSED_NO_CONVERT"
            ? "Khiếu nại đã được giải quyết"
            : "Thông tin khiếu nại đã được sửa đúng!",
        description:
          res.data.outcome === "CLOSED_NO_CONVERT"
            ? "Hồ sơ đã hoàn tất xử lý và được ẩn khỏi cột Chờ dự án tiếp nhận."
            : "Dự án và nguồn tuyển trên hồ sơ NLĐ đã khớp — hệ thống đã ghi công và ẩn thẻ khỏi danh sách chờ.",
      });
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("bi:crm-notifications-changed"));
      }
      onMutated();
      onClose();
      return;
    }
    notify.info({
      title: "Thông tin tiếp nhận chưa thay đổi khớp",
      description:
        "Dự án hoặc nguồn tuyển trên hồ sơ NLĐ vẫn chưa khớp với thông tin CRM chỉ định.",
    });
    await loadDetail(detail.cycle.care_cycle_id);
  };

  const latestConversion = detail?.conversions[0] ?? null;
  const canOpenDisputeFromCycle = Boolean(
    detail &&
      (detail.cycle.stage === "PENDING_INTAKE" ||
        detail.conversions.some(
          (conv) =>
            conv.match_tier !== "TIER2_HANDOFF_PHONE" &&
            (conv.status === "WAITING_ENTRY" ||
              conv.status === "PENDING_RECONCILE" ||
              conv.status === "CONFIRMED"),
        )),
  );
  const hasWorkerBanner = Boolean(
    detail && (detail.contact.worker_id || detail.contact.worker_code || latestConversion),
  );
  const canEditCycle = Boolean(
    detail && detail.cycle.queue_state === "ASSIGNED",
  );
  const canMutateDrawerTags = Boolean(
    detail &&
      canActorMutateCycleTags({
        canManageCrm: Boolean(access?.can_manage_crm),
        queueState: detail.cycle.queue_state,
        phoneMasked: detail.cycle.phone_masked,
      }),
  );
  const canSaveAttempt = Boolean(
    detail && detail.cycle.queue_state !== "CLOSED" &&
    (!detail.cycle.phone_masked || access?.can_manage_crm),
  );
  const canReleaseToQueue = Boolean(
    detail &&
      detail.cycle.queue_state === "ASSIGNED" &&
      !detail.cycle.archived_to_stop_care &&
      (canManageCrm || !detail.cycle.phone_masked),
  );
  const isArchivedStopCare = Boolean(detail?.cycle.archived_to_stop_care);
  const hasStopCareProposal = Boolean(
    detail?.cycle.stop_care_proposed_at && !isArchivedStopCare,
  );
  const canProposeStopCare = Boolean(
    detail &&
      detail.cycle.queue_state === "ASSIGNED" &&
      !isArchivedStopCare &&
      !hasStopCareProposal &&
      !canManageCrm &&
      !detail.cycle.phone_masked,
  );
  const hasOffboardingInfo = Boolean(
    detail &&
      (detail.cycle.offboarding_last_project_name ||
        detail.cycle.offboarding_last_off_date ||
        detail.cycle.offboarding_leave_reason),
  );
  const cyclePhase4 = detail?.cycle as
    | (CrmCareCycleDetail["cycle"] & CrmCyclePriorityReclaimFields)
    | undefined;
  const priorityBadge = useMemo(
    () => formatPriorityCountdownBadge(cyclePhase4),
    [cyclePhase4],
  );
  const originBadge = detail
    ? getOffboardingOriginBadge(
        detail.cycle.offboarding_origin_kind,
        detail.cycle.offboarding_partner_name,
      )
    : null;
  const latestAdsSummary = useMemo(() => {
    if (!detail) return null;
    const sortedSources = [...detail.lead_sources].sort((a, b) =>
      b.captured_at.localeCompare(a.captured_at),
    );
    let fallback: ReturnType<typeof formatCrmAdsSummary> = null;
    for (const src of sortedSources) {
      const summary = formatCrmAdsSummary({ rawContext: src.raw_context });
      if (!summary) continue;
      if (summary.headline) return summary;
      if (!fallback) fallback = summary;
    }
    return fallback;
  }, [detail]);

  return (
    <>
    <Dialog.Root
      open={Boolean(careCycleId)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          data-ui-overlay-motion="true"
          className={styles.drawerOverlay}
        />
        <Dialog.Content
          data-ui-drawer-motion="right"
          aria-describedby={undefined}
          className={styles.drawerContent}
        >
          <div className={styles.drawerHeader}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Dialog.Title className="truncate text-base font-semibold text-[var(--navy)] sm:text-lg">
                  {detail ? detail.contact.full_name : "Chi tiết hồ sơ lead 360°"}
                </Dialog.Title>
                {detail ? (
                  <>
                    <StatusBadge
                      tone={
                        detail.cycle.stage === "CONVERTED"
                          ? "success"
                          : detail.cycle.stage === "PENDING_INTAKE"
                            ? "warning"
                            : detail.cycle.stage === "CLOSED_NO_CONVERT"
                              ? "danger"
                              : detail.cycle.stage === "INTERVIEW_SCHEDULED"
                                ? "primary"
                                : "info"
                      }
                    >
                      {CRM_STAGE_LABELS[detail.cycle.stage]}
                    </StatusBadge>
                    {detail.cycle.queue_state === "QUEUED" ? (
                      <StatusBadge tone="warning">Kho Lead chung</StatusBadge>
                    ) : null}
                    {hasStopCareProposal ? (
                      <StatusBadge
                        tone="warning"
                        dot
                        dataTestId="crm-drawer-stop-care-proposed-badge"
                        className="border-orange-500/40 bg-orange-500/15 text-orange-800 dark:text-orange-200"
                      >
                        Đề xuất ngừng chăm sóc
                      </StatusBadge>
                    ) : null}
                    {isArchivedStopCare ? (
                      <StatusBadge tone="danger" dot>
                        Kho Ngừng chăm sóc
                      </StatusBadge>
                    ) : null}
                    {detail.cycle.latest_source_channel ? (
                      <StatusBadge tone="neutral">
                        {CRM_SOURCE_LABELS[detail.cycle.latest_source_channel]}
                      </StatusBadge>
                    ) : null}
                    {latestAdsSummary?.pageName ? (
                      <StatusBadge
                        tone="info"
                        dataTestId="crm-drawer-page-badge"
                      >
                        {latestAdsSummary.pageName}
                      </StatusBadge>
                    ) : null}
                    {latestAdsSummary?.headline ? (
                      <StatusBadge
                        tone="primary"
                        dataTestId="crm-drawer-ads-badge"
                        className="max-w-[22rem] truncate"
                      >
                        Quảng cáo: {latestAdsSummary.headline}
                      </StatusBadge>
                    ) : null}
                    {originBadge ? (
                      <StatusBadge tone={originBadge.tone}>
                        {originBadge.label}
                        {originBadge.detail ? ` · ${originBadge.detail}` : ""}
                      </StatusBadge>
                    ) : null}
                    {priorityBadge ? (
                      <StatusBadge
                        tone={priorityBadge.tone}
                        dot
                        dataTestId="crm-priority-badge"
                      >
                        {priorityBadge.label}
                      </StatusBadge>
                    ) : detail.cycle.assignment_origin ===
                      "PRIORITY_OFFBOARDING_VENDOR_PM" ? (
                      <StatusBadge
                        tone="info"
                        dot
                        dataTestId="crm-assignment-origin-badge"
                      >
                        {formatCrmAssignmentOriginLabel(
                          detail.cycle.assignment_origin,
                        )}
                      </StatusBadge>
                    ) : null}
                    {detail.cycle.reapplied_after_dnc ? (
                      <StatusBadge tone="danger">Khách chủ động ứng tuyển lại</StatusBadge>
                    ) : null}
                  </>
                ) : null}
              </div>
              {detail?.protection_expires_at ? (
                <p className="mt-0.5 text-xs text-muted">
                  Bảo hộ nguồn tới{" "}
                  <span className={cn("font-medium text-foreground", styles.tabular)}>
                    {formatHcmDateTime(detail.protection_expires_at)}
                  </span>
                  {detail.cycle.assigned_display_name
                    ? ` · Phụ trách: ${detail.cycle.assigned_display_name}`
                    : ""}
                </p>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {orderedIds.length > 1 && navIndex >= 0 && onSelectCycleId ? (
                <div className="inline-flex items-center rounded-full border border-border bg-surface px-1 py-0.5">
                  <button
                    type="button"
                    disabled={!prevId}
                    onClick={() => prevId && onSelectCycleId(prevId)}
                    aria-label="Hồ sơ trước"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full text-foreground hover:bg-surface-hover disabled:opacity-40"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className={cn("px-1.5 text-xs font-medium text-muted", styles.tabular)}>
                    {navIndex + 1} / {orderedIds.length}
                  </span>
                  <button
                    type="button"
                    disabled={!nextId}
                    onClick={() => nextId && onSelectCycleId(nextId)}
                    aria-label="Hồ sơ tiếp theo"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full text-foreground hover:bg-surface-hover disabled:opacity-40"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              ) : null}

              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={savingAttempt}
                disabled={!canSaveAttempt}
                onClick={() => saveAttempt(true)}
              >
                <span>Lưu & Qua người tiếp theo</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>

              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Đóng hồ sơ"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border bg-surface text-foreground hover:border-primary hover:text-primary"
                >
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            </div>
          </div>

          <div className={styles.drawerBody}>
            {loading && !detail ? (
              <div className="space-y-3 py-8 text-center text-sm text-muted">
                Đang tải hồ sơ 360°...
              </div>
            ) : loadError ? (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-700 dark:text-rose-200">
                {loadError}
              </div>
            ) : detail ? (
              <div className="space-y-4">
                {hasWorkerBanner
                  ? (() => {
                      const targetProjSuffix = latestConversion?.target_project_id
                        ? ` (${projectNameById.get(latestConversion.target_project_id) ?? latestConversion.target_project_id})`
                        : "";
                      const isTier2PhoneProtectionOnly =
                        latestConversion?.status === "WAITING_ENTRY" &&
                        latestConversion.match_tier === "TIER2_HANDOFF_PHONE" &&
                        detail.cycle.stage !== "PENDING_INTAKE";
                      const isTier1PendingHandoff =
                        latestConversion?.status === "WAITING_ENTRY" &&
                        (latestConversion.match_tier === "TIER1_WORKER_ID" ||
                          detail.cycle.stage === "PENDING_INTAKE");

                      if (isTier2PhoneProtectionOnly) {
                        return (
                          <div
                            data-testid="crm-drawer-tier2-protection-banner"
                            className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-sky-500/35 bg-sky-500/10 px-4 py-3 text-xs text-sky-950 dark:text-sky-100"
                          >
                            <div className="flex items-start gap-2">
                              <Calendar className="mt-0.5 h-4 w-4 shrink-0 text-sky-700 dark:text-sky-300" />
                              <div className="space-y-0.5">
                                <p className="font-semibold">
                                  {detail.contact.worker_code
                                    ? `Hồ sơ NLĐ ${detail.contact.worker_code} · `
                                    : ""}
                                  Đang bảo hộ theo lịch hẹn SĐT{targetProjSuffix}
                                </p>
                                <p className="text-[11px] text-sky-900/90 dark:text-sky-100/90">
                                  Chưa gửi sang danh sách Chờ tiếp nhận của QLDA — Khi ứng viên đồng ý nhận việc, hãy bấm{" "}
                                  <strong>Chốt nhận việc / Bàn giao QLDA</strong> bên dưới.
                                </p>
                              </div>
                            </div>
                          </div>
                        );
                      }

                      if (isTier1PendingHandoff) {
                        return (
                          <div
                            data-testid="crm-drawer-tier1-handoff-banner"
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-900 dark:text-emerald-100"
                          >
                            <div className="flex items-center gap-2">
                              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-300" />
                              <div>
                                <span className="font-semibold">
                                  {detail.contact.worker_code
                                    ? `Đã gắn NLĐ ${detail.contact.worker_code}`
                                    : "Đã bàn giao hồ sơ NLĐ"}
                                </span>
                                <span className="ml-2">
                                  ·{" "}
                                  <strong>
                                    Đã gửi sang danh sách Chờ tiếp nhận từ CRM của QLDA
                                  </strong>
                                  {targetProjSuffix}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      }

                      return (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-900 dark:text-emerald-100">
                          <div className="flex items-center gap-2">
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-300" />
                            <div>
                              <span className="font-semibold">
                                {detail.contact.worker_code
                                  ? `Đã gắn NLĐ ${detail.contact.worker_code}`
                                  : "Đã mở ghi nhận chuyển đổi"}
                              </span>
                              {latestConversion ? (
                                <span className="ml-2">
                                  ·{" "}
                                  {TIER_LABELS[latestConversion.match_tier] ??
                                    latestConversion.match_tier}{" "}
                                  ·{" "}
                                  <strong>
                                    {CONVERSION_STATUS_LABELS[latestConversion.status] ??
                                      latestConversion.status}
                                  </strong>
                                  {targetProjSuffix}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      );
                    })()
                  : null}

                {detail.intake_status?.conversion_status === "PENDING_RECONCILE" ? (
                  <div
                    role="status"
                    data-testid="crm-drawer-intake-mismatch-alert"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/45 bg-amber-500/12 px-4 py-3 text-xs text-amber-950 dark:text-amber-100"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="flex items-center gap-1.5 font-semibold text-rose-800 dark:text-amber-200">
                        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>
                          {detail.intake_status.has_mismatch
                            ? "Lệch thông tin tiếp nhận tại dự án — Cần xác nhận hoặc khiếu nại"
                            : "Hồ sơ tiếp nhận đang chờ đối soát kết quả"}
                        </span>
                      </p>
                      {detail.intake_status.project_mismatch ? (
                        <p>
                          Dự án tiếp nhận thực tế:{" "}
                          <strong className="text-foreground">
                            {detail.intake_status.actual_project_name ?? "—"}
                          </strong>{" "}
                          (dự án CRM chỉ định:{" "}
                          <strong>{detail.intake_status.target_project_name ?? "—"}</strong>)
                        </p>
                      ) : detail.intake_status.actual_project_name ? (
                        <p>
                          Dự án tiếp nhận:{" "}
                          <strong className="text-foreground">
                            {detail.intake_status.actual_project_name}
                          </strong>
                        </p>
                      ) : null}
                      {detail.intake_status.source_mismatch ? (
                        <p>
                          Nguồn tuyển QLDA ghi nhận:{" "}
                          <strong className="text-foreground">
                            {detail.intake_status.actual_recruiter_name ?? "—"}
                          </strong>{" "}
                          (chuyên viên CRM chăm sóc:{" "}
                          <strong>{detail.intake_status.advisor_display_name ?? "—"}</strong>)
                        </p>
                      ) : null}
                      {!detail.intake_status.project_mismatch &&
                      !detail.intake_status.source_mismatch &&
                      detail.intake_status.match_confidence_note ? (
                        <p>{formatCrmMatchNoteVi(detail.intake_status.match_confidence_note)}</p>
                      ) : null}
                      {detail.intake_status.open_dispute_qlda_note ? (
                        <p className="rounded-lg border border-amber-500/30 bg-surface/80 px-2.5 py-1 text-foreground">
                          <strong>Phản hồi QLDA:</strong>{" "}
                          {detail.intake_status.open_dispute_qlda_note}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {!detail.cycle.phone_masked || canManageCrm ? (
                        <button
                          type="button"
                          data-testid="crm-drawer-recheck-dispute-btn"
                          disabled={recheckingDispute || acknowledgingMismatch}
                          aria-label="Kiểm tra lại thông tin khiếu nại và tiếp nhận"
                          title="Kiểm tra xem QLDA đã sửa đúng thông tin tiếp nhận chưa"
                          onClick={() => void handleRecheckDrawerDispute()}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-amber-500/45 bg-surface text-amber-900 transition-colors hover:border-primary hover:text-primary disabled:opacity-50 dark:text-amber-100"
                        >
                          <RefreshCw
                            className={cn(
                              "h-3.5 w-3.5",
                              recheckingDispute && "animate-spin",
                            )}
                            aria-hidden="true"
                          />
                        </button>
                      ) : null}

                      {detail.intake_status.open_dispute_id ? (
                        detail.intake_status.open_dispute_qlda_status ===
                        "DECLINED" ? (
                          <StatusBadge
                            tone="danger"
                            dot
                            dataTestId="crm-drawer-dispute-qlda-declined-badge"
                          >
                            QLDA từ chối xử lý · Chờ xét duyệt
                          </StatusBadge>
                        ) : (
                          <StatusBadge
                            tone="warning"
                            dot
                            dataTestId="crm-drawer-dispute-open-badge"
                          >
                            Đang chờ giải quyết khiếu nại
                          </StatusBadge>
                        )
                      ) : detail.intake_status.can_acknowledge_or_dispute &&
                        (!detail.cycle.phone_masked || canManageCrm) ? (
                        <>
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            loading={acknowledgingMismatch}
                            disabled={acknowledgingMismatch}
                            data-testid="crm-drawer-acknowledge-mismatch-btn"
                            onClick={() => void handleAcknowledgeDrawerMismatch()}
                          >
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Đồng ý kết quả</span>
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={acknowledgingMismatch}
                            data-testid="crm-drawer-mismatch-dispute-btn"
                            onClick={() => setDisputeOpen(true)}
                          >
                            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Khiếu nại ghi công</span>
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {hasStopCareProposal ? (
                  <div
                    role="status"
                    data-testid="crm-drawer-stop-care-banner"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-orange-500/40 bg-orange-500/12 px-4 py-3 text-xs text-orange-950 dark:text-orange-100"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="font-semibold">
                        Đề xuất ngừng chăm sóc
                        {detail.cycle.stop_care_proposed_reason_code
                          ? ` · ${CRM_STOP_CARE_REASON_LABELS[detail.cycle.stop_care_proposed_reason_code]}`
                          : ""}
                      </p>
                      {detail.cycle.stop_care_proposed_note ? (
                        <p className="whitespace-pre-wrap opacity-95">
                          Ghi chú: {detail.cycle.stop_care_proposed_note}
                        </p>
                      ) : null}
                      <p className="text-[11px] opacity-85">
                        Đề xuất lúc {formatHcmDateTime(detail.cycle.stop_care_proposed_at)}
                        {detail.cycle.stop_care_proposed_by_display_name
                          ? ` bởi ${detail.cycle.stop_care_proposed_by_display_name}`
                          : ""}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      loading={stopCareBusy}
                      disabled={stopCareBusy}
                      data-testid="crm-drawer-cancel-stop-care-btn"
                      onClick={() => void handleCancelStopCareProposal()}
                    >
                      Hủy đề xuất
                    </Button>
                  </div>
                ) : null}

                {isArchivedStopCare ? (
                  <div
                    role="status"
                    data-testid="crm-drawer-stop-care-archived-banner"
                    className="flex items-start gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-900 dark:text-rose-200"
                  >
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="font-semibold">
                        Hồ sơ đang nằm trong Kho Ngừng chăm sóc
                        {detail.cycle.stop_care_reason_code
                          ? ` · ${CRM_STOP_CARE_REASON_LABELS[detail.cycle.stop_care_reason_code]}`
                          : ""}
                      </p>
                      {detail.cycle.stop_care_note ? (
                        <p className="whitespace-pre-wrap">{detail.cycle.stop_care_note}</p>
                      ) : null}
                      {detail.cycle.stop_care_at ? (
                        <p className="text-[11px] opacity-85">
                          Chuyển kho lúc {formatHcmDateTime(detail.cycle.stop_care_at)}
                          {detail.cycle.stop_care_by_display_name
                            ? ` bởi ${detail.cycle.stop_care_by_display_name}`
                            : ""}
                        </p>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {detail.contact.do_not_contact ? (
                  <div className="flex items-center gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-800 dark:text-rose-200">
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                    <span>
                      Hồ sơ đang bật <strong>Ngừng liên hệ</strong>
                      {detail.contact.dnc_reason ? ` — ${detail.contact.dnc_reason}` : ""}
                    </span>
                  </div>
                ) : null}

                <CrmReclaimContextBanner cycle={cyclePhase4} />

                <div className={styles.drawerSplit}>
                  {/* LEFT PANE: Profile, Tags, Convert Block */}
                  <div className="space-y-4 min-w-0">
                    <section className="rounded-2xl border border-border bg-surface-muted p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-medium text-muted">Số điện thoại chính</p>
                          <p className={cn("text-base font-bold text-[var(--navy)]", styles.tabular)}>
                            {maskedPhoneDisplay}
                          </p>
                        </div>
                        {detail.cycle.phone_masked && canManageCrm ? (
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            loading={claiming}
                            onClick={handleClaim}
                          >
                            <Lock className="h-3.5 w-3.5" />
                            <span>Nhận chăm sóc để mở số</span>
                          </Button>
                        ) : primaryPhone ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {toTelHref(primaryPhone) ? (
                              <a
                                href={toTelHref(primaryPhone) ?? "#"}
                                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-3 text-xs font-semibold text-on-primary hover:opacity-90"
                              >
                                <Phone className="h-3.5 w-3.5" />
                                <span>Gọi</span>
                              </a>
                            ) : null}
                            {toZaloHref(primaryPhone) ? (
                              <a
                                href={toZaloHref(primaryPhone) ?? "#"}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-xs font-medium text-foreground hover:border-primary hover:text-primary"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                <span>Mở Zalo</span>
                              </a>
                            ) : null}
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={handleCopyPhone}
                            >
                              <Copy className="h-3.5 w-3.5" />
                              <span>Sao chép</span>
                            </Button>
                          </div>
                        ) : null}
                      </div>

                      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-border pt-3 text-xs">
                        <div>
                          <dt className="text-muted">Dự án quan tâm</dt>
                          <dd className="font-medium text-foreground">
                            {detail.cycle.target_project_name ?? "Chưa chọn"}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-muted">KCN</dt>
                          <dd className="font-medium text-foreground">
                            {detail.cycle.target_industrial_park_name ?? "Chưa chọn"}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-muted">Năm sinh / Giới tính</dt>
                          <dd className={cn("font-medium text-foreground", styles.tabular)}>
                            {detail.contact.birth_year ?? "—"} · {detail.contact.gender ?? "—"}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-muted">Khu vực</dt>
                          <dd className="font-medium text-foreground">
                            {detail.contact.area_text ?? "—"}
                          </dd>
                        </div>
                        {detail.contact.demand_note ? (
                          <div className="col-span-2">
                            <dt className="text-muted">Nhu cầu / Ghi chú hồ sơ</dt>
                            <dd className="mt-0.5 text-foreground whitespace-pre-wrap">
                              {detail.contact.demand_note}
                            </dd>
                          </div>
                        ) : null}
                      </dl>

                      {hasOffboardingInfo ? (
                        <dl
                          data-testid="crm-drawer-offboarding-info"
                          className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-border pt-3 text-xs"
                        >
                          {detail.cycle.offboarding_last_project_name ? (
                            <div>
                              <dt className="text-muted">Dự án cũ gần nhất</dt>
                              <dd className="font-medium text-foreground">
                                {detail.cycle.offboarding_last_project_name}
                              </dd>
                            </div>
                          ) : null}
                          {detail.cycle.offboarding_last_off_date ? (
                            <div>
                              <dt className="text-muted">Ngày nghỉ việc</dt>
                              <dd className={cn("font-medium text-foreground", styles.tabular)}>
                                {formatHcmDateOnly(detail.cycle.offboarding_last_off_date)}
                                {detail.cycle.days_since_off !== null &&
                                detail.cycle.days_since_off !== undefined
                                  ? ` (${detail.cycle.days_since_off} ngày)`
                                  : ""}
                              </dd>
                            </div>
                          ) : null}
                          {detail.cycle.offboarding_leave_reason ? (
                            <div className="col-span-2">
                              <dt className="text-muted">Lý do nghỉ việc</dt>
                              <dd className="mt-0.5 text-foreground whitespace-pre-wrap">
                                {detail.cycle.offboarding_leave_reason}
                              </dd>
                            </div>
                          ) : null}
                        </dl>
                      ) : null}

                      <div className="border-t border-border pt-3">
                        <p className="mb-1.5 text-xs font-medium text-muted">Tag chăm sóc</p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(detail.cycle.tags ?? []).map((tag) => (
                            <CrmTagBadge
                              key={tag.tag_id}
                              tag={tag}
                              onRemove={
                                canMutateDrawerTags
                                  ? () => handleToggleTag(tag.tag_id, false)
                                  : undefined
                              }
                            />
                          ))}
                          {canMutateDrawerTags ? (
                            <CrmTagPickerPopover
                              tags={(catalogs?.tags ?? []).filter((t) => t.active !== false)}
                              selectedTagIds={(detail.cycle.tags ?? []).map((t) => t.tag_id)}
                              currentStage={detail.cycle.stage}
                              onToggleTag={handleToggleTag}
                              busy={tagging}
                            />
                          ) : (detail.cycle.tags ?? []).length === 0 ? (
                            <span className="text-xs text-muted">Nhận chăm sóc để gắn tag</span>
                          ) : null}
                        </div>
                      </div>

                      {canProposeStopCare ? (
                        <div className="border-t border-border pt-3 space-y-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={stopCareBusy}
                            data-testid="crm-drawer-propose-stop-care-toggle"
                            onClick={() => setStopCareOpen((v) => !v)}
                            className="w-full border-orange-500/40 text-orange-800 hover:bg-orange-500/10 dark:text-orange-200"
                          >
                            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Đề xuất ngừng chăm sóc</span>
                          </Button>
                          {stopCareOpen ? (
                            <form
                              data-testid="crm-drawer-propose-stop-care-form"
                              onSubmit={(e) => void handleProposeStopCare(e)}
                              className="space-y-2 rounded-xl border border-orange-500/35 bg-surface p-3 text-xs"
                            >
                              <label className="block space-y-1">
                                <span className="font-semibold text-[var(--navy)]">
                                  Lý do đề xuất ngừng chăm sóc *
                                </span>
                                <select
                                  value={stopCareReason}
                                  disabled={stopCareBusy}
                                  data-testid="crm-drawer-stop-care-reason"
                                  onChange={(e) =>
                                    setStopCareReason(
                                      e.target.value as CrmAgentStopCareReasonCode,
                                    )
                                  }
                                  className="w-full border px-2.5 py-2 text-xs"
                                >
                                  {CRM_AGENT_STOP_CARE_REASON_CODES.map((code) => (
                                    <option key={code} value={code}>
                                      {CRM_STOP_CARE_REASON_LABELS[code]}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <label className="block space-y-1">
                                <span className="font-medium text-muted">
                                  Ghi chú ngắn (tối đa 500 ký tự)
                                </span>
                                <textarea
                                  rows={2}
                                  maxLength={500}
                                  disabled={stopCareBusy}
                                  data-testid="crm-drawer-stop-care-note"
                                  value={stopCareNote}
                                  onChange={(e) => setStopCareNote(e.target.value)}
                                  placeholder="Mô tả ngắn lý do đề xuất ngừng chăm sóc..."
                                  className="w-full border px-2.5 py-1.5 text-xs"
                                />
                              </label>
                              <div className="flex flex-wrap items-center justify-end gap-1.5">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  disabled={stopCareBusy}
                                  onClick={() => setStopCareOpen(false)}
                                >
                                  Hủy
                                </Button>
                                <Button
                                  type="submit"
                                  variant="primary"
                                  size="sm"
                                  loading={stopCareBusy}
                                  data-testid="crm-drawer-propose-stop-care-submit"
                                >
                                  Gửi đề xuất ngừng chăm sóc
                                </Button>
                              </div>
                            </form>
                          ) : null}
                        </div>
                      ) : null}

                      {canReleaseToQueue ? (
                        <div className="border-t border-border pt-3">
                          <CrmReleaseToQueueControl
                            key={detail.cycle.care_cycle_id}
                            careCycleId={detail.cycle.care_cycle_id}
                            initialOpen={initialReleaseOpen}
                            onReleased={async () => {
                              onMutated();
                              if (access?.can_manage_crm) {
                                await loadDetail(detail.cycle.care_cycle_id);
                              } else {
                                onClose();
                              }
                            }}
                          />
                        </div>
                      ) : null}
                      {access?.can_operate_leads !== false ? (
                        <div className="border-t border-border pt-3 space-y-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-testid="crm-drawer-open-dispute-btn"
                            disabled={!canOpenDisputeFromCycle}
                            onClick={() => setDisputeOpen(true)}
                            className="w-full"
                          >
                            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Khiếu nại ghi công</span>
                          </Button>
                          {!canOpenDisputeFromCycle ? (
                            <p
                              data-testid="crm-drawer-dispute-step4-note"
                              className="text-[11px] leading-snug text-muted"
                            >
                              Chỉ mở khiếu nại ghi công sau khi đã Chốt nhận việc / Bàn giao QLDA (Bước 4).
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                    </section>

                    {/* Conversion Block: Linked CCCD_12 Handoff or CCCD 12-Digit Convert */}
                    <section
                      ref={convertSectionRef}
                      className="rounded-2xl border border-border bg-surface p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-[var(--navy)]">
                          {hasLinkedCccd12
                            ? "Bàn giao QLDA tiếp nhận"
                            : "Chốt nhận việc theo CCCD (12 số)"}
                        </h3>
                      </div>

                      {!canEditCycle ? (
                        <p className="rounded-xl border border-border bg-surface-muted px-3 py-2.5 text-xs text-muted">
                          {detail.cycle.queue_state === "QUEUED"
                            ? "Hồ sơ đang ở Kho Lead chung."
                            : "Chu kỳ chăm sóc này đã đóng."}
                        </p>
                      ) : (
                        <div className="space-y-2.5 text-xs">
                          {hasLinkedCccd12 ? (
                            <div
                              data-testid="crm-linked-cccd-summary"
                              className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-950 dark:text-emerald-100"
                            >
                              <p className="font-medium">
                                Đã gắn hồ sơ gốc{" "}
                                <span className={cn("font-semibold", styles.tabular)}>
                                  {linkedWorkerProfile?.worker_code ??
                                    detail.contact.worker_code ??
                                    "—"}
                                </span>
                                {" · CCCD "}
                                <span className={cn("font-semibold", styles.tabular)}>
                                  {linkedWorkerProfile?.national_id_12 ?? "—"}
                                </span>
                                {" · "}
                                <span className="font-semibold">
                                  {linkedWorkerProfile?.display_name ??
                                    detail.contact.full_name}
                                </span>
                              </p>
                            </div>
                          ) : (
                            <div className="space-y-2">
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                <label className="space-y-1">
                                  <span className="font-medium text-muted">
                                    Số CCCD (12 số) *
                                  </span>
                                  <input
                                    ref={cccdInputRef}
                                    type="text"
                                    inputMode="numeric"
                                    maxLength={16}
                                    data-testid="crm-drawer-tier1-cccd"
                                    value={cccd}
                                    onChange={(e) => setCccd(e.target.value)}
                                    placeholder="001200012345"
                                    className={cn(
                                      "w-full border px-3 py-2 text-xs",
                                      styles.tabular,
                                    )}
                                  />
                                </label>
                                <label className="space-y-1">
                                  <span className="font-medium text-muted">
                                    Họ tên trên CCCD *
                                  </span>
                                  <input
                                    type="text"
                                    data-testid="crm-drawer-tier1-name"
                                    value={displayName}
                                    onChange={(e) => setDisplayName(e.target.value)}
                                    className="w-full border px-3 py-2 text-xs"
                                  />
                                </label>
                                <div className="space-y-1">
                                  <label
                                    htmlFor="crm-drawer-tier1-dob"
                                    className="block font-medium text-muted"
                                  >
                                    Ngày sinh *
                                  </label>
                                  <VnDateField
                                    id="crm-drawer-tier1-dob"
                                    data-testid="crm-drawer-tier1-dob"
                                    value={tier1Dob}
                                    onChange={setTier1Dob}
                                    className="w-full border px-2.5 py-1.5 text-xs"
                                  />
                                </div>
                                <label className="space-y-1">
                                  <span className="font-medium text-muted">Giới tính *</span>
                                  <select
                                    data-testid="crm-drawer-tier1-gender"
                                    value={tier1Gender}
                                    onChange={(e) => setTier1Gender(e.target.value)}
                                    className="w-full border px-2.5 py-2 text-xs"
                                  >
                                    <option value="">— Chọn giới tính —</option>
                                    <option value="MALE">Nam</option>
                                    <option value="FEMALE">Nữ</option>
                                    <option value="OTHER">Khác</option>
                                  </select>
                                </label>
                              </div>
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                <label className="space-y-1">
                                  <span className="font-medium text-muted">
                                    SĐT bổ sung (tùy chọn)
                                  </span>
                                  <input
                                    type="tel"
                                    data-testid="crm-drawer-tier1-phone"
                                    value={tier1Phone}
                                    onChange={(e) => setTier1Phone(e.target.value)}
                                    placeholder={
                                      !detail.cycle.phone_masked && detail.phones[0]?.phone_normalized
                                        ? `Mặc định dùng ${detail.phones[0].phone_normalized}`
                                        : "Nhập thêm SĐT khác nếu có"
                                    }
                                    className="w-full border px-2.5 py-1.5 text-xs"
                                  />
                                </label>
                                <label className="space-y-1">
                                  <span className="font-medium text-muted">
                                    Địa chỉ (tùy chọn)
                                  </span>
                                  <input
                                    type="text"
                                    data-testid="crm-drawer-tier1-address"
                                    value={tier1Address}
                                    onChange={(e) => setTier1Address(e.target.value)}
                                    placeholder="Quê quán / nơi ở hiện tại"
                                    className="w-full border px-2.5 py-1.5 text-xs"
                                  />
                                </label>
                              </div>
                            </div>
                          )}

                          <div className="block space-y-1">
                            <label
                              htmlFor="crm-drawer-tier1-project"
                              className="block font-medium text-muted"
                            >
                              Dự án bàn giao vào làm *
                            </label>
                            <CrmProjectFilterCombobox
                              id="crm-drawer-tier1-project"
                              triggerRef={(node) => {
                                tier1ProjectSelectRef.current = node;
                              }}
                              required
                              includeEmptyOption={false}
                              allowClear={false}
                              ariaLabel="Dự án bàn giao vào làm"
                              placeholder="— Chọn dự án bàn giao —"
                              dataTestId="crm-drawer-tier1-project"
                              projects={catalogs?.projects ?? []}
                              value={tier1ProjectId}
                              onChange={(next) => {
                                setTier1ProjectId(next);
                                if (next) setTier1ProjectError(null);
                              }}
                            />
                            {tier1ProjectError ? (
                              <p
                                role="alert"
                                data-testid="crm-drawer-tier1-project-error"
                                className="text-[11px] font-medium text-rose-700 dark:text-rose-300"
                              >
                                {tier1ProjectError}
                              </p>
                            ) : !tier1ProjectId ? (
                              <p
                                data-testid="crm-drawer-tier1-project-hint"
                                className="text-[11px] text-amber-700 dark:text-amber-300"
                              >
                                Vui lòng chọn dự án bàn giao vào làm.
                              </p>
                            ) : null}
                          </div>

                          <input
                            type="text"
                            maxLength={500}
                            data-testid="crm-drawer-tier1-note"
                            value={tier1Note}
                            onChange={(e) => setTier1Note(e.target.value)}
                            placeholder="Ghi chú bàn giao cho QLDA (tùy chọn)..."
                            className="w-full border px-3 py-2 text-xs"
                          />

                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            loading={savingTier1}
                            disabled={savingTier1 || !tier1ProjectId}
                            data-testid="crm-drawer-tier1-submit"
                            onClick={handleSaveTier1}
                            className="w-full"
                          >
                            <UserCheck className="h-4 w-4" />
                            <span>
                              {hasLinkedCccd12
                                ? "Bàn giao QLDA tiếp nhận"
                                : "Chốt nhận việc & Bàn giao QLDA"}
                            </span>
                          </Button>
                        </div>
                      )}
                    </section>
                  </div>

                  {/* RIGHT PANE: Omnichannel Chat / ZNS Invite, Attempt Log, Appointments & Timeline */}
                  <div className="space-y-4 min-w-0">
                    <CrmLeadInboxPanel
                      careCycleId={detail.cycle.care_cycle_id}
                      contactId={detail.contact.contact_id}
                      phoneMasked={detail.cycle.phone_masked}
                      hasPhone={detail.phones.length > 0}
                      canManageCrm={Boolean(access?.can_manage_crm)}
                      queueState={detail.cycle.queue_state}
                      onMutated={() => {
                        void loadDetail(detail.cycle.care_cycle_id);
                        onMutated();
                      }}
                    />

                    <section className="rounded-2xl border border-border bg-surface p-4 space-y-3">
                      <h3 className="text-sm font-semibold text-[var(--navy)]">
                        Ghi nhận cuộc gọi / Zalo & Hẹn gọi lại
                      </h3>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 text-xs">
                        <label className="space-y-1">
                          <span className="font-medium text-muted">Kênh</span>
                          <select
                            value={channel}
                            onChange={(e) => setChannel(e.target.value as CrmAttemptChannel)}
                            className="w-full border px-2.5 py-2 text-xs"
                          >
                            {CRM_ATTEMPT_CHANNELS.map((ch) => (
                              <option key={ch} value={ch}>
                                {CRM_CHANNEL_LABELS[ch]}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="space-y-1">
                          <span className="font-medium text-muted">Chiều</span>
                          <select
                            value={direction}
                            onChange={(e) => setDirection(e.target.value as CrmAttemptDirection)}
                            className="w-full border px-2.5 py-2 text-xs"
                          >
                            <option value="OUTBOUND">Gọi / Nhắn ra</option>
                            <option value="INBOUND">Khách gọi / nhắn</option>
                          </select>
                        </label>
                        <label className="space-y-1">
                          <span className="font-medium text-muted">Giai đoạn mới</span>
                          <select
                            data-testid="crm-drawer-next-stage-select"
                            value={nextStage}
                            onChange={(e) => setNextStage(e.target.value)}
                            className="w-full border px-2.5 py-2 text-xs"
                          >
                            <option value="">Giữ / Tự động</option>
                            {selectableStages.map((st) => (
                              <option key={st} value={st}>
                                {CRM_STAGE_LABELS[st]}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      <label className="block space-y-1 text-xs">
                        <span className="font-medium text-muted">Kết quả liên hệ</span>
                        <select
                          data-testid="crm-drawer-outcome-select"
                          value={outcome}
                          onChange={(e) => setOutcome(e.target.value as CrmAttemptOutcome)}
                          className="w-full border px-2.5 py-2 text-xs"
                        >
                          {selectableOutcomes.map((code) => (
                            <option key={code} value={code}>
                              {CRM_OUTCOME_LABELS[code]}
                            </option>
                          ))}
                        </select>
                      </label>

                      <div className="space-y-1.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-muted">Lịch nhắc gọi lại</span>
                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setNextDueInput(
                                  toLocalDatetimeInputValue(new Date(presetIsoOffsetHours(2))),
                                )
                              }
                              className="rounded-full border border-border bg-surface-muted px-2.5 py-1 text-[11px] hover:border-primary hover:text-primary"
                            >
                              +2 giờ
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setNextDueInput(
                                  toLocalDatetimeInputValue(new Date(presetTodayAfternoonIso())),
                                )
                              }
                              className="rounded-full border border-border bg-surface-muted px-2.5 py-1 text-[11px] hover:border-primary hover:text-primary"
                            >
                              Chiều nay 15:00
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setNextDueInput(
                                  toLocalDatetimeInputValue(new Date(presetTomorrowMorningIso())),
                                )
                              }
                              className="rounded-full border border-border bg-surface-muted px-2.5 py-1 text-[11px] hover:border-primary hover:text-primary"
                            >
                              Sáng mai 09:00
                            </button>
                          </div>
                        </div>
                        <input
                          type="datetime-local"
                          value={nextDueInput}
                          onChange={(e) => setNextDueInput(e.target.value)}
                          className="w-full border px-2.5 py-2 text-xs"
                        />
                      </div>

                      <textarea
                        rows={3}
                        value={summaryNote}
                        onChange={(e) => setSummaryNote(e.target.value)}
                        placeholder="Tóm tắt trao đổi với người lao động..."
                        maxLength={2000}
                        className="w-full border px-3 py-2 text-xs"
                      />

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        {canManageCrm ? (
                          <label className="inline-flex items-center gap-2 text-xs text-rose-700 dark:text-rose-300">
                            <input
                              type="checkbox"
                              data-testid="crm-drawer-mark-dnc-checkbox"
                              checked={markDnc}
                              onChange={(e) => setMarkDnc(e.target.checked)}
                              className="h-4 w-4 rounded border-border accent-rose-600"
                            />
                            <span>Đánh dấu Ngừng liên hệ (khách yêu cầu không gọi lại)</span>
                          </label>
                        ) : (
                          <span className="text-[11px] text-muted">
                            Cần dừng chăm sóc? Dùng nút Đề xuất ngừng chăm sóc ở cột trái.
                          </span>
                        )}
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          loading={savingAttempt}
                          disabled={!canSaveAttempt}
                          onClick={() => saveAttempt(false)}
                        >
                          Lưu tương tác
                        </Button>
                      </div>

                      {canManageCrm && markDnc ? (
                        <input
                          type="text"
                          value={dncReason}
                          onChange={(e) => setDncReason(e.target.value)}
                          placeholder="Lý do ngừng liên hệ..."
                          className="w-full border px-3 py-2 text-xs"
                        />
                      ) : null}
                    </section>

                    {/* Callback / Interview Appointments */}
                    <section className="rounded-2xl border border-border bg-surface p-4 space-y-3">
                      <h3 className="text-sm font-semibold text-[var(--navy)]">
                        Đặt lịch gọi lại &amp; Hẹn phỏng vấn
                      </h3>

                      {canEditCycle ? (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 text-xs">
                          <select
                            aria-label="Loại lịch hẹn"
                            value={apptKind}
                            onChange={(e) =>
                              setApptKind(e.target.value as CrmAppointmentKind)
                            }
                            className="border px-2.5 py-2 text-xs"
                          >
                            <option value="INTERVIEW">Hẹn phỏng vấn</option>
                            <option value="CALLBACK">Hẹn gọi lại</option>
                          </select>
                          <input
                            type="datetime-local"
                            aria-label="Thời gian hẹn"
                            value={apptAtInput}
                            onChange={(e) => setApptAtInput(e.target.value)}
                            className="border px-2.5 py-2 text-xs"
                          />
                          <CrmProjectFilterCombobox
                            ariaLabel="Dự án lịch hẹn"
                            dataTestId="crm-drawer-appt-project"
                            allLabel="Dự án (tùy chọn)"
                            projects={catalogs?.projects ?? []}
                            value={apptProjectId}
                            onChange={setApptProjectId}
                          />
                          {apptKind === "INTERVIEW" ? (
                            <div className="sm:col-span-3">
                              <input
                                type="tel"
                                aria-label="SĐT liên hệ khi đến dự án"
                                value={apptHandoffPhone}
                                onChange={(e) => setApptHandoffPhone(e.target.value)}
                                placeholder="SĐT liên hệ tại dự án (mặc định SĐT chính)"
                                className="w-full border px-2.5 py-2 text-xs"
                              />
                            </div>
                          ) : null}
                          <div className="sm:col-span-2">
                            <input
                              type="text"
                              aria-label="Ghi chú tiếp đón"
                              value={apptNote}
                              onChange={(e) => setApptNote(e.target.value)}
                              placeholder="Ghi chú tiếp đón, điểm hẹn, người đón..."
                              className="w-full border px-2.5 py-2 text-xs"
                            />
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            loading={savingAppt}
                            onClick={handleSaveAppointment}
                          >
                            <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              {apptKind === "INTERVIEW"
                                ? "Đặt lịch phỏng vấn"
                                : "Đặt lịch gọi lại"}
                            </span>
                          </Button>
                        </div>
                      ) : null}

                      {detail.appointments.length > 0 ? (
                        <div className="space-y-2">
                          {detail.appointments.map((appt) => {
                            const overdue =
                              appt.status === "SCHEDULED" && isOverdueIso(appt.scheduled_at);
                            return (
                              <div
                                key={appt.appointment_id}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-muted px-3 py-2 text-xs"
                              >
                                <div>
                                  <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                                    <span>{APPT_KIND_LABELS[appt.appointment_kind]}</span>
                                    <span className={styles.tabular}>
                                      · {formatHcmDateTime(appt.scheduled_at)}
                                    </span>
                                    <StatusBadge
                                      tone={
                                        appt.status === "COMPLETED"
                                          ? "success"
                                          : overdue
                                            ? "danger"
                                            : appt.status === "SCHEDULED"
                                              ? "warning"
                                              : "neutral"
                                      }
                                    >
                                      {overdue ? "Quá hạn" : APPT_STATUS_LABELS[appt.status]}
                                    </StatusBadge>
                                  </div>
                                  {appt.note ? (
                                    <p className="mt-0.5 text-muted">{appt.note}</p>
                                  ) : null}
                                </div>
                                {appt.status === "SCHEDULED" && canEditCycle ? (
                                  <div className="flex items-center gap-1">
                                    <Button
                                      type="button"
                                      variant="soft"
                                      size="sm"
                                      onClick={() => handleUpdateApptStatus(appt, "COMPLETED")}
                                    >
                                      Hoàn thành
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => handleUpdateApptStatus(appt, "NO_SHOW")}
                                    >
                                      Vắng mặt
                                    </Button>
                                  </div>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-xs text-muted">Chưa có lịch hẹn nào.</p>
                      )}
                    </section>

                    {/* Unified Timeline */}
                    <section className="rounded-2xl border border-border bg-surface p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-[var(--navy)]">
                          Dòng thời gian chăm sóc ({timelineItems.length})
                        </h3>
                        <span className="text-[11px] text-muted">
                          Tạo ngày {formatHcmDateOnly(detail.cycle.created_at)}
                        </span>
                      </div>

                      {timelineItems.length === 0 ? (
                        <p className="text-xs text-muted">Chưa có hoạt động nào.</p>
                      ) : (
                        <div className={styles.timelineList}>
                          {timelineItems.map((item) => (
                            <div key={item.id} className={styles.timelineItem}>
                              <span aria-hidden="true" className={styles.timelineDot} />
                              <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                                <span className="font-semibold text-foreground">
                                  {item.title}
                                </span>
                                <span className={cn("text-[11px] text-muted", styles.tabular)}>
                                  {formatHcmDateTime(item.atIso)}
                                </span>
                              </div>
                              {item.subtitle ? (
                                <p className="mt-1 text-xs text-muted whitespace-pre-wrap">
                                  {item.subtitle}
                                </p>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    {detail ? (
      <CrmDisputeDialog
        open={disputeOpen}
        onOpenChange={setDisputeOpen}
        initialPhone={detail.cycle.phone_masked ? "" : (primaryPhone ?? "")}
        initialCareCycleId={
          detail.cycle.phone_masked ? null : detail.cycle.care_cycle_id
        }
        initialCandidateName={detail.contact.full_name}
        initialEntryId={detail.intake_status?.candidate_entry_id ?? null}
        onSubmitted={() => {
          void loadDetail(detail.cycle.care_cycle_id);
          onMutated();
        }}
      />
    ) : null}
    </>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  Calendar,
  CheckCircle2,
  Clock,
  Headset,
  MessageSquare,
  Phone,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  User,
  UserCheck,
  X,
} from "lucide-react";

import {
  canActorMutateCycleTags,
  type CrmAccess,
  type CrmAppointmentKind,
  type CrmCatalogs,
  type CrmLinkedWorkerProfile,
  type CrmPagination,
  type CrmQueueState,
  type CrmStage,
  type CrmTagRef,
  type CrmTier1CccdConvertResult,
} from "@/lib/crm/crm-contract";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { VnDateField } from "@/components/ui/vn-date-field";
import { useNotify } from "@/components/ui/notify-provider";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { cn } from "@/lib/utils";
import {
  crmApiFetch,
  crmJsonRequest,
  formatHcmDateTime,
  newIdempotencyKey,
} from "./crm-client-helpers";
import {
  CRM_STAGE_LABELS,
  presetTomorrowMorningIso,
  toLocalDatetimeInputValue,
  vnLocalDatetimeToIso,
} from "./crm-quick-log-popover";
import type { CrmPageAccessProp } from "./crm-re-engagement-workspace";
import { CrmProjectFilterCombobox } from "./crm-project-filter-combobox";
import {
  CrmStaffFilterCombobox,
  sortCrmAssigneesVi,
} from "./crm-staff-filter-combobox";
import { CrmTagBadge, CrmTagPickerPopover } from "./crm-tag-badge";
import styles from "./crm-inbox.module.css";

export type CrmChannelKind = "ZALO_OA" | "FACEBOOK_PAGE";
export type CrmInboxBucket =
  | "NEEDS_ASSIGNMENT"
  | "BOT_ACTIVE"
  | "HUMAN_ACTIVE"
  | "CAPTURED_OR_CONVERTED"
  | "MY_ASSIGNED"
  | "CLAIMABLE_QUEUE";
export type CrmInboxSenderKind =
  | "INBOUND_CUSTOMER"
  | "OUTBOUND_BOT"
  | "OUTBOUND_AGENT"
  | "OUTBOUND_ZNS"
  | "SYSTEM_EVENT";
export type CrmInboxContentType =
  | "TEXT"
  | "IMAGE"
  | "FILE"
  | "STICKER"
  | "ZNS_INVITE"
  | "POSTBACK";

export type CrmInboxBucketCounts = {
  all?: number;
  needs_assignment?: number;
  bot_active?: number;
  human_active?: number;
  sla_breached?: number;
  captured_or_converted?: number;
  my_assigned?: number;
  claimable_queue?: number;
};

export type CrmInboxConversationItem = {
  conversation_id: string;
  channel_account_id: string;
  channel_kind: CrmChannelKind;
  channel_display_name: string;
  external_account_id: string;
  external_user_id: string;
  external_display_name: string;
  external_avatar_url: string | null;
  contact_id: string;
  contact_full_name: string;
  primary_phone: string | null;
  phone_masked: boolean;
  has_phone: boolean;
  do_not_contact: boolean;
  care_cycle_id: string | null;
  queue_state: CrmQueueState | null;
  stage: CrmStage | null;
  assigned_app_user_id: string | null;
  assigned_display_name: string | null;
  target_project_id: string | null;
  target_project_name: string | null;
  inbound_turn_count: number;
  needs_human_attention: boolean;
  handover_mode: "BOT_ACTIVE" | "HUMAN_TALKING";
  effective_handover_mode: "BOT_ACTIVE" | "HUMAN_TALKING";
  human_active_until: string | null;
  window_free_until: string | null;
  window_api_until: string | null;
  free_window_open: boolean;
  api_window_open: boolean;
  unread_count: number;
  last_customer_message_at: string | null;
  last_outbound_at: string | null;
  first_agent_reply_at: string | null;
  waiting_agent_reply_since: string | null;
  sla_breached: boolean;
  last_message_preview: string | null;
  last_message_at: string;
  version: number;
  tags: CrmTagRef[];
};

export type CrmInboxConversationListPayload = {
  bucket: string;
  bucket_counts: CrmInboxBucketCounts;
  items: CrmInboxConversationItem[];
  pagination: CrmPagination;
};

export type CrmInboxMessage = {
  message_id: string;
  conversation_id: string;
  provider_msg_id: string | null;
  sender_kind: CrmInboxSenderKind;
  sender_app_user_id: string | null;
  sender_display_name: string | null;
  content_type: CrmInboxContentType;
  body_text: string | null;
  attachment_meta: Record<string, unknown>;
  extracted_phone_normalized: string | null;
  delivery_status: "SENT" | "DELIVERED" | "FAILED";
  error_code: string | null;
  created_at: string;
};

export type CrmInboxThreadConversation = {
  conversation_id: string;
  channel_account_id: string;
  channel_kind: CrmChannelKind;
  channel_display_name: string;
  external_account_id: string;
  oa_public_url: string | null;
  has_zns_template: boolean;
  external_user_id: string;
  external_display_name: string;
  external_avatar_url: string | null;
  contact_id: string;
  care_cycle_id: string | null;
  has_phone: boolean;
  inbound_turn_count: number;
  needs_human_attention: boolean;
  handover_mode: "BOT_ACTIVE" | "HUMAN_TALKING";
  effective_handover_mode: "BOT_ACTIVE" | "HUMAN_TALKING";
  human_active_until: string | null;
  window_free_until: string | null;
  window_api_until: string | null;
  unread_count: number;
  last_customer_message_at: string | null;
  last_outbound_at: string | null;
  first_agent_reply_at: string | null;
  waiting_agent_reply_since: string | null;
  last_message_preview: string | null;
  last_message_at: string;
  version: number;
};

export type CrmInboxThreadPayload = {
  conversation: CrmInboxThreadConversation | null;
  messages: CrmInboxMessage[];
  contact: {
    contact_id: string;
    full_name: string;
    desired_project_id: string | null;
    desired_industrial_park_id: string | null;
    do_not_contact: boolean;
    worker_id: string | null;
    phones: Array<{
      contact_phone_id: string;
      phone_normalized: string;
      is_primary: boolean;
      is_shared_phone: boolean;
      active: boolean;
    }>;
    primary_phone: string | null;
  };
  linked_worker_profile?: CrmLinkedWorkerProfile | null;
  cycle: {
    care_cycle_id: string;
    queue_state: CrmQueueState;
    stage: CrmStage;
    assigned_app_user_id: string | null;
    assigned_display_name: string | null;
    assignment_origin?: string | null;
    priority_reclaim_due_at?: string | null;
    previous_assigned_app_user_id?: string | null;
    previous_assigned_display_name?: string | null;
    last_reclaim_reason?: string | null;
    reclaimed_to_pool_count?: number | null;
    target_project_id: string | null;
    target_project_name: string | null;
    next_action_due_at: string | null;
    has_new_inbound_touch: boolean;
    version: number;
    tags: CrmTagRef[];
  } | null;
  free_window_open: boolean;
  api_window_open: boolean;
  human_active: boolean;
  sla_breached: boolean;
  phone_masked: boolean;
};

export type CrmQuickReplySnippet = {
  command: string;
  title: string;
  body: string;
};

export type CrmQuickReplyProjectGroup = {
  project_id: string;
  project_name: string;
  brief_id: string;
  customer_name: string;
  industrial_park_name: string;
  province_name: string;
  snippets: CrmQuickReplySnippet[];
};

export type CrmChannelRoutingMode =
  | "BRANCH_WEIGHTED_POOL"
  | "CUSTOM_AGENT_POOL"
  | "BRANCH_QUEUE_ONLY";

export type CrmChannelAccountItem = {
  channel_account_id: string;
  channel_kind: CrmChannelKind;
  external_account_id: string;
  display_name: string;
  app_id: string | null;
  bot_app_id: string | null;
  has_access_token: boolean | null;
  has_refresh_token: boolean | null;
  token_expires_at: string | null;
  refresh_expires_at: string | null;
  last_refreshed_at: string | null;
  last_refresh_error: string | null;
  zns_invite_template_id: string | null;
  has_zns_template: boolean;
  oa_public_url: string | null;
  branch_id?: string | null;
  branch_code?: string | null;
  branch_name?: string | null;
  routing_mode?: CrmChannelRoutingMode;
  custom_pool_user_ids?: string[];
  route_by_project_branch?: boolean;
  default_project_id?: string | null;
  default_project_name?: string | null;
  active: boolean;
  version: number;
  created_at: string | null;
  updated_at: string | null;
};

export type CrmOmnichannelAnalytics = {
  total_conversations: number;
  zalo_conversations: number;
  facebook_conversations: number;
  phone_captured_count: number;
  sla_breached_open_count: number;
  avg_first_response_seconds: number | null;
};

type AssignConversationResult = {
  claimed: boolean;
  action: string;
  conversation_id: string | null;
  contact_id?: string | null;
  care_cycle_id: string | null;
  assigned_app_user_id?: string | null;
  assigned_display_name?: string | null;
  queue_state?: CrmQueueState | null;
  stage?: CrmStage | null;
  has_phone?: boolean;
  handover_mode?: string;
  human_active_until?: string | null;
  version?: number;
};

type AttachPhoneResult = {
  conversation_id: string;
  contact_id: string;
  care_cycle_id: string | null;
  phone_normalized: string;
  is_shared_phone: boolean;
  has_phone: boolean;
  merged_contact: boolean;
  reassigned_to_protected_owner: boolean;
  assigned_app_user_id: string | null;
  queue_state: CrmQueueState | null;
  stage: CrmStage | null;
};

const INBOX_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  CRM_SELF_RECLAIM_FORBIDDEN:
    "Bạn vừa trả hoặc bị thu hồi hồ sơ này về Kho chung nên không thể tự nhận lại. Vui lòng để nhân sự khác chăm sóc hoặc nhờ Quản lý phân công.",
  CRM_WINDOW_EXPIRED:
    "Đã hết cửa sổ chat tự do (7 ngày). Vui lòng gửi lời mời ZNS để mở lại hội thoại.",
  CONVERSATION_NOT_FOUND: "Không tìm thấy hội thoại.",
  CONVERSATION_ALREADY_CLAIMED:
    "Hội thoại này vừa được nhân sự khác nhận xử lý.",
  CONVERSATION_ALREADY_ASSIGNED:
    "Hội thoại này đã được giao cho nhân sự khác.",
  CHANNEL_ACCOUNT_NOT_FOUND: "Không tìm thấy kênh kết nối Zalo OA / Fanpage.",
  CHANNEL_ACCOUNT_CONFLICT:
    "Kênh này (Loại kênh + External Account ID) đã tồn tại.",
  CHANNEL_INACTIVE: "Kênh Zalo OA / Fanpage này đang bị tạm dừng.",
  CHANNEL_TOKEN_MISSING: "Kênh chưa được cấu hình Access Token.",
  CRM_TOKEN_CRYPTO_NOT_CONFIGURED:
    "Máy chủ chưa cấu hình khóa mã hóa token kênh (CRM_CHANNEL_TOKEN_ENCRYPTION_KEY).",
  CRM_TOKEN_DECRYPT_FAILED:
    "Không giải mã được token kênh. Vui lòng cập nhật lại token trong phần Cài đặt.",
  ZNS_TEMPLATE_NOT_CONFIGURED:
    "Kênh Zalo OA chưa cấu hình Mã mẫu ZNS mời tư vấn (zns_invite_template_id).",
  ZNS_PHONE_NOT_AVAILABLE:
    "Hồ sơ chưa có số điện thoại hợp lệ để gửi lời mời ZNS.",
  ZALO_CS_SEND_FAILED: "Zalo OA từ chối tin nhắn. Vui lòng kiểm tra cửa sổ chat hoặc token.",
  ZALO_ZNS_SEND_FAILED: "Gửi thẻ ZNS qua Zalo OA thất bại. Vui lòng kiểm tra mẫu ZNS hoặc SĐT.",
  FACEBOOK_SEND_FAILED: "Facebook Messenger từ chối tin nhắn. Vui lòng kiểm tra cửa sổ chat hoặc Page Token.",
  CHANNEL_TRANSPORT_ERROR: "Không kết nối được tới máy chủ Zalo OA / Facebook.",
  CHANNEL_SEND_FAILED: "Gửi tin nhắn qua kênh thất bại. Vui lòng thử lại.",
};

export function crmInboxErrorMessage(
  code: string,
  fallbackMessage?: string,
): string {
  return INBOX_ERROR_MESSAGES[code] ?? fallbackMessage ?? `Thao tác thất bại (${code}).`;
}

export function formatDurationVi(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return "—";
  }
  const rounded = Math.round(seconds);
  if (rounded < 60) {
    return `${rounded} giây`;
  }
  const totalMinutes = Math.floor(rounded / 60);
  const remSeconds = rounded % 60;
  if (totalMinutes < 60) {
    return remSeconds > 0 ? `${totalMinutes} phút ${remSeconds} giây` : `${totalMinutes} phút`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  return remMinutes > 0 ? `${hours} giờ ${remMinutes} phút` : `${hours} giờ`;
}

export type CrmCyclePriorityReclaimFields = {
  assignment_origin?: string | null;
  priority_reclaim_due_at?: string | null;
  previous_assigned_app_user_id?: string | null;
  previous_assigned_display_name?: string | null;
  last_reclaim_reason?: string | null;
  reclaimed_to_pool_count?: number | null;
};

export type CrmPriorityCountdownBadge = {
  label: string;
  tone: "info" | "warning" | "danger";
  expired: boolean;
};

export function formatPriorityCountdownBadge(
  cycle: CrmCyclePriorityReclaimFields | null | undefined,
  nowMs = Date.now(),
): CrmPriorityCountdownBadge | null {
  if (!cycle?.priority_reclaim_due_at) return null;
  const dueMs = Date.parse(cycle.priority_reclaim_due_at);
  if (!Number.isFinite(dueMs)) return null;

  const originLabel =
    cycle.assignment_origin === "PRIORITY_OFFBOARDING_RECRUITER"
      ? "Ưu tiên Người tuyển gốc"
      : cycle.assignment_origin === "PRIORITY_WEB_PROJECT_PM"
        ? "Ưu tiên QLDA dự án"
        : cycle.assignment_origin === "PRIORITY_OFFBOARDING_VENDOR_PM"
          ? "Ưu tiên QLDA dự án gần nhất (NLĐ Vendor nghỉ)"
          : "Ưu tiên xử lý";

  const diffMs = dueMs - nowMs;
  if (diffMs <= 0) {
    return {
      label: `${originLabel} · Quá hạn ưu tiên`,
      tone: "danger",
      expired: true,
    };
  }
  const totalHours = Math.floor(diffMs / 3_600_000);
  if (totalHours >= 24) {
    const days = Math.floor(totalHours / 24);
    const remHours = totalHours % 24;
    return {
      label:
        remHours > 0
          ? `${originLabel} · còn ${days} ngày ${remHours} giờ`
          : `${originLabel} · còn ${days} ngày`,
      tone: "info",
      expired: false,
    };
  }
  if (totalHours >= 1) {
    return {
      label: `${originLabel} · còn ${totalHours} giờ`,
      tone: "warning",
      expired: false,
    };
  }
  const mins = Math.max(1, Math.ceil(diffMs / 60_000));
  return {
    label: `${originLabel} · còn ${mins} phút`,
    tone: "warning",
    expired: false,
  };
}

export function formatReclaimReasonLabel(
  reason: string | null | undefined,
): string | null {
  const trimmed = reason?.trim();
  if (!trimmed) return null;
  if (trimmed === "PRIORITY_WINDOW_EXPIRED:PRIORITY_OFFBOARDING_RECRUITER") {
    return "Hết hạn ưu tiên Người tuyển gốc (tự động chuyển về Kho chung)";
  }
  if (trimmed === "PRIORITY_WINDOW_EXPIRED:PRIORITY_WEB_PROJECT_PM") {
    return "Hết hạn ưu tiên QLDA dự án (tự động thu hồi về Kho chung)";
  }
  if (trimmed === "PRIORITY_WINDOW_EXPIRED:PRIORITY_OFFBOARDING_VENDOR_PM") {
    return "Hết hạn ưu tiên QLDA dự án gần nhất (NLĐ Vendor nghỉ · tự động thu hồi về Kho chung)";
  }
  if (trimmed === "RECLAIMED_TO_VENDOR_POOL") {
    return "Thu hồi NLĐ Vendor chưa chăm sóc về Kho Vendor (cấp phát thủ công)";
  }
  if (trimmed.startsWith("PRIORITY_WINDOW_EXPIRED")) {
    return "Hết hạn cửa sổ ưu tiên (tự động thu hồi về Kho chung)";
  }
  if (trimmed === "UNWORKED_OR_PROTECTION_EXPIRED") {
    return "Hết hạn xử lý hoặc bảo hộ nguồn (tự động thu hồi về Kho chung)";
  }
  return trimmed;
}

export function CrmReclaimContextBanner({
  cycle,
}: {
  cycle: CrmCyclePriorityReclaimFields | null | undefined;
}) {
  const reasonText = formatReclaimReasonLabel(cycle?.last_reclaim_reason);
  const previousOwner = cycle?.previous_assigned_display_name?.trim() || null;
  const count = cycle?.reclaimed_to_pool_count ?? 0;
  if (!reasonText && !previousOwner && count <= 0) return null;

  return (
    <div
      role="status"
      data-testid="crm-reclaim-reason-banner"
      className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
    >
      <RotateCcw className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-semibold">
          Hồ sơ từng trả / thu hồi về Kho chung
          {count > 0 ? ` (${count} lần)` : ""}
        </p>
        {previousOwner ? (
          <p className="break-words opacity-95">
            Người phụ trách trước đó:{" "}
            <strong className="font-semibold">{previousOwner}</strong>
          </p>
        ) : null}
        {reasonText ? (
          <p className="break-words opacity-95">Lý do gần nhất: {reasonText}</p>
        ) : null}
      </div>
    </div>
  );
}

export function CrmReleaseToQueueControl({
  careCycleId,
  onReleased,
  initialOpen = false,
  compact = false,
}: {
  careCycleId: string;
  onReleased: (dispatchedCount: number) => void | Promise<void>;
  initialOpen?: boolean;
  compact?: boolean;
}) {
  const notify = useNotify();
  const [open, setOpen] = useState(initialOpen);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const trimmedReason = reason.trim();

  const handleConfirm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (trimmedReason.length < 3) {
      notify.warning({
        title: "Vui lòng nhập lý do trả về Kho chung (tối thiểu 3 ký tự).",
      });
      return;
    }
    setBusy(true);
    const key = newIdempotencyKey("release_queue");
    const res = await crmJsonRequest<{
      affected_count: number;
      dispatched_count?: number;
    }>("/api/crm/leads/assign", {
      method: "POST",
      idempotencyKey: key,
      body: {
        action: "RELEASE_TO_QUEUE",
        care_cycle_ids: [careCycleId],
        reason: trimmedReason,
        idempotency_key: key,
      },
    });
    setBusy(false);
    if (!res.ok) {
      notify.error({
        title: "Chưa trả được hồ sơ về Kho chung",
        description: crmInboxErrorMessage(res.code, res.message),
      });
      return;
    }
    const dispatched = res.data.dispatched_count ?? 0;
    notify.success({
      title:
        dispatched > 0
          ? "Đã trả hồ sơ và tự động chia cho nhân sự khác theo trọng số"
          : "Đã trả hồ sơ về Kho chung",
      description:
        dispatched > 0
          ? undefined
          : "Toàn bộ lịch sử chăm sóc vẫn được giữ nguyên cho nhân sự tiếp nhận sau.",
    });
    setOpen(false);
    setReason("");
    await onReleased(dispatched);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          data-testid="crm-release-to-queue-btn"
          className={cn("min-h-11 md:min-h-9", compact && "w-full")}
          onClick={() => setOpen((v) => !v)}
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Trả về Kho chung</span>
        </Button>
      </div>

      {open ? (
        <form
          onSubmit={(e) => void handleConfirm(e)}
          className="space-y-2 rounded-xl border border-border bg-surface p-2.5 text-xs"
        >
          <label className="block space-y-1">
            <span className="font-semibold text-[var(--navy)]">
              Lý do trả về Kho chung (tối thiểu 3 ký tự) *
            </span>
            <input
              type="text"
              required
              minLength={3}
              maxLength={500}
              disabled={busy}
              data-testid="crm-release-reason-input"
              placeholder="VD: Ứng viên muốn làm KCN khác hoặc chưa nghe máy..."
              className={styles.inputControl}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              className="min-h-11 md:min-h-8"
              onClick={() => {
                setOpen(false);
                setReason("");
              }}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="danger"
              size="sm"
              loading={busy}
              disabled={busy || trimmedReason.length < 3}
              data-testid="crm-release-confirm-btn"
              className="min-h-11 md:min-h-8"
            >
              Xác nhận trả kho
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

export type InboxTabDefinition = {
  bucket: CrmInboxBucket;
  label: string;
  shortLabel?: string;
  countKey: keyof CrmInboxBucketCounts;
};

const SLA_BREACHED_TOOLTIP =
  "Ứng viên nhắn tin quá 10 phút chưa có nhân viên tư vấn phản hồi (tin trả lời tự động của Bot không tính là nhân viên đã trả lời).";

export function getInboxTabsForRole(
  canManageCrm: boolean,
): readonly InboxTabDefinition[] {
  if (canManageCrm) {
    return [
      {
        bucket: "NEEDS_ASSIGNMENT",
        label: "Chưa gán / Cần hỗ trợ",
        shortLabel: "Chờ gán",
        countKey: "needs_assignment",
      },
      {
        bucket: "BOT_ACTIVE",
        label: "Bot đang trả lời",
        shortLabel: "Bot trả lời",
        countKey: "bot_active",
      },
      {
        bucket: "HUMAN_ACTIVE",
        label: "Đang tư vấn",
        shortLabel: "Đang tư vấn",
        countKey: "human_active",
      },
      {
        bucket: "CAPTURED_OR_CONVERTED",
        label: "Đã có SĐT / Chốt việc",
        shortLabel: "Đã chốt SĐT",
        countKey: "captured_or_converted",
      },
    ];
  }
  return [
    {
      bucket: "MY_ASSIGNED",
      label: "Hội thoại của tôi",
      shortLabel: "Hội thoại của tôi",
      countKey: "my_assigned",
    },
  ];
}

export type InboxWindowBannerState = {
  tone: "free" | "handover" | "api" | "expired";
  primaryText: string;
  secondaryText: string | null;
  canSendMessage: boolean;
  showZnsCta: boolean;
};

export function resolveInboxWindowStatus(
  thread: Pick<
    CrmInboxThreadPayload,
    "conversation" | "free_window_open" | "api_window_open" | "human_active"
  >,
  nowMs = Date.now(),
): InboxWindowBannerState {
  const conv = thread.conversation;
  if (!conv) {
    return {
      tone: "expired",
      primaryText: "Chưa có hội thoại Zalo OA / Facebook",
      secondaryText: null,
      canSendMessage: false,
      showZnsCta: true,
    };
  }

  const freeOpen = thread.free_window_open;
  const apiOpen = thread.api_window_open;
  const humanActive = thread.human_active;

  if (!freeOpen && !apiOpen) {
    return {
      tone: "expired",
      primaryText: "Đã hết cửa sổ chat tự do — Gửi lời mời ZNS để mở lại",
      secondaryText: humanActive
        ? "Đang nhường nhân viên tư vấn (Bot tạm dừng)"
        : null,
      canSendMessage: false,
      showZnsCta: true,
    };
  }

  const freeRemainingText = (() => {
    if (!freeOpen || !conv.window_free_until) return null;
    const diffMs = Date.parse(conv.window_free_until) - nowMs;
    if (!Number.isFinite(diffMs) || diffMs <= 0) return "Phiên chat miễn phí · sắp hết";
    const hours = Math.floor(diffMs / 3_600_000);
    if (hours >= 1) {
      return `Phiên chat miễn phí · còn ${hours} giờ`;
    }
    const mins = Math.max(1, Math.ceil(diffMs / 60_000));
    return `Phiên chat miễn phí · còn ${mins} phút`;
  })();

  const apiRemainingText = (() => {
    if (!apiOpen || !conv.window_api_until) return null;
    const diffMs = Date.parse(conv.window_api_until) - nowMs;
    if (!Number.isFinite(diffMs) || diffMs <= 0) return "Trong cửa sổ CSKH 7 ngày";
    const days = Math.max(1, Math.ceil(diffMs / 86_400_000));
    return `Cửa sổ CSKH 7 ngày · còn ${days} ngày`;
  })();

  const humanRemainingMins = (() => {
    if (!humanActive || !conv.human_active_until) return null;
    const diffMs = Date.parse(conv.human_active_until) - nowMs;
    if (!Number.isFinite(diffMs) || diffMs <= 0) return null;
    return Math.max(1, Math.ceil(diffMs / 60_000));
  })();

  if (humanActive) {
    return {
      tone: "handover",
      primaryText: humanRemainingMins
        ? `Đang nhường nhân viên tư vấn (Bot tạm dừng · còn ${humanRemainingMins}p)`
        : "Đang nhường nhân viên tư vấn (Bot tạm dừng)",
      secondaryText: freeRemainingText ?? apiRemainingText,
      canSendMessage: true,
      showZnsCta: false,
    };
  }

  if (freeOpen) {
    return {
      tone: "free",
      primaryText: freeRemainingText ?? "Phiên chat miễn phí",
      secondaryText: null,
      canSendMessage: true,
      showZnsCta: false,
    };
  }

  return {
    tone: "api",
    primaryText: apiRemainingText ?? "Cửa sổ CSKH 7 ngày",
    secondaryText: "Phiên chat miễn phí 24h/48h đã hết · gửi theo chế độ CSKH",
    canSendMessage: true,
    showZnsCta: false,
  };
}

export function extractSlashQuery(text: string): string | null {
  const match = /(?:^|\s)(\/[^\s]*)$/.exec(text);
  return match ? match[1].toLowerCase() : null;
}

export function applyQuickReplySnippet(
  currentText: string,
  snippetBody: string,
): string {
  const cleanSnippet = snippetBody.trim();
  if (!cleanSnippet) return currentText;
  const trimmedRight = currentText.replace(/\s+$/, "");
  if (!trimmedRight) return cleanSnippet;
  if (/(?:^|\s)\/[^\s]*$/.test(trimmedRight)) {
    const replaced = trimmedRight.replace(/(?:^|\s)\/[^\s]*$/, (match) =>
      match.startsWith("/") ? cleanSnippet : `${match[0]}${cleanSnippet}`,
    );
    return replaced;
  }
  return `${trimmedRight}\n${cleanSnippet}`;
}

export function filterQuickReplies(
  groups: readonly CrmQuickReplyProjectGroup[],
  rawQuery: string,
  preferredProjectId?: string | null,
): CrmQuickReplyProjectGroup[] {
  const q = rawQuery.trim().toLowerCase();
  const sorted = [...groups].sort((a, b) => {
    if (preferredProjectId) {
      const aPref = a.project_id === preferredProjectId ? 0 : 1;
      const bPref = b.project_id === preferredProjectId ? 0 : 1;
      if (aPref !== bPref) return aPref - bPref;
    }
    return a.project_name.localeCompare(b.project_name, "vi");
  });

  if (!q || q === "/") {
    return sorted;
  }

  const out: CrmQuickReplyProjectGroup[] = [];
  for (const group of sorted) {
    const groupMatch =
      group.project_name.toLowerCase().includes(q) ||
      group.customer_name.toLowerCase().includes(q) ||
      group.industrial_park_name.toLowerCase().includes(q);
    const matchingSnippets = groupMatch
      ? group.snippets
      : group.snippets.filter(
          (s) =>
            s.command.toLowerCase().includes(q) ||
            s.title.toLowerCase().includes(q) ||
            s.body.toLowerCase().includes(q),
        );
    if (matchingSnippets.length > 0) {
      out.push({ ...group, snippets: matchingSnippets });
    }
  }
  return out;
}

const DELIVERY_STATUS_LABELS: Readonly<Record<string, string>> = {
  SENT: "Đã gửi",
  DELIVERED: "Đã nhận",
  FAILED: "Gửi lỗi",
};

export function CrmInboxMessageBubble({
  message,
  customerFallbackName,
  phoneMasked,
}: {
  message: CrmInboxMessage;
  customerFallbackName?: string | null;
  phoneMasked?: boolean;
}) {
  const kind = message.sender_kind;
  const align =
    kind === "INBOUND_CUSTOMER"
      ? "left"
      : kind === "SYSTEM_EVENT" || kind === "OUTBOUND_ZNS"
        ? "center"
        : "right";

  const senderLabel = (() => {
    switch (kind) {
      case "INBOUND_CUSTOMER":
        return message.sender_display_name || customerFallbackName || "Ứng viên";
      case "OUTBOUND_BOT":
        return "Bot Trợ lý OA (n8n)";
      case "OUTBOUND_AGENT":
        return message.sender_display_name || "Nhân viên CSKH";
      case "OUTBOUND_ZNS":
        return "Thẻ lời mời ZNS";
      case "SYSTEM_EVENT":
        return "Hệ thống";
    }
  })();

  return (
    <div
      className={styles.bubbleRow}
      data-align={align}
      data-sender-kind={kind}
      data-testid={`inbox-bubble-${kind}`}
    >
      {kind !== "SYSTEM_EVENT" ? (
        <div className={styles.bubbleMeta}>
          {kind === "OUTBOUND_BOT" ? (
            <Bot className="h-3 w-3 text-violet-600 dark:text-violet-300" aria-hidden="true" />
          ) : kind === "OUTBOUND_ZNS" ? (
            <Sparkles className="h-3 w-3 text-sky-600 dark:text-sky-300" aria-hidden="true" />
          ) : kind === "OUTBOUND_AGENT" ? (
            <UserCheck className="h-3 w-3 text-primary" aria-hidden="true" />
          ) : (
            <User className="h-3 w-3 text-muted" aria-hidden="true" />
          )}
          <span className="font-semibold text-foreground">{senderLabel}</span>
          <span className={styles.tabular}>{formatHcmDateTime(message.created_at)}</span>
          {(kind === "OUTBOUND_AGENT" || kind === "OUTBOUND_ZNS") && (
            <span
              className={
                message.delivery_status === "FAILED"
                  ? "font-semibold text-rose-600 dark:text-rose-300"
                  : ""
              }
            >
              · {DELIVERY_STATUS_LABELS[message.delivery_status] ?? message.delivery_status}
            </span>
          )}
        </div>
      ) : null}

      <div className={styles.bubbleCard} data-kind={kind}>
        {message.body_text ??
          (message.content_type === "ZNS_INVITE"
            ? "Đã gửi lời mời kết nối Zalo OA (ZNS)"
            : `[${message.content_type}]`)}
        {!phoneMasked && message.extracted_phone_normalized ? (
          <div className="mt-1.5 inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
            <Phone className="h-3 w-3" aria-hidden="true" />
            <span>Đã nhận diện SĐT: {message.extracted_phone_normalized}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

const POLL_INTERVAL_MS = 9000;
const LIST_PAGE_SIZE = 25;

export function CrmInboxWorkspace({
  initialAccess,
  initialConversationId = null,
  initialConversations,
  initialBucketCounts,
  initialThread,
  initialQuickReplies,
  initialQuickRepliesOpen = false,
  initialReleaseOpen = false,
  initialCatalogs,
}: {
  initialAccess: CrmPageAccessProp;
  initialConversationId?: string | null;
  initialConversations?: CrmInboxConversationItem[];
  initialBucketCounts?: CrmInboxBucketCounts;
  initialThread?: CrmInboxThreadPayload | null;
  initialQuickReplies?: CrmQuickReplyProjectGroup[];
  initialQuickRepliesOpen?: boolean;
  initialReleaseOpen?: boolean;
  initialCatalogs?: CrmCatalogs | null;
  initialFullAccess?: CrmAccess | null;
}) {
  const notify = useNotify();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const canManage = initialAccess.canManageCrm;
  const defaultBucket: CrmInboxBucket = canManage ? "NEEDS_ASSIGNMENT" : "MY_ASSIGNED";

  const urlConvId = searchParams?.get("conversationId") ?? initialConversationId ?? null;

  const [bucket, setBucket] = useState<CrmInboxBucket>(defaultBucket);
  const [channelKindFilter, setChannelKindFilter] = useState<CrmChannelKind | "">("");
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [onlySlaBreached, setOnlySlaBreached] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");

  const [conversations, setConversations] = useState<CrmInboxConversationItem[]>(
    initialConversations ?? [],
  );
  const [bucketCounts, setBucketCounts] = useState<CrmInboxBucketCounts>(
    initialBucketCounts ?? {},
  );
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(
    urlConvId ?? initialThread?.conversation?.conversation_id ?? initialConversations?.[0]?.conversation_id ?? null,
  );
  const [mobileView, setMobileView] = useState<"list" | "chat" | "profile">(
    urlConvId || initialThread?.conversation ? "chat" : "list",
  );

  const [thread, setThread] = useState<CrmInboxThreadPayload | null>(
    initialThread ?? null,
  );
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState<string | null>(null);

  const [catalogs, setCatalogs] = useState<CrmCatalogs | null>(initialCatalogs ?? null);
  const sortedAssignees = useMemo(
    () => sortCrmAssigneesVi(catalogs?.crm_assignees ?? []),
    [catalogs?.crm_assignees],
  );
  const telesaleUserIds = useMemo(() => {
    const ids = new Set<string>();
    for (const a of catalogs?.crm_assignees ?? []) {
      if (a.is_telesale) ids.add(a.app_user_id);
    }
    return ids;
  }, [catalogs?.crm_assignees]);

  const tabs = useMemo(() => getInboxTabsForRole(canManage), [canManage]);
  const effectiveBucket: CrmInboxBucket = canManage ? bucket : "MY_ASSIGNED";

  // Composer & Quick Replies
  const [composerText, setComposerText] = useState("");
  const [sendingMsg, setSendingMsg] = useState(false);
  const [quickRepliesOpen, setQuickRepliesOpen] = useState(
    initialQuickRepliesOpen,
  );
  const [quickReplies, setQuickReplies] = useState<CrmQuickReplyProjectGroup[]>(
    initialQuickReplies ?? [],
  );
  const [quickRepliesLoaded, setQuickRepliesLoaded] = useState(
    Boolean(initialQuickReplies),
  );
  const [quickRepliesLoading, setQuickRepliesLoading] = useState(false);
  const [quickReplyFilter, setQuickReplyFilter] = useState("");
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  // Header & Profile mutation states
  const [assignBusy, setAssignBusy] = useState(false);
  const [znsBusy, setZnsBusy] = useState(false);

  // Col 3: Attach Phone
  const [attachPhoneOpen, setAttachPhoneOpen] = useState(false);
  const [attachPhoneValue, setAttachPhoneValue] = useState("");
  const [attachSharedPhone, setAttachSharedPhone] = useState(false);
  const [attachPhoneBusy, setAttachPhoneBusy] = useState(false);

  // Col 3: Tags
  const [taggingBusy, setTaggingBusy] = useState(false);

  // Col 3: Quick Callback / Interview Appointment
  const [apptKind, setApptKind] = useState<CrmAppointmentKind>("INTERVIEW");
  const [apptProjectId, setApptProjectId] = useState("");
  const [apptAtInput, setApptAtInput] = useState(() =>
    toLocalDatetimeInputValue(new Date(presetTomorrowMorningIso())),
  );
  const [apptHandoffPhone, setApptHandoffPhone] = useState("");
  const [apptNote, setApptNote] = useState("");
  const [savingAppt, setSavingAppt] = useState(false);

  // Col 3: Quick Tier 1 CCCD Convert / Linked CCCD_12 Handoff
  const [cccdInput, setCccdInput] = useState("");
  const [tier1Name, setTier1Name] = useState(() => initialThread?.contact.full_name ?? "");
  const [tier1Dob, setTier1Dob] = useState("");
  const [tier1Gender, setTier1Gender] = useState("");
  const [tier1ExtraPhone, setTier1ExtraPhone] = useState("");
  const [tier1ProjectId, setTier1ProjectId] = useState(
    () =>
      initialThread?.cycle?.target_project_id ??
      initialThread?.contact.desired_project_id ??
      "",
  );
  const [tier1ProjectError, setTier1ProjectError] = useState<string | null>(null);
  const [tier1Note, setTier1Note] = useState("");
  const [savingTier1, setSavingTier1] = useState(false);

  const pollBusyRef = useRef(false);
  const listReqSeqRef = useRef(0);
  const threadReqSeqRef = useRef(0);
  const skipInitialListFetchRef = useRef(initialConversations !== undefined);

  // Boot catalogs
  useEffect(() => {
    if (initialCatalogs !== undefined) return;
    let cancelled = false;
    async function boot() {
      const catRes = await crmApiFetch<CrmCatalogs>("/api/crm/catalogs");
      if (cancelled) return;
      if (catRes.ok) setCatalogs(catRes.data);
    }
    void boot();
    return () => {
      cancelled = true;
    };
  }, [initialCatalogs]);

  const loadConversations = useCallback(
    async (opts?: { silent?: boolean }) => {
      const reqSeq = ++listReqSeqRef.current;
      if (!opts?.silent) {
        setListLoading(true);
        setListError(null);
      }
      const params = new URLSearchParams();
      params.set("bucket", effectiveBucket);
      if (channelKindFilter) params.set("channel_kind", channelKindFilter);
      if (canManage && assigneeFilter) {
        params.set("assigned_app_user_id", assigneeFilter);
      }
      if (onlySlaBreached) params.set("only_sla_breached", "true");
      if (appliedSearch.trim()) params.set("search", appliedSearch.trim());
      params.set("page", "1");
      params.set("page_size", String(LIST_PAGE_SIZE));

      const res = await crmApiFetch<CrmInboxConversationListPayload>(
        `/api/crm/inbox/conversations?${params.toString()}`,
      );
      if (reqSeq !== listReqSeqRef.current) return;
      if (!opts?.silent) setListLoading(false);
      if (!res.ok) {
        if (!opts?.silent) {
          setListError(crmInboxErrorMessage(res.code, res.message));
        }
        return;
      }
      setConversations(res.data.items);
      setBucketCounts(res.data.bucket_counts);
    },
    [
      appliedSearch,
      assigneeFilter,
      canManage,
      channelKindFilter,
      effectiveBucket,
      onlySlaBreached,
    ],
  );

  const syncProfileDefaults = useCallback((loaded: CrmInboxThreadPayload) => {
    const defaultProj =
      loaded.cycle?.target_project_id ?? loaded.contact.desired_project_id ?? "";
    setTier1Name(loaded.contact.full_name);
    setTier1Dob("");
    setTier1Gender("");
    setTier1ExtraPhone("");
    setTier1ProjectId(defaultProj);
    setTier1ProjectError(null);
    setApptProjectId(defaultProj);
    setApptHandoffPhone(loaded.phone_masked ? "" : loaded.contact.primary_phone ?? "");
    setAttachPhoneOpen(!loaded.conversation?.has_phone);
    setAttachPhoneValue("");
    setAttachSharedPhone(false);
  }, []);

  const loadThread = useCallback(
    async (conversationId: string, opts?: { silent?: boolean }) => {
      const reqSeq = ++threadReqSeqRef.current;
      if (!opts?.silent) {
        setThreadLoading(true);
        setThreadError(null);
      }
      const res = await crmApiFetch<CrmInboxThreadPayload>(
        `/api/crm/inbox/conversations/${conversationId}?limit=60`,
      );
      if (reqSeq !== threadReqSeqRef.current) return;
      if (!opts?.silent) setThreadLoading(false);
      if (!res.ok) {
        if (!opts?.silent) {
          setThreadError(crmInboxErrorMessage(res.code, res.message));
          setThread(null);
        }
        return;
      }
      setThread(res.data);
      if (!opts?.silent) {
        syncProfileDefaults(res.data);
        const openedConv = res.data.conversation;
        if (typeof window !== "undefined" && openedConv?.conversation_id) {
          setConversations((prev) =>
            prev.map((it) =>
              it.conversation_id === openedConv.conversation_id
                ? { ...it, unread_count: 0 }
                : it,
            ),
          );
          void crmJsonRequest(
            `/api/crm/inbox/conversations/${openedConv.conversation_id}/read`,
            { method: "POST", body: { read_through_at: openedConv.last_message_at } },
          ).catch(() => {});
        }
      }
    },
    [syncProfileDefaults],
  );

  const loadQuickReplies = useCallback(async () => {
    if (quickRepliesLoaded || quickRepliesLoading) return;
    setQuickRepliesLoading(true);
    const res = await crmApiFetch<{ items: CrmQuickReplyProjectGroup[] }>(
      "/api/crm/inbox/quick-replies",
    );
    setQuickRepliesLoading(false);
    if (res.ok) {
      setQuickReplies(res.data.items);
      setQuickRepliesLoaded(true);
    } else {
      notify.error({
        title: "Không tải được Mẫu câu dự án",
        description: crmInboxErrorMessage(res.code, res.message),
      });
    }
  }, [notify, quickRepliesLoaded, quickRepliesLoading]);

  // Single conversation list effect (skip initial run only when hydrated via props; never depend on listError)
  useEffect(() => {
    if (skipInitialListFetchRef.current) {
      skipInitialListFetchRef.current = false;
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadConversations();
    });
    return () => {
      cancelled = true;
    };
  }, [loadConversations]);

  // Load selected thread
  const lastLoadedThreadIdRef = useRef<string | null>(
    initialThread?.conversation?.conversation_id ?? null,
  );
  useEffect(() => {
    if (!selectedConversationId) return;
    if (
      lastLoadedThreadIdRef.current === selectedConversationId &&
      thread?.conversation?.conversation_id === selectedConversationId
    ) {
      return;
    }
    lastLoadedThreadIdRef.current = selectedConversationId;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadThread(selectedConversationId);
    });
    return () => {
      cancelled = true;
    };
  }, [loadThread, selectedConversationId, thread?.conversation?.conversation_id]);

  // Lightweight visibility-aware polling (every 9s ONLY while tab is visible)
  useEffect(() => {
    if (initialConversations !== undefined) return;
    let disposed = false;

    const runSilentPoll = async () => {
      if (disposed || pollBusyRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      pollBusyRef.current = true;
      try {
        await Promise.all([
          loadConversations({ silent: true }),
          selectedConversationId
            ? loadThread(selectedConversationId, { silent: true })
            : Promise.resolve(),
        ]);
      } finally {
        pollBusyRef.current = false;
      }
    };

    const intervalId = setInterval(() => {
      void runSilentPoll();
    }, POLL_INTERVAL_MS);

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        void runSilentPoll();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      disposed = true;
      clearInterval(intervalId);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [initialConversations, loadConversations, loadThread, selectedConversationId]);

  const handleSelectConversation = (conversationId: string) => {
    setSelectedConversationId(conversationId);
    setMobileView("chat");
    setQuickRepliesOpen(false);
    if (pathname) {
      router.replace(`${pathname}?conversationId=${conversationId}`, {
        scroll: false,
      });
    }
  };

  const handleManagerAssign = async (targetUserId: string) => {
    if (!thread?.conversation || !targetUserId) return;
    const isAlreadyAssigned = thread.cycle?.queue_state === "ASSIGNED";
    const action = isAlreadyAssigned ? "REASSIGN" : "ASSIGN";
    setAssignBusy(true);
    const key = newIdempotencyKey("inbox_assign");
    const res = await crmJsonRequest<AssignConversationResult>(
      `/api/crm/inbox/conversations/${thread.conversation.conversation_id}/assign`,
      {
        method: "POST",
        idempotencyKey: key,
        body: {
          action,
          target_app_user_id: targetUserId,
          idempotency_key: key,
        },
      },
    );
    setAssignBusy(false);
    if (!res.ok) {
      notify.error({
        title: "Chưa chỉ định được nhân viên xử lý",
        description: crmInboxErrorMessage(res.code, res.message),
      });
      return;
    }
    notify.success({
      title: res.data.assigned_display_name
        ? `Đã phân công cho ${res.data.assigned_display_name}`
        : "Đã phân công hội thoại thành công",
    });
    await Promise.all([
      loadConversations(),
      loadThread(thread.conversation.conversation_id),
    ]);
  };

  const handleSendMessage = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!thread?.conversation) return;
    const bodyText = composerText.trim();
    if (!bodyText) return;
    setSendingMsg(true);
    const key = newIdempotencyKey("inbox_msg");
    const res = await crmJsonRequest<Record<string, unknown>>(
      `/api/crm/inbox/conversations/${thread.conversation.conversation_id}/messages`,
      {
        method: "POST",
        idempotencyKey: key,
        body: {
          body_text: bodyText,
          content_type: "TEXT",
          idempotency_key: key,
        },
      },
    );
    setSendingMsg(false);
    if (!res.ok) {
      notify.error({
        title: "Gửi tin nhắn thất bại",
        description: crmInboxErrorMessage(res.code, res.message),
      });
      return;
    }
    setComposerText("");
    setQuickRepliesOpen(false);
    await Promise.all([
      loadThread(thread.conversation.conversation_id, { silent: true }),
      loadConversations({ silent: true }),
    ]);
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  };

  const handleSendZnsReopen = async () => {
    if (!thread) return;
    setZnsBusy(true);
    const key = newIdempotencyKey("inbox_zns");
    const res = await crmJsonRequest<Record<string, unknown>>(
      "/api/crm/inbox/zns-invite",
      {
        method: "POST",
        idempotencyKey: key,
        body: {
          care_cycle_id: thread.cycle?.care_cycle_id ?? undefined,
          contact_id: thread.contact.contact_id,
          channel_account_id:
            thread.conversation?.channel_kind === "ZALO_OA"
              ? thread.conversation.channel_account_id
              : undefined,
          idempotency_key: key,
        },
      },
    );
    setZnsBusy(false);
    if (!res.ok) {
      notify.error({
        title: "Gửi lời mời ZNS thất bại",
        description: crmInboxErrorMessage(res.code, res.message),
      });
      return;
    }
    notify.success({ title: "Đã gửi thẻ lời mời Zalo OA (ZNS) cho ứng viên" });
    if (thread.conversation) {
      await Promise.all([
        loadThread(thread.conversation.conversation_id, { silent: true }),
        loadConversations({ silent: true }),
      ]);
    }
  };

  const handleAttachPhone = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!thread?.conversation) return;
    const raw = attachPhoneValue.trim();
    if (!raw) {
      notify.warning({ title: "Vui lòng nhập số điện thoại vừa thu được." });
      return;
    }
    setAttachPhoneBusy(true);
    const key = newIdempotencyKey("attach_phone");
    const res = await crmJsonRequest<AttachPhoneResult>(
      `/api/crm/inbox/conversations/${thread.conversation.conversation_id}/attach-phone`,
      {
        method: "POST",
        idempotencyKey: key,
        body: {
          phone: raw,
          is_shared_phone: attachSharedPhone,
          idempotency_key: key,
        },
      },
    );
    setAttachPhoneBusy(false);
    if (!res.ok) {
      notify.error({
        title: "Không gắn được SĐT",
        description: crmInboxErrorMessage(res.code, res.message),
      });
      return;
    }
    if (res.data.reassigned_to_protected_owner) {
      notify.warning({
        title: `SĐT ${res.data.phone_normalized} đã thuộc hồ sơ đang bảo hộ`,
        description:
          "Hội thoại đã được gộp về nhân viên phụ trách đang giữ quyền bảo hộ theo chính sách.",
      });
    } else if (res.data.merged_contact) {
      notify.success({
        title: `Đã gắn SĐT ${res.data.phone_normalized} và gộp hồ sơ có sẵn`,
      });
    } else {
      notify.success({
        title: `Đã gắn SĐT ${res.data.phone_normalized} vào hồ sơ ứng viên`,
      });
    }
    setAttachPhoneValue("");
    setAttachSharedPhone(false);
    setAttachPhoneOpen(false);
    await Promise.all([
      loadConversations(),
      loadThread(thread.conversation.conversation_id),
    ]);
  };

  const handleToggleTag = async (tagId: string, nextSelected: boolean) => {
    if (!thread?.cycle || !thread.conversation) return;
    const existing = (thread.cycle.tags ?? []).map((t) => t.tag_id);
    const nextIds = nextSelected
      ? Array.from(new Set([...existing, tagId]))
      : existing.filter((id) => id !== tagId);

    setTaggingBusy(true);
    const key = newIdempotencyKey("inbox_tag");
    const res = await crmJsonRequest<{ updated_count: number }>(
      "/api/crm/leads/tags",
      {
        method: "POST",
        idempotencyKey: key,
        body: {
          care_cycle_ids: [thread.cycle.care_cycle_id],
          tag_ids: nextIds,
          mode: "SET",
          idempotency_key: key,
        },
      },
    );
    setTaggingBusy(false);
    if (!res.ok) {
      notify.error({ title: "Không cập nhật được Tag", description: res.message });
      return;
    }
    await Promise.all([
      loadThread(thread.conversation.conversation_id, { silent: true }),
      loadConversations({ silent: true }),
    ]);
  };

  const handleCreateAppointment = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!thread?.cycle || !thread.conversation) return;
    const scheduledIso = vnLocalDatetimeToIso(apptAtInput);
    if (!scheduledIso) {
      notify.warning({ title: "Vui lòng chọn ngày giờ hẹn hợp lệ." });
      return;
    }
    setSavingAppt(true);
    const key = newIdempotencyKey("inbox_appt");
    const res = await crmJsonRequest<Record<string, unknown>>(
      `/api/crm/leads/${thread.cycle.care_cycle_id}/appointments`,
      {
        method: "POST",
        idempotencyKey: key,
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
      },
    );
    setSavingAppt(false);
    if (!res.ok) {
      notify.error({
        title: "Không tạo được lịch hẹn",
        description: crmInboxErrorMessage(res.code, res.message),
      });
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
    await Promise.all([
      loadThread(thread.conversation.conversation_id),
      loadConversations({ silent: true }),
    ]);
  };

  const linkedWorkerProfile = thread?.linked_worker_profile ?? null;
  const hasLinkedCccd12 = Boolean(linkedWorkerProfile?.has_cccd_12);

  const handleConvertTier1 = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!thread?.cycle || !thread.conversation) return;
    const projectId = tier1ProjectId.trim();
    if (!projectId) {
      const msg = "Vui lòng chọn dự án bàn giao vào làm.";
      setTier1ProjectError(msg);
      notify.error({ title: "Thiếu dự án bàn giao", description: msg });
      return;
    }
    setTier1ProjectError(null);

    const key = newIdempotencyKey("inbox_tier1");
    let body: Record<string, unknown>;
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
      const digits = cccdInput.replace(/[\s.-]+/g, "");
      if (!/^[0-9]{12}$/.test(digits) || digits === "000000000000") {
        notify.error({
          title: "CCCD không hợp lệ",
          description: "Vui lòng nhập đủ 12 chữ số CCCD.",
        });
        return;
      }
      if (!tier1Name.trim()) {
        notify.error({ title: "Thiếu họ tên trên CCCD." });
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
        display_name: tier1Name.trim(),
        date_of_birth: tier1Dob.trim(),
        gender: tier1Gender.trim(),
        phone:
          tier1ExtraPhone.trim() ||
          (!thread.phone_masked ? thread.contact.primary_phone : null),
        target_project_id: projectId,
        note: tier1Note.trim() || null,
        idempotency_key: key,
      };
    }

    setSavingTier1(true);
    const res = await crmJsonRequest<CrmTier1CccdConvertResult>(
      `/api/crm/leads/${thread.cycle.care_cycle_id}/convert-tier1`,
      {
        method: "POST",
        idempotencyKey: key,
        body,
      },
    );
    setSavingTier1(false);
    if (!res.ok) {
      if (res.code === "TARGET_PROJECT_REQUIRED") {
        setTier1ProjectError(res.message);
      }
      notify.error({
        title: "Bàn giao QLDA chưa thành công",
        description: crmInboxErrorMessage(res.code, res.message),
      });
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
    setCccdInput("");
    setTier1Note("");
    await Promise.all([
      loadThread(thread.conversation.conversation_id),
      loadConversations({ silent: true }),
    ]);
  };

  const handleComposerChange = (value: string) => {
    setComposerText(value);
    const slash = extractSlashQuery(value);
    if (slash !== null) {
      setQuickReplyFilter(slash);
      setQuickRepliesOpen(true);
      void loadQuickReplies();
    } else if (quickRepliesOpen && quickReplyFilter.startsWith("/")) {
      setQuickRepliesOpen(false);
      setQuickReplyFilter("");
    }
  };

  const handleToggleQuickReplies = () => {
    const next = !quickRepliesOpen;
    setQuickRepliesOpen(next);
    if (next) {
      setQuickReplyFilter("");
      void loadQuickReplies();
    }
  };

  const handlePickQuickReply = (snippet: CrmQuickReplySnippet) => {
    setComposerText((prev) => applyQuickReplySnippet(prev, snippet.body));
    setQuickRepliesOpen(false);
    setQuickReplyFilter("");
    composerRef.current?.focus();
  };

  const windowBanner = useMemo(
    () => (thread ? resolveInboxWindowStatus(thread) : null),
    [thread],
  );

  const filteredQuickReplies = useMemo(
    () =>
      filterQuickReplies(
        quickReplies,
        quickReplyFilter,
        thread?.cycle?.target_project_id ?? thread?.contact.desired_project_id,
      ),
    [quickReplies, quickReplyFilter, thread],
  );

  const canActorReply = Boolean(
    thread?.conversation &&
      windowBanner?.canSendMessage &&
      (canManage ||
        (!thread.phone_masked && thread.cycle?.queue_state === "ASSIGNED")),
  );

  const canMutateTags = Boolean(
    thread?.cycle &&
      canActorMutateCycleTags({
        canManageCrm: canManage,
        queueState: thread.cycle.queue_state,
        phoneMasked: thread.phone_masked,
      }),
  );

  const canConvertOrAppoint = Boolean(
    thread?.cycle &&
      thread.cycle.queue_state === "ASSIGNED" &&
      (canManage || !thread.phone_masked),
  );

  const canAttachPhone = Boolean(
    thread?.conversation &&
      (canManage ||
        (!thread.phone_masked && thread.cycle?.queue_state === "ASSIGNED")),
  );

  const canReleaseToQueue = Boolean(
    thread?.cycle &&
      thread.cycle.queue_state === "ASSIGNED" &&
      (canManage || !thread.phone_masked),
  );

  const priorityBadge = useMemo(
    () => formatPriorityCountdownBadge(thread?.cycle),
    [thread?.cycle],
  );

  const slaBreachedTotal = bucketCounts.sla_breached ?? 0;

  return (
    <PageShell>
      <div className={styles.inboxShell} data-testid="crm-inbox-workspace">
        <PageHeader
          title="Hộp thư OA & Fanpage"
          badge={
            canManage ? (
              <button
                type="button"
                aria-pressed={onlySlaBreached}
                data-testid="inbox-sla-toggle"
                title={SLA_BREACHED_TOOLTIP}
                className={styles.slaToggleBtn}
                onClick={() => {
                  const next = !onlySlaBreached;
                  setOnlySlaBreached(next);
                  if (next && bucket !== "HUMAN_ACTIVE") {
                    setBucket("HUMAN_ACTIVE");
                  }
                }}
              >
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Quá hạn &gt; 10p ({slaBreachedTotal})</span>
              </button>
            ) : slaBreachedTotal > 0 ? (
              <span
                className={styles.slaBadge}
                data-testid="inbox-header-sla-badge"
                title={SLA_BREACHED_TOOLTIP}
              >
                <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                Quá hạn &gt; 10p: {slaBreachedTotal}
              </span>
            ) : null
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={listLoading}
                onClick={() => {
                  void loadConversations();
                  if (selectedConversationId) {
                    void loadThread(selectedConversationId);
                  }
                }}
              >
                <RefreshCw
                  className={cn("h-3.5 w-3.5", listLoading && "animate-spin")}
                  aria-hidden="true"
                />
                <span>Làm mới</span>
              </Button>
              <Link
                href="/crm/leads"
                className={buttonClasses({ variant: "ghost", size: "sm" })}
              >
                Hồ sơ &amp; Chăm sóc
              </Link>
            </div>
          }
        />

        {/* Mobile / Compact View Switcher */}
        <div
          className={styles.mobileViewBar}
          role="tablist"
          aria-label="Chuyển màn hình hộp thư"
          data-testid="inbox-mobile-nav"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mobileView === "list"}
            data-active={mobileView === "list"}
            data-testid="inbox-mobile-tab-list"
            className={styles.mobileViewBtn}
            onClick={() => setMobileView("list")}
          >
            Danh sách ({conversations.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobileView === "chat"}
            data-active={mobileView === "chat"}
            data-testid="inbox-mobile-tab-chat"
            disabled={!selectedConversationId}
            className={styles.mobileViewBtn}
            onClick={() => setMobileView("chat")}
          >
            Khung chat
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobileView === "profile"}
            data-active={mobileView === "profile"}
            data-testid="inbox-mobile-tab-profile"
            disabled={!thread}
            className={styles.mobileViewBtn}
            onClick={() => setMobileView("profile")}
          >
            Hồ sơ 360°
          </button>
        </div>

        {/* 3-Column Split Container */}
        <div className={styles.inboxGrid} data-mobile-view={mobileView}>
          {/* =============================================================== */}
          {/* COL 1: CONVERSATION LIST                                        */}
          {/* =============================================================== */}
          <aside
            className={cn(styles.column, styles.colList)}
            aria-label="Danh sách hội thoại"
            data-testid="inbox-col-list"
          >
            <div className={styles.colHeader}>
              {/* Role-scoped Bucket Tabs (compact 2x2 grid for Managers) */}
              <div
                className={styles.bucketTabs}
                data-single={tabs.length === 1 ? "true" : "false"}
                role="tablist"
                aria-label="Nhóm hội thoại"
                data-testid="inbox-bucket-tabs"
              >
                {tabs.map((tab) => {
                  const selected = effectiveBucket === tab.bucket;
                  const count = bucketCounts[tab.countKey] ?? 0;
                  const hasSlaAlert =
                    tab.bucket === "HUMAN_ACTIVE" && slaBreachedTotal > 0;
                  return (
                    <button
                      key={tab.bucket}
                      type="button"
                      role="tab"
                      title={
                        hasSlaAlert
                          ? `${tab.label} · ${slaBreachedTotal} hội thoại quá hạn > 10p`
                          : tab.label
                      }
                      aria-selected={selected}
                      data-testid={`inbox-bucket-tab-${tab.bucket}`}
                      className={styles.bucketTab}
                      onClick={() => {
                        setBucket(tab.bucket);
                        if (tab.bucket !== "HUMAN_ACTIVE" && tab.bucket !== "MY_ASSIGNED") {
                          setOnlySlaBreached(false);
                        }
                      }}
                    >
                      <span className="truncate">{tab.shortLabel ?? tab.label}</span>
                      <span className="inline-flex shrink-0 items-center gap-1">
                        {hasSlaAlert ? (
                          <span
                            className={styles.slaDot}
                            aria-label={`${slaBreachedTotal} hội thoại quá hạn hơn 10 phút`}
                          />
                        ) : null}
                        <span className={styles.countPill}>{count}</span>
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Filters: Channel, Assignee (Manager), Search */}
              <div className={styles.filterRow}>
                <select
                  aria-label="Lọc theo kênh"
                  data-testid="inbox-channel-filter"
                  className={styles.inputControl}
                  value={channelKindFilter}
                  onChange={(e) =>
                    setChannelKindFilter(e.target.value as CrmChannelKind | "")
                  }
                >
                  <option value="">Tất cả kênh</option>
                  <option value="ZALO_OA">Zalo OA</option>
                  <option value="FACEBOOK_PAGE">Facebook</option>
                </select>

                {canManage ? (
                  <CrmStaffFilterCombobox
                    assignees={sortedAssignees}
                    value={assigneeFilter}
                    onChange={setAssigneeFilter}
                  />
                ) : (
                  <div className="flex items-center justify-end text-[11px] text-muted">
                    Hội thoại được giao
                  </div>
                )}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setAppliedSearch(searchInput);
                }}
                className="flex items-center gap-1.5"
              >
                <div className="relative min-w-0 flex-1">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    aria-label="Tìm tên hoặc SĐT ứng viên"
                    data-testid="inbox-search-input"
                    placeholder="Tìm tên, SĐT (4 số cuối)..."
                    className={cn(styles.inputControl, styles.searchInputControl)}
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                  />
                </div>
                <Button
                  type="submit"
                  variant="outline"
                  size="sm"
                  className={styles.touchBtn}
                >
                  Tìm
                </Button>
              </form>
            </div>

            {/* Conversation Rows */}
            <div className={styles.listScroller}>
              {listError ? (
                <div className="m-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-200">
                  {listError}
                </div>
              ) : listLoading && conversations.length === 0 ? (
                <div className="space-y-2 p-3">
                  <div className="h-16 animate-pulse rounded-xl bg-surface-muted" />
                  <div className="h-16 animate-pulse rounded-xl bg-surface-muted" />
                  <div className="h-16 animate-pulse rounded-xl bg-surface-muted" />
                </div>
              ) : conversations.length === 0 ? (
                <div className="p-6 text-center text-xs text-muted">
                  Chưa có hội thoại nào khớp bộ lọc hiện tại.
                </div>
              ) : (
                conversations.map((item) => {
                  const selected = item.conversation_id === selectedConversationId;

                  return (
                    <div
                      key={item.conversation_id}
                      role="button"
                      tabIndex={0}
                      data-selected={selected}
                      data-sla-breached={item.sla_breached}
                      data-testid={`inbox-conversation-item-${item.conversation_id}`}
                      className={styles.convItem}
                      onClick={() => handleSelectConversation(item.conversation_id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          handleSelectConversation(item.conversation_id);
                        }
                      }}
                    >
                      <div className="flex items-start justify-between gap-2 min-w-0">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-semibold text-[var(--navy)]">
                              {item.external_display_name}
                            </span>
                            <span
                              className={styles.channelBadge}
                              data-kind={item.channel_kind}
                            >
                              {item.channel_kind === "ZALO_OA" ? "Zalo OA" : "Facebook"}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                            <span className={cn("font-mono", styles.tabular)}>
                              {item.primary_phone ??
                                (item.has_phone ? "09****xxxx" : "Chưa có SĐT")}
                            </span>
                            {item.assigned_display_name ? (
                              <span
                                className="inline-flex min-w-0 items-center gap-1 truncate"
                                title={
                                  item.assigned_app_user_id &&
                                  telesaleUserIds.has(item.assigned_app_user_id)
                                    ? "Telesale"
                                    : undefined
                                }
                              >
                                <span>·</span>
                                {item.assigned_app_user_id &&
                                telesaleUserIds.has(item.assigned_app_user_id) ? (
                                  <Headset
                                    className="h-3 w-3 shrink-0 text-primary"
                                    aria-hidden="true"
                                  />
                                ) : null}
                                <span className="truncate">
                                  {item.assigned_display_name}
                                </span>
                              </span>
                            ) : (
                              <span className="font-medium text-amber-700 dark:text-amber-300">
                                · Chưa gán
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <span
                            className={cn("text-[11px] text-muted", styles.tabular)}
                          >
                            {formatHcmDateTime(item.last_message_at)}
                          </span>
                          {item.unread_count > 0 ? (
                            <span className={styles.unreadDot}>
                              {item.unread_count}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      {item.last_message_preview ? (
                        <p className="line-clamp-1 text-xs text-muted">
                          {item.last_message_preview}
                        </p>
                      ) : null}

                      {item.sla_breached ||
                      (item.effective_handover_mode === "BOT_ACTIVE" &&
                        !item.assigned_app_user_id) ||
                      item.tags.length > 0 ? (
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <div className="flex flex-wrap items-center gap-1">
                            {item.sla_breached ? (
                              <span
                                className={styles.slaBadge}
                                title={SLA_BREACHED_TOOLTIP}
                              >
                                Quá hạn &gt; 10p
                              </span>
                            ) : null}
                            {item.effective_handover_mode === "BOT_ACTIVE" &&
                            !item.assigned_app_user_id ? (
                              <StatusBadge tone="info">Bot</StatusBadge>
                            ) : null}
                            {item.tags.slice(0, 2).map((tag) => (
                              <CrmTagBadge key={tag.tag_id} tag={tag} compact />
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          {/* =============================================================== */}
          {/* COL 2: LIVE CHAT THREAD                                         */}
          {/* =============================================================== */}
          <section
            className={cn(styles.column, styles.colChat)}
            aria-label="Khung hội thoại trực tiếp"
            data-testid="inbox-col-chat"
          >
            {!selectedConversationId ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted">
                <MessageSquare className="h-8 w-8 opacity-40" aria-hidden="true" />
                <p className="font-medium text-foreground">
                  Chọn một hội thoại bên trái để bắt đầu tư vấn
                </p>
                <p className="max-w-xs text-xs text-muted">
                  Mọi tin nhắn từ Zalo OA, Facebook Fanpage và Bot n8n đều đồng bộ theo thời gian thực tại đây.
                </p>
              </div>
            ) : threadLoading && !thread ? (
              <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted">
                Đang tải hội thoại...
              </div>
            ) : threadError ? (
              <div className="m-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-700 dark:text-rose-200">
                {threadError}
              </div>
            ) : thread?.conversation ? (
              <>
                {/* Chat Header */}
                <header
                  className={styles.chatHeader}
                  data-testid="inbox-chat-header"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <button
                      type="button"
                      data-testid="inbox-mobile-back-list"
                      aria-label="Quay lại danh sách hội thoại"
                      className={cn(
                        "inline-flex shrink-0 items-center justify-center rounded-full border border-border bg-surface text-foreground lg:hidden",
                        styles.touchBtn,
                        "w-11",
                      )}
                      onClick={() => setMobileView("list")}
                    >
                      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                    </button>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h2 className="truncate text-sm font-bold text-[var(--navy)] sm:text-base">
                          {thread.conversation.external_display_name}
                        </h2>
                        <span
                          className={styles.channelBadge}
                          data-kind={thread.conversation.channel_kind}
                        >
                          {thread.conversation.channel_kind === "ZALO_OA"
                            ? "Zalo OA"
                            : "Facebook"}
                        </span>
                        {thread.sla_breached ? (
                          <span className={styles.slaBadge}>Quá hạn &gt; 10p</span>
                        ) : null}
                      </div>
                      <p className="truncate text-xs text-muted">
                        {thread.conversation.channel_display_name} ·{" "}
                        <span className={cn("font-mono", styles.tabular)}>
                          {thread.contact.primary_phone ?? "Chưa có SĐT"}
                        </span>
                        {thread.cycle?.assigned_display_name
                          ? ` · Phụ trách: ${thread.cycle.assigned_display_name}`
                          : " · Chưa gán phụ trách"}
                      </p>
                    </div>
                  </div>

                  {/* Header Right Controls: Manager Assign Dropdown + Profile toggle */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {canManage ? (
                      <CrmStaffFilterCombobox
                        ariaLabel="Chỉ định / Chuyển nhân viên xử lý"
                        placeholder="Chỉ định / Chuyển nhân viên xử lý"
                        includeEmptyOption={false}
                        allowClear={false}
                        dataTestId="inbox-assign-select"
                        disabled={assignBusy}
                        align="end"
                        className="w-48 sm:w-56"
                        assignees={sortedAssignees}
                        value={thread.cycle?.assigned_app_user_id ?? ""}
                        onChange={(nextAppUserId) => {
                          if (nextAppUserId) {
                            void handleManagerAssign(nextAppUserId);
                          }
                        }}
                      />
                    ) : null}

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className={cn("xl:hidden", styles.touchBtn)}
                      onClick={() => setMobileView("profile")}
                    >
                      Hồ sơ 360°
                    </Button>
                  </div>
                </header>

                {/* Top Interaction-Window Status Strip */}
                {windowBanner ? (
                  <div
                    className={styles.windowStrip}
                    data-tone={windowBanner.tone}
                    data-testid="inbox-window-strip"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{windowBanner.primaryText}</span>
                      {windowBanner.secondaryText ? (
                        <span className="font-normal opacity-90">
                          · {windowBanner.secondaryText}
                        </span>
                      ) : null}
                    </div>
                    {windowBanner.showZnsCta ? (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        loading={znsBusy}
                        disabled={
                          thread.phone_masked || !thread.contact.primary_phone
                        }
                        data-testid="inbox-zns-reopen-btn"
                        className={styles.touchBtn}
                        onClick={() => void handleSendZnsReopen()}
                      >
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Gửi lời mời ZNS</span>
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                {/* Messages Feed */}
                <div
                  className={styles.messagesArea}
                  data-testid="inbox-messages-list"
                >
                  {thread.messages.length === 0 ? (
                    <p className="py-8 text-center text-xs text-muted">
                      Chưa có tin nhắn nào trong hội thoại này.
                    </p>
                  ) : (
                    thread.messages.map((msg) => (
                      <CrmInboxMessageBubble
                        key={msg.message_id}
                        message={msg}
                        customerFallbackName={
                          thread.conversation?.external_display_name
                        }
                        phoneMasked={thread.phone_masked}
                      />
                    ))
                  )}
                  <div ref={messagesEndRef} />
                </div>

                {/* Composer + Quick Replies */}
                <form
                  className={styles.composerWrap}
                  data-testid="inbox-composer-form"
                  onSubmit={(e) => void handleSendMessage(e)}
                >
                  {quickRepliesOpen ? (
                    <div
                      className={styles.quickRepliesPanel}
                      data-testid="inbox-quick-replies-panel"
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
                        <span className="text-xs font-bold text-[var(--navy)]">
                          / Mẫu câu dự án (Lương · Phụ cấp · Ca · Hồ sơ · Đón cổng)
                        </span>
                        <button
                          type="button"
                          aria-label="Đóng mẫu câu dự án"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-muted hover:bg-surface-muted hover:text-foreground"
                          onClick={() => setQuickRepliesOpen(false)}
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      <div className="border-b border-border px-3 py-1.5">
                        <input
                          type="text"
                          aria-label="Lọc mẫu câu dự án"
                          data-testid="inbox-quick-replies-filter"
                          placeholder="Gõ /luong, /phucap, /ca, /hoso, /cong hoặc tên dự án..."
                          className={styles.inputControl}
                          value={quickReplyFilter}
                          onChange={(e) => setQuickReplyFilter(e.target.value)}
                        />
                      </div>
                      <div className={styles.quickRepliesBody}>
                        {quickRepliesLoading ? (
                          <p className="py-4 text-center text-xs text-muted">
                            Đang tải mẫu câu từ tin tuyển dụng...
                          </p>
                        ) : filteredQuickReplies.length === 0 ? (
                          <p className="py-4 text-center text-xs text-muted">
                            Không tìm thấy mẫu câu dự án phù hợp.
                          </p>
                        ) : (
                          filteredQuickReplies.map((group) => (
                            <div key={group.brief_id} className="space-y-1.5">
                              <div className="flex flex-wrap items-center justify-between gap-1 px-1">
                                <span className="text-xs font-bold text-primary">
                                  {group.project_name}
                                </span>
                                <span className="text-[11px] text-muted">
                                  {group.industrial_park_name}, {group.province_name}
                                </span>
                              </div>
                              <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                                {group.snippets.map((snippet) => (
                                  <button
                                    key={`${group.project_id}-${snippet.command}`}
                                    type="button"
                                    data-testid={`inbox-quick-reply-item-${group.project_id}-${snippet.command.slice(1)}`}
                                    className={styles.quickReplyChip}
                                    onClick={() => handlePickQuickReply(snippet)}
                                  >
                                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                                      <span className="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[11px] text-primary">
                                        {snippet.command}
                                      </span>
                                      <span>{snippet.title}</span>
                                    </div>
                                    <span className="line-clamp-2 text-[11px] text-muted">
                                      {snippet.body}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!canActorReply}
                      data-testid="inbox-quick-replies-btn"
                      className={styles.touchBtn}
                      onClick={handleToggleQuickReplies}
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>/ Mẫu câu dự án</span>
                    </Button>
                    {!canActorReply ? (
                      <span className="text-[11px] text-muted">
                        {!windowBanner?.canSendMessage
                          ? "Hết cửa sổ chat 7 ngày — hãy gửi lời mời ZNS"
                          : "Chỉ nhân viên được giao phụ trách mới có thể nhắn tin"}
                      </span>
                    ) : (
                      <span className="text-[11px] text-muted">
                        Gõ <code className="font-mono font-semibold">/</code> để chèn nhanh mẫu câu
                      </span>
                    )}
                  </div>

                  <div className="flex items-end gap-2">
                    <textarea
                      ref={composerRef}
                      rows={2}
                      disabled={!canActorReply || sendingMsg}
                      data-testid="inbox-composer-input"
                      aria-label="Nhập nội dung tin nhắn trả lời ứng viên"
                      placeholder={
                        canActorReply
                          ? "Nhập tin nhắn hoặc gõ /luong, /ca, /cong..."
                          : "Không thể gửi tin nhắn lúc này"
                      }
                      className={styles.composerTextarea}
                      value={composerText}
                      onChange={(e) => handleComposerChange(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey && !quickRepliesOpen) {
                          e.preventDefault();
                          void handleSendMessage(e);
                        }
                      }}
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      size="md"
                      loading={sendingMsg}
                      disabled={!canActorReply || !composerText.trim()}
                      data-testid="inbox-send-btn"
                      className={cn("shrink-0", styles.touchBtn)}
                    >
                      <Send className="h-4 w-4" aria-hidden="true" />
                      <span>Gửi</span>
                    </Button>
                  </div>
                </form>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted">
                Không tìm thấy nội dung hội thoại.
              </div>
            )}
          </section>

          {/* =============================================================== */}
          {/* COL 3: 360° PROFILE & IN-PLACE CONVERT                          */}
          {/* =============================================================== */}
          <aside
            className={cn(styles.column, styles.colProfile)}
            aria-label="Hồ sơ ứng viên 360 độ"
            data-testid="inbox-col-profile"
          >
            <div className={styles.chatHeader}>
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  data-testid="inbox-mobile-back-chat"
                  aria-label="Quay lại khung chat"
                  className={cn(
                    "inline-flex shrink-0 items-center justify-center rounded-full border border-border bg-surface text-foreground xl:hidden",
                    styles.touchBtn,
                    "w-11",
                  )}
                  onClick={() => setMobileView("chat")}
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                </button>
                <h2 className="truncate text-sm font-bold text-[var(--navy)]">
                  Hồ sơ 360° &amp; Chuyển đổi
                </h2>
              </div>
              {thread?.cycle ? (
                <StatusBadge
                  tone={
                    thread.cycle.stage === "CONVERTED"
                      ? "success"
                      : thread.cycle.stage === "INTERVIEW_SCHEDULED"
                        ? "primary"
                        : "info"
                  }
                >
                  {CRM_STAGE_LABELS[thread.cycle.stage]}
                </StatusBadge>
              ) : null}
            </div>

            {!thread ? (
              <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-muted">
                Chọn một hội thoại để xem hồ sơ 360°, gắn SĐT và chốt chuyển đổi.
              </div>
            ) : (
              <div className={styles.profileScroller}>
                {priorityBadge ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <StatusBadge
                      tone={priorityBadge.tone}
                      dot
                      dataTestId="crm-priority-badge"
                    >
                      {priorityBadge.label}
                    </StatusBadge>
                  </div>
                ) : null}

                <CrmReclaimContextBanner cycle={thread.cycle} />

                {thread.contact.do_not_contact ? (
                  <div className="flex items-center gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-800 dark:text-rose-200">
                    <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Ứng viên đang bật Ngừng liên hệ</span>
                  </div>
                ) : null}

                {thread.contact.worker_id ? (
                  <div className="flex items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Đã gắn hồ sơ Người lao động (Worker ID)</span>
                  </div>
                ) : null}

                {/* Contact Info + 1-Tap Attach Phone */}
                <section className={styles.profileSection}>
                  <div className="flex items-center justify-between gap-2">
                    <span className={styles.profileSectionTitle}>Thông tin liên hệ</span>
                    {canAttachPhone ? (
                      <button
                        type="button"
                        data-testid="inbox-attach-phone-toggle"
                        className="inline-flex min-h-9 items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-primary/15"
                        onClick={() => setAttachPhoneOpen((v) => !v)}
                      >
                        <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>+ Gắn SĐT vừa thu được</span>
                      </button>
                    ) : null}
                  </div>

                  <dl className="grid grid-cols-2 gap-x-2 gap-y-1.5 text-xs">
                    <div className="col-span-2">
                      <dt className="text-muted">Họ tên</dt>
                      <dd className="font-semibold text-foreground">
                        {thread.contact.full_name}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">Số điện thoại</dt>
                      <dd className={cn("font-mono font-semibold text-foreground", styles.tabular)}>
                        {thread.contact.primary_phone ?? "Chưa có SĐT"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">Dự án mục tiêu</dt>
                      <dd className="font-medium text-foreground">
                        {thread.cycle?.target_project_name ?? "Chưa chọn"}
                      </dd>
                    </div>
                  </dl>

                  {canReleaseToQueue && thread.cycle ? (
                    <div className="border-t border-border pt-2">
                      <CrmReleaseToQueueControl
                        key={thread.cycle.care_cycle_id}
                        careCycleId={thread.cycle.care_cycle_id}
                        initialOpen={initialReleaseOpen}
                        compact
                        onReleased={async () => {
                          await loadConversations();
                          if (canManage && thread.conversation) {
                            await loadThread(thread.conversation.conversation_id);
                          } else {
                            setThread(null);
                            setSelectedConversationId(null);
                            setMobileView("list");
                          }
                        }}
                      />
                    </div>
                  ) : null}

                  {attachPhoneOpen && canAttachPhone ? (
                    <form
                      data-testid="inbox-attach-phone-form"
                      onSubmit={(e) => void handleAttachPhone(e)}
                      className="mt-1 space-y-2 rounded-xl border border-border bg-surface p-2.5 text-xs"
                    >
                      <label className="block space-y-1">
                        <span className="font-semibold text-[var(--navy)]">
                          Gắn SĐT vừa thu được từ chat *
                        </span>
                        <input
                          type="tel"
                          required
                          data-testid="inbox-attach-phone-input"
                          placeholder="0912 345 678"
                          className={styles.inputControl}
                          value={attachPhoneValue}
                          onChange={(e) => setAttachPhoneValue(e.target.value)}
                        />
                      </label>
                      <label className="inline-flex min-h-9 items-center gap-2 text-[11px] text-muted cursor-pointer">
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-[var(--primary)]"
                          checked={attachSharedPhone}
                          onChange={(e) => setAttachSharedPhone(e.target.checked)}
                        />
                        <span>SĐT dùng chung (vợ chồng / người thân)</span>
                      </label>
                      <Button
                        type="submit"
                        variant="primary"
                        size="sm"
                        loading={attachPhoneBusy}
                        data-testid="inbox-attach-phone-submit"
                        className={cn("w-full", styles.touchBtn)}
                      >
                        Lưu &amp; Liên kết SĐT
                      </Button>
                    </form>
                  ) : null}
                </section>

                {/* 10-Color Tag Picker */}
                <section
                  className={styles.profileSection}
                  data-testid="inbox-profile-tags"
                >
                  <span className={styles.profileSectionTitle}>
                    Tag chăm sóc
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(thread.cycle?.tags ?? []).map((tag) => (
                      <CrmTagBadge
                        key={tag.tag_id}
                        tag={tag}
                        onRemove={
                          canMutateTags
                            ? () => void handleToggleTag(tag.tag_id, false)
                            : undefined
                        }
                      />
                    ))}
                    {canMutateTags ? (
                      <CrmTagPickerPopover
                        tags={(catalogs?.tags ?? []).filter((t) => t.active !== false)}
                        selectedTagIds={(thread.cycle?.tags ?? []).map(
                          (t) => t.tag_id,
                        )}
                        currentStage={thread.cycle?.stage ?? null}
                        onToggleTag={(tagId, nextSel) =>
                          void handleToggleTag(tagId, nextSel)
                        }
                        busy={taggingBusy}
                      />
                    ) : (
                      <span className="text-[11px] text-muted">
                        {thread.cycle
                          ? "Cần được giao phụ trách để gắn hoặc gỡ tag"
                          : "Gán nhân viên phụ trách hoặc gắn SĐT để mở chu kỳ gắn tag"}
                      </span>
                    )}
                  </div>
                </section>

                {/* Quick Callback & Interview Appointment */}
                <section className={styles.profileSection}>
                  <span className={styles.profileSectionTitle}>
                    Đặt lịch gọi lại &amp; Hẹn phỏng vấn
                  </span>
                  {!canConvertOrAppoint ? (
                    <p className="text-[11px] text-muted">
                      Cần được phân công hồ sơ trước khi đặt lịch hẹn.
                    </p>
                  ) : (
                    <form
                      data-testid="inbox-profile-appointment-form"
                      onSubmit={(e) => void handleCreateAppointment(e)}
                      className="space-y-2 text-xs"
                    >
                      <select
                        aria-label="Loại lịch hẹn"
                        className={styles.inputControl}
                        value={apptKind}
                        onChange={(e) =>
                          setApptKind(e.target.value as CrmAppointmentKind)
                        }
                      >
                        <option value="INTERVIEW">Hẹn phỏng vấn</option>
                        <option value="CALLBACK">Hẹn gọi lại</option>
                      </select>
                      <CrmProjectFilterCombobox
                        ariaLabel="Dự án lịch hẹn"
                        dataTestId="inbox-appt-project-select"
                        allLabel="— Chọn dự án —"
                        projects={catalogs?.projects ?? []}
                        value={apptProjectId}
                        onChange={setApptProjectId}
                      />
                      <input
                        type="datetime-local"
                        aria-label="Thời gian hẹn"
                        className={styles.inputControl}
                        value={apptAtInput}
                        onChange={(e) => setApptAtInput(e.target.value)}
                      />
                      {apptKind === "INTERVIEW" ? (
                        <input
                          type="tel"
                          aria-label="SĐT liên hệ tại dự án"
                          placeholder="SĐT liên hệ tại dự án (mặc định SĐT chính)"
                          className={styles.inputControl}
                          value={apptHandoffPhone}
                          onChange={(e) => setApptHandoffPhone(e.target.value)}
                        />
                      ) : null}
                      <input
                        type="text"
                        aria-label="Ghi chú tiếp đón"
                        placeholder="Ghi chú tiếp đón, điểm hẹn, người đón..."
                        className={styles.inputControl}
                        value={apptNote}
                        onChange={(e) => setApptNote(e.target.value)}
                      />
                      <Button
                        type="submit"
                        variant="secondary"
                        size="sm"
                        loading={savingAppt}
                        className={cn("w-full", styles.touchBtn)}
                      >
                        <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {apptKind === "INTERVIEW"
                            ? "Đặt lịch phỏng vấn"
                            : "Lưu lịch hẹn gọi lại"}
                        </span>
                      </Button>
                    </form>
                  )}
                </section>

                {/* Quick Tier 1 CCCD 12-Digit Convert / Linked CCCD_12 Handoff */}
                <section className={styles.profileSection}>
                  <span className={styles.profileSectionTitle}>
                    {hasLinkedCccd12
                      ? "Bàn giao QLDA tiếp nhận"
                      : "Chốt nhận việc theo CCCD (12 số)"}
                  </span>
                  {!canConvertOrAppoint ? (
                    <p className="text-[11px] text-muted">
                      Cần nhận tư vấn hoặc được phân công hồ sơ trước khi đặt lịch / chốt nhận việc.
                    </p>
                  ) : (
                    <form
                      data-testid="inbox-profile-tier1-form"
                      onSubmit={(e) => void handleConvertTier1(e)}
                      className="space-y-2 text-xs"
                    >
                      {hasLinkedCccd12 ? (
                        <div
                          data-testid="crm-linked-cccd-summary"
                          className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-2 text-[11px] text-emerald-950 dark:text-emerald-100"
                        >
                          <p className="font-medium">
                            Đã gắn hồ sơ gốc{" "}
                            <span className={cn("font-semibold", styles.tabular)}>
                              {linkedWorkerProfile?.worker_code ?? "—"}
                            </span>
                            {" · CCCD "}
                            <span className={cn("font-semibold", styles.tabular)}>
                              {linkedWorkerProfile?.national_id_12 ?? "—"}
                            </span>
                            {" · "}
                            <span className="font-semibold">
                              {linkedWorkerProfile?.display_name ??
                                thread.contact.full_name}
                            </span>
                          </p>
                        </div>
                      ) : (
                        <>
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={16}
                            data-testid="inbox-tier1-cccd-input"
                            aria-label="Số CCCD 12 chữ số"
                            placeholder="Số CCCD (12 số) *"
                            className={cn(styles.inputControl, styles.tabular)}
                            value={cccdInput}
                            onChange={(e) => setCccdInput(e.target.value)}
                          />
                          <input
                            type="text"
                            data-testid="inbox-tier1-name-input"
                            aria-label="Họ tên trên CCCD"
                            placeholder="Họ tên trên CCCD *"
                            className={styles.inputControl}
                            value={tier1Name}
                            onChange={(e) => setTier1Name(e.target.value)}
                          />
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <VnDateField
                              id="inbox-tier1-dob-input"
                              data-testid="inbox-tier1-dob-input"
                              aria-label="Ngày sinh"
                              className={styles.inputControl}
                              value={tier1Dob}
                              onChange={setTier1Dob}
                            />
                            <select
                              data-testid="inbox-tier1-gender-select"
                              aria-label="Giới tính"
                              className={styles.inputControl}
                              value={tier1Gender}
                              onChange={(e) => setTier1Gender(e.target.value)}
                            >
                              <option value="">Giới tính *</option>
                              <option value="MALE">Nam</option>
                              <option value="FEMALE">Nữ</option>
                              <option value="OTHER">Khác</option>
                            </select>
                          </div>
                          <input
                            type="tel"
                            data-testid="inbox-tier1-extra-phone-input"
                            aria-label="SĐT bổ sung (tùy chọn)"
                            placeholder={
                              !thread.phone_masked && thread.contact.primary_phone
                                ? `SĐT bổ sung (mặc định ${thread.contact.primary_phone})`
                                : "SĐT bổ sung (tùy chọn)"
                            }
                            className={styles.inputControl}
                            value={tier1ExtraPhone}
                            onChange={(e) => setTier1ExtraPhone(e.target.value)}
                          />
                        </>
                      )}
                      <div className="block space-y-1">
                        <label
                          htmlFor="inbox-tier1-project-select"
                          className="block text-[11px] font-medium text-muted"
                        >
                          Dự án bàn giao vào làm *
                        </label>
                        <CrmProjectFilterCombobox
                          id="inbox-tier1-project-select"
                          required
                          includeEmptyOption={false}
                          allowClear={false}
                          ariaLabel="Dự án bàn giao vào làm"
                          placeholder="— Chọn dự án bàn giao —"
                          dataTestId="inbox-tier1-project-select"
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
                            data-testid="inbox-tier1-project-error"
                            className="text-[11px] font-medium text-rose-700 dark:text-rose-300"
                          >
                            {tier1ProjectError}
                          </p>
                        ) : !tier1ProjectId ? (
                          <p
                            data-testid="inbox-tier1-project-hint"
                            className="text-[11px] text-amber-700 dark:text-amber-300"
                          >
                            Vui lòng chọn dự án bàn giao vào làm.
                          </p>
                        ) : null}
                      </div>
                      <input
                        type="text"
                        maxLength={500}
                        data-testid="inbox-tier1-note-input"
                        aria-label="Ghi chú bàn giao cho QLDA"
                        placeholder="Ghi chú bàn giao cho QLDA (tùy chọn)..."
                        className={styles.inputControl}
                        value={tier1Note}
                        onChange={(e) => setTier1Note(e.target.value)}
                      />
                      <Button
                        type="submit"
                        variant="primary"
                        size="sm"
                        loading={savingTier1}
                        disabled={savingTier1 || !tier1ProjectId}
                        data-testid="inbox-tier1-submit-btn"
                        className={cn("w-full", styles.touchBtn)}
                      >
                        <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {hasLinkedCccd12
                            ? "Bàn giao QLDA tiếp nhận"
                            : "Chốt nhận việc & Bàn giao QLDA"}
                        </span>
                      </Button>
                    </form>
                  )}
                </section>
              </div>
            )}
          </aside>
        </div>
      </div>
    </PageShell>
  );
}

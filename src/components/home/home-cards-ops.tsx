"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Banknote,
  Briefcase,
  CalendarCheck,
  CheckCheck,
  CheckCircle2,
  FileWarning,
  Lock,
  MessageSquare,
  Newspaper,
  Phone,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Wallet,
} from "lucide-react";

import {
  buildHomeCrmHandoffAcceptHref,
  type HomeCapabilitiesSummary,
  type HomeCardAttendanceSelf,
  type HomeCardCrmOperate,
  type HomeCardId,
  type HomeCardPartnerFinance,
  type HomeCardRecruitOps,
  type HomeCardStatus,
  type HomeProfileBanner,
  type HomeQldaPendingDisputeItem,
} from "@/lib/home/home-contract";
import type { CrmStage } from "@/lib/crm/crm-contract";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import {
  CrmQuickLogPopover,
  toTelHref,
  toZaloHref,
} from "@/components/crm/crm-quick-log-popover";
import { newIdempotencyKey } from "@/components/crm/crm-client-helpers";
import { TelesaleCrmOpsWidgets } from "@/components/kpi/telesale-crm-ops-widgets";
import { cn } from "@/lib/utils";
import styles from "./home-workspace.module.css";

const PROFILE_FIELD_LABELS: Readonly<Record<string, string>> = {
  phone: "Số điện thoại",
  contact_email: "Email liên hệ",
  address: "Địa chỉ",
  job_title: "Bio",
  joined_on: "Ngày vào làm",
  leave_official_effective_date: "Ngày chính thức",
  date_of_birth: "Ngày sinh",
  national_id: "Số CCCD",
  department_id: "Phòng ban",
  department: "Phòng ban",
};

const CRM_STAGE_VI_LABELS: Readonly<Record<string, string>> = {
  NEW: "Mới tiếp nhận",
  CONTACTING: "Đang chăm sóc",
  INTERVIEW_SCHEDULED: "Hẹn phỏng vấn",
  PENDING_INTAKE: "Chờ dự án tiếp nhận",
  CONVERTED: "Đã chuyển đổi",
  CLOSED_NO_CONVERT: "Đã đóng",
};

const MUTABLE_CRM_STAGES = new Set<string>([
  "NEW",
  "CONTACTING",
  "INTERVIEW_SCHEDULED",
]);

const RECRUIT_ISSUE_LABELS: Readonly<Record<string, string>> = {
  TEMPORARY_LOAN_NOTIFICATION: "Tăng cường chờ xác nhận",
  TRANSFER_NOTIFICATION: "Điều chuyển cần cho nghỉ",
  PENDING_CONFIRMATION: "Chờ xác nhận đầu vào",
  CCCD_MISMATCH: "Lệch thông tin CCCD",
  CCCD_QR_UNREADABLE: "Chưa đọc được QR CCCD",
  CCCD_PENDING: "Chờ rà soát CCCD",
};

const WORK_REPORT_STATE_LABELS: Readonly<Record<string, string>> = {
  REJECTED: "Bị từ chối · Cần sửa lại",
  DRAFT: "Bản nháp",
  NOT_STARTED: "Chưa nộp",
  SUBMITTED: "Đã nộp",
  APPROVED: "Đã duyệt",
};

const CONTRACT_TYPE_LABELS: Readonly<Record<string, string>> = {
  SEASONAL: "Thời vụ",
  OFFICIAL: "Chính thức",
  UNSPECIFIED: "Chưa phân loại",
};

export function formatVnd(amount: number | null | undefined): string {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return "—";
  return `${Math.trunc(amount).toLocaleString("vi-VN")}\u00A0₫`;
}

export function formatHalfDays(units: number | null | undefined): string {
  if (typeof units !== "number" || !Number.isFinite(units)) return "0";
  const days = units / 2;
  return Number.isInteger(days) ? String(days) : days.toLocaleString("vi-VN");
}

export function formatShortDate(iso: string | null | undefined): string {
  return formatVnDate(iso, "—");
}

export function formatShortDateTime(iso: string | null | undefined): string {
  return formatVnDateTime(iso, "—");
}

function formatProfileFieldName(field: string): string {
  return PROFILE_FIELD_LABELS[field] ?? "Thông tin bổ sung";
}

function formatSalaryAdvanceStateVi(requestState: string, evidenceState: string): {
  label: string;
  tone: "warning" | "danger" | "info" | "neutral";
} {
  if (requestState === "NEEDS_INFO") {
    return { label: "Cần bổ sung thông tin", tone: "warning" };
  }
  if (evidenceState === "RETAKE_REQUIRED") {
    return { label: "Cần chụp lại chứng từ", tone: "danger" };
  }
  if (requestState === "APPROVED" && evidenceState === "NOT_UPLOADED") {
    return { label: "Chờ tải ảnh nhận tiền", tone: "info" };
  }
  if (evidenceState === "PENDING_REVIEW") {
    return { label: "Chờ đối chiếu chứng từ", tone: "warning" };
  }
  if (requestState === "OPEN") {
    return { label: "Chờ quyết định", tone: "warning" };
  }
  return { label: "Đang xử lý", tone: "neutral" };
}

export function HomeQuietBar({
  cardId,
  title,
  summaryText,
  actions,
}: {
  cardId: HomeCardId;
  title: string;
  summaryText: string;
  actions?: React.ReactNode;
}) {
  return (
    <article
      data-testid={`home-quiet-${cardId}`}
      data-bi-panel="card"
      className={styles.quietBar}
    >
      <div className={styles.quietLabel}>
        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        <span className="font-semibold">{title}</span>
        <span className="text-muted">· {summaryText}</span>
      </div>
      {actions ? <div className={styles.itemActions}>{actions}</div> : null}
    </article>
  );
}

export function HomeDegradedCard({
  cardId,
  title,
  onRetry,
}: {
  cardId: HomeCardId;
  title: string;
  onRetry: () => void;
}) {
  return (
    <article
      data-testid={`home-degraded-${cardId}`}
      data-bi-panel="card"
      className={styles.homeCard}
    >
      <div className={styles.cardHeader}>
        <div className={styles.cardTitleGroup}>
          <span className={styles.cardIconBox}>
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className={styles.cardTitle}>{title}</h2>
            <p className={styles.cardScope}>Dữ liệu phân hệ tạm thời gián đoạn</p>
          </div>
        </div>
      </div>
      <div className={styles.degradedBox}>
        <p className="text-xs leading-relaxed">
          Không thể tải số liệu mới nhất cho mục này. Các phân hệ khác trên trang vẫn hoạt động bình thường.
        </p>
        <div>
          <Button type="button" variant="outline" size="sm" data-home-touch="true" onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Thử lại</span>
          </Button>
        </div>
      </div>
    </article>
  );
}

/* ============================================================================
 * Card 0: profile_banner (Personal Profile Reminder — auto-hidden when complete)
 * ========================================================================== */
export function ProfileBannerCard({
  banner,
}: {
  banner: HomeProfileBanner | null;
}) {
  if (!banner || banner.is_complete) return null;

  const isUnlinked = banner.profile_state === "UNLINKED_ACCOUNT";
  const isReadOnly = banner.read_only;
  const missingLabels = banner.missing_fields.map(formatProfileFieldName);

  return (
    <section
      aria-label="Hồ sơ nhân sự cá nhân"
      data-testid="home-card-profile-banner"
      className={styles.profileBanner}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-primary/25 bg-primary/10 text-primary">
          <UserCheck className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-[var(--navy)]">
              Hồ sơ nhân sự cá nhân
            </span>
            {banner.employee_code ? (
              <StatusBadge tone="neutral">{banner.employee_code}</StatusBadge>
            ) : null}
            {isReadOnly ? (
              <StatusBadge tone="info">
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span>Chỉ đọc</span>
              </StatusBadge>
            ) : null}
          </div>

          <p className="text-xs leading-relaxed text-muted">
            {isReadOnly ? (
              <>
                {isUnlinked
                  ? "Tài khoản chưa liên kết hồ sơ nhân sự. "
                  : banner.missing_count > 0
                    ? `Hồ sơ còn thiếu ${banner.missing_count} mục (${missingLabels.slice(0, 4).join(", ")}${missingLabels.length > 4 ? "…" : ""}). `
                    : "Hồ sơ nhân sự cần kiểm tra lại thông tin. "}
                <span className="font-medium text-foreground">
                  Chế độ chỉ đọc — liên hệ Quản trị viên để cập nhật
                </span>
              </>
            ) : isUnlinked ? (
              "Tài khoản chưa liên kết hồ sơ nhân sự."
            ) : banner.missing_count > 0 ? (
              `Hồ sơ còn thiếu ${banner.missing_count} mục (${missingLabels.slice(0, 4).join(", ")}${missingLabels.length > 4 ? "…" : ""}). Cập nhật để hoàn tất hồ sơ cá nhân.`
            ) : (
              "Cập nhật để hoàn tất hồ sơ cá nhân."
            )}
          </p>
        </div>
      </div>

      <div className="shrink-0">
        <Link
          href={banner.href || "/profile"}
          data-home-touch="true"
          data-testid="profile-banner-link"
          className={buttonClasses({ variant: "secondary", size: "sm" })}
        >
          <span>{isReadOnly ? "Xem hồ sơ" : "Cập nhật hồ sơ"}</span>
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}

/* ============================================================================
 * Card 1: card_crm_operate (CRM & Omnichannel Inbox — MINE-only for CRM_AGENT)
 * ========================================================================== */
export function CrmOperateCard({
  data,
  status,
  capabilities,
  focused = false,
  quiet = false,
  onRefresh,
}: {
  data: HomeCardCrmOperate | null;
  status: HomeCardStatus;
  capabilities: HomeCapabilitiesSummary;
  focused?: boolean;
  quiet?: boolean;
  onRefresh: () => void;
}) {
  const notify = useNotify();
  const disputeCount = data?.mismatch_or_dispute_count ?? data?.dispute_attention_items?.length ?? 0;
  const [recheckingCycleId, setRecheckingCycleId] = useState<string | null>(null);
  const [tab, setTab] = useState<"calls" | "inbox" | "disputes" | "appointments">(() => {
    if (
      focused &&
      (data?.managed_project_appointments?.length ?? 0) > 0 &&
      (data?.overdue_count ?? 0) === 0
    ) {
      return "appointments";
    }
    if (
      disputeCount > 0 &&
      (data?.overdue_count ?? 0) === 0 &&
      (data?.sla_breached_count ?? 0) === 0
    ) {
      return "disputes";
    }
    return "calls";
  });

  if (status === "degraded") {
    return <HomeDegradedCard cardId="card_crm_operate" title="CRM & Hộp thư OA/FB" onRetry={onRefresh} />;
  }
  if (!data) return null;

  if (quiet && !focused) {
    return (
      <HomeQuietBar
        cardId="card_crm_operate"
        title="CRM & Hộp thư"
        summaryText="Không có lịch quá hạn hoặc hội thoại cần xử lý gấp"
        actions={
          <>
            <Link
              href="/crm/leads?open_dispute=1"
              data-home-touch="true"
              data-testid="home-crm-operate-dispute-link"
              className={buttonClasses({ variant: "outline", size: "sm" })}
            >
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Khiếu nại ghi công</span>
            </Link>
            <Link
              href="/crm/leads"
              data-home-touch="true"
              className={buttonClasses({ variant: "outline", size: "sm" })}
            >
              <span>Hồ sơ & Chăm sóc</span>
            </Link>
            <Link
              href="/crm/inbox"
              data-home-touch="true"
              className={buttonClasses({ variant: "ghost", size: "sm" })}
            >
              <span>Hộp thư</span>
            </Link>
          </>
        }
      />
    );
  }

  // Note: For CRM_AGENT (!capabilities.can_manage_crm), strictly MINE-only:
  // never render common pool counts or self-claim controls here.
  const isAgentOnly = !capabilities.can_manage_crm;
  const scopeLabel = isAgentOnly
    ? "Hồ sơ & hội thoại của tôi"
    : "Việc chăm sóc & hội thoại trực tiếp của tôi";

  const disputeItems = data.dispute_attention_items ?? [];
  const hasDisputes = disputeCount > 0 || disputeItems.length > 0;
  const hasAppointments = data.managed_project_appointments.length > 0;
  const activeTab =
    tab === "appointments" && !hasAppointments
      ? "calls"
      : tab === "disputes" && !hasDisputes
        ? "calls"
        : tab;

  const handleRecheckAdvisorDispute = async (careCycleId: string) => {
    if (recheckingCycleId) return;
    setRecheckingCycleId(careCycleId);
    try {
      const key = newIdempotencyKey("home_recheck_dispute");
      const response = await fetch(
        `/api/crm/leads/${encodeURIComponent(careCycleId)}/recheck-dispute`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "Idempotency-Key": key,
          },
          body: JSON.stringify({ idempotency_key: key }),
        },
      );
      const body = (await response.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        data?: { settled?: boolean; outcome?: string };
      } | null;
      setRecheckingCycleId(null);
      if (!response.ok || !body?.ok) {
        notify.error({
          title: "Chưa kiểm tra lại được trạng thái khiếu nại",
          description: body?.message ?? "Vui lòng thử lại sau.",
        });
        return;
      }
      if (body.data?.settled) {
        notify.success({
          title:
            body.data.outcome === "CLOSED_NO_CONVERT"
              ? "Khiếu nại đã được giải quyết!"
              : "Thông tin tiếp nhận đã khớp — hệ thống đã ghi công cho bạn!",
        });
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event("bi:crm-notifications-changed"));
        }
        onRefresh();
        return;
      }
      notify.info({
        title: "Thông tin tiếp nhận trên hồ sơ NLĐ chưa thay đổi khớp",
      });
    } catch {
      setRecheckingCycleId(null);
      notify.error({ title: "Không kết nối được máy chủ CRM" });
    }
  };

  return (
    <section
      id="home-card-crm-operate"
      aria-label="CRM và Hộp thư đa kênh"
      data-testid="home-card-crm-operate"
      data-bi-panel="card"
      className={cn(styles.homeCard, focused && styles.homeCardFocused)}
    >
      <div className={styles.cardHeader}>
        <div className={styles.cardTitleGroup}>
          <span className={styles.cardIconBox}>
            <Phone className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className={styles.cardTitle}>CRM & Hộp thư OA/FB</h2>
            <p className={styles.cardScope}>{scopeLabel}</p>
          </div>
        </div>
        <div className={styles.cardHeaderActions}>
          <Link
            href="/crm/leads?open_dispute=1"
            data-home-touch="true"
            data-testid="home-crm-operate-dispute-link"
            className={buttonClasses({
              variant: hasDisputes ? "soft" : "outline",
              size: "sm",
            })}
          >
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              Khiếu nại ghi công{hasDisputes ? ` (${disputeCount || disputeItems.length})` : ""}
            </span>
          </Link>
          <Link
            href="/crm/leads"
            data-home-touch="true"
            className={buttonClasses({ variant: "outline", size: "sm" })}
          >
            <span>Hồ sơ & CS</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
          <Link
            href="/crm/inbox"
            data-home-touch="true"
            className={buttonClasses({ variant: "ghost", size: "sm" })}
          >
            <span>Hộp thư</span>
          </Link>
        </div>
      </div>

      <div className={styles.kpiRow} data-cols="4">
        <div className={styles.kpiBox} data-tone={data.overdue_count > 0 ? "danger" : undefined}>
          <span className={styles.kpiLabel}>Quá hạn gọi</span>
          <span className={styles.kpiValue}>{data.overdue_count}</span>
        </div>
        <div className={styles.kpiBox} data-tone={data.due_today_count > 0 ? "warning" : undefined}>
          <span className={styles.kpiLabel}>Lịch hôm nay</span>
          <span className={styles.kpiValue}>{data.due_today_count}</span>
        </div>
        <div className={styles.kpiBox} data-tone={data.sla_breached_count > 0 ? "danger" : undefined}>
          <span className={styles.kpiLabel}>Hộp thư quá 10 phút</span>
          <span className={styles.kpiValue}>{data.sla_breached_count}</span>
        </div>
        <div className={styles.kpiBox} data-tone={data.total_active_count > 0 ? "primary" : undefined}>
          <span className={styles.kpiLabel}>Đang phụ trách</span>
          <span className={styles.kpiValue}>{data.total_active_count}</span>
        </div>
      </div>

      <div className={styles.miniTabTrack} role="tablist" aria-label="Nhánh việc CRM">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "calls"}
          onClick={() => setTab("calls")}
          className={styles.miniTabBtn}
        >
          <span>Cần gọi & Lịch</span>
          <span className={styles.miniTabCount}>{data.items.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "inbox"}
          onClick={() => setTab("inbox")}
          className={styles.miniTabBtn}
        >
          <span>Hộp thư OA/FB</span>
          <span className={styles.miniTabCount}>{data.inbox_items.length}</span>
        </button>
        {hasDisputes ? (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "disputes"}
            onClick={() => setTab("disputes")}
            className={styles.miniTabBtn}
          >
            <span>Lệch & Khiếu nại</span>
            <span className={styles.miniTabCount}>{disputeCount || disputeItems.length}</span>
          </button>
        ) : null}
        {hasAppointments ? (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "appointments"}
            onClick={() => setTab("appointments")}
            className={styles.miniTabBtn}
          >
            <span>Lịch PV dự án</span>
            <span className={styles.miniTabCount}>{data.managed_project_appointments.length}</span>
          </button>
        ) : null}
      </div>

      {activeTab === "calls" ? (
        data.items.length === 0 ? (
          <div className={styles.emptyNote}>
            Hiện không có hồ sơ đến hạn gọi lại trong danh sách phụ trách của bạn.
          </div>
        ) : (
          <div className={styles.itemList}>
            {data.items.slice(0, 4).map((item) => {
              const telHref = toTelHref(item.primary_phone);
              const zaloHref = toZaloHref(item.primary_phone);
              const stageLabel = CRM_STAGE_VI_LABELS[item.stage] ?? "Đang chăm sóc";
              const isMutableStage = MUTABLE_CRM_STAGES.has(item.stage);

              return (
                <div key={item.care_cycle_id} className={styles.itemRow} data-testid="crm-operate-lead-row">
                  <div className={styles.itemBody}>
                    <div className={styles.itemTitleRow}>
                      <span className={styles.itemTitle}>{item.full_name}</span>
                      <StatusBadge tone="neutral">{stageLabel}</StatusBadge>
                      {item.protection_kind === "OFFBOARDING" ? (
                        <StatusBadge tone="info" dataTestId="protection-badge-offboarding">
                          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                          <span>Bảo hộ NLĐ nghỉ</span>
                        </StatusBadge>
                      ) : item.protection_kind === "WEB" ? (
                        <StatusBadge tone="primary" dataTestId="protection-badge-web">
                          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                          <span>Bảo hộ đơn Web</span>
                        </StatusBadge>
                      ) : null}
                      {item.stop_care_proposed ? (
                        <StatusBadge tone="warning" dataTestId="stop-care-proposed-badge">
                          Đề xuất ngừng chăm sóc
                        </StatusBadge>
                      ) : null}
                      {item.has_new_inbound_touch ? (
                        <StatusBadge tone="success">Tin nhắn mới</StatusBadge>
                      ) : null}
                    </div>
                    <p className={styles.itemMeta}>
                      {item.primary_phone ?? "Chưa có SĐT"}
                      {item.target_project_name ? ` · ${item.target_project_name}` : ""}
                      {item.next_action_due_at
                        ? ` · Hẹn ${formatShortDateTime(item.next_action_due_at)}`
                        : ""}
                    </p>
                  </div>

                  <div className={styles.itemActions}>
                    {telHref ? (
                      <a
                        href={telHref}
                        data-home-touch="true"
                        className={buttonClasses({ variant: "outline", size: "sm" })}
                      >
                        <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Gọi</span>
                      </a>
                    ) : null}
                    {zaloHref ? (
                      <a
                        href={zaloHref}
                        target="_blank"
                        rel="noreferrer"
                        data-home-touch="true"
                        className={buttonClasses({ variant: "outline", size: "sm" })}
                      >
                        <span>Zalo</span>
                      </a>
                    ) : null}
                    {isMutableStage ? (
                      <CrmQuickLogPopover
                        careCycleId={item.care_cycle_id}
                        version={item.version}
                        currentStage={item.stage as CrmStage}
                        canManageCrm={capabilities.can_manage_crm}
                        availableTags={[]}
                        selectedTagIds={[]}
                        onSaved={onRefresh}
                      />
                    ) : (
                      <Link
                        href="/crm/leads"
                        data-home-touch="true"
                        className={buttonClasses({ variant: "soft", size: "sm" })}
                      >
                        <span>Chi tiết</span>
                      </Link>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : activeTab === "inbox" ? (
        data.inbox_items.length === 0 ? (
          <div className={styles.emptyNote}>
            Không có hội thoại Zalo OA / Facebook nào đang chờ phản hồi của bạn.
          </div>
        ) : (
          <div className={styles.itemList}>
            {data.inbox_items.slice(0, 4).map((conv) => (
              <div key={conv.conversation_id} className={styles.itemRow} data-testid="crm-operate-inbox-row">
                <div className={styles.itemBody}>
                  <div className={styles.itemTitleRow}>
                    <span className={styles.itemTitle}>
                      {conv.contact_full_name || conv.external_display_name || "Khách hàng"}
                    </span>
                    <StatusBadge tone="info">
                      {conv.channel_kind === "ZALO_OA" ? "Zalo OA" : "Facebook"}
                    </StatusBadge>
                    {conv.sla_breached ? (
                      <StatusBadge tone="danger">Quá hạn 10 phút</StatusBadge>
                    ) : null}
                    {conv.unread_count > 0 ? (
                      <StatusBadge tone="warning">{conv.unread_count} chưa đọc</StatusBadge>
                    ) : null}
                  </div>
                  <p className={styles.itemMeta}>
                    {conv.primary_phone ? `${conv.primary_phone} · ` : ""}
                    {conv.last_message_preview || "Chờ phản hồi"}
                  </p>
                </div>
                <div className={styles.itemActions}>
                  <Link
                    href={`/crm/inbox?conversationId=${encodeURIComponent(conv.conversation_id)}`}
                    data-home-touch="true"
                    className={buttonClasses({ variant: "soft", size: "sm" })}
                  >
                    <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Trả lời</span>
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )
      ) : activeTab === "disputes" ? (
        disputeItems.length === 0 ? (
          <div className={styles.emptyNote}>
            Không có hồ sơ lệch tiếp nhận hoặc khiếu nại ghi công nào đang mở.
          </div>
        ) : (
          <div className={styles.itemList}>
            {disputeItems.slice(0, 4).map((disp) => {
              const isDeclined = disp.qlda_response_status === "DECLINED";
              const isOpenDispute = disp.item_kind === "OPEN_DISPUTE";
              const rowBusy = Boolean(disp.care_cycle_id && recheckingCycleId === disp.care_cycle_id);
              const openHref = disp.dispute_id
                ? `/crm/leads?open_dispute=1&dispute_id=${encodeURIComponent(disp.dispute_id)}`
                : disp.care_cycle_id
                  ? `/crm/leads?open_cycle_id=${encodeURIComponent(disp.care_cycle_id)}`
                  : "/crm/leads?open_dispute=1";
              return (
                <div
                  key={disp.dispute_id ?? disp.care_cycle_id ?? disp.entry_id ?? disp.full_name}
                  data-testid="crm-operate-dispute-row"
                  className={styles.itemRow}
                >
                  <div className={styles.itemBody}>
                    <div className={styles.itemTitleRow}>
                      <span className={styles.itemTitle}>{disp.full_name}</span>
                      {disp.worker_code || disp.employee_code ? (
                        <StatusBadge tone="neutral">
                          {disp.worker_code ?? disp.employee_code}
                        </StatusBadge>
                      ) : null}
                      <StatusBadge tone={isDeclined || !isOpenDispute ? "danger" : "warning"}>
                        {isOpenDispute
                          ? isDeclined
                            ? "QLDA từ chối xử lý"
                            : "Đang chờ QLDA"
                          : "Lệch tiếp nhận"}
                      </StatusBadge>
                    </div>
                    <p className={styles.itemMeta}>
                      {disp.project_name ? `Dự án: ${disp.project_name}` : ""}
                      {disp.actual_recruiter_name
                        ? `${disp.project_name ? " · " : ""}Đang ghi: ${disp.actual_recruiter_name}`
                        : ""}
                      {disp.reason ? ` · ${disp.reason}` : ""}
                    </p>
                  </div>
                  <div className={styles.itemActions}>
                    {disp.care_cycle_id ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        loading={rowBusy}
                        disabled={Boolean(recheckingCycleId)}
                        data-home-touch="true"
                        onClick={() => void handleRecheckAdvisorDispute(disp.care_cycle_id!)}
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Kiểm tra lại</span>
                      </Button>
                    ) : null}
                    <Link
                      href={openHref}
                      data-home-touch="true"
                      className={buttonClasses({ variant: "soft", size: "sm" })}
                    >
                      <span>{isOpenDispute ? "Mở khiếu nại" : "Khiếu nại"}</span>
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : (
        <div className={styles.itemList}>
          {data.managed_project_appointments.slice(0, 4).map((appt) => (
            <div key={appt.appointment_id} className={styles.itemRow}>
              <div className={styles.itemBody}>
                <div className={styles.itemTitleRow}>
                  <span className={styles.itemTitle}>{appt.full_name}</span>
                  {appt.project_name ? (
                    <StatusBadge tone="primary">{appt.project_name}</StatusBadge>
                  ) : null}
                </div>
                <p className={styles.itemMeta}>
                  Hẹn {formatShortDateTime(appt.scheduled_at)}
                  {appt.assigned_display_name ? ` · Phụ trách: ${appt.assigned_display_name}` : ""}
                  {appt.location_text ? ` · ${appt.location_text}` : ""}
                </p>
              </div>
              <div className={styles.itemActions}>
                <Link
                  href="/crm/leads"
                  data-home-touch="true"
                  className={buttonClasses({ variant: "outline", size: "sm" })}
                >
                  <span>Xem lịch</span>
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}

      <TelesaleCrmOpsWidgets compact className="mt-3" />
    </section>
  );
}

/* ============================================================================
 * Card 3: card_recruit_ops (NVTD + QLDA layer when is_project_manager)
 * ========================================================================== */
export function RecruitOpsCard({
  data,
  status,
  capabilities,
  quiet = false,
  onRefresh,
}: {
  data: HomeCardRecruitOps | null;
  status: HomeCardStatus;
  capabilities: HomeCapabilitiesSummary;
  quiet?: boolean;
  onRefresh: () => void;
}) {
  const [tab, setTab] = useState<"handoffs" | "pending" | "advance" | "attendance" | null>(
    null,
  );
  const [disputeBusyId, setDisputeBusyId] = useState<string | null>(null);
  const [disputeActionError, setDisputeActionError] = useState<string | null>(null);
  const [declineDialogDispute, setDeclineDialogDispute] =
    useState<HomeQldaPendingDisputeItem | null>(null);
  const [declineNote, setDeclineNote] = useState("");
  const [declineValidationError, setDeclineValidationError] = useState<string | null>(null);
  const [loanBusyEntryId, setLoanBusyEntryId] = useState<string | null>(null);
  const [loanFeedback, setLoanFeedback] = useState<string | null>(null);
  const [loanError, setLoanError] = useState<string | null>(null);

  if (status === "degraded") {
    return <HomeDegradedCard cardId="card_recruit_ops" title="Tuyển dụng & Dự án" onRetry={onRefresh} />;
  }
  if (!data) return null;

  const isPm = data.is_project_manager;
  const cardTitle = isPm ? "Quản lý Dự án & Tuyển dụng" : "Tuyển dụng cá nhân";
  const hasTemporaryLoanPending = data.pending_items.some(
    (item) => item.issue_kind === "TEMPORARY_LOAN_NOTIFICATION",
  );
  const hasPermanentTransferPending = data.pending_items.some(
    (item) => item.issue_kind === "TRANSFER_NOTIFICATION",
  );
  const transferKpiLabel = hasTemporaryLoanPending && !hasPermanentTransferPending
    ? "Tăng cường chờ xác nhận"
    : hasTemporaryLoanPending && hasPermanentTransferPending
      ? "Tăng cường & Điều chuyển"
      : "Điều chuyển cần cho nghỉ";

  async function handleTemporaryLoanDecision(
    targetEntryId: string,
    workerName: string,
    decision: "APPROVE" | "REJECT",
  ) {
    if (loanBusyEntryId !== null) return;
    setLoanBusyEntryId(targetEntryId);
    setLoanFeedback(null);
    setLoanError(null);
    try {
      const response = await fetch(
        `/api/direct-entry/entries/${encodeURIComponent(targetEntryId)}/temporary-loan/decision`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "Idempotency-Key": newIdempotencyKey(`home_loan_${decision.toLowerCase()}`),
          },
          body: JSON.stringify({ decision }),
        },
      );
      const body = (await response.json().catch(() => null)) as {
        error?: string;
        home_project_name?: string;
        target_project_name?: string;
        duplicate_kpi_suppressed?: boolean;
      } | null;
      if (!response.ok) {
        setLoanError(body?.error ?? "Không thể xử lý yêu cầu điều động tăng cường.");
        return;
      }
      const homeLabel = body?.home_project_name ?? "dự án chính";
      const targetLabel = body?.target_project_name ?? "dự án nhận tăng cường";
      setLoanFeedback(
        decision === "APPROVE"
          ? body?.duplicate_kpi_suppressed
            ? `Đã xác nhận tăng cường ${workerName} tới ${targetLabel} (giữ nguyên Đang làm tại ${homeLabel}, không tính trùng KPI trong 30 ngày).`
            : `Đã xác nhận tăng cường ${workerName} tới ${targetLabel} (giữ nguyên Đang làm tại ${homeLabel}).`
          : `Đã từ chối điều động tăng cường ${workerName} (giữ nguyên tại ${homeLabel}).`,
      );
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("bi:worker-transfer-notifications-changed"));
        window.dispatchEvent(new Event("bi:crm-notifications-changed"));
      }
      onRefresh();
    } catch {
      setLoanError("Lỗi kết nối máy chủ khi xử lý yêu cầu tăng cường.");
    } finally {
      setLoanBusyEntryId(null);
    }
  }

  if (quiet) {
    return (
      <HomeQuietBar
        cardId="card_recruit_ops"
        title={cardTitle}
        summaryText="Không có bàn giao CRM, điều chuyển, lỗi CCCD hoặc ứng lương cần xử lý"
        actions={
          <>
            {capabilities.can_direct_entry ? (
              <Link
                href="/direct-entry"
                data-home-touch="true"
                className={buttonClasses({ variant: "outline", size: "sm" })}
              >
                <span>+ Nhập hồ sơ</span>
              </Link>
            ) : null}
            <Link
              href={isPm ? "/recruitment-posts?tab=mine" : "/recruitment-posts"}
              data-home-touch="true"
              className={buttonClasses({ variant: "ghost", size: "sm" })}
            >
              <span>Tin tuyển dụng</span>
            </Link>
          </>
        }
      />
    );
  }

  const crmHandoffs = data.crm_pending_handoffs ?? null;
  const crmHandoffCount = crmHandoffs ? crmHandoffs.total_count : 0;
  const qldaDisputes = crmHandoffs?.qlda_disputes ?? [];
  const qldaDisputesCount = crmHandoffs?.qlda_disputes_count ?? qldaDisputes.length;
  const actionableHandoffTotal =
    crmHandoffs?.actionable_total_count ?? crmHandoffCount + qldaDisputesCount;
  const hasHandoffsTab = Boolean(isPm && crmHandoffs && actionableHandoffTotal > 0);
  const advAttention = data.qlda_salary_advance_attention;
  const advTotalCount = advAttention
    ? advAttention.needs_info_count +
      advAttention.retake_required_count +
      advAttention.not_uploaded_count
    : 0;
  const hasAdvanceTab = Boolean(isPm && advAttention);
  const hasAttendanceTab = Boolean(data.worker_attendance_anomalies);
  const defaultTab = hasHandoffsTab ? "handoffs" : "pending";
  const requestedTab = tab ?? defaultTab;
  const activeTab =
    requestedTab === "handoffs" && !hasHandoffsTab
      ? "pending"
      : requestedTab === "advance" && !hasAdvanceTab
        ? defaultTab
        : requestedTab === "attendance" && !hasAttendanceTab
          ? defaultTab
          : requestedTab;

  async function handleQuickQldaDisputeApprove(dispute: HomeQldaPendingDisputeItem) {
    if (disputeBusyId) return;
    setDisputeBusyId(dispute.dispute_id);
    setDisputeActionError(null);
    try {
      const idempotencyKey = newIdempotencyKey("home_qlda_approve");
      const response = await fetch(
        `/api/crm/disputes/${encodeURIComponent(dispute.dispute_id)}/qlda-respond`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            decision: "HANDLED",
            note: null,
          }),
        },
      );
      const json = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        setDisputeActionError(
          json?.error ?? "Không thể đồng ý khiếu nại lúc này. Vui lòng thử lại.",
        );
        return;
      }
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("bi:crm-notifications-changed"));
      }
      onRefresh();
    } catch {
      setDisputeActionError("Lỗi kết nối máy chủ khi cập nhật khiếu nại.");
    } finally {
      setDisputeBusyId(null);
    }
  }

  async function handleSubmitQldaDecline(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!declineDialogDispute || disputeBusyId) return;
    const trimmed = declineNote.trim();
    if (trimmed.length < 3 || trimmed.length > 500) {
      setDeclineValidationError("Vui lòng nhập lý do từ chối từ 3 đến 500 ký tự.");
      return;
    }
    setDisputeBusyId(declineDialogDispute.dispute_id);
    setDeclineValidationError(null);
    setDisputeActionError(null);
    try {
      const idempotencyKey = newIdempotencyKey("home_qlda_decline");
      const response = await fetch(
        `/api/crm/disputes/${encodeURIComponent(declineDialogDispute.dispute_id)}/qlda-respond`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            decision: "DECLINED",
            note: trimmed,
          }),
        },
      );
      const json = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        setDeclineValidationError(
          json?.error ?? "Không thể gửi phản hồi từ chối. Vui lòng thử lại.",
        );
        return;
      }
      setDeclineDialogDispute(null);
      setDeclineNote("");
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("bi:crm-notifications-changed"));
      }
      onRefresh();
    } catch {
      setDeclineValidationError("Lỗi kết nối máy chủ khi gửi phản hồi.");
    } finally {
      setDisputeBusyId(null);
    }
  }

  return (
    <section
      aria-label={cardTitle}
      data-testid="home-card-recruit-ops"
      data-bi-panel="card"
      className={styles.homeCard}
    >
      <div className={styles.cardHeader}>
        <div className={styles.cardTitleGroup}>
          <span className={styles.cardIconBox}>
            <Briefcase className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className={styles.cardTitle}>{cardTitle}</h2>
            <p className={styles.cardScope}>
              {isPm
                ? "Dự án phụ trách & hồ sơ tuyển dụng của tôi"
                : "Hồ sơ NLĐ tôi tuyển / nhập & rà soát CCCD"}
            </p>
          </div>
        </div>
        <div className={styles.cardHeaderActions}>
          {hasHandoffsTab ? (
            <Link
              href="/direct-entry/workers?tab=crm-handoff"
              data-home-touch="true"
              data-testid="home-recruit-crm-handoffs-link"
              className={buttonClasses({ variant: "soft", size: "sm" })}
            >
              <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {qldaDisputesCount > 0 && crmHandoffCount === 0
                  ? `Khiếu nại ghi công (${qldaDisputesCount})`
                  : qldaDisputesCount > 0
                    ? `CRM chờ xử lý (${actionableHandoffTotal})`
                    : `Chờ tiếp nhận CRM (${crmHandoffCount})`}
              </span>
            </Link>
          ) : null}
          {capabilities.can_direct_entry ? (
            <Link
              href="/direct-entry"
              data-home-touch="true"
              className={buttonClasses({ variant: "primary", size: "sm" })}
            >
              <span>+ Nhập hồ sơ</span>
            </Link>
          ) : null}
          {isPm ? (
            <Link
              href="/recruitment-posts/new"
              data-home-touch="true"
              className={buttonClasses({ variant: "outline", size: "sm" })}
            >
              <span>+ Đăng tin</span>
            </Link>
          ) : (
            <Link
              href="/recruitment-posts?tab=published"
              data-home-touch="true"
              className={buttonClasses({ variant: "outline", size: "sm" })}
            >
              <span>Tin đang tuyển</span>
            </Link>
          )}
        </div>
      </div>

      <div className={styles.kpiRow} data-cols="4">
        <div className={styles.kpiBox} data-tone={data.my_hired_month_count > 0 ? "success" : undefined}>
          <span className={styles.kpiLabel}>Tuyển tuần / tháng</span>
          <span className={styles.kpiValue}>
            {data.my_hired_week_count} / {data.my_hired_month_count}
          </span>
        </div>
        <div
          className={styles.kpiBox}
          data-tone={
            isPm
              ? hasHandoffsTab
                ? "warning"
                : data.transfer_unread_count > 0
                  ? "danger"
                  : undefined
              : data.pending_confirmation_count > 0
                ? "warning"
                : undefined
          }
        >
          <span className={styles.kpiLabel}>
            {isPm
              ? hasHandoffsTab
                ? qldaDisputesCount > 0 && crmHandoffCount === 0
                  ? "Khiếu nại nguồn tuyển"
                  : "Chờ tiếp nhận & Khiếu nại CRM"
                : transferKpiLabel
              : "Chờ xác nhận"}
          </span>
          <span className={styles.kpiValue}>
            {isPm
              ? hasHandoffsTab
                ? actionableHandoffTotal
                : data.transfer_unread_count
              : data.pending_confirmation_count}
          </span>
        </div>
        <div
          className={styles.kpiBox}
          data-tone={data.cccd_needs_review_count > 0 ? "warning" : undefined}
        >
          <span className={styles.kpiLabel}>Rà soát CCCD</span>
          <span className={styles.kpiValue}>{data.cccd_needs_review_count}</span>
        </div>
        <div
          className={styles.kpiBox}
          data-tone={
            isPm && advTotalCount > 0
              ? "warning"
              : data.open_posts_count > 0
                ? "primary"
                : undefined
          }
        >
          <span className={styles.kpiLabel}>
            {isPm && advAttention ? "Ứng lương dự án" : "Tin đang mở"}
          </span>
          <span className={styles.kpiValue}>
            {isPm && advAttention ? advTotalCount : data.open_posts_count}
          </span>
        </div>
      </div>

      {hasHandoffsTab || hasAdvanceTab || hasAttendanceTab ? (
        <div className={styles.miniTabTrack} role="tablist" aria-label="Nhánh tuyển dụng và dự án">
          {hasHandoffsTab ? (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "handoffs"}
              onClick={() => setTab("handoffs")}
              className={styles.miniTabBtn}
            >
              <span>Tiếp nhận & Khiếu nại CRM</span>
              <span className={styles.miniTabCount}>{actionableHandoffTotal}</span>
            </button>
          ) : null}
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "pending"}
            onClick={() => setTab("pending")}
            className={styles.miniTabBtn}
          >
            <span>Hồ sơ & Điều chuyển</span>
            <span className={styles.miniTabCount}>{data.pending_items.length}</span>
          </button>
          {hasAdvanceTab ? (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "advance"}
              onClick={() => setTab("advance")}
              className={styles.miniTabBtn}
            >
              <span>Ứng lương dự án</span>
              <span className={styles.miniTabCount}>{advTotalCount}</span>
            </button>
          ) : null}
          {hasAttendanceTab ? (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "attendance"}
              onClick={() => setTab("attendance")}
              className={styles.miniTabBtn}
            >
              <span>Chấm công NLĐ</span>
              <span className={styles.miniTabCount}>
                {data.worker_attendance_anomalies?.open_count ?? 0}
              </span>
            </button>
          ) : null}
        </div>
      ) : null}

      {activeTab === "handoffs" && crmHandoffs ? (
        <div className="space-y-2.5">
          {disputeActionError ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {disputeActionError}
            </div>
          ) : null}
          {qldaDisputes.length > 0 ? (
            <div className={styles.itemList} data-testid="home-recruit-crm-dispute-list">
              {qldaDisputes.slice(0, 4).map((dispute) => {
                const displayName =
                  dispute.worker_name?.trim() || dispute.full_name?.trim() || "Chưa rõ họ tên";
                const targetProject =
                  dispute.target_project_name?.trim() || dispute.project_name?.trim() || "";
                const isBusy = disputeBusyId === dispute.dispute_id;
                return (
                  <div
                    key={dispute.dispute_id}
                    data-testid="home-recruit-crm-dispute-row"
                    className={styles.itemRow}
                  >
                    <div className={styles.itemBody}>
                      <div className={styles.itemTitleRow}>
                        <span className={styles.itemTitle}>{displayName}</span>
                        <StatusBadge tone="warning">Khiếu nại nguồn tuyển</StatusBadge>
                        {dispute.worker_code ? (
                          <StatusBadge tone="neutral">{dispute.worker_code}</StatusBadge>
                        ) : null}
                      </div>
                      <p className={styles.itemMeta}>
                        {dispute.employee_code}
                        {targetProject ? ` · ${targetProject}` : ""}
                        {` · Khiếu nại: ${dispute.claimant_display_name}`}
                        {dispute.live_entry_recruiter_name
                          ? ` · Đang ghi: ${dispute.live_entry_recruiter_name}`
                          : ""}
                      </p>
                      <p className={styles.itemMeta}>Lý do: {dispute.reason}</p>
                    </div>
                    <div className={styles.itemActions}>
                      <button
                        type="button"
                        disabled={Boolean(disputeBusyId)}
                        onClick={() => void handleQuickQldaDisputeApprove(dispute)}
                        data-home-touch="true"
                        data-testid={`home-recruit-dispute-approve-${dispute.dispute_id}`}
                        className={buttonClasses({ variant: "primary", size: "sm" })}
                      >
                        <span>{isBusy ? "Đang xử lý..." : "Đồng ý"}</span>
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(disputeBusyId)}
                        onClick={() => {
                          setDeclineDialogDispute(dispute);
                          setDeclineNote("");
                          setDeclineValidationError(null);
                        }}
                        data-home-touch="true"
                        data-testid={`home-recruit-dispute-decline-${dispute.dispute_id}`}
                        className={buttonClasses({ variant: "outline", size: "sm" })}
                      >
                        <span>Từ chối</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
          {crmHandoffs.items.length === 0 ? (
            qldaDisputes.length === 0 ? (
              <div className={styles.emptyNote}>
                Hiện không có ứng viên nào từ CRM đang chờ dự án tiếp nhận.
              </div>
            ) : null
          ) : (
            <div className={styles.itemList}>
            {crmHandoffs.items.slice(0, 4).map((handoff) => (
              <div
                key={handoff.conversion_id}
                data-testid="home-recruit-crm-handoff-row"
                className={styles.itemRow}
              >
                <div className={styles.itemBody}>
                  <div className={styles.itemTitleRow}>
                    <span className={styles.itemTitle}>{handoff.full_name}</span>
                    <StatusBadge tone="neutral">{handoff.worker_code}</StatusBadge>
                    <StatusBadge tone="info">{handoff.target_project_name}</StatusBadge>
                  </div>
                  <p className={styles.itemMeta}>
                    {handoff.phone ? `SĐT ${handoff.phone} · ` : ""}
                    Chuyên viên CRM: {handoff.advisor_display_name}
                    {handoff.handoff_note ? ` · ${handoff.handoff_note}` : ""}
                  </p>
                </div>
                <div className={styles.itemActions}>
                  <Link
                    href={buildHomeCrmHandoffAcceptHref(
                      handoff.worker_id,
                      handoff.target_project_id,
                      handoff.advisor_recruiter_id,
                    )}
                    data-home-touch="true"
                    data-testid="home-recruit-crm-handoff-accept"
                    className={buttonClasses({ variant: "primary", size: "sm" })}
                  >
                    <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Tiếp nhận</span>
                  </Link>
                  <Link
                    href="/direct-entry/workers?tab=crm-handoff"
                    data-home-touch="true"
                    className={buttonClasses({ variant: "outline", size: "sm" })}
                  >
                    <span>Mở danh sách</span>
                  </Link>
                </div>
              </div>
            ))}
          </div>
          )}
        </div>
      ) : activeTab === "pending" ? (
        <div className="space-y-2.5">
          {loanError ? (
            <div
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800/40 dark:bg-rose-950/30 dark:text-rose-200"
              role="alert"
              data-testid="home-loan-decision-error"
            >
              {loanError}
            </div>
          ) : null}
          {loanFeedback ? (
            <div
              className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-800/40 dark:bg-emerald-950/30 dark:text-emerald-200"
              role="status"
              data-testid="home-loan-decision-feedback"
            >
              {loanFeedback}
            </div>
          ) : null}
          {data.pending_items.length === 0 ? (
            <div className={styles.emptyNote}>
              Không có hồ sơ chờ xác nhận, điều chuyển hoặc lỗi CCCD cần xử lý.
            </div>
          ) : (
            <div className={styles.itemList}>
              {data.pending_items.slice(0, 4).map((item) => {
                const isCccdIssue =
                  item.issue_kind === "CCCD_MISMATCH" ||
                  item.issue_kind === "CCCD_QR_UNREADABLE" ||
                  item.issue_kind === "CCCD_PENDING";
                const isTempLoan = item.issue_kind === "TEMPORARY_LOAN_NOTIFICATION";
                const isTransfer = item.issue_kind === "TRANSFER_NOTIFICATION";
                const safeDeepLink =
                  typeof item.deep_link_path === "string" &&
                  item.deep_link_path.startsWith("/direct-entry/workers")
                    ? item.deep_link_path
                    : null;
                const managedEntryHref =
                  safeDeepLink ??
                  `/direct-entry/workers?scope=managed&project_id=${encodeURIComponent(item.project_id)}&entry_id=${encodeURIComponent(item.entry_id)}`;
                const actionHref = isCccdIssue
                  ? "/dashboard?tab=cccd-review"
                  : isTempLoan || isTransfer
                    ? managedEntryHref
                    : "/direct-entry/workers?scope=recruited";
                const targetEntryId = item.target_entry_id ?? null;

                return (
                  <div
                    key={`${item.notification_id ?? item.entry_id}:${item.issue_kind}`}
                    className={styles.itemRow}
                  >
                    <div className={styles.itemBody}>
                      <div className={styles.itemTitleRow}>
                        <span className={styles.itemTitle}>{item.worker_name}</span>
                        <StatusBadge
                          tone={isTransfer ? "danger" : isTempLoan || isCccdIssue ? "warning" : "info"}
                        >
                          {RECRUIT_ISSUE_LABELS[item.issue_kind] ?? "Cần kiểm tra"}
                        </StatusBadge>
                      </div>
                      <p className={styles.itemMeta}>
                        {isTempLoan ? (
                          <>
                            {item.employee_code ? `${item.employee_code} · ` : ""}
                            {item.source_project_name ? `Dự án chính: ${item.source_project_name} · ` : ""}
                            {`Tăng cường tới: ${item.target_project_name ?? item.project_name ?? "Dự án khác"}`}
                            {item.first_work_date ? ` · Vào làm ${formatShortDate(item.first_work_date)}` : ""}
                          </>
                        ) : (
                          <>
                            {item.employee_code}
                            {item.project_name ? ` · ${item.project_name}` : ""}
                            {item.first_work_date ? ` · Vào làm ${formatShortDate(item.first_work_date)}` : ""}
                          </>
                        )}
                      </p>
                    </div>
                    <div className={styles.itemActions}>
                      {isTempLoan && targetEntryId ? (
                        <>
                          <button
                            type="button"
                            data-home-touch="true"
                            data-testid={`home-loan-approve-${targetEntryId}`}
                            disabled={loanBusyEntryId !== null}
                            onClick={() =>
                              void handleTemporaryLoanDecision(targetEntryId, item.worker_name, "APPROVE")
                            }
                            className={buttonClasses({ variant: "primary", size: "sm" })}
                          >
                            <span>{loanBusyEntryId === targetEntryId ? "Đang xử lý…" : "Xác nhận tăng cường"}</span>
                          </button>
                          <button
                            type="button"
                            data-home-touch="true"
                            data-testid={`home-loan-reject-${targetEntryId}`}
                            disabled={loanBusyEntryId !== null}
                            onClick={() =>
                              void handleTemporaryLoanDecision(targetEntryId, item.worker_name, "REJECT")
                            }
                            className={buttonClasses({ variant: "outline", size: "sm" })}
                          >
                            <span>Từ chối</span>
                          </button>
                        </>
                      ) : null}
                      <Link
                        href={actionHref}
                        data-home-touch="true"
                        data-testid={
                          isTempLoan
                            ? `home-loan-open-${item.entry_id}`
                            : isTransfer
                              ? `home-transfer-open-${item.entry_id}`
                              : undefined
                        }
                        className={buttonClasses({
                          variant: isTransfer ? "soft" : "outline",
                          size: "sm",
                        })}
                      >
                        <span>
                          {isTempLoan
                            ? "Mở & Xác nhận"
                            : isTransfer
                              ? "Mở & Cho nghỉ"
                              : isCccdIssue
                                ? "Rà soát"
                                : "Xem hồ sơ"}
                        </span>
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : activeTab === "advance" && advAttention ? (
        advAttention.items.length === 0 ? (
          <div className={styles.emptyNote}>
            Không có đề xuất ứng lương nào cần QLDA bổ sung hoặc tải chứng từ.
          </div>
        ) : (
          <div className={styles.itemList}>
            {advAttention.items.slice(0, 4).map((adv) => {
              const badge = formatSalaryAdvanceStateVi(adv.request_state, adv.evidence_review_state);
              return (
                <div key={adv.request_id} className={styles.itemRow}>
                  <div className={styles.itemBody}>
                    <div className={styles.itemTitleRow}>
                      <span className={styles.itemTitle}>{adv.worker_name}</span>
                      <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                    </div>
                    <p className={styles.itemMeta}>
                      <span className={styles.tabular}>{formatVnd(adv.requested_amount_vnd)}</span>
                      {adv.project_name ? ` · ${adv.project_name}` : ""}
                    </p>
                  </div>
                  <div className={styles.itemActions}>
                    <Link
                      href="/salary-advances"
                      data-home-touch="true"
                      className={buttonClasses({ variant: "soft", size: "sm" })}
                    >
                      <span>Xử lý</span>
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : data.worker_attendance_anomalies ? (
        <div className={styles.itemList}>
          <div className={styles.itemRow}>
            <div className={styles.itemBody}>
              <p className={styles.itemTitle}>Theo dõi chấm công ca làm việc NLĐ</p>
              <p className={styles.itemMeta}>
                Thiếu lượt ra ca:{" "}
                <strong className={styles.tabular}>
                  {data.worker_attendance_anomalies.missing_checkout_count}
                </strong>{" "}
                · Đổi dự án giữa ca:{" "}
                <strong className={styles.tabular}>
                  {data.worker_attendance_anomalies.project_changed_mid_shift_count}
                </strong>
              </p>
            </div>
            <div className={styles.itemActions}>
              <Link
                href="/attendance/workers"
                data-home-touch="true"
                className={buttonClasses({ variant: "outline", size: "sm" })}
              >
                <span>Mở chấm công NLĐ</span>
              </Link>
            </div>
          </div>
        </div>
      ) : null}

      <FormDialog
        open={Boolean(declineDialogDispute)}
        onOpenChange={(open) => {
          if (!open && !disputeBusyId) {
            setDeclineDialogDispute(null);
            setDeclineValidationError(null);
          }
        }}
        title="Từ chối khiếu nại nguồn tuyển"
        description={
          declineDialogDispute
            ? `Nhập lý do từ chối khiếu nại của ${declineDialogDispute.claimant_display_name} cho hồ sơ ${declineDialogDispute.worker_name?.trim() || declineDialogDispute.full_name} (${declineDialogDispute.employee_code}).`
            : undefined
        }
        closeDisabled={Boolean(disputeBusyId)}
        dataTestId="home-recruit-dispute-decline-dialog"
      >
        <form onSubmit={(e) => void handleSubmitQldaDecline(e)} className="space-y-3">
          <div>
            <label
              htmlFor="home-recruit-dispute-decline-note"
              className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]"
            >
              Lý do từ chối (từ 3 đến 500 ký tự)
            </label>
            <textarea
              id="home-recruit-dispute-decline-note"
              data-testid="home-recruit-dispute-decline-note"
              rows={3}
              value={declineNote}
              onChange={(e) => setDeclineNote(e.target.value)}
              placeholder="Ví dụ: NLĐ tự đến cổng nhà máy đăng ký trực tiếp cùng NVTD khác..."
              className="w-full rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text-primary)]"
              disabled={Boolean(disputeBusyId)}
            />
          </div>
          {declineValidationError ? (
            <p className="text-xs text-rose-600">{declineValidationError}</p>
          ) : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={Boolean(disputeBusyId)}
              onClick={() => {
                setDeclineDialogDispute(null);
                setDeclineValidationError(null);
              }}
              className={buttonClasses({ variant: "outline", size: "sm" })}
            >
              Đóng
            </button>
            <button
              type="submit"
              disabled={Boolean(disputeBusyId)}
              data-testid="home-recruit-dispute-decline-submit"
              className={buttonClasses({ variant: "danger", size: "sm" })}
            >
              {disputeBusyId ? "Đang gửi..." : "Xác nhận từ chối"}
            </button>
          </div>
        </form>
      </FormDialog>
    </section>
  );
}

/* ============================================================================
 * Card 5: card_attendance_self (Personal Attendance, Leave, Work Reports & Bulletins)
 * ========================================================================== */
export function AttendanceSelfCard({
  data,
  status,
  capabilities,
  officeTwoColumn = false,
  onRefresh,
}: {
  data: HomeCardAttendanceSelf | null;
  status: HomeCardStatus;
  capabilities: HomeCapabilitiesSummary;
  officeTwoColumn?: boolean;
  onRefresh: () => void;
}) {
  const notify = useNotify();
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  if (status === "degraded") {
    return <HomeDegradedCard cardId="card_attendance_self" title="Công việc & Cá nhân" onRetry={onRefresh} />;
  }
  if (!data) return null;

  const markBulletinRead = async (bulletinId: string) => {
    setMarkingId(bulletinId);
    try {
      const res = await fetch(`/api/bulletins/${encodeURIComponent(bulletinId)}/read`, {
        method: "POST",
        credentials: "same-origin",
      });
      if (!res.ok) {
        notify.error({ title: "Chưa đánh dấu đã đọc được bản tin" });
        return;
      }
      onRefresh();
    } catch {
      notify.error({ title: "Không kết nối được máy chủ bản tin" });
    } finally {
      setMarkingId(null);
    }
  };

  const markAllBulletinsRead = async () => {
    setMarkingAll(true);
    try {
      const res = await fetch("/api/bulletins/read-all", {
        method: "POST",
        credentials: "same-origin",
      });
      if (!res.ok) {
        notify.error({ title: "Chưa đánh dấu tất cả bản tin" });
        return;
      }
      notify.success({ title: "Đã đánh dấu đã đọc tất cả bản tin" });
      onRefresh();
    } catch {
      notify.error({ title: "Không kết nối được máy chủ bản tin" });
    } finally {
      setMarkingAll(false);
    }
  };

  const leaveAvailableText = data.leave.profile_configured
    ? `${formatHalfDays(data.leave.available_units)} ngày`
    : "Chưa thiết lập";

  const personalSection = (
    <div className="space-y-3 min-w-0">
      <div className={styles.kpiRow} data-cols="2">
        <div
          className={styles.kpiBox}
          data-tone={data.today_checkin.checked_in ? "success" : "warning"}
        >
          <span className={styles.kpiLabel}>Chấm công hôm nay</span>
          <span className={styles.kpiValue}>
            {data.today_checkin.checked_in
              ? `${data.today_checkin.checkin_count} lượt`
              : "Chưa chấm"}
          </span>
        </div>
        <div className={styles.kpiBox} data-tone="primary">
          <span className={styles.kpiLabel}>Phép năm khả dụng</span>
          <span className={styles.kpiValue}>{leaveAvailableText}</span>
        </div>
      </div>

      <div className="rounded-xl border border-border bg-surface-muted px-3 py-2.5 text-xs text-muted space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            Tháng {data.month_attendance.year_month}:{" "}
            <strong className="text-foreground tabular-nums">
              {data.month_attendance.checked_in_days}
            </strong>{" "}
            ngày có công ·{" "}
            <strong className="text-foreground tabular-nums">
              {data.leave.pending_requests_count}
            </strong>{" "}
            đơn phép chờ duyệt
          </span>
          {capabilities.can_access_leave ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Link
                href="/leave"
                data-home-touch="true"
                className={buttonClasses({ variant: "outline", size: "sm" })}
              >
                <CalendarCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Nghỉ phép</span>
              </Link>
              {data.my_explanations.today_eligible_missing_or_late_count > 0 ||
              data.my_explanations.pending_count > 0 ? (
                <Link
                  href="/leave?tab=explanations"
                  data-home-touch="true"
                  className={buttonClasses({ variant: "soft", size: "sm" })}
                >
                  <span>Giải trình công</span>
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>
        {data.leave.carry_over_units > 0 && data.leave.carry_over_expires_after_date ? (
          <p className="text-[11px] text-amber-700 dark:text-amber-300">
            Có {formatHalfDays(data.leave.carry_over_units)} ngày phép chuyển năm hết hạn sau{" "}
            {formatShortDate(data.leave.carry_over_expires_after_date)}.
          </p>
        ) : null}
      </div>

      {data.my_work_reports.has_obligations ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--navy)]">
              Báo cáo công việc của tôi ({data.my_work_reports.active_count})
            </span>
            <Link
              href="/work-reports"
              data-home-touch="true"
              className="text-xs font-medium text-primary hover:underline"
            >
              Mở tất cả
            </Link>
          </div>
          {data.my_work_reports.items.length === 0 ? (
            <div className={styles.emptyNote}>Không có kỳ báo cáo cần nộp ngay.</div>
          ) : (
            <div className={styles.itemList}>
              {data.my_work_reports.items.slice(0, 3).map((rep) => (
                <div key={rep.obligation_id} className={styles.itemRow}>
                  <div className={styles.itemBody}>
                    <div className={styles.itemTitleRow}>
                      <span className={styles.itemTitle}>{rep.template_name}</span>
                      <StatusBadge
                        tone={
                          rep.is_overdue || rep.submission_state === "REJECTED"
                            ? "danger"
                            : "warning"
                        }
                      >
                        {rep.is_overdue
                          ? "Quá hạn"
                          : WORK_REPORT_STATE_LABELS[rep.submission_state] ?? "Cần nộp"}
                      </StatusBadge>
                    </div>
                    <p className={styles.itemMeta}>
                      Kỳ {rep.period_key} · Hạn {formatShortDateTime(rep.due_at)}
                    </p>
                  </div>
                  <div className={styles.itemActions}>
                    <Link
                      href="/work-reports"
                      data-home-touch="true"
                      className={buttonClasses({ variant: "soft", size: "sm" })}
                    >
                      <span>{rep.submission_state === "REJECTED" ? "Sửa & nộp lại" : "Mở"}</span>
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );

  const bulletinsSection = (
    <div className="space-y-2 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Newspaper className="h-4 w-4 text-primary" aria-hidden="true" />
          <span className="text-xs font-semibold text-[var(--navy)]">Bản tin HRPartner</span>
          {data.bulletins.unread_count > 0 ? (
            <StatusBadge tone="danger">{data.bulletins.unread_count} chưa đọc</StatusBadge>
          ) : (
            <StatusBadge tone="success">Đã đọc hết</StatusBadge>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {data.bulletins.unread_count > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              loading={markingAll}
              data-home-touch="true"
              onClick={markAllBulletinsRead}
            >
              <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Đọc tất cả</span>
            </Button>
          ) : null}
          <Link
            href="/bulletins"
            data-home-touch="true"
            className="text-xs font-medium text-primary hover:underline"
          >
            Xem kho tin
          </Link>
        </div>
      </div>

      {data.bulletins.items.length === 0 ? (
        <div className={styles.emptyNote}>Chưa có bản tin nội bộ mới.</div>
      ) : (
        <div className={styles.itemList}>
          {data.bulletins.items.slice(0, 3).map((b) => (
            <div key={b.bulletin_id} className={styles.itemRow}>
              <div className={styles.itemBody}>
                <div className={styles.itemTitleRow}>
                  <span className={styles.itemTitle}>{b.title}</span>
                  {b.is_pinned ? <StatusBadge tone="primary">Ghim</StatusBadge> : null}
                  {b.is_unread ? <StatusBadge tone="warning">Mới</StatusBadge> : null}
                </div>
                <p className={styles.itemMeta}>
                  {b.published_at ? formatShortDateTime(b.published_at) : "Bản tin nội bộ"}
                </p>
              </div>
              <div className={styles.itemActions}>
                {b.is_unread ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    loading={markingId === b.bulletin_id}
                    data-home-touch="true"
                    onClick={() => void markBulletinRead(b.bulletin_id)}
                  >
                    <span>Đã đọc</span>
                  </Button>
                ) : null}
                <Link
                  href="/bulletins"
                  data-home-touch="true"
                  className={buttonClasses({ variant: "ghost", size: "sm" })}
                >
                  <span>Đọc</span>
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <section
      aria-label="Không gian cá nhân và bản tin"
      data-testid="home-card-attendance-self"
      data-bi-panel="card"
      className={styles.homeCard}
    >
      <div className={styles.cardHeader}>
        <div className={styles.cardTitleGroup}>
          <span className={styles.cardIconBox}>
            <CalendarCheck className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className={styles.cardTitle}>Công việc & Cá nhân</h2>
            <p className={styles.cardScope}>
              Chấm công, phép năm, báo cáo cá nhân & bản tin nội bộ
            </p>
          </div>
        </div>
      </div>

      {officeTwoColumn ? (
        <div className={styles.officeBalancedGrid}>
          {personalSection}
          {bulletinsSection}
        </div>
      ) : (
        <div className="space-y-4">
          {personalSection}
          {bulletinsSection}
        </div>
      )}
    </section>
  );
}

/* ============================================================================
 * Card 6: card_partner_finance (Project Accountant Salary Advances & Vendor Finance)
 * ========================================================================== */
export function PartnerFinanceCard({
  data,
  status,
  quiet = false,
  onRefresh,
}: {
  data: HomeCardPartnerFinance | null;
  status: HomeCardStatus;
  quiet?: boolean;
  onRefresh: () => void;
}) {
  const [tab, setTab] = useState<"advance" | "vendor">("advance");

  if (status === "degraded") {
    return (
      <HomeDegradedCard
        cardId="card_partner_finance"
        title="Ứng lương & Công nợ Đối tác"
        onRetry={onRefresh}
      />
    );
  }
  if (!data) return null;

  const hasAdvance = Boolean(data.salary_advance_accountant);
  const hasVendor = Boolean(data.vendor_finance);
  const cardTitle =
    hasAdvance && hasVendor
      ? "Ứng lương NLĐ & Công nợ Đối tác"
      : hasAdvance
        ? "Duyệt Ứng lương NLĐ (Kế toán)"
        : "Công nợ Đối tác (Vendor & CTV)";

  if (quiet) {
    return (
      <HomeQuietBar
        cardId="card_partner_finance"
        title={cardTitle}
        summaryText="Không có phiếu ứng lương chờ duyệt hoặc công nợ quá hạn"
        actions={
          <>
            {hasAdvance ? (
              <Link
                href="/salary-advances"
                data-home-touch="true"
                className={buttonClasses({ variant: "outline", size: "sm" })}
              >
                <span>Mở Ứng lương</span>
              </Link>
            ) : null}
            {hasVendor ? (
              <Link
                href="/finance/vendors"
                data-home-touch="true"
                className={buttonClasses({ variant: "ghost", size: "sm" })}
              >
                <span>Sổ công nợ</span>
              </Link>
            ) : null}
          </>
        }
      />
    );
  }

  const activeTab =
    tab === "advance" && !hasAdvance
      ? "vendor"
      : tab === "vendor" && !hasVendor
        ? "advance"
        : tab;

  return (
    <section
      aria-label={cardTitle}
      data-testid="home-card-partner-finance"
      data-bi-panel="card"
      className={styles.homeCard}
    >
      <div className={styles.cardHeader}>
        <div className={styles.cardTitleGroup}>
          <span className={styles.cardIconBox}>
            {activeTab === "advance" ? (
              <Banknote className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Wallet className="h-4 w-4" aria-hidden="true" />
            )}
          </span>
          <div>
            <h2 className={styles.cardTitle}>{cardTitle}</h2>
            <p className={styles.cardScope}>
              {data.visibility_scope === "ALL"
                ? "Phạm vi tài chính toàn công ty"
                : "Theo dự án được phân công phụ trách"}
            </p>
          </div>
        </div>
        <div className={styles.cardHeaderActions}>
          {hasAdvance ? (
            <Link
              href="/salary-advances"
              data-home-touch="true"
              className={buttonClasses({ variant: "outline", size: "sm" })}
            >
              <span>Ứng lương</span>
            </Link>
          ) : null}
          {hasVendor ? (
            <Link
              href="/finance/reports"
              data-home-touch="true"
              className={buttonClasses({ variant: "ghost", size: "sm" })}
            >
              <span>Báo cáo tháng</span>
            </Link>
          ) : null}
        </div>
      </div>

      {hasAdvance && hasVendor ? (
        <div className={styles.miniTabTrack} role="tablist" aria-label="Phân hệ tài chính">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "advance"}
            onClick={() => setTab("advance")}
            className={styles.miniTabBtn}
          >
            <span>Duyệt ứng lương NLĐ</span>
            <span className={styles.miniTabCount}>
              {(data.salary_advance_accountant?.open_count ?? 0) +
                (data.salary_advance_accountant?.pending_review_count ?? 0)}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "vendor"}
            onClick={() => setTab("vendor")}
            className={styles.miniTabBtn}
          >
            <span>Công nợ Vendor & CTV</span>
            <span className={styles.miniTabCount}>
              {(data.vendor_finance?.overdue_entry_count ?? 0) +
                (data.vendor_finance?.due_today_entry_count ?? 0)}
            </span>
          </button>
        </div>
      ) : null}

      {activeTab === "advance" && data.salary_advance_accountant ? (
        <div className="space-y-3">
          <div className={styles.kpiRow} data-cols="3" data-money="true">
            <div
              className={styles.kpiBox}
              data-tone={data.salary_advance_accountant.open_count > 0 ? "danger" : undefined}
            >
              <span className={styles.kpiLabel}>Chờ quyết định</span>
              <span className={styles.kpiValue}>{data.salary_advance_accountant.open_count}</span>
            </div>
            <div
              className={styles.kpiBox}
              data-tone={
                data.salary_advance_accountant.pending_review_count > 0 ? "warning" : undefined
              }
            >
              <span className={styles.kpiLabel}>Chờ đối chiếu chứng từ</span>
              <span className={styles.kpiValue}>
                {data.salary_advance_accountant.pending_review_count}
              </span>
            </div>
            <div className={styles.kpiBox}>
              <span className={styles.kpiLabel}>Tổng tiền chờ duyệt</span>
              <span className={styles.kpiValue} data-money="true">
                {formatVnd(data.salary_advance_accountant.open_amount_vnd)}
              </span>
            </div>
          </div>

          {data.salary_advance_accountant.items.length === 0 ? (
            <div className={styles.emptyNote}>Không có phiếu ứng lương cần xử lý.</div>
          ) : (
            <div className={styles.itemList}>
              {data.salary_advance_accountant.items.slice(0, 4).map((adv) => {
                const badge = formatSalaryAdvanceStateVi(
                  adv.request_state,
                  adv.evidence_review_state,
                );
                const missingPortrait =
                  adv.payment_method === "CASH" && !adv.has_validated_portrait;
                return (
                  <div key={adv.request_id} className={styles.itemRow}>
                    <div className={styles.itemBody}>
                      <div className={styles.itemTitleRow}>
                        <span className={styles.itemTitle}>{adv.worker_name}</span>
                        <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                        {missingPortrait ? (
                          <StatusBadge tone="danger">
                            <FileWarning className="h-3 w-3" aria-hidden="true" />
                            <span>Thiếu ảnh chân dung NLĐ</span>
                          </StatusBadge>
                        ) : null}
                      </div>
                      <p className={styles.itemMeta}>
                        <span className={styles.tabular}>{formatVnd(adv.requested_amount_vnd)}</span>
                        {adv.project_name ? ` · ${adv.project_name}` : ""}
                        {adv.pm_display_name ? ` · Đề xuất: ${adv.pm_display_name}` : ""}
                      </p>
                    </div>
                    <div className={styles.itemActions}>
                      <Link
                        href="/salary-advances"
                        data-home-touch="true"
                        className={buttonClasses({ variant: "soft", size: "sm" })}
                      >
                        <span>Xử lý</span>
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {activeTab === "vendor" && data.vendor_finance ? (
        <div className="space-y-3">
          <div className={styles.kpiRow} data-cols="4" data-money="true">
            <div
              className={styles.kpiBox}
              data-tone={data.vendor_finance.overdue_entry_count > 0 ? "danger" : undefined}
            >
              <span className={styles.kpiLabel}>
                Quá hạn ({data.vendor_finance.overdue_entry_count})
              </span>
              <span className={styles.kpiValue} data-money="true">
                {formatVnd(data.vendor_finance.overdue_payable_minor)}
              </span>
            </div>
            <div
              className={styles.kpiBox}
              data-tone={data.vendor_finance.due_today_entry_count > 0 ? "warning" : undefined}
            >
              <span className={styles.kpiLabel}>
                Đến hạn hôm nay ({data.vendor_finance.due_today_entry_count})
              </span>
              <span className={styles.kpiValue} data-money="true">
                {formatVnd(data.vendor_finance.due_today_payable_minor)}
              </span>
            </div>
            <div className={styles.kpiBox} data-tone="primary">
              <span className={styles.kpiLabel}>Quỹ tạm ứng</span>
              <span className={styles.kpiValue} data-money="true">
                {formatVnd(data.vendor_finance.shared_advance_balance_minor)}
              </span>
            </div>
            <div className={styles.kpiBox}>
              <span className={styles.kpiLabel}>Chưa khởi tạo sổ</span>
              <span className={styles.kpiValue}>
                {data.vendor_finance.uninitialized_vendor_count}
              </span>
            </div>
          </div>

          {data.vendor_finance.hot_subledgers.length === 0 ? (
            <div className={styles.emptyNote}>Không có sổ công nợ quá hạn hoặc đến hạn hôm nay.</div>
          ) : (
            <div className={styles.itemList}>
              {data.vendor_finance.hot_subledgers.slice(0, 4).map((ledger, idx) => {
                const dueTone =
                  ledger.due_status === "OVERDUE"
                    ? "danger"
                    : ledger.due_status === "DUE_TODAY"
                      ? "warning"
                      : "neutral";
                const dueLabel =
                  ledger.due_status === "OVERDUE"
                    ? "Quá hạn"
                    : ledger.due_status === "DUE_TODAY"
                      ? "Đến hạn hôm nay"
                      : "Phải trả";
                const targetHref =
                  ledger.partner_kind === "VENDOR"
                    ? `/finance/vendors/${encodeURIComponent(ledger.partner_id)}`
                    : "/finance/vendors";

                return (
                  <div
                    key={`${ledger.partner_id}:${ledger.project_id ?? "none"}:${ledger.contract_type}:${idx}`}
                    className={styles.itemRow}
                  >
                    <div className={styles.itemBody}>
                      <div className={styles.itemTitleRow}>
                        <span className={styles.itemTitle}>{ledger.partner_display_name}</span>
                        <StatusBadge tone="neutral">
                          {ledger.partner_kind === "VENDOR" ? "Vendor" : "CTV"}
                        </StatusBadge>
                        <StatusBadge tone={dueTone}>{dueLabel}</StatusBadge>
                      </div>
                      <p className={styles.itemMeta}>
                        {ledger.project_display_name ?? "Sổ chung"} ·{" "}
                        {CONTRACT_TYPE_LABELS[ledger.contract_type] ?? "Chưa phân loại"} · Dư:{" "}
                        <strong className={styles.tabular}>
                          {formatVnd(ledger.current_balance_minor)}
                        </strong>
                      </p>
                    </div>
                    <div className={styles.itemActions}>
                      <Link
                        href={targetHref}
                        data-home-touch="true"
                        className={buttonClasses({ variant: "outline", size: "sm" })}
                      >
                        <span>Mở sổ</span>
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

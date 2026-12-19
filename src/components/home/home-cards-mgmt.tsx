"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  BarChart3,
  ClipboardCheck,
  GitMerge,
  MessageSquare,
  Settings,
  ShieldAlert,
  Users,
} from "lucide-react";

import { useOrgBranding } from "@/lib/appearance/branding-context";
import type {
  HomeCardAdmin,
  HomeCardBod0Pii,
  HomeCardCrmManage,
  HomeCardManagerPeople,
  HomeCardStatus,
} from "@/lib/home/home-contract";
import { StatusBadge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import {
  HomeDegradedCard,
  HomeQuietBar,
  formatHalfDays,
  formatShortDate,
  formatShortDateTime,
  formatVnd,
} from "./home-cards-ops";
import styles from "./home-workspace.module.css";

const RECONCILE_TIER_LABELS: Readonly<Record<string, string>> = {
  TIER1_WORKER_ID: "Khớp tự động CCCD",
  TIER2_HANDOFF_PHONE: "Khớp lịch hẹn SĐT",
  TIER3_MANAGER_RECONCILED: "Đối soát ghi công",
};

const LEAVE_PAY_LABELS: Readonly<Record<string, string>> = {
  PAID: "Nghỉ hưởng lương",
  UNPAID: "Nghỉ không lương",
  ANNUAL: "Phép năm",
  SICK: "Nghỉ ốm",
  MARRIAGE: "Nghỉ cưới",
  BEREAVEMENT: "Nghỉ hiếu",
};

const SLOT_STATUS_LABELS: Readonly<Record<string, string>> = {
  MISSING: "Thiếu lượt chấm",
  OUT_OF_GRACE: "Lệch khung giờ",
};

const CHANNEL_KEY_LABELS: Readonly<Record<string, string>> = {
  hrp_ctv: "CTV tuyển dụng",
  vendor: "Đối tác Vendor",
};

function formatDurationSecondsVi(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds < 60) return `${Math.round(seconds)} giây`;
  const minutes = Math.round(seconds / 60);
  return `${minutes} phút`;
}

/* ============================================================================
 * Card 2: card_crm_manage (CRM Dispatch, Inbox Assignment & Reconcile)
 * ========================================================================== */
export function CrmManageCard({
  data,
  status,
  quiet = false,
  onRefresh,
}: {
  data: HomeCardCrmManage | null;
  status: HomeCardStatus;
  quiet?: boolean;
  onRefresh: () => void;
}) {
  const [tab, setTab] = useState<"reconcile" | "inbox">("reconcile");
  const resolverOnly = Boolean(data?.resolver_only_mode);
  const openDisputes = data?.open_dispute_items ?? [];
  const disputeAndReconcileCount = openDisputes.length + (data?.reconcile_items.length ?? 0);

  if (status === "degraded") {
    return <HomeDegradedCard cardId="card_crm_manage" title="Điều phối & Đối soát CRM" onRetry={onRefresh} />;
  }
  if (!data) return null;

  if (quiet) {
    return (
      <HomeQuietBar
        cardId="card_crm_manage"
        title={resolverOnly ? "Khiếu nại ghi công CRM" : "Điều phối & Đối soát CRM"}
        summaryText={
          resolverOnly
            ? "Không có khiếu nại ghi công nào đang chờ giải quyết"
            : "Không có đối soát ghi công hoặc hội thoại chờ phân công"
        }
        actions={
          <Link
            href={resolverOnly ? "/crm/management?tab=reconcile" : "/crm/management"}
            data-home-touch="true"
            className={buttonClasses({ variant: "outline", size: "sm" })}
          >
            <span>{resolverOnly ? "Giải quyết khiếu nại" : "Mở Quản lý CRM"}</span>
          </Link>
        }
      />
    );
  }

  const defaultTab =
    !resolverOnly &&
    tab === "reconcile" &&
    disputeAndReconcileCount === 0 &&
    data.unassigned_inbox_items.length > 0
      ? "inbox"
      : resolverOnly
        ? "reconcile"
        : tab;

  return (
    <section
      aria-label="Điều phối và đối soát CRM"
      data-testid="home-card-crm-manage"
      data-bi-panel="card"
      className={styles.homeCard}
    >
      <div className={styles.cardHeader}>
        <div className={styles.cardTitleGroup}>
          <span className={styles.cardIconBox}>
            <GitMerge className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className={styles.cardTitle}>
              {resolverOnly ? "Khiếu nại ghi công CRM" : "Điều phối & Đối soát CRM"}
            </h2>
            <p className={styles.cardScope}>
              {resolverOnly
                ? "Các hồ sơ khiếu nại nguồn tuyển đang chờ người được ủy quyền giải quyết"
                : "Hàng chờ phân bổ, hội thoại đội nhóm & duyệt ghi công"}
            </p>
          </div>
        </div>
        <div className={styles.cardHeaderActions}>
          <Link
            href="/crm/management?tab=reconcile"
            data-home-touch="true"
            className={buttonClasses({ variant: "outline", size: "sm" })}
          >
            <span>{resolverOnly ? "Giải quyết khiếu nại" : "Đối soát & Khiếu nại"}</span>
          </Link>
          {!resolverOnly ? (
            <Link
              href="/crm/management?tab=queue"
              data-home-touch="true"
              className={buttonClasses({ variant: "ghost", size: "sm" })}
            >
              <span>Điều phối kho</span>
            </Link>
          ) : null}
        </div>
      </div>

      {resolverOnly ? (
        <div className={styles.kpiRow} data-cols="2">
          <div
            className={styles.kpiBox}
            data-tone={data.open_disputes_count > 0 ? "danger" : undefined}
          >
            <span className={styles.kpiLabel}>Khiếu nại đang mở</span>
            <span className={styles.kpiValue}>{data.open_disputes_count}</span>
          </div>
          <div
            className={styles.kpiBox}
            data-tone={data.pending_reconcile_count > 0 ? "warning" : undefined}
          >
            <span className={styles.kpiLabel}>Đối soát chờ duyệt</span>
            <span className={styles.kpiValue}>{data.pending_reconcile_count}</span>
          </div>
        </div>
      ) : (
        <div className={styles.kpiRow} data-cols="4">
          <div
            className={styles.kpiBox}
            data-tone={data.pending_reconcile_count > 0 ? "warning" : undefined}
          >
            <span className={styles.kpiLabel}>Đối soát chờ duyệt</span>
            <span className={styles.kpiValue}>{data.pending_reconcile_count}</span>
          </div>
          <div
            className={styles.kpiBox}
            data-tone={data.inbox_needs_assignment_count > 0 ? "danger" : undefined}
          >
            <span className={styles.kpiLabel}>Hộp thư chờ phân công</span>
            <span className={styles.kpiValue}>{data.inbox_needs_assignment_count}</span>
          </div>
          <div
            className={styles.kpiBox}
            data-tone={data.inbox_sla_breached_count > 0 ? "danger" : undefined}
          >
            <span className={styles.kpiLabel}>Quá 10 phút toàn đội</span>
            <span className={styles.kpiValue}>{data.inbox_sla_breached_count}</span>
          </div>
          <div
            className={styles.kpiBox}
            data-tone={data.common_pool_queued > 0 ? "primary" : undefined}
          >
            <span className={styles.kpiLabel}>Kho chờ phân bổ</span>
            <span className={styles.kpiValue}>{data.common_pool_queued}</span>
          </div>
        </div>
      )}

      {(data.stop_care_proposed_count > 0 ||
        data.open_disputes_count > 0 ||
        data.vendor_queued_available > 0) ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          {data.stop_care_proposed_count > 0 ? (
            <StatusBadge tone="warning">
              {data.stop_care_proposed_count} đề xuất ngừng chăm sóc
            </StatusBadge>
          ) : null}
          {data.open_disputes_count > 0 ? (
            <StatusBadge tone="danger">
              {data.open_disputes_count} khiếu nại ghi công
            </StatusBadge>
          ) : null}
          {data.vendor_queued_available > 0 ? (
            <StatusBadge tone="info">
              {data.vendor_queued_available} hồ sơ kho NLĐ Vendor nghỉ
            </StatusBadge>
          ) : null}
        </div>
      ) : null}

      <div className={styles.miniTabTrack} role="tablist" aria-label="Nhánh điều phối CRM">
        <button
          type="button"
          role="tab"
          aria-selected={defaultTab === "reconcile"}
          onClick={() => setTab("reconcile")}
          className={styles.miniTabBtn}
        >
          <span>Đối soát & Khiếu nại</span>
          <span className={styles.miniTabCount}>{disputeAndReconcileCount}</span>
        </button>
        {!resolverOnly ? (
          <button
            type="button"
            role="tab"
            aria-selected={defaultTab === "inbox"}
            onClick={() => setTab("inbox")}
            className={styles.miniTabBtn}
          >
            <span>Hộp thư chưa phân công</span>
            <span className={styles.miniTabCount}>{data.unassigned_inbox_items.length}</span>
          </button>
        ) : null}
      </div>

      {defaultTab === "reconcile" ? (
        disputeAndReconcileCount === 0 ? (
          <div className={styles.emptyNote}>
            Không có hồ sơ đối soát hay khiếu nại ghi công nào đang chờ duyệt.
          </div>
        ) : (
          <div className={styles.itemList}>
            {openDisputes.slice(0, 4).map((disp) => {
              const qldaLabel =
                disp.qlda_response_status === "HANDLED"
                  ? "QLDA đã đồng ý"
                  : disp.qlda_response_status === "DECLINED"
                    ? "QLDA đã từ chối"
                    : "Chờ QLDA";
              return (
                <div
                  key={disp.dispute_id}
                  data-testid="home-crm-manage-dispute-row"
                  className={styles.itemRow}
                >
                  <div className={styles.itemBody}>
                    <div className={styles.itemTitleRow}>
                      <span className={styles.itemTitle}>{disp.full_name}</span>
                      <StatusBadge
                        tone={disp.qlda_response_status === "DECLINED" ? "danger" : "warning"}
                      >
                        Khiếu nại · {qldaLabel}
                      </StatusBadge>
                      {disp.worker_code ? (
                        <StatusBadge tone="neutral">{disp.worker_code}</StatusBadge>
                      ) : null}
                    </div>
                    <p className={styles.itemMeta}>
                      {disp.employee_code}
                      {disp.project_name ? ` · ${disp.project_name}` : ""}
                      {` · ${disp.claimant_display_name}`}
                      {disp.live_entry_recruiter_name
                        ? ` vs ${disp.live_entry_recruiter_name}`
                        : ""}
                    </p>
                  </div>
                  <div className={styles.itemActions}>
                    <Link
                      href="/crm/management?tab=reconcile"
                      data-home-touch="true"
                      className={buttonClasses({ variant: "primary", size: "sm" })}
                    >
                      <span>Xem & duyệt</span>
                    </Link>
                  </div>
                </div>
              );
            })}
            {data.reconcile_items.slice(0, 4).map((item) => (
              <div key={item.conversion_id} className={styles.itemRow}>
                <div className={styles.itemBody}>
                  <div className={styles.itemTitleRow}>
                    <span className={styles.itemTitle}>{item.full_name}</span>
                    <StatusBadge tone="warning">
                      {RECONCILE_TIER_LABELS[item.match_tier] ?? "Chờ đối soát"}
                    </StatusBadge>
                  </div>
                  <p className={styles.itemMeta}>
                    {item.target_project_name ?? "Chưa gắn dự án"} · Tạo lúc{" "}
                    {formatShortDateTime(item.created_at)}
                  </p>
                </div>
                <div className={styles.itemActions}>
                  <Link
                    href="/crm/management?tab=reconcile"
                    data-home-touch="true"
                    className={buttonClasses({ variant: "soft", size: "sm" })}
                  >
                    <span>Mở đối soát</span>
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )
      ) : data.unassigned_inbox_items.length === 0 ? (
        <div className={styles.emptyNote}>Tất cả hội thoại Zalo OA / Facebook đã được phân công.</div>
      ) : (
        <div className={styles.itemList}>
          {data.unassigned_inbox_items.slice(0, 4).map((conv) => (
            <div key={conv.conversation_id} className={styles.itemRow}>
              <div className={styles.itemBody}>
                <div className={styles.itemTitleRow}>
                  <span className={styles.itemTitle}>
                    {conv.contact_full_name || conv.external_display_name || "Khách hàng mới"}
                  </span>
                  <StatusBadge tone="info">
                    {conv.channel_kind === "ZALO_OA" ? "Zalo OA" : "Facebook"}
                  </StatusBadge>
                  {conv.sla_breached ? (
                    <StatusBadge tone="danger">Quá hạn 10 phút</StatusBadge>
                  ) : null}
                </div>
                <p className={styles.itemMeta}>
                  {conv.waiting_agent_reply_since
                    ? `Chờ phản hồi từ ${formatShortDateTime(conv.waiting_agent_reply_since)}`
                    : conv.last_message_at
                      ? `Tin cuối ${formatShortDateTime(conv.last_message_at)}`
                      : "Chưa phân công"}
                </p>
              </div>
              <div className={styles.itemActions}>
                <Link
                  href={`/crm/inbox?conversationId=${encodeURIComponent(conv.conversation_id)}`}
                  data-home-touch="true"
                  className={buttonClasses({ variant: "soft", size: "sm" })}
                >
                  <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Phân công</span>
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* ============================================================================
 * Card 4: card_manager_people (Team/Department Leave, Explanations, Work Reports, Attendance)
 * ========================================================================== */
type ManagerTabKey = "leave" | "explanation" | "work_report" | "attendance";

export function ManagerPeopleCard({
  data,
  status,
  quiet = false,
  onRefresh,
}: {
  data: HomeCardManagerPeople | null;
  status: HomeCardStatus;
  quiet?: boolean;
  onRefresh: () => void;
}) {
  const { shortName } = useOrgBranding();
  const [selectedTab, setSelectedTab] = useState<ManagerTabKey>("leave");

  if (status === "degraded") {
    return (
      <HomeDegradedCard
        cardId="card_manager_people"
        title="Duyệt & Quản lý Tổ/Phòng"
        onRetry={onRefresh}
      />
    );
  }
  if (!data) return null;

  if (quiet) {
    return (
      <HomeQuietBar
        cardId="card_manager_people"
        title="Duyệt & Quản lý Tổ/Phòng"
        summaryText="Không có đơn phép, giải trình hoặc báo cáo công việc chờ duyệt"
        actions={
          <>
            {data.can_approve_leave ? (
              <Link
                href="/leave?tab=approvals"
                data-home-touch="true"
                className={buttonClasses({ variant: "outline", size: "sm" })}
              >
                <span>Duyệt phép</span>
              </Link>
            ) : null}
            {data.can_view_attendance_report ? (
              <Link
                href="/admin/attendance"
                data-home-touch="true"
                className={buttonClasses({ variant: "ghost", size: "sm" })}
              >
                <span>Chấm công {shortName}</span>
              </Link>
            ) : null}
          </>
        }
      />
    );
  }

  const availableTabs: Array<{ key: ManagerTabKey; label: string; count: number }> = [];
  if (data.can_approve_leave) {
    availableTabs.push({
      key: "leave",
      label: "Nghỉ phép",
      count: data.leave_pending_count,
    });
  }
  if (data.can_approve_explanations) {
    availableTabs.push({
      key: "explanation",
      label: "Giải trình công",
      count: data.explanation_pending_count,
    });
  }
  if (data.can_review_work_reports) {
    availableTabs.push({
      key: "work_report",
      label: "Báo cáo CV",
      count: data.work_report_pending_count,
    });
  }
  if (data.can_view_attendance_report && data.today_attendance) {
    availableTabs.push({
      key: "attendance",
      label: `Chấm công ${shortName}`,
      count: data.today_attendance.checked_in_employees_count,
    });
  }

  const activeTab: ManagerTabKey =
    availableTabs.some((t) => t.key === selectedTab)
      ? selectedTab
      : (availableTabs.find((t) => t.count > 0)?.key ?? availableTabs[0]?.key ?? "leave");

  return (
    <section
      aria-label="Duyệt và quản lý nhân sự tổ phòng"
      data-testid="home-card-manager-people"
      data-bi-panel="card"
      className={styles.homeCard}
    >
      <div className={styles.cardHeader}>
        <div className={styles.cardTitleGroup}>
          <span className={styles.cardIconBox}>
            <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className={styles.cardTitle}>Duyệt & Quản lý Tổ/Phòng</h2>
            <p className={styles.cardScope}>
              Đơn nghỉ phép, giải trình khung giờ, báo cáo công việc & chấm công
            </p>
          </div>
        </div>
        <div className={styles.cardHeaderActions}>
          {data.can_view_leave_admin ? (
            <Link
              href="/leave/admin"
              data-home-touch="true"
              className={buttonClasses({ variant: "ghost", size: "sm" })}
            >
              <span>Quản trị phép</span>
            </Link>
          ) : null}
          {data.can_view_attendance_report ? (
            <Link
              href="/admin/attendance"
              data-home-touch="true"
              className={buttonClasses({ variant: "outline", size: "sm" })}
            >
              <span>Chấm công {shortName}</span>
            </Link>
          ) : null}
        </div>
      </div>

      <div className={styles.kpiRow} data-cols={availableTabs.length >= 4 ? "4" : "3"}>
        {data.can_approve_leave ? (
          <div
            className={styles.kpiBox}
            data-tone={data.leave_pending_count > 0 ? "danger" : undefined}
          >
            <span className={styles.kpiLabel}>Nghỉ phép chờ duyệt</span>
            <span className={styles.kpiValue}>{data.leave_pending_count}</span>
          </div>
        ) : null}
        {data.can_approve_explanations ? (
          <div
            className={styles.kpiBox}
            data-tone={data.explanation_pending_count > 0 ? "warning" : undefined}
          >
            <span className={styles.kpiLabel}>Giải trình chờ duyệt</span>
            <span className={styles.kpiValue}>{data.explanation_pending_count}</span>
          </div>
        ) : null}
        {data.can_review_work_reports ? (
          <div
            className={styles.kpiBox}
            data-tone={data.work_report_pending_count > 0 ? "warning" : undefined}
          >
            <span className={styles.kpiLabel}>Báo cáo CV chờ duyệt</span>
            <span className={styles.kpiValue}>{data.work_report_pending_count}</span>
          </div>
        ) : null}
        {data.can_view_attendance_report && data.today_attendance ? (
          <div className={styles.kpiBox} data-tone="primary">
            <span className={styles.kpiLabel}>Đã chấm công hôm nay</span>
            <span className={styles.kpiValue}>
              {data.today_attendance.checked_in_employees_count}
            </span>
          </div>
        ) : null}
      </div>

      {availableTabs.length > 1 ? (
        <div className={styles.miniTabTrack} role="tablist" aria-label="Hạng mục quản lý nhân sự">
          {availableTabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={activeTab === t.key}
              onClick={() => setSelectedTab(t.key)}
              className={styles.miniTabBtn}
            >
              <span>{t.label}</span>
              <span className={styles.miniTabCount}>{t.count}</span>
            </button>
          ))}
        </div>
      ) : null}

      {activeTab === "leave" ? (
        <div className="space-y-2.5">
          {data.leave_pending_items.length === 0 ? (
            <div className={styles.emptyNote}>Không có đơn nghỉ phép nào đang chờ duyệt.</div>
          ) : (
            <div className={styles.itemList}>
              {data.leave_pending_items.slice(0, 4).map((req) => (
                <div key={req.request_id} className={styles.itemRow} data-testid="manager-leave-row">
                  <div className={styles.itemBody}>
                    <div className={styles.itemTitleRow}>
                      <span className={styles.itemTitle}>{req.employee_name}</span>
                      {req.employee_code ? (
                        <StatusBadge tone="neutral">{req.employee_code}</StatusBadge>
                      ) : null}
                      <StatusBadge tone="warning">
                        {formatHalfDays(req.requested_units)} ngày
                      </StatusBadge>
                    </div>
                    <p className={styles.itemMeta}>
                      {LEAVE_PAY_LABELS[req.pay_treatment] ?? "Nghỉ phép"}
                      {req.start_date
                        ? ` · ${formatShortDate(req.start_date)}${
                            req.end_date && req.end_date !== req.start_date
                              ? ` – ${formatShortDate(req.end_date)}`
                              : ""
                          }`
                        : ""}
                    </p>
                  </div>
                  <div className={styles.itemActions}>
                    <Link
                      href="/leave?tab=approvals"
                      data-home-touch="true"
                      className={buttonClasses({ variant: "soft", size: "sm" })}
                    >
                      <span>Duyệt phép</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : activeTab === "explanation" ? (
        <div className="space-y-2.5">
          {data.explanation_pending_items.length === 0 ? (
            <div className={styles.emptyNote}>Không có giải trình chấm công nào chờ duyệt.</div>
          ) : (
            <div className={styles.itemList}>
              {data.explanation_pending_items.slice(0, 4).map((exp) => (
                <div key={exp.explanation_id} className={styles.itemRow} data-testid="manager-explanation-row">
                  <div className={styles.itemBody}>
                    <div className={styles.itemTitleRow}>
                      <span className={styles.itemTitle}>{exp.employee_name}</span>
                      <StatusBadge tone="warning">
                        {SLOT_STATUS_LABELS[exp.original_slot_status] ?? "Cần giải trình"}
                      </StatusBadge>
                    </div>
                    <p className={styles.itemMeta}>
                      {formatShortDate(exp.business_date)} · {exp.slot_label} (mục tiêu{" "}
                      {exp.target_time})
                    </p>
                  </div>
                  <div className={styles.itemActions}>
                    <Link
                      href="/leave?tab=explanations"
                      data-home-touch="true"
                      className={buttonClasses({ variant: "soft", size: "sm" })}
                    >
                      <span>Duyệt giải trình</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : activeTab === "work_report" ? (
        <div className="space-y-2.5">
          {data.work_report_pending_items.length === 0 ? (
            <div className={styles.emptyNote}>Không có báo cáo công việc nào chờ duyệt.</div>
          ) : (
            <div className={styles.itemList}>
              {data.work_report_pending_items.slice(0, 4).map((rep) => (
                <div key={rep.submission_id} className={styles.itemRow} data-testid="manager-work-report-row">
                  <div className={styles.itemBody}>
                    <div className={styles.itemTitleRow}>
                      <span className={styles.itemTitle}>{rep.assignee_name}</span>
                      <StatusBadge tone={rep.is_late ? "danger" : "info"}>
                        {rep.is_late ? "Nộp trễ" : "Đúng hạn"}
                      </StatusBadge>
                    </div>
                    <p className={styles.itemMeta}>
                      {rep.template_name} · Kỳ {rep.period_key}
                      {rep.team_name ? ` · ${rep.team_name}` : ""}
                    </p>
                  </div>
                  <div className={styles.itemActions}>
                    <Link
                      href="/work-reports/reviews"
                      data-home-touch="true"
                      className={buttonClasses({ variant: "soft", size: "sm" })}
                    >
                      <span>Duyệt báo cáo</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : data.today_attendance ? (
        <div className="space-y-2.5">
          <div className="rounded-xl border border-border bg-surface-muted px-3 py-2 text-xs text-muted flex flex-wrap items-center justify-between gap-2">
            <span>
              Ngày {formatShortDate(data.today_attendance.business_date)} · Nghỉ phép đã duyệt:{" "}
              <strong className="text-foreground tabular-nums">
                {data.today_attendance.approved_leave_today_count}
              </strong>{" "}
              · Chờ duyệt:{" "}
              <strong className="text-foreground tabular-nums">
                {data.today_attendance.pending_leave_today_count}
              </strong>
            </span>
            <Link
              href="/admin/attendance"
              data-home-touch="true"
              className="font-medium text-primary hover:underline"
            >
              Mở chấm công {shortName}
            </Link>
          </div>
          {data.today_attendance.preview_items.length === 0 ? (
            <div className={styles.emptyNote}>Chưa có lượt chấm công nào được ghi nhận hôm nay.</div>
          ) : (
            <div className={styles.itemList}>
              {data.today_attendance.preview_items.slice(0, 4).map((att) => (
                <div key={att.checkin_id} className={styles.itemRow} data-testid="manager-attendance-row">
                  <div className={styles.itemBody}>
                    <div className={styles.itemTitleRow}>
                      <span className={styles.itemTitle}>{att.employee_name}</span>
                      <StatusBadge tone={att.distance_status === "OUT_OF_RANGE" ? "warning" : "success"}>
                        {att.distance_status === "OUT_OF_RANGE" ? "Ngoài phạm vi GPS" : "Hợp lệ"}
                      </StatusBadge>
                    </div>
                    <p className={styles.itemMeta}>
                      Lượt #{att.sequence_in_day} lúc {formatShortDateTime(att.captured_at)}
                    </p>
                  </div>
                  <div className={styles.itemActions}>
                    <Link
                      href="/admin/attendance"
                      data-home-touch="true"
                      className={buttonClasses({ variant: "outline", size: "sm" })}
                    >
                      <span>Xem công</span>
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

/* ============================================================================
 * Card 7: card_admin (System Administration & Identity Hygiene)
 * ========================================================================== */
export function AdminCard({
  data,
  status,
  quiet = false,
  onRefresh,
}: {
  data: HomeCardAdmin | null;
  status: HomeCardStatus;
  quiet?: boolean;
  onRefresh: () => void;
}) {
  if (status === "degraded") {
    return <HomeDegradedCard cardId="card_admin" title="Quản trị Hệ thống" onRetry={onRefresh} />;
  }
  if (!data) return null;

  const hasMaintenanceActive =
    data.maintenance.bi_enabled || data.maintenance.portal_enabled;

  if (quiet) {
    return (
      <HomeQuietBar
        cardId="card_admin"
        title="Quản trị Hệ thống"
        summaryText={`${data.active_users_count} tài khoản hoạt động · Hệ thống ổn định`}
        actions={
          <Link
            href="/admin/organization/persons"
            data-home-touch="true"
            className={buttonClasses({ variant: "outline", size: "sm" })}
          >
            <span>Người dùng</span>
          </Link>
        }
      />
    );
  }

  return (
    <section
      aria-label="Quản trị hệ thống"
      data-testid="home-card-admin"
      data-bi-panel="card"
      className={styles.homeCard}
    >
      <div className={styles.cardHeader}>
        <div className={styles.cardTitleGroup}>
          <span className={styles.cardIconBox}>
            <Settings className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className={styles.cardTitle}>Quản trị Hệ thống</h2>
            <p className={styles.cardScope}>
              Bảo trì, nhân sự nội bộ, phân quyền & kiểm tra CCCD
            </p>
          </div>
        </div>
        <div className={styles.cardHeaderActions}>
          <Link
            href="/admin/settings/maintenance"
            data-home-touch="true"
            className={buttonClasses({
              variant: hasMaintenanceActive ? "danger-outline" : "outline",
              size: "sm",
            })}
          >
            <span>Bảo trì</span>
          </Link>
          <Link
            href="/admin/organization/persons"
            data-home-touch="true"
            className={buttonClasses({ variant: "ghost", size: "sm" })}
          >
            <span>Người dùng</span>
          </Link>
        </div>
      </div>

      {hasMaintenanceActive ? (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-800 dark:text-rose-200 flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            Đang bật chế độ bảo trì:{" "}
            {[
              data.maintenance.bi_enabled ? "BI nội bộ" : null,
              data.maintenance.portal_enabled ? "Cổng việc làm & đối tác" : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
      ) : null}

      <div className={styles.kpiRow} data-cols="4">
        <div className={styles.kpiBox} data-tone="primary">
          <span className={styles.kpiLabel}>Tài khoản hoạt động</span>
          <span className={styles.kpiValue}>
            {data.active_users_count}/{data.total_users_count}
          </span>
        </div>
        <div
          className={styles.kpiBox}
          data-tone={data.open_review_holds_count > 0 ? "danger" : undefined}
        >
          <span className={styles.kpiLabel}>Hồ sơ tạm giữ rà soát</span>
          <span className={styles.kpiValue}>{data.open_review_holds_count}</span>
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
          data-tone={data.unlinked_active_users_count > 0 ? "warning" : undefined}
        >
          <span className={styles.kpiLabel}>Tài khoản chưa liên kết</span>
          <span className={styles.kpiValue}>{data.unlinked_active_users_count}</span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Link
          href="/direct-entry/workers"
          data-home-touch="true"
          className={buttonClasses({ variant: "outline", size: "sm" })}
        >
          <Users className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Danh sách NLĐ</span>
        </Link>
        <Link
          href="/dashboard?tab=cccd-review"
          data-home-touch="true"
          className={buttonClasses({ variant: "outline", size: "sm" })}
        >
          <span>Rà soát CCCD</span>
        </Link>
        <Link
          href="/admin/access/groups"
          data-home-touch="true"
          className={buttonClasses({ variant: "ghost", size: "sm" })}
        >
          <span>Nhóm quyền</span>
        </Link>
      </div>
    </section>
  );
}

/* ============================================================================
 * Card 8: card_bod_0pii (Executive Overview — STRICT 0-PII)
 * ========================================================================== */
export function Bod0PiiCard({
  data,
  status,
  onRefresh,
}: {
  data: HomeCardBod0Pii | null;
  status: HomeCardStatus;
  onRefresh: () => void;
}) {
  const { shortName } = useOrgBranding();
  if (status === "degraded") {
    return (
      <HomeDegradedCard
        cardId="card_bod_0pii"
        title="Điều hành Toàn công ty"
        onRetry={onRefresh}
      />
    );
  }
  if (!data) return null;

  const wf = data.workforce_3_channels;
  const crm = data.crm_30d_and_omnichannel;
  const adv = data.salary_advance_supervisory;
  const vfin = data.vendor_finance_overdue;
  const taxBacklog = data.vendor_finance_tax_backlog ?? null;

  return (
    <section
      aria-label="Điều hành toàn công ty"
      data-testid="home-card-bod-0pii"
      data-bi-panel="card"
      className={styles.homeCard}
    >
      <div className={styles.cardHeader}>
        <div className={styles.cardTitleGroup}>
          <span className={styles.cardIconBox}>
            <BarChart3 className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className={styles.cardTitle}>Điều hành Toàn công ty</h2>
            <p className={styles.cardScope}>
              Số liệu tổng hợp toàn hệ thống · Không hiển thị dữ liệu cá nhân
            </p>
          </div>
        </div>
        <div className={styles.cardHeaderActions}>
          <Link
            href="/dashboard"
            data-home-touch="true"
            className={buttonClasses({ variant: "primary", size: "sm" })}
          >
            <span>Báo cáo chuyên sâu</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {wf ? (
        <div className="space-y-2.5 rounded-2xl border border-border bg-surface-muted p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--navy)]">
              Tuyển dụng & Quân số 30 ngày
            </span>
            <span className="text-xs text-muted tabular-nums">
              Giữ chân 7 ngày:{" "}
              <strong className="text-foreground">
                {wf.d7_retention_pct !== null ? `${wf.d7_retention_pct}%` : "—"}
              </strong>
            </span>
          </div>

          <div className={styles.kpiRow} data-cols="4">
            <div className={styles.kpiBox} data-tone="primary">
              <span className={styles.kpiLabel}>Tuyển mới 30 ngày</span>
              <span className={styles.kpiValue}>{wf.hired_30d_total}</span>
            </div>
            <div className={styles.kpiBox} data-tone="success">
              <span className={styles.kpiLabel}>Đang làm việc</span>
              <span className={styles.kpiValue}>{wf.working_on_count}</span>
            </div>
            <div className={styles.kpiBox} data-tone={wf.waiting_pending_count > 0 ? "warning" : undefined}>
              <span className={styles.kpiLabel}>Chờ xác nhận</span>
              <span className={styles.kpiValue}>{wf.waiting_pending_count}</span>
            </div>
            <div className={styles.kpiBox}>
              <span className={styles.kpiLabel}>Đã nghỉ</span>
              <span className={styles.kpiValue}>{wf.off_total_count}</span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {wf.channels.map((ch) => (
              <div
                key={ch.channel_key}
                className="flex flex-col gap-1 rounded-xl border border-border bg-surface px-3 py-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-muted">
                    {ch.channel_key === "hrp_direct"
                      ? `${shortName} trực tiếp`
                      : (CHANNEL_KEY_LABELS[ch.channel_key] ?? "Kênh khác")}
                  </span>
                  <span className="font-semibold text-[var(--navy)] tabular-nums">
                    {ch.hired_30d} tuyển · {ch.working_on} làm
                  </span>
                </div>
                {ch.channel_key === "hrp_direct" &&
                wf.hrp_direct_self_30d !== undefined &&
                wf.hrp_direct_ads_30d !== undefined ? (
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted tabular-nums">
                    <span>Tự tuyển: {wf.hrp_direct_self_30d}</span>
                    <span className="font-medium text-amber-700">
                      Từ Ads: {wf.hrp_direct_ads_30d}
                      {(wf.ads_zalo_oa_30d ?? 0) > 0 || (wf.ads_facebook_30d ?? 0) > 0
                        ? ` (Zalo ${wf.ads_zalo_oa_30d ?? 0} · FB ${wf.ads_facebook_30d ?? 0})`
                        : ""}
                    </span>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {crm ? (
        <div className="space-y-2.5 rounded-2xl border border-border bg-surface-muted p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--navy)]">
              Phễu CRM & Hộp thư 30 ngày
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <Link
                href="/crm/management?tab=analytics"
                data-home-touch="true"
                className={buttonClasses({ variant: "outline", size: "sm" })}
              >
                <span>Phân tích CRM</span>
              </Link>
              {crm.can_edit_dispatch_weights ? (
                <Link
                  href="/crm/management"
                  data-home-touch="true"
                  className={buttonClasses({ variant: "ghost", size: "sm" })}
                >
                  <span>Trọng số cấp phát</span>
                </Link>
              ) : null}
            </div>
          </div>

          <div className={styles.kpiRow} data-cols="4">
            <div className={styles.kpiBox}>
              <span className={styles.kpiLabel}>Chu kỳ 30 ngày</span>
              <span className={styles.kpiValue}>{crm.total_cycles_30d}</span>
            </div>
            <div className={styles.kpiBox}>
              <span className={styles.kpiLabel}>Hẹn phỏng vấn</span>
              <span className={styles.kpiValue}>{crm.interview_scheduled_30d}</span>
            </div>
            <div className={styles.kpiBox} data-tone="success">
              <span className={styles.kpiLabel}>Chuyển đổi ({crm.conversion_rate_pct}%)</span>
              <span className={styles.kpiValue}>{crm.converted_30d}</span>
            </div>
            <div
              className={styles.kpiBox}
              data-tone={crm.omnichannel.sla_breached_open_count > 0 ? "danger" : undefined}
            >
              <span className={styles.kpiLabel}>Hộp thư quá 10 phút</span>
              <span className={styles.kpiValue}>{crm.omnichannel.sla_breached_open_count}</span>
            </div>
          </div>

          <p className="text-xs text-muted tabular-nums">
            Hộp thư 30 ngày: <strong className="text-foreground">{crm.omnichannel.total_conversations_30d}</strong>{" "}
            hội thoại (Zalo OA {crm.omnichannel.zalo_conversations_30d} · Facebook{" "}
            {crm.omnichannel.facebook_conversations_30d}) · Lấy được SĐT:{" "}
            <strong className="text-foreground">{crm.omnichannel.phone_captured_30d}</strong> · Phản hồi đầu TB:{" "}
            <strong className="text-foreground">
              {formatDurationSecondsVi(crm.omnichannel.avg_first_response_seconds)}
            </strong>
          </p>
        </div>
      ) : null}

      {adv || vfin ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {adv ? (
            <div className="space-y-2 rounded-2xl border border-border bg-surface-muted p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--navy)]">
                  Giám sát Ứng lương NLĐ
                </span>
                <StatusBadge tone="info">Chỉ xem</StatusBadge>
              </div>
              <p className="text-xs text-muted tabular-nums">
                Chờ quyết định: <strong className="text-foreground">{adv.open_count}</strong> · Cần bổ sung:{" "}
                <strong className="text-foreground">{adv.needs_info_count}</strong> · Chờ đối chiếu:{" "}
                <strong className="text-foreground">{adv.pending_review_count}</strong>
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-muted tabular-nums">
                  Đã duyệt tháng:{" "}
                  <strong className="text-foreground">{formatVnd(adv.approved_month_amount_vnd)}</strong>
                </span>
                <Link
                  href="/salary-advances"
                  data-home-touch="true"
                  className="font-medium text-primary hover:underline"
                >
                  Xem tổng hợp
                </Link>
              </div>
            </div>
          ) : null}

          {vfin ? (
            <div className="space-y-2 rounded-2xl border border-border bg-surface-muted p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--navy)]">
                  Công nợ Đối tác quá hạn & Thuế tồn đọng
                </span>
                <StatusBadge tone={vfin.overdue_entry_count > 0 ? "danger" : "success"}>
                  {vfin.overdue_entry_count} khoản quá hạn
                </StatusBadge>
              </div>
              <p className="text-base font-bold text-[var(--navy)] tabular-nums">
                {formatVnd(vfin.total_overdue_payable_minor)}
              </p>
              {taxBacklog ? (
                <div
                  data-testid="bod-0pii-tax-backlog"
                  className="rounded-xl border border-border bg-surface px-2.5 py-1.5 text-xs tabular-nums"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-muted">Thuế tồn chưa nộp/trả:</span>
                    <strong className="text-[var(--navy)]">
                      {formatVnd(taxBacklog.unpaid_tax_total_minor)}
                    </strong>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-muted">
                    <span>
                      TNCN nộp NN: {formatVnd(taxBacklog.unpaid_tncn_minor)} · VAT trả ĐT:{" "}
                      {formatVnd(taxBacklog.unpaid_vat_minor)}
                    </span>
                    <span>{taxBacklog.unpaid_entry_count} chứng từ</span>
                  </div>
                </div>
              ) : null}
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-muted tabular-nums">
                  {vfin.partners_with_overdue_count} đối tác có khoản quá hạn
                </span>
                <Link
                  href="/finance/reports?period_mode=all"
                  data-home-touch="true"
                  className="font-medium text-primary hover:underline"
                >
                  Báo cáo công nợ & thuế
                </Link>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

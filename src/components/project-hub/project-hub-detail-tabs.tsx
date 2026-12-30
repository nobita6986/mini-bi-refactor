"use client";

import {
  AlertTriangle,
  Briefcase,
  Calendar,
  ExternalLink,
  History,
  Landmark,
  MapPin,
  Pencil,
  RefreshCw,
  StickyNote,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { useOrgBranding } from "@/lib/appearance/branding-context";
import { EmptyState } from "@/components/reporting/empty-state";
import { ErrorState } from "@/components/reporting/error-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { OffsetPager } from "@/components/ui/offset-pager";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  projectProjectHubTimelineResult,
  type ProjectHubFinanceSummary,
  type ProjectHubPermissions,
  type ProjectHubProfile,
  type ProjectHubRecruitmentCrmSummary,
  type ProjectHubTimelineResult,
  type ProjectHubWorkforceSummary,
} from "@/lib/project-hub/project-hub-contract";
import { cn } from "@/lib/utils";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";

import styles from "./project-hub.module.css";
import {
  classifyProjectHubApiFailure,
  extractProjectHubEnvelopeData,
  formatPayrollCheckWindowLabel,
  formatPayrollScheduleDayLabel,
  formatVndAmountText,
  lifecycleStatusBadgeMeta,
  payrollCycleStatusBadgeMeta,
  priorityLevelBadgeMeta,
  PROJECT_HUB_TIMELINE_PAGE_SIZE,
  rehirePolicyBadgeMeta,
  timelineEventKindMeta,
} from "./project-hub-ui-model";

function MetricTile({
  label,
  value,
  hint,
  tone,
  testId,
}: {
  label: string;
  value: string | number;
  hint?: string;
  tone?: "default" | "warning" | "danger" | "success";
  testId?: string;
}) {
  return (
    <div
      data-bi-kpi="true"
      data-testid={testId}
      className={cn(
        styles.mutedPanel,
        "p-3.5 space-y-1",
        tone === "warning" && "border-amber-500/35",
        tone === "danger" && "border-rose-500/35",
        tone === "success" && "border-emerald-500/35",
      )}
    >
      <div data-bi-kpi-label="true" className="text-xs font-medium text-muted">
        {label}
      </div>
      <div
        data-bi-kpi-value="true"
        className={cn(
          "text-lg font-bold text-[var(--navy)]",
          styles.tabular,
          tone === "danger" && "text-rose-700 dark:text-rose-300",
          tone === "warning" && "text-amber-700 dark:text-amber-300",
          tone === "success" && "text-emerald-700 dark:text-emerald-300",
        )}
      >
        {value}
      </div>
      {hint ? <div className="text-[11px] text-muted">{hint}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1. Overview Tab
// ---------------------------------------------------------------------------

export function ProjectHubOverviewTab({
  profile,
  permissions,
  actionsDisabled,
  onOpenGpsDialog,
  onOpenPayrollScheduleDialog,
}: {
  profile: ProjectHubProfile;
  permissions: ProjectHubPermissions;
  actionsDisabled: boolean;
  onOpenGpsDialog: () => void;
  onOpenPayrollScheduleDialog?: () => void;
}) {
  const lifecycleMeta = lifecycleStatusBadgeMeta(profile.lifecycle_status);
  const priorityMeta = priorityLevelBadgeMeta(profile.priority_level);
  const rehireMeta = rehirePolicyBadgeMeta(
    profile.rehire_policy,
    profile.rehire_cooldown_days,
  );
  const latestCycle = profile.latest_payroll_cycle ?? null;
  const latestCycleMeta = latestCycle
    ? payrollCycleStatusBadgeMeta(latestCycle.cycle_status)
    : null;

  return (
    <div className="space-y-4" data-testid="project-hub-tab-overview">
      {/* Highlighted Operational Notes */}
      <section
        className={styles.notesCallout}
        aria-label="Ghi chú vận hành"
        data-testid="project-hub-operational-notes"
      >
        <div className="flex items-start gap-2.5">
          <StickyNote
            className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
            aria-hidden="true"
          />
          <div className="min-w-0 space-y-1">
            <h2 className="text-sm font-semibold text-[var(--navy)]">
              Ghi chú vận hành &amp; Yêu cầu đặc thù
            </h2>
            <p className="whitespace-pre-wrap text-sm text-foreground">
              {profile.operational_notes || "Chưa có ghi chú vận hành đặc thù cho dự án này."}
            </p>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* General Info & Rehire Policy */}
        <section
          className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-4")}
          data-bi-panel="card"
        >
          <h2 className="text-base font-semibold text-[var(--navy)]">
            Thông tin chung &amp; Chính sách tuyển lại
          </h2>
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted">Mã dự án</dt>
              <dd className="mt-0.5 font-mono font-medium text-foreground">
                {profile.project_id}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Phiên bản OCC</dt>
              <dd className="mt-0.5 font-mono text-foreground">v{profile.version}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Trạng thái vòng đời</dt>
              <dd className="mt-1">
                <StatusBadge tone={lifecycleMeta.tone} dot>
                  {lifecycleMeta.label}
                </StatusBadge>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Độ ưu tiên</dt>
              <dd className="mt-1">
                <StatusBadge tone={priorityMeta.tone}>{priorityMeta.label}</StatusBadge>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Khách hàng / Nhà máy</dt>
              <dd className="mt-0.5 font-medium text-foreground">
                {profile.customer_name || "—"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Ngành sản xuất</dt>
              <dd className="mt-0.5 text-foreground">
                {profile.manufacturing_industry || "—"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Ngày tạo</dt>
              <dd className="mt-0.5 text-xs text-muted">
                {formatVnDateTime(profile.created_at)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Cập nhật gần nhất</dt>
              <dd className="mt-0.5 text-xs text-muted">
                {formatVnDateTime(profile.updated_at)}
              </dd>
            </div>
          </dl>

          <div className={cn(styles.mutedPanel, "p-3.5 space-y-1")}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--navy)]">
                Chính sách tuyển lại NLĐ cũ
              </span>
              <StatusBadge tone={rehireMeta.tone} dataTestId="overview-rehire-badge">
                {rehireMeta.label}
              </StatusBadge>
            </div>
            <p className="text-xs text-muted">{rehireMeta.detail}</p>
          </div>
        </section>

        {/* Địa bàn & GPS Card */}
        <section
          className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-4")}
          data-bi-panel="card"
          data-testid="project-hub-gps-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MapPin className="h-4 w-4 text-primary" aria-hidden="true" />
              <h2 className="text-base font-semibold text-[var(--navy)]">
                Địa bàn &amp; Tọa độ GPS chấm công
              </h2>
            </div>
            {permissions.can_edit_gps ? (
              <Button
                type="button"
                variant="soft"
                size="sm"
                disabled={actionsDisabled}
                onClick={onOpenGpsDialog}
                data-testid="project-hub-edit-gps-btn"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                {profile.location ? "Cập nhật GPS" : "Ghim GPS"}
              </Button>
            ) : null}
          </div>

          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted">Tỉnh / Thành phố mặc định</dt>
              <dd className="mt-0.5 font-medium text-foreground">
                {profile.default_province_name || "Chưa thiết lập"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Khu công nghiệp mặc định</dt>
              <dd className="mt-0.5 font-medium text-foreground">
                {profile.default_industrial_park_name || "Chưa thiết lập"}
              </dd>
            </div>
          </dl>

          {profile.location ? (
            <div className={cn(styles.mutedPanel, "p-3.5 space-y-2 text-sm")}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <StatusBadge tone="success" dot>
                  Đã ghim tọa độ · Bán kính {profile.location.radius_meters} m
                </StatusBadge>
                <span className="font-mono text-xs text-muted">
                  {profile.location.latitude.toFixed(6)}, {profile.location.longitude.toFixed(6)}
                </span>
              </div>
              {profile.location.address ? (
                <p className="text-xs text-foreground">{profile.location.address}</p>
              ) : null}
              <p className="text-[11px] text-muted">
                Xác nhận lúc {formatVnDateTime(profile.location.confirmed_at)}
                {profile.location.confirmed_by_display_name
                  ? ` bởi ${profile.location.confirmed_by_display_name}`
                  : ""}
              </p>
            </div>
          ) : (
            <div className={cn(styles.mutedPanel, "p-3.5 text-xs text-muted")}>
              Dự án chưa được ghim tọa độ GPS chấm công.
              {permissions.can_edit_gps
                ? " Nhấn “Ghim GPS” để lấy vị trí hiện tại hoặc nhập tọa độ thủ công."
                : ""}
            </div>
          )}
        </section>
      </div>

      {/* Concise Payroll Schedule Summary in Overview */}
      <section
        className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
        data-bi-panel="card"
        data-testid="project-hub-overview-payroll-schedule"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Calendar className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[var(--navy)]">
              Lịch Chốt công &amp; Thanh toán lương
            </h2>
            {latestCycle && latestCycleMeta ? (
              <StatusBadge tone={latestCycleMeta.tone} dot>
                {latestCycle.period_label}: {latestCycleMeta.label}
              </StatusBadge>
            ) : null}
          </div>
          {permissions.can_edit_payroll_schedule && onOpenPayrollScheduleDialog ? (
            <Button
              type="button"
              variant="soft"
              size="sm"
              disabled={actionsDisabled}
              onClick={onOpenPayrollScheduleDialog}
              data-testid="overview-edit-payroll-schedule-btn"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              Cập nhật lịch
            </Button>
          ) : null}
        </div>

        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          <MetricTile
            label="Ngày chốt công"
            value={formatPayrollScheduleDayLabel(profile.workday_cutoff_day, 0)}
            testId="overview-schedule-cutoff"
          />
          <MetricTile
            label="Thời gian check công"
            value={formatPayrollCheckWindowLabel(profile.workday_check_window_days)}
            testId="overview-schedule-check-window"
          />
          <MetricTile
            label="Ngày có bảng lương"
            value={formatPayrollScheduleDayLabel(
              profile.payroll_publish_day,
              profile.payroll_publish_month_offset,
            )}
            testId="overview-schedule-publish"
          />
          <MetricTile
            label="Ngày thanh toán lương"
            value={formatPayrollScheduleDayLabel(
              profile.payroll_payout_day,
              profile.payroll_payout_month_offset,
            )}
            testId="overview-schedule-payout"
          />
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. Workforce Tab (0-PII)
// ---------------------------------------------------------------------------

export function ProjectHubWorkforceTab({
  projectId,
  workforceSummary,
}: {
  projectId: string;
  workforceSummary: ProjectHubWorkforceSummary | null;
}) {
  const { shortName } = useOrgBranding();
  if (!workforceSummary) {
    return (
      <div data-testid="project-hub-tab-workforce">
        <StatusBanner tone="info" title="Giới hạn quyền xem số liệu nhân sự">
          Tài khoản hiện tại không có quyền xem thống kê nhân sự chi tiết của dự án này.
        </StatusBanner>
      </div>
    );
  }

  const encodedId = encodeURIComponent(projectId);
  const { channel_split: ch, attendance_anomalies_breakdown: anom } = workforceSummary;

  return (
    <div className="space-y-4" data-testid="project-hub-tab-workforce">
      <div className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-4")} data-bi-panel="card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[var(--navy)]">
              Tổng quan Nhân sự (0-PII)
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/direct-entry/workers?project_id=${encodedId}`}
              className={buttonClasses({ variant: "soft", size: "sm" })}
              data-testid="workforce-link-workers"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Danh sách NLĐ dự án
            </Link>
            <Link
              href={`/attendance/workers?project_id=${encodedId}`}
              className={buttonClasses({ variant: "secondary", size: "sm" })}
              data-testid="workforce-link-attendance"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Chấm công NLĐ
            </Link>
            <Link
              href={`/finance/workday-payroll?projectId=${encodedId}`}
              className={buttonClasses({ variant: "secondary", size: "sm" })}
              data-testid="workforce-link-workday-payroll"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Bảng công &amp; Đối soát
            </Link>
            <Link
              href={`/approvals?tab=ACTION_REQUIRED&projectId=${encodedId}`}
              className={buttonClasses({ variant: "outline", size: "sm" })}
              data-testid="workforce-link-approvals"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Duyệt &amp; Khiếu nại công
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricTile
            label="Đang làm việc (ON)"
            value={workforceSummary.active_on_count}
            tone="success"
          />
          <MetricTile
            label="Chờ xác nhận nhận việc"
            value={workforceSummary.pending_confirm_count}
            tone="warning"
          />
          <MetricTile
            label="Chưa xác nhận"
            value={workforceSummary.unconfirmed_count}
          />
          <MetricTile label="Đã nghỉ (OFF)" value={workforceSummary.off_count} />
        </div>

        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
            Phân bổ kênh nguồn đang làm (ON)
          </h3>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
            <MetricTile label={`${shortName} Tự tuyển`} value={ch.hrp_self_on} />
            <MetricTile label={`${shortName} Ads`} value={ch.hrp_ads_on} />
            <MetricTile label={`${shortName} CTV`} value={ch.hrp_ctv_on} />
            <MetricTile label="Vendor" value={ch.vendor_on} />
            <MetricTile label="Tăng cường đến" value={ch.temp_loan_in_on} />
            <MetricTile label="Tăng cường đi" value={ch.temp_loan_out_on} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricTile
            label="Tuyển mới 30 ngày"
            value={workforceSummary.hired_30d_count}
            tone="success"
          />
          <MetricTile label="Nghỉ việc 30 ngày" value={workforceSummary.off_30d_count} />
          <MetricTile
            label="Nghỉ sớm < 7 ngày (30d)"
            value={workforceSummary.early_off_lt_7d_30d_count}
            tone={workforceSummary.early_off_lt_7d_30d_count > 0 ? "warning" : "default"}
          />
          <MetricTile
            label="Độ trễ báo OFF TB (60d)"
            value={
              workforceSummary.avg_off_reporting_lag_days_60d !== null
                ? `${workforceSummary.avg_off_reporting_lag_days_60d} ngày`
                : "—"
            }
          />
        </div>

        <div className={cn(styles.mutedPanel, "p-3.5 space-y-2")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--navy)]">
              <AlertTriangle
                className="h-4 w-4 text-amber-600 dark:text-amber-300"
                aria-hidden="true"
              />
              <span>Bất thường chấm công GPS (7 ngày qua)</span>
            </div>
            <StatusBadge
              tone={workforceSummary.attendance_anomalies_7d > 0 ? "warning" : "success"}
            >
              {workforceSummary.attendance_anomalies_7d} lượt
            </StatusBadge>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs text-muted sm:grid-cols-4">
            <div>
              Thiếu checkout: <strong className="text-foreground">{anom.missing_checkout_count}</strong>
            </div>
            <div>
              Đổi dự án giữa ca:{" "}
              <strong className="text-foreground">{anom.project_changed_mid_shift_count}</strong>
            </div>
            <div>
              Ngoài bán kính GPS: <strong className="text-foreground">{anom.out_of_radius_count}</strong>
            </div>
            <div>
              Ca chưa đóng: <strong className="text-foreground">{anom.open_shift_count}</strong>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. Recruitment & CRM Tab
// ---------------------------------------------------------------------------

export function ProjectHubRecruitmentTab({
  projectId,
  permissions,
  summary,
}: {
  projectId: string;
  permissions: ProjectHubPermissions;
  summary: ProjectHubRecruitmentCrmSummary;
}) {
  const { crm_funnel: f } = summary;
  const newPostHref = `/recruitment-posts/new?project_id=${encodeURIComponent(projectId)}`;

  return (
    <div className="space-y-4" data-testid="project-hub-tab-recruitment">
      <div className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-4")} data-bi-panel="card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Briefcase className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[var(--navy)]">
              Phễu CRM &amp; Tin tuyển dụng
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/recruitment-posts"
              className={buttonClasses({ variant: "secondary", size: "sm" })}
            >
              Xem bảng tin chung
            </Link>
            {permissions.can_create_recruitment_brief ? (
              <Link
                href={newPostHref}
                className={buttonClasses({ variant: "primary", size: "sm" })}
                data-testid="recruitment-tab-create-post-btn"
              >
                + Đăng tin tuyển dụng
              </Link>
            ) : null}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <MetricTile label="Tin đang đăng" value={summary.published_brief_count} tone="success" />
          <MetricTile label="Tin đã rút" value={summary.withdrawn_brief_count} />
          <MetricTile label="Tổng lượt ứng tuyển" value={summary.total_applications_count} />
          <MetricTile
            label="Ứng tuyển chưa đọc"
            value={summary.unread_applications_count}
            tone={summary.unread_applications_count > 0 ? "warning" : "default"}
          />
        </div>

        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
            Phễu chăm sóc ứng viên (CRM)
          </h3>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
            <MetricTile label="Đang mở" value={f.open_total} />
            <MetricTile label="Mới (NEW)" value={f.new_count} />
            <MetricTile label="Đang liên hệ" value={f.contacting_count} />
            <MetricTile label="Hẹn phỏng vấn" value={f.interview_scheduled_count} />
            <MetricTile label="Đã chuyển đổi" value={f.converted_count} tone="success" />
            <MetricTile label="Chờ nhập liệu" value={f.waiting_entry_handoffs_count} />
            <MetricTile label="Chờ đối soát" value={f.pending_reconcile_conversions} />
            <MetricTile label="Đóng chưa chuyển đổi" value={f.closed_no_convert_count} />
            <MetricTile label="Lead nguyện vọng" value={f.active_desired_leads_count} />
            <MetricTile
              label="Tranh chấp ghi nhận"
              value={f.open_attribution_disputes_count}
              tone={f.open_attribution_disputes_count > 0 ? "danger" : "default"}
            />
          </div>
        </div>
      </div>

      <div className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")} data-bi-panel="card">
        <h3 className="text-sm font-semibold text-[var(--navy)]">
          Danh sách tin tuyển dụng của dự án ({summary.briefs.length})
        </h3>
        {summary.briefs.length === 0 ? (
          <EmptyState
            title="Chưa có tin tuyển dụng nào"
            description="Khi tạo tin tuyển dụng gắn với dự án này, danh sách và số lượt ứng tuyển sẽ hiển thị tại đây."
          />
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {summary.briefs.map((brief) => {
              const published = brief.status === "PUBLISHED";
              return (
                <div
                  key={brief.brief_id}
                  className={cn(styles.mutedPanel, "p-3.5 space-y-2")}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <StatusBadge tone={published ? "success" : "neutral"} dot>
                      {published ? "Đang đăng" : "Đã rút"}
                    </StatusBadge>
                    <div className="flex items-center gap-1.5 text-xs">
                      <StatusBadge tone="info">
                        {brief.application_count} ứng tuyển
                      </StatusBadge>
                      {brief.unread_application_count > 0 ? (
                        <StatusBadge tone="warning">
                          {brief.unread_application_count} chưa đọc
                        </StatusBadge>
                      ) : null}
                    </div>
                  </div>
                  <div className="text-sm font-semibold text-foreground">
                    {brief.customer_name || "Tin tuyển dụng dự án"}
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
                    {brief.industrial_park_name ? <span>KCN: {brief.industrial_park_name}</span> : null}
                    {brief.shift_pattern ? <span>Ca: {brief.shift_pattern}</span> : null}
                    {brief.expected_headcount !== null ? (
                      <span>Chỉ tiêu: {brief.expected_headcount}</span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                    <span>
                      {brief.base_salary_vnd
                        ? `Lương cơ bản: ${formatVndAmountText(brief.base_salary_vnd)}`
                        : "Thu nhập thỏa thuận"}
                    </span>
                    <span>Đăng lúc {formatVnDateTime(brief.published_at)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 4. Finance Tab (STRICTLY gated by permissions.can_view_finance_summary)
// ---------------------------------------------------------------------------

export function ProjectHubFinanceTab({
  projectId,
  financeSummary,
  profile,
  permissions,
  actionsDisabled = false,
  onOpenPayrollScheduleDialog,
}: {
  projectId?: string;
  financeSummary: ProjectHubFinanceSummary;
  profile?: ProjectHubProfile;
  permissions?: ProjectHubPermissions;
  actionsDisabled?: boolean;
  onOpenPayrollScheduleDialog?: () => void;
}) {
  const sa = financeSummary.salary_advance_summary;
  const latestCycle =
    financeSummary.latest_payroll_cycle ?? profile?.latest_payroll_cycle ?? null;
  const latestCycleMeta = latestCycle
    ? payrollCycleStatusBadgeMeta(latestCycle.cycle_status)
    : null;
  const canEditSchedule =
    permissions?.can_edit_payroll_schedule === true &&
    typeof onOpenPayrollScheduleDialog === "function";
  const workdayHref = projectId
    ? `/finance/workday-payroll?projectId=${encodeURIComponent(projectId)}`
    : "/finance/workday-payroll";
  return (
    <div className="space-y-4" data-testid="project-hub-tab-finance">
      {/* Lịch Chốt công & Thanh toán lương (4 Milestones) */}
      <section
        className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-4")}
        data-bi-panel="card"
        data-testid="project-hub-finance-payroll-schedule"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Calendar className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[var(--navy)]">
              Lịch Chốt công &amp; Thanh toán lương
            </h2>
            {latestCycle && latestCycleMeta ? (
              <StatusBadge tone={latestCycleMeta.tone} dot dataTestId="finance-latest-cycle-badge">
                {latestCycle.period_label} · {latestCycleMeta.label}
              </StatusBadge>
            ) : null}
          </div>
          {canEditSchedule ? (
            <Button
              type="button"
              variant="soft"
              size="sm"
              disabled={actionsDisabled}
              onClick={onOpenPayrollScheduleDialog}
              data-testid="project-hub-edit-payroll-schedule-btn"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              Cập nhật lịch công–lương
            </Button>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MetricTile
            label="1. Ngày chốt công"
            value={formatPayrollScheduleDayLabel(profile?.workday_cutoff_day, 0)}
            hint={
              latestCycle?.cutoff_due_date
                ? `Hạn kỳ gần nhất: ${formatVnDate(latestCycle.cutoff_due_date)}`
                : "Quy ước 31 = Ngày cuối tháng"
            }
            testId="finance-schedule-cutoff"
          />
          <MetricTile
            label="2. Thời gian check công"
            value={formatPayrollCheckWindowLabel(profile?.workday_check_window_days)}
            hint={
              latestCycle?.check_deadline_at
                ? `Hạn check NLĐ: ${formatVnDateTime(latestCycle.check_deadline_at)}`
                : "Số ngày NLĐ xác nhận công (1–15 ngày)"
            }
            testId="finance-schedule-check-window"
          />
          <MetricTile
            label="3. Ngày có bảng lương"
            value={formatPayrollScheduleDayLabel(
              profile?.payroll_publish_day,
              profile?.payroll_publish_month_offset,
            )}
            hint={
              latestCycle?.payslip_due_date
                ? `Hạn kỳ gần nhất: ${formatVnDate(latestCycle.payslip_due_date)}`
                : "Mốc phát hành bảng lương dự án"
            }
            testId="finance-schedule-publish"
          />
          <MetricTile
            label="4. Ngày thanh toán lương"
            value={formatPayrollScheduleDayLabel(
              profile?.payroll_payout_day,
              profile?.payroll_payout_month_offset,
            )}
            hint={
              latestCycle?.payout_due_date
                ? `Hạn kỳ gần nhất: ${formatVnDate(latestCycle.payout_due_date)}`
                : "Mốc hoàn tất chi lương thực tế"
            }
            testId="finance-schedule-payout"
          />
        </div>
      </section>

      <div className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-4")} data-bi-panel="card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Landmark className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[var(--navy)]">
              Tài chính &amp; Công nợ dự án
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/finance/vendors"
              className={buttonClasses({ variant: "soft", size: "sm" })}
              data-testid="finance-link-vendors"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Công nợ Vendor / CTV
            </Link>
            <Link
              href="/salary-advances"
              className={buttonClasses({ variant: "secondary", size: "sm" })}
              data-testid="finance-link-salary-advances"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Ứng lương NLĐ
            </Link>
            <Link
              href={workdayHref}
              className={buttonClasses({ variant: "secondary", size: "sm" })}
              data-testid="finance-link-workday-payroll"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Bảng công &amp; Đối soát
            </Link>
            <Link
              href={`/approvals?tab=ACTION_REQUIRED${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ""}`}
              className={buttonClasses({ variant: "outline", size: "sm" })}
              data-testid="finance-link-approvals"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Duyệt / Đối soát công
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <MetricTile
            label="Phải trả nhà cung cấp"
            value={formatVndAmountText(financeSummary.total_payable_minor)}
          />
          <MetricTile
            label="Đã tạm ứng đối tác"
            value={formatVndAmountText(financeSummary.total_advance_minor)}
          />
          <MetricTile
            label="Số dư công nợ ròng"
            value={formatVndAmountText(financeSummary.net_balance_minor)}
          />
          <MetricTile
            label="Quá hạn thanh toán"
            value={formatVndAmountText(financeSummary.overdue_payable_minor)}
            hint={`${financeSummary.overdue_entry_count} khoản quá hạn`}
            tone={financeSummary.overdue_entry_count > 0 ? "danger" : "default"}
          />
          <MetricTile
            label="Đến hạn hôm nay"
            value={formatVndAmountText(financeSummary.due_today_payable_minor)}
            hint={`${financeSummary.due_today_entry_count} khoản đến hạn`}
            tone={financeSummary.due_today_entry_count > 0 ? "warning" : "default"}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className={cn(styles.mutedPanel, "p-4 space-y-2.5")}>
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--navy)]">
              <Calendar className="h-4 w-4 text-primary" aria-hidden="true" />
              <span>Kỳ kế toán đang mở ({financeSummary.open_periods.length})</span>
            </div>
            {financeSummary.open_periods.length === 0 ? (
              <p className="text-xs text-muted">Không có kỳ kế toán OPEN nào cho dự án.</p>
            ) : (
              <ul className="space-y-2 text-xs">
                {financeSummary.open_periods.map((period) => (
                  <li
                    key={period.period_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2"
                  >
                    <div>
                      <span className="font-semibold text-foreground">{period.label}</span>
                      <span className="ml-2 font-mono text-muted">({period.period_code})</span>
                    </div>
                    <span className="font-mono text-muted">
                      {formatVnDate(period.start_date)} → {formatVnDate(period.end_date)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className={cn(styles.mutedPanel, "p-4 space-y-2.5")}>
            <h3 className="text-sm font-semibold text-[var(--navy)]">
              Tóm tắt Ứng lương NLĐ
            </h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <MetricTile
                label="Phiếu chờ xử lý"
                value={sa.open_count}
                hint={formatVndAmountText(sa.open_amount_vnd)}
                tone={sa.open_count > 0 ? "warning" : "default"}
              />
              <MetricTile
                label="Đã duyệt"
                value={sa.approved_count}
                hint={formatVndAmountText(sa.approved_amount_vnd)}
                tone="success"
              />
              <MetricTile
                label="Chờ đối chiếu ảnh"
                value={sa.pending_evidence_count}
                tone={sa.pending_evidence_count > 0 ? "warning" : "default"}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 5. History (Timeline) Tab
// ---------------------------------------------------------------------------

export function ProjectHubHistoryTab({
  projectId,
  initialTimeline,
}: {
  projectId: string;
  initialTimeline?: ProjectHubTimelineResult | null;
}) {
  const [page, setPage] = useState(1);
  const [reloadTick, setReloadTick] = useState(0);
  const [timeline, setTimeline] = useState<ProjectHubTimelineResult | null>(
    initialTimeline ?? null,
  );
  const [loading, setLoading] = useState(initialTimeline === undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialTimeline !== undefined && page === 1 && reloadTick === 0) return;
    const controller = new AbortController();
    const offset = (page - 1) * PROJECT_HUB_TIMELINE_PAGE_SIZE;

    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/projects/${encodeURIComponent(projectId)}/timeline?limit=${PROJECT_HUB_TIMELINE_PAGE_SIZE}&offset=${offset}`,
          {
            method: "GET",
            cache: "no-store",
            signal: controller.signal,
            headers: { Accept: "application/json" },
          },
        );
        const payload: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted) return;

        if (!res.ok) {
          setError(classifyProjectHubApiFailure(res.status, payload).message);
          setLoading(false);
          return;
        }
        const parsed = extractProjectHubEnvelopeData(payload, projectProjectHubTimelineResult);
        if (!parsed) {
          setError("Dữ liệu lịch sử dự án không đúng định dạng quy định.");
          setLoading(false);
          return;
        }
        setTimeline(parsed);
        setLoading(false);
      } catch {
        if (controller.signal.aborted) return;
        setError("Không thể tải dòng thời gian lịch sử dự án.");
        setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [initialTimeline, page, projectId, reloadTick]);

  const totalCount = timeline?.total_count ?? 0;
  const pageCount = Math.max(1, Math.ceil(totalCount / PROJECT_HUB_TIMELINE_PAGE_SIZE));

  return (
    <div className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-4")} data-bi-panel="card" data-testid="project-hub-tab-history">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-primary" aria-hidden="true" />
          <h2 className="text-base font-semibold text-[var(--navy)]">
            Lịch sử thay đổi dự án
          </h2>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={loading}
          onClick={() => setReloadTick((t) => t + 1)}
        >
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden="true" />
          Làm mới
        </Button>
      </div>

      {error ? (
        <ErrorState title="Không tải được lịch sử dự án" detail={error} />
      ) : loading && !timeline ? (
        <p className="py-6 text-center text-sm text-muted" role="status">
          Đang tải dòng thời gian…
        </p>
      ) : !timeline || timeline.items.length === 0 ? (
        <EmptyState
          title="Chưa có sự kiện lịch sử nào"
          description="Các thay đổi hồ sơ, tổ đội và kế toán dự án sẽ được ghi nhận tại đây."
        />
      ) : (
        <>
          <ol className="space-y-2.5" data-testid="project-hub-timeline-list">
            {timeline.items.map((item) => {
              const kindMeta = timelineEventKindMeta(item.event_kind);
              return (
                <li
                  key={item.event_id}
                  className={cn(styles.mutedPanel, "p-3.5 space-y-1.5")}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge tone={kindMeta.tone}>{kindMeta.label}</StatusBadge>
                      <span className="text-sm font-semibold text-foreground">
                        {item.summary}
                      </span>
                    </div>
                    <span className="text-xs font-mono text-muted">
                      {formatVnDateTime(item.occurred_at)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                    <span>Thực hiện: {item.actor_display_name || "Hệ thống"}</span>
                    {item.reason ? (
                      <span className="text-foreground">· Lý do: {item.reason}</span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
          <OffsetPager
            page={page}
            pageCount={pageCount}
            total={totalCount}
            disabled={loading}
            ariaLabel="Phân trang lịch sử dự án"
            onPageChange={(nextPage) => setPage(nextPage)}
          />
        </>
      )}
    </div>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowRight, Boxes, ClipboardCheck, RefreshCw } from "lucide-react";

import {
  rankHomeCards,
  splitRankedCardsForDesktop,
  type HomeCardId,
  type HomeRankedCard,
  type HomeSummaryPayload,
} from "@/lib/home/home-contract";
import type { NavMenuEntry } from "@/lib/navigation/registry";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import { cn } from "@/lib/utils";
import {
  AdminCard,
  Bod0PiiCard,
  CrmManageCard,
  ManagerPeopleCard,
} from "./home-cards-mgmt";
import {
  AttendanceSelfCard,
  CrmOperateCard,
  PartnerFinanceCard,
  ProfileBannerCard,
  RecruitOpsCard,
} from "./home-cards-ops";
import { OverviewModeSwitcher } from "./overview-mode-switcher";
import { SmartQuickLaunch } from "./smart-quick-launch";
import styles from "./home-workspace.module.css";

export type HomeFocusTarget = "crm";

export type HomeWorkspaceProps = {
  initialSummary: HomeSummaryPayload | null;
  initialErrorCode?: string | null;
  initialFocus?: HomeFocusTarget | null;
  /** Tùy chọn: truyền `desktopMenuItems` (NavMenuEntry[]) từ AppShell/filterEntriesForActor; nếu bỏ qua, component tự suy luận an toàn từ `initialSummary.capabilities`. */
  allowedEntries?: readonly NavMenuEntry[];
  /** Tùy chọn: scope key ẩn danh; nếu bỏ qua, tự hash từ `actor.app_user_id`. */
  storageScopeKey?: string;
};

const ERROR_MESSAGES_VI: Readonly<Record<string, string>> = {
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  ACTOR_NOT_AVAILABLE: "Tài khoản chưa được kích hoạt đầy đủ trên hệ thống BI.",
  EXTERNAL_ACCOUNT_FORBIDDEN: "Tài khoản cổng ngoài không sử dụng không gian làm việc nội bộ.",
  HOME_FORBIDDEN: "Bạn chưa được cấp quyền truy cập không gian làm việc này.",
  HOME_UNAVAILABLE: "Dữ liệu tổng hợp tạm thời gián đoạn. Vui lòng thử lại sau ít giây.",
};

function resolveHomeErrorMessage(code: string | null | undefined): string {
  if (!code) return ERROR_MESSAGES_VI.HOME_UNAVAILABLE;
  return ERROR_MESSAGES_VI[code] ?? ERROR_MESSAGES_VI.HOME_UNAVAILABLE;
}

export function HomeWorkspace({
  initialSummary,
  initialErrorCode = null,
  initialFocus = null,
  allowedEntries,
  storageScopeKey,
}: HomeWorkspaceProps) {
  const notify = useNotify();
  const [summary, setSummary] = useState<HomeSummaryPayload | null>(initialSummary);
  const [errorCode, setErrorCode] = useState<string | null>(initialErrorCode);
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const response = await fetch("/api/home/summary?fresh=1", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const json = (await response.json().catch(() => null)) as
        | { ok?: boolean; data?: HomeSummaryPayload; code?: string; error?: string }
        | null;

      if (!response.ok || !json || json.ok !== true || !json.data) {
        const nextCode =
          typeof json?.code === "string"
            ? json.code
            : typeof json?.error === "string"
              ? json.error
              : "HOME_UNAVAILABLE";
        setErrorCode(nextCode);
        notify.error({
          title: "Chưa làm mới được dữ liệu",
          description: resolveHomeErrorMessage(nextCode),
        });
        return;
      }

      setSummary(json.data);
      setErrorCode(null);
    } catch {
      setErrorCode("HOME_UNAVAILABLE");
      notify.error({
        title: "Không kết nối được máy chủ",
        description: ERROR_MESSAGES_VI.HOME_UNAVAILABLE,
      });
    } finally {
      setRefreshing(false);
    }
  }, [notify]);

  useEffect(() => {
    if (initialFocus !== "crm" || !summary?.card_crm_operate) return;
    const target = document.getElementById("home-card-crm-operate");
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [initialFocus, summary?.card_crm_operate]);

  const rankedCards = useMemo(
    () => (summary ? rankHomeCards(summary) : []),
    [summary],
  );
  const columns = useMemo(
    () => splitRankedCardsForDesktop(rankedCards),
    [rankedCards],
  );
  const activeCardIds = useMemo<HomeCardId[]>(() => {
    const ids: HomeCardId[] = rankedCards.map((c) => c.id);
    if (summary?.profile_banner) ids.push("profile_banner");
    return ids;
  }, [rankedCards, summary?.profile_banner]);

  if (!summary) {
    return (
      <div className={styles.homeRoot} data-testid="home-workspace-unavailable">
        <section className={styles.heroBar} data-bi-panel="card">
          <div className={styles.heroIdentity}>
            <div className={styles.heroTitleRow}>
              <h1 className={styles.heroTitle}>Không gian của tôi</h1>
            </div>
            <p className={styles.heroSub}>
              Tổng hợp công việc cần xử lý trong ngày theo đúng phạm vi quyền.
            </p>
          </div>
          <div className={styles.heroActions}>
            <OverviewModeSwitcher activeMode="home" canViewDashboard={false} />
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={refreshing}
              data-home-touch="true"
              onClick={() => void handleRefresh()}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Thử lại</span>
            </Button>
          </div>
        </section>

        <section
          role="alert"
          className={cn(styles.homeCard, styles.degradedBox)}
          data-testid="home-unavailable-alert"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" />
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-[var(--navy)]">
                Chưa tải được dữ liệu không gian làm việc
              </h2>
              <p className="text-xs leading-relaxed text-muted">
                {resolveHomeErrorMessage(errorCode)}
              </p>
            </div>
          </div>
          <div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={refreshing}
              data-home-touch="true"
              onClick={() => void handleRefresh()}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tải lại ngay</span>
            </Button>
          </div>
        </section>
      </div>
    );
  }

  const hasTwoColumnContent =
    columns.main.length > 0 && (columns.side.length > 0 || columns.quiet.length > 0);
  const parsedGeneratedAt = Date.parse(summary.generated_at);
  const referenceNowMs = Number.isFinite(parsedGeneratedAt) ? parsedGeneratedAt : undefined;
  const profileBio = summary.profile_banner?.job_title?.trim() ?? "";

  const renderCard = (card: HomeRankedCard) => {
    switch (card.id) {
      case "card_crm_operate":
        return (
          <CrmOperateCard
            key={card.id}
            data={summary.card_crm_operate}
            status={card.status}
            capabilities={summary.capabilities}
            focused={initialFocus === "crm"}
            quiet={card.quiet && initialFocus !== "crm"}
            onRefresh={() => void handleRefresh()}
          />
        );
      case "card_crm_manage":
        return (
          <CrmManageCard
            key={card.id}
            data={summary.card_crm_manage}
            status={card.status}
            quiet={card.quiet}
            onRefresh={() => void handleRefresh()}
          />
        );
      case "card_recruit_ops":
        return (
          <RecruitOpsCard
            key={card.id}
            data={summary.card_recruit_ops}
            status={card.status}
            capabilities={summary.capabilities}
            quiet={card.quiet}
            onRefresh={() => void handleRefresh()}
          />
        );
      case "card_manager_people":
        return (
          <ManagerPeopleCard
            key={card.id}
            data={summary.card_manager_people}
            status={card.status}
            quiet={card.quiet}
            onRefresh={() => void handleRefresh()}
          />
        );
      case "card_attendance_self":
        return (
          <AttendanceSelfCard
            key={card.id}
            data={summary.card_attendance_self}
            status={card.status}
            capabilities={summary.capabilities}
            officeTwoColumn={
              columns.isOfficePersonalOnly ||
              (!hasTwoColumnContent &&
                columns.main.length === 1 &&
                columns.main[0].id === "card_attendance_self")
            }
            onRefresh={() => void handleRefresh()}
          />
        );
      case "card_partner_finance":
        return (
          <PartnerFinanceCard
            key={card.id}
            data={summary.card_partner_finance}
            status={card.status}
            quiet={card.quiet}
            onRefresh={() => void handleRefresh()}
          />
        );
      case "card_admin":
        return (
          <AdminCard
            key={card.id}
            data={summary.card_admin}
            status={card.status}
            quiet={card.quiet}
            onRefresh={() => void handleRefresh()}
          />
        );
      case "card_bod_0pii":
        return (
          <Bod0PiiCard
            key={card.id}
            data={summary.card_bod_0pii}
            status={card.status}
            onRefresh={() => void handleRefresh()}
          />
        );
    }
  };

  return (
    <div className={styles.homeRoot} data-testid="home-workspace">
      <section className={styles.heroBar} data-bi-panel="card">
        <div className={styles.heroIdentity}>
          <div className={styles.heroTitleRow}>
            <h1 className={styles.heroTitle}>
              Xin chào, {summary.actor.display_name}
            </h1>
            {summary.actor.employee_code ? (
              <span className="rounded-full border border-border bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-muted tabular-nums">
                {summary.actor.employee_code}
              </span>
            ) : null}
          </div>
          {profileBio ? (
            <p className={styles.heroSub}>
              <Link
                href="/profile"
                title="Nhấn để chỉnh sửa Bio cá nhân"
                className="hover:underline"
              >
                {profileBio}
              </Link>
            </p>
          ) : summary.profile_banner?.read_only === false ? (
            <p className={styles.heroSub}>
              <Link
                href="/profile"
                className="text-muted hover:text-foreground hover:underline"
              >
                + Thêm Bio cá nhân…
              </Link>
            </p>
          ) : null}
        </div>

        <div className={styles.heroActions}>
          <OverviewModeSwitcher
            activeMode="home"
            canViewDashboard={summary.capabilities.has_recruitment_reporting_scope}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={refreshing}
            data-home-touch="true"
            data-testid="home-refresh-btn"
            onClick={() => void handleRefresh()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Làm mới</span>
          </Button>
        </div>
      </section>

      <div
        className={styles.personalTilesGrid}
        data-testid="home-personal-tiles-grid"
      >
        <SmartQuickLaunch
          appUserId={summary.actor.app_user_id}
          storageScopeKey={storageScopeKey}
          capabilities={summary.capabilities}
          activeCardIds={activeCardIds}
          allowedEntries={allowedEntries}
          referenceNowMs={referenceNowMs}
        />

        {summary.approval_counts ? (
          <section
            aria-label="Trung tâm Phê duyệt"
            data-testid="home-approval-counts-banner"
            className={styles.approvalStrip}
          >
            <div className="flex min-w-0 items-start gap-2.5">
              <span className={styles.approvalIconBox}>
                <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 space-y-1.5">
                <p className="text-sm font-semibold leading-tight text-[var(--navy)]">
                  Trung tâm Phê duyệt
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <StatusBadge
                    tone={
                      summary.approval_counts.action_required_total > 0
                        ? "warning"
                        : "neutral"
                    }
                    dot={summary.approval_counts.action_required_total > 0}
                    dataTestId="home-approval-action-required-badge"
                  >
                    {summary.approval_counts.action_required_total.toLocaleString("vi-VN")} cần tôi duyệt
                  </StatusBadge>
                  {summary.approval_counts.my_submitted_open > 0 ? (
                    <StatusBadge tone="info" dataTestId="home-approval-submitted-badge">
                      {summary.approval_counts.my_submitted_open.toLocaleString("vi-VN")} phiếu đã gửi
                    </StatusBadge>
                  ) : null}
                </div>
              </div>
            </div>
            <div className="flex justify-end">
              <Link
                href="/approvals"
                data-testid="home-approval-cta-link"
                className={buttonClasses({
                  variant:
                    summary.approval_counts.action_required_total > 0
                      ? "primary"
                      : "outline",
                  size: "sm",
                })}
              >
                <span>Mở Phê duyệt</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
          </section>
        ) : null}

        <section
          aria-label="Tài sản cá nhân của tôi"
          data-testid="home-my-assets-banner"
          className={styles.approvalStrip}
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <span className={styles.approvalIconBox}>
              <Boxes className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 space-y-1.5">
              <p className="text-sm font-semibold leading-tight text-[var(--navy)]">
                Tài sản cá nhân của tôi
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge
                  tone={
                    (summary.my_assets_summary?.active_count ?? 0) > 0
                      ? "info"
                      : "neutral"
                  }
                  dataTestId="home-my-assets-active-badge"
                >
                  {(summary.my_assets_summary?.active_count ?? 0).toLocaleString("vi-VN")} đang giữ
                </StatusBadge>
                {(summary.my_assets_summary?.unacknowledged_count ?? 0) > 0 ? (
                  <StatusBadge
                    tone="warning"
                    dot
                    dataTestId="home-my-assets-unack-badge"
                  >
                    {(summary.my_assets_summary?.unacknowledged_count ?? 0).toLocaleString("vi-VN")} chờ xác nhận bàn giao
                  </StatusBadge>
                ) : null}
              </div>
            </div>
          </div>
          <div className="flex justify-end">
            <Link
              href="/assets?tab=my-holdings"
              data-testid="home-my-assets-cta-link"
              className={buttonClasses({
                variant:
                  (summary.my_assets_summary?.unacknowledged_count ?? 0) > 0
                    ? "primary"
                    : "outline",
                size: "sm",
              })}
            >
              <span>
                {(summary.my_assets_summary?.unacknowledged_count ?? 0) > 0
                  ? "Xác nhận bàn giao"
                  : "Quản lý tài sản"}
              </span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </section>

        <ProfileBannerCard banner={summary.profile_banner} />
      </div>

      {rankedCards.length === 0 ? (
        <section className={styles.homeCard} data-bi-panel="card" data-testid="home-empty-state">
          <p className={styles.emptyNote}>
            Hiện chưa có khối công việc nào được kích hoạt cho tài khoản này. Vui lòng bấm Làm mới hoặc liên hệ Quản trị viên nếu bạn cần cấp thêm quyền.
          </p>
        </section>
      ) : columns.isOfficePersonalOnly ? (
        <div className={styles.columnStack} data-testid="home-office-layout">
          {columns.main.map(renderCard)}
          {columns.quiet.map(renderCard)}
        </div>
      ) : hasTwoColumnContent ? (
        <div className={styles.workspaceGrid} data-testid="home-two-column-layout">
          <div className={styles.columnStack} data-testid="home-main-column">
            {columns.main.map(renderCard)}
          </div>
          <div className={styles.columnStack} data-testid="home-side-column">
            {columns.side.map(renderCard)}
            {columns.quiet.length > 0 ? (
              <div className={styles.quietSection} data-testid="home-quiet-section">
                <p className={styles.quietHeading}>Không có việc tồn đọng</p>
                {columns.quiet.map(renderCard)}
              </div>
            ) : null}
          </div>
        </div>
      ) : columns.main.length === 2 ? (
        <div className={styles.balancedTwoColumnGrid} data-testid="home-balanced-two-column-layout">
          {columns.main.map(renderCard)}
        </div>
      ) : (
        <div className={styles.columnStack} data-testid="home-single-column-layout">
          {columns.main.map(renderCard)}
        </div>
      )}
    </div>
  );
}

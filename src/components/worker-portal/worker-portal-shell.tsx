"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  AlertTriangle,
  Banknote,
  Briefcase,
  Clock,
  History,
  LogIn,
  MessageSquareWarning,
  Receipt,
  RefreshCw,
  ShieldAlert,
  UserPlus,
  type LucideIcon,
} from "lucide-react";

import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-shell";
import { cn } from "@/lib/utils";
import type { WorkerAccountState } from "@/lib/worker-portal/client";
import {
  WORKER_ACCOUNT_STATE_LABELS,
  WORKER_PORTAL_ERROR_MESSAGES,
  sanitizeWorkerSensitiveText,
} from "@/lib/worker-portal/ui-helpers";

export type WorkerEmploymentStatus = "ON" | "OFF" | "UNCONFIRMED";

export type WorkerPortalTabKey =
  | "jobs"
  | "profile"
  | "history"
  | "account"
  | "attendance"
  | "payroll"
  | "salary-advances"
  | "referrals"
  | "complaints";

export type WorkerPortalTabItem = {
  readonly key: WorkerPortalTabKey;
  readonly label: string;
  readonly mobileLabel: string;
  readonly href: string;
  readonly icon: LucideIcon;
};

const JOBS_TAB: WorkerPortalTabItem = {
  key: "jobs",
  label: "Việc làm",
  mobileLabel: "Việc làm",
  href: "/viec-lam",
  icon: Briefcase,
};

const HISTORY_TAB: WorkerPortalTabItem = {
  key: "history",
  label: "Công việc",
  mobileLabel: "Công việc",
  href: "/worker/history",
  icon: History,
};

const ATTENDANCE_TAB: WorkerPortalTabItem = {
  key: "attendance",
  label: "Chấm công",
  mobileLabel: "Chấm công",
  href: "/worker/attendance",
  icon: Clock,
};

const PAYROLL_AND_ADVANCES_TABS: readonly WorkerPortalTabItem[] = [
  {
    key: "payroll",
    label: "Bảng lương",
    mobileLabel: "Bảng lương",
    href: "/worker/payroll",
    icon: Receipt,
  },
  {
    key: "salary-advances",
    label: "Ứng lương",
    mobileLabel: "Ứng lương",
    href: "/worker/salary-advances",
    icon: Banknote,
  },
];

export const WORKER_PORTAL_UTILITY_TABS: readonly WorkerPortalTabItem[] = [
  {
    key: "referrals",
    label: "Giới thiệu",
    mobileLabel: "Giới thiệu",
    href: "/worker/referrals",
    icon: UserPlus,
  },
  {
    key: "complaints",
    label: "Khiếu nại",
    mobileLabel: "Khiếu nại",
    href: "/worker/complaints",
    icon: MessageSquareWarning,
  },
];

export function getWorkerPortalTabs(
  attendanceEnabled = false,
): readonly WorkerPortalTabItem[] {
  return attendanceEnabled
    ? [JOBS_TAB, HISTORY_TAB, ATTENDANCE_TAB, ...PAYROLL_AND_ADVANCES_TABS]
    : [JOBS_TAB, HISTORY_TAB, ...PAYROLL_AND_ADVANCES_TABS];
}

export const WORKER_EMPLOYMENT_STATUS_META: Readonly<
  Record<WorkerEmploymentStatus, { readonly label: string; readonly tone: BadgeTone }>
> = Object.freeze({
  ON: { label: "Đang làm việc", tone: "success" },
  OFF: { label: "Đã nghỉ", tone: "neutral" },
  UNCONFIRMED: { label: "Chờ xác nhận", tone: "warning" },
});

export function WorkerEmploymentStatusBadge({
  status,
}: {
  status: WorkerEmploymentStatus;
}) {
  const meta = WORKER_EMPLOYMENT_STATUS_META[status];
  return (
    <StatusBadge tone={meta.tone} dot>
      {meta.label}
    </StatusBadge>
  );
}

export const WORKER_ACCOUNT_STATE_META: Readonly<
  Record<WorkerAccountState, { readonly label: string; readonly tone: BadgeTone }>
> = Object.freeze({
  PROVISIONING: { label: WORKER_ACCOUNT_STATE_LABELS.PROVISIONING, tone: "info" },
  ACTIVE: { label: WORKER_ACCOUNT_STATE_LABELS.ACTIVE, tone: "success" },
  LOCKED: { label: WORKER_ACCOUNT_STATE_LABELS.LOCKED, tone: "danger" },
});

export function WorkerAccountStateBadge({
  state,
}: {
  state: WorkerAccountState | null | undefined;
}) {
  if (!state) {
    return (
      <StatusBadge tone="neutral" dot>
        Chưa xác định
      </StatusBadge>
    );
  }
  const meta = WORKER_ACCOUNT_STATE_META[state];
  return (
    <StatusBadge tone={meta.tone} dot>
      {meta.label}
    </StatusBadge>
  );
}

const DATE_TIME_VI = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatWorkerDateVi(value: string | null | undefined): string {
  if (!value) return "—";
  const trimmed = value.trim();
  if (!trimmed) return "—";
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    return `${dateOnly[3]}/${dateOnly[2]}/${dateOnly[1]}`;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return sanitizeWorkerSensitiveText(trimmed);
  }
  return DATE_TIME_VI.format(parsed);
}

export function WorkerPortalLoading({
  label = "Đang tải dữ liệu cổng Người lao động…",
}: {
  label?: string;
}) {
  return (
    <Card className="min-h-[168px] flex items-center justify-center">
      <div
        role="status"
        aria-live="polite"
        className="flex flex-col items-center gap-3 py-6 text-center"
      >
        <span
          aria-hidden="true"
          className="h-6 w-6 animate-spin rounded-full border-2 border-primary/30 border-t-primary motion-reduce:animate-none"
        />
        <p className="text-sm text-muted">{label}</p>
      </div>
    </Card>
  );
}

export function WorkerPortalEmpty({
  title = "Chưa có dữ liệu hiển thị",
  description = "Thông tin của bạn sẽ hiển thị tại đây sau khi được cập nhật.",
  action,
}: {
  title?: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <Card>
      <div
        role="status"
        className="flex flex-col items-center gap-2.5 py-8 text-center"
      >
        <p className="text-base font-semibold text-foreground">{title}</p>
        <p className="max-w-md text-sm text-muted">{description}</p>
        {action ? <div className="mt-2">{action}</div> : null}
      </div>
    </Card>
  );
}

export function WorkerPortalNetworkError({
  title = "Không tải được dữ liệu",
  message = WORKER_PORTAL_ERROR_MESSAGES.NETWORK_ERROR,
  onRetry,
}: {
  title?: string;
  message?: string;
  onRetry?: () => void;
}) {
  const safeMessage = sanitizeWorkerSensitiveText(message);
  return (
    <Card>
      <div
        role="alert"
        aria-live="polite"
        className="flex flex-col gap-4 rounded-xl border border-status-danger-border bg-status-danger-bg p-4 text-status-danger-text sm:p-5"
      >
        <div className="flex items-start gap-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-semibold">{title}</p>
            <p className="text-sm">{safeMessage}</p>
          </div>
        </div>
        {onRetry ? (
          <div>
            <Button
              type="button"
              variant="primary"
              onClick={onRetry}
              className="min-h-11"
            >
              <RefreshCw className="h-4 w-4" aria-hidden />
              <span>Thử lại</span>
            </Button>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

export function WorkerPortalSessionExpired({
  nextPath = "/worker/profile",
  message = WORKER_PORTAL_ERROR_MESSAGES.UNAUTHENTICATED,
}: {
  nextPath?: string;
  message?: string;
}) {
  const safeMessage = sanitizeWorkerSensitiveText(message);
  const safeNext = nextPath.startsWith("/worker") ? nextPath : "/worker/profile";
  const loginHref = `/login?next=${encodeURIComponent(safeNext)}`;

  return (
    <Card>
      <div
        role="alert"
        aria-live="polite"
        className="flex flex-col gap-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-100 sm:p-5"
      >
        <div className="flex items-start gap-3">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-semibold">Phiên đăng nhập đã hết hạn</p>
            <p className="text-sm">{safeMessage}</p>
          </div>
        </div>
        <div>
          <Link
            href={loginHref}
            className={buttonClasses({ variant: "primary", className: "min-h-11" })}
          >
            <LogIn className="h-4 w-4" aria-hidden />
            <span>Đăng nhập lại</span>
          </Link>
        </div>
      </div>
    </Card>
  );
}

export function WorkerPortalForbidden({
  message = WORKER_PORTAL_ERROR_MESSAGES.WORKER_FORBIDDEN,
}: {
  message?: string;
}) {
  const safeMessage = sanitizeWorkerSensitiveText(message);
  return (
    <Card>
      <div
        role="alert"
        aria-live="polite"
        className="flex flex-col gap-4 rounded-xl border border-status-danger-border bg-status-danger-bg p-4 text-status-danger-text sm:p-5"
      >
        <div className="flex items-start gap-3">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-semibold">Không có quyền truy cập</p>
            <p className="text-sm">{safeMessage}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/login"
            className={buttonClasses({ variant: "secondary", className: "min-h-11" })}
          >
            Đăng nhập tài khoản khác
          </Link>
        </div>
      </div>
    </Card>
  );
}

export function WorkerPortalShell({
  title,
  description,
  badge,
  actions,
  activeTab,
  attendanceEnabled = false,
  hideHeader = false,
  children,
}: {
  title: string;
  description?: string;
  badge?: ReactNode;
  actions?: ReactNode;
  activeTab?: WorkerPortalTabKey;
  attendanceEnabled?: boolean;
  hideHeader?: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const tabs = getWorkerPortalTabs(attendanceEnabled);
  const resolvedActiveKey: WorkerPortalTabKey | null =
    activeTab ??
    tabs.find(
      (tab) => pathname === tab.href || pathname?.startsWith(`${tab.href}/`),
    )?.key ??
    null;

  return (
    <>
      <div
        data-worker-portal-shell="true"
        data-ui-page-shell="true"
        data-ui-panel-motion="true"
        className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 pt-4 pb-[calc(5.75rem+env(safe-area-inset-bottom))] sm:gap-5 sm:px-6 sm:pt-6 md:pb-8 overflow-x-clip"
      >
        {hideHeader ? null : (
          <PageHeader
            eyebrow="Cổng Người lao động"
            title={title}
            badge={badge}
            description={description}
            actions={actions}
          />
        )}

        <div className="flex flex-col gap-4">{children}</div>
      </div>

      {/* Mobile bottom tab bar (< md, 390px mobile-first, >= 44px touch target) */}
      <nav
        aria-label="Thanh chuyển nhanh cổng Người lao động"
        data-worker-mobile-tabs="true"
        className="fixed inset-x-0 bottom-0 z-20 border-t border-border/80 bg-surface/95 shadow-[var(--shadow-card)] backdrop-blur-md pb-[env(safe-area-inset-bottom)] md:hidden print:hidden"
      >
        <div
          className={cn(
            "mx-auto grid max-w-md gap-1 px-2 py-1.5",
            tabs.length >= 5
              ? "grid-cols-5"
              : tabs.length === 4
                ? "grid-cols-4"
                : "grid-cols-3",
          )}
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = tab.key === resolvedActiveKey;
            return (
              <Link
                key={tab.key}
                href={tab.href}
                aria-label={tab.label}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "flex min-h-[48px] flex-col items-center justify-center gap-1 rounded-xl px-1 py-1.5 text-[11px] font-medium leading-tight transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                  isActive
                    ? "bg-primary font-semibold text-on-primary shadow-[0_6px_14px_-6px_var(--primary)]"
                    : "text-muted hover:bg-surface-muted hover:text-[var(--navy)]",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden />
                <span className="truncate max-w-full">{tab.mobileLabel}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </>
  );
}

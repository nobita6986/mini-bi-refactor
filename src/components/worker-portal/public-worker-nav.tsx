"use client";

import { useEffect, useId, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Briefcase,
  CalendarCheck,
  ChevronDown,
  History,
  KeyRound,
  LogOut,
  MessageSquareWarning,
  Receipt,
  User,
  UserCheck,
  UserPlus,
  Users,
  Wallet,
} from "lucide-react";

import { ThemeSelector } from "@/components/dashboard/theme-selector";
import { Button } from "@/components/ui/button";
import {
  WORKER_PORTAL_UTILITY_TABS,
  getWorkerPortalTabs,
} from "@/components/worker-portal/worker-portal-shell";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import { JOB_PORTAL_NAME } from "@/lib/portal/brand";
import { useOptionalTheme } from "@/lib/theme/theme-provider";

export type PublicWorkerMenuUser = {
  displayName: string;
};

export type PublicPortalMenuPartner = {
  displayName: string;
  partnerKind: "VENDOR" | "COLLABORATOR";
};

function getOptionalPathname(): string | null {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return usePathname();
  } catch {
    return null;
  }
}

function getOptionalRouter() {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useRouter();
  } catch {
    return null;
  }
}

export function PublicWorkerMenu(props: {
  worker: PublicWorkerMenuUser | null;
  partner?: PublicPortalMenuPartner | null;
  loginEnabled?: boolean;
  workerLoginEnabled?: boolean;
  attendanceEnabled?: boolean;
  showWorkMenu?: boolean;
  guestClassName?: string;
  onLoggedOut?: () => void;
}) {
  const menuKey = props.worker
    ? `worker:${props.worker.displayName}`
    : props.partner
      ? `partner:${props.partner.partnerKind}:${props.partner.displayName}`
      : "guest";
  return (
    <PublicWorkerMenuInner
      key={menuKey}
      {...props}
    />
  );
}

export function PublicPortalBrand({
  label = JOB_PORTAL_NAME,
}: {
  label?: string;
}) {
  return (
    <Link
      href="/viec-lam"
      className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full py-0.5 text-sm font-semibold tracking-tight text-[var(--navy)] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
    >
      <Image
        unoptimized
        src="/brand/hrpartner-logo.png"
        alt={label}
        width={2166}
        height={1706}
        className="h-8 w-auto"
      />
      <span>{label}</span>
    </Link>
  );
}

const WORKER_WORK_ICON_BY_HREF = {
  "/worker/history": History,
  "/worker/attendance": CalendarCheck,
  "/worker/payroll": Wallet,
  "/worker/salary-advances": Receipt,
  "/worker/referrals": UserPlus,
  "/worker/complaints": MessageSquareWarning,
} as const;

export function getPublicPortalAccountMenuLinks({
  worker,
  partner = null,
}: {
  worker: PublicWorkerMenuUser | null;
  partner?: PublicPortalMenuPartner | null;
}) {
  if (worker) {
    return [
      { href: "/worker/profile", label: "Hồ sơ của tôi", icon: UserCheck },
      { href: "/worker/referrals", label: "Giới thiệu bạn bè", icon: UserPlus },
      { href: "/worker/complaints", label: "Khiếu nại", icon: MessageSquareWarning },
      { href: "/worker/account", label: "Tài khoản", icon: KeyRound },
    ];
  }
  if (partner?.partnerKind === "COLLABORATOR") {
    return [
      { href: "/partner/finance", label: "Sổ công nợ", icon: Receipt },
      { href: "/partner/profile", label: "Hồ sơ & Đổi mật khẩu", icon: UserCheck },
    ];
  }
  if (partner) {
    return [{ href: "/partner/profile", label: "Hồ sơ & Đổi mật khẩu", icon: UserCheck }];
  }
  return [];
}

export function getPublicPortalWorkLinks({
  worker,
  partner = null,
  attendanceEnabled = false,
  showWorkMenu = false,
}: {
  worker: PublicWorkerMenuUser | null;
  partner?: PublicPortalMenuPartner | null;
  attendanceEnabled?: boolean;
  showWorkMenu?: boolean;
}) {
  if (!showWorkMenu) return [];
  if (worker) {
    return [...getWorkerPortalTabs(attendanceEnabled), ...WORKER_PORTAL_UTILITY_TABS]
      .filter((tab) => tab.href.startsWith("/worker/"))
      .map((tab) => ({
        href: tab.href,
        label: tab.label,
        icon:
          WORKER_WORK_ICON_BY_HREF[
            tab.href as keyof typeof WORKER_WORK_ICON_BY_HREF
          ] ?? Briefcase,
      }));
  }
  if (partner?.partnerKind === "VENDOR") {
    return [
      { href: "/partner/recruitment", label: "Tuyển dụng của tôi", icon: Briefcase },
      { href: "/partner/workers", label: "Danh sách NLĐ", icon: Users },
      { href: "/partner/finance", label: "Sổ công nợ", icon: Receipt },
    ];
  }
  if (partner?.partnerKind === "COLLABORATOR") {
    return [{ href: "/partner/finance", label: "Sổ công nợ", icon: Receipt }];
  }
  return [];
}

function PublicWorkerMenuInner({
  worker,
  partner = null,
  loginEnabled,
  workerLoginEnabled = false,
  attendanceEnabled = false,
  showWorkMenu = false,
  guestClassName = "topbar-nav-link",
  onLoggedOut,
}: {
  worker: PublicWorkerMenuUser | null;
  partner?: PublicPortalMenuPartner | null;
  loginEnabled?: boolean;
  workerLoginEnabled?: boolean;
  attendanceEnabled?: boolean;
  showWorkMenu?: boolean;
  guestClassName?: string;
  onLoggedOut?: () => void;
}) {
  const router = getOptionalRouter();
  const [open, setOpen] = useState(false);
  const [workOpen, setWorkOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [loggedOut, setLoggedOut] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const workWrapRef = useRef<HTMLDivElement>(null);
  const workTriggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const workMenuId = useId();

  useEffect(() => {
    if (!open && !workOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (open && wrapRef.current && !wrapRef.current.contains(target)) {
        setOpen(false);
      }
      if (workOpen && workWrapRef.current && !workWrapRef.current.contains(target)) {
        setWorkOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const activeEl = typeof document !== "undefined" ? document.activeElement : null;
      if (workOpen) {
        const focusInsideWork = Boolean(activeEl && workWrapRef.current?.contains(activeEl));
        setWorkOpen(false);
        if (focusInsideWork) workTriggerRef.current?.focus();
      }
      if (open) {
        const focusInsideAccount = Boolean(activeEl && wrapRef.current?.contains(activeEl));
        setOpen(false);
        if (focusInsideAccount) triggerRef.current?.focus();
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, workOpen]);

  const activeWorker = loggedOut ? null : worker;
  const activePartner = loggedOut || activeWorker ? null : partner;
  const canLogin = loginEnabled ?? workerLoginEnabled;

  if (!activeWorker && !activePartner) {
    if (!canLogin) return null;
    return (
      <Link href="/login" className={guestClassName}>
        Đăng nhập
      </Link>
    );
  }

  const displayName = activeWorker?.displayName ?? activePartner!.displayName;
  const roleLabel = activeWorker
    ? "Người lao động"
    : activePartner!.partnerKind === "VENDOR"
      ? "Vendor"
      : "Cộng tác viên";
  const menuLinks = getPublicPortalAccountMenuLinks({
    worker: activeWorker,
    partner: activePartner,
  });

  const workLinks = getPublicPortalWorkLinks({
    worker: activeWorker,
    partner: activePartner,
    attendanceEnabled,
    showWorkMenu,
  });

  async function handleLogout() {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      const response = await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error("logout failed");
      setOpen(false);
      setWorkOpen(false);
      setLoggedOut(true);
      onLoggedOut?.();
      router?.replace("/viec-lam");
      router?.refresh();
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  const accountMenu = (
    <div ref={wrapRef} className="worker-menu-wrap relative inline-flex items-center">
      <button
        ref={triggerRef}
        type="button"
        data-testid={activePartner ? "partner-nav-menu-trigger" : "worker-nav-menu-trigger"}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => {
          setError(false);
          setWorkOpen(false);
          setOpen((prev) => !prev);
        }}
        className="worker-menu-trigger inline-flex min-h-11 sm:h-10 sm:min-h-0 max-w-[136px] sm:max-w-[172px] items-center gap-1.5 sm:gap-2 rounded-full border border-border/80 bg-surface px-3 text-xs sm:text-sm font-medium text-foreground shadow-[var(--shadow-card)] transition hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        <User className="worker-menu-icon h-4 w-4 shrink-0 text-primary" aria-hidden />
        <span className="truncate">{displayName}</span>
        <ChevronDown
          className={`worker-menu-chevron h-3.5 w-3.5 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>

      {open ? (
        <div
          id={menuId}
          role="menu"
          data-testid={activePartner ? "partner-nav-menu" : "worker-nav-menu"}
          aria-label={activePartner ? "Menu tài khoản đối tác" : "Menu tài khoản người lao động"}
          className="worker-menu-popover absolute right-0 top-[calc(100%+8px)] z-[65] flex min-w-[232px] max-w-[calc(100vw-24px)] flex-col gap-0.5 rounded-2xl border border-border/80 bg-surface p-1.5 text-foreground shadow-[var(--shadow-popover)]"
        >
          <div className="worker-menu-header border-b border-border/60 px-3 py-2 text-xs text-muted">
            <span className="worker-menu-role block text-[11px] uppercase tracking-wide text-muted">
              {roleLabel}
            </span>
            <span className="worker-menu-name block truncate font-semibold text-foreground">
              {displayName}
            </span>
          </div>
          {menuLinks.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                role="menuitem"
                href={item.href}
                onClick={() => setOpen(false)}
                className="worker-menu-item flex min-h-11 items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-foreground no-underline transition hover:bg-[var(--selected-bg)] hover:text-primary hover:!no-underline"
              >
                <Icon className="worker-menu-item-icon h-4 w-4 shrink-0 text-muted" aria-hidden />
                <span>{item.label}</span>
              </Link>
            );
          })}
          <div className="worker-menu-divider my-1 border-t border-border/60" />
          <button
            role="menuitem"
            type="button"
            disabled={busy}
            onClick={() => void handleLogout()}
            className="worker-menu-item worker-menu-logout flex min-h-11 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-status-danger-text transition hover:bg-status-danger-bg disabled:opacity-60"
          >
            <LogOut className="h-4 w-4 shrink-0" aria-hidden />
            <span>{busy ? "Đang đăng xuất…" : "Đăng xuất"}</span>
          </button>
          {error ? (
            <p role="alert" className="worker-menu-error px-3 py-1 text-xs text-status-danger-text">
              Chưa đăng xuất được. Vui lòng thử lại.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  if (workLinks.length === 0) {
    return accountMenu;
  }

  return (
    <div className="worker-nav-actions inline-flex flex-wrap items-center justify-end gap-2">
      <div ref={workWrapRef} className="worker-work-menu-wrap relative inline-flex items-center">
        <button
          ref={workTriggerRef}
          type="button"
          data-testid="portal-work-menu-trigger"
          aria-expanded={workOpen}
          aria-controls={workMenuId}
          onClick={() => {
            setOpen(false);
            setWorkOpen((prev) => !prev);
          }}
          className="worker-work-menu-trigger inline-flex min-h-11 sm:h-10 sm:min-h-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border/80 bg-surface px-3 sm:px-3.5 text-xs sm:text-sm font-medium text-foreground shadow-[var(--shadow-card)] transition hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <Briefcase className="worker-menu-icon h-4 w-4 shrink-0 text-primary" aria-hidden />
          <span>Công việc của tôi</span>
          <ChevronDown
            className={`worker-menu-chevron h-3.5 w-3.5 shrink-0 text-muted transition-transform ${workOpen ? "rotate-180" : ""}`}
            aria-hidden
          />
        </button>

        {workOpen ? (
          <div
            id={workMenuId}
            data-testid="portal-work-menu"
            aria-label="Công việc của tôi"
            className="worker-work-menu-popover absolute right-0 top-[calc(100%+8px)] z-[65] flex min-w-[228px] max-w-[calc(100vw-24px)] flex-col gap-0.5 rounded-2xl border border-border/80 bg-surface p-1.5 text-foreground shadow-[var(--shadow-popover)]"
          >
            {workLinks.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setWorkOpen(false)}
                  className="worker-menu-item flex min-h-11 items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-foreground no-underline transition hover:bg-[var(--selected-bg)] hover:text-primary hover:!no-underline"
                >
                  <Icon className="worker-menu-item-icon h-4 w-4 shrink-0 text-muted" aria-hidden />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>
        ) : null}
      </div>
      {accountMenu}
    </div>
  );
}

export function PublicWorkerNav({
  worker = null,
  partner = null,
  loginEnabled,
  attendanceEnabled = false,
}: {
  worker?: PublicWorkerMenuUser | null;
  partner?: PublicPortalMenuPartner | null;
  loginEnabled?: boolean;
  attendanceEnabled?: boolean;
}) {
  const pathname = getOptionalPathname();
  const router = getOptionalRouter();
  const theme = useOptionalTheme();
  const { brandName } = useOrgBranding();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const navLinks = worker
    ? [...getWorkerPortalTabs(attendanceEnabled), ...WORKER_PORTAL_UTILITY_TABS]
    : [];

  return (
    <header className="sticky top-0 z-20 border-b border-border/60 bg-background/88 backdrop-blur-md print:hidden">
      <div className="mx-auto flex h-14 w-full max-w-7xl flex-nowrap items-center justify-between gap-2 px-3 sm:px-5 lg:px-6">
        <PublicPortalBrand label={brandName} />

        {worker ? (
          <nav
            aria-label="Điều hướng cổng Người lao động"
            className="hidden min-w-0 items-center gap-0.5 overflow-x-auto rounded-full border border-border/80 bg-surface p-1 shadow-[var(--shadow-card)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:flex"
          >
            {navLinks.map((item) => {
              const Icon = item.icon;
              const isActive =
                pathname === item.href || Boolean(pathname?.startsWith(`${item.href}/`));
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={isActive ? "page" : undefined}
                  className={
                    isActive
                      ? "inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-primary px-2.5 text-sm font-semibold text-on-primary shadow-[0_6px_16px_-6px_var(--primary)] transition-[color,background-color,box-shadow] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 lg:px-3"
                      : "inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-sm font-medium text-muted transition-[color,background-color,box-shadow] hover:bg-surface-muted hover:text-[var(--navy)] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 lg:px-3"
                  }
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 lg:h-4 lg:w-4" aria-hidden />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
        ) : null}

        <div className="flex shrink-0 items-center gap-2">
          {error ? (
            <span role="alert" className="text-xs text-status-danger-text">
              Chưa đăng xuất được.
            </span>
          ) : null}
          {worker || partner ? (
            <PublicWorkerMenu
              worker={worker}
              partner={partner}
              loginEnabled={loginEnabled ?? Boolean(worker || partner)}
              workerLoginEnabled={Boolean(worker)}
              attendanceEnabled={attendanceEnabled}
            />
          ) : (
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(false);
                try {
                  const response = await fetch("/api/auth/logout", {
                    method: "POST",
                    credentials: "same-origin",
                  });
                  if (!response.ok) throw new Error("logout failed");
                  router?.replace("/viec-lam");
                  router?.refresh();
                } catch {
                  setError(true);
                  setBusy(false);
                }
              }}
            >
              Đăng xuất
            </Button>
          )}
          {theme ? (
            <div className="hidden md:block">
              <ThemeSelector />
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}

"use client";

import { useEffect, useId, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ChevronDown,
  Clock,
  History,
  KeyRound,
  LogOut,
  User,
  UserCheck,
} from "lucide-react";

import { ThemeSelector } from "@/components/dashboard/theme-selector";
import { Button } from "@/components/ui/button";
import { useOptionalTheme } from "@/lib/theme/theme-provider";

export type PublicWorkerMenuUser = {
  displayName: string;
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
  workerLoginEnabled?: boolean;
  attendanceEnabled?: boolean;
  guestClassName?: string;
  onLoggedOut?: () => void;
}) {
  return (
    <PublicWorkerMenuInner
      key={props.worker?.displayName ?? "guest"}
      {...props}
    />
  );
}

function PublicWorkerMenuInner({
  worker,
  workerLoginEnabled = false,
  attendanceEnabled = false,
  guestClassName = "topbar-nav-link",
  onLoggedOut,
}: {
  worker: PublicWorkerMenuUser | null;
  workerLoginEnabled?: boolean;
  attendanceEnabled?: boolean;
  guestClassName?: string;
  onLoggedOut?: () => void;
}) {
  const router = getOptionalRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [loggedOut, setLoggedOut] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const activeWorker = loggedOut ? null : worker;

  if (!activeWorker) {
    if (!workerLoginEnabled) return null;
    return (
      <Link href="/login" className={guestClassName}>
        Đăng nhập
      </Link>
    );
  }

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
      setLoggedOut(true);
      onLoggedOut?.();
      router?.replace("/viec-lam");
      router?.refresh();
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  return (
    <div ref={wrapRef} className="worker-menu-wrap relative inline-flex items-center">
      <button
        type="button"
        data-testid="worker-nav-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => {
          setError(false);
          setOpen((prev) => !prev);
        }}
        className="worker-menu-trigger inline-flex h-10 max-w-[200px] items-center gap-2 rounded-full border border-border/80 bg-surface px-3.5 text-sm font-medium text-foreground shadow-[var(--shadow-card)] transition hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        <User className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        <span className="truncate">{activeWorker.displayName}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>

      {open ? (
        <div
          id={menuId}
          role="menu"
          data-testid="worker-nav-menu"
          aria-label="Menu tài khoản người lao động"
          className="worker-menu-popover absolute right-0 top-[calc(100%+8px)] z-[65] flex min-w-[232px] max-w-[calc(100vw-24px)] flex-col gap-0.5 rounded-2xl border border-border/80 bg-surface p-1.5 text-foreground shadow-[var(--shadow-popover)]"
        >
          <div className="border-b border-border/60 px-3 py-2 text-xs text-muted">
            <span className="block text-[11px] uppercase tracking-wide text-muted">
              Người lao động
            </span>
            <span className="block truncate font-semibold text-foreground">
              {activeWorker.displayName}
            </span>
          </div>
          <Link
            role="menuitem"
            href="/worker/profile"
            onClick={() => setOpen(false)}
            className="worker-menu-item flex min-h-11 items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-foreground no-underline transition hover:bg-[var(--selected-bg)] hover:text-primary hover:!no-underline"
          >
            <UserCheck className="h-4 w-4 shrink-0 text-muted" aria-hidden />
            <span>Hồ sơ của tôi</span>
          </Link>
          <Link
            role="menuitem"
            href="/worker/history"
            onClick={() => setOpen(false)}
            className="worker-menu-item flex min-h-11 items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-foreground no-underline transition hover:bg-[var(--selected-bg)] hover:text-primary hover:!no-underline"
          >
            <History className="h-4 w-4 shrink-0 text-muted" aria-hidden />
            <span>Lịch sử làm việc</span>
          </Link>
          <Link
            role="menuitem"
            href="/worker/account"
            onClick={() => setOpen(false)}
            className="worker-menu-item flex min-h-11 items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-foreground no-underline transition hover:bg-[var(--selected-bg)] hover:text-primary hover:!no-underline"
          >
            <KeyRound className="h-4 w-4 shrink-0 text-muted" aria-hidden />
            <span>Tài khoản</span>
          </Link>
          {attendanceEnabled ? (
            <Link
              role="menuitem"
              href="/worker/attendance"
              onClick={() => setOpen(false)}
              className="worker-menu-item flex min-h-11 items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-foreground no-underline transition hover:bg-[var(--selected-bg)] hover:text-primary hover:!no-underline"
            >
              <Clock className="h-4 w-4 shrink-0 text-muted" aria-hidden />
              <span>Chấm công</span>
            </Link>
          ) : null}
          <div className="my-1 border-t border-border/60" />
          <button
            role="menuitem"
            type="button"
            disabled={busy}
            onClick={() => void handleLogout()}
            className="worker-menu-item flex min-h-11 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-status-danger-text transition hover:bg-status-danger-bg disabled:opacity-60"
          >
            <LogOut className="h-4 w-4 shrink-0" aria-hidden />
            <span>{busy ? "Đang đăng xuất…" : "Đăng xuất"}</span>
          </button>
          {error ? (
            <p role="alert" className="px-3 py-1 text-xs text-status-danger-text">
              Chưa đăng xuất được. Vui lòng thử lại.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function PublicWorkerNav({
  worker = null,
  attendanceEnabled = false,
}: {
  worker?: PublicWorkerMenuUser | null;
  attendanceEnabled?: boolean;
}) {
  const pathname = getOptionalPathname();
  const router = getOptionalRouter();
  const theme = useOptionalTheme();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const navLinks = [
    { href: "/worker/profile", label: "Hồ sơ của tôi", icon: UserCheck },
    { href: "/worker/history", label: "Lịch sử làm việc", icon: History },
    { href: "/worker/account", label: "Tài khoản", icon: KeyRound },
    ...(attendanceEnabled
      ? [{ href: "/worker/attendance", label: "Chấm công", icon: Clock }]
      : []),
  ];

  return (
    <header className="sticky top-0 z-20 border-b border-border/60 bg-background/88 backdrop-blur-md print:hidden">
      <div className="mx-auto flex min-h-14 w-full max-w-6xl flex-wrap items-center gap-3 px-4 py-2.5 sm:px-6">
        <Link
          href="/viec-lam"
          className="inline-flex items-center gap-2 rounded-full py-0.5 text-sm font-semibold tracking-tight text-[var(--navy)] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <Image
            unoptimized
            src="/brand/hrpartner-logo.png"
            alt="HR Partner"
            width={2166}
            height={1706}
            className="h-9 w-auto"
          />
          <span>Việc làm miền Bắc</span>
        </Link>

        <nav
          aria-label="Điều hướng cổng Người lao động"
          className="ml-2 hidden items-center gap-1 rounded-full border border-border/80 bg-surface p-1 shadow-[var(--shadow-card)] md:flex"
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
                    ? "inline-flex h-9 items-center gap-2 rounded-full bg-primary px-3.5 text-sm font-semibold text-on-primary shadow-[0_6px_16px_-6px_var(--primary)] transition-[color,background-color,box-shadow] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                    : "inline-flex h-9 items-center gap-2 rounded-full px-3.5 text-sm font-medium text-muted transition-[color,background-color,box-shadow] hover:bg-surface-muted hover:text-[var(--navy)] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                }
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="flex-1" />

        <div className="flex items-center gap-2.5">
          {error ? (
            <span role="alert" className="text-xs text-status-danger-text">
              Chưa đăng xuất được.
            </span>
          ) : null}
          {worker ? (
            <PublicWorkerMenu
              worker={worker}
              workerLoginEnabled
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

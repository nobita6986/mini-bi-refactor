"use client";

import { useEffect, useId, useRef, useState } from "react";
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

import { Button } from "@/components/ui/button";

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
        className="worker-menu-trigger inline-flex min-h-9 max-w-[190px] items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-900 shadow-xs transition hover:border-slate-400 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        <User className="h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden />
        <span className="truncate">{activeWorker.displayName}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>

      {open ? (
        <div
          id={menuId}
          role="menu"
          data-testid="worker-nav-menu"
          aria-label="Menu tài khoản người lao động"
          className="worker-menu-popover absolute right-0 top-[calc(100%+8px)] z-[65] flex min-w-[228px] max-w-[calc(100vw-24px)] flex-col gap-0.5 rounded-xl border border-slate-200 bg-white p-1.5 text-slate-900 shadow-xl"
        >
          <div className="border-b border-slate-100 px-3 py-2 text-xs text-slate-500">
            <span className="block text-[11px] uppercase tracking-wide text-slate-400">
              Người lao động
            </span>
            <span className="block truncate font-semibold text-slate-900">
              {activeWorker.displayName}
            </span>
          </div>
          <Link
            role="menuitem"
            href="/worker/profile"
            onClick={() => setOpen(false)}
            className="worker-menu-item flex min-h-11 items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium !text-slate-800 no-underline transition hover:bg-slate-100 hover:!no-underline"
          >
            <UserCheck className="h-4 w-4 shrink-0 text-slate-500" aria-hidden />
            <span>Hồ sơ của tôi</span>
          </Link>
          <Link
            role="menuitem"
            href="/worker/history"
            onClick={() => setOpen(false)}
            className="worker-menu-item flex min-h-11 items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium !text-slate-800 no-underline transition hover:bg-slate-100 hover:!no-underline"
          >
            <History className="h-4 w-4 shrink-0 text-slate-500" aria-hidden />
            <span>Lịch sử làm việc</span>
          </Link>
          <Link
            role="menuitem"
            href="/worker/account"
            onClick={() => setOpen(false)}
            className="worker-menu-item flex min-h-11 items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium !text-slate-800 no-underline transition hover:bg-slate-100 hover:!no-underline"
          >
            <KeyRound className="h-4 w-4 shrink-0 text-slate-500" aria-hidden />
            <span>Tài khoản</span>
          </Link>
          {attendanceEnabled ? (
            <Link
              role="menuitem"
              href="/worker/attendance"
              onClick={() => setOpen(false)}
              className="worker-menu-item flex min-h-11 items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium !text-slate-800 no-underline transition hover:bg-slate-100 hover:!no-underline"
            >
              <Clock className="h-4 w-4 shrink-0 text-slate-500" aria-hidden />
              <span>Chấm công</span>
            </Link>
          ) : null}
          <div className="my-1 border-t border-slate-100" />
          <button
            role="menuitem"
            type="button"
            disabled={busy}
            onClick={() => void handleLogout()}
            className="worker-menu-item flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium text-rose-700 transition hover:bg-rose-50 disabled:opacity-60"
          >
            <LogOut className="h-4 w-4 shrink-0" aria-hidden />
            <span>{busy ? "Đang đăng xuất…" : "Đăng xuất"}</span>
          </button>
          {error ? (
            <p role="alert" className="px-3 py-1 text-xs text-rose-700">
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
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const navLinks = [
    { href: "/worker/profile", label: "Hồ sơ của tôi" },
    { href: "/worker/history", label: "Lịch sử làm việc" },
    { href: "/worker/account", label: "Tài khoản" },
    ...(attendanceEnabled ? [{ href: "/worker/attendance", label: "Chấm công" }] : []),
  ];

  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface px-4 py-3">
      <div className="flex items-center gap-5">
        <Link href="/viec-lam" className="font-semibold text-primary">
          Việc làm miền Bắc
        </Link>
        <nav aria-label="Điều hướng cổng Người lao động" className="hidden md:flex items-center gap-1">
          {navLinks.map((item) => {
            const isActive =
              pathname === item.href || Boolean(pathname?.startsWith(`${item.href}/`));
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={
                  isActive
                    ? "rounded-lg bg-primary/12 px-3 py-1.5 text-sm font-semibold text-primary"
                    : "rounded-lg px-3 py-1.5 text-sm font-medium text-muted hover:bg-surface-hover hover:text-foreground"
                }
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      </div>
      <div className="flex items-center gap-3">
        {error && <span role="alert" className="text-xs text-rose-700">Chưa đăng xuất được.</span>}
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
      </div>
    </header>
  );
}

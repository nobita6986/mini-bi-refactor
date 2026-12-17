"use client";

/**
 * P2.5-HF-R5 - account identity control for the AppShell header.
 *
 * The header shows exactly ONE account trigger (display_name + chevron). The
 * password-change and logout actions live inside the Radix DropdownMenu; they
 * are no longer top-level header items.
 *
 * The display name comes only from GET /api/auth/session, which projects the
 * server-resolved canonical account display name. Nothing is read from browser
 * storage, client cookies, client role or browser payload.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DropdownMenu } from "radix-ui";

import { clearBiAppearancePreviewStorage } from "@/components/appearance/bi-appearance-preview";
import { useNotify, type NotifyApi } from "@/components/ui/notify-provider";
import { getDefaultFormSaveUploadJobManager } from "@/lib/direct-entry/form-save-upload-job-manager";
import { clearPersonalAppearanceBrowserStorage } from "@/lib/theme/theme-registry";
import { cn } from "@/lib/utils";

import { useAppShellChromePlacement } from "@/components/app-shell/chrome-placement-context";

type SessionState = "loading" | "auth" | "anon" | "unavailable";

type SessionPartnerAccount = {
  partner_kind: "VENDOR" | "COLLABORATOR";
  must_change_password: boolean;
};

const linkClass =
  "inline-flex h-11 items-center rounded-full border border-border/80 bg-surface px-4 text-sm font-medium text-foreground shadow-[var(--shadow-card)] hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-ring/40";
const menuItemClass =
  "flex h-11 cursor-pointer items-center rounded-xl px-3 text-sm text-foreground outline-none data-[highlighted]:bg-[var(--selected-bg)] data-[highlighted]:text-primary";

export async function executeSessionLogout({
  fetchImpl = fetch,
  notify,
  router,
}: {
  fetchImpl?: typeof fetch;
  notify: Pick<NotifyApi, "clear">;
  router: { replace: (href: string) => void; refresh: () => void };
}): Promise<boolean> {
  const res = await fetchImpl("/api/auth/logout", {
    method: "POST", credentials: "same-origin",
  });
  if (res.status === 204) {
    getDefaultFormSaveUploadJobManager().resetForSessionChange();
    clearBiAppearancePreviewStorage();
    clearPersonalAppearanceBrowserStorage();
    notify.clear();
    router.replace("/login");
    router.refresh();
    return true;
  }
  return false;
}

/**
 * Strict projection of the session payload. A missing, non-string, untrimmed or
 * out-of-range display_name fails closed (null) so a stale name is never kept.
 */
function readDisplayName(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const actor = (payload as { actor?: unknown }).actor;
  if (typeof actor !== "object" || actor === null) return null;
  const name = (actor as { display_name?: unknown }).display_name;
  if (typeof name !== "string") return null;
  if (name !== name.trim()) return null;
  if (name.length < 1 || name.length > 256) return null;
  return name;
}

function readPartnerAccount(payload: unknown): SessionPartnerAccount | null {
  if (typeof payload !== "object" || payload === null) return null;
  const actor = (payload as { actor?: unknown }).actor;
  if (typeof actor !== "object" || actor === null) return null;
  const raw = (actor as { partner_account?: unknown }).partner_account;
  if (typeof raw !== "object" || raw === null) return null;
  const partnerKind = (raw as { partner_kind?: unknown }).partner_kind;
  const mustChange = (raw as { must_change_password?: unknown }).must_change_password;
  if ((partnerKind !== "VENDOR" && partnerKind !== "COLLABORATOR") || typeof mustChange !== "boolean") {
    return null;
  }
  return { partner_kind: partnerKind, must_change_password: mustChange };
}

function readWorkerAccount(payload: unknown): boolean {
  if (typeof payload !== "object" || payload === null) return false;
  const actor = (payload as { actor?: unknown }).actor;
  if (typeof actor !== "object" || actor === null) return false;
  const raw = (actor as { worker_account?: unknown }).worker_account;
  return typeof raw === "object" && raw !== null;
}

export function UserSessionControl({
  publicPortalHost = false,
}: {
  publicPortalHost?: boolean;
} = {}) {
  const router = useRouter();
  const notify = useNotify();
  const isSidebarFooter = useAppShellChromePlacement() === "sidebar-footer";
  const [state, setState] = useState<SessionState>("loading");
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [partnerAccount, setPartnerAccount] = useState<SessionPartnerAccount | null>(null);
  const [workerAccount, setWorkerAccount] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/auth/session", {
          cache: "no-store", credentials: "same-origin",
        });
        if (cancelled) return;
        if (res.status === 200) {
          let payload: unknown = null;
          try {
            payload = await res.json();
          } catch {
            payload = null;
          }
          if (cancelled) return;
          const name = readDisplayName(payload);
          if (name === null) {
            setDisplayName(null);
            setPartnerAccount(null);
            setWorkerAccount(false);
            setState("unavailable");
            return;
          }
          setDisplayName(name);
          setPartnerAccount(readPartnerAccount(payload));
          setWorkerAccount(readWorkerAccount(payload));
          setState("auth");
          return;
        }
        setDisplayName(null);
        setPartnerAccount(null);
        setWorkerAccount(false);
        setState(res.status === 401 ? "anon" : "unavailable");
      } catch {
        if (cancelled) return;
        setDisplayName(null);
        setPartnerAccount(null);
        setWorkerAccount(false);
        setState("unavailable");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  async function logout() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const ok = await executeSessionLogout({ notify, router });
      if (ok) return;
      setError("Không thể đăng xuất lúc này. Vui lòng thử lại.");
    } catch {
      setError("Không thể đăng xuất lúc này. Vui lòng thử lại.");
    } finally {
      setBusy(false);
    }
  }

  if (state === "loading") {
    return (
      <span
        aria-hidden
        className={
          isSidebarFooter
            ? "inline-block h-11 w-full shrink-0 animate-pulse motion-reduce:animate-none rounded-xl bg-muted/25"
            : "inline-block h-11 w-20 shrink-0 animate-pulse motion-reduce:animate-none rounded-full bg-muted/25 sm:w-24 xl:w-28"
        }
      />
    );
  }
  if (state !== "auth" || displayName === null) {
    return <Link href="/login" className={isSidebarFooter ? cn(linkClass, "w-full justify-center rounded-xl") : linkClass}>Đăng nhập</Link>;
  }

  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        type="button"
        aria-label={"Tài khoản: " + displayName}
        title={displayName}
        className={
          isSidebarFooter
            ? "inline-flex h-11 w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-border/80 bg-surface px-3 text-[13px] font-medium text-foreground shadow-[var(--shadow-card)] transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 xl:text-sm"
            : "inline-flex h-11 min-w-0 max-w-[6.25rem] shrink-0 items-center gap-1 rounded-full border border-border/80 bg-surface px-2.5 text-xs font-medium text-foreground shadow-[var(--shadow-card)] transition-colors hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-ring/40 sm:max-w-[9.5rem] sm:gap-1.5 sm:px-3 sm:text-sm lg:max-w-[7.5rem] lg:px-2 xl:max-w-[10rem] xl:px-2.5 xl:text-[13px] 2xl:max-w-[14rem] 2xl:px-3 2xl:text-sm"
        }
      >
        <span className="min-w-0 truncate">{displayName}</span>
        <span aria-hidden className="shrink-0 text-xs text-muted">
          {isSidebarFooter ? "▴" : "▾"}
        </span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          data-bi-overlay="true"
          side={isSidebarFooter ? "top" : "bottom"}
          align={isSidebarFooter ? "start" : "end"}
          sideOffset={8}
          collisionPadding={12}
          className={
            isSidebarFooter
              ? "z-[100] w-[var(--radix-dropdown-menu-trigger-width)] min-w-52 rounded-[18px] border border-border/80 bg-surface p-1.5 shadow-[var(--shadow-card-hover)]"
              : "z-[100] min-w-48 rounded-[18px] border border-border/80 bg-surface p-1.5 shadow-[var(--shadow-card-hover)]"
          }
        >
          {partnerAccount ? (
            partnerAccount.partner_kind === "VENDOR" ? (
              <DropdownMenu.Item asChild>
                <Link href="/partner/profile" className={menuItemClass}>
                  Hồ sơ &amp; Đổi mật khẩu
                </Link>
              </DropdownMenu.Item>
            ) : (
              <>
                <DropdownMenu.Item asChild>
                  <Link href="/partner/profile" className={menuItemClass}>
                    Hồ sơ của tôi
                  </Link>
                </DropdownMenu.Item>
                <DropdownMenu.Item asChild>
                  <Link href="/partner/change-password" className={menuItemClass}>
                    Đổi mật khẩu
                  </Link>
                </DropdownMenu.Item>
              </>
            )
          ) : workerAccount ? (
            <>
              <DropdownMenu.Item asChild>
                <Link href="/worker/profile" className={menuItemClass}>
                  Hồ sơ của tôi
                </Link>
              </DropdownMenu.Item>
              <DropdownMenu.Item asChild>
                <Link href="/worker/account" className={menuItemClass}>
                  Tài khoản
                </Link>
              </DropdownMenu.Item>
            </>
          ) : !publicPortalHost ? (
            <>
              <DropdownMenu.Item asChild>
                <Link href="/profile" className={menuItemClass}>
                  Hồ sơ của tôi
                </Link>
              </DropdownMenu.Item>
              <DropdownMenu.Item asChild>
                <Link href="/dashboard/account/password" className={menuItemClass}>
                  Đổi mật khẩu
                </Link>
              </DropdownMenu.Item>
            </>
          ) : null}
          <DropdownMenu.Item
            onSelect={(event) => {
              event.preventDefault();
              void logout();
            }}
            disabled={busy}
            aria-busy={busy}
            className="flex h-11 cursor-pointer items-center rounded-xl px-3 text-sm text-foreground outline-none data-[highlighted]:bg-[var(--selected-bg)] data-[highlighted]:text-primary data-[disabled]:opacity-60"
          >
            {busy ? "Đang đăng xuất…" : "Đăng xuất"}
          </DropdownMenu.Item>
          {error ? (
            <p role="alert" className="px-3 py-2 text-xs text-destructive">{error}</p>
          ) : null}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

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

import { useNotify, type NotifyApi } from "@/components/ui/notify-provider";
import { getDefaultFormSaveUploadJobManager } from "@/lib/direct-entry/form-save-upload-job-manager";

type SessionState = "loading" | "auth" | "anon" | "unavailable";

export type SessionPartnerAccount = {
  partner_kind: "VENDOR" | "COLLABORATOR";
  must_change_password: boolean;
};

export type InitialSessionUser = {
  display_name: string;
  partner_account?: SessionPartnerAccount | null;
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
    notify.clear();
    router.replace("/login");
    router.refresh();
    return true;
  }
  return false;
}

function normalizeDisplayName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  if (name !== name.trim()) return null;
  if (name.length < 1 || name.length > 256) return null;
  return name;
}

function normalizePartnerAccount(raw: unknown): SessionPartnerAccount | null {
  if (typeof raw !== "object" || raw === null) return null;
  const partnerKind = (raw as { partner_kind?: unknown }).partner_kind;
  const mustChange = (raw as { must_change_password?: unknown }).must_change_password;
  if ((partnerKind !== "VENDOR" && partnerKind !== "COLLABORATOR") || typeof mustChange !== "boolean") {
    return null;
  }
  return { partner_kind: partnerKind, must_change_password: mustChange };
}

/**
 * Strict projection of the session payload. A missing, non-string, untrimmed or
 * out-of-range display_name fails closed (null) so a stale name is never kept.
 */
function readDisplayName(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const actor = (payload as { actor?: unknown }).actor;
  if (typeof actor !== "object" || actor === null) return null;
  return normalizeDisplayName((actor as { display_name?: unknown }).display_name);
}

function readPartnerAccount(payload: unknown): SessionPartnerAccount | null {
  if (typeof payload !== "object" || payload === null) return null;
  const actor = (payload as { actor?: unknown }).actor;
  if (typeof actor !== "object" || actor === null) return null;
  return normalizePartnerAccount((actor as { partner_account?: unknown }).partner_account);
}

export function resolveInitialSessionProjection(
  initialSession?: InitialSessionUser | null,
): {
  state: SessionState;
  displayName: string | null;
  partnerAccount: SessionPartnerAccount | null;
} {
  const displayName = normalizeDisplayName(initialSession?.display_name);
  if (displayName === null) {
    return { state: "loading", displayName: null, partnerAccount: null };
  }
  return {
    state: "auth",
    displayName,
    partnerAccount: normalizePartnerAccount(initialSession?.partner_account),
  };
}

export function UserSessionControl({
  initialSession = null,
}: {
  initialSession?: InitialSessionUser | null;
} = {}) {
  const router = useRouter();
  const notify = useNotify();
  const initialProjection = resolveInitialSessionProjection(initialSession);
  const ssrDisplayName = initialProjection.displayName;
  const [fetchedState, setState] = useState<SessionState>("loading");
  const [fetchedDisplayName, setDisplayName] = useState<string | null>(null);
  const [fetchedPartnerAccount, setPartnerAccount] = useState<SessionPartnerAccount | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const state: SessionState = ssrDisplayName !== null ? "auth" : fetchedState;
  const displayName = ssrDisplayName ?? fetchedDisplayName;
  const partnerAccount = ssrDisplayName !== null ? initialProjection.partnerAccount : fetchedPartnerAccount;

  useEffect(() => {
    if (ssrDisplayName !== null) {
      return;
    }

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
            setState("unavailable");
            return;
          }
          setDisplayName(name);
          setPartnerAccount(readPartnerAccount(payload));
          setState("auth");
          return;
        }
        setDisplayName(null);
        setPartnerAccount(null);
        setState(res.status === 401 ? "anon" : "unavailable");
      } catch {
        if (cancelled) return;
        setDisplayName(null);
        setPartnerAccount(null);
        setState("unavailable");
      }
    })();
    return () => { cancelled = true; };
  }, [ssrDisplayName]);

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
    return <span aria-hidden className="inline-block h-11 w-28 animate-pulse motion-reduce:animate-none rounded-full bg-muted/25" />;
  }
  if (state !== "auth" || displayName === null) {
    return <Link href="/login" className={linkClass}>Đăng nhập</Link>;
  }

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={"Tài khoản: " + displayName}
        title={displayName}
        className="inline-flex h-11 min-w-0 max-w-[12rem] items-center gap-1.5 rounded-full border border-border/80 bg-surface px-3.5 text-sm font-medium text-foreground shadow-[var(--shadow-card)] transition-colors hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-ring/40 sm:max-w-none"
      >
        <span className="min-w-0 truncate">{displayName}</span>
        <span aria-hidden className="shrink-0 text-xs text-muted">▾</span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          className="z-50 min-w-48 rounded-[18px] border border-border/80 bg-surface p-1.5 shadow-[var(--shadow-card-hover)]"
        >
          {partnerAccount ? (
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
          ) : (
            <DropdownMenu.Item asChild>
              <Link href="/dashboard/account/password" className={menuItemClass}>
                Đổi mật khẩu
              </Link>
            </DropdownMenu.Item>
          )}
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

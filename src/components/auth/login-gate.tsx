"use client";

/**
 * P3-W03-S01B - Bootstrap session khi mo /login. Goi GET /api/auth/session DUNG MOT lan.
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import {
  authUiErrorMessage,
  resolvePostLoginDestination,
  resolveSafeAuthDestination,
  type PostLoginActorInput,
} from "@/lib/auth/auth-ui";
import { LoginForm, type LoginMode } from "./login-form";

export function LoginGate({
  allowedModes,
  workerPortalEnabled = false,
  workerAttendanceEnabled = false,
  publicPortalHost = false,
}: {
  allowedModes?: ReadonlyArray<LoginMode>;
  workerPortalEnabled?: boolean;
  workerAttendanceEnabled?: boolean;
  publicPortalHost?: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawNext = searchParams.get("next");
  const safeAuthDestination = resolveSafeAuthDestination(searchParams.get("next"));
  const fallbackDestination = publicPortalHost
    ? (allowedModes?.includes("worker") ? "/worker/profile" : "/partner")
    : safeAuthDestination;
  const [state, setState] = useState<"loading" | "form" | "unavailable" | "error">("loading");
  const [unavailableCode, setUnavailableCode] = useState<"ACCOUNT_NOT_AVAILABLE" | "ACCOUNT_PENDING_ACTIVATION">("ACCOUNT_NOT_AVAILABLE");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);

  const check = useCallback(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/auth/session", {
          cache: "no-store", credentials: "same-origin",
        });
        if (res.status === 200) {
          let payload: unknown = null;
          try {
            payload = await res.json();
          } catch {
            payload = null;
          }
          if (cancelled) return;
          const destination = payload
            ? resolvePostLoginDestination(payload as PostLoginActorInput, rawNext, {
                workerAttendanceEnabled,
              })
            : fallbackDestination;
          if (
            publicPortalHost &&
            (destination === "/dashboard" || destination.startsWith("/direct-entry"))
          ) {
            setUnavailableCode("ACCOUNT_NOT_AVAILABLE");
            setState("unavailable");
            return;
          }
          router.replace(destination);
          return;
        }
        if (cancelled) return;
        if (res.status === 401) { setState("form"); return; }
        if (res.status === 403) {
          let code = "ACCOUNT_NOT_AVAILABLE";
          try {
            const payload: unknown = await res.json();
            if (payload && typeof payload === "object" && "code" in payload &&
                typeof (payload as { code: unknown }).code === "string") {
              code = (payload as { code: string }).code;
            }
          } catch { /* ignore */ }
          if (cancelled) return;
          setUnavailableCode(
            code === "ACCOUNT_PENDING_ACTIVATION"
              ? "ACCOUNT_PENDING_ACTIVATION"
              : "ACCOUNT_NOT_AVAILABLE",
          );
          setState("unavailable");
          return;
        }
        setState("error");
      } catch {
        if (!cancelled) setState("error");
      }
    })();
    return () => { cancelled = true; };
  }, [fallbackDestination, publicPortalHost, rawNext, router, workerAttendanceEnabled]);

  useEffect(() => { return check(); }, [check, attempt]);

  if (state === "loading") {
    return <p aria-live="polite" className="text-sm text-muted">Đang kiểm tra phiên đăng nhập…</p>;
  }
  async function logout() {
    if (busy) return;
    setBusy(true);
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
    } catch {
      // 204 khong can phan hoi; noi dung session da bi server xoa khi tra ACCOUNT_NOT_AVAILABLE.
    } finally {
      setBusy(false);
      setState("loading");
      setAttempt((value) => value + 1);
      router.replace("/login");
      router.refresh();
    }
  }

  if (state === "unavailable") {
    return (
      <div role="alert" className="flex flex-col gap-3 rounded-md border border-status-danger-border bg-status-danger-bg px-3 py-2 text-sm text-status-danger-text">
        <p>{authUiErrorMessage(unavailableCode)}</p>
        <button type="button" onClick={() => void logout()} disabled={busy} aria-busy={busy}
          className="min-h-11 h-11 rounded-md border border-border bg-surface px-3 text-sm text-foreground">Đăng xuất</button>
      </div>
    );
  }
  if (state === "error") {
    return (
      <div role="alert" className="flex flex-col gap-3 rounded-md border border-status-danger-border bg-status-danger-bg px-3 py-2 text-sm text-status-danger-text">
        <p>{authUiErrorMessage("AUTH_UNAVAILABLE")}</p>
        <button type="button" onClick={() => {
          setState("loading");
          setAttempt((value) => value + 1);
        }}
          className="min-h-11 h-11 rounded-md border border-border bg-surface px-3 text-sm text-foreground">Thử lại</button>
      </div>
    );
  }
  return (
    <LoginForm
      destination={fallbackDestination}
      rawNext={rawNext}
      allowedModes={allowedModes}
      workerPortalEnabled={workerPortalEnabled}
      workerAttendanceEnabled={workerAttendanceEnabled}
    />
  );
}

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

const BI_MAINTENANCE_ADMIN_PATH = "/admin/settings/maintenance";

export function LoginGate({
  allowedModes,
  workerPortalEnabled = false,
  workerAttendanceEnabled = false,
  publicPortalHost = false,
  biMaintenanceActive = false,
  biMaintenanceMessage = null,
}: {
  allowedModes?: ReadonlyArray<LoginMode>;
  workerPortalEnabled?: boolean;
  workerAttendanceEnabled?: boolean;
  publicPortalHost?: boolean;
  biMaintenanceActive?: boolean;
  biMaintenanceMessage?: string | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawNext = searchParams.get("next");
  const safeAuthDestination = resolveSafeAuthDestination(searchParams.get("next"));
  const resolvedBiDestination =
    biMaintenanceActive && safeAuthDestination !== BI_MAINTENANCE_ADMIN_PATH
      ? BI_MAINTENANCE_ADMIN_PATH
      : safeAuthDestination;
  const fallbackDestination = publicPortalHost
    ? (allowedModes?.includes("worker") ? "/worker/profile" : "/partner")
    : resolvedBiDestination;
  const [state, setState] = useState<
    "loading" | "form" | "unavailable" | "maintenance" | "error"
  >("loading");
  const [unavailableCode, setUnavailableCode] = useState<
    "ACCOUNT_NOT_AVAILABLE" | "ACCOUNT_PENDING_ACTIVATION"
  >("ACCOUNT_NOT_AVAILABLE");
  const [maintenanceAlertText, setMaintenanceAlertText] = useState<string>(
    biMaintenanceMessage ?? authUiErrorMessage("MAINTENANCE_MODE"),
  );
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
          const rawDestination = payload
            ? resolvePostLoginDestination(payload as PostLoginActorInput, rawNext, {
                workerAttendanceEnabled,
              })
            : fallbackDestination;
          const destination =
            !publicPortalHost &&
            biMaintenanceActive &&
            rawDestination !== BI_MAINTENANCE_ADMIN_PATH
              ? BI_MAINTENANCE_ADMIN_PATH
              : rawDestination;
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
        if (res.status === 503) {
          let code = "";
          let message: string | null = null;
          try {
            const payload: unknown = await res.json();
            if (payload && typeof payload === "object") {
              if ("code" in payload && typeof (payload as { code: unknown }).code === "string") {
                code = (payload as { code: string }).code;
              }
              if ("message" in payload && typeof (payload as { message: unknown }).message === "string") {
                const trimmed = (payload as { message: string }).message.trim();
                if (trimmed) message = trimmed;
              }
            }
          } catch { /* ignore */ }
          if (cancelled) return;
          if (code === "MAINTENANCE_MODE") {
            setMaintenanceAlertText(
              message ?? biMaintenanceMessage ?? authUiErrorMessage("MAINTENANCE_MODE"),
            );
            setState("maintenance");
            return;
          }
        }
        setState("error");
      } catch {
        if (!cancelled) setState("error");
      }
    })();
    return () => { cancelled = true; };
  }, [
    biMaintenanceActive,
    biMaintenanceMessage,
    fallbackDestination,
    publicPortalHost,
    rawNext,
    router,
    workerAttendanceEnabled,
  ]);

  useEffect(() => { return check(); }, [check, attempt]);

  if (state === "loading") {
    return <p aria-live="polite" className="xmas-gate-status">Đang kiểm tra phiên đăng nhập…</p>;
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
      const preservedNext =
        !publicPortalHost && rawNext !== null && safeAuthDestination !== "/dashboard"
          ? `/login?next=${encodeURIComponent(safeAuthDestination)}`
          : "/login";
      router.replace(preservedNext);
      router.refresh();
    }
  }

  if (state === "unavailable") {
    return (
      <div role="alert" className="xmas-gate-alert">
        <p>{authUiErrorMessage(unavailableCode)}</p>
        <button type="button" onClick={() => void logout()} disabled={busy} aria-busy={busy}
          className="xmas-gate-btn">Đăng xuất</button>
      </div>
    );
  }
  if (state === "maintenance") {
    return (
      <div role="alert" className="xmas-gate-alert">
        <p className="font-semibold">Hệ thống đang bảo trì</p>
        <p>{maintenanceAlertText}</p>
        {!publicPortalHost && (
          <button
            type="button"
            onClick={() => void logout()}
            disabled={busy}
            aria-busy={busy}
            className="xmas-gate-btn"
          >
            Đăng xuất để đăng nhập Quản trị
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setState("loading");
            setAttempt((value) => value + 1);
          }}
          className="xmas-gate-btn"
        >
          Thử lại
        </button>
      </div>
    );
  }
  if (state === "error") {
    return (
      <div role="alert" className="xmas-gate-alert">
        <p>{authUiErrorMessage("AUTH_UNAVAILABLE")}</p>
        <button type="button" onClick={() => {
          setState("loading");
          setAttempt((value) => value + 1);
        }}
          className="xmas-gate-btn">Thử lại</button>
      </div>
    );
  }
  return (
    <>
      {biMaintenanceActive && !publicPortalHost && (
        <div role="status" className="xmas-info-notice mb-3">
          <p className="font-semibold">Web BI đang bật chế độ bảo trì</p>
          {biMaintenanceMessage && <p>{biMaintenanceMessage}</p>}
          <p>Chỉ Full Admin có thể đăng nhập để quản lý cài đặt bảo trì.</p>
        </div>
      )}
      <LoginForm
        destination={fallbackDestination}
        rawNext={rawNext}
        allowedModes={allowedModes}
        workerPortalEnabled={workerPortalEnabled}
        workerAttendanceEnabled={workerAttendanceEnabled}
        biMaintenanceActive={biMaintenanceActive && !publicPortalHost}
      />
    </>
  );
}

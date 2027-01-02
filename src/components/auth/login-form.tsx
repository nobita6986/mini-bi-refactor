"use client";

/**
 * P3-W03-S01B - Form dang nhap nho (client). Dung native form; khong dependency auth/state.
 */
import { useState } from "react";
import Image from "next/image";
import { Eye, EyeOff } from "lucide-react";
import { useRouter } from "next/navigation";

import { useOrgBranding } from "@/lib/appearance/branding-context";
import { DEFAULT_BI_SHORT_NAME } from "@/lib/appearance/contract";
import {
  authUiErrorMessage,
  authUiLoginErrorMessage,
  resolvePostLoginDestination,
  type PostLoginActorInput,
} from "@/lib/auth/auth-ui";
import {
  normalizeWorkerLoginCccd,
  normalizeWorkerLoginPhone,
} from "@/lib/worker-portal/ui-helpers";
import { WorkerRegisterForm } from "./worker-register-form";

export type LoginMode = "hrp" | "partner" | "worker";

const LOGIN_MODE_LABELS: Readonly<Record<LoginMode, string>> = {
  hrp: DEFAULT_BI_SHORT_NAME,
  partner: "Vendor/CTV",
  worker: "NLĐ",
};

export function resolveInitialLoginMode(
  allowedModes: ReadonlyArray<LoginMode>,
  rawNext?: string | null,
): LoginMode {
  if (typeof rawNext === "string") {
    if (rawNext.startsWith("/partner") && allowedModes.includes("partner")) {
      return "partner";
    }
    if (rawNext.startsWith("/worker") && allowedModes.includes("worker")) {
      return "worker";
    }
  }
  return allowedModes[0] ?? "hrp";
}

export function LoginForm({
  destination,
  rawNext,
  allowedModes,
  workerPortalEnabled = false,
  workerAttendanceEnabled = false,
  workerOnly = false,
  biMaintenanceActive = false,
  onError,
}: {
  destination: string;
  rawNext?: string | null;
  allowedModes?: ReadonlyArray<LoginMode>;
  workerPortalEnabled?: boolean;
  workerAttendanceEnabled?: boolean;
  workerOnly?: boolean;
  biMaintenanceActive?: boolean;
  onError?: () => void;
}) {
  void workerPortalEnabled;
  const effectiveModes: readonly LoginMode[] = workerOnly
    ? ["worker"]
    : allowedModes && allowedModes.length > 0
      ? allowedModes
      : ["hrp", "partner"];
  const router = useRouter();
  const { shortName } = useOrgBranding();
  const [loginMode, setLoginMode] = useState<LoginMode>(() =>
    resolveInitialLoginMode(effectiveModes, rawNext),
  );
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [registerOpen, setRegisterOpen] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setRegisterOpen(false);
    try {
      const trimmedIdentifier = identifier.trim();
      const submittedIdentifier =
        loginMode === "worker"
          ? normalizeWorkerLoginPhone(trimmedIdentifier) ??
            (/^[0-9\s]+$/.test(trimmedIdentifier)
              ? normalizeWorkerLoginCccd(trimmedIdentifier) ?? trimmedIdentifier
              : trimmedIdentifier.toLowerCase())
          : trimmedIdentifier;
      const response = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: submittedIdentifier,
          password,
          login_mode: loginMode,
        }),
      });
      if (response.ok) {
        let payload: unknown = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        const target = payload
          ? resolvePostLoginDestination(
              payload as PostLoginActorInput,
              rawNext !== undefined ? rawNext : destination,
              { workerAttendanceEnabled, biMaintenanceActive },
            )
          : destination;
        router.replace(target);
        router.refresh();
        return;
      }
      let code = "AUTH_UNAVAILABLE";
      let serverMessage: string | null = null;
      try {
        const payload: unknown = await response.json();
        if (payload && typeof payload === "object") {
          if ("code" in payload && typeof (payload as { code: unknown }).code === "string") {
            code = (payload as { code: string }).code;
          }
          if ("message" in payload && typeof (payload as { message: unknown }).message === "string") {
            const trimmed = (payload as { message: string }).message.trim();
            if (trimmed) serverMessage = trimmed;
          }
        }
      } catch { /* ignore */ }
      setPassword("");
      setError(
        code === "MAINTENANCE_MODE" && serverMessage
          ? serverMessage
          : authUiLoginErrorMessage(code, loginMode),
      );
      onError?.();
    } catch {
      setPassword("");
      setError(authUiErrorMessage("AUTH_UNAVAILABLE"));
      onError?.();
    } finally {
      setBusy(false);
    }
  }

  const identifierLabel =
    loginMode === "worker"
      ? "CCCD, SĐT, mã NLĐ hoặc username"
      : loginMode === "partner"
        ? "Mã Vendor/CTV"
        : "Mã đăng nhập hoặc Email";

  if (loginMode === "worker" && registerOpen) {
    return (
      <WorkerRegisterForm
        onBackToLogin={() => {
          setRegisterOpen(false);
          setError(null);
        }}
        onError={onError}
      />
    );
  }

  return (
    <form method="post" onSubmit={submit} className="xmas-form" noValidate={effectiveModes.length > 1}>
      {effectiveModes.length > 1 && (
        <div
          role="group"
          aria-label="Chọn loại tài khoản đăng nhập"
          className={`grid ${effectiveModes.length === 2 ? "grid-cols-2" : "grid-cols-3"} xmas-mode-switch`}
        >
          {effectiveModes.map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={loginMode === mode}
              disabled={busy}
              onClick={() => {
                if (busy || loginMode === mode) return;
                setLoginMode(mode);
                setError(null);
                setRegisterOpen(false);
              }}
              className="xmas-mode-tab"
            >
              {mode === "hrp" ? shortName : LOGIN_MODE_LABELS[mode]}
            </button>
          ))}
        </div>
      )}
      <div className="xmas-field">
        <label htmlFor="login-email">{identifierLabel}</label>
        <div className="xmas-input-wrap">
          <Image
            unoptimized
            src="/skins/christmas-2006/input-postcard.svg"
            alt=""
            width={24}
            height={24}
            aria-hidden="true"
            className="xmas-input-icon"
          />
          <input
            id="login-email"
            name="email"
            type="text"
            autoComplete="username"
            inputMode="text"
            placeholder={
              loginMode === "worker"
                ? "CCCD, SĐT, mã NLĐ hoặc username"
                : undefined
            }
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="next"
            required
            value={identifier}
            aria-invalid={error ? "true" : "false"}
            aria-describedby={error ? "login-error" : undefined}
            onChange={(event) => setIdentifier(event.target.value)}
          />
        </div>
      </div>
      <div className="xmas-field">
        <label htmlFor="login-password">Mật khẩu</label>
        <div className="xmas-input-wrap">
          <Image
            unoptimized
            src="/skins/christmas-2006/input-sleigh-bell.svg"
            alt=""
            width={24}
            height={24}
            aria-hidden="true"
            className="xmas-input-icon"
          />
          <input
            id="login-password"
            name="password"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            spellCheck={false}
            enterKeyHint="done"
            required
            value={password}
            aria-invalid={error ? "true" : "false"}
            aria-describedby={error ? "login-error" : undefined}
            onChange={(event) => setPassword(event.target.value)}
          />
          <button
            type="button"
            aria-pressed={showPassword}
            onClick={() => setShowPassword((value) => !value)}
            aria-label={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
            className="xmas-password-toggle"
          >
            {showPassword ? <EyeOff aria-hidden className="h-5 w-5" /> : <Eye aria-hidden className="h-5 w-5" />}
          </button>
        </div>
      </div>
      <div className="xmas-login-options">
        <button
          type="button"
          disabled
          title="Tính năng đang phát triển"
          aria-label="Quên mật khẩu (tính năng chưa khả dụng)"
          className="xmas-forgot-btn"
        >
          <span>Quên mật khẩu?</span>
          <span className="xmas-forgot-tag">Sắp ra mắt</span>
        </button>
      </div>
      {error && (
        <p id="login-error" role="alert" aria-live="polite" className="xmas-alert-error">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={busy}
        aria-busy={busy}
        className="xmas-submit"
      >
        {busy ? "Đang đăng nhập…" : "Đăng nhập"}
      </button>
      {loginMode === "worker" && (
        <div className="xmas-account-switch">
          <span>Chưa có tài khoản?</span>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setError(null);
              setRegisterOpen(true);
            }}
            aria-expanded={registerOpen}
            className="xmas-register-btn"
          >
            Đăng ký
          </button>
        </div>
      )}
    </form>
  );
}

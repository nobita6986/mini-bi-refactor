"use client";

import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { useRouter } from "next/navigation";

import { authUiErrorMessage } from "@/lib/auth/auth-ui";
import {
  normalizeWorkerLoginCccd,
  normalizeWorkerLoginPhone,
  validateWorkerUsernameClient,
} from "@/lib/worker-portal/ui-helpers";

const REGISTER_SUCCESS_DESTINATION = "/worker/referrals?welcome=1";

export function WorkerRegisterForm({
  onBackToLogin,
  onError,
}: {
  onBackToLogin: () => void;
  onError?: () => void;
}) {
  const router = useRouter();
  const [displayName, setDisplayName] = useState("");
  const [phone, setPhone] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [cccd, setCccd] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError(null);

    const normalizedName = displayName.trim().replace(/\s{2,}/g, " ");
    if (normalizedName.length < 2 || normalizedName.length > 120) {
      setError(authUiErrorMessage("WORKER_DISPLAY_NAME_INVALID"));
      return;
    }

    const normalizedPhone = normalizeWorkerLoginPhone(phone);
    if (!normalizedPhone) {
      setError(authUiErrorMessage("WORKER_PHONE_INVALID"));
      return;
    }

    const usernameTrimmed = username.trim();
    if (!usernameTrimmed) {
      setError(authUiErrorMessage("WORKER_USERNAME_INVALID"));
      return;
    }
    const usernameCheck = validateWorkerUsernameClient(usernameTrimmed);
    if (!usernameCheck.ok || !usernameCheck.normalized) {
      setError(usernameCheck.ok ? authUiErrorMessage("WORKER_USERNAME_INVALID") : usernameCheck.message);
      return;
    }

    if (password.length < 8) {
      setError(authUiErrorMessage("WORKER_PASSWORD_WEAK"));
      return;
    }
    if (password !== confirmPassword) {
      setError("Mật khẩu nhập lại không khớp.");
      return;
    }

    const cccdTrimmed = cccd.trim();
    let normalizedCccd: string | undefined;
    if (cccdTrimmed !== "") {
      const checkedCccd = normalizeWorkerLoginCccd(cccdTrimmed);
      if (!checkedCccd || checkedCccd === "000000000000") {
        setError(authUiErrorMessage("WORKER_CCCD_INVALID"));
        return;
      }
      normalizedCccd = checkedCccd;
    }

    setBusy(true);
    try {
      const payload: Record<string, string> = {
        display_name: normalizedName,
        phone: normalizedPhone,
        username: usernameCheck.normalized,
        password,
      };
      if (normalizedCccd) {
        payload.cccd = normalizedCccd;
      }

      const response = await fetch("/api/public/worker-register", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (response.status === 201 || response.ok) {
        router.replace(REGISTER_SUCCESS_DESTINATION);
        router.refresh();
        return;
      }

      let code = "REGISTRATION_UNAVAILABLE";
      let serverMessage: string | null = null;
      try {
        const body: unknown = await response.json();
        if (body && typeof body === "object") {
          if ("code" in body && typeof (body as { code: unknown }).code === "string") {
            code = (body as { code: string }).code;
          }
          if ("message" in body && typeof (body as { message: unknown }).message === "string") {
            const trimmed = (body as { message: string }).message.trim();
            if (trimmed) serverMessage = trimmed;
          }
        }
      } catch {
        // ignore JSON parse failure
      }

      setPassword("");
      setConfirmPassword("");
      setError(serverMessage ?? authUiErrorMessage(code));
      onError?.();
    } catch {
      setPassword("");
      setConfirmPassword("");
      setError(authUiErrorMessage("REGISTRATION_UNAVAILABLE"));
      onError?.();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      method="post"
      onSubmit={submit}
      className="xmas-form xmas-register-form"
      data-testid="worker-register-form"
      noValidate
    >
      <div className="xmas-field">
        <label htmlFor="register-display-name">
          Họ và tên <span aria-hidden="true">*</span>
        </label>
        <div className="xmas-input-wrap">
          <input
            id="register-display-name"
            name="display_name"
            type="text"
            autoComplete="name"
            placeholder="Ví dụ: Nguyễn Văn An"
            maxLength={120}
            required
            disabled={busy}
            value={displayName}
            onChange={(event) => {
              setDisplayName(event.target.value);
              if (error) setError(null);
            }}
          />
        </div>
      </div>

      <div className="xmas-field">
        <label htmlFor="register-phone">
          Số điện thoại <span aria-hidden="true">*</span>
        </label>
        <div className="xmas-input-wrap">
          <input
            id="register-phone"
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="10 số, VD: 0912345678"
            maxLength={20}
            required
            disabled={busy}
            value={phone}
            onChange={(event) => {
              setPhone(event.target.value);
              if (error) setError(null);
            }}
          />
        </div>
      </div>

      <div className="xmas-field">
        <label htmlFor="register-username">
          Username <span aria-hidden="true">*</span>
        </label>
        <div className="xmas-input-wrap">
          <input
            id="register-username"
            name="username"
            type="text"
            autoComplete="username"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="Chữ thường, số, . _ -"
            maxLength={32}
            required
            disabled={busy}
            value={username}
            onChange={(event) => {
              setUsername(event.target.value);
              if (error) setError(null);
            }}
          />
        </div>
      </div>

      <div className="xmas-register-row">
        <div className="xmas-field">
          <label htmlFor="register-password">
            Mật khẩu <span aria-hidden="true">*</span>
          </label>
          <div className="xmas-input-wrap">
            <input
              id="register-password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              spellCheck={false}
              placeholder="Tối thiểu 8 ký tự"
              required
              disabled={busy}
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                if (error) setError(null);
              }}
            />
            <button
              type="button"
              aria-pressed={showPassword}
              onClick={() => setShowPassword((value) => !value)}
              aria-label={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
              className="xmas-password-toggle"
            >
              {showPassword ? <EyeOff aria-hidden className="h-4 w-4" /> : <Eye aria-hidden className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div className="xmas-field">
          <label htmlFor="register-password-confirm">
            Nhập lại mật khẩu <span aria-hidden="true">*</span>
          </label>
          <div className="xmas-input-wrap">
            <input
              id="register-password-confirm"
              name="confirm_password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              spellCheck={false}
              placeholder="Nhập lại mật khẩu"
              required
              disabled={busy}
              value={confirmPassword}
              onChange={(event) => {
                setConfirmPassword(event.target.value);
                if (error) setError(null);
              }}
            />
          </div>
        </div>
      </div>

      <div className="xmas-field">
        <label htmlFor="register-cccd">Số CCCD 12 số (tùy chọn)</label>
        <div className="xmas-input-wrap">
          <input
            id="register-cccd"
            name="cccd"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="Không bắt buộc — có thể bổ sung sau"
            maxLength={16}
            disabled={busy}
            value={cccd}
            onChange={(event) => {
              setCccd(event.target.value);
              if (error) setError(null);
            }}
          />
        </div>
      </div>

      {error && (
        <p id="register-error" role="alert" aria-live="polite" className="xmas-alert-error">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={busy}
        aria-busy={busy}
        data-testid="worker-register-submit"
        className="xmas-submit"
      >
        {busy ? "Đang tạo tài khoản…" : "Đăng ký"}
      </button>

      <p className="xmas-privacy-notice" data-testid="worker-register-privacy-notice">
        Bằng việc bấm Đăng ký, bạn đồng ý với{" "}
        <a href="/chinh-sach-bao-mat" className="xmas-privacy-link">
          Chính sách bảo mật
        </a>
        .
      </p>

      <div className="xmas-account-switch">
        <span>Đã có tài khoản?</span>
        <button
          type="button"
          disabled={busy}
          onClick={onBackToLogin}
          className="xmas-register-btn"
        >
          Đăng nhập
        </button>
      </div>
    </form>
  );
}

"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { Check, Eye, EyeOff } from "lucide-react";

import { authUiErrorMessage } from "@/lib/auth/auth-ui";

type ActivateSuccess = {
  partner_kind: "VENDOR" | "COLLABORATOR";
  partner_code: string;
};

const ACTIVATE_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  PARTNER_ACTIVATION_IN_PROGRESS:
    "Đang có yêu cầu kích hoạt khác xử lý cho tài khoản này. Vui lòng chờ giây lát rồi thử lại.",
  PARTNER_ACTIVATION_INDETERMINATE:
    "Chưa xác nhận được kết quả lưu mật khẩu trên hệ thống xác thực. Tài khoản vẫn được khóa an toàn để bạn thử lại.",
  PARTNER_PASSWORD_INVALID:
    "Mật khẩu mới chưa đạt yêu cầu hoặc trùng mật khẩu mặc định.",
});

function mapActivateError(code: string): string {
  return ACTIVATE_ERROR_MESSAGES[code] ?? authUiErrorMessage(code);
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function validateNewPassword(value: string): string | null {
  if (value.length === 0) return "Vui lòng nhập mật khẩu mới.";
  if (value.length < 8) return "Mật khẩu mới cần tối thiểu 8 ký tự.";
  if (utf8ByteLength(value) > 1024) return "Mật khẩu mới không được vượt quá 1024 byte.";
  if (value.trim().toLowerCase() === "hrp@123") {
    return "Không được sử dụng mật khẩu khởi tạo mặc định. Vui lòng chọn mật khẩu cá nhân khác.";
  }
  return null;
}

function validateConfirmPassword(password: string, confirm: string): string | null {
  if (confirm.length === 0) return "Vui lòng xác nhận mật khẩu mới.";
  if (confirm !== password) return "Mật khẩu xác nhận không khớp.";
  return null;
}

function buildDescribedBy(...ids: Array<string | null | undefined | false>): string | undefined {
  const joined = ids.filter((id): id is string => Boolean(id)).join(" ");
  return joined.length > 0 ? joined : undefined;
}

export function PartnerActivateForm() {
  const [code, setCode] = useState("");
  const [activationCode, setActivationCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [codeTouched, setCodeTouched] = useState(false);
  const [tokenTouched, setTokenTouched] = useState(false);
  const [newPasswordTouched, setNewPasswordTouched] = useState(false);
  const [confirmPasswordTouched, setConfirmPasswordTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activated, setActivated] = useState<ActivateSuccess | null>(null);

  const trimmedCode = code.trim();
  const trimmedToken = activationCode.trim();

  const codeError =
    codeTouched && trimmedCode.length === 0 ? "Vui lòng nhập mã Vendor hoặc CTV." : null;
  const tokenError =
    tokenTouched && trimmedToken.length < 8 ? "Mã kích hoạt cần tối thiểu 8 ký tự." : null;
  const newPasswordError = newPasswordTouched ? validateNewPassword(newPassword) : null;
  const confirmPasswordError = confirmPasswordTouched
    ? validateConfirmPassword(newPassword, confirmPassword)
    : null;

  function clearPasswords() {
    setNewPassword("");
    setConfirmPassword("");
    setShowNewPassword(false);
    setShowConfirmPassword(false);
    setNewPasswordTouched(false);
    setConfirmPasswordTouched(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setCodeTouched(true);
    setTokenTouched(true);
    setNewPasswordTouched(true);
    setConfirmPasswordTouched(true);
    setError(null);

    const passwordErr = validateNewPassword(newPassword);
    const confirmErr = validateConfirmPassword(newPassword, confirmPassword);
    if (trimmedCode.length === 0 || trimmedToken.length < 8 || passwordErr || confirmErr) {
      setError(
        passwordErr ??
          confirmErr ??
          "Vui lòng nhập đầy đủ mã đối tác, mã kích hoạt (tối thiểu 8 ký tự) và mật khẩu mới hợp lệ.",
      );
      return;
    }

    setBusy(true);
    try {
      const response = await fetch("/api/auth/activate-partner", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          code: trimmedCode,
          activation_code: trimmedToken,
          new_password: newPassword,
          confirm_password: confirmPassword,
        }),
      });
      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (
        response.ok &&
        payload &&
        typeof payload === "object" &&
        "ok" in payload &&
        (payload as { ok: unknown }).ok === true
      ) {
        const record = payload as {
          partner_kind?: unknown;
          partner_code?: unknown;
        };
        setActivated({
          partner_kind: record.partner_kind === "VENDOR" ? "VENDOR" : "COLLABORATOR",
          partner_code: typeof record.partner_code === "string" ? record.partner_code : trimmedCode,
        });
        setActivationCode("");
        clearPasswords();
        return;
      }

      let errorCode = "PARTNER_ACTIVATION_INVALID";
      if (
        payload &&
        typeof payload === "object" &&
        "code" in payload &&
        typeof (payload as { code: unknown }).code === "string"
      ) {
        errorCode = (payload as { code: string }).code;
      }
      clearPasswords();
      setError(mapActivateError(errorCode));
    } catch {
      clearPasswords();
      setError(authUiErrorMessage("AUTH_UNAVAILABLE"));
    } finally {
      setBusy(false);
    }
  }

  if (activated) {
    return (
      <div className="space-y-4">
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-status-success-border bg-status-success-bg px-4 py-3 text-sm text-status-success-text"
        >
          <p className="flex items-center gap-2 font-semibold">
            <Check aria-hidden className="h-4 w-4 shrink-0" />
            Kích hoạt tài khoản thành công
          </p>
          <p className="mt-1">
            Tài khoản{" "}
            <strong>
              {activated.partner_kind === "VENDOR" ? "Nhà cung cấp" : "Cộng tác viên"}
            </strong>{" "}
            (<span className="font-mono">{activated.partner_code}</span>) đã được kích hoạt với mật khẩu cá nhân bạn vừa thiết lập và sẵn sàng đăng nhập.
          </p>
        </div>

        <Link
          href="/login"
          className="inline-flex min-h-11 h-11 w-full items-center justify-center rounded-lg bg-primary px-4 text-sm font-semibold text-on-primary shadow-2xs transition-colors hover:bg-[var(--primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          Đăng nhập ngay
        </Link>
      </div>
    );
  }

  const inputBaseClass =
    "min-h-11 h-11 rounded-lg border border-border bg-surface-muted px-3.5 text-base sm:text-sm text-foreground outline-none transition-colors focus:border-primary focus:bg-surface focus-visible:ring-2 focus-visible:ring-ring/40 user-invalid:border-rose-600 user-invalid:bg-rose-50/40";

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="flex flex-col gap-1.5">
        <label
          htmlFor="activate-partner-code"
          className="text-xs font-medium uppercase tracking-wider text-muted"
        >
          Mã Vendor/CTV
        </label>
        <input
          id="activate-partner-code"
          name="code"
          type="text"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="next"
          required
          value={code}
          aria-invalid={codeError || Boolean(error) ? "true" : "false"}
          aria-describedby={buildDescribedBy(
            codeError && "activate-code-error",
            error && "activate-error",
          )}
          onBlur={() => setCodeTouched(true)}
          onChange={(event) => {
            setCode(event.target.value);
            if (error) setError(null);
          }}
          className={`${inputBaseClass}${codeError ? " border-rose-600 bg-rose-50/40" : ""}`}
        />
        {codeError ? (
          <p id="activate-code-error" className="text-xs text-status-danger-text">
            {codeError}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <label
          htmlFor="activate-partner-token"
          className="text-xs font-medium uppercase tracking-wider text-muted"
        >
          Mã kích hoạt một lần
        </label>
        <p id="activate-token-hint" className="text-xs text-muted">
          Nhập chính xác mã kích hoạt một lần được quản trị viên cung cấp.
        </p>
        <input
          id="activate-partner-token"
          name="activation_code"
          type="text"
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="next"
          minLength={8}
          required
          value={activationCode}
          aria-invalid={tokenError || Boolean(error) ? "true" : "false"}
          aria-describedby={buildDescribedBy(
            "activate-token-hint",
            tokenError && "activate-token-error",
            error && "activate-error",
          )}
          onBlur={() => setTokenTouched(true)}
          onChange={(event) => {
            setActivationCode(event.target.value);
            if (error) setError(null);
          }}
          className={`${inputBaseClass} font-mono${tokenError ? " border-rose-600 bg-rose-50/40" : ""}`}
        />
        {tokenError ? (
          <p id="activate-token-error" className="text-xs text-status-danger-text">
            {tokenError}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <label
          htmlFor="activate-new-password"
          className="text-xs font-medium uppercase tracking-wider text-muted"
        >
          Mật khẩu mới
        </label>
        <p id="activate-new-password-hint" className="text-xs text-muted">
          Tối thiểu 8 ký tự và khác mật khẩu khởi tạo mặc định.
        </p>
        <div className="relative">
          <input
            id="activate-new-password"
            name="new_password"
            type={showNewPassword ? "text" : "password"}
            autoComplete="new-password"
            spellCheck={false}
            enterKeyHint="next"
            minLength={8}
            required
            value={newPassword}
            aria-invalid={newPasswordError || Boolean(error) ? "true" : "false"}
            aria-describedby={buildDescribedBy(
              "activate-new-password-hint",
              newPasswordError && "activate-new-password-error",
              error && "activate-error",
            )}
            onBlur={() => setNewPasswordTouched(true)}
            onChange={(event) => {
              setNewPassword(event.target.value);
              if (error) setError(null);
            }}
            className={`${inputBaseClass} w-full pr-11${newPasswordError ? " border-rose-600 bg-rose-50/40" : ""}`}
          />
          <button
            type="button"
            onClick={() => setShowNewPassword((value) => !value)}
            aria-label={showNewPassword ? "Ẩn mật khẩu mới" : "Hiện mật khẩu mới"}
            className="absolute right-0 top-0 flex min-h-11 min-w-11 h-11 w-11 items-center justify-center rounded-lg text-muted hover:text-[var(--navy)] focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            {showNewPassword ? (
              <EyeOff aria-hidden className="h-5 w-5" />
            ) : (
              <Eye aria-hidden className="h-5 w-5" />
            )}
          </button>
        </div>
        {newPasswordError ? (
          <p id="activate-new-password-error" className="text-xs text-status-danger-text">
            {newPasswordError}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <label
          htmlFor="activate-confirm-password"
          className="text-xs font-medium uppercase tracking-wider text-muted"
        >
          Xác nhận mật khẩu mới
        </label>
        <div className="relative">
          <input
            id="activate-confirm-password"
            name="confirm_password"
            type={showConfirmPassword ? "text" : "password"}
            autoComplete="new-password"
            spellCheck={false}
            enterKeyHint="done"
            minLength={8}
            required
            value={confirmPassword}
            aria-invalid={confirmPasswordError || Boolean(error) ? "true" : "false"}
            aria-describedby={buildDescribedBy(
              confirmPasswordError && "activate-confirm-password-error",
              error && "activate-error",
            )}
            onBlur={() => setConfirmPasswordTouched(true)}
            onChange={(event) => {
              setConfirmPassword(event.target.value);
              if (error) setError(null);
            }}
            className={`${inputBaseClass} w-full pr-11${confirmPasswordError ? " border-rose-600 bg-rose-50/40" : ""}`}
          />
          <button
            type="button"
            onClick={() => setShowConfirmPassword((value) => !value)}
            aria-label={showConfirmPassword ? "Ẩn xác nhận mật khẩu mới" : "Hiện xác nhận mật khẩu mới"}
            className="absolute right-0 top-0 flex min-h-11 min-w-11 h-11 w-11 items-center justify-center rounded-lg text-muted hover:text-[var(--navy)] focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            {showConfirmPassword ? (
              <EyeOff aria-hidden className="h-5 w-5" />
            ) : (
              <Eye aria-hidden className="h-5 w-5" />
            )}
          </button>
        </div>
        {confirmPasswordError ? (
          <p id="activate-confirm-password-error" className="text-xs text-status-danger-text">
            {confirmPasswordError}
          </p>
        ) : null}
      </div>

      {error ? (
        <p
          id="activate-error"
          role="alert"
          aria-live="polite"
          className="rounded-lg border border-status-danger-border bg-status-danger-bg px-3 py-2 text-sm text-status-danger-text"
        >
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={busy}
        aria-busy={busy}
        className="mt-1 min-h-11 h-11 rounded-lg bg-primary px-4 text-sm font-semibold text-on-primary shadow-2xs transition-colors hover:bg-[var(--primary-hover)] disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        {busy ? "Đang kích hoạt…" : "Kích hoạt tài khoản"}
      </button>

      <div className="border-t border-border pt-3 text-center">
        <Link
          href="/login"
          className="inline-flex min-h-10 items-center justify-center text-sm font-medium text-muted hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 rounded-md px-2"
        >
          Quay lại đăng nhập
        </Link>
      </div>
    </form>
  );
}

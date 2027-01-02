"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  AtSign,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Pencil,
  RefreshCw,
  ShieldAlert,
  UserPlus,
} from "lucide-react";
import { Dialog } from "radix-ui";

import { Alert } from "@/components/ui/alert";
import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import type { WorkerDirectoryRow } from "@/lib/direct-entry/worker-directory-contract";
import { newIdempotencyKey } from "@/lib/direct-entry/project-operations-model";
import {
  fetchWorkerProfileAccountStatus,
  fetchWorkerProvisionStatus,
  submitAdminCorrectWorkerCccd,
  submitAdminResetWorkerPassword,
  submitAdminSetWorkerUsername,
  submitWorkerAccountProvision,
  submitWorkerProfileAccountProvision,
  type WorkerAccountState,
  type WorkerEntryAccountStatusDto,
  type WorkerPortalClientResult,
  type WorkerProfileAccountStatusDto,
  type WorkerProfileProvisionResponseDto,
  type WorkerProvisionResponseDto,
} from "@/lib/worker-portal/client";
import {
  WORKER_DEFAULT_INITIAL_PASSWORD,
  buildWorkerCredentialsCopyText,
  describeReconciliationReason,
  maskWorkerCccdClient,
  normalizeWorkerLoginCccd,
  sanitizeWorkerSensitiveText,
  validateWorkerUsernameClient,
} from "@/lib/worker-portal/ui-helpers";
import styles from "./direct-entry-shell.module.css";

export const WORKER_LOCKED_NATIONAL_ID_HINT =
  "CCCD là tên đăng nhập tài khoản NLĐ. Vui lòng liên hệ quản trị viên khi cần đổi số CCCD.";

const ACCOUNT_STATE_BADGES: Readonly<
  Record<WorkerAccountState, { readonly label: string; readonly tone: BadgeTone }>
> = Object.freeze({
  PROVISIONING: { label: "Đang khởi tạo", tone: "info" },
  ACTIVE: { label: "Đang hoạt động", tone: "success" },
  LOCKED: { label: "Đã khóa", tone: "danger" },
});

type CommonLoadFailure =
  | { kind: "loading" }
  | { kind: "disabled" }
  | { kind: "forbidden"; message: string }
  | { kind: "session_expired"; message: string }
  | { kind: "error"; message: string };

type EntryLoadState =
  | CommonLoadFailure
  | { kind: "ready"; status: WorkerEntryAccountStatusDto };

type ProvisionLoadState =
  | CommonLoadFailure
  | { kind: "ready"; mode: "entry"; status: WorkerEntryAccountStatusDto }
  | { kind: "ready"; mode: "profile"; status: WorkerProfileAccountStatusDto };

type InlineNotice =
  | {
      kind: "success";
      result: WorkerProvisionResponseDto | WorkerProfileProvisionResponseDto;
    }
  | {
      kind: "stale_profile";
      message: string;
      currentVersion?: number;
    }
  | {
      kind: "reconciliation";
      message: string;
      reasons: string[];
    }
  | {
      kind: "error";
      message: string;
    };

export type WorkerAccountProvisionDialogTarget =
  | {
      mode: "entry";
      entryId: string;
      expectedVersion: number;
      displayName: string;
      workerCode?: string | null;
      cccdMasked?: string | null;
      isLinkingExisting?: boolean;
    }
  | {
      mode: "profile";
      workerId: string;
      expectedVersion: number;
      displayName: string;
      workerCode?: string | null;
      cccdMasked?: string | null;
      isLinkingExisting?: boolean;
    };

function mapClientStatusResult<T>(
  res: WorkerPortalClientResult<T>,
): CommonLoadFailure | { kind: "ready"; status: T } {
  if (res.ok) {
    return { kind: "ready", status: res.data };
  }
  switch (res.kind) {
    case "disabled":
      return { kind: "disabled" };
    case "forbidden":
      return { kind: "forbidden", message: sanitizeWorkerSensitiveText(res.message) };
    case "session_expired":
      return {
        kind: "session_expired",
        message: sanitizeWorkerSensitiveText(res.message),
      };
    default:
      return { kind: "error", message: sanitizeWorkerSensitiveText(res.message) };
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof document !== "undefined") {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    }
  } catch {
    // ignore
  }
  return false;
}

export function WorkerAccountProvisionDialog({
  target,
  canSetUsername = false,
  onOpenChange,
  onSuccess,
  onStaleProfile,
  onReconciliationRequired,
  onAlreadyProvisionedOrLocked,
}: {
  target: WorkerAccountProvisionDialogTarget | null;
  canSetUsername?: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: (result: WorkerProvisionResponseDto | WorkerProfileProvisionResponseDto) => void;
  onStaleProfile?: (message: string, currentVersion?: number) => void;
  onReconciliationRequired?: (message: string, reasons: string[]) => void;
  onAlreadyProvisionedOrLocked?: () => void;
}) {
  const notify = useNotify();
  const titleId = useId();
  const descId = useId();
  const usernameInputId = useId();
  const passwordInputId = useId();

  const [usernameInput, setUsernameInput] = useState("");
  const [initialPasswordInput, setInitialPasswordInput] = useState(
    WORKER_DEFAULT_INITIAL_PASSWORD,
  );
  const [showInitialPassword, setShowInitialPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorReasons, setErrorReasons] = useState<string[]>([]);
  const [createdResult, setCreatedResult] = useState<
    WorkerProvisionResponseDto | WorkerProfileProvisionResponseDto | null
  >(null);
  const [copied, setCopied] = useState(false);

  const targetKey = target
    ? `${target.mode}:${target.mode === "profile" ? target.workerId : target.entryId}:${target.expectedVersion}`
    : null;
  const lastTargetKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (targetKey !== lastTargetKeyRef.current) {
      lastTargetKeyRef.current = targetKey;
      setUsernameInput("");
      setInitialPasswordInput(WORKER_DEFAULT_INITIAL_PASSWORD);
      setShowInitialPassword(false);
      setSubmitting(false);
      setErrorMsg(null);
      setErrorReasons([]);
      setCreatedResult(null);
      setCopied(false);
    }
  }, [targetKey]);

  const usernameValidation = validateWorkerUsernameClient(usernameInput);
  const isLinkingExisting = target?.isLinkingExisting === true;
  const passwordTooShort =
    canSetUsername && !isLinkingExisting && initialPasswordInput.length < 8;
  const passwordTooLong =
    canSetUsername &&
    !isLinkingExisting &&
    new TextEncoder().encode(initialPasswordInput).byteLength > 1024;

  async function handleConfirm(event: React.FormEvent) {
    event.preventDefault();
    if (!target || submitting) return;

    const checkedUsername =
      canSetUsername && !isLinkingExisting
        ? validateWorkerUsernameClient(usernameInput)
        : { ok: true as const, normalized: null };

    if (!checkedUsername.ok) {
      setErrorMsg(checkedUsername.message);
      setErrorReasons([]);
      return;
    }

    if (passwordTooShort) {
      setErrorMsg("Mật khẩu phải có ít nhất 8 ký tự.");
      setErrorReasons([]);
      return;
    }
    if (passwordTooLong) {
      setErrorMsg("Mật khẩu không được vượt quá 1024 byte.");
      setErrorReasons([]);
      return;
    }

    const customPassword =
      canSetUsername && !isLinkingExisting ? initialPasswordInput : null;

    setSubmitting(true);
    setErrorMsg(null);
    setErrorReasons([]);

    const res =
      target.mode === "profile"
        ? await submitWorkerProfileAccountProvision(target.workerId, {
            expected_profile_version: target.expectedVersion,
            reason: null,
            idempotency_key: newIdempotencyKey(),
            ...(checkedUsername.normalized ? { username: checkedUsername.normalized } : {}),
            ...(customPassword ? { initial_password: customPassword } : {}),
          })
        : await submitWorkerAccountProvision(target.entryId, {
            expected_entry_version: target.expectedVersion,
            reason: null,
            idempotency_key: newIdempotencyKey(),
            ...(checkedUsername.normalized ? { username: checkedUsername.normalized } : {}),
            ...(customPassword ? { initial_password: customPassword } : {}),
          });

    setSubmitting(false);

    if (res.ok) {
      setCreatedResult(res.data);
      const workerCode = res.data.worker_code ?? target.workerCode ?? null;
      const toastTitle =
        res.data.mode === "ALREADY_ACTIVE" || isLinkingExisting
          ? target.mode === "profile"
            ? workerCode
              ? `Tài khoản NLĐ đã gắn với hồ sơ gốc ${workerCode}`
              : "Tài khoản NLĐ đã gắn với hồ sơ gốc"
            : "Đã gắn đợt làm việc vào tài khoản NLĐ"
          : "Đã tạo tài khoản NLĐ";
      notify.success({ title: toastTitle });
      onSuccess(res.data);
      return;
    }

    if (res.kind === "already_provisioned" || res.kind === "account_locked") {
      onAlreadyProvisionedOrLocked?.();
    }
    if (res.kind === "stale_profile") {
      const msg = sanitizeWorkerSensitiveText(res.message);
      setErrorMsg(msg);
      onStaleProfile?.(msg, res.current_version);
      return;
    }
    if (res.kind === "reconciliation_required") {
      const msg = sanitizeWorkerSensitiveText(res.message);
      setErrorMsg(msg);
      setErrorReasons(res.reasons);
      onReconciliationRequired?.(msg, res.reasons);
      return;
    }
    const safeMsg = sanitizeWorkerSensitiveText(res.message);
    setErrorMsg(safeMsg);
    notify.error({ title: safeMsg });
  }

  const displayWorkerCode =
    createdResult?.worker_code ?? target?.workerCode ?? null;
  const displayMaskedCccd = maskWorkerCccdClient(
    createdResult?.cccd_masked ?? target?.cccdMasked ?? null,
  );
  const displayPassword =
    createdResult && createdResult.mode === "PROVISION_AUTH"
      ? (createdResult.initial_password ?? WORKER_DEFAULT_INITIAL_PASSWORD)
      : null;
  const readyCopyText =
    createdResult && target
      ? buildWorkerCredentialsCopyText({
          displayName: createdResult.display_name,
          cccdMasked: createdResult.cccd_masked,
          workerCode: displayWorkerCode,
          loginUsername: createdResult.login_username ?? null,
          initialPassword: displayPassword,
        })
      : "";

  async function handleCopyCredentials() {
    if (!readyCopyText) return;
    const ok = await copyTextToClipboard(readyCopyText);
    setCopied(true);
    notify.success({
      title: ok ? "Đã sao chép thông tin đăng nhập NLĐ" : "Không thể tự sao chép, vui lòng chọn đoạn chữ để copy",
    });
    setTimeout(() => setCopied(false), 2500);
  }

  return (
    <Dialog.Root
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) onOpenChange(false);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={styles.drawerOverlay} data-ui-overlay-motion="true" />
        {target ? (
          <Dialog.Content
            className="fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-border border-t-2 border-t-primary bg-surface p-5 text-foreground shadow-[var(--shadow-dialog)] outline-none"
            data-testid="worker-provision-dialog"
            aria-labelledby={titleId}
            aria-describedby={descId}
          >
            <div className="flex items-start justify-between gap-3 border-b border-border/70 pb-3">
              <div className="min-w-0">
                <Dialog.Title
                  id={titleId}
                  className="flex items-center gap-2 text-base font-semibold text-[var(--navy)]"
                >
                  {createdResult ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden />
                      Thông tin tài khoản NLĐ
                    </>
                  ) : (
                    <>
                      <UserPlus className="h-4 w-4 text-primary" aria-hidden />
                      {isLinkingExisting ? "Gắn vào tài khoản NLĐ" : "Tạo tài khoản NLĐ"}
                    </>
                  )}
                </Dialog.Title>
                <Dialog.Description id={descId} className="mt-1 text-xs text-muted">
                  <strong className="text-foreground">
                    {sanitizeWorkerSensitiveText(createdResult?.display_name ?? target.displayName)}
                  </strong>
                  {displayWorkerCode ? (
                    <>
                      {" · "}
                      <span className="font-mono">{displayWorkerCode}</span>
                    </>
                  ) : null}
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={submitting}
                >
                  Đóng
                </button>
              </Dialog.Close>
            </div>

            {createdResult ? (
              <div className="mt-4 space-y-3" data-testid="worker-provision-credentials-card">
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-50/70 p-3.5 text-sm dark:bg-emerald-950/30">
                  <dl className="space-y-2 text-xs">
                    <div className="flex items-baseline justify-between gap-2">
                      <dt className="text-muted">Họ tên</dt>
                      <dd className="font-semibold text-foreground">
                        {sanitizeWorkerSensitiveText(createdResult.display_name)}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <dt className="text-muted">Đăng nhập bằng CCCD</dt>
                      <dd className="font-mono font-medium text-foreground">
                        {displayMaskedCccd ?? "12 số CCCD"}
                      </dd>
                    </div>
                    {displayWorkerCode ? (
                      <div className="flex items-baseline justify-between gap-2">
                        <dt className="text-muted">Mã NLĐ</dt>
                        <dd className="font-mono font-semibold text-foreground">
                          {displayWorkerCode}
                        </dd>
                      </div>
                    ) : null}
                    {createdResult.login_username ? (
                      <div className="flex items-baseline justify-between gap-2">
                        <dt className="text-muted">Username</dt>
                        <dd className="font-mono font-semibold text-primary">
                          {createdResult.login_username}
                        </dd>
                      </div>
                    ) : null}
                    {displayPassword ? (
                      <div className="flex items-baseline justify-between gap-2 border-t border-emerald-500/20 pt-2">
                        <dt className="font-medium text-foreground">Mật khẩu</dt>
                        <dd
                          data-testid="worker-provision-created-password"
                          className="rounded bg-surface px-2 py-0.5 font-mono text-sm font-bold text-foreground ring-1 ring-border"
                        >
                          {displayPassword}
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted">
                      Tin nhắn sẵn sàng gửi cho NLĐ
                    </span>
                    <button
                      type="button"
                      className="text-xs font-semibold text-primary hover:underline"
                      onClick={() => void handleCopyCredentials()}
                    >
                      {copied ? "Đã sao chép" : "Sao chép"}
                    </button>
                  </div>
                  <textarea
                    readOnly
                    rows={createdResult.login_username ? 7 : 6}
                    value={readyCopyText}
                    data-testid="worker-provision-copy-preview"
                    onFocus={(e) => e.currentTarget.select()}
                    className="w-full resize-none rounded-lg border border-border bg-surface-muted/60 p-2.5 font-mono text-xs leading-relaxed text-foreground outline-none focus:border-primary"
                  />
                </div>

                {createdResult.resumed ? (
                  <p className="flex items-center gap-1.5 text-xs text-muted">
                    <ShieldAlert aria-hidden className="h-3.5 w-3.5 shrink-0" />
                    Đã khôi phục hoàn tất yêu cầu cấp tài khoản đang chờ trước đó.
                  </p>
                ) : null}

                <div className="flex items-center justify-end gap-2 border-t border-border/70 pt-3">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    data-testid="worker-provision-copy-btn"
                    onClick={() => void handleCopyCredentials()}
                  >
                    {copied ? (
                      <>
                        <Check aria-hidden className="h-3.5 w-3.5" />
                        Đã sao chép
                      </>
                    ) : (
                      <>
                        <Copy aria-hidden className="h-3.5 w-3.5" />
                        Sao chép gửi NLĐ
                      </>
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => onOpenChange(false)}
                  >
                    Đóng
                  </Button>
                </div>
              </div>
            ) : (
              <form className="mt-4 space-y-3" onSubmit={(e) => void handleConfirm(e)}>
                {!isLinkingExisting ? (
                  canSetUsername ? (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={passwordInputId}
                          className="block text-sm font-medium text-foreground"
                        >
                          Mật khẩu ban đầu
                        </label>
                        {initialPasswordInput !== WORKER_DEFAULT_INITIAL_PASSWORD ? (
                          <button
                            type="button"
                            disabled={submitting}
                            className="text-xs font-medium text-primary hover:underline"
                            onClick={() => {
                              setInitialPasswordInput(WORKER_DEFAULT_INITIAL_PASSWORD);
                              setErrorMsg(null);
                            }}
                          >
                            Về mặc định ({WORKER_DEFAULT_INITIAL_PASSWORD})
                          </button>
                        ) : null}
                      </div>
                      <div className="relative">
                        <input
                          id={passwordInputId}
                          type={showInitialPassword ? "text" : "password"}
                          data-testid="worker-provision-password-input"
                          autoComplete="new-password"
                          disabled={submitting}
                          value={initialPasswordInput}
                          onChange={(e) => {
                            setInitialPasswordInput(e.target.value);
                            setErrorMsg(null);
                          }}
                          className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 pr-10 font-mono text-sm text-foreground outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-ring/40"
                        />
                        <button
                          type="button"
                          aria-label={showInitialPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                          className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted hover:text-foreground"
                          onClick={() => setShowInitialPassword((v) => !v)}
                        >
                          {showInitialPassword ? (
                            <EyeOff className="h-4 w-4" aria-hidden />
                          ) : (
                            <Eye className="h-4 w-4" aria-hidden />
                          )}
                        </button>
                      </div>
                      {passwordTooShort ? (
                        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                          Mật khẩu phải có ít nhất 8 ký tự.
                        </p>
                      ) : (
                        <p
                          data-testid="worker-provision-default-password"
                          className="text-xs text-muted"
                        >
                          Mặc định <span className="font-mono font-semibold text-foreground">{WORKER_DEFAULT_INITIAL_PASSWORD}</span> (Admin có thể đổi trước khi tạo).
                        </p>
                      )}
                    </div>
                  ) : (
                    <div
                      data-testid="worker-provision-default-password"
                      className="flex items-center justify-between rounded-lg border border-border/70 bg-surface-muted/60 px-3 py-2 text-xs"
                    >
                      <span className="text-muted">Mật khẩu mặc định</span>
                      <span className="font-mono text-sm font-semibold text-foreground">
                        {WORKER_DEFAULT_INITIAL_PASSWORD}
                      </span>
                    </div>
                  )
                ) : null}

                {canSetUsername && !isLinkingExisting ? (
                  <div className="space-y-1">
                    <label
                      htmlFor={usernameInputId}
                      className="block text-sm font-medium text-foreground"
                    >
                      Username (tùy chọn)
                    </label>
                    <input
                      id={usernameInputId}
                      type="text"
                      data-testid="worker-provision-username-input"
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      disabled={submitting}
                      maxLength={32}
                      value={usernameInput}
                      onChange={(e) => {
                        setUsernameInput(e.target.value);
                        setErrorMsg(null);
                        setErrorReasons([]);
                      }}
                      placeholder="VD: nguyen.an_01"
                      className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 font-mono text-sm text-foreground outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-ring/40"
                    />
                    {usernameInput.trim() !== "" && !usernameValidation.ok ? (
                      <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                        {usernameValidation.message}
                      </p>
                    ) : (
                      <p className="text-xs text-muted">
                        Chỉ gồm a-z, 0-9, ., _, - (3–32 ký tự, không dấu, không khoảng trắng).
                      </p>
                    )}
                  </div>
                ) : null}

                {errorMsg ? (
                  <Alert tone="error" role="alert" title="Không thể tạo tài khoản NLĐ">
                    <p>{errorMsg}</p>
                    {errorReasons.length > 0 ? (
                      <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs">
                        {errorReasons.map((reason) => (
                          <li key={reason}>{describeReconciliationReason(reason)}</li>
                        ))}
                      </ul>
                    ) : null}
                  </Alert>
                ) : null}

                <div className="flex items-center justify-end gap-2 border-t border-border/70 pt-3">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={submitting}
                    onClick={() => onOpenChange(false)}
                  >
                    Hủy
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    data-testid="worker-provision-confirm-btn"
                    disabled={
                      submitting ||
                      passwordTooShort ||
                      passwordTooLong ||
                      (canSetUsername && !isLinkingExisting && !usernameValidation.ok)
                    }
                  >
                    {submitting
                      ? isLinkingExisting
                        ? "Đang gắn…"
                        : "Đang tạo…"
                      : isLinkingExisting
                        ? "Xác nhận gắn tài khoản"
                        : "Xác nhận tạo tài khoản"}
                  </Button>
                </div>
              </form>
            )}
          </Dialog.Content>
        ) : null}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export type WorkerAccountUsernameDialogTarget =
  | {
      mode: "entry";
      entryId: string;
      displayName: string;
      workerCode?: string | null;
    }
  | {
      mode: "profile";
      workerId: string;
      displayName: string;
      workerCode?: string | null;
    };

export function WorkerAccountUsernameDialog({
  target,
  openerRef,
  onOpenChange,
  onSaved,
}: {
  target: WorkerAccountUsernameDialogTarget | null;
  openerRef?: { current: HTMLElement | null };
  onOpenChange: (open: boolean) => void;
  onSaved?: (loginUsername: string | null) => void;
}) {
  const notify = useNotify();
  const titleId = useId();
  const descId = useId();
  const inputId = useId();

  const [loadState, setLoadState] = useState<ProvisionLoadState>({ kind: "loading" });
  const [usernameInput, setUsernameInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const targetKey = target
    ? `${target.mode}:${target.mode === "profile" ? target.workerId : target.entryId}`
    : null;

  useEffect(() => {
    if (!target) return;
    let cancelled = false;

    const loadPromise =
      target.mode === "profile"
        ? fetchWorkerProfileAccountStatus(target.workerId).then((res) => {
            if (cancelled) return;
            const mapped = mapClientStatusResult(res);
            if (mapped.kind === "ready") {
              setLoadState({ kind: "ready", mode: "profile", status: mapped.status });
              setUsernameInput(mapped.status.existing_account?.login_username ?? "");
            } else {
              setLoadState(mapped);
            }
          })
        : fetchWorkerProvisionStatus(target.entryId).then((res) => {
            if (cancelled) return;
            const mapped = mapClientStatusResult(res);
            if (mapped.kind === "ready") {
              setLoadState({ kind: "ready", mode: "entry", status: mapped.status });
              setUsernameInput(mapped.status.existing_account?.login_username ?? "");
            } else {
              setLoadState(mapped);
            }
          });

    void loadPromise;
    return () => {
      cancelled = true;
    };
  }, [targetKey, target]);

  const existingAccount =
    loadState.kind === "ready" ? loadState.status.existing_account : null;
  const workerCode =
    (loadState.kind === "ready" ? loadState.status.worker_code : null) ??
    target?.workerCode ??
    null;
  const validation = validateWorkerUsernameClient(usernameInput);

  async function saveUsername(nextUsername: string | null) {
    if (!existingAccount || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    const res = await submitAdminSetWorkerUsername(
      existingAccount.worker_account_id,
      nextUsername,
    );
    setSubmitting(false);

    if (res.ok) {
      notify.success({
        title: res.data.login_username
          ? `Đã cập nhật username: ${res.data.login_username}`
          : "Đã xóa username tài khoản NLĐ",
      });
      onSaved?.(res.data.login_username);
      onOpenChange(false);
      return;
    }
    setErrorMsg(sanitizeWorkerSensitiveText(res.message));
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!validation.ok) {
      setErrorMsg(validation.message);
      return;
    }
    await saveUsername(validation.normalized);
  }

  return (
    <Dialog.Root
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) onOpenChange(false);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={styles.drawerOverlay} data-ui-overlay-motion="true" />
        {target ? (
          <Dialog.Content
            className="fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-border border-t-2 border-t-primary bg-surface p-5 text-foreground shadow-[var(--shadow-dialog)] outline-none"
            data-testid="worker-edit-username-dialog"
            aria-labelledby={titleId}
            aria-describedby={descId}
            onCloseAutoFocus={(event) => {
              if (openerRef?.current) {
                event.preventDefault();
                openerRef.current.focus();
              }
            }}
          >
            <div className="flex items-start justify-between gap-3 border-b border-border/70 pb-3">
              <div className="min-w-0">
                <Dialog.Title
                  id={titleId}
                  className="flex items-center gap-2 text-base font-semibold text-[var(--navy)]"
                >
                  <AtSign className="h-4 w-4 text-primary" aria-hidden />
                  Đặt / Sửa username NLĐ
                </Dialog.Title>
                <Dialog.Description id={descId} className="mt-1 text-xs text-muted">
                  <strong className="text-foreground">
                    {sanitizeWorkerSensitiveText(target.displayName)}
                  </strong>
                  {workerCode ? (
                    <>
                      {" · "}
                      <span className="font-mono">{workerCode}</span>
                    </>
                  ) : null}
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={submitting}
                >
                  Đóng
                </button>
              </Dialog.Close>
            </div>

            <div className="mt-4">
              {loadState.kind === "loading" ? (
                <p className="text-sm text-muted">Đang tải thông tin tài khoản NLĐ…</p>
              ) : loadState.kind !== "ready" ? (
                <Alert tone="error" title="Không tải được tài khoản NLĐ">
                  <p>
                    {"message" in loadState
                      ? loadState.message
                      : "Cổng Người lao động hiện không khả dụng."}
                  </p>
                </Alert>
              ) : !existingAccount ? (
                <Alert tone="info" title="Chưa có tài khoản NLĐ">
                  <p>Hồ sơ này chưa có tài khoản Cổng NLĐ.</p>
                </Alert>
              ) : (
                <form className="space-y-3" onSubmit={(e) => void handleSubmit(e)}>
                  <div className="rounded-lg border border-border/70 bg-surface-muted/60 px-3 py-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted">Username hiện tại</span>
                      <span className="font-mono font-semibold text-foreground">
                        {existingAccount.login_username ?? "Chưa đặt"}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2">
                      <span className="text-muted">CCCD</span>
                      <span className="font-mono text-foreground">
                        {maskWorkerCccdClient(existingAccount.cccd_masked) ?? "********"}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={inputId}
                      className="block text-sm font-medium text-foreground"
                    >
                      Username mới (chuẩn UID)
                    </label>
                    <input
                      id={inputId}
                      type="text"
                      data-testid="worker-edit-username-input"
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      disabled={submitting}
                      maxLength={32}
                      value={usernameInput}
                      onChange={(e) => {
                        setUsernameInput(e.target.value);
                        setErrorMsg(null);
                      }}
                      placeholder="VD: nguyen.an_01"
                      className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 font-mono text-sm text-foreground outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-ring/40"
                    />
                    {usernameInput.trim() !== "" && !validation.ok ? (
                      <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                        {validation.message}
                      </p>
                    ) : (
                      <p className="text-xs text-muted">
                        Chỉ gồm a-z, 0-9, ., _, - (3–32 ký tự, không dấu, không khoảng trắng). Để trống để xóa username.
                      </p>
                    )}
                  </div>

                  {errorMsg ? (
                    <Alert tone="error" role="alert" title="Không thể cập nhật username">
                      <p>{errorMsg}</p>
                    </Alert>
                  ) : null}

                  <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-3">
                    <div>
                      {existingAccount.login_username ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={submitting}
                          onClick={() => void saveUsername(null)}
                        >
                          Xóa username
                        </Button>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={submitting}
                        onClick={() => onOpenChange(false)}
                      >
                        Hủy
                      </Button>
                      <Button
                        type="submit"
                        variant="primary"
                        size="sm"
                        data-testid="worker-edit-username-save-btn"
                        disabled={submitting || !validation.ok}
                      >
                        {submitting ? "Đang lưu…" : "Lưu username"}
                      </Button>
                    </div>
                  </div>
                </form>
              )}
            </div>
          </Dialog.Content>
        ) : null}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function WorkerAccountQuickCreate({
  row,
  className,
  canSetUsername = false,
  onCreated,
  onResetPassword,
  onEditUsername,
}: {
  row: Pick<
    WorkerDirectoryRow,
    | "entry_id"
    | "entry_version"
    | "display_name"
    | "worker_account_state"
    | "can_reset_worker_password"
    | "worker_id"
    | "worker_code"
    | "worker_profile_version"
  >;
  className: string;
  canSetUsername?: boolean;
  onCreated: (entryId: string, verifiedLink?: boolean, workerId?: string | null) => void;
  onResetPassword?: (
    row: Pick<WorkerDirectoryRow, "entry_id" | "entry_version" | "display_name">,
    opener: HTMLElement | null,
  ) => void;
  onEditUsername?: (
    row: Pick<WorkerDirectoryRow, "entry_id" | "display_name" | "worker_code">,
    opener: HTMLElement | null,
  ) => void;
}) {
  const [dialogTarget, setDialogTarget] =
    useState<WorkerAccountProvisionDialogTarget | null>(null);
  const state = row.worker_account_state;

  function openProvisionDialog() {
    if (state !== "AVAILABLE") return;
    if (row.worker_id && row.worker_profile_version) {
      setDialogTarget({
        mode: "profile",
        workerId: row.worker_id,
        expectedVersion: row.worker_profile_version,
        displayName: row.display_name,
        workerCode: row.worker_code ?? null,
      });
    } else {
      setDialogTarget({
        mode: "entry",
        entryId: row.entry_id,
        expectedVersion: row.entry_version,
        displayName: row.display_name,
        workerCode: row.worker_code ?? null,
      });
    }
  }

  let actionButtons: React.ReactNode = null;
  if (row.can_reset_worker_password === true) {
    actionButtons = (
      <>
        <button
          type="button"
          className={className}
          data-account-action="reset-password"
          aria-label={`Đặt lại mật khẩu — ${row.display_name}`}
          onClick={(event) => onResetPassword?.(row, event.currentTarget)}
        >
          Đặt lại mật khẩu
        </button>
        {canSetUsername && onEditUsername ? (
          <button
            type="button"
            className={className}
            data-account-action="edit-username"
            aria-label={`Sửa username — ${row.display_name}`}
            onClick={(event) => onEditUsername(row, event.currentTarget)}
          >
            Sửa username
          </button>
        ) : null}
      </>
    );
  } else if (state === "AVAILABLE" || state === "MISSING_CCCD") {
    const label = state === "MISSING_CCCD" ? "Thiếu CCCD" : "Tạo tài khoản";
    actionButtons = (
      <button
        type="button"
        className={className}
        disabled={state !== "AVAILABLE"}
        data-account-action={state === "MISSING_CCCD" ? "missing-cccd" : "provision"}
        aria-label={`${label} — ${row.display_name}`}
        title={state === "AVAILABLE" ? "Tạo tài khoản Cổng NLĐ" : undefined}
        onClick={openProvisionDialog}
      >
        {label}
      </button>
    );
  }

  if (!actionButtons && dialogTarget === null) return null;

  return (
    <>
      {actionButtons}
      <WorkerAccountProvisionDialog
        target={dialogTarget}
        canSetUsername={canSetUsername}
        onOpenChange={(open) => {
          if (!open) setDialogTarget(null);
        }}
        onSuccess={(result) => {
          onCreated(row.entry_id, true, result.worker_id ?? row.worker_id ?? null);
        }}
        onAlreadyProvisionedOrLocked={() => {
          onCreated(row.entry_id, false, row.worker_id ?? null);
        }}
      />
    </>
  );
}

export function WorkerAccountResetPasswordDialog({
  row,
  openerRef,
  onOpenChange,
  onSuccess,
}: {
  row: Pick<WorkerDirectoryRow, "entry_id" | "entry_version" | "display_name"> | null;
  openerRef?: { current: HTMLElement | null };
  onOpenChange: (open: boolean) => void;
  onSuccess?: (entryId: string) => void;
}) {
  const notify = useNotify();
  const titleId = useId();
  const descId = useId();
  const newPasswordId = useId();
  const confirmPasswordId = useId();

  const [loadState, setLoadState] = useState<EntryLoadState>({ kind: "loading" });
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [indeterminateMsg, setIndeterminateMsg] = useState<string | null>(null);
  const idempotencyKeyRef = useRef<string | null>(null);

  const entryId = row?.entry_id ?? null;

  useEffect(() => {
    if (!entryId) return;
    let cancelled = false;
    idempotencyKeyRef.current = null;

    void fetchWorkerProvisionStatus(entryId).then((res) => {
      if (cancelled) return;
      setLoadState(mapClientStatusResult(res));
    });

    return () => {
      cancelled = true;
    };
  }, [entryId]);

  const activeStatus = loadState.kind === "ready" ? loadState.status : null;
  const linkedAccount =
    activeStatus &&
    activeStatus.entry_linked &&
    activeStatus.existing_account &&
    activeStatus.links.some(
      (link) =>
        link.link_state === "VERIFIED" &&
        link.worker_account_id === activeStatus.existing_account?.worker_account_id,
    )
      ? activeStatus.existing_account
      : null;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!row || !linkedAccount || submitting) return;

    setErrorMsg(null);
    setIndeterminateMsg(null);

    if (newPassword.length < 8) {
      setErrorMsg("Mật khẩu mới phải có ít nhất 8 ký tự.");
      return;
    }
    if (new TextEncoder().encode(newPassword).length > 1024) {
      setErrorMsg("Mật khẩu mới không được vượt quá 1024 byte.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg("Xác nhận mật khẩu mới không khớp.");
      return;
    }

    const idempotencyKey = idempotencyKeyRef.current ?? newIdempotencyKey();
    idempotencyKeyRef.current = idempotencyKey;
    setSubmitting(true);

    const res = await submitAdminResetWorkerPassword(linkedAccount.worker_account_id, {
      new_password: newPassword,
      new_password_confirm: confirmPassword,
      reason: null,
      idempotency_key: idempotencyKey,
    });

    setSubmitting(false);

    if (res.ok) {
      idempotencyKeyRef.current = null;
      setNewPassword("");
      setConfirmPassword("");
      notify.success({
        title: res.data.replayed
          ? "Đã xác nhận hoàn tất đặt lại mật khẩu và thu hồi phiên đăng nhập cũ."
          : "Đã đặt lại mật khẩu tài khoản NLĐ và thu hồi phiên đăng nhập cũ.",
      });
      onSuccess?.(row.entry_id);
      onOpenChange(false);
      return;
    }

    if (res.kind === "indeterminate") {
      setIndeterminateMsg(
        "Lần đặt lại mật khẩu trước chưa được xác nhận hoàn tất nên tài khoản đang tạm khóa đối soát. Bấm Đặt lại mật khẩu lại để đối soát trạng thái thực tế.",
      );
      return;
    }

    const isRetryableFailure =
      res.kind === "network_error" || (res.kind === "error" && res.status >= 500);
    if (!isRetryableFailure) {
      idempotencyKeyRef.current = null;
    }
    setErrorMsg(sanitizeWorkerSensitiveText(res.message));
  }

  return (
    <Dialog.Root
      open={row !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) onOpenChange(false);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={styles.drawerOverlay} data-ui-overlay-motion="true" />
        {row ? (
          <Dialog.Content
            className="fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-border border-t-2 border-t-primary bg-surface p-5 text-foreground shadow-[var(--shadow-dialog)] outline-none"
            data-testid="worker-reset-password-dialog"
            aria-labelledby={titleId}
            aria-describedby={descId}
            onCloseAutoFocus={(event) => {
              if (openerRef?.current && openerRef.current.isConnected) {
                event.preventDefault();
                openerRef.current.focus();
              }
            }}
          >
            <div className="flex items-start justify-between gap-3 border-b border-border/70 pb-3">
              <div>
                <Dialog.Title id={titleId} className="flex items-center gap-2 text-base font-semibold text-[var(--navy)]">
                  <KeyRound className="h-4 w-4 text-primary" aria-hidden />
                  Đặt lại mật khẩu tài khoản NLĐ
                </Dialog.Title>
                <Dialog.Description id={descId} className="mt-1 text-xs text-muted">
                  Hồ sơ: <strong className="text-foreground">{sanitizeWorkerSensitiveText(row.display_name)}</strong>
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={submitting}
                >
                  Đóng
                </button>
              </Dialog.Close>
            </div>

            <div className="mt-4 space-y-3">
              {loadState.kind === "loading" ? (
                <p role="status" className={styles.documentStatus}>
                  Đang kiểm tra liên kết tài khoản NLĐ…
                </p>
              ) : null}

              {loadState.kind === "forbidden" ? (
                <Alert tone="warning" role="alert" title="Không đủ quyền thao tác">
                  <p>Chỉ Quản trị viên hệ thống mới được đặt lại mật khẩu tài khoản NLĐ.</p>
                </Alert>
              ) : null}

              {loadState.kind === "session_expired" ? (
                <Alert tone="warning" role="alert" title="Phiên đăng nhập đã hết hạn">
                  <p>{loadState.message}</p>
                </Alert>
              ) : null}

              {loadState.kind === "error" || loadState.kind === "disabled" ? (
                <Alert tone="error" role="alert" title="Không tải được liên kết tài khoản NLĐ">
                  <p>{loadState.kind === "disabled" ? "Tính năng Cổng Người lao động hiện đang tắt." : loadState.message}</p>
                </Alert>
              ) : null}

              {loadState.kind === "ready" && !linkedAccount ? (
                <Alert tone="warning" role="alert" title="Hồ sơ chưa gắn tài khoản NLĐ xác minh">
                  <p>Không xác nhận được tài khoản NLĐ gắn hợp lệ với hồ sơ này nên chưa thể đặt lại mật khẩu.</p>
                </Alert>
              ) : null}

              {loadState.kind === "ready" && linkedAccount ? (
                <form className="space-y-3" onSubmit={(e) => void handleSubmit(e)}>
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-surface-muted/60 px-3 py-2 text-xs">
                    <StatusBadge tone={ACCOUNT_STATE_BADGES[linkedAccount.account_state].tone} dot>
                      {ACCOUNT_STATE_BADGES[linkedAccount.account_state].label}
                    </StatusBadge>
                    <span className="font-mono text-muted">
                      CCCD: {maskWorkerCccdClient(linkedAccount.cccd_masked) ?? "********"}
                    </span>
                    {linkedAccount.login_username ? (
                      <span className="font-mono text-foreground">
                        Username: {linkedAccount.login_username}
                      </span>
                    ) : null}
                  </div>

                  {linkedAccount.account_state === "PROVISIONING" && !indeterminateMsg ? (
                    <Alert
                      tone="warning"
                      role="status"
                      title="Tài khoản đang chờ đối soát"
                    >
                      <p>Tài khoản đang chờ đối soát trạng thái trước đó. Hệ thống sẽ đối soát lại khi gửi yêu cầu.</p>
                    </Alert>
                  ) : null}

                  {indeterminateMsg ? (
                    <div data-testid="worker-reset-indeterminate">
                      <Alert
                        tone="warning"
                        role="alert"
                        title="Đang chờ đối soát lần đặt lại trước"
                      >
                        <p>{indeterminateMsg}</p>
                      </Alert>
                    </div>
                  ) : null}

                  {errorMsg ? (
                    <Alert tone="error" role="alert" title="Không đặt lại được mật khẩu">
                      <p>{errorMsg}</p>
                    </Alert>
                  ) : null}

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor={newPasswordId} className="block text-sm font-medium text-foreground">
                        Mật khẩu mới
                      </label>
                      <button
                        type="button"
                        data-testid="worker-reset-use-default-pw"
                        disabled={submitting}
                        onClick={() => {
                          setNewPassword(WORKER_DEFAULT_INITIAL_PASSWORD);
                          setConfirmPassword(WORKER_DEFAULT_INITIAL_PASSWORD);
                          setErrorMsg(null);
                          setIndeterminateMsg(null);
                          idempotencyKeyRef.current = null;
                        }}
                        className="text-xs font-medium text-primary underline-offset-2 hover:underline disabled:opacity-50"
                      >
                        Dùng MK mặc định ({WORKER_DEFAULT_INITIAL_PASSWORD})
                      </button>
                    </div>
                    <div className="relative">
                      <input
                        id={newPasswordId}
                        type={showNew ? "text" : "password"}
                        autoComplete="new-password"
                        required
                        minLength={8}
                        disabled={submitting}
                        value={newPassword}
                        onChange={(e) => {
                          setNewPassword(e.target.value);
                          setErrorMsg(null);
                          setIndeterminateMsg(null);
                          idempotencyKeyRef.current = null;
                        }}
                        placeholder="Ít nhất 8 ký tự"
                        className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 pr-10 text-base sm:text-sm text-foreground outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-ring/40"
                      />
                      <button
                        type="button"
                        aria-label={showNew ? "Ẩn mật khẩu mới" : "Hiện mật khẩu mới"}
                        className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted hover:text-foreground"
                        onClick={() => setShowNew((v) => !v)}
                      >
                        {showNew ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor={confirmPasswordId} className="block text-sm font-medium text-foreground">
                      Xác nhận mật khẩu mới
                    </label>
                    <div className="relative">
                      <input
                        id={confirmPasswordId}
                        type={showConfirm ? "text" : "password"}
                        autoComplete="new-password"
                        required
                        minLength={8}
                        disabled={submitting}
                        value={confirmPassword}
                        onChange={(e) => {
                          setConfirmPassword(e.target.value);
                          setErrorMsg(null);
                          setIndeterminateMsg(null);
                          idempotencyKeyRef.current = null;
                        }}
                        placeholder="Nhập lại mật khẩu mới"
                        className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 pr-10 text-base sm:text-sm text-foreground outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-ring/40"
                      />
                      <button
                        type="button"
                        aria-label={showConfirm ? "Ẩn xác nhận mật khẩu mới" : "Hiện xác nhận mật khẩu mới"}
                        className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted hover:text-foreground"
                        onClick={() => setShowConfirm((v) => !v)}
                      >
                        {showConfirm ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
                      </button>
                    </div>
                  </div>

                  <p className="text-xs text-muted">
                    Đặt lại mật khẩu thành công sẽ thu hồi mọi phiên đăng nhập cũ của tài khoản NLĐ.
                  </p>

                  <div className="flex items-center justify-end gap-2 border-t border-border/70 pt-3">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={submitting}
                      onClick={() => onOpenChange(false)}
                    >
                      Hủy
                    </Button>
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      disabled={submitting}
                    >
                      {submitting ? "Đang đặt lại…" : "Đặt lại mật khẩu"}
                    </Button>
                  </div>
                </form>
              ) : null}
            </div>
          </Dialog.Content>
        ) : null}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function WorkerUsernameInlineManager({
  workerAccountId,
  currentUsername,
  canManage,
  onUpdated,
}: {
  workerAccountId: string;
  currentUsername: string | null;
  canManage: boolean;
  onUpdated: (nextUsername: string | null) => void;
}) {
  const notify = useNotify();
  const inputId = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(currentUsername ?? "");
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const validation = validateWorkerUsernameClient(draft);

  async function saveUsername(nextValue: string | null) {
    if (saving) return;
    setSaving(true);
    setErrorMsg(null);
    const res = await submitAdminSetWorkerUsername(workerAccountId, nextValue);
    setSaving(false);
    if (res.ok) {
      setEditing(false);
      setDraft(res.data.login_username ?? "");
      onUpdated(res.data.login_username);
      notify.success({
        title: res.data.login_username
          ? `Đã cập nhật username: ${res.data.login_username}`
          : "Đã xóa username tài khoản NLĐ",
      });
      return;
    }
    const safeMsg = sanitizeWorkerSensitiveText(res.message);
    setErrorMsg(safeMsg);
    notify.error({ title: safeMsg });
  }

  return (
    <div
      className="rounded-lg border border-border/70 bg-surface-muted/40 px-3 py-2 text-xs"
      data-testid="worker-account-username-row"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted">Username:</span>
          {currentUsername ? (
            <span
              data-testid="worker-account-username-value"
              className="font-mono font-semibold text-foreground"
            >
              {currentUsername}
            </span>
          ) : (
            <span data-testid="worker-account-username-value" className="text-muted">
              Chưa đặt
            </span>
          )}
        </div>
        {canManage && !editing ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="worker-username-edit-btn"
            onClick={() => {
              setDraft(currentUsername ?? "");
              setErrorMsg(null);
              setEditing(true);
            }}
          >
            <Pencil aria-hidden className="h-3 w-3" />
            {currentUsername ? "Đổi username" : "Đặt username"}
          </Button>
        ) : null}
      </div>

      {canManage && editing ? (
        <form
          className="mt-2 space-y-2 border-t border-border/60 pt-2"
          data-testid="worker-username-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!validation.ok) {
              setErrorMsg(validation.message);
              return;
            }
            void saveUsername(validation.normalized);
          }}
        >
          <div className="space-y-1">
            <label htmlFor={inputId} className="sr-only">
              Username tài khoản NLĐ
            </label>
            <input
              id={inputId}
              type="text"
              data-testid="worker-username-input"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              disabled={saving}
              maxLength={32}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setErrorMsg(null);
              }}
              placeholder="VD: nguyen.an_01"
              className="min-h-9 w-full rounded-lg border border-border bg-surface px-2.5 font-mono text-xs text-foreground outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-ring/40"
            />
            {draft.trim() !== "" && !validation.ok ? (
              <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                {validation.message}
              </p>
            ) : (
              <p className="text-[11px] text-muted">
                3–32 ký tự a-z, 0-9, ., _, - (không dấu, không khoảng trắng).
              </p>
            )}
          </div>
          {errorMsg ? (
            <p role="alert" className="text-xs text-red-600 dark:text-red-400">
              {errorMsg}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {currentUsername ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="worker-username-clear-btn"
                disabled={saving}
                onClick={() => void saveUsername(null)}
              >
                Xóa username
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={saving}
              onClick={() => {
                setEditing(false);
                setErrorMsg(null);
              }}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              data-testid="worker-username-save-btn"
              disabled={saving || !validation.ok}
            >
              {saving ? "Đang lưu…" : "Lưu"}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

function WorkerCccdInlineAdder({
  workerAccountId,
  canManage,
  onUpdated,
}: {
  workerAccountId: string;
  canManage: boolean;
  onUpdated: () => void;
}) {
  const notify = useNotify();
  const inputId = useId();
  const reasonId = useId();
  const [editing, setEditing] = useState(false);
  const [cccdInput, setCccdInput] = useState("");
  const [reasonInput, setReasonInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!canManage) return null;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    const normalized = normalizeWorkerLoginCccd(cccdInput);
    if (!normalized || normalized === "000000000000") {
      setErrorMsg("Số CCCD phải gồm đúng 12 chữ số hợp lệ.");
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    const res = await submitAdminCorrectWorkerCccd(workerAccountId, {
      new_cccd: normalized,
      reason: reasonInput.trim() || "Bổ sung CCCD cho tài khoản tự đăng ký",
      idempotency_key: newIdempotencyKey(),
    });
    setSaving(false);
    if (res.ok) {
      notify.success({ title: `Đã bổ sung CCCD (${res.data.cccd_masked})` });
      setEditing(false);
      setCccdInput("");
      setReasonInput("");
      onUpdated();
      return;
    }
    setErrorMsg(sanitizeWorkerSensitiveText(res.message));
  }

  return (
    <div
      className="rounded-lg border border-amber-500/35 bg-amber-50/60 px-2.5 py-2 text-xs dark:bg-amber-950/30"
      data-testid="worker-cccd-inline-adder"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-amber-900 dark:text-amber-100">
          Chưa cập nhật CCCD
        </span>
        {!editing ? (
          <button
            type="button"
            data-testid="worker-cccd-add-open-btn"
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-primary hover:underline"
            onClick={() => {
              setEditing(true);
              setErrorMsg(null);
            }}
          >
            <Pencil className="h-3 w-3" aria-hidden />
            Bổ sung CCCD
          </button>
        ) : null}
      </div>
      {editing ? (
        <form className="mt-2 space-y-2" onSubmit={(e) => void handleSubmit(e)}>
          <div className="space-y-1">
            <label htmlFor={inputId} className="block font-medium text-foreground">
              Số CCCD 12 số
            </label>
            <input
              id={inputId}
              type="text"
              inputMode="numeric"
              maxLength={16}
              disabled={saving}
              data-testid="worker-cccd-add-input"
              placeholder="Ví dụ: 001200012345"
              value={cccdInput}
              onChange={(e) => {
                setCccdInput(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              className="min-h-9 w-full rounded-md border border-border bg-surface px-2.5 font-mono text-xs text-foreground outline-none focus:border-primary"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={reasonId} className="block font-medium text-muted">
              Lý do (tùy chọn)
            </label>
            <input
              id={reasonId}
              type="text"
              maxLength={200}
              disabled={saving}
              value={reasonInput}
              onChange={(e) => setReasonInput(e.target.value)}
              placeholder="Bổ sung CCCD cho tài khoản tự đăng ký"
              className="min-h-9 w-full rounded-md border border-border bg-surface px-2.5 text-xs text-foreground outline-none focus:border-primary"
            />
          </div>
          {errorMsg ? (
            <p role="alert" className="text-red-600 dark:text-red-400">
              {errorMsg}
            </p>
          ) : null}
          <div className="flex items-center justify-end gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={saving}
              onClick={() => {
                setEditing(false);
                setErrorMsg(null);
              }}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              data-testid="worker-cccd-add-save-btn"
              disabled={saving}
            >
              {saving ? "Đang lưu…" : "Lưu CCCD"}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

export type WorkerAccountProvisionControlProps = {
  entryId?: string | null;
  entryVersion?: number | null;
  workerId?: string | null;
  profileVersion?: number | null;
  onReloadProfile: () => void;
  onProvisioned?: (entryId: string, workerId?: string | null) => void;
};

export function WorkerAccountProvisionControl({
  entryId,
  entryVersion,
  workerId,
  profileVersion,
  onReloadProfile,
  onProvisioned,
}: WorkerAccountProvisionControlProps) {
  const notify = useNotify();
  const sectionTitleId = useId();

  const [loadState, setLoadState] = useState<ProvisionLoadState>({ kind: "loading" });
  const [refreshTick, setRefreshTick] = useState(0);
  const [notice, setNotice] = useState<InlineNotice | null>(null);
  const [dialogTarget, setDialogTarget] =
    useState<WorkerAccountProvisionDialogTarget | null>(null);
  const [copiedNotice, setCopiedNotice] = useState(false);

  const resolvedWorkerId =
    typeof workerId === "string" && workerId.trim() !== "" ? workerId.trim() : null;
  const resolvedEntryId =
    typeof entryId === "string" && entryId.trim() !== "" ? entryId.trim() : null;

  useEffect(() => {
    if (!resolvedWorkerId && !resolvedEntryId) return;
    let cancelled = false;
    if (resolvedWorkerId) {
      void fetchWorkerProfileAccountStatus(resolvedWorkerId).then((res) => {
        if (cancelled) return;
        const mapped = mapClientStatusResult(res);
        setLoadState(
          mapped.kind === "ready"
            ? { kind: "ready", mode: "profile", status: mapped.status }
            : mapped,
        );
      });
    } else if (resolvedEntryId) {
      void fetchWorkerProvisionStatus(resolvedEntryId).then((res) => {
        if (cancelled) return;
        const mapped = mapClientStatusResult(res);
        setLoadState(
          mapped.kind === "ready"
            ? { kind: "ready", mode: "entry", status: mapped.status }
            : mapped,
        );
      });
    }
    return () => {
      cancelled = true;
    };
  }, [resolvedWorkerId, profileVersion, resolvedEntryId, entryVersion, refreshTick]);

  if ((!resolvedWorkerId && !resolvedEntryId) || (loadState.kind === "disabled" && notice === null)) {
    return null;
  }

  const isProfileMode =
    loadState.kind === "ready" ? loadState.mode === "profile" : Boolean(resolvedWorkerId);

  function openProvisionDialog(expectedVersion: number, isLinkingExisting: boolean) {
    if (!activeStatus || (!resolvedWorkerId && !resolvedEntryId)) return;
    setNotice(null);
    if (resolvedWorkerId) {
      setDialogTarget({
        mode: "profile",
        workerId: resolvedWorkerId,
        expectedVersion,
        displayName: activeStatus.display_name,
        workerCode: profileStatus?.worker_code ?? entryStatus?.worker_code ?? null,
        cccdMasked: activeStatus.existing_account?.cccd_masked ?? activeStatus.cccd_masked,
        isLinkingExisting,
      });
    } else if (resolvedEntryId) {
      setDialogTarget({
        mode: "entry",
        entryId: resolvedEntryId,
        expectedVersion,
        displayName: activeStatus.display_name,
        workerCode: entryStatus?.worker_code ?? null,
        cccdMasked: activeStatus.existing_account?.cccd_masked ?? activeStatus.cccd_masked,
        isLinkingExisting,
      });
    }
  }

  function handleReloadProfileClick() {
    setNotice(null);
    onReloadProfile();
  }

  const readyState = loadState.kind === "ready" ? loadState : null;
  const activeStatus = readyState ? readyState.status : null;
  const profileStatus = readyState?.mode === "profile" ? readyState.status : null;
  const entryStatus = readyState?.mode === "entry" ? readyState.status : null;
  const expectedProvisionVersion = profileStatus
    ? (profileVersion ?? profileStatus.profile_version)
    : entryStatus
      ? entryStatus.entry_version
      : 1;
  const isLinked = profileStatus
    ? profileStatus.account_linked
    : entryStatus
      ? entryStatus.entry_linked
      : false;
  const canManageUsername = activeStatus?.can_manage_username === true;
  const safeMaskedCccd = activeStatus
    ? maskWorkerCccdClient(
        activeStatus.existing_account?.cccd_masked ?? activeStatus.cccd_masked,
      )
    : null;
  const existingAccount = activeStatus?.existing_account ?? null;
  const isSelfRegisteredAccount =
    existingAccount?.account_origin === "SELF_REGISTERED";
  const accountMissingCccd = Boolean(
    existingAccount && (!existingAccount.cccd_masked || existingAccount.cccd_masked.trim() === ""),
  );
  const missingOrInvalidCccd = Boolean(
    activeStatus &&
      !existingAccount &&
      (!activeStatus.cccd_valid ||
        activeStatus.reconciliation_reasons.includes("MISSING_CCCD") ||
        activeStatus.reconciliation_reasons.includes("INVALID_CCCD")),
  );
  const isLocked = existingAccount?.account_state === "LOCKED";
  const isAlreadyLinked = Boolean(
    activeStatus &&
      activeStatus.ui_state === "ALREADY_CREATED" &&
      isLinked,
  );
  const isAlreadyCreatedUnlinkedActive = Boolean(
    activeStatus &&
      activeStatus.ui_state === "ALREADY_CREATED" &&
      !isLinked &&
      existingAccount?.account_state === "ACTIVE",
  );
  const isNotCreatedEligible = Boolean(
    activeStatus &&
      activeStatus.ui_state === "NOT_CREATED" &&
      activeStatus.cccd_valid,
  );
  const isNeedsReconciliation = Boolean(
    activeStatus &&
      activeStatus.ui_state === "NEEDS_RECONCILIATION" &&
      !missingOrInvalidCccd,
  );

  return (
    <section
      className={styles.documentSection}
      data-testid="worker-account-provision-section"
      aria-labelledby={sectionTitleId}
    >
      <h3 className={styles.documentTitle} id={sectionTitleId}>
        Tài khoản Cổng NLĐ
      </h3>

      {loadState.kind === "loading" ? (
        <p role="status" className={styles.documentStatus}>
          Đang kiểm tra trạng thái tài khoản NLĐ…
        </p>
      ) : null}

      {loadState.kind === "forbidden" ? (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="neutral" dot>
              Không có quyền
            </StatusBadge>
          </div>
          <Alert tone="warning" title="Không đủ quyền thao tác tài khoản NLĐ">
            <p>Người xem hiện tại không đủ quyền tạo hoặc xem tài khoản NLĐ.</p>
          </Alert>
        </div>
      ) : null}

      {loadState.kind === "session_expired" ? (
        <Alert tone="warning" role="alert" title="Phiên đăng nhập đã hết hạn">
          <p>{loadState.message}</p>
        </Alert>
      ) : null}

      {loadState.kind === "error" ? (
        <div className="space-y-2.5">
          <Alert tone="error" role="alert" title="Không tải được trạng thái tài khoản NLĐ">
            <p>{loadState.message}</p>
          </Alert>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setLoadState({ kind: "loading" });
                setNotice(null);
                setRefreshTick((value) => value + 1);
              }}
            >
              <RefreshCw aria-hidden className="h-3.5 w-3.5" />
              Thử lại
            </Button>
          </div>
        </div>
      ) : null}

      {activeStatus ? (
        <div className="space-y-3">
          {missingOrInvalidCccd ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone="warning" dot>
                  Thiếu CCCD hợp lệ
                </StatusBadge>
              </div>
              <Alert tone="warning" title="Hồ sơ thiếu số CCCD 12 chữ số hợp lệ">
                <p>
                  Cần cập nhật đủ 12 số CCCD hợp lệ trên hồ sơ trước khi cấp tài khoản Cổng NLĐ.
                </p>
                {activeStatus.reconciliation_reasons.length > 0 ? (
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs">
                    {activeStatus.reconciliation_reasons.map((reason) => (
                      <li key={reason}>{describeReconciliationReason(reason)}</li>
                    ))}
                  </ul>
                ) : null}
              </Alert>
            </div>
          ) : null}

          {isNeedsReconciliation ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone="danger" dot>
                  Cần đối soát hồ sơ
                </StatusBadge>
                {safeMaskedCccd ? (
                  <span className="font-mono text-xs text-muted">
                    CCCD: {safeMaskedCccd}
                  </span>
                ) : null}
              </div>
              <Alert tone="warning" role="alert" title="Hồ sơ cần đối soát trước khi cấp tài khoản">
                <ul className="list-disc space-y-0.5 pl-4 text-xs">
                  {activeStatus.reconciliation_reasons.map((reason) => (
                    <li key={reason}>{describeReconciliationReason(reason)}</li>
                  ))}
                </ul>
              </Alert>
            </div>
          ) : null}

          {!missingOrInvalidCccd && !isNeedsReconciliation && isLocked && existingAccount ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone="danger" dot>
                  <Lock className="h-3 w-3" aria-hidden />
                  Đã khóa
                </StatusBadge>
                {safeMaskedCccd ? (
                  <span className="font-mono text-xs text-muted">
                    CCCD: {safeMaskedCccd}
                  </span>
                ) : null}
              </div>
              <WorkerUsernameInlineManager
                key={`${existingAccount.worker_account_id}:${existingAccount.login_username ?? ""}`}
                workerAccountId={existingAccount.worker_account_id}
                currentUsername={existingAccount.login_username ?? null}
                canManage={canManageUsername}
                onUpdated={() => setRefreshTick((value) => value + 1)}
              />
              <Alert tone="error" role="alert" title="Tài khoản NLĐ đang bị khóa">
                <p>
                  {existingAccount.lock_reason
                    ? `Lý do khóa: ${existingAccount.lock_reason}`
                    : "Tài khoản gắn với CCCD này hiện đang bị khóa. Liên hệ quản trị viên để mở khóa."}
                </p>
              </Alert>
            </div>
          ) : null}

          {!missingOrInvalidCccd && !isNeedsReconciliation && !isLocked && isAlreadyLinked && existingAccount ? (
            <div className="space-y-2" data-testid="worker-account-already-created">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge
                  tone={ACCOUNT_STATE_BADGES[existingAccount.account_state].tone}
                  dot
                >
                  {ACCOUNT_STATE_BADGES[existingAccount.account_state].label}
                </StatusBadge>
                <StatusBadge tone="success">
                  {profileStatus ? "Đã có tài khoản" : "Đã có tài khoản & đã gắn đợt"}
                </StatusBadge>
                {isSelfRegisteredAccount ? (
                  <StatusBadge tone="info" dataTestId="worker-account-origin-self-registered">
                    Tự đăng ký
                  </StatusBadge>
                ) : null}
                {safeMaskedCccd && !accountMissingCccd ? (
                  <span className="font-mono text-xs text-muted">
                    CCCD: {safeMaskedCccd}
                  </span>
                ) : (
                  <StatusBadge tone="warning" dataTestId="worker-account-missing-cccd-badge">
                    Chưa cập nhật CCCD
                  </StatusBadge>
                )}
              </div>
              {accountMissingCccd ? (
                <WorkerCccdInlineAdder
                  workerAccountId={existingAccount.worker_account_id}
                  canManage={canManageUsername}
                  onUpdated={() => {
                    setRefreshTick((value) => value + 1);
                    onReloadProfile();
                  }}
                />
              ) : null}
              <WorkerUsernameInlineManager
                key={`${existingAccount.worker_account_id}:${existingAccount.login_username ?? ""}`}
                workerAccountId={existingAccount.worker_account_id}
                currentUsername={existingAccount.login_username ?? null}
                canManage={canManageUsername}
                onUpdated={() => setRefreshTick((value) => value + 1)}
              />
              <p className={styles.documentStatus}>
                Tài khoản NLĐ của{" "}
                <strong className="font-medium text-foreground">
                  {sanitizeWorkerSensitiveText(existingAccount.display_name)}
                </strong>{" "}
                {profileStatus ? (
                  <>
                    gắn với hồ sơ gốc{" "}
                    <strong className="font-mono font-medium text-foreground">
                      {profileStatus.worker_code}
                    </strong>{" "}
                    ({existingAccount.verified_episode_count} đợt làm việc xác minh).
                  </>
                ) : (
                  <>đã gắn {existingAccount.verified_episode_count} đợt làm việc xác minh.</>
                )}{" "}
                NLĐ đăng nhập tại <span className="font-mono font-medium">/login</span> (mục{" "}
                <strong>NLĐ</strong>) bằng Số CCCD, mã NLĐ hoặc username.
              </p>
            </div>
          ) : null}

          {!missingOrInvalidCccd &&
          !isNeedsReconciliation &&
          !isLocked &&
          isAlreadyCreatedUnlinkedActive &&
          existingAccount ? (
            <div className="space-y-2.5" data-testid="worker-account-unlinked-existing">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone="info" dot>
                    Đã có tài khoản NLĐ
                  </StatusBadge>
                  {safeMaskedCccd ? (
                    <span className="font-mono text-xs text-muted">
                      CCCD: {safeMaskedCccd}
                    </span>
                  ) : null}
                </div>
                {activeStatus.can_provision ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => openProvisionDialog(expectedProvisionVersion, true)}
                  >
                    <UserPlus aria-hidden className="h-3.5 w-3.5" />
                    {isProfileMode
                      ? "Liên kết tài khoản với hồ sơ gốc"
                      : "Gắn đợt này vào tài khoản NLĐ"}
                  </Button>
                ) : null}
              </div>
              <WorkerUsernameInlineManager
                key={`${existingAccount.worker_account_id}:${existingAccount.login_username ?? ""}`}
                workerAccountId={existingAccount.worker_account_id}
                currentUsername={existingAccount.login_username ?? null}
                canManage={canManageUsername}
                onUpdated={() => setRefreshTick((value) => value + 1)}
              />
              {activeStatus.can_provision ? (
                <p className={styles.documentStatus}>
                  CCCD này đã có tài khoản đang hoạt động ({existingAccount.verified_episode_count}{" "}
                  đợt). Bấm để{" "}
                  {isProfileMode
                    ? "gắn tài khoản vào hồ sơ gốc hiện có."
                    : "gắn thêm đợt làm việc này vào tài khoản hiện có."}
                </p>
              ) : (
                <Alert tone="warning" title="Không đủ quyền gắn đợt làm việc">
                  <p>Người xem hiện tại chỉ được xem, không có quyền cấp/gắn tài khoản NLĐ.</p>
                </Alert>
              )}
            </div>
          ) : null}

          {!missingOrInvalidCccd && isNotCreatedEligible ? (
            <div className="space-y-2.5" data-testid="worker-account-not-created">
              {activeStatus.can_provision ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge tone="neutral" dot>
                        Chưa cấp tài khoản
                      </StatusBadge>
                      {safeMaskedCccd ? (
                        <span className="font-mono text-xs text-muted">
                          CCCD: {safeMaskedCccd}
                        </span>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => openProvisionDialog(expectedProvisionVersion, false)}
                    >
                      <UserPlus aria-hidden className="h-3.5 w-3.5" />
                      Tạo tài khoản NLĐ
                    </Button>
                  </div>
                  <p className={styles.documentStatus}>
                    Tự đối chiếu CCCD (hoặc CCCD bản gốc ngoài BI nếu hồ sơ thiếu ảnh) trước khi
                    bấm <strong>Tạo tài khoản NLĐ</strong>.
                  </p>
                </>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone="neutral" dot>
                      Không có quyền
                    </StatusBadge>
                    {safeMaskedCccd ? (
                      <span className="font-mono text-xs text-muted">
                        CCCD: {safeMaskedCccd}
                      </span>
                    ) : null}
                  </div>
                  <Alert tone="warning" title="Không đủ quyền tạo tài khoản NLĐ">
                    <p>Người xem hiện tại không đủ quyền tạo tài khoản NLĐ.</p>
                  </Alert>
                </div>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {notice?.kind === "stale_profile" ? (
        <div className="mt-3" data-testid="worker-provision-stale-conflict">
          <Alert tone="warning" role="alert" title="Hồ sơ vừa thay đổi trong lúc xem">
            <p>
              {notice.message}
              {notice.currentVersion !== undefined
                ? ` (Phiên bản hiện tại: v${notice.currentVersion}).`
                : ""}
            </p>
            <div className="mt-2.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleReloadProfileClick}
              >
                <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                Tải lại hồ sơ
              </Button>
            </div>
          </Alert>
        </div>
      ) : null}

      {notice?.kind === "reconciliation" ? (
        <div className="mt-3">
          <Alert tone="warning" role="alert" title="Cần đối soát hồ sơ trước khi tạo">
            <p>{notice.message}</p>
            {notice.reasons.length > 0 ? (
              <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs">
                {notice.reasons.map((reason) => (
                  <li key={reason}>{describeReconciliationReason(reason)}</li>
                ))}
              </ul>
            ) : null}
          </Alert>
        </div>
      ) : null}

      {notice?.kind === "error" ? (
        <div className="mt-3">
          <Alert tone="error" role="alert" title="Không thể tạo tài khoản NLĐ">
            <p>{notice.message}</p>
          </Alert>
        </div>
      ) : null}

      {notice?.kind === "success" ? (
        <div
          className="mt-3 space-y-2 rounded-lg border border-status-success-border bg-status-success-bg p-3 text-sm text-status-success-text"
          data-testid="worker-provision-handover"
          role="status"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              <CheckCircle2 aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 space-y-1">
                <p className="font-semibold">
                  {notice.result.mode === "ALREADY_ACTIVE"
                    ? isProfileMode
                      ? notice.result.worker_code
                        ? `Đã có tài khoản gắn với hồ sơ gốc ${notice.result.worker_code}`
                        : "Đã có tài khoản NLĐ"
                      : "Đã gắn đợt làm việc vào tài khoản NLĐ"
                    : "Đã tạo tài khoản Cổng NLĐ thành công"}
                </p>
                <p className="text-xs">
                  Họ tên:{" "}
                  <strong>{sanitizeWorkerSensitiveText(notice.result.display_name)}</strong>
                  {notice.result.worker_code || profileStatus?.worker_code ? (
                    <>
                      {" · "}Mã NLĐ:{" "}
                      <strong className="font-mono">
                        {notice.result.worker_code ?? profileStatus?.worker_code}
                      </strong>
                    </>
                  ) : null}
                  {notice.result.login_username ? (
                    <>
                      {" · "}Username:{" "}
                      <strong className="font-mono">{notice.result.login_username}</strong>
                    </>
                  ) : null}
                  {" · "}CCCD:{" "}
                  <span className="font-mono font-medium">
                    {maskWorkerCccdClient(notice.result.cccd_masked) ?? "********"}
                  </span>
                  {notice.result.mode === "PROVISION_AUTH" ? (
                    <>
                      {" · "}MK mặc định:{" "}
                      <strong className="font-mono">
                        {notice.result.initial_password ?? WORKER_DEFAULT_INITIAL_PASSWORD}
                      </strong>
                    </>
                  ) : null}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                const text = buildWorkerCredentialsCopyText({
                  displayName: notice.result.display_name,
                  cccdMasked: notice.result.cccd_masked,
                  workerCode:
                    notice.result.worker_code ?? profileStatus?.worker_code ?? null,
                  loginUsername: notice.result.login_username ?? null,
                  initialPassword:
                    notice.result.mode === "PROVISION_AUTH"
                      ? (notice.result.initial_password ?? WORKER_DEFAULT_INITIAL_PASSWORD)
                      : null,
                });
                void copyTextToClipboard(text).then(() => {
                  setCopiedNotice(true);
                  notify.success({ title: "Đã sao chép thông tin tài khoản NLĐ" });
                  setTimeout(() => setCopiedNotice(false), 2500);
                });
              }}
            >
              {copiedNotice ? "Đã sao chép" : "Sao chép"}
            </Button>
          </div>
          {notice.result.resumed ? (
            <p className="flex items-center gap-1.5 text-xs opacity-90">
              <ShieldAlert aria-hidden className="h-3.5 w-3.5 shrink-0" />
              Đã khôi phục hoàn tất yêu cầu cấp tài khoản đang chờ trước đó.
            </p>
          ) : null}
        </div>
      ) : null}

      <WorkerAccountProvisionDialog
        target={dialogTarget}
        canSetUsername={canManageUsername}
        onOpenChange={(open) => {
          if (!open) setDialogTarget(null);
        }}
        onSuccess={(result) => {
          setNotice({ kind: "success", result });
          onProvisioned?.(resolvedEntryId ?? "", resolvedWorkerId ?? result.worker_id ?? null);
          onReloadProfile();
          setRefreshTick((value) => value + 1);
        }}
        onStaleProfile={(message, currentVersion) => {
          setDialogTarget(null);
          setNotice({
            kind: "stale_profile",
            message,
            ...(currentVersion !== undefined ? { currentVersion } : {}),
          });
        }}
        onReconciliationRequired={(message, reasons) => {
          setNotice({ kind: "reconciliation", message, reasons });
          setRefreshTick((value) => value + 1);
        }}
        onAlreadyProvisionedOrLocked={() => {
          setRefreshTick((value) => value + 1);
        }}
      />
    </section>
  );
}

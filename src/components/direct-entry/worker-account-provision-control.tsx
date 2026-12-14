"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CheckCircle2, Eye, EyeOff, KeyRound, Lock, RefreshCw, ShieldAlert, UserPlus } from "lucide-react";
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
  submitAdminResetWorkerPassword,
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
  describeReconciliationReason,
  maskWorkerCccdClient,
  sanitizeWorkerSensitiveText,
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

export function WorkerAccountQuickCreate({
  row,
  className,
  onCreated,
  onResetPassword,
}: {
  row: Pick<
    WorkerDirectoryRow,
    | "entry_id"
    | "entry_version"
    | "display_name"
    | "worker_account_state"
    | "can_reset_worker_password"
    | "worker_id"
    | "worker_profile_version"
  >;
  className: string;
  onCreated: (entryId: string, verifiedLink?: boolean, workerId?: string | null) => void;
  onResetPassword?: (row: Pick<WorkerDirectoryRow, "entry_id" | "entry_version" | "display_name">, opener: HTMLElement | null) => void;
}) {
  const notify = useNotify();
  const [submitting, setSubmitting] = useState(false);
  const state = row.worker_account_state;

  if (row.can_reset_worker_password === true) {
    const resetLabel = "Đặt lại mật khẩu";
    return (
      <button
        type="button"
        className={className}
        data-account-action="reset-password"
        aria-label={`${resetLabel} — ${row.display_name}`}
        onClick={(event) => onResetPassword?.(row, event.currentTarget)}
      >
        {resetLabel}
      </button>
    );
  }

  if (state === undefined || state === "EXISTS") return null;
  const label = state === "MISSING_CCCD"
    ? "Thiếu CCCD"
    : submitting ? "Đang tạo…" : "Tạo tài khoản";

  async function createAccount() {
    if (submitting || state !== "AVAILABLE") return;
    setSubmitting(true);
    const useRootProfile = Boolean(row.worker_id && row.worker_profile_version);
    const result = useRootProfile
      ? await submitWorkerProfileAccountProvision(row.worker_id as string, {
          expected_profile_version: row.worker_profile_version as number,
          idempotency_key: newIdempotencyKey(),
        })
      : await submitWorkerAccountProvision(row.entry_id, {
          expected_entry_version: row.entry_version,
          idempotency_key: newIdempotencyKey(),
        });
    setSubmitting(false);

    if (result.ok) {
      const targetWorkerId = result.data.worker_id ?? row.worker_id ?? null;
      onCreated(row.entry_id, true, targetWorkerId);
      const successTitle =
        result.data.mode === "ALREADY_ACTIVE"
          ? useRootProfile
            ? result.data.worker_code
              ? `Tài khoản NLĐ đã gắn với hồ sơ gốc ${result.data.worker_code}`
              : "Tài khoản NLĐ đã gắn với hồ sơ gốc"
            : "Đã gắn đợt làm việc vào tài khoản NLĐ"
          : "Đã tạo tài khoản NLĐ";
      notify.success({ title: successTitle });
    } else {
      if (result.kind === "already_provisioned" || result.kind === "account_locked") {
        onCreated(row.entry_id, false, row.worker_id ?? null);
      }
      const errorTitle =
        result.kind === "stale_profile"
          ? "Hồ sơ vừa thay đổi. Tải lại danh sách rồi thử lại."
          : result.kind === "reconciliation_required" && result.reasons.length > 0
            ? result.reasons.map(describeReconciliationReason).join(" ")
            : sanitizeWorkerSensitiveText(result.message);
      notify.error({ title: errorTitle });
    }
  }

  return (
    <button
      type="button"
      className={className}
      disabled={state !== "AVAILABLE" || submitting}
      data-account-action={state === "MISSING_CCCD" ? "missing-cccd" : "provision"}
      aria-label={`${label} — ${row.display_name}`}
      title={state === "AVAILABLE" ? "Tự đối chiếu CCCD trước khi tạo tài khoản" : undefined}
      onClick={() => void createAccount()}
    >
      {label}
    </button>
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
      // Keep the same idempotency_key so retrying reconciles the pending Auth reset safely.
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
                    <label htmlFor={newPasswordId} className="block text-sm font-medium text-foreground">
                      Mật khẩu mới
                    </label>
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
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<InlineNotice | null>(null);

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

  async function handleDirectProvision(expectedVersion: number, isLinkingExisting: boolean) {
    if (submitting || (!resolvedWorkerId && !resolvedEntryId)) return;
    setSubmitting(true);
    setNotice(null);

    const res = resolvedWorkerId
      ? await submitWorkerProfileAccountProvision(resolvedWorkerId, {
          expected_profile_version: expectedVersion,
          reason: null,
          idempotency_key: newIdempotencyKey(),
        })
      : await submitWorkerAccountProvision(resolvedEntryId as string, {
          expected_entry_version: expectedVersion,
          reason: null,
          idempotency_key: newIdempotencyKey(),
        });

    setSubmitting(false);

    if (res.ok) {
      const targetWorkerCode =
        res.data.worker_code ??
        (loadState.kind === "ready" && loadState.mode === "profile"
          ? loadState.status.worker_code
          : null);
      const toastTitle =
        res.data.mode === "ALREADY_ACTIVE" || isLinkingExisting
          ? resolvedWorkerId
            ? targetWorkerCode
              ? `Đã có tài khoản gắn với hồ sơ gốc ${targetWorkerCode}`
              : "Đã có tài khoản NLĐ"
            : "Đã gắn đợt làm việc vào tài khoản NLĐ"
          : "Đã tạo tài khoản NLĐ";
      notify.success({ title: toastTitle });
      setNotice({ kind: "success", result: res.data });
      onProvisioned?.(resolvedEntryId ?? "", resolvedWorkerId ?? res.data.worker_id ?? null);
      onReloadProfile();
      setRefreshTick((value) => value + 1);
      return;
    }

    if (res.kind === "stale_profile") {
      setNotice({
        kind: "stale_profile",
        message: sanitizeWorkerSensitiveText(res.message),
        ...(res.current_version !== undefined
          ? { currentVersion: res.current_version }
          : {}),
      });
      return;
    }

    if (res.kind === "reconciliation_required") {
      setNotice({
        kind: "reconciliation",
        message: sanitizeWorkerSensitiveText(res.message),
        reasons: res.reasons,
      });
      setRefreshTick((value) => value + 1);
      return;
    }

    if (
      res.kind === "already_provisioned" ||
      res.kind === "account_locked"
    ) {
      setRefreshTick((value) => value + 1);
    }

    const safeMessage = sanitizeWorkerSensitiveText(res.message);
    setNotice({ kind: "error", message: safeMessage });
    notify.error({ title: safeMessage });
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
  const safeMaskedCccd = activeStatus
    ? maskWorkerCccdClient(
        activeStatus.existing_account?.cccd_masked ?? activeStatus.cccd_masked,
      )
    : null;
  const missingOrInvalidCccd = Boolean(
    activeStatus &&
      (!activeStatus.cccd_valid ||
        activeStatus.reconciliation_reasons.includes("MISSING_CCCD") ||
        activeStatus.reconciliation_reasons.includes("INVALID_CCCD")),
  );
  const existingAccount = activeStatus?.existing_account ?? null;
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
                {safeMaskedCccd ? (
                  <span className="font-mono text-xs text-muted">
                    CCCD: {safeMaskedCccd}
                  </span>
                ) : null}
              </div>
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
                <strong>NLĐ</strong>) bằng Số CCCD 12 số.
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
                    disabled={submitting}
                    onClick={() =>
                      void handleDirectProvision(expectedProvisionVersion, true)
                    }
                  >
                    <UserPlus aria-hidden className="h-3.5 w-3.5" />
                    {submitting
                      ? "Đang gắn…"
                      : isProfileMode
                        ? "Liên kết tài khoản với hồ sơ gốc"
                        : "Gắn đợt này vào tài khoản NLĐ"}
                  </Button>
                ) : null}
              </div>
              {activeStatus.can_provision ? (
                <p className={styles.documentStatus}>
                  CCCD này đã có tài khoản đang hoạt động ({existingAccount.verified_episode_count}{" "}
                  đợt). Đối chiếu CCCD và bấm để{" "}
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
                      disabled={submitting}
                      onClick={() =>
                        void handleDirectProvision(expectedProvisionVersion, false)
                      }
                    >
                      <UserPlus aria-hidden className="h-3.5 w-3.5" />
                      {submitting ? "Đang tạo…" : "Tạo tài khoản NLĐ"}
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
          className="mt-3 space-y-2.5 rounded-lg border border-status-success-border bg-status-success-bg p-3 text-sm text-status-success-text"
          data-testid="worker-provision-handover"
          role="status"
        >
          <div className="flex items-start gap-2">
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
                <strong>{sanitizeWorkerSensitiveText(notice.result.display_name)}</strong> ·
                {notice.result.worker_code || profileStatus?.worker_code ? (
                  <>
                    {" "}Tài khoản gắn với hồ sơ gốc{" "}
                    <strong className="font-mono">
                      {notice.result.worker_code ?? profileStatus?.worker_code}
                    </strong>{" "}
                    ·
                  </>
                ) : null}{" "}
                CCCD:{" "}
                <span className="font-mono font-medium">
                  {maskWorkerCccdClient(notice.result.cccd_masked) ?? "********"}
                </span>
              </p>
            </div>
          </div>
          <ol className="list-decimal space-y-1 pl-5 text-xs">
            <li>
              Hướng dẫn NLĐ mở màn <span className="font-mono font-medium">/login</span> và
              chọn mục <strong>NLĐ</strong>.
            </li>
            <li>
              {notice.result.mode === "PROVISION_AUTH" ? (
                <>
                  Mật khẩu khởi tạo được hệ thống sinh ngẫu nhiên (không dùng mật khẩu mặc
                  định và không hiển thị tại đây). Hãy bấm{" "}
                  <strong>Đặt lại mật khẩu</strong> để thiết lập mật khẩu bàn giao cho NLĐ
                  trước khi đăng nhập bằng đủ <strong>12 số CCCD</strong> (giữ nguyên số{" "}
                  <span className="font-mono">0</span> đầu).
                </>
              ) : (
                <>
                  Nhập đủ <strong>12 số CCCD</strong> (giữ nguyên số{" "}
                  <span className="font-mono">0</span> đầu) và mật khẩu bàn giao nội bộ; hệ
                  thống không hiển thị mật khẩu tại đây.
                </>
              )}
            </li>
            <li>
              Nhắc NLĐ vào mục <strong>Tài khoản</strong> để chủ động đổi mật khẩu riêng khi sử
              dụng lần đầu.
            </li>
          </ol>
          {notice.result.resumed ? (
            <p className="flex items-center gap-1.5 text-xs opacity-90">
              <ShieldAlert aria-hidden className="h-3.5 w-3.5 shrink-0" />
              Đã khôi phục hoàn tất yêu cầu cấp tài khoản đang chờ trước đó.
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

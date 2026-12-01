"use client";

import { useEffect, useId, useState } from "react";
import { CheckCircle2, Lock, RefreshCw, ShieldAlert, UserPlus } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import type { WorkerDirectoryRow } from "@/lib/direct-entry/worker-directory-contract";
import { newIdempotencyKey } from "@/lib/direct-entry/project-operations-model";
import {
  fetchWorkerProvisionStatus,
  submitWorkerAccountProvision,
  type WorkerAccountState,
  type WorkerEntryAccountStatusDto,
  type WorkerPortalClientResult,
  type WorkerProvisionResponseDto,
} from "@/lib/worker-portal/client";
import {
  describeReconciliationReason,
  maskWorkerCccdClient,
  sanitizeWorkerSensitiveText,
} from "@/lib/worker-portal/ui-helpers";
import styles from "./direct-entry-shell.module.css";

const ACCOUNT_STATE_BADGES: Readonly<
  Record<WorkerAccountState, { readonly label: string; readonly tone: BadgeTone }>
> = Object.freeze({
  PROVISIONING: { label: "Đang khởi tạo", tone: "info" },
  ACTIVE: { label: "Đang hoạt động", tone: "success" },
  LOCKED: { label: "Đã khóa", tone: "danger" },
});

type LoadState =
  | { kind: "loading" }
  | { kind: "disabled" }
  | { kind: "forbidden"; message: string }
  | { kind: "session_expired"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; status: WorkerEntryAccountStatusDto };

type InlineNotice =
  | {
      kind: "success";
      result: WorkerProvisionResponseDto;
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

function mapStatusLoadResult(
  res: WorkerPortalClientResult<WorkerEntryAccountStatusDto>,
): LoadState {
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
}: {
  row: Pick<WorkerDirectoryRow, "entry_id" | "entry_version" | "display_name" | "worker_account_state">;
  className: string;
  onCreated: (entryId: string) => void;
}) {
  const notify = useNotify();
  const [submitting, setSubmitting] = useState(false);
  const state = row.worker_account_state;
  if (state === undefined) return null;

  const label = state === "MISSING_CCCD" ? "Thiếu CCCD"
    : state === "EXISTS" ? "Đã có tài khoản"
      : submitting ? "Đang tạo…" : "Tạo tài khoản đăng nhập";

  async function createAccount() {
    if (submitting || state !== "AVAILABLE") return;
    setSubmitting(true);
    const result = await submitWorkerAccountProvision(row.entry_id, {
      expected_entry_version: row.entry_version,
      idempotency_key: newIdempotencyKey(),
    });
    setSubmitting(false);

    if (result.ok) {
      onCreated(row.entry_id);
      notify.success({ title: result.data.mode === "ALREADY_ACTIVE"
        ? "Đã gắn đợt làm việc vào tài khoản NLĐ"
        : "Đã tạo tài khoản NLĐ" });
    } else {
      if (result.kind === "already_provisioned" || result.kind === "account_locked") {
        onCreated(row.entry_id);
      }
      notify.error({ title: result.kind === "stale_profile"
        ? "Hồ sơ vừa thay đổi. Tải lại danh sách rồi thử lại."
        : sanitizeWorkerSensitiveText(result.message) });
    }
  }

  return (
    <button
      type="button"
      className={className}
      disabled={state !== "AVAILABLE" || submitting}
      aria-label={`${label} — ${row.display_name}`}
      title={state === "AVAILABLE" ? "Tự đối chiếu CCCD trước khi tạo tài khoản" : undefined}
      onClick={() => void createAccount()}
    >
      {label}
    </button>
  );
}

export type WorkerAccountProvisionControlProps = {
  entryId: string;
  entryVersion: number;
  onReloadProfile: () => void;
  onProvisioned?: (entryId: string) => void;
};

export function WorkerAccountProvisionControl({
  entryId,
  entryVersion,
  onReloadProfile,
  onProvisioned,
}: WorkerAccountProvisionControlProps) {
  const notify = useNotify();
  const sectionTitleId = useId();

  const [loadState, setLoadState] = useState<LoadState>({ kind: "loading" });
  const [refreshTick, setRefreshTick] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<InlineNotice | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchWorkerProvisionStatus(entryId).then((res) => {
      if (cancelled) return;
      setLoadState(mapStatusLoadResult(res));
    });
    return () => {
      cancelled = true;
    };
  }, [entryId, entryVersion, refreshTick]);

  if (loadState.kind === "disabled" && notice === null) {
    return null;
  }

  async function handleDirectProvision(expectedVersion: number, isLinkingExisting: boolean) {
    if (submitting) return;
    setSubmitting(true);
    setNotice(null);

    const res = await submitWorkerAccountProvision(entryId, {
      expected_entry_version: expectedVersion,
      reason: null,
      idempotency_key: newIdempotencyKey(),
    });

    setSubmitting(false);

    if (res.ok) {
      const toastTitle =
        res.data.mode === "ALREADY_ACTIVE" || isLinkingExisting
          ? "Đã gắn đợt làm việc vào tài khoản NLĐ"
          : "Đã tạo tài khoản NLĐ";
      notify.success({ title: toastTitle });
      setNotice({ kind: "success", result: res.data });
      onProvisioned?.(entryId);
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

  const activeStatus = loadState.kind === "ready" ? loadState.status : null;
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
      activeStatus.entry_linked,
  );
  const isAlreadyCreatedUnlinkedActive = Boolean(
    activeStatus &&
      activeStatus.ui_state === "ALREADY_CREATED" &&
      !activeStatus.entry_linked &&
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
                <StatusBadge tone="success">Đã có tài khoản &amp; đã gắn đợt</StatusBadge>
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
                đã gắn {existingAccount.verified_episode_count} đợt làm việc xác minh. NLĐ đăng
                nhập tại <span className="font-mono font-medium">/login</span> (mục{" "}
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
                      void handleDirectProvision(activeStatus.entry_version, true)
                    }
                  >
                    <UserPlus aria-hidden className="h-3.5 w-3.5" />
                    {submitting
                      ? "Đang gắn đợt…"
                      : "Gắn đợt này vào tài khoản NLĐ"}
                  </Button>
                ) : null}
              </div>
              {activeStatus.can_provision ? (
                <p className={styles.documentStatus}>
                  CCCD này đã có tài khoản đang hoạt động ({existingAccount.verified_episode_count}{" "}
                  đợt). Đối chiếu CCCD và bấm để gắn thêm đợt làm việc này vào tài khoản hiện có.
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
                        void handleDirectProvision(activeStatus.entry_version, false)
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
                  ? "Đã gắn đợt làm việc vào tài khoản NLĐ"
                  : "Đã tạo tài khoản Cổng NLĐ thành công"}
              </p>
              <p className="text-xs">
                Họ tên:{" "}
                <strong>{sanitizeWorkerSensitiveText(notice.result.display_name)}</strong> ·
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
              Nhập đủ <strong>12 số CCCD</strong> (giữ nguyên số <span className="font-mono">0</span>{" "}
              đầu) và mật khẩu bàn giao nội bộ; hệ thống không hiển thị mật khẩu tại đây.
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

"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { RefreshCw, UserPlus } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { newIdempotencyKey } from "@/lib/direct-entry/project-operations-model";
import {
  fetchWorkerProvisionStatus,
  submitWorkerAccountProvision,
  type WorkerPortalClientResult,
} from "@/lib/worker-portal/client";
import {
  maskWorkerCccd,
  sanitizeWorkerSensitiveText,
  type WorkerAccountState,
  type WorkerEntryProvisionStatus,
  type WorkerProvisionResult,
  type WorkerVerificationSummary,
} from "@/lib/worker-portal/contract";
import styles from "./direct-entry-shell.module.css";

const WORKER_ACCOUNT_STATE_META: Readonly<
  Record<WorkerAccountState, { readonly label: string; readonly tone: BadgeTone }>
> = Object.freeze({
  UNPROVISIONED: { label: "Chưa cấp tài khoản", tone: "neutral" },
  ACTIVE_MUST_CHANGE_PASSWORD: { label: "Chờ đổi mật khẩu", tone: "info" },
  ACTIVE: { label: "Đang hoạt động", tone: "success" },
  SUSPENDED: { label: "Tạm khóa", tone: "danger" },
});

type LoadState =
  | { kind: "loading" }
  | { kind: "disabled" }
  | { kind: "forbidden"; message: string }
  | { kind: "session_expired"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; status: WorkerEntryProvisionStatus };

type DialogState =
  | { kind: "confirm"; idempotencyKey: string }
  | { kind: "result"; result: WorkerProvisionResult };

export function maskWorkerPhone(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const digits = value.replace(/[^0-9]/g, "");
  if (digits.length < 4) return null;
  return `••••••${digits.slice(-4)}`;
}

function formatVerificationDate(value: string | null | undefined): string {
  if (!value || value.trim() === "") return "Chưa khai báo";
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  return sanitizeWorkerSensitiveText(value);
}

function mapStatusLoadResult(
  res: WorkerPortalClientResult<WorkerEntryProvisionStatus>,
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
      return { kind: "session_expired", message: sanitizeWorkerSensitiveText(res.message) };
    default:
      return { kind: "error", message: sanitizeWorkerSensitiveText(res.message) };
  }
}

function resolveVerificationSummary(
  statusSummary: WorkerVerificationSummary | undefined,
  fallbackSummary: WorkerVerificationSummary,
): WorkerVerificationSummary {
  const displayName =
    statusSummary?.display_name?.trim() || fallbackSummary.display_name || "Chưa khai báo";
  const employeeCode =
    statusSummary?.employee_code?.trim() || fallbackSummary.employee_code || "Chưa khai báo";
  const projectDisplay =
    statusSummary?.project_display?.trim() || fallbackSummary.project_display || "Chưa khai báo";
  const firstWorkDate =
    statusSummary?.first_work_date?.trim() || fallbackSummary.first_work_date || "";
  const dateOfBirth = statusSummary?.date_of_birth ?? fallbackSummary.date_of_birth ?? null;
  const maskedPhone =
    maskWorkerPhone(statusSummary?.masked_phone) ?? maskWorkerPhone(fallbackSummary.masked_phone);
  const maskedCccd =
    maskWorkerCccd(statusSummary?.masked_cccd) ?? maskWorkerCccd(fallbackSummary.masked_cccd);

  return {
    display_name: sanitizeWorkerSensitiveText(displayName),
    employee_code: sanitizeWorkerSensitiveText(employeeCode),
    project_display: sanitizeWorkerSensitiveText(projectDisplay),
    date_of_birth: dateOfBirth,
    masked_phone: maskedPhone,
    masked_cccd: maskedCccd,
    first_work_date: firstWorkDate,
  };
}

export type WorkerAccountProvisionControlProps = {
  entryId: string;
  entryVersion: number;
  fallbackSummary: WorkerVerificationSummary;
  onReloadProfile: () => void;
};

export function WorkerAccountProvisionControl({
  entryId,
  entryVersion,
  fallbackSummary,
  onReloadProfile,
}: WorkerAccountProvisionControlProps) {
  const notify = useNotify();
  const sectionTitleId = useId();
  const checkboxId = useId();

  const [loadState, setLoadState] = useState<LoadState>({ kind: "loading" });
  const [refreshTick, setRefreshTick] = useState(0);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [cccdVerified, setCccdVerified] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [staleConflict, setStaleConflict] = useState(false);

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

  if (loadState.kind === "disabled" && dialog === null) {
    return null;
  }

  function closeDialog() {
    if (submitting) return;
    setDialog(null);
    setCccdVerified(false);
    setSubmitError(null);
    setStaleConflict(false);
  }

  function openConfirmDialog() {
    setCccdVerified(false);
    setSubmitError(null);
    setStaleConflict(false);
    setDialog({ kind: "confirm", idempotencyKey: newIdempotencyKey() });
  }

  function handleReloadProfile() {
    setDialog(null);
    setCccdVerified(false);
    setSubmitError(null);
    setStaleConflict(false);
    onReloadProfile();
  }

  async function handleConfirmSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting || !cccdVerified || staleConflict) return;
    if (loadState.kind !== "ready" || dialog?.kind !== "confirm") return;

    setSubmitting(true);
    setSubmitError(null);

    const expectedVersion = loadState.status.entry_version ?? entryVersion;
    const res = await submitWorkerAccountProvision(entryId, {
      expected_entry_version: expectedVersion,
      cccd_verified: true,
      idempotency_key: dialog.idempotencyKey,
    });

    setSubmitting(false);

    if (res.ok) {
      notify.success({ title: "Đã tạo tài khoản NLĐ" });
      setCccdVerified(false);
      setStaleConflict(false);
      setSubmitError(null);
      setDialog({ kind: "result", result: res.data });
      setLoadState((prev) =>
        prev.kind === "ready"
          ? {
              kind: "ready",
              status: {
                ...prev.status,
                eligibility: "ALREADY_PROVISIONED",
                account_state: res.data.account_state,
                masked_cccd: res.data.masked_cccd,
                has_account: true,
                can_provision: false,
              },
            }
          : prev,
      );
      return;
    }

    if (res.kind === "stale_profile") {
      setCccdVerified(false);
      setStaleConflict(true);
      setSubmitError(null);
      setDialog({ kind: "confirm", idempotencyKey: newIdempotencyKey() });
      return;
    }

    const safeMessage = sanitizeWorkerSensitiveText(res.message);
    setSubmitError(safeMessage);
    notify.error({ title: safeMessage });
  }

  const activeStatus = loadState.kind === "ready" ? loadState.status : null;
  const summary = resolveVerificationSummary(activeStatus?.verification_summary, fallbackSummary);
  const safeStatusMaskedCccd =
    maskWorkerCccd(activeStatus?.masked_cccd) ?? summary.masked_cccd;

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
            <p>Người xem hiện tại không đủ quyền tạo tài khoản NLĐ.</p>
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
          {activeStatus.eligibility === "ELIGIBLE" ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone="neutral" dot>
                    Chưa cấp tài khoản
                  </StatusBadge>
                  {safeStatusMaskedCccd ? (
                    <span className="font-mono text-xs text-muted">
                      CCCD: {safeStatusMaskedCccd}
                    </span>
                  ) : null}
                </div>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={!activeStatus.can_provision}
                  onClick={openConfirmDialog}
                >
                  <UserPlus aria-hidden className="h-3.5 w-3.5" />
                  Tạo tài khoản NLĐ
                </Button>
              </div>
              <p className={styles.documentStatus}>
                Đối chiếu thông tin CCCD của NLĐ trước khi cấp tài khoản đăng nhập Cổng NLĐ.
              </p>
            </>
          ) : null}

          {activeStatus.eligibility === "ALREADY_PROVISIONED" ? (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge
                  tone={WORKER_ACCOUNT_STATE_META[activeStatus.account_state].tone}
                  dot
                >
                  {WORKER_ACCOUNT_STATE_META[activeStatus.account_state].label}
                </StatusBadge>
                {safeStatusMaskedCccd ? (
                  <span className="font-mono text-xs text-muted">
                    CCCD: {safeStatusMaskedCccd}
                  </span>
                ) : null}
              </div>
              <p className={styles.documentStatus}>
                Tài khoản đã được cấp. NLĐ đăng nhập tại màn hình{" "}
                <span className="font-mono font-medium">/login</span> (mục NLĐ) bằng Số CCCD 12 số.
              </p>
            </div>
          ) : null}

          {activeStatus.eligibility === "MISSING_CCCD" ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <StatusBadge tone="warning" dot>
                  Thiếu CCCD hợp lệ
                </StatusBadge>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled
                  title="Hồ sơ thiếu số CCCD hợp lệ"
                >
                  <UserPlus aria-hidden className="h-3.5 w-3.5" />
                  Tạo tài khoản NLĐ
                </Button>
              </div>
              <Alert tone="warning" title="Hồ sơ thiếu CCCD hợp lệ">
                <p>
                  Hồ sơ chưa có số CCCD 12 chữ số hợp lệ nên chưa thể tạo tài khoản NLĐ. Vui lòng cập nhật CCCD trước khi tiếp tục.
                </p>
              </Alert>
            </div>
          ) : null}

          {activeStatus.eligibility === "CONFLICT_REVIEW_REQUIRED" ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone="danger" dot>
                    Cần đối soát trùng CCCD
                  </StatusBadge>
                  {safeStatusMaskedCccd ? (
                    <span className="font-mono text-xs text-muted">
                      CCCD: {safeStatusMaskedCccd}
                    </span>
                  ) : null}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled
                  title="Hồ sơ cần đối soát trùng/mâu thuẫn CCCD trước khi cấp tài khoản"
                >
                  <UserPlus aria-hidden className="h-3.5 w-3.5" />
                  Tạo tài khoản NLĐ
                </Button>
              </div>
              <Alert tone="warning" role="alert" title="Hồ sơ cần đối soát trùng/mâu thuẫn CCCD">
                <p>
                  {activeStatus.conflict_reason
                    ? sanitizeWorkerSensitiveText(activeStatus.conflict_reason)
                    : "Hồ sơ đang có dấu hiệu trùng hoặc mâu thuẫn CCCD với hồ sơ khác. Không cho phép tạo tài khoản để tránh gộp nhầm người."}
                </p>
              </Alert>
            </div>
          ) : null}

          {activeStatus.eligibility === "FORBIDDEN" ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone="neutral" dot>
                  Không có quyền
                </StatusBadge>
              </div>
              <Alert tone="warning" title="Không đủ quyền tạo tài khoản NLĐ">
                <p>Người xem hiện tại không đủ quyền tạo tài khoản NLĐ.</p>
              </Alert>
            </div>
          ) : null}
        </div>
      ) : null}

      <FormDialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        closeDisabled={submitting}
        contentClassName="!z-[70]"
        dataTestId="worker-account-provision-dialog"
        title={
          dialog?.kind === "result"
            ? "Đã tạo tài khoản NLĐ"
            : "Xác nhận tạo tài khoản NLĐ"
        }
        description={`${summary.display_name} (${summary.employee_code})`}
      >
        {dialog?.kind === "confirm" ? (
          <form onSubmit={(event) => void handleConfirmSubmit(event)} className="space-y-4">
            <div className="overflow-hidden rounded-lg border border-border bg-surface-muted/40">
              <table className="w-full border-collapse text-left text-sm">
                <caption className="sr-only">Bảng đối chiếu thông tin tạo tài khoản NLĐ</caption>
                <tbody className="divide-y divide-border">
                  <tr>
                    <th scope="row" className="w-36 px-3 py-2 text-xs font-medium text-muted">
                      Họ tên
                    </th>
                    <td className="px-3 py-2 font-medium text-foreground">
                      {summary.display_name}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="w-36 px-3 py-2 text-xs font-medium text-muted">
                      Mã NLĐ
                    </th>
                    <td className="px-3 py-2 font-mono text-foreground">
                      {summary.employee_code}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="w-36 px-3 py-2 text-xs font-medium text-muted">
                      Dự án
                    </th>
                    <td className="px-3 py-2 text-foreground">
                      {summary.project_display}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="w-36 px-3 py-2 text-xs font-medium text-muted">
                      Ngày sinh
                    </th>
                    <td className="px-3 py-2 text-foreground">
                      {formatVerificationDate(summary.date_of_birth)}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="w-36 px-3 py-2 text-xs font-medium text-muted">
                      SĐT
                    </th>
                    <td className="px-3 py-2 font-mono text-foreground">
                      {summary.masked_phone ?? "Chưa khai báo"}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="w-36 px-3 py-2 text-xs font-medium text-muted">
                      CCCD
                    </th>
                    <td className="px-3 py-2 font-mono font-semibold text-foreground">
                      {summary.masked_cccd ?? "Chưa khai báo"}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <label
              htmlFor={checkboxId}
              className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-surface-muted/50 px-3 py-2.5 text-sm font-medium text-foreground"
            >
              <input
                id={checkboxId}
                type="checkbox"
                checked={cccdVerified}
                aria-required="true"
                required
                disabled={submitting}
                onChange={(event) => setCccdVerified(event.currentTarget.checked)}
                className="h-4 w-4 accent-[var(--primary)]"
              />
              <span>Đã đối chiếu đúng CCCD</span>
            </label>

            {staleConflict ? (
              <Alert tone="warning" role="alert" title="Hồ sơ vừa thay đổi">
                <p>
                  Hồ sơ vừa thay đổi trong lúc xem. Vui lòng tải lại hồ sơ và đối chiếu lại CCCD.
                </p>
                <div className="mt-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleReloadProfile}
                  >
                    <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                    Tải lại hồ sơ
                  </Button>
                </div>
              </Alert>
            ) : null}

            {submitError && !staleConflict ? (
              <Alert tone="error" role="alert" title="Không thể tạo tài khoản NLĐ">
                <p>{submitError}</p>
              </Alert>
            ) : null}

            <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
              <Button type="button" variant="secondary" disabled={submitting} onClick={closeDialog}>
                Hủy
              </Button>
              <Button
                type="submit"
                variant="primary"
                loading={submitting}
                disabled={!cccdVerified || submitting || staleConflict}
              >
                {submitting ? "Đang tạo tài khoản…" : "Xác nhận tạo tài khoản"}
              </Button>
            </div>
          </form>
        ) : dialog?.kind === "result" ? (
          <div className="space-y-4">
            <Alert
              tone="info"
              title={
                dialog.result.resumed
                  ? "Tài khoản NLĐ đã sẵn sàng bàn giao"
                  : "Đã tạo tài khoản NLĐ thành công"
              }
            >
              <p>
                Hãy hướng dẫn NLĐ đăng nhập trực tiếp theo các bước dưới đây. Mật khẩu ban đầu được bàn giao theo quy trình nội bộ và không hiển thị trên hệ thống.
              </p>
            </Alert>

            <div className="space-y-2 rounded-lg border border-border bg-surface-muted p-3.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">CCCD đăng nhập</span>
                <span className="font-mono font-semibold text-foreground">
                  {maskWorkerCccd(dialog.result.masked_cccd) ?? "••••••••"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">Trạng thái tài khoản</span>
                <StatusBadge
                  tone={WORKER_ACCOUNT_STATE_META[dialog.result.account_state].tone}
                  dot
                >
                  {WORKER_ACCOUNT_STATE_META[dialog.result.account_state].label}
                </StatusBadge>
              </div>
            </div>

            <div className="space-y-2 rounded-lg border border-border bg-surface p-3.5 text-sm">
              <p className="font-semibold text-foreground">Hướng dẫn bàn giao cho NLĐ</p>
              <ol className="list-decimal space-y-1.5 pl-5 text-muted">
                <li>
                  Truy cập màn hình <span className="font-mono font-semibold text-foreground">/login</span> và chọn mục{" "}
                  <span className="font-semibold text-foreground">NLĐ</span>.
                </li>
                <li>
                  Nhập đúng <span className="font-semibold text-foreground">Số CCCD 12 số</span> trên giấy tờ gốc (giữ nguyên kể cả số{" "}
                  <span className="font-mono font-semibold text-foreground">0</span> đầu).
                </li>
                <li>
                  Đăng nhập bằng mật khẩu ban đầu theo quy trình nội bộ.
                </li>
                <li>
                  Khuyến nghị đổi mật khẩu ngay tại mục{" "}
                  <span className="font-semibold text-foreground">Tài khoản</span> sau khi đăng nhập.
                </li>
              </ol>
            </div>

            <div className="flex justify-end border-t border-border pt-3">
              <Button type="button" variant="primary" onClick={closeDialog}>
                Đóng
              </Button>
            </div>
          </div>
        ) : null}
      </FormDialog>
    </section>
  );
}

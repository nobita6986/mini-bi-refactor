"use client";

import { Dialog } from "radix-ui";
import { useId, useRef, useState } from "react";

import { useNotify } from "@/components/ui/notify-provider";
import { formatVnDate } from "@/lib/vn-date-format";

import styles from "./worker-operations.module.css";

export type AdminDeleteEpisodeTarget = {
  entryId: string;
  entryVersion: number;
  displayName: string;
  workerCode?: string | null;
  employeeCode: string;
  projectDisplay: string;
  firstWorkDate: string;
};

function makeDeleteIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return "admin_del_ep_" + crypto.randomUUID();
  }
  return "admin_del_ep_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
}

function adminDeleteErrorMessage(status: number, code: string | null): string {
  switch (code) {
    case "EPISODE_DELETE_FORBIDDEN":
      return "Chỉ tài khoản Ban Giám đốc (BoD) hoặc Admin mới có quyền xóa đợt làm việc.";
    case "EPISODE_DELETE_REASON_INVALID":
      return "Vui lòng nhập lý do xóa đợt làm việc (tối thiểu 3 ký tự).";
    case "EPISODE_HAS_SALARY_ADVANCES":
      return "Không thể xóa đợt làm việc vì NLĐ đã có phiếu ứng lương đang xử lý hoặc đã chi trong đợt này.";
    case "EPISODE_HAS_ACTIVE_LOAN":
      return "Không thể xóa đợt gốc vì đang có đợt điều động tăng cường liên kết còn hiệu lực. Vui lòng xử lý đợt tăng cường trước.";
    case "EPISODE_HAS_PAYROLL_RECORDS":
      return "Không thể xóa đợt làm việc vì đang có hồ sơ đối soát công / bảng lương liên kết.";
    case "EPISODE_ALREADY_DELETED":
      return "Đợt làm việc này đã được xóa trước đó.";
    case "EPISODE_VERSION_CONFLICT":
      return "Đợt làm việc vừa được cập nhật ở nơi khác. Vui lòng tải lại danh sách rồi thử lại.";
    case "EPISODE_NOT_FOUND":
      return "Không tìm thấy đợt làm việc cần xóa.";
    default:
      if (status === 401) {
        return "Phiên làm việc đã hết hạn. Vui lòng đăng nhập lại.";
      }
      return "Không xóa được đợt làm việc. Vui lòng thử lại sau.";
  }
}

export function AdminDeleteEpisodeDialog({
  target,
  openerRef,
  onClose,
  onDeleted,
}: {
  target: AdminDeleteEpisodeTarget | null;
  openerRef?: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onDeleted: (entryId: string) => void;
}) {
  const targetKey = target ? `${target.entryId}:${target.entryVersion}` : "closed";
  return (
    <AdminDeleteEpisodeDialogBody
      key={targetKey}
      target={target}
      openerRef={openerRef}
      onClose={onClose}
      onDeleted={onDeleted}
    />
  );
}

function AdminDeleteEpisodeDialogBody({
  target,
  openerRef,
  onClose,
  onDeleted,
}: {
  target: AdminDeleteEpisodeTarget | null;
  openerRef?: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onDeleted: (entryId: string) => void;
}) {
  const notify = useNotify();
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const idempotencyKeyRef = useRef<string>(makeDeleteIdempotencyKey());

  const open = target !== null;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!target || inFlightRef.current) return;

    const trimmedReason = reason.trim();
    if (trimmedReason.length < 3) {
      setErrorMsg("Vui lòng nhập lý do xóa đợt làm việc (tối thiểu 3 ký tự).");
      return;
    }

    inFlightRef.current = true;
    setBusy(true);
    setErrorMsg(null);

    try {
      const response = await fetch(
        `/api/direct-entry/entries/${encodeURIComponent(target.entryId)}/admin-delete`,
        {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expected_version: target.entryVersion,
            reason: trimmedReason,
            idempotency_key: idempotencyKeyRef.current,
          }),
        },
      );

      const json = (await response.json().catch(() => null)) as
        | { ok?: boolean; code?: string }
        | null;

      if (!response.ok || !json?.ok) {
        const msg = adminDeleteErrorMessage(response.status, json?.code ?? null);
        setErrorMsg(msg);
        return;
      }

      notify.success({
        title: "Đã xóa đợt làm việc",
        description: `Đã xóa đợt ${target.employeeCode} của ${target.displayName} tại ${target.projectDisplay}.`,
      });
      onDeleted(target.entryId);
      onClose();
    } catch {
      setErrorMsg("Không kết nối được máy chủ. Vui lòng thử lại.");
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) {
          onClose();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          className="fixed inset-0 z-50 bg-[var(--backdrop)] backdrop-blur-[7px]"
          data-ui-overlay-motion="true"
        />
        <Dialog.Content
          data-ui-dialog-motion="true"
          data-testid="admin-delete-episode-dialog"
          onCloseAutoFocus={(event) => {
            const opener = openerRef?.current;
            if (opener && opener.isConnected) {
              event.preventDefault();
              opener.focus();
            }
          }}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)]
            w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2
            overflow-hidden rounded-2xl border border-red-500/40 bg-surface border-t-2 border-t-red-600
            text-foreground shadow-[var(--shadow-dialog)] outline-none"
        >
          {target ? (
            <form className="flex min-h-0 w-full flex-col" onSubmit={(e) => void handleSubmit(e)}>
              <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border bg-surface px-5 py-4">
                <div>
                  <Dialog.Title className="text-lg font-semibold text-red-700 dark:text-red-400">
                    Xóa đợt làm việc của NLĐ
                  </Dialog.Title>
                  <Dialog.Description className="mt-1 text-sm text-muted">
                    Quyền quản trị BoD / Admin · Hành động này sẽ hủy hiệu lực đợt làm việc và lưu vết kiểm toán.
                  </Dialog.Description>
                </div>
                <button
                  type="button"
                  aria-label="Đóng hộp thoại xóa đợt làm việc"
                  disabled={busy}
                  className="inline-flex size-9 shrink-0 items-center justify-center rounded-full
                    border border-border bg-surface text-lg text-muted hover:bg-muted/10
                    hover:text-foreground disabled:opacity-50"
                  onClick={onClose}
                >
                  ×
                </button>
              </header>

              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-surface-muted px-5 py-4">
                <div className="rounded-xl border border-border bg-surface p-3.5 text-sm shadow-[var(--shadow-card)]">
                  <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1.5">
                    <dt className="text-muted">Người lao động</dt>
                    <dd className="font-semibold text-foreground">{target.displayName}</dd>
                    {target.workerCode ? (
                      <>
                        <dt className="text-muted">Mã NLĐ</dt>
                        <dd className="font-mono text-xs text-foreground">{target.workerCode}</dd>
                      </>
                    ) : null}
                    <dt className="text-muted">Mã đợt</dt>
                    <dd className="font-mono text-xs text-foreground">{target.employeeCode}</dd>
                    <dt className="text-muted">Dự án</dt>
                    <dd className="text-foreground">{target.projectDisplay}</dd>
                    <dt className="text-muted">Ngày bắt đầu</dt>
                    <dd className="text-foreground">{formatVnDate(target.firstWorkDate)}</dd>
                  </dl>
                </div>

                <div className="rounded-xl border border-amber-500/40 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                  <strong>Lưu ý:</strong> Đợt làm việc sẽ bị gỡ khỏi danh sách nhân sự, báo cáo tuyển dụng và đồng bộ CRM.
                  <strong> Hồ sơ gốc NLĐ ({target.workerCode ?? "CCCD"}) vẫn được giữ nguyên</strong> để có thể gán vào dự án khác nếu cần.
                  Hệ thống tự động chặn xóa nếu đợt này đã có phiếu ứng lương đang xử lý/đã chi hoặc dữ liệu đối soát công.
                </div>

                <div className="flex flex-col gap-1.5 rounded-xl border border-border bg-surface p-3.5 shadow-[var(--shadow-card)]">
                  <label htmlFor={reasonId} className="text-sm font-medium text-navy">
                    Lý do xóa đợt làm việc (*)
                  </label>
                  <textarea
                    id={reasonId}
                    data-testid="admin-delete-episode-reason"
                    required
                    minLength={3}
                    maxLength={500}
                    rows={3}
                    disabled={busy}
                    placeholder="VD: Nhập nhầm dự án, nhập trùng đợt làm việc, NLĐ không đến nhận việc..."
                    className="w-full rounded-md border border-border bg-surface p-2.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60"
                    value={reason}
                    onChange={(event) => {
                      setReason(event.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                  />
                </div>

                {errorMsg ? (
                  <p
                    role="alert"
                    data-testid="admin-delete-episode-error"
                    className="rounded-lg border border-red-500/40 bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300"
                  >
                    {errorMsg}
                  </p>
                ) : null}
              </div>

              <footer className="flex shrink-0 justify-end gap-2 border-t border-border bg-surface px-5 py-3">
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={busy}
                  onClick={onClose}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  data-testid="admin-delete-episode-submit"
                  disabled={busy || reason.trim().length < 3}
                  aria-busy={busy}
                  className="inline-flex min-h-9 items-center justify-center rounded-full border border-red-600 bg-red-600 px-4 py-1.5 text-sm font-medium text-white transition-colors hover:enabled:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/40 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {busy ? "Đang xóa…" : "Xác nhận xóa đợt"}
                </button>
              </footer>
            </form>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

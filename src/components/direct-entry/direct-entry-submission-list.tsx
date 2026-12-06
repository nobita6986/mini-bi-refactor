"use client";

/**
 * P1.6-W04-S04C-S03A - Khu "Đợt nhập liệu": danh sách submission + hanh dong vong doi.
 *
 * Component trinh bay + Radix AlertDialog cho confirm. Khong tu goi API, khong tu danh gia quyen:
 * moi hanh dong dua tren allowed_transitions do server tra ve (xem actionsForSubmission).
 * Khong viet focus trap/modal/keyboard handler thu cong - Radix lo phan do.
 */
import { useRef, useState } from "react";
import { AlertDialog } from "radix-ui";

import { DirectEntryCompactPanel } from "@/components/direct-entry/direct-entry-compact-panel";
import { DirectEntryQueueTabs } from "@/components/direct-entry/direct-entry-queue-tabs";
import {
  actionsForSubmission,
  formatHcmDateTime,
  MISSING_CCCD_SUBMIT_MESSAGE,
  shortRef,
  SUBMISSION_STATE_LABELS,
  type SubmissionAction,
} from "@/lib/direct-entry/submission-lifecycle";
import type {
  SubmissionQueueFilter,
  SubmissionReadItem,
} from "@/lib/direct-entry/submission-read-contract";
import type { DuplicateCccdPreflight } from "@/lib/direct-entry/submission-duplicate-cccd-contract";

import { DirectEntryDuplicateCccdDialog } from "./direct-entry-duplicate-cccd-dialog";
import styles from "./direct-entry-shell.module.css";

const QUEUE_TABS = [
  { value: "ACTIVE", label: "Đang gửi" },
  { value: "HISTORY", label: "Lịch sử gửi" },
] as const;

export type TransitionOutcome = "applied" | "duplicate-changed" | "failed";

export type SubmissionTransitionRequest = {
  submission: SubmissionReadItem;
  action: SubmissionAction;
  /** P3.1-HF-R1: chi gui khi nguoi dung da xac nhan canh bao CCCD trung. */
  acknowledgement?: { fingerprint: string; count: number };
};

export type SubmissionListProps = {
  state: "loading" | "ready" | "error";
  message: string;
  submissions: readonly SubmissionReadItem[];
  hasMore: boolean;
  busySubmissionId: string | null;
  blockedSubmissionIds: ReadonlySet<string>;
  missingCccdSubmissionIds?: ReadonlySet<string>;
  compact?: boolean;
  preflightBeforeSubmit?: boolean;
  officialSubmitLabel?: string;
  duplicateConfirmationQuestion?: string;
  duplicateConfirmationLabel?: string;
  queueFilter: SubmissionQueueFilter;
  onQueueFilterChange: (filter: SubmissionQueueFilter) => void;
  onLoadMore: () => void;
  /**
   * Preflight read-only khi cần xác nhận CCCD trùng. Trả về null khi server từ chối hoặc dữ liệu
   * không projection được - khi đó không mở modal và không submit.
   */
  onPreflight: (submission: SubmissionReadItem) => Promise<DuplicateCccdPreflight | null>;
  onTransition: (input: SubmissionTransitionRequest) => Promise<TransitionOutcome>;
  onEditDraft: (submission: SubmissionReadItem) => void;
  onManageDocuments: (submission: SubmissionReadItem) => void;
  /**
   * PRE-W2-HF: xoa mem mot dot DRAFT cua chinh actor. Component chi mo confirm; viec goi API,
   * idempotency va cap nhat danh sach do parent dam nhiem (server la authority cuoi).
   */
  onDeleteDraft: (submission: SubmissionReadItem) => Promise<void>;
};

type PendingDuplicate = {
  submission: SubmissionReadItem;
  action: SubmissionAction;
  preflight: DuplicateCccdPreflight;
};

export function DirectEntrySubmissionList({
  state,
  message,
  submissions,
  hasMore,
  busySubmissionId,
  blockedSubmissionIds,
  missingCccdSubmissionIds,
  compact = false,
  preflightBeforeSubmit = true,
  officialSubmitLabel,
  duplicateConfirmationQuestion,
  duplicateConfirmationLabel,
  queueFilter,
  onQueueFilterChange,
  onLoadMore,
  onPreflight,
  onTransition,
  onEditDraft,
  onManageDocuments,
  onDeleteDraft,
}: SubmissionListProps) {
  const [pendingDelete, setPendingDelete] = useState<SubmissionReadItem | null>(null);
  const [pendingDuplicate, setPendingDuplicate] = useState<PendingDuplicate | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const inFlightRef = useRef<string | null>(null);
  const [blockedNotice, setBlockedNotice] = useState<string | null>(null);

  async function requestAction(
    submission: SubmissionReadItem,
    action: SubmissionAction,
    forcePreflight = false,
  ) {
    const submissionId = submission.submission_id;
    if (
      busySubmissionId === submissionId ||
      checkingId === submissionId ||
      submittingId === submissionId ||
      inFlightRef.current === submissionId
    ) {
      return;
    }
    const submittingDraft = submission.state === "DRAFT" && action.target_state === "SUBMITTED";
    const submittingOfficial =
      (submission.state === "DRAFT" || submission.state === "REVIEW") &&
      action.target_state === "SUBMITTED";
    if (submittingDraft && blockedSubmissionIds.has(submissionId)) {
      setBlockedNotice(
        "Còn dòng chưa được máy chủ xác nhận trong đợt này. Hãy lưu nháp trước khi gửi chính thức.",
      );
      return;
    }
    if (submittingOfficial && missingCccdSubmissionIds?.has(submissionId)) {
      setBlockedNotice(MISSING_CCCD_SUBMIT_MESSAGE);
      return;
    }
    setBlockedNotice(null);
    inFlightRef.current = submissionId;
    try {
      let targetSubmission = submission;
      if (submittingDraft && (preflightBeforeSubmit || forcePreflight)) {
        // Legacy REVIEW batches cannot use the DRAFT-only duplicate preflight.
        setCheckingId(submissionId);
        const preflight = await onPreflight(submission);
        setCheckingId(null);
        if (preflight === null) return;
        targetSubmission = { ...submission, version: preflight.version };
        if (preflight.conflict_count > 0) {
          setPendingDuplicate({ submission: targetSubmission, action, preflight });
          return;
        }
      }
      setSubmittingId(submissionId);
      const outcome = await onTransition({ submission: targetSubmission, action });
      setSubmittingId(null);
      if (outcome === "duplicate-changed") {
        inFlightRef.current = null;
        await requestAction(targetSubmission, action, true);
      }
    } finally {
      setCheckingId(null);
      setSubmittingId(null);
      inFlightRef.current = null;
    }
  }

  async function confirmDuplicate() {
    const current = pendingDuplicate;
    if (current === null) return;
    const submissionId = current.submission.submission_id;
    if (
      busySubmissionId === submissionId ||
      submittingId === submissionId ||
      inFlightRef.current === submissionId
    ) {
      return;
    }
    inFlightRef.current = submissionId;
    setSubmittingId(submissionId);
    try {
      const outcome = await onTransition({
        submission: current.submission,
        action: current.action,
        acknowledgement: {
          fingerprint: current.preflight.fingerprint,
          count: current.preflight.conflict_count,
        },
      });
      if (outcome === "duplicate-changed") {
        // Refresh the server version and conflict set; require another explicit confirmation.
        setPendingDuplicate(null);
        setSubmittingId(null);
        inFlightRef.current = null;
        await requestAction(current.submission, current.action, true);
        return;
      }
      setPendingDuplicate(null);
    } finally {
      setSubmittingId(null);
      inFlightRef.current = null;
    }
  }

  async function confirmDelete() {
    const current = pendingDelete;
    if (current === null) return;
    // Parent quyet dinh thanh cong/that bai va cap nhat danh sach/message.
    await onDeleteDraft(current);
    setPendingDelete(null);
  }

  const duplicateBusy = pendingDuplicate !== null && (
    busySubmissionId === pendingDuplicate.submission.submission_id ||
    submittingId === pendingDuplicate.submission.submission_id
  );

  const content = (
    <section
      className={compact ? styles.compactListSection : styles.submissionSection}
      aria-labelledby={compact ? undefined : "direct-entry-submissions-heading"}
      aria-label={compact ? "Danh sách đợt nhập liệu" : undefined}
    >
      {(!compact || hasMore) && (
        <div className={styles.submissionHead}>
          <div>
            {!compact && (
              <h2 id="direct-entry-submissions-heading" className={styles.submissionTitle}>
                Đợt nhập liệu
              </h2>
            )}
            {!compact && (
              <p className={styles.submissionHint}>
                Trạng thái được tải từ máy chủ; tải lại trang vẫn giữ đúng đợt đang ở bản nháp, chờ duyệt hoặc đã gửi.
              </p>
            )}
          </div>
          {hasMore && (
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={onLoadMore}
              disabled={state === "loading"}
            >
              Tải thêm đợt cũ hơn
            </button>
          )}
        </div>
      )}

      <DirectEntryQueueTabs
        ariaLabel="Trạng thái đợt nhập liệu"
        panelId="submission-queue-panel"
        value={queueFilter}
        tabs={QUEUE_TABS}
        onChange={(filter) => {
          setBlockedNotice(null);
          onQueueFilterChange(filter);
        }}
      >
      <div className={styles.notice} aria-live="polite">
        {state === "loading" && "Đang tải danh sách đợt nhập liệu…"}
        {state === "error" && `Không tải được danh sách đợt nhập liệu (${message}).`}
        {state === "ready" && submissions.length === 0 &&
          (queueFilter === "ACTIVE"
            ? "Không có đợt nhập liệu đang gửi. Dòng mới sẽ tạo đợt ở trạng thái bản nháp khi được lưu."
            : "Chưa có đợt nhập liệu nào trong lịch sử gửi.")}
      </div>

      {blockedNotice && <p className={styles.submissionBlocked} role="alert">{blockedNotice}</p>}

      <div className={compact ? styles.compactListViewport : undefined}>
      <ul className={compact ? styles.compactList : styles.submissionList}>
        {submissions.map((submission) => {
          const actions = actionsForSubmission(submission);
          const busy = busySubmissionId === submission.submission_id;
          const checking = checkingId === submission.submission_id;
          const submitting = submittingId === submission.submission_id;
          const working = busy || checking || submitting;
          const terminal = submission.state === "SUBMITTED";
          return (
            <li
              key={submission.submission_id}
              className={compact ? styles.compactCard : styles.submissionCard}
            >
              <div className={styles.submissionCardTop}>
                <strong className={styles.submissionStateBadge} data-state={submission.state}>
                  {SUBMISSION_STATE_LABELS[submission.state]}
                </strong>
                <span className={styles.submissionRef} title="Mã kỹ thuật rút gọn">
                  Mã {shortRef(submission.submission_id)}
                </span>
              </div>
              <dl className={compact ? styles.compactMeta : styles.submissionMeta}>
                <div><dt>Số dòng</dt><dd>{submission.entry_count}</dd></div>
                <div><dt>Cập nhật</dt><dd>{formatHcmDateTime(submission.updated_at)}</dd></div>
              </dl>
              {terminal && submission.project_scoped && (
                <p className={styles.submissionTerminalNote}>
                  Đợt này thuộc dự án được giao quản lý; chỉ gửi đề xuất thay đổi, dữ liệu gốc cần reviewer có thẩm quyền duyệt.
                </p>
              )}
              <div className={submission.state === "DRAFT"
                ? styles.draftSubmissionActions
                : compact ? styles.compactActions : styles.submissionActions}
              data-testid={submission.state === "DRAFT" ? "draft-submission-actions" : undefined}>
                {submission.state === "DRAFT" && (
                  <div className={styles.draftSubmissionActionRow}>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      disabled={working}
                      onClick={() => onEditDraft(submission)}
                    >
                      Sửa
                    </button>
                    {!submission.project_scoped && (
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        data-testid="submission-delete-draft"
                        aria-busy={working}
                        disabled={working}
                        onClick={() => setPendingDelete(submission)}
                      >
                        Xóa đợt nhập liệu
                      </button>
                    )}
                  </div>
                )}
                {actions.map((action) => {
                  const displayedAction = action.target_state === "SUBMITTED" && officialSubmitLabel
                    ? {
                        ...action,
                        label: officialSubmitLabel,
                        confirm_title: "Gửi chính thức đợt nhập liệu?",
                        confirm_description:
                          "Đợt nhập liệu sẽ được chuyển thẳng sang trạng thái đã gửi chính thức, không qua bước chờ duyệt.",
                        confirm_label: officialSubmitLabel,
                      }
                    : action;
                  return (
                    <button
                      key={displayedAction.target_state}
                      type="button"
                      className={action.target_state === "SUBMITTED"
                        ? submission.state === "DRAFT"
                          ? `${styles.primaryButton} ${styles.draftSubmissionSubmit}`
                          : styles.primaryButton
                        : styles.secondaryButton}
                      aria-busy={working}
                      disabled={working}
                      onClick={() => void requestAction(submission, displayedAction)}
                    >
                      {working ? (checking ? "Đang kiểm tra…" : "Đang gửi…") : displayedAction.label}
                    </button>
                  );
                })}
                {actions.length === 0 && !terminal && (
                  <span className={styles.submissionHint}>Đợt này hiện không có thao tác nào.</span>
                )}
                {terminal && (
                  !submission.project_scoped && (
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={() => onManageDocuments(submission)}
                    >
                      Quản lý tài liệu
                    </button>
                  )
                )}
              </div>
            </li>
          );
        })}
      </ul>
      </div>
      </DirectEntryQueueTabs>

      {/* PRE-W2-HF: xac nhan xoa mem dot nhap lieu (chi DRAFT). */}
      <AlertDialog.Root open={pendingDelete !== null} onOpenChange={(open) => {
        if (!open) setPendingDelete(null);
      }}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={styles.drawerOverlay} />
          {pendingDelete && (
            <AlertDialog.Content className={styles.confirmDialog}>
              <AlertDialog.Title className={styles.drawerTitle}>
                Xóa đợt nhập liệu?
              </AlertDialog.Title>
              <AlertDialog.Description className={styles.drawerDescription}>
                Đợt này đang ở trạng thái bản nháp. Xóa sẽ bỏ đợt khỏi danh sách và không thể hoàn tác.
                {" "}Các tệp đã tải lên chỉ được đưa vào hàng đợi dọn phía máy chủ, chưa chắc đã được
                {" "}xóa khỏi kho lưu trữ ngay.
              </AlertDialog.Description>
              <p className={styles.submissionHint}>
                {SUBMISSION_STATE_LABELS[pendingDelete.state]} · {pendingDelete.entry_count} dòng
              </p>
              <div className={styles.drawerActions}>
                <AlertDialog.Cancel asChild>
                  <button type="button" className={styles.secondaryButton}>Hủy</button>
                </AlertDialog.Cancel>
                <AlertDialog.Action asChild>
                  <button
                    type="button"
                    className={styles.primaryButton}
                    data-testid="submission-delete-confirm"
                    disabled={busySubmissionId === pendingDelete.submission_id}
                    onClick={() => void confirmDelete()}
                  >
                    Xóa bản nháp
                  </button>
                </AlertDialog.Action>
              </div>
            </AlertDialog.Content>
          )}
        </AlertDialog.Portal>
      </AlertDialog.Root>

      <DirectEntryDuplicateCccdDialog
        preflight={pendingDuplicate?.preflight ?? null}
        submitting={duplicateBusy}
        confirmationQuestion={duplicateConfirmationQuestion}
        confirmationLabel={duplicateConfirmationLabel}
        onBack={() => setPendingDuplicate(null)}
        onConfirm={() => void confirmDuplicate()}
        onOpenChange={(open) => {
          if (!open) setPendingDuplicate(null);
        }}
      />
    </section>
  );

  if (!compact) return content;
  return (
    <DirectEntryCompactPanel
      title="Đợt nhập liệu"
      loadedCount={submissions.length}
      badges={[{ count: submissions.length,
        label: queueFilter === "ACTIVE" ? "đang gửi" : "trong lịch sử" }]}
      state={state}
    >
      {content}
    </DirectEntryCompactPanel>
  );
}

"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Dialog } from "radix-ui";

import { useOrgBranding } from "@/lib/appearance/branding-context";
import { normalizePasteDate } from "@/lib/direct-entry/paste-primitives";
import { formatVnDate } from "@/lib/vn-date-format";
import {
  clearIntentKey,
  EMPTY_INTENT_KEY,
  resolveIntentKey,
  type TransitionIntentKeyState,
} from "@/lib/direct-entry/submission-lifecycle";
import {
  applyServerBatchOverlay,
  batchPreviewInputKey,
  canCommitWorkerBatch,
  createWorkerBatchImportTemplate,
  evaluateWorkerBatchRows,
  parseWorkerBatchPasteText,
  parseWorkerBatchXlsxFile,
  postWorkerBatchCommit,
  postWorkerBatchPreview,
  shouldAutoRunBatchPreview,
  WORKER_BATCH_MAX_ROWS,
  WORKER_BATCH_TEMPLATE_FILENAME,
  workerBatchErrorMessage,
  workerBatchIntentDigest,
  type WorkerBatchCommitResponse,
  type WorkerBatchDraftRow,
  type WorkerBatchEvaluatedRow,
  type WorkerIdentityBatchPreviewRowResult,
  type WorkerIdentityBatchSubmissionState,
} from "@/lib/direct-entry/worker-profile-batch-client";
import type { DraftCatalog } from "@/lib/direct-entry/write-repository";
import styles from "./worker-profile-excel-import-dialog.module.css";

export type WorkerProfileExcelImportDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  referenceDate: string;
  ensureCatalog: (date: string) => Promise<DraftCatalog>;
  catalogFor: (date: string) => DraftCatalog | null | undefined;
  capabilities: readonly string[];
  defaultProjectId?: string;
  onSaved?: (result: WorkerBatchCommitResponse) => void;
};

function badgeClassName(kind: WorkerBatchEvaluatedRow["badge"]["kind"]): string {
  switch (kind) {
    case "use_existing":
      return styles.badgeExisting;
    case "create_new":
      return styles.badgeNew;
    case "reconciliation":
      return styles.badgeReconcile;
    case "duplicate":
      return styles.badgeDuplicate;
    case "invalid":
      return styles.badgeInvalid;
    case "pending":
    default:
      return styles.badgePending;
  }
}

function RowStatusBadges({ item }: { item: WorkerBatchEvaluatedRow }) {
  const { badge, serverPreview } = item;
  return (
    <div className={styles.badgeGroup} data-testid={`batch-row-badges-${item.draft.rowIndex}`}>
      <span className={`${styles.badge} ${badgeClassName(badge.kind)}`}>{badge.label}</span>
      {badge.workerCode ? (
        <span className={styles.codeChip}>{badge.workerCode}</span>
      ) : null}
      {badge.pendingConfirmation ? (
        <span className={`${styles.badge} ${styles.badgePendingConfirm}`}>Chờ xác nhận</span>
      ) : null}
      {badge.kind === "duplicate" && badge.existingEmployeeCode ? (
        <span className={styles.codeChip}>{badge.existingEmployeeCode}</span>
      ) : null}
      {serverPreview?.in_batch_duplicate ? (
        <span className={`${styles.badge} ${styles.badgeDuplicate}`}>Trùng trong danh sách</span>
      ) : null}
    </div>
  );
}

function RowFeedbackDetails({ item }: { item: WorkerBatchEvaluatedRow }) {
  const { badge, localErrors, serverCommitError, serverPreview } = item;
  const hasNotes =
    badge.conflictingProjectName !== null ||
    (badge.kind === "reconciliation") ||
    (badge.kind === "duplicate" && !badge.existingEmployeeCode);

  return (
    <>
      {hasNotes ? (
        <p className={styles.rowNoteText}>
          {badge.pendingConfirmation && badge.conflictingProjectName
            ? `NLĐ đang làm tại ${badge.conflictingProjectName} — đợt mới sẽ ở trạng thái Chờ xác nhận.`
            : null}
          {badge.kind === "reconciliation"
            ? "CCCD đang có hồ sơ cần đối chiếu; bỏ chọn hoặc xử lý đối chiếu trước khi lưu."
            : null}
          {badge.kind === "duplicate" && !badge.existingEmployeeCode && !serverPreview?.in_batch_duplicate
            ? "Đã tồn tại đợt làm việc trùng dự án và ngày bắt đầu."
            : null}
        </p>
      ) : null}
      {serverCommitError ? (
        <p className={styles.rowErrorList} role="alert">
          {serverCommitError}
        </p>
      ) : null}
      {localErrors.length > 0 ? (
        <ul className={styles.rowErrorList} data-testid={`batch-row-errors-${item.draft.rowIndex}`}>
          {localErrors.map((err, idx) => (
            <li key={`${err.field}:${err.code}:${idx}`}>{err.message}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function InlineRowEditor({
  item,
  catalog,
  onPatch,
  onClose,
}: {
  item: WorkerBatchEvaluatedRow;
  catalog: DraftCatalog | null;
  onPatch: (rowIndex: number, patch: Partial<WorkerBatchDraftRow>) => void;
  onClose: () => void;
}) {
  const { shortName } = useOrgBranding();
  const { draft, resolved } = item;
  const projects = catalog?.projects ?? [];
  const recruiters = catalog?.recruiters ?? [];
  const laborTypes = catalog?.labor_types ?? [];
  const collaborators = (catalog?.collaborators ?? []).filter((c) => c.active);

  return (
    <div className={styles.inlineEditor} data-testid={`batch-inline-editor-${draft.rowIndex}`}>
      <div className={styles.inlineEditorGrid}>
        <label className={styles.inlineField}>
          <span>CMT/CCCD (12 số, giữ số 0 đầu)</span>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            className={`${styles.inlineInput} ${styles.monoText}`}
            value={draft.nationalId}
            onChange={(event) =>
              onPatch(draft.rowIndex, {
                nationalId: event.currentTarget.value,
                nationalIdNumericCell: false,
              })
            }
          />
        </label>

        <label className={styles.inlineField}>
          <span>Họ và tên</span>
          <input
            type="text"
            className={styles.inlineInput}
            value={draft.displayName}
            onChange={(event) =>
              onPatch(draft.rowIndex, { displayName: event.currentTarget.value })
            }
          />
        </label>

        <label className={styles.inlineField}>
          <span>Ngày bắt đầu làm việc</span>
          <input
            type="text"
            placeholder="YYYY-MM-DD hoặc DD/MM/YYYY"
            className={`${styles.inlineInput} ${styles.monoText}`}
            value={draft.firstWorkDateRaw || draft.firstWorkDate}
            onChange={(event) => {
              const raw = event.currentTarget.value;
              onPatch(draft.rowIndex, {
                firstWorkDateRaw: raw,
                firstWorkDate: normalizePasteDate(raw) ?? "",
              });
            }}
          />
        </label>

        <label className={styles.inlineField}>
          <span>Dự án</span>
          {projects.length > 0 ? (
            <select
              className={styles.inlineSelect}
              value={resolved.projectId ?? ""}
              onChange={(event) =>
                onPatch(draft.rowIndex, { projectLabel: event.currentTarget.value })
              }
            >
              <option value="">-- Chọn dự án --</option>
              {projects.map((project) => (
                <option key={project.project_id} value={project.project_id}>
                  {project.display_name}
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              className={styles.inlineInput}
              value={draft.projectLabel}
              onChange={(event) =>
                onPatch(draft.rowIndex, { projectLabel: event.currentTarget.value })
              }
            />
          )}
        </label>

        <label className={styles.inlineField}>
          <span>Người tuyển / Vendor</span>
          {recruiters.length > 0 ? (
            <select
              className={styles.inlineSelect}
              value={resolved.recruiterId ?? ""}
              onChange={(event) =>
                onPatch(draft.rowIndex, { recruiterLabel: event.currentTarget.value })
              }
            >
              <option value="">-- Chọn người tuyển --</option>
              {recruiters.map((recruiter) => (
                <option key={recruiter.recruiter_id} value={recruiter.recruiter_id}>
                  {recruiter.label}
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              className={styles.inlineInput}
              value={draft.recruiterLabel}
              onChange={(event) =>
                onPatch(draft.rowIndex, { recruiterLabel: event.currentTarget.value })
              }
            />
          )}
        </label>

        <label className={styles.inlineField}>
          <span>Loại hình LĐ</span>
          {laborTypes.length > 0 ? (
            <select
              className={styles.inlineSelect}
              value={resolved.laborType ?? ""}
              onChange={(event) =>
                onPatch(draft.rowIndex, { laborTypeRaw: event.currentTarget.value })
              }
            >
              <option value="">-- Chọn loại hình --</option>
              {laborTypes.map((option) => (
                <option key={option.labor_type_key} value={option.labor_type_key}>
                  {option.display_name}
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              className={styles.inlineInput}
              value={draft.laborTypeRaw}
              onChange={(event) =>
                onPatch(draft.rowIndex, { laborTypeRaw: event.currentTarget.value })
              }
            />
          )}
        </label>

        <label className={styles.inlineField}>
          <span>Nguồn</span>
          <select
            className={styles.inlineSelect}
            value={resolved.providerType ?? ""}
            onChange={(event) =>
              onPatch(draft.rowIndex, {
                providerTypeRaw: event.currentTarget.value,
                ...(event.currentTarget.value !== "ctv" ? { collaboratorLabel: "" } : {}),
              })
            }
          >
            <option value="">Tự động theo người tuyển</option>
            <option value="hrp">{shortName}</option>
            <option value="vendor">Vendor</option>
            <option value="ctv">CTV</option>
          </select>
        </label>

        {resolved.providerType === "ctv" || draft.collaboratorLabel !== "" ? (
          <label className={styles.inlineField}>
            <span>Cộng tác viên (CTV)</span>
            {collaborators.length > 0 ? (
              <select
                className={styles.inlineSelect}
                value={resolved.collaboratorId ?? ""}
                onChange={(event) =>
                  onPatch(draft.rowIndex, { collaboratorLabel: event.currentTarget.value })
                }
              >
                <option value="">-- Chọn CTV --</option>
                {collaborators.map((c) => (
                  <option key={c.collaborator_id} value={c.collaborator_id}>
                    {c.display_name} ({c.collaborator_id})
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                className={styles.inlineInput}
                value={draft.collaboratorLabel}
                onChange={(event) =>
                  onPatch(draft.rowIndex, { collaboratorLabel: event.currentTarget.value })
                }
              />
            )}
          </label>
        ) : null}

        <label className={styles.inlineField}>
          <span>Trạng thái làm việc</span>
          <select
            className={styles.inlineSelect}
            value={resolved.employmentStatus}
            onChange={(event) => {
              const nextStatus = event.currentTarget.value;
              onPatch(draft.rowIndex, {
                employmentStatusRaw: nextStatus,
                ...(nextStatus !== "OFF" ? { leaveDateRaw: "", leaveReasonText: "" } : {}),
              });
            }}
          >
            <option value="ON">Đang làm</option>
            <option value="UNCONFIRMED">Đang chờ việc</option>
            <option value="OFF">Đã nghỉ</option>
          </select>
        </label>

        {resolved.employmentStatus === "OFF" ? (
          <>
            <label className={styles.inlineField}>
              <span>Ngày nghỉ</span>
              <input
                type="text"
                placeholder="YYYY-MM-DD hoặc DD/MM/YYYY"
                className={`${styles.inlineInput} ${styles.monoText}`}
                value={draft.leaveDateRaw}
                onChange={(event) =>
                  onPatch(draft.rowIndex, { leaveDateRaw: event.currentTarget.value })
                }
              />
            </label>
            <label className={styles.inlineField}>
              <span>Lý do nghỉ</span>
              <input
                type="text"
                className={styles.inlineInput}
                value={draft.leaveReasonText}
                onChange={(event) =>
                  onPatch(draft.rowIndex, { leaveReasonText: event.currentTarget.value })
                }
              />
            </label>
          </>
        ) : null}

        <label className={styles.inlineField}>
          <span>Giới tính</span>
          <select
            className={styles.inlineSelect}
            value={resolved.gender ?? ""}
            onChange={(event) =>
              onPatch(draft.rowIndex, { genderRaw: event.currentTarget.value })
            }
          >
            <option value="">-- Không khai báo --</option>
            <option value="MALE">Nam</option>
            <option value="FEMALE">Nữ</option>
            <option value="OTHER">Khác</option>
          </select>
        </label>

        <label className={styles.inlineField}>
          <span>Ngày sinh</span>
          <input
            type="text"
            placeholder="YYYY-MM-DD hoặc DD/MM/YYYY"
            className={styles.inlineInput}
            value={draft.dateOfBirthRaw}
            onChange={(event) =>
              onPatch(draft.rowIndex, { dateOfBirthRaw: event.currentTarget.value })
            }
          />
        </label>

        <label className={styles.inlineField}>
          <span>Số điện thoại</span>
          <input
            type="text"
            className={`${styles.inlineInput} ${styles.monoText}`}
            value={draft.phone}
            onChange={(event) => onPatch(draft.rowIndex, { phone: event.currentTarget.value })}
          />
        </label>

        <label className={styles.inlineField}>
          <span>Số tài khoản (STK)</span>
          <input
            type="text"
            className={`${styles.inlineInput} ${styles.monoText}`}
            value={draft.accountNumber}
            onChange={(event) =>
              onPatch(draft.rowIndex, { accountNumber: event.currentTarget.value })
            }
          />
        </label>

        <label className={styles.inlineField}>
          <span>Ngân hàng</span>
          <input
            type="text"
            className={styles.inlineInput}
            value={draft.bankName}
            onChange={(event) => onPatch(draft.rowIndex, { bankName: event.currentTarget.value })}
          />
        </label>

        <label className={styles.inlineField}>
          <span>Chủ tài khoản</span>
          <input
            type="text"
            className={styles.inlineInput}
            value={draft.accountHolderName}
            onChange={(event) =>
              onPatch(draft.rowIndex, { accountHolderName: event.currentTarget.value })
            }
          />
        </label>
      </div>

      <div className={styles.inlineEditorFooter}>
        <button type="button" className={styles.smallBtn} onClick={onClose}>
          Xong
        </button>
      </div>
    </div>
  );
}

export function WorkerProfileExcelImportDialog({
  open,
  onOpenChange,
  referenceDate,
  ensureCatalog,
  catalogFor,
  capabilities,
  defaultProjectId,
  onSaved,
}: WorkerProfileExcelImportDialogProps) {
  const [pasteText, setPasteText] = useState("");
  const [draftRows, setDraftRows] = useState<WorkerBatchDraftRow[]>([]);
  const [parseError, setParseError] = useState("");
  const [unknownHeaders, setUnknownHeaders] = useState<string[]>([]);
  const [templateBusy, setTemplateBusy] = useState(false);

  const [previewMap, setPreviewMap] = useState<Map<number, WorkerIdentityBatchPreviewRowResult>>(
    () => new Map(),
  );
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [previewUnauthenticated, setPreviewUnauthenticated] = useState(false);

  const [excludedRowIndices, setExcludedRowIndices] = useState<Set<number>>(() => new Set());
  const [editingRowIndex, setEditingRowIndex] = useState<number | null>(null);

  const [commitBusy, setCommitBusy] = useState(false);
  const [commitError, setCommitError] = useState("");
  const [commitUnauthenticated, setCommitUnauthenticated] = useState(false);
  const [commitRetryState, setCommitRetryState] =
    useState<WorkerIdentityBatchSubmissionState | null>(null);
  const [commitRowErrors, setCommitRowErrors] = useState<Map<number, string>>(() => new Map());
  const [commitResult, setCommitResult] = useState<WorkerBatchCommitResponse | null>(null);

  const previewAbortRef = useRef<AbortController | null>(null);
  const previewSeqRef = useRef(0);
  const commitIntentRef = useRef<TransitionIntentKeyState>(EMPTY_INTENT_KEY);
  const commitInFlightRef = useRef(false);

  const baseEvaluatedRows = useMemo(
    () =>
      evaluateWorkerBatchRows({
        rows: draftRows,
        catalogFor,
        defaultProjectId,
      }),
    [catalogFor, defaultProjectId, draftRows],
  );

  const evaluatedRows = useMemo(
    () => applyServerBatchOverlay(baseEvaluatedRows, previewMap, commitRowErrors),
    [baseEvaluatedRows, commitRowErrors, previewMap],
  );

  const catalogDates = useMemo(() => {
    const dates = new Set<string>();
    if (referenceDate) dates.add(referenceDate);
    for (const row of draftRows) {
      if (row.firstWorkDate) dates.add(row.firstWorkDate);
    }
    return [...dates].sort();
  }, [draftRows, referenceDate]);

  useEffect(() => {
    if (!open) return;
    for (const date of catalogDates) {
      void ensureCatalog(date).catch(() => undefined);
    }
  }, [catalogDates, ensureCatalog, open]);

  useEffect(() => {
    return () => {
      previewAbortRef.current?.abort();
    };
  }, []);

  const resetServerFeedback = useCallback(() => {
    previewAbortRef.current?.abort();
    setPreviewMap(new Map());
    setPreviewError("");
    setPreviewUnauthenticated(false);
    setCommitError("");
    setCommitUnauthenticated(false);
    setCommitRetryState(null);
    setCommitRowErrors(new Map());
    setCommitResult(null);
    commitIntentRef.current = EMPTY_INTENT_KEY;
  }, []);

  const applyParsedRows = useCallback(
    (result: ReturnType<typeof parseWorkerBatchPasteText>) => {
      resetServerFeedback();
      setEditingRowIndex(null);
      setExcludedRowIndices(new Set());
      if (!result.ok) {
        setDraftRows([]);
        setUnknownHeaders([]);
        setParseError(result.message);
        return;
      }
      setParseError("");
      setUnknownHeaders(result.unknownHeaders);
      setDraftRows(result.rows);
    },
    [resetServerFeedback],
  );

  const handlePasteChange = useCallback(
    (nextText: string) => {
      setPasteText(nextText);
      if (nextText.trim() === "") {
        resetServerFeedback();
        setDraftRows([]);
        setParseError("");
        setUnknownHeaders([]);
        setEditingRowIndex(null);
        setExcludedRowIndices(new Set());
        return;
      }
      applyParsedRows(parseWorkerBatchPasteText(nextText));
    },
    [applyParsedRows, resetServerFeedback],
  );

  const handleFileSelected = useCallback(
    async (file: File | null) => {
      if (!file) return;
      setPasteText("");
      const parsed = await parseWorkerBatchXlsxFile(file);
      applyParsedRows(parsed);
    },
    [applyParsedRows],
  );

  const handleDownloadTemplate = useCallback(async () => {
    if (templateBusy) return;
    setTemplateBusy(true);
    try {
      const bytes = await createWorkerBatchImportTemplate();
      const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const blob = new Blob([copy as ArrayBuffer], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = WORKER_BATCH_TEMPLATE_FILENAME;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } finally {
      setTemplateBusy(false);
    }
  }, [templateBusy]);

  const previewableInputs = useMemo(
    () =>
      baseEvaluatedRows
        .map((item) => item.previewRowInput)
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null),
    [baseEvaluatedRows],
  );

  const previewKey = useMemo(
    () => batchPreviewInputKey(previewableInputs),
    [previewableInputs],
  );
  const previewInputsRef = useRef(previewableInputs);
  useEffect(() => {
    previewInputsRef.current = previewableInputs;
  }, [previewableInputs]);

  const runServerPreview = useCallback(
    async (inputs: typeof previewableInputs) => {
      previewAbortRef.current?.abort();
      if (inputs.length === 0) {
        setPreviewBusy(false);
        setPreviewError("");
        setPreviewMap(new Map());
        return;
      }
      const controller = new AbortController();
      previewAbortRef.current = controller;
      const seq = ++previewSeqRef.current;
      setPreviewBusy(true);
      setPreviewError("");
      setPreviewUnauthenticated(false);

      const outcome = await postWorkerBatchPreview({
        rows: inputs,
        signal: controller.signal,
      });

      if (seq !== previewSeqRef.current) return;
      setPreviewBusy(false);

      if (!outcome.ok) {
        if (outcome.kind === "aborted") return;
        setPreviewUnauthenticated(outcome.kind === "unauthenticated");
        setPreviewError(workerBatchErrorMessage(outcome.code, outcome.rowIndex));
        return;
      }

      const nextMap = new Map<number, WorkerIdentityBatchPreviewRowResult>();
      for (const row of outcome.data.rows) {
        nextMap.set(row.row_index, row);
      }
      setPreviewMap(nextMap);
    },
    [],
  );

  // Auto-run server preflight keyed on serialized previewKey (not array identity), and never post-commit.
  const hasCommitResult = commitResult !== null;
  useEffect(() => {
    if (!shouldAutoRunBatchPreview({ open, hasCommitResult, previewKey })) return;
    const timer = window.setTimeout(() => {
      void runServerPreview(previewInputsRef.current);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [hasCommitResult, open, previewKey, runServerPreview]);

  const handlePatchRow = useCallback((rowIndex: number, patch: Partial<WorkerBatchDraftRow>) => {
    setDraftRows((current) =>
      current.map((row) => (row.rowIndex === rowIndex ? { ...row, ...patch } : row)),
    );
    setPreviewMap((current) => {
      if (!current.has(rowIndex)) return current;
      const next = new Map(current);
      next.delete(rowIndex);
      return next;
    });
    setCommitRowErrors((current) => {
      if (!current.has(rowIndex)) return current;
      const next = new Map(current);
      next.delete(rowIndex);
      return next;
    });
    setCommitError("");
    setCommitRetryState(null);
    setCommitResult(null);
    commitIntentRef.current = EMPTY_INTENT_KEY;
  }, []);

  const handleRemoveRow = useCallback((rowIndex: number) => {
    setDraftRows((current) => current.filter((row) => row.rowIndex !== rowIndex));
    setPreviewMap((current) => {
      const next = new Map(current);
      next.delete(rowIndex);
      return next;
    });
    setExcludedRowIndices((current) => {
      const next = new Set(current);
      next.delete(rowIndex);
      return next;
    });
    setEditingRowIndex((current) => (current === rowIndex ? null : current));
    setCommitError("");
    setCommitRetryState(null);
    commitIntentRef.current = EMPTY_INTENT_KEY;
  }, []);

  const toggleRowSelection = useCallback((rowIndex: number) => {
    setExcludedRowIndices((current) => {
      const next = new Set(current);
      if (next.has(rowIndex)) next.delete(rowIndex);
      else next.add(rowIndex);
      return next;
    });
    setCommitRetryState(null);
    commitIntentRef.current = EMPTY_INTENT_KEY;
  }, []);

  const committableRows = useMemo(
    () => evaluatedRows.filter((row) => row.canCommit),
    [evaluatedRows],
  );

  const selectedCommittableRows = useMemo(
    () => committableRows.filter((row) => !excludedRowIndices.has(row.draft.rowIndex)),
    [committableRows, excludedRowIndices],
  );

  const allValidSelected =
    committableRows.length > 0 && selectedCommittableRows.length === committableRows.length;

  const toggleSelectAllValid = useCallback(() => {
    if (allValidSelected) {
      setExcludedRowIndices(new Set(committableRows.map((r) => r.draft.rowIndex)));
    } else {
      setExcludedRowIndices(new Set());
    }
    setCommitRetryState(null);
    commitIntentRef.current = EMPTY_INTENT_KEY;
  }, [allValidSelected, committableRows]);

  const counts = useMemo(() => {
    let existing = 0;
    let createNew = 0;
    let blocked = 0;
    let pending = 0;
    for (const row of evaluatedRows) {
      if (row.badge.kind === "use_existing") existing += 1;
      else if (row.badge.kind === "create_new") createNew += 1;
      else if (row.badge.kind === "pending") pending += 1;
      else blocked += 1;
    }
    return {
      total: evaluatedRows.length,
      committable: committableRows.length,
      selected: selectedCommittableRows.length,
      existing,
      createNew,
      blocked,
      pending,
    };
  }, [committableRows.length, evaluatedRows, selectedCommittableRows.length]);

  const hasIntakePermission = useMemo(() => canCommitWorkerBatch(capabilities), [capabilities]);

  const handleCommit = useCallback(
    async (submissionState: WorkerIdentityBatchSubmissionState) => {
      if (commitInFlightRef.current || previewBusy) return;
      const rowsToCommit = selectedCommittableRows
        .map((item) => item.commitRowInput)
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
      if (rowsToCommit.length === 0) return;

      commitInFlightRef.current = true;
      setCommitBusy(true);
      setCommitError("");
      setCommitUnauthenticated(false);
      setCommitRowErrors(new Map());

      const intent = await workerBatchIntentDigest({ submissionState, rows: rowsToCommit });
      const resolvedKey = resolveIntentKey(
        commitIntentRef.current,
        intent,
        () => crypto.randomUUID(),
      );
      commitIntentRef.current = resolvedKey.state;

      try {
        const outcome = await postWorkerBatchCommit({
          submissionState,
          rows: rowsToCommit,
          idempotencyKey: resolvedKey.key,
        });

        if (outcome.ok) {
          previewAbortRef.current?.abort();
          commitIntentRef.current = clearIntentKey(commitIntentRef.current, intent);
          setCommitRetryState(null);
          setCommitResult(outcome.data);
          onSaved?.(outcome.data);
          return;
        }

        if (outcome.kind === "retry") {
          // Keep the exact same Idempotency-Key so retrying confirms or completes once without duplicates.
          setCommitRetryState(submissionState);
          setCommitError(workerBatchErrorMessage(outcome.code, outcome.rowIndex));
          return;
        }

        commitIntentRef.current = clearIntentKey(commitIntentRef.current, intent);
        setCommitRetryState(null);
        setCommitUnauthenticated(outcome.kind === "unauthenticated");
        const msg = workerBatchErrorMessage(outcome.code, outcome.rowIndex);
        setCommitError(msg);
        if (outcome.rowIndex !== undefined) {
          setCommitRowErrors(new Map([[outcome.rowIndex, msg]]));
          setEditingRowIndex(outcome.rowIndex);
        }
      } finally {
        commitInFlightRef.current = false;
        setCommitBusy(false);
      }
    },
    [onSaved, previewBusy, selectedCommittableRows],
  );

  const handleDialogOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen && commitBusy) return;
      if (!nextOpen) previewAbortRef.current?.abort();
      onOpenChange(nextOpen);
    },
    [commitBusy, onOpenChange],
  );

  const handleClearAll = useCallback(() => {
    setPasteText("");
    setDraftRows([]);
    setParseError("");
    setUnknownHeaders([]);
    setEditingRowIndex(null);
    setExcludedRowIndices(new Set());
    resetServerFeedback();
  }, [resetServerFeedback]);

  const canSubmitActions =
    hasIntakePermission &&
    selectedCommittableRows.length > 0 &&
    !previewBusy &&
    !commitBusy &&
    commitResult === null;

  return (
    <Dialog.Root open={open} onOpenChange={handleDialogOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content
          className={styles.dialog}
          data-testid="worker-batch-import-dialog"
          aria-describedby="worker-batch-import-description"
        >
          <div className={styles.header}>
            <div className={styles.titleGroup}>
              <Dialog.Title className={styles.title}>
                Nhập danh sách người lao động từ Excel (.xlsx / Dán bảng)
              </Dialog.Title>
              <Dialog.Description id="worker-batch-import-description" className={styles.description}>
                Tải lên tệp .xlsx (tệp mẫu hoặc tệp xuất danh sách NLĐ) hoặc dán từ Excel/Google Sheets
                (tối đa {WORKER_BATCH_MAX_ROWS} dòng). Máy chủ kiểm tra trước từng CCCD và lưu nguyên tử
                các dòng hợp lệ.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                className={styles.secondaryBtn}
                disabled={commitBusy}
                data-testid="batch-close-top"
              >
                Đóng
              </button>
            </Dialog.Close>
          </div>

          <div className={styles.body}>
            <section className={styles.sourcePanel} aria-label="Nguồn dữ liệu Excel">
              <div className={styles.sourceActions}>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  disabled={templateBusy || commitBusy}
                  data-testid="batch-download-template"
                  onClick={() => void handleDownloadTemplate()}
                >
                  {templateBusy ? "Đang tạo tệp mẫu…" : "Tải tệp mẫu (.xlsx)"}
                </button>

                <label className={styles.filePickerLabel}>
                  <input
                    type="file"
                    accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    className={styles.filePickerInput}
                    disabled={commitBusy}
                    data-testid="batch-upload-xlsx"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0] ?? null;
                      event.currentTarget.value = "";
                      void handleFileSelected(file);
                    }}
                  />
                  Chọn tệp .xlsx
                </label>

                {draftRows.length > 0 ? (
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    disabled={previewBusy || commitBusy || hasCommitResult || previewableInputs.length === 0}
                    data-testid="batch-run-preview"
                    onClick={() => void runServerPreview(previewableInputs)}
                  >
                    {previewBusy ? "Đang kiểm tra máy chủ…" : "Kiểm tra lại trên máy chủ"}
                  </button>
                ) : null}

                {draftRows.length > 0 || pasteText !== "" ? (
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    disabled={commitBusy}
                    data-testid="batch-clear"
                    onClick={handleClearAll}
                  >
                    Xóa danh sách
                  </button>
                ) : null}
              </div>

              <label className={styles.pasteField}>
                <span>Hoặc dán trực tiếp từ Excel / Google Sheets (có dòng tiêu đề)</span>
                <textarea
                  className={styles.pasteTextarea}
                  data-testid="batch-paste-textarea"
                  aria-label="Dữ liệu dán từ Excel hoặc Google Sheets"
                  rows={4}
                  spellCheck={false}
                  disabled={commitBusy}
                  placeholder="Dán bảng có cột: CMT/CCCD, Họ và tên, Dự án, Ngày bắt đầu làm việc, Người tuyển / Vendor, Loại hình LĐ..."
                  value={pasteText}
                  onChange={(event) => handlePasteChange(event.currentTarget.value)}
                />
              </label>

              <p className={styles.hintText}>
                Hỗ trợ tệp mẫu cũ, tệp mẫu mới (có riêng cột Mã NLĐ và Mã đợt) và tệp xuất Excel từ
                danh sách NLĐ. Cột CCCD luôn được giữ đúng 12 chữ số dạng văn bản (không mất số 0 đầu).
              </p>
            </section>

            {parseError ? (
              <div className={styles.alertBox} role="alert" data-testid="batch-parse-error">
                {parseError}
              </div>
            ) : null}

            {unknownHeaders.length > 0 ? (
              <div className={styles.warningBox} role="status" data-testid="batch-unknown-headers">
                Một số cột không dùng để nhập liệu đã được bỏ qua: {unknownHeaders.join(", ")}.
              </div>
            ) : null}

            {previewError ? (
              <div className={styles.alertBox} role="alert" data-testid="batch-preview-error">
                <span>{previewError}</span>
                {previewUnauthenticated ? (
                  <a href="/login">Đăng nhập lại</a>
                ) : null}
              </div>
            ) : null}

            {commitError ? (
              <div className={styles.alertBox} role="alert" data-testid="batch-commit-error">
                <span>{commitError}</span>
                {commitUnauthenticated ? (
                  <a href="/login">Đăng nhập lại</a>
                ) : null}
                {commitRetryState !== null ? (
                  <div>
                    <button
                      type="button"
                      className={styles.primaryBtn}
                      disabled={commitBusy}
                      data-testid="batch-commit-retry"
                      onClick={() => void handleCommit(commitRetryState)}
                    >
                      Thử lại với cùng khóa chống trùng
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {commitResult !== null ? (
              <section className={styles.successBox} role="status" data-testid="batch-commit-result">
                <strong>
                  {commitResult.state === "SUBMITTED"
                    ? `Đã gửi chính thức ${commitResult.items.length} người lao động thành công.`
                    : `Đã lưu nháp ${commitResult.items.length} người lao động thành công.`}
                </strong>
                {commitResult.replayed ? (
                  <span>Đã xác nhận kết quả lưu trước đó (không tạo hồ sơ trùng).</span>
                ) : null}
                <ul className={styles.resultList}>
                  {commitResult.items.map((item) => (
                    <li key={`${item.row_index}:${item.entry_id}`}>
                      Dòng #{item.row_index + 1}:{" "}
                      <span className={styles.codeChip}>{item.worker_code}</span> ·{" "}
                      <span className={styles.codeChip}>{item.employee_code}</span> ·{" "}
                      {item.created_profile ? "Tạo hồ sơ mới" : "Dùng hồ sơ đã có"}
                      {item.intake_confirmation_status === "PENDING" ? " · Chờ xác nhận" : ""}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {evaluatedRows.length > 0 ? (
              <>
                <div className={styles.summaryStrip} data-testid="batch-summary" role="status">
                  <div className={styles.summaryMetrics}>
                    <strong>{counts.total} dòng</strong>
                    <span>{counts.committable} hợp lệ</span>
                    <span>{counts.existing} dùng hồ sơ đã có</span>
                    <span>{counts.createNew} tạo hồ sơ mới</span>
                    <span>{counts.blocked} bị chặn / lỗi</span>
                    {counts.pending > 0 ? <span>{counts.pending} chờ kiểm tra</span> : null}
                    <strong>Đã chọn lưu: {counts.selected}</strong>
                  </div>
                  <div className={styles.summaryControls}>
                    <label className={styles.checkboxLabel}>
                      <input
                        type="checkbox"
                        className={styles.checkboxInput}
                        disabled={committableRows.length === 0 || commitBusy}
                        checked={allValidSelected}
                        data-testid="batch-select-all-valid"
                        onChange={toggleSelectAllValid}
                      />
                      <span>Chọn tất cả dòng hợp lệ</span>
                    </label>
                  </div>
                </div>

                {/* Desktop table view (>=768px) */}
                <div className={styles.desktopTableWrap}>
                  <table className={styles.previewTable} data-testid="batch-preview-table">
                    <thead>
                      <tr>
                        <th>Chọn</th>
                        <th>#</th>
                        <th>CCCD</th>
                        <th>Họ và tên</th>
                        <th>Dự án &amp; Ngày bắt đầu</th>
                        <th>Người tuyển &amp; Loại hình</th>
                        <th>Kết quả kiểm tra</th>
                        <th>Thao tác</th>
                      </tr>
                    </thead>
                    <tbody>
                      {evaluatedRows.map((item) => {
                        const isSelected =
                          item.canCommit && !excludedRowIndices.has(item.draft.rowIndex);
                        const isEditing = editingRowIndex === item.draft.rowIndex;
                        const rowCatalog = item.draft.firstWorkDate
                          ? catalogFor(item.draft.firstWorkDate) ?? null
                          : catalogFor(referenceDate) ?? null;

                        return (
                          <Fragment key={item.draft.rowIndex}>
                            <tr
                              className={!item.canCommit ? styles.rowBlocked : undefined}
                              data-testid={`batch-row-${item.draft.rowIndex}`}
                            >
                              <td>
                                <input
                                  type="checkbox"
                                  className={styles.checkboxInput}
                                  aria-label={`Chọn dòng ${item.draft.rowIndex + 1}`}
                                  disabled={!item.canCommit || commitBusy}
                                  checked={isSelected}
                                  data-testid={`batch-select-row-${item.draft.rowIndex}`}
                                  onChange={() => toggleRowSelection(item.draft.rowIndex)}
                                />
                              </td>
                              <td>{item.draft.rowIndex + 1}</td>
                              <td className={styles.monoText}>
                                {item.resolved.nationalIdNormalized ?? (item.draft.nationalId || "—")}
                              </td>
                              <td>
                                <div>{item.draft.displayName || "—"}</div>
                                {item.draft.sourceWorkerCode || item.draft.sourceEmployeeCode ? (
                                  <div className={styles.rowNoteText}>
                                    {[item.draft.sourceWorkerCode, item.draft.sourceEmployeeCode]
                                      .filter(Boolean)
                                      .join(" · ")}
                                  </div>
                                ) : null}
                              </td>
                              <td>
                                <div>{item.resolved.projectDisplay || "—"}</div>
                                <div className={styles.rowNoteText}>
                                  {formatVnDate(item.draft.firstWorkDate || item.draft.firstWorkDateRaw)}
                                </div>
                              </td>
                              <td>
                                <div>{item.resolved.recruiterDisplay || "—"}</div>
                                <div className={styles.rowNoteText}>
                                  {item.resolved.laborTypeDisplay || "—"}
                                </div>
                              </td>
                              <td>
                                <RowStatusBadges item={item} />
                                <RowFeedbackDetails item={item} />
                              </td>
                              <td>
                                <div className={styles.rowActionCell}>
                                  <button
                                    type="button"
                                    className={styles.smallBtn}
                                    disabled={commitBusy}
                                    data-testid={`batch-edit-toggle-${item.draft.rowIndex}`}
                                    onClick={() =>
                                      setEditingRowIndex(isEditing ? null : item.draft.rowIndex)
                                    }
                                  >
                                    {isEditing ? "Đóng sửa" : "Sửa dòng"}
                                  </button>
                                  <button
                                    type="button"
                                    className={styles.smallBtn}
                                    disabled={commitBusy}
                                    data-testid={`batch-remove-row-${item.draft.rowIndex}`}
                                    onClick={() => handleRemoveRow(item.draft.rowIndex)}
                                  >
                                    Bỏ
                                  </button>
                                </div>
                              </td>
                            </tr>
                            {isEditing ? (
                              <tr>
                                <td colSpan={8}>
                                  <InlineRowEditor
                                    item={item}
                                    catalog={rowCatalog}
                                    onPatch={handlePatchRow}
                                    onClose={() => setEditingRowIndex(null)}
                                  />
                                </td>
                              </tr>
                            ) : null}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile card view (<768px) */}
                <ul className={styles.mobileCardList} data-testid="batch-mobile-cards">
                  {evaluatedRows.map((item) => {
                    const isSelected =
                      item.canCommit && !excludedRowIndices.has(item.draft.rowIndex);
                    const isEditing = editingRowIndex === item.draft.rowIndex;
                    const rowCatalog = item.draft.firstWorkDate
                      ? catalogFor(item.draft.firstWorkDate) ?? null
                      : catalogFor(referenceDate) ?? null;

                    return (
                      <li
                        key={item.draft.rowIndex}
                        className={`${styles.mobileCard} ${!item.canCommit ? styles.rowBlocked : ""}`}
                        data-testid={`batch-mobile-card-${item.draft.rowIndex}`}
                      >
                        <div className={styles.mobileCardHeader}>
                          <label className={styles.checkboxLabel}>
                            <input
                              type="checkbox"
                              className={styles.checkboxInput}
                              disabled={!item.canCommit || commitBusy}
                              checked={isSelected}
                              onChange={() => toggleRowSelection(item.draft.rowIndex)}
                            />
                            <span>
                              #{item.draft.rowIndex + 1} · {item.draft.displayName || "Chưa có tên"}
                            </span>
                          </label>
                        </div>

                        <RowStatusBadges item={item} />

                        <div className={styles.mobileCardMeta}>
                          <span>
                            CCCD:{" "}
                            <strong className={styles.monoText}>
                              {item.resolved.nationalIdNormalized ?? (item.draft.nationalId || "—")}
                            </strong>
                          </span>
                          <span>
                            Dự án: {item.resolved.projectDisplay || "—"} · Ngày:{" "}
                            {formatVnDate(item.draft.firstWorkDate || item.draft.firstWorkDateRaw)}
                          </span>
                          <span>
                            Người tuyển: {item.resolved.recruiterDisplay || "—"} · Loại hình:{" "}
                            {item.resolved.laborTypeDisplay || "—"}
                          </span>
                        </div>

                        <RowFeedbackDetails item={item} />

                        <div className={styles.mobileCardActions}>
                          <button
                            type="button"
                            className={styles.smallBtn}
                            disabled={commitBusy}
                            onClick={() =>
                              setEditingRowIndex(isEditing ? null : item.draft.rowIndex)
                            }
                          >
                            {isEditing ? "Đóng sửa" : "Sửa dòng"}
                          </button>
                          <button
                            type="button"
                            className={styles.smallBtn}
                            disabled={commitBusy}
                            onClick={() => handleRemoveRow(item.draft.rowIndex)}
                          >
                            Bỏ dòng
                          </button>
                        </div>

                        {isEditing ? (
                          <InlineRowEditor
                            item={item}
                            catalog={rowCatalog}
                            onPatch={handlePatchRow}
                            onClose={() => setEditingRowIndex(null)}
                          />
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : null}
          </div>

          <div className={styles.footer} aria-busy={commitBusy || previewBusy}>
            <p className={styles.footerNote}>
              {!hasIntakePermission
                ? "Tài khoản hiện tại không có quyền nhập danh sách người lao động."
                : counts.blocked > 0 && counts.selected > 0
                  ? `Chỉ gửi nguyên tử ${counts.selected} dòng hợp lệ đã chọn (bỏ qua ${counts.blocked} dòng bị chặn/lỗi).`
                  : "Các dòng hợp lệ được chọn sẽ lưu nguyên tử trong một giao dịch duy nhất."}
            </p>
            <div className={styles.footerActions}>
              <Dialog.Close asChild>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  disabled={commitBusy}
                  data-testid="batch-close-footer"
                >
                  Đóng
                </button>
              </Dialog.Close>
              <button
                type="button"
                className={styles.secondaryBtn}
                disabled={!canSubmitActions}
                data-testid="batch-commit-draft"
                onClick={() => void handleCommit("DRAFT")}
              >
                {commitBusy
                  ? "Đang lưu…"
                  : `Lưu nháp các dòng hợp lệ (${counts.selected})`}
              </button>
              <button
                type="button"
                className={styles.primaryBtn}
                disabled={!canSubmitActions}
                data-testid="batch-commit-submitted"
                onClick={() => void handleCommit("SUBMITTED")}
              >
                {commitBusy
                  ? "Đang gửi…"
                  : `Gửi chính thức các dòng hợp lệ (${counts.selected})`}
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

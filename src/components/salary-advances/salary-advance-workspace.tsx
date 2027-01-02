"use client";
/* eslint-disable @next/next/no-img-element */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeftRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  History,
  ImagePlus,
  Layers,
  Pencil,
  Printer,
  Receipt,
  Upload,
  UserCheck,
  X,
} from "lucide-react";

import { EmptyState } from "@/components/reporting/empty-state";
import { ErrorState } from "@/components/reporting/error-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import {
  CatalogFilterCombobox,
  type CatalogFilterOption,
} from "@/components/ui/catalog-filter-combobox";
import { CursorLoadMore } from "@/components/ui/cursor-load-more";
import { DataTableContainer } from "@/components/ui/data-table";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { FormDialog } from "@/components/ui/form-dialog";
import {
  ImageLightboxDialog,
  type ImageLightboxTarget,
} from "@/components/ui/image-lightbox-dialog";
import {
  CreateDisbursementBatchModal,
  DisbursementBatchesManagerModal,
  buildDisbursementBatchBillUrl,
  buildDisbursementBatchPrintUrl,
} from "./salary-advance-disbursement-batch-modals";
import {
  SALARY_ADVANCE_QUICK_PERIOD_CHIPS,
  buildRecentPeriodMonthOptions,
  computeMonthPeriodRange,
  computeQuickPeriodRange,
  detectSalaryAdvancePeriodPreset,
  readSavedSalaryAdvancePeriodFilter,
  resolveSalaryAdvanceTodayIso,
  writeSavedSalaryAdvancePeriodFilter,
  type SalaryAdvanceQuickPeriodPreset,
} from "./salary-advance-period-filter";
import { useNotify } from "@/components/ui/notify-provider";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import { WorkerPayrollModeSwitchDialog } from "@/components/workday-payroll/worker-payroll-mode-switch-dialog";
import { VnDateField } from "@/components/ui/vn-date-field";
import { moveTypeaheadIndex, typeaheadKeyAction } from "@/lib/direct-entry/typeahead";
import { uploadDirectEditDocument } from "@/lib/direct-entry/worker-operations-model";
import { formatVnDate } from "@/lib/vn-date-format";
import type {
  SalaryAdvanceActorContext,
  SalaryAdvanceEvidenceReviewDecision,
  SalaryAdvanceEvidenceReviewState,
  SalaryAdvanceHistoryPeriodMode,
  SalaryAdvanceMutationDetailResponse,
  SalaryAdvancePaymentMethod,
  SalaryAdvanceRequestDetail,
  SalaryAdvanceRequestState,
  SalaryAdvanceRequestSummary,
  SalaryAdvanceTransitionAction,
  SalaryAdvanceWorkerHistoryItem,
  SalaryAdvanceWorkerHistoryResponse,
  SalaryAdvanceWorkerListResponse,
  SalaryAdvanceWorkerOption,
} from "@/lib/salary-advance/salary-advance-contract";
import {
  SALARY_ADVANCE_30D_SUMMARY_RULE_NOTICE,
  SALARY_ADVANCE_LIST_PAGE_SIZE,
  buildSalaryAdvanceBatchPrintUrl,
  buildSalaryAdvanceDecisionGuide,
  buildSalaryAdvanceExportUrl,
  buildSalaryAdvanceHistoryEvidencePreviewUrl,
  buildSalaryAdvancePrintVoucherUrl,
  buildSalaryAdvanceWorkerBankQrPreviewUrl,
  SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS,
  canAccessSalaryAdvanceContext,
  countCurrentCycleEvidencePhotos,
  createLatestRequestTracker,
  describeWorkerBankTransferEligibility,
  describeWorkerEligibility,
  evaluateEvidenceComparisonPanel,
  evaluateRequestAttentionForTab,
  extractQldaHandoverEvidenceItems,
  extractSingleDisbursementAccountantBills,
  fetchSalaryAdvanceRequestListPage,
  fetchSalaryAdvanceWorkerHistoryPage,
  filterAndPaginateSalaryAdvanceRequests,
  filterSelectableProjectWorkers,
  formatDateTimeVi,
  formatFileSizeBytes,
  formatSalaryAdvanceBorrowedIdBadge,
  formatSalaryAdvanceBorrowedIdReminder,
  formatVndAmount,
  formatVndAmountInWordsVi,
  formatWorkDateVi,
  formatWorkerRecruiterLabel,
  getEvidenceReviewStateMeta,
  getPaymentMethodMeta,
  getRequestStateMeta,
  getSalaryAdvanceActorRoleLabel,
  getSalaryAdvanceCompletionFilterCopy,
  getSalaryAdvanceEventTone,
  getSalaryAdvanceEventTypeLabel,
  isSalaryAdvanceConflictError,
  newSalaryAdvanceIdempotencyKey,
  normalizePositiveVndInput,
  reconcileSelectedRequestIdFromList,
  reconcileSelectedWorkerEntryId,
  resolveActiveRequestDetail,
  resolveAvailableRequestActions,
  resolveSalaryAdvanceActorDisplayName,
  resolveSalaryAdvanceQueueRoleMode,
  resolveScopedMutationFailureOutcome,
  type SalaryAdvanceCompletionFilter,
  resolveTransitionDisbursementUiState,
  resolveVisibleSalaryAdvanceTabs,
  salaryAdvanceErrorMessage,
  sanitizeWorker30dSummary,
  sortEventsChronologically,
  updateTabBadgeCappedForTab,
  updateTabBadgeCountsForTab,
  uploadSalaryAdvanceEvidenceBatch,
  validateCreateSalaryAdvanceDraft,
  validateEvidenceFilesPreflight,
  validateEvidenceReviewInput,
  validateMessageInput,
  validateTransitionActionInput,
  type LatestRequestTracker,
  type SalaryAdvanceWorkspaceTab,
  type SalaryAdvanceWorkspaceTabId,
} from "@/lib/salary-advance/salary-advance-ui-model";

export const REQUEST_STATE_FILTER_OPTIONS: ReadonlyArray<{
  value: "ALL" | SalaryAdvanceRequestState;
  label: string;
}> = [
  { value: "ALL", label: "Tất cả trạng thái" },
  { value: "OPEN", label: "Chờ Kế toán xử lý" },
  { value: "NEEDS_INFO", label: "Cần bổ sung" },
  { value: "APPROVED", label: "Đã chấp thuận" },
  { value: "REJECTED", label: "Đã từ chối" },
  { value: "WITHDRAWN", label: "Đã rút" },
  { value: "HANDLED_EXTERNALLY", label: "Xử lý ngoài BI" },
];

export const EVIDENCE_STATE_FILTER_OPTIONS: ReadonlyArray<{
  value: "ALL" | SalaryAdvanceEvidenceReviewState;
  label: string;
}> = [
  { value: "ALL", label: "Tất cả ảnh" },
  { value: "NOT_UPLOADED", label: "Chưa tải ảnh" },
  { value: "PENDING_REVIEW", label: "Chờ đối chiếu" },
  { value: "REVIEWED", label: "Đã đối chiếu" },
  { value: "RETAKE_REQUIRED", label: "Cần gửi lại ảnh" },
];

type TransitionDialogState = {
  open: boolean;
  action: SalaryAdvanceTransitionAction;
  title: string;
  description: string;
  submitLabel: string;
  submitVariant: "primary" | "danger" | "secondary";
  requireMessage: boolean;
  messageLabel: string;
  messagePlaceholder: string;
};

type WorkerHistoryDialogTarget =
  | {
      kind: "request";
      requestId: string;
      workerDisplayName: string;
      workerEmployeeCode: string;
      windowFromDate?: string | null;
      windowToDate?: string | null;
    }
  | {
      kind: "project_worker";
      projectId: string;
      workerEntryId: string;
      workerDisplayName: string;
      workerEmployeeCode: string;
      windowFromDate?: string | null;
      windowToDate?: string | null;
    };

function getRequestTracker(
  ref: React.MutableRefObject<LatestRequestTracker | null>
): LatestRequestTracker {
  if (!ref.current) {
    ref.current = createLatestRequestTracker();
  }
  return ref.current;
}

function HeaderTabButton({
  tab,
  isSelected,
  onSelect,
}: {
  tab: SalaryAdvanceWorkspaceTab;
  isSelected: boolean;
  onSelect: (tabId: SalaryAdvanceWorkspaceTabId) => void;
}) {
  const showBadge =
    tab.id === "pm" || tab.id === "accountant" || tab.badgeCount > 0;
  const badgeTone =
    tab.badgeCount > 0
      ? tab.id === "accountant"
        ? "warning"
        : "info"
      : "neutral";
  const badgeTitle = tab.badgeCapped
    ? `Có trên ${tab.badgeCount} yêu cầu (đã chạm giới hạn đếm nhanh)`
    : undefined;
  return (
    <button
      type="button"
      role="tab"
      aria-selected={isSelected}
      data-testid={`salary-advance-tab-${tab.id}`}
      onClick={() => onSelect(tab.id)}
      className={`inline-flex min-h-11 sm:min-h-10 items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-lg border px-3.5 py-2 text-sm font-medium transition-colors ${
        isSelected
          ? "border-[var(--color-primary-border)] bg-[var(--color-primary-bg)] text-[var(--color-primary)]"
          : "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)]"
      }`}
    >
      <span>{tab.label}</span>
      {showBadge ? (
        <span
          data-testid={`salary-advance-tab-badge-${tab.id}`}
          data-badge-capped={tab.badgeCapped ? "true" : "false"}
          title={badgeTitle}
          aria-label={badgeTitle}
        >
          <StatusBadge tone={badgeTone}>{tab.badgeDisplayText}</StatusBadge>
        </span>
      ) : null}
    </button>
  );
}

export function SalaryAdvanceWorkspace() {
  const notify = useNotify();

  const [contextLoading, setContextLoading] = useState(true);
  const [contextError, setContextError] = useState<string | null>(null);
  const [contextErrorCode, setContextErrorCode] = useState<string | null>(null);
  const [context, setContext] = useState<SalaryAdvanceActorContext | null>(null);

  const [activeTab, setActiveTab] = useState<SalaryAdvanceWorkspaceTabId>("pm");
  const [tabBadgeCounts, setTabBadgeCounts] = useState<
    Partial<Record<SalaryAdvanceWorkspaceTabId, number>>
  >({});
  const [tabBadgeCapped, setTabBadgeCapped] = useState<
    Partial<Record<SalaryAdvanceWorkspaceTabId, boolean>>
  >({});
  const [exportingExcel, setExportingExcel] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [exportDialogError, setExportDialogError] = useState<string | null>(null);
  const [exportProjectFilter, setExportProjectFilter] = useState<string>("ALL");
  const [exportCreatedByFilter, setExportCreatedByFilter] = useState<string>("ALL");
  const [exportRequestStateFilter, setExportRequestStateFilter] = useState<
    "ALL" | SalaryAdvanceRequestState
  >("ALL");
  const [exportEvidenceStateFilter, setExportEvidenceStateFilter] = useState<
    "ALL" | SalaryAdvanceEvidenceReviewState
  >("ALL");
  const [exportPaymentMethodFilter, setExportPaymentMethodFilter] = useState<
    "ALL" | SalaryAdvancePaymentMethod
  >("ALL");
  const [exportFromDate, setExportFromDate] = useState<string>("");
  const [exportToDate, setExportToDate] = useState<string>("");
  const [exportExecutedOnly, setExportExecutedOnly] = useState<boolean>(true);
  const [exportSearch, setExportSearch] = useState<string>("");
  const [batchPrintDialogOpen, setBatchPrintDialogOpen] = useState(false);
  const [batchPrintIncludeCover, setBatchPrintIncludeCover] =
    useState<boolean>(true);

  // Queue filter state
  const [projectFilter, setProjectFilter] = useState<string>("ALL");
  const [createdByFilter, setCreatedByFilter] = useState<string>("ALL");
  const [requestStateFilter, setRequestStateFilter] = useState<
    "ALL" | SalaryAdvanceRequestState
  >("ALL");
  const [evidenceStateFilter, setEvidenceStateFilter] = useState<
    "ALL" | SalaryAdvanceEvidenceReviewState
  >("ALL");
  const [fromDateFilter, setFromDateFilter] = useState<string>("");
  const [toDateFilter, setToDateFilter] = useState<string>("");
  const [periodPreset, setPeriodPreset] =
    useState<SalaryAdvanceQuickPeriodPreset>("ALL");
  const [periodMonthFilter, setPeriodMonthFilter] = useState<string>("");
  const periodFilterHydratedRef = useRef<boolean>(false);
  const [undisbursedOnlyFilter, setUndisbursedOnlyFilter] = useState(false);
  const [singleBillUploading, setSingleBillUploading] = useState(false);
  const singleBillInputRef = useRef<HTMLInputElement | null>(null);
  const [searchInput, setSearchInput] = useState<string>("");
  const [appliedSearch, setAppliedSearch] = useState<string>("");

  // Disbursement batch (Gom chi & Gom bill) state
  const [selectedBatchRequestIds, setSelectedBatchRequestIds] = useState<
    string[]
  >([]);
  // Worker payroll mode switch dialog (Tuần ↔ Tháng — Project Accountant / Admin / BoD)
  const [modeSwitchWorker, setModeSwitchWorker] = useState<{
    workerEntryId: string;
    displayName: string;
  } | null>(null);
  const canSwitchPayrollMode = Boolean(
    context &&
      (context.is_project_accountant ||
        context.is_full_admin ||
        context.is_bod)
  );
  const [createBatchModalOpen, setCreateBatchModalOpen] = useState(false);
  const [batchesManagerOpen, setBatchesManagerOpen] = useState(false);
  const [batchesManagerFocusId, setBatchesManagerFocusId] = useState<
    string | null
  >(null);

  // Request list state
  const [requestsLoading, setRequestsLoading] = useState(false);
  const [requestsLoadingMore, setRequestsLoadingMore] = useState(false);
  const [requestsError, setRequestsError] = useState<string | null>(null);
  const [requests, setRequests] = useState<SalaryAdvanceRequestSummary[]>([]);
  const [requestsHasMore, setRequestsHasMore] = useState(false);
  const [requestsNextCursor, setRequestsNextCursor] = useState<string | null>(
    null
  );
  const [completionFilter, setCompletionFilter] =
    useState<SalaryAdvanceCompletionFilter>("PENDING");
  const [listPage, setListPage] = useState<number>(1);
  const completionFilterRef = useRef<SalaryAdvanceCompletionFilter>("PENDING");

  // Selected request detail state
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(
    null
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detail, setDetail] = useState<SalaryAdvanceRequestDetail | null>(null);
  const [selectedEvidenceVersion, setSelectedEvidenceVersion] = useState<
    number | null
  >(null);
  const [conflictBannerMessage, setConflictBannerMessage] = useState<
    string | null
  >(null);

  // Image preview retry flags & fullscreen zoom lightbox
  const [portraitImgError, setPortraitImgError] = useState(false);
  const [evidenceImgError, setEvidenceImgError] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<ImageLightboxTarget | null>(
    null
  );

  // Create request form state (PM)
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [createProjectId, setCreateProjectId] = useState<string>("");
  const [workerSearchInput, setWorkerSearchInput] = useState<string>("");
  const [workerPickerOpen, setWorkerPickerOpen] = useState(false);
  const [workerPickerActiveIndex, setWorkerPickerActiveIndex] = useState(-1);
  const workerPickerContainerRef = useRef<HTMLDivElement | null>(null);
  const workerPickerInputRef = useRef<HTMLInputElement | null>(null);
  const [workersLoading, setWorkersLoading] = useState(false);
  const [workersLoadingMore, setWorkersLoadingMore] = useState(false);
  const [workersError, setWorkersError] = useState<string | null>(null);
  const [workers, setWorkers] = useState<SalaryAdvanceWorkerOption[]>([]);
  const [workersHasMore, setWorkersHasMore] = useState(false);
  const [workersNextCursor, setWorkersNextCursor] = useState<string | null>(
    null
  );
  const [createWorkerEntryId, setCreateWorkerEntryId] = useState<string>("");
  const [createPaymentMethod, setCreatePaymentMethod] = useState<
    "" | SalaryAdvancePaymentMethod
  >("");
  const [createAmountRaw, setCreateAmountRaw] = useState<string>("");
  const [createInitialContent, setCreateInitialContent] = useState<string>("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSubmitting, setCreateSubmitting] = useState(false);

  // Message form state
  const [messageText, setMessageText] = useState<string>("");
  const [messageError, setMessageError] = useState<string | null>(null);
  const [messageSubmitting, setMessageSubmitting] = useState(false);

  // Transition dialog state
  const [transitionDialog, setTransitionDialog] =
    useState<TransitionDialogState | null>(null);
  const [transitionMessageText, setTransitionMessageText] =
    useState<string>("");
  const [transitionConfirmDisbursed, setTransitionConfirmDisbursed] =
    useState<boolean>(false);
  const [transitionReceiptItems, setTransitionReceiptItems] = useState<
    Array<{ file: File; previewUrl: string }>
  >([]);
  const [transitionReceiptUploadProgress, setTransitionReceiptUploadProgress] =
    useState<{ current: number; total: number } | null>(null);
  const transitionReceiptInputRef = useRef<HTMLInputElement | null>(null);
  const transitionReceiptItemsRef = useRef<
    Array<{ file: File; previewUrl: string }>
  >([]);
  const [transitionError, setTransitionError] = useState<string | null>(null);
  const [transitionSubmitting, setTransitionSubmitting] = useState(false);

  // Evidence upload state (PM — up to 5 photos per submission cycle)
  const [evidenceFiles, setEvidenceFiles] = useState<File[]>([]);
  const [evidenceCaptionNote, setEvidenceCaptionNote] = useState<string>("");
  const [evidenceUploadError, setEvidenceUploadError] = useState<string | null>(
    null
  );
  const [evidenceUploading, setEvidenceUploading] = useState(false);
  const [evidenceUploadProgress, setEvidenceUploadProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Evidence review state (Accountant)
  const [evidenceReviewNote, setEvidenceReviewNote] = useState<string>("");
  const [evidenceReviewError, setEvidenceReviewError] = useState<string | null>(
    null
  );
  const [evidenceReviewSubmitting, setEvidenceReviewSubmitting] =
    useState(false);

  // QLDA quick upload for worker bank QR image (`BANK_QR`) on BANK_TRANSFER requests
  const [bankQrUploading, setBankQrUploading] = useState(false);
  const [bankQrUploadError, setBankQrUploadError] = useState<string | null>(null);
  const [bankQrImgError, setBankQrImgError] = useState(false);
  const bankQrInputRef = useRef<HTMLInputElement | null>(null);

  // Quick upload for worker portrait (`WORKER_PORTRAIT`) on CASH requests (Create modal + Detail card)
  const [quickPortraitUploading, setQuickPortraitUploading] = useState(false);
  const [quickPortraitError, setQuickPortraitError] = useState<string | null>(
    null
  );
  const quickPortraitInputRef = useRef<HTMLInputElement | null>(null);
  const [detailPortraitUploading, setDetailPortraitUploading] = useState(false);
  const [detailPortraitUploadError, setDetailPortraitUploadError] = useState<
    string | null
  >(null);
  const detailPortraitInputRef = useRef<HTMLInputElement | null>(null);

  // Worker salary advance history dialog state (PM / Accountant / Supervisory)
  const [historyDialogOpen, setHistoryDialogOpen] = useState(false);
  const [historyDialogTarget, setHistoryDialogTarget] =
    useState<WorkerHistoryDialogTarget | null>(null);
  const [historyPeriodMode, setHistoryPeriodMode] =
    useState<SalaryAdvanceHistoryPeriodMode>("THIS_MONTH");
  const [historyMonth, setHistoryMonth] = useState<string>("");
  const [historyFromDateInput, setHistoryFromDateInput] = useState<string>("");
  const [historyToDateInput, setHistoryToDateInput] = useState<string>("");
  const [appliedHistoryFromDate, setAppliedHistoryFromDate] =
    useState<string>("");
  const [appliedHistoryToDate, setAppliedHistoryToDate] = useState<string>("");
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyData, setHistoryData] =
    useState<SalaryAdvanceWorkerHistoryResponse | null>(null);
  const [historyItems, setHistoryItems] = useState<
    SalaryAdvanceWorkerHistoryItem[]
  >([]);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyNextCursor, setHistoryNextCursor] = useState<string | null>(
    null
  );
  const [historyViewMode, setHistoryViewMode] = useState<"TABLE" | "PHOTO_GRID">(
    "TABLE"
  );

  // Anti-fraud prior-advance photo strip inside Detail & Comparison panel
  const [priorHistoryLoading, setPriorHistoryLoading] = useState(false);
  const [priorHistoryItems, setPriorHistoryItems] = useState<
    SalaryAdvanceWorkerHistoryItem[]
  >([]);
  const [selectedPriorCompareRequestId, setSelectedPriorCompareRequestId] =
    useState<string | null>(null);

  // Admin/BoD edit dialog state (switching CASH <-> BANK_TRANSFER, bank info, amount, content)
  const [adminEditOpen, setAdminEditOpen] = useState(false);
  const [adminEditPaymentMethod, setAdminEditPaymentMethod] =
    useState<SalaryAdvancePaymentMethod>("CASH");
  const [adminEditAmountVnd, setAdminEditAmountVnd] = useState("");
  const [adminEditInitialContent, setAdminEditInitialContent] = useState("");
  const [adminEditBankInstitution, setAdminEditBankInstitution] = useState("");
  const [adminEditBankAccountNumber, setAdminEditBankAccountNumber] =
    useState("");
  const [adminEditBankAccountHolder, setAdminEditBankAccountHolder] =
    useState("");
  const [adminEditReason, setAdminEditReason] = useState("");
  const [adminEditSubmitting, setAdminEditSubmitting] = useState(false);
  const [adminEditError, setAdminEditError] = useState<string | null>(null);

  // Quick bank account (STK) & QR update inside Create Salary Advance dialog
  const [quickBankOpen, setQuickBankOpen] = useState(false);
  const [quickBankCatalog, setQuickBankCatalog] = useState<
    Array<{ bank_id: string; display_name: string }>
  >([]);
  const [quickBankCatalogLoading, setQuickBankCatalogLoading] = useState(false);
  const [quickBankId, setQuickBankId] = useState("");
  const [quickBankCustomName, setQuickBankCustomName] = useState("");
  const [quickBankAccountNumber, setQuickBankAccountNumber] = useState("");
  const [quickBankAccountHolder, setQuickBankAccountHolder] = useState("");
  const [quickBankSaving, setQuickBankSaving] = useState(false);
  const [quickBankError, setQuickBankError] = useState<string | null>(null);
  const [quickQrUploading, setQuickQrUploading] = useState(false);
  const [quickQrError, setQuickQrError] = useState<string | null>(null);
  const quickQrInputRef = useRef<HTMLInputElement | null>(null);

  // Idempotency key refs per user intent
  const createIdempotencyKeyRef = useRef<string>(
    newSalaryAdvanceIdempotencyKey("sa-create")
  );
  const messageIdempotencyKeyRef = useRef<string>(
    newSalaryAdvanceIdempotencyKey("sa-msg")
  );
  const transitionIdempotencyKeyRef = useRef<string>(
    newSalaryAdvanceIdempotencyKey("sa-act")
  );
  const transitionDisburseIdempotencyKeyRef = useRef<string>(
    newSalaryAdvanceIdempotencyKey("sa-disb")
  );
  const adminEditIdempotencyKeyRef = useRef<string>(
    newSalaryAdvanceIdempotencyKey("sa-admin-edit")
  );
  const evidenceReviewKeyRef = useRef<string>(
    newSalaryAdvanceIdempotencyKey("sa-ev-rev")
  );
  const requestsTrackerRef = useRef<LatestRequestTracker | null>(null);
  const detailTrackerRef = useRef<LatestRequestTracker | null>(null);
  const workersTrackerRef = useRef<LatestRequestTracker | null>(null);
  const historyTrackerRef = useRef<LatestRequestTracker | null>(null);
  const priorHistoryTrackerRef = useRef<LatestRequestTracker | null>(null);
  const selectedRequestIdRef = useRef<string | null>(null);
  const requestsRef = useRef<SalaryAdvanceRequestSummary[]>([]);

  const activeDetail = resolveActiveRequestDetail(detail, selectedRequestId);
  const activeWorker30dSummary = useMemo(
    () => sanitizeWorker30dSummary(activeDetail?.worker_advance_30d_summary),
    [activeDetail?.worker_advance_30d_summary]
  );

  const clearTransitionReceiptItems = useCallback(() => {
    for (const item of transitionReceiptItemsRef.current) {
      URL.revokeObjectURL(item.previewUrl);
    }
    transitionReceiptItemsRef.current = [];
    setTransitionReceiptItems([]);
    setTransitionReceiptUploadProgress(null);
    if (transitionReceiptInputRef.current) {
      transitionReceiptInputRef.current.value = "";
    }
  }, []);

  useEffect(() => {
    return () => {
      for (const item of transitionReceiptItemsRef.current) {
        URL.revokeObjectURL(item.previewUrl);
      }
      transitionReceiptItemsRef.current = [];
    };
  }, []);

  const selectRequest = useCallback((nextRequestId: string | null) => {
    const previousRequestId = selectedRequestIdRef.current;
    selectedRequestIdRef.current = nextRequestId;
    setSelectedRequestId(nextRequestId);

    if (previousRequestId !== nextRequestId) {
      getRequestTracker(detailTrackerRef).cancelAll();
      getRequestTracker(historyTrackerRef).cancelAll();
      getRequestTracker(priorHistoryTrackerRef).cancelAll();
      setDetail((prev) =>
        prev && nextRequestId && prev.request.request_id === nextRequestId
          ? prev
          : null
      );
      setDetailLoading(Boolean(nextRequestId));
      setDetailError(null);
      setConflictBannerMessage(null);
      setTransitionDialog(null);
      setTransitionConfirmDisbursed(false);
      clearTransitionReceiptItems();
      setTransitionError(null);
      setAdminEditOpen(false);
      setAdminEditError(null);
      setMessageError(null);
      setEvidenceUploadError(null);
      setEvidenceFiles([]);
      setEvidenceUploadProgress(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      setEvidenceReviewError(null);
      setBankQrUploadError(null);
      setBankQrImgError(false);
      if (bankQrInputRef.current) {
        bankQrInputRef.current.value = "";
      }
      setDetailPortraitUploadError(null);
      if (detailPortraitInputRef.current) {
        detailPortraitInputRef.current.value = "";
      }
      setPriorHistoryItems([]);
      setPriorHistoryLoading(false);
      setSelectedPriorCompareRequestId(null);
      setHistoryDialogOpen(false);
      setHistoryDialogTarget(null);
      setHistoryData(null);
      setHistoryItems([]);
      setHistoryHasMore(false);
      setHistoryNextCursor(null);
      setHistoryError(null);
      setHistoryLoading(false);
      setHistoryLoadingMore(false);
    }
  }, [clearTransitionReceiptItems]);

  useEffect(() => {
    const requestsTracker = getRequestTracker(requestsTrackerRef);
    const detailTracker = getRequestTracker(detailTrackerRef);
    const workersTracker = getRequestTracker(workersTrackerRef);
    const historyTracker = getRequestTracker(historyTrackerRef);
    return () => {
      requestsTracker.cancelAll();
      detailTracker.cancelAll();
      workersTracker.cancelAll();
      historyTracker.cancelAll();
    };
  }, []);

  const visibleTabs = useMemo(() => {
    if (!context) return [];
    return resolveVisibleSalaryAdvanceTabs(
      context,
      tabBadgeCounts,
      tabBadgeCapped
    );
  }, [context, tabBadgeCounts, tabBadgeCapped]);

  const currentTabConfig = useMemo(() => {
    return (
      visibleTabs.find((tab) => tab.id === activeTab) ?? visibleTabs[0] ?? null
    );
  }, [visibleTabs, activeTab]);

  const currentTabId = currentTabConfig?.id ?? null;
  const currentTabQueue = currentTabConfig?.queue ?? null;

  const availableProjectsForCurrentTab = useMemo(() => {
    if (!context || !currentTabId) return [];
    if (currentTabId === "pm") {
      return context.managed_projects;
    }
    if (currentTabId === "accountant") {
      return context.accountant_projects;
    }
    return context.supervisory_projects;
  }, [context, currentTabId]);

  const activeManagedProjects = useMemo(() => {
    if (!context) return [];
    return context.managed_projects.filter((project) => project.active);
  }, [context]);

  const selectedCreateProject = useMemo(() => {
    return (
      activeManagedProjects.find(
        (project) => project.project_id === createProjectId
      ) ?? null
    );
  }, [activeManagedProjects, createProjectId]);

  const selectableCreateWorkers = useMemo(
    () =>
      filterSelectableProjectWorkers(workers, {
        includeIneligibleOnSearch: workerSearchInput.trim().length > 0,
      }),
    [workers, workerSearchInput]
  );

  const selectedCreateWorker = useMemo(() => {
    if (!createWorkerEntryId) return null;
    return (
      workers.find(
        (worker) => worker.worker_entry_id === createWorkerEntryId
      ) ?? null
    );
  }, [workers, createWorkerEntryId]);

  const selectedCreateWorkerEligibility = useMemo(() => {
    if (!selectedCreateWorker) return null;
    return describeWorkerEligibility(selectedCreateWorker);
  }, [selectedCreateWorker]);

  const selectedCreateWorkerBankEligibility = useMemo(() => {
    if (!selectedCreateWorker) return null;
    return describeWorkerBankTransferEligibility(selectedCreateWorker);
  }, [selectedCreateWorker]);

  const selectedCreateWorker30dSummary = useMemo(
    () => sanitizeWorker30dSummary(selectedCreateWorker?.advance_30d_summary),
    [selectedCreateWorker?.advance_30d_summary]
  );

  const loadContext = useCallback(async () => {
    setContextLoading(true);
    setContextError(null);
    setContextErrorCode(null);

    try {
      const response = await fetch("/api/salary-advance/context", {
        method: "GET",
        cache: "no-store",
      });
      const json = (await response.json().catch(() => null)) as
        | { ok?: boolean; data?: SalaryAdvanceActorContext; code?: string }
        | null;

      if (!response.ok || !json?.ok || !json.data) {
        const code = json?.code ?? "SALARY_ADVANCE_UNAVAILABLE";
        setContextErrorCode(code);
        setContextError(salaryAdvanceErrorMessage(code));
        setContext(null);
        return;
      }

      const loadedContext = json.data;
      setContext(loadedContext);
      if (loadedContext.badge_counts) {
        setTabBadgeCounts((prev) => ({
          ...prev,
          ...loadedContext.badge_counts,
        }));
      }
      if (loadedContext.badge_counts_capped) {
        setTabBadgeCapped((prev) => ({
          ...prev,
          ...loadedContext.badge_counts_capped,
        }));
      }

      const initialTabs = resolveVisibleSalaryAdvanceTabs(loadedContext);
      if (initialTabs.length > 0) {
        setActiveTab((prev) =>
          initialTabs.some((t) => t.id === prev) ? prev : initialTabs[0].id
        );
      }

      const firstManaged = loadedContext.managed_projects.find((p) => p.active);
      if (firstManaged) {
        setCreateProjectId((prev) => prev || firstManaged.project_id);
      }
    } catch {
      setContextErrorCode("SALARY_ADVANCE_UNAVAILABLE");
      setContextError(
        salaryAdvanceErrorMessage("SALARY_ADVANCE_NETWORK_ERROR")
      );
      setContext(null);
    } finally {
      setContextLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadContext();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [loadContext]);

  const loadRequests = useCallback(
    async (options?: {
      cursor?: string | null;
      append?: boolean;
      includeBadge?: boolean;
    }) => {
      if (!currentTabId || !currentTabQueue) return;

      const req = getRequestTracker(requestsTrackerRef).begin();
      const isAppend = Boolean(options?.append && options?.cursor);
      if (isAppend) {
        setRequestsLoadingMore(true);
      } else {
        setRequestsLoading(true);
        setRequestsError(null);
      }

      try {
        const outcome = await fetchSalaryAdvanceRequestListPage({
          queue: currentTabQueue,
          projectFilter,
          createdByFilter,
          requestStateFilter,
          evidenceStateFilter,
          fromDate: fromDateFilter,
          toDate: toDateFilter,
          appliedSearch,
          cursor: options?.cursor ?? null,
          append: isAppend,
          includeBadge: Boolean(options?.includeBadge && !isAppend),
          pageSize: 100,
          ticket: req,
        });

        if (outcome.status === "stale") {
          return;
        }

        if (outcome.status === "error") {
          setRequestsError(outcome.message);
          return;
        }

        const nextRows = outcome.data.requests;
        const combined = isAppend
          ? [...requestsRef.current, ...nextRows]
          : nextRows;
        requestsRef.current = combined;
        setRequests(combined);
        if (!isAppend) {
          setListPage(1);
        }
        const isUnfilteredView =
          !isAppend &&
          projectFilter === "ALL" &&
          createdByFilter === "ALL" &&
          requestStateFilter === "ALL" &&
          evidenceStateFilter === "ALL" &&
          fromDateFilter.trim().length === 0 &&
          toDateFilter.trim().length === 0 &&
          appliedSearch.trim().length === 0;
        setTabBadgeCounts((counts) =>
          updateTabBadgeCountsForTab(counts, currentTabId, combined, {
            serverBadgeCount: outcome.data.badge_count,
            isUnfiltered: isUnfilteredView,
            hasMore: outcome.data.has_more,
          })
        );
        setTabBadgeCapped((capped) =>
          updateTabBadgeCappedForTab(capped, currentTabId, {
            serverBadgeCount: outcome.data.badge_count,
            serverBadgeCapped: outcome.data.badge_count_capped,
            isUnfiltered: isUnfilteredView,
            hasMore: outcome.data.has_more,
          })
        );
        setRequestsHasMore(outcome.data.has_more);
        setRequestsNextCursor(outcome.data.next_cursor ?? null);

        if (!isAppend) {
          const loadRoleMode = resolveSalaryAdvanceQueueRoleMode({
            tabId: currentTabId,
            isDisbursingAccountant: context?.is_disbursing_accountant,
            isProjectAccountant: context?.is_project_accountant,
          });
          const filteredView = filterAndPaginateSalaryAdvanceRequests({
            requests: nextRows,
            completionFilter: completionFilterRef.current,
            roleMode: loadRoleMode,
            requestStateFilter,
            evidenceStateFilter,
            appliedSearch,
            page: 1,
            pageSize: SALARY_ADVANCE_LIST_PAGE_SIZE,
          });
          const stillInLoadedList =
            selectedRequestIdRef.current !== null &&
            nextRows.some(
              (item) => item.request_id === selectedRequestIdRef.current
            );
          const nextSelectedId = stillInLoadedList
            ? selectedRequestIdRef.current
            : reconcileSelectedRequestIdFromList(
                selectedRequestIdRef.current,
                filteredView.visibleRequests
              );
          if (nextSelectedId !== selectedRequestIdRef.current) {
            selectRequest(nextSelectedId);
          } else if (nextSelectedId === null) {
            setDetail(null);
            setDetailLoading(false);
          }
        }
      } finally {
        if (req.isCurrent()) {
          setRequestsLoading(false);
          setRequestsLoadingMore(false);
        }
      }
    },
    [
      currentTabId,
      currentTabQueue,
      context?.is_disbursing_accountant,
      context?.is_project_accountant,
      projectFilter,
      createdByFilter,
      requestStateFilter,
      evidenceStateFilter,
      fromDateFilter,
      toDateFilter,
      appliedSearch,
      selectRequest,
    ]
  );

  useEffect(() => {
    if (!currentTabId || !currentTabQueue) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadRequests();
      }
    });
    return () => {
      cancelled = true;
      getRequestTracker(requestsTrackerRef).cancelAll();
    };
  }, [currentTabId, currentTabQueue, loadRequests]);

  const loadRequestDetail = useCallback(
    async (
      requestId: string,
      options?: { preserveConflictBanner?: boolean }
    ) => {
      const req = getRequestTracker(detailTrackerRef).begin();
      setDetail((prev) =>
        prev && prev.request.request_id === requestId ? prev : null
      );
      setDetailLoading(true);
      setDetailError(null);
      if (!options?.preserveConflictBanner) {
        setConflictBannerMessage(null);
      }

      try {
        const response = await fetch(
          `/api/salary-advance/requests/${encodeURIComponent(requestId)}`,
          {
            method: "GET",
            cache: "no-store",
            signal: req.signal,
          }
        );

        const json = (await response.json().catch(() => null)) as
          | { ok?: boolean; data?: SalaryAdvanceRequestDetail; code?: string }
          | null;

        if (!req.isCurrent() || selectedRequestIdRef.current !== requestId) {
          return;
        }

        if (!response.ok || !json?.ok || !json.data) {
          const code = json?.code ?? "SALARY_ADVANCE_UNAVAILABLE";
          setDetailError(salaryAdvanceErrorMessage(code));
          return;
        }

        const loadedDetail = json.data;
        if (loadedDetail.request.request_id !== requestId) {
          return;
        }

        setDetail(loadedDetail);
        setSelectedEvidenceVersion(
          loadedDetail.request.current_evidence?.evidence_version ??
            loadedDetail.evidence_versions[0]?.evidence_version ??
            null
        );
        setPortraitImgError(false);
        setEvidenceImgError(false);

        setRequests((prev) => {
          const updated = prev.map((row) =>
            row.request_id === loadedDetail.request.request_id
              ? loadedDetail.request
              : row
          );
          requestsRef.current = updated;
          return updated;
        });
      } catch {
        if (!req.isCurrent() || selectedRequestIdRef.current !== requestId) {
          return;
        }
        setDetailError(
          salaryAdvanceErrorMessage("SALARY_ADVANCE_NETWORK_ERROR")
        );
      } finally {
        if (req.isCurrent() && selectedRequestIdRef.current === requestId) {
          setDetailLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    selectedRequestIdRef.current = selectedRequestId;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      if (!selectedRequestId) {
        getRequestTracker(detailTrackerRef).cancelAll();
        setDetail(null);
        setDetailLoading(false);
        setDetailError(null);
        return;
      }
      void loadRequestDetail(selectedRequestId);
    });
    return () => {
      cancelled = true;
      getRequestTracker(detailTrackerRef).cancelAll();
    };
  }, [selectedRequestId, loadRequestDetail]);

  const loadProjectWorkers = useCallback(
    async (
      projectId: string,
      search: string,
      options?: { cursor?: string | null; append?: boolean }
    ) => {
      if (!projectId) {
        getRequestTracker(workersTrackerRef).cancelAll();
        setWorkers([]);
        setWorkersHasMore(false);
        setWorkersNextCursor(null);
        setWorkersLoading(false);
        setWorkersLoadingMore(false);
        setWorkersError(null);
        setCreateWorkerEntryId("");
        return;
      }

      const req = getRequestTracker(workersTrackerRef).begin();
      const isAppend = Boolean(options?.append && options?.cursor);
      if (isAppend) {
        setWorkersLoadingMore(true);
      } else {
        setWorkersLoading(true);
        setWorkersError(null);
      }

      try {
        const params = new URLSearchParams();
        params.set("page_size", "30");
        if (search.trim().length > 0) {
          params.set("search", search.trim());
        }
        if (isAppend && options?.cursor) {
          params.set("cursor", options.cursor);
        }

        const response = await fetch(
          `/api/salary-advance/projects/${encodeURIComponent(
            projectId
          )}/workers?${params.toString()}`,
          {
            method: "GET",
            cache: "no-store",
            signal: req.signal,
          }
        );

        const json = (await response.json().catch(() => null)) as
          | {
              ok?: boolean;
              data?: SalaryAdvanceWorkerListResponse;
              code?: string;
            }
          | null;

        if (!req.isCurrent()) {
          return;
        }

        if (!response.ok || !json?.ok || !json.data) {
          const code = json?.code ?? "SALARY_ADVANCE_UNAVAILABLE";
          setWorkersError(salaryAdvanceErrorMessage(code));
          return;
        }

        const includeIneligibleOnSearch = search.trim().length > 0;
        const nextWorkers = filterSelectableProjectWorkers(
          json.data.workers ?? [],
          { includeIneligibleOnSearch }
        );
        setWorkers((prev) =>
          filterSelectableProjectWorkers(
            isAppend ? [...prev, ...nextWorkers] : nextWorkers,
            { includeIneligibleOnSearch }
          )
        );
        setWorkersHasMore(Boolean(json.data.has_more));
        setWorkersNextCursor(json.data.next_cursor ?? null);

        if (!isAppend) {
          setCreateWorkerEntryId((prev) =>
            reconcileSelectedWorkerEntryId(prev, nextWorkers)
          );
        }
      } catch {
        if (!req.isCurrent()) {
          return;
        }
        setWorkersError(
          salaryAdvanceErrorMessage("SALARY_ADVANCE_NETWORK_ERROR")
        );
      } finally {
        if (req.isCurrent()) {
          setWorkersLoading(false);
          setWorkersLoadingMore(false);
        }
      }
    },
    []
  );

  const [workersLoadedAllMode, setWorkersLoadedAllMode] = useState(false);

  useEffect(() => {
    if (!createDialogOpen || !createProjectId) {
      getRequestTracker(workersTrackerRef).cancelAll();
      return;
    }
    let cancelled = false;
    const trimmed = workerSearchInput.trim();
    if (trimmed.length === 0) {
      if (!workersLoadedAllMode) {
        getRequestTracker(workersTrackerRef).cancelAll();
        queueMicrotask(() => {
          if (!cancelled) {
            setWorkers([]);
            setWorkersHasMore(false);
            setWorkersNextCursor(null);
            setWorkersLoading(false);
            setWorkersLoadingMore(false);
            setWorkersError(null);
          }
        });
        return () => {
          cancelled = true;
          getRequestTracker(workersTrackerRef).cancelAll();
        };
      }
      queueMicrotask(() => {
        if (!cancelled) {
          void loadProjectWorkers(createProjectId, "");
        }
      });
      return () => {
        cancelled = true;
        getRequestTracker(workersTrackerRef).cancelAll();
      };
    }

    const timerId = window.setTimeout(() => {
      if (!cancelled) {
        void loadProjectWorkers(createProjectId, workerSearchInput);
      }
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
      getRequestTracker(workersTrackerRef).cancelAll();
    };
  }, [
    createDialogOpen,
    createProjectId,
    workerSearchInput,
    workersLoadedAllMode,
    loadProjectWorkers,
  ]);

  useEffect(() => {
    if (!workerPickerOpen) return;
    const handleMouseDown = (event: MouseEvent) => {
      if (
        workerPickerContainerRef.current &&
        !workerPickerContainerRef.current.contains(event.target as Node)
      ) {
        setWorkerPickerOpen(false);
        setWorkerPickerActiveIndex(-1);
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, [workerPickerOpen]);

  const handleTabChange = (nextTabId: SalaryAdvanceWorkspaceTabId) => {
    if (nextTabId === activeTab) return;
    getRequestTracker(requestsTrackerRef).cancelAll();
    getRequestTracker(detailTrackerRef).cancelAll();
    requestsRef.current = [];
    setRequests([]);
    setRequestsHasMore(false);
    setRequestsNextCursor(null);
    setRequestsLoading(true);
    setRequestsLoadingMore(false);
    setRequestsError(null);
    selectRequest(null);
    setActiveTab(nextTabId);
    completionFilterRef.current = "PENDING";
    setCompletionFilter("PENDING");
    setProjectFilter("ALL");
    setCreatedByFilter("ALL");
    setRequestStateFilter("ALL");
    setEvidenceStateFilter("ALL");
    setSelectedBatchRequestIds([]);
    setSearchInput("");
    setAppliedSearch("");
    setConflictBannerMessage(null);
  };

  const handleConflictReload = useCallback(
    async (requestId: string, code: string) => {
      if (selectedRequestIdRef.current !== requestId) {
        await loadRequests({ includeBadge: true });
        return;
      }
      const msg = salaryAdvanceErrorMessage(code);
      setConflictBannerMessage(msg);
      notify.warning({
        title: "Dữ liệu vừa thay đổi (409 Conflict)",
        description: msg,
      });
      await Promise.all([
        loadRequestDetail(requestId, { preserveConflictBanner: true }),
        loadRequests({ includeBadge: true }),
      ]);
    },
    [loadRequestDetail, loadRequests, notify]
  );

  const applyMutationDetailResponse = useCallback(
    (
      mutationData: SalaryAdvanceMutationDetailResponse,
      options?: { forceSelect?: boolean }
    ) => {
      const updatedDetail: SalaryAdvanceRequestDetail = {
        request: mutationData.request,
        events: mutationData.events,
        evidence_versions: mutationData.evidence_versions,
        worker_advance_30d_summary:
          mutationData.worker_advance_30d_summary ?? null,
      };
      if (options?.forceSelect) {
        getRequestTracker(detailTrackerRef).cancelAll();
        selectedRequestIdRef.current = updatedDetail.request.request_id;
        setSelectedRequestId(updatedDetail.request.request_id);
        setDetailLoading(false);
        setDetailError(null);
      }
      if (
        options?.forceSelect ||
        selectedRequestIdRef.current === updatedDetail.request.request_id
      ) {
        setDetail((prev) => ({
          ...updatedDetail,
          worker_advance_30d_summary:
            mutationData.worker_advance_30d_summary !== undefined
              ? mutationData.worker_advance_30d_summary
              : prev?.request.request_id === updatedDetail.request.request_id
                ? prev.worker_advance_30d_summary ?? null
                : null,
        }));
        setSelectedEvidenceVersion(
          updatedDetail.request.current_evidence?.evidence_version ??
            updatedDetail.evidence_versions[0]?.evidence_version ??
            null
        );
        setConflictBannerMessage(null);
      }
      setRequests((prev) => {
        const updated = prev.map((row) =>
          row.request_id === updatedDetail.request.request_id
            ? updatedDetail.request
            : row
        );
        requestsRef.current = updated;
        return updated;
      });
    },
    []
  );

  const resetHistoryDialogState = useCallback(() => {
    getRequestTracker(historyTrackerRef).cancelAll();
    setHistoryDialogOpen(false);
    setHistoryDialogTarget(null);
    setHistoryData(null);
    setHistoryItems([]);
    setHistoryHasMore(false);
    setHistoryNextCursor(null);
    setHistoryError(null);
    setHistoryLoading(false);
    setHistoryLoadingMore(false);
  }, []);

  const loadWorkerHistory = useCallback(
    async (
      target: WorkerHistoryDialogTarget,
      periodMode: SalaryAdvanceHistoryPeriodMode,
      params: {
        month: string;
        fromDate: string;
        toDate: string;
        cursor?: string | null;
        append?: boolean;
      }
    ) => {
      if (
        target.kind === "request"
          ? !target.requestId
          : !target.projectId || !target.workerEntryId
      ) {
        return;
      }
      if (periodMode === "MONTH" && !/^\d{4}-\d{2}$/.test(params.month.trim())) {
        setHistoryError("Vui lòng chọn tháng hợp lệ (YYYY-MM).");
        return;
      }
      if (periodMode === "CUSTOM_RANGE") {
        const fromTrimmed = params.fromDate.trim();
        const toTrimmed = params.toDate.trim();
        if (
          !/^\d{4}-\d{2}-\d{2}$/.test(fromTrimmed) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(toTrimmed)
        ) {
          setHistoryError("Vui lòng chọn đầy đủ từ ngày và đến ngày hợp lệ.");
          return;
        }
        if (fromTrimmed > toTrimmed) {
          setHistoryError("Ngày bắt đầu không được lớn hơn ngày kết thúc.");
          return;
        }
      }

      const req = getRequestTracker(historyTrackerRef).begin();
      const isAppend = Boolean(params.append && params.cursor);
      if (isAppend) {
        setHistoryLoadingMore(true);
      } else {
        setHistoryLoading(true);
        setHistoryError(null);
      }

      try {
        const outcome = await fetchSalaryAdvanceWorkerHistoryPage({
          ...(target.kind === "request"
            ? { requestId: target.requestId }
            : {
                projectId: target.projectId,
                workerEntryId: target.workerEntryId,
              }),
          periodMode,
          month: periodMode === "MONTH" ? params.month.trim() : null,
          fromDate:
            periodMode === "CUSTOM_RANGE" ? params.fromDate.trim() : null,
          toDate: periodMode === "CUSTOM_RANGE" ? params.toDate.trim() : null,
          cursor: params.cursor ?? null,
          append: isAppend,
          pageSize: 20,
          ticket: req,
        });

        if (outcome.status === "stale") {
          return;
        }

        if (outcome.status === "error") {
          setHistoryError(outcome.message);
          return;
        }

        const page = outcome.data;
        setHistoryData(page);
        setHistoryItems((prev) =>
          isAppend ? [...prev, ...page.items] : page.items
        );
        setHistoryHasMore(page.has_more);
        setHistoryNextCursor(page.next_cursor);
      } finally {
        if (req.isCurrent()) {
          setHistoryLoading(false);
          setHistoryLoadingMore(false);
        }
      }
    },
    []
  );

  const openWorkerHistoryDialogWithTarget = useCallback(
    (
      target: WorkerHistoryDialogTarget,
      options?: {
        initialPeriodMode?: SalaryAdvanceHistoryPeriodMode;
        initialViewMode?: "TABLE" | "PHOTO_GRID";
      }
    ) => {
      const defaultMonth =
        context?.authorization_date?.slice(0, 7) ??
        new Date().toISOString().slice(0, 7);
      const defaultFromDate =
        target.windowFromDate ?? `${defaultMonth}-01`;
      const defaultToDate =
        target.windowToDate ??
        context?.authorization_date ??
        new Date().toISOString().slice(0, 10);

      setHistoryDialogTarget(target);
      setHistoryPeriodMode(options?.initialPeriodMode ?? "THIS_MONTH");
      setHistoryViewMode(options?.initialViewMode ?? "TABLE");
      setHistoryMonth(defaultMonth);
      setHistoryFromDateInput(defaultFromDate);
      setHistoryToDateInput(defaultToDate);
      setAppliedHistoryFromDate(defaultFromDate);
      setAppliedHistoryToDate(defaultToDate);
      setHistoryError(null);
      setHistoryData(null);
      setHistoryItems([]);
      setHistoryHasMore(false);
      setHistoryNextCursor(null);
      setHistoryDialogOpen(true);
    },
    [context?.authorization_date]
  );

  const handleOpenWorkerHistoryDialog = (options?: {
    initialPeriodMode?: SalaryAdvanceHistoryPeriodMode;
    initialViewMode?: "TABLE" | "PHOTO_GRID";
  }) => {
    if (!activeDetail) return;
    openWorkerHistoryDialogWithTarget(
      {
        kind: "request",
        requestId: activeDetail.request.request_id,
        workerDisplayName: activeDetail.request.worker_display_name,
        workerEmployeeCode: activeDetail.request.worker_employee_code,
        windowFromDate: activeWorker30dSummary?.window_from_date ?? null,
        windowToDate: activeWorker30dSummary?.window_to_date ?? null,
      },
      options
    );
  };

  const activeDetailRequestId = activeDetail?.request.request_id ?? null;

  useEffect(() => {
    if (!activeDetailRequestId) {
      getRequestTracker(priorHistoryTrackerRef).cancelAll();
      return;
    }
    const tracker = getRequestTracker(priorHistoryTrackerRef);
    const ticket = tracker.begin();
    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled || !ticket.isCurrent()) return;
      setPriorHistoryLoading(true);
      void fetchSalaryAdvanceWorkerHistoryPage({
        requestId: activeDetailRequestId,
        periodMode: "ALL",
        pageSize: 8,
        ticket,
      }).then((outcome) => {
        if (cancelled || outcome.status === "stale" || !ticket.isCurrent()) {
          return;
        }
        setPriorHistoryLoading(false);
        if (outcome.status === "success") {
          const priorWithPhotos = outcome.data.items.filter(
            (item) =>
              item.request_id !== activeDetailRequestId &&
              Boolean(buildSalaryAdvanceHistoryEvidencePreviewUrl(item))
          );
          setPriorHistoryItems(priorWithPhotos.slice(0, 6));
        } else {
          setPriorHistoryItems([]);
        }
      });
    });

    return () => {
      cancelled = true;
      tracker.cancelAll();
    };
  }, [activeDetailRequestId]);

  const selectedPriorCompareItem = useMemo(
    () =>
      priorHistoryItems.find(
        (item) => item.request_id === selectedPriorCompareRequestId
      ) ?? null,
    [priorHistoryItems, selectedPriorCompareRequestId]
  );

  const handleOpenCreateWorkerHistoryDialog = () => {
    if (!createProjectId || !selectedCreateWorker) return;
    openWorkerHistoryDialogWithTarget({
      kind: "project_worker",
      projectId: createProjectId,
      workerEntryId: selectedCreateWorker.worker_entry_id,
      workerDisplayName: selectedCreateWorker.display_name,
      workerEmployeeCode: selectedCreateWorker.employee_code,
      windowFromDate: selectedCreateWorker30dSummary?.window_from_date ?? null,
      windowToDate: selectedCreateWorker30dSummary?.window_to_date ?? null,
    });
  };

  useEffect(() => {
    if (!historyDialogOpen || !historyDialogTarget) {
      getRequestTracker(historyTrackerRef).cancelAll();
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadWorkerHistory(historyDialogTarget, historyPeriodMode, {
          month: historyMonth,
          fromDate: appliedHistoryFromDate,
          toDate: appliedHistoryToDate,
        });
      }
    });
    return () => {
      cancelled = true;
      getRequestTracker(historyTrackerRef).cancelAll();
    };
  }, [
    historyDialogOpen,
    historyDialogTarget,
    historyPeriodMode,
    historyMonth,
    appliedHistoryFromDate,
    appliedHistoryToDate,
    loadWorkerHistory,
  ]);

  const resetQuickBankState = () => {
    setQuickBankOpen(false);
    setQuickBankId("");
    setQuickBankCustomName("");
    setQuickBankAccountNumber("");
    setQuickBankAccountHolder("");
    setQuickBankError(null);
    setQuickQrError(null);
    if (quickQrInputRef.current) {
      quickQrInputRef.current.value = "";
    }
    setQuickPortraitError(null);
    if (quickPortraitInputRef.current) {
      quickPortraitInputRef.current.value = "";
    }
  };

  const handleSelectCreateWorker = (workerEntryId: string) => {
    if (historyDialogTarget?.kind === "project_worker") {
      resetHistoryDialogState();
    }
    resetQuickBankState();
    setCreateWorkerEntryId(workerEntryId);
    setWorkerPickerOpen(false);
    setWorkerPickerActiveIndex(-1);
  };

  const handleWorkerPickerKeyDown = (
    event: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (!createProjectId || createSubmitting) return;
    const action = typeaheadKeyAction(event.key, event.nativeEvent.isComposing);
    if (action === null || action === "ignore") return;
    if (action === "down" || action === "up") {
      event.preventDefault();
      setWorkerPickerOpen(true);
      setWorkerPickerActiveIndex((idx) =>
        moveTypeaheadIndex(idx, selectableCreateWorkers.length, action)
      );
    } else if (action === "commit") {
      const activeWorker =
        workerPickerActiveIndex >= 0 &&
        workerPickerActiveIndex < selectableCreateWorkers.length
          ? selectableCreateWorkers[workerPickerActiveIndex]
          : null;
      if (activeWorker) {
        event.preventDefault();
        handleSelectCreateWorker(activeWorker.worker_entry_id);
      }
    } else if (action === "close") {
      if (workerPickerOpen) {
        event.preventDefault();
        event.stopPropagation?.();
        setWorkerPickerOpen(false);
        setWorkerPickerActiveIndex(-1);
      }
    } else if (action === "tab") {
      setWorkerPickerOpen(false);
      setWorkerPickerActiveIndex(-1);
    }
  };

  const handleUploadWorkerBankQr = async (file: File | null) => {
    if (!activeDetail || !file || bankQrUploading) return;
    setBankQrUploadError(null);

    const mime = (file.type || "").trim().toLowerCase();
    if (mime !== "image/jpeg" && mime !== "image/png") {
      setBankQrUploadError("Ảnh mã QR chỉ chấp nhận định dạng JPEG hoặc PNG.");
      return;
    }
    if (file.size < 1 || file.size > 10 * 1024 * 1024) {
      setBankQrUploadError("Ảnh mã QR phải lớn hơn 0 và không vượt quá 10 MB.");
      return;
    }

    const entryId = activeDetail.request.worker_entry_id;
    const targetRequestId = activeDetail.request.request_id;
    setBankQrUploading(true);

    try {
      const entryRes = await fetch(
        `/api/direct-entry/entries/${encodeURIComponent(entryId)}`,
        { method: "GET", cache: "no-store", credentials: "same-origin" }
      );
      const entryJson = (await entryRes.json().catch(() => null)) as
        | { ok?: boolean; entry?: { version?: number } }
        | null;
      const entryVersion = entryJson?.entry?.version;
      if (!entryRes.ok || !entryJson?.ok || typeof entryVersion !== "number") {
        setBankQrUploadError(
          "Không đọc được phiên bản hồ sơ NLĐ để tải ảnh mã QR. Vui lòng thử lại."
        );
        return;
      }

      const uploadRes = await uploadDirectEditDocument({
        entryId,
        expectedEntryVersion: entryVersion,
        docType: "BANK_QR",
        file,
        reason: "QLDA tải ảnh mã QR tài khoản nhận tiền",
        idempotencyKey: newSalaryAdvanceIdempotencyKey("qr-up"),
      });
      if (!uploadRes.ok) {
        setBankQrUploadError(uploadRes.message);
        return;
      }

      setBankQrImgError(false);
      notify.success({
        title: "Đã cập nhật ảnh mã QR tài khoản",
        description:
          "Kế toán có thể quét mã QR này ngay trên phiếu ứng lương chuyển khoản.",
      });
      if (selectedRequestIdRef.current === targetRequestId) {
        await loadRequestDetail(targetRequestId);
      }
    } catch {
      setBankQrUploadError(
        "Mất kết nối mạng khi tải ảnh mã QR. Vui lòng thử lại."
      );
    } finally {
      setBankQrUploading(false);
      if (bankQrInputRef.current) {
        bankQrInputRef.current.value = "";
      }
    }
  };

  const handleDetailWorkerPortraitUpload = async (file: File | null) => {
    if (!activeDetail || !file) return;
    setDetailPortraitUploadError(null);
    if (file.type !== "image/jpeg" && file.type !== "image/png") {
      setDetailPortraitUploadError(
        "Ảnh chân dung NLĐ chỉ chấp nhận định dạng JPEG hoặc PNG."
      );
      return;
    }
    if (file.size < 1 || file.size > 10 * 1024 * 1024) {
      setDetailPortraitUploadError(
        "Ảnh chân dung NLĐ phải lớn hơn 0 và không vượt quá 10 MB."
      );
      return;
    }

    const entryId = activeDetail.request.worker_entry_id;
    const targetRequestId = activeDetail.request.request_id;
    setDetailPortraitUploading(true);

    try {
      const entryRes = await fetch(
        `/api/direct-entry/entries/${encodeURIComponent(entryId)}`,
        { method: "GET", cache: "no-store", credentials: "same-origin" }
      );
      const entryJson = (await entryRes.json().catch(() => null)) as
        | { ok?: boolean; entry?: { version?: number } }
        | null;
      const entryVersion = entryJson?.entry?.version;
      if (!entryRes.ok || !entryJson?.ok || typeof entryVersion !== "number") {
        setDetailPortraitUploadError(
          "Không đọc được phiên bản hồ sơ NLĐ để tải ảnh chân dung. Vui lòng thử lại."
        );
        return;
      }

      const uploadRes = await uploadDirectEditDocument({
        entryId,
        expectedEntryVersion: entryVersion,
        docType: "WORKER_PORTRAIT",
        file,
        reason: "Cập nhật nhanh ảnh chân dung hồ sơ NLĐ trên phiếu ứng lương tiền mặt",
        idempotencyKey: newSalaryAdvanceIdempotencyKey("sa-dpt"),
      });
      if (!uploadRes.ok) {
        setDetailPortraitUploadError(uploadRes.message);
        return;
      }

      setPortraitImgError(false);
      notify.success({
        title: "Đã cập nhật ảnh chân dung hồ sơ NLĐ",
        description:
          "Kế toán đã có thể đối chiếu và xác nhận «Đã đối chiếu» trên phiếu ứng lương này.",
      });
      if (selectedRequestIdRef.current === targetRequestId) {
        await loadRequestDetail(targetRequestId);
      }
      await loadRequests({ includeBadge: true });
    } catch {
      setDetailPortraitUploadError(
        "Mất kết nối mạng khi tải ảnh chân dung NLĐ. Vui lòng thử lại."
      );
    } finally {
      setDetailPortraitUploading(false);
      if (detailPortraitInputRef.current) {
        detailPortraitInputRef.current.value = "";
      }
    }
  };

  const loadQuickBankCatalogIfNeeded = async () => {
    if (quickBankCatalog.length > 0 || quickBankCatalogLoading) return;
    setQuickBankCatalogLoading(true);
    try {
      const todayIso =
        context?.authorization_date &&
        /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(context.authorization_date)
          ? context.authorization_date
          : new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const res = await fetch(
        `/api/direct-entry/catalog?effective_date=${encodeURIComponent(todayIso)}`,
        { method: "GET", cache: "no-store", credentials: "same-origin" }
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        catalog?: { banks?: Array<{ bank_id: string; display_name: string }> };
      } | null;
      if (res.ok && json?.ok && Array.isArray(json.catalog?.banks)) {
        setQuickBankCatalog(json.catalog.banks);
      }
    } catch {
      // Fallback to manual bank name entry if catalog fetch fails
    } finally {
      setQuickBankCatalogLoading(false);
    }
  };

  const handleToggleQuickBankPanel = () => {
    if (quickBankOpen) {
      setQuickBankOpen(false);
      setQuickBankError(null);
      setQuickQrError(null);
      return;
    }
    if (!selectedCreateWorker) return;
    const existingBank = selectedCreateWorker.bank_account ?? null;
    setQuickBankId("");
    setQuickBankCustomName(existingBank?.institution_name ?? "");
    setQuickBankAccountNumber(existingBank?.account_number ?? "");
    setQuickBankAccountHolder(
      existingBank?.account_holder_name || selectedCreateWorker.display_name || ""
    );
    setQuickBankError(null);
    setQuickQrError(null);
    setQuickBankOpen(true);
    void loadQuickBankCatalogIfNeeded();
  };

  const handleSaveQuickBankAccount = async () => {
    if (!selectedCreateWorker || !createProjectId || quickBankSaving) return;
    setQuickBankError(null);

    const trimmedAcc = quickBankAccountNumber.replace(/\s+/g, "");
    if (!/^[A-Za-z0-9]{1,64}$/.test(trimmedAcc)) {
      setQuickBankError(
        "Số tài khoản chỉ gồm chữ cái không dấu và chữ số (1–64 ký tự, không khoảng trắng)."
      );
      return;
    }
    const trimmedHolder = quickBankAccountHolder.trim();
    if (!trimmedHolder) {
      setQuickBankError(
        "Vui lòng nhập tên chủ tài khoản ngân hàng (chính chủ NLĐ)."
      );
      return;
    }
    const useCatalogBank =
      quickBankId.trim().length > 0 && quickBankId !== "__OTHER__";
    const trimmedCustomName = quickBankCustomName.trim();
    if (!useCatalogBank && !trimmedCustomName) {
      setQuickBankError(
        "Vui lòng chọn ngân hàng trong danh sách hoặc nhập tên ngân hàng / ví."
      );
      return;
    }

    const entryId = selectedCreateWorker.worker_entry_id;
    const refreshSearch =
      workerSearchInput.trim() || selectedCreateWorker.employee_code || "";
    setQuickBankSaving(true);
    try {
      const entryRes = await fetch(
        `/api/direct-entry/entries/${encodeURIComponent(entryId)}`,
        { method: "GET", cache: "no-store", credentials: "same-origin" }
      );
      const entryJson = (await entryRes.json().catch(() => null)) as {
        ok?: boolean;
        entry?: { version?: number };
      } | null;
      const entryVersion = entryJson?.entry?.version;
      if (!entryRes.ok || !entryJson?.ok || typeof entryVersion !== "number") {
        setQuickBankError(
          "Không đọc được phiên bản hồ sơ NLĐ để cập nhật STK. Vui lòng thử lại."
        );
        return;
      }

      const editRes = await fetch(
        `/api/direct-entry/entries/${encodeURIComponent(entryId)}/privileged-edit`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": newSalaryAdvanceIdempotencyKey("sa-qbank"),
          },
          body: JSON.stringify({
            expected_entry_version: entryVersion,
            reason: "Cập nhật nhanh STK nhận tiền từ màn hình ứng lương",
            patch: {
              payment: {
                state: "provided",
                bank_id: useCatalogBank ? quickBankId.trim() : null,
                bank_name: useCatalogBank ? null : trimmedCustomName,
                account_number: trimmedAcc,
                account_holder_name: trimmedHolder,
              },
            },
          }),
        }
      );
      const editJson = (await editRes.json().catch(() => null)) as {
        ok?: boolean;
        code?: string;
        message?: string;
      } | null;

      if (!editRes.ok || !editJson?.ok) {
        const code = editJson?.code ?? "";
        if (code === "FORBIDDEN" || editRes.status === 403) {
          setQuickBankError(
            "Tài khoản hiện tại không có quyền cập nhật trực tiếp hồ sơ NLĐ này."
          );
        } else if (
          code === "ENTRY_VERSION_CONFLICT" ||
          editRes.status === 409
        ) {
          setQuickBankError(
            "Hồ sơ NLĐ vừa có thay đổi mới, vui lòng bấm «Lưu STK vào hồ sơ NLĐ» lại."
          );
        } else {
          setQuickBankError(
            editJson?.message ||
              "Không thể cập nhật STK vào hồ sơ NLĐ. Vui lòng kiểm tra lại thông tin."
          );
        }
        return;
      }

      notify.success({
        title: "Đã cập nhật STK vào hồ sơ NLĐ",
        description: `${selectedCreateWorker.display_name} · STK ${trimmedAcc}`,
      });
      setQuickBankOpen(false);
      await loadProjectWorkers(createProjectId, refreshSearch);
    } catch {
      setQuickBankError(
        "Mất kết nối mạng khi cập nhật STK. Vui lòng thử lại."
      );
    } finally {
      setQuickBankSaving(false);
    }
  };

  const handleUploadQuickBankQr = async (file: File | null) => {
    if (!selectedCreateWorker || !createProjectId || !file || quickQrUploading) {
      return;
    }
    setQuickQrError(null);

    const mime = (file.type || "").trim().toLowerCase();
    if (mime !== "image/jpeg" && mime !== "image/png") {
      setQuickQrError("Ảnh mã QR chỉ chấp nhận định dạng JPEG hoặc PNG.");
      return;
    }
    if (file.size < 1 || file.size > 10 * 1024 * 1024) {
      setQuickQrError("Ảnh mã QR phải lớn hơn 0 và không vượt quá 10 MB.");
      return;
    }

    const entryId = selectedCreateWorker.worker_entry_id;
    const refreshSearch =
      workerSearchInput.trim() || selectedCreateWorker.employee_code || "";
    setQuickQrUploading(true);

    try {
      const entryRes = await fetch(
        `/api/direct-entry/entries/${encodeURIComponent(entryId)}`,
        { method: "GET", cache: "no-store", credentials: "same-origin" }
      );
      const entryJson = (await entryRes.json().catch(() => null)) as {
        ok?: boolean;
        entry?: { version?: number };
      } | null;
      const entryVersion = entryJson?.entry?.version;
      if (!entryRes.ok || !entryJson?.ok || typeof entryVersion !== "number") {
        setQuickQrError(
          "Không đọc được phiên bản hồ sơ NLĐ để tải ảnh mã QR. Vui lòng thử lại."
        );
        return;
      }

      const uploadRes = await uploadDirectEditDocument({
        entryId,
        expectedEntryVersion: entryVersion,
        docType: "BANK_QR",
        file,
        reason: "Cập nhật nhanh ảnh mã QR nhận tiền từ màn hình ứng lương",
        idempotencyKey: newSalaryAdvanceIdempotencyKey("sa-qqr"),
      });
      if (!uploadRes.ok) {
        setQuickQrError(uploadRes.message);
        return;
      }

      notify.success({
        title: "Đã tải ảnh mã QR nhận tiền",
        description:
          "Hồ sơ NLĐ đã đủ điều kiện tạo đơn ứng lương Chuyển khoản bằng mã QR.",
      });
      setQuickBankOpen(false);
      await loadProjectWorkers(createProjectId, refreshSearch);
    } catch {
      setQuickQrError(
        "Mất kết nối mạng khi tải ảnh mã QR. Vui lòng thử lại."
      );
    } finally {
      setQuickQrUploading(false);
      if (quickQrInputRef.current) {
        quickQrInputRef.current.value = "";
      }
    }
  };

  const handleQuickCreateWorkerPortraitUpload = async (file: File | null) => {
    if (!selectedCreateWorker || !createProjectId || !file) return;
    setQuickPortraitError(null);
    if (file.type !== "image/jpeg" && file.type !== "image/png") {
      setQuickPortraitError(
        "Ảnh chân dung NLĐ chỉ chấp nhận định dạng JPEG hoặc PNG."
      );
      return;
    }
    if (file.size < 1 || file.size > 10 * 1024 * 1024) {
      setQuickPortraitError(
        "Ảnh chân dung NLĐ phải lớn hơn 0 và không vượt quá 10 MB."
      );
      return;
    }

    const entryId = selectedCreateWorker.worker_entry_id;
    const refreshSearch =
      workerSearchInput.trim() || selectedCreateWorker.employee_code || "";
    setQuickPortraitUploading(true);

    try {
      const entryRes = await fetch(
        `/api/direct-entry/entries/${encodeURIComponent(entryId)}`,
        { method: "GET", cache: "no-store", credentials: "same-origin" }
      );
      const entryJson = (await entryRes.json().catch(() => null)) as {
        ok?: boolean;
        entry?: { version?: number };
      } | null;
      const entryVersion = entryJson?.entry?.version;
      if (!entryRes.ok || !entryJson?.ok || typeof entryVersion !== "number") {
        setQuickPortraitError(
          "Không đọc được phiên bản hồ sơ NLĐ để tải ảnh chân dung. Vui lòng thử lại."
        );
        return;
      }

      const uploadRes = await uploadDirectEditDocument({
        entryId,
        expectedEntryVersion: entryVersion,
        docType: "WORKER_PORTRAIT",
        file,
        reason: "Cập nhật nhanh ảnh chân dung hồ sơ NLĐ từ màn hình ứng lương",
        idempotencyKey: newSalaryAdvanceIdempotencyKey("sa-qpt"),
      });
      if (!uploadRes.ok) {
        setQuickPortraitError(uploadRes.message);
        return;
      }

      notify.success({
        title: "Đã cập nhật ảnh chân dung hồ sơ NLĐ",
        description:
          "Hồ sơ NLĐ đã có ảnh chân dung chuẩn để Kế toán đối chiếu khi ứng lương tiền mặt.",
      });
      await loadProjectWorkers(createProjectId, refreshSearch);
    } catch {
      setQuickPortraitError(
        "Mất kết nối mạng khi tải ảnh chân dung NLĐ. Vui lòng thử lại."
      );
    } finally {
      setQuickPortraitUploading(false);
      if (quickPortraitInputRef.current) {
        quickPortraitInputRef.current.value = "";
      }
    }
  };

  const handleOpenCreateDialog = () => {
    const defaultProject =
      activeManagedProjects.find((p) => p.has_active_accountant) ??
      activeManagedProjects[0] ??
      null;
    setCreateProjectId(defaultProject?.project_id ?? "");
    setWorkerSearchInput("");
    setWorkerPickerOpen(false);
    setWorkerPickerActiveIndex(-1);
    setCreateWorkerEntryId("");
    setCreatePaymentMethod("");
    setCreateAmountRaw("");
    setCreateInitialContent("");
    setCreateError(null);
    resetQuickBankState();
    createIdempotencyKeyRef.current =
      newSalaryAdvanceIdempotencyKey("sa-create");
    setCreateDialogOpen(true);
  };

  const handleOpenExportDialog = () => {
    setExportError(null);
    setExportDialogError(null);
    setExportProjectFilter(projectFilter);
    setExportCreatedByFilter(createdByFilter);
    setExportRequestStateFilter(requestStateFilter);
    setExportEvidenceStateFilter(evidenceStateFilter);
    setExportPaymentMethodFilter("ALL");
    setExportFromDate(fromDateFilter);
    setExportToDate(toDateFilter);
    const defaultExecutedOnly =
      requestStateFilter === "ALL" ||
      requestStateFilter === "APPROVED" ||
      requestStateFilter === "HANDLED_EXTERNALLY";
    setExportExecutedOnly(defaultExecutedOnly);
    setExportSearch(appliedSearch);
    setExportDialogOpen(true);
  };

  const handleOpenBatchPrintDialog = () => {
    setExportDialogError(null);
    setExportProjectFilter(projectFilter);
    setExportCreatedByFilter(createdByFilter);
    setExportRequestStateFilter(requestStateFilter);
    setExportEvidenceStateFilter(evidenceStateFilter);
    setExportPaymentMethodFilter("ALL");
    setExportFromDate(fromDateFilter);
    setExportToDate(toDateFilter);
    const defaultExecutedOnly =
      requestStateFilter === "ALL" ||
      requestStateFilter === "APPROVED" ||
      requestStateFilter === "HANDLED_EXTERNALLY";
    setExportExecutedOnly(defaultExecutedOnly);
    setExportSearch(appliedSearch);
    setBatchPrintIncludeCover(true);
    setBatchPrintDialogOpen(true);
  };

  const queueTodayIso = useMemo(
    () => resolveSalaryAdvanceTodayIso(context?.authorization_date),
    [context?.authorization_date],
  );

  const periodMonthOptions = useMemo(
    () => buildRecentPeriodMonthOptions(queueTodayIso, 18, periodMonthFilter),
    [queueTodayIso, periodMonthFilter],
  );

  useEffect(() => {
    if (periodFilterHydratedRef.current) return;
    periodFilterHydratedRef.current = true;
    const saved = readSavedSalaryAdvancePeriodFilter(queueTodayIso);
    if (!saved) return;
    queueMicrotask(() => {
      setPeriodPreset(saved.preset);
      setPeriodMonthFilter(saved.month);
      setFromDateFilter(saved.fromDate);
      setToDateFilter(saved.toDate);
    });
  }, [queueTodayIso]);

  const applyQuickPeriodPreset = (
    preset: "THIS_WEEK" | "THIS_MONTH" | "LAST_MONTH" | "ALL",
  ) => {
    const next = computeQuickPeriodRange(preset, queueTodayIso);
    setPeriodPreset(next.preset);
    setPeriodMonthFilter(next.month);
    setFromDateFilter(next.fromDate);
    setToDateFilter(next.toDate);
    setListPage(1);
    writeSavedSalaryAdvancePeriodFilter(next);
  };

  const applyPeriodMonthSelection = (rawYearMonth: string) => {
    if (!rawYearMonth) {
      applyQuickPeriodPreset("ALL");
      return;
    }
    const range = computeMonthPeriodRange(rawYearMonth);
    if (!range) return;
    const detected = detectSalaryAdvancePeriodPreset(
      range.fromDate,
      range.toDate,
      queueTodayIso,
    );
    const next = {
      preset: detected.preset === "CUSTOM" ? ("MONTH" as const) : detected.preset,
      month: range.month,
      fromDate: range.fromDate,
      toDate: range.toDate,
    };
    setPeriodPreset(next.preset);
    setPeriodMonthFilter(next.month);
    setFromDateFilter(next.fromDate);
    setToDateFilter(next.toDate);
    setListPage(1);
    writeSavedSalaryAdvancePeriodFilter(next);
  };

  const applyManualDateRange = (nextFrom: string, nextTo: string) => {
    const detected = detectSalaryAdvancePeriodPreset(
      nextFrom,
      nextTo,
      queueTodayIso,
    );
    setFromDateFilter(nextFrom);
    setToDateFilter(nextTo);
    setPeriodPreset(detected.preset);
    setPeriodMonthFilter(detected.month);
    setListPage(1);
    writeSavedSalaryAdvancePeriodFilter({
      preset: detected.preset,
      month: detected.month,
      fromDate: nextFrom,
      toDate: nextTo,
    });
  };

  const applyQueueDatePreset = (preset: "TODAY" | "LAST_7_DAYS" | "CLEAR") => {
    if (preset === "CLEAR") {
      applyQuickPeriodPreset("ALL");
      return;
    }
    if (preset === "TODAY") {
      applyManualDateRange(queueTodayIso, queueTodayIso);
      return;
    }
    const baseMs = Date.parse(`${queueTodayIso}T00:00:00Z`);
    if (Number.isFinite(baseMs)) {
      const fromIso = new Date(baseMs - 6 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      applyManualDateRange(fromIso, queueTodayIso);
    }
  };

  const handleLaunchBatchPrint = () => {
    setExportDialogError(null);
    const trimmedFrom = exportFromDate.trim();
    const trimmedTo = exportToDate.trim();
    if (trimmedFrom && trimmedTo && trimmedFrom > trimmedTo) {
      setExportDialogError(
        "Ngày bắt đầu không được lớn hơn ngày kết thúc. Vui lòng kiểm tra lại khoảng ngày."
      );
      return;
    }
    const targetQueue = currentTabConfig?.queue ?? "ACCOUNTANT";
    const batchUrl = buildSalaryAdvanceBatchPrintUrl({
      queue: targetQueue,
      projectFilter: exportProjectFilter,
      createdByFilter: exportCreatedByFilter,
      requestStateFilter: exportRequestStateFilter,
      evidenceStateFilter: exportEvidenceStateFilter,
      paymentMethodFilter: exportPaymentMethodFilter,
      executedOnly: exportExecutedOnly,
      fromDate: trimmedFrom || undefined,
      toDate: trimmedTo || undefined,
      search: exportSearch,
      includeCover: batchPrintIncludeCover,
    });
    if (typeof window !== "undefined") {
      window.open(batchUrl, "_blank", "noopener,noreferrer");
    }
    setBatchPrintDialogOpen(false);
  };

  const applyExportDatePreset = (
    preset: "TODAY" | "THIS_MONTH" | "LAST_30_DAYS" | "ALL"
  ) => {
    setExportDialogError(null);
    if (preset === "ALL") {
      setExportFromDate("");
      setExportToDate("");
      return;
    }
    const todayIso =
      context?.authorization_date &&
      /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(context.authorization_date)
        ? context.authorization_date
        : new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
    if (preset === "TODAY") {
      setExportFromDate(todayIso);
      setExportToDate(todayIso);
      return;
    }
    if (preset === "THIS_MONTH") {
      setExportFromDate(`${todayIso.slice(0, 7)}-01`);
      setExportToDate(todayIso);
      return;
    }
    const baseMs = Date.parse(`${todayIso}T00:00:00Z`);
    const fromIso = new Date(baseMs - 29 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    setExportFromDate(fromIso);
    setExportToDate(todayIso);
  };

  const handleExportExcel = async () => {
    if (exportingExcel) return;
    setExportError(null);
    setExportDialogError(null);

    const trimmedFrom = exportFromDate.trim();
    const trimmedTo = exportToDate.trim();
    if (trimmedFrom && trimmedTo && trimmedFrom > trimmedTo) {
      setExportDialogError(
        "Ngày bắt đầu không được lớn hơn ngày kết thúc. Vui lòng kiểm tra lại khoảng ngày."
      );
      return;
    }

    setExportingExcel(true);

    try {
      const targetQueue = currentTabConfig?.queue ?? "ACCOUNTANT";
      const exportUrl = buildSalaryAdvanceExportUrl({
        queue: targetQueue,
        projectFilter: exportProjectFilter,
        createdByFilter: exportCreatedByFilter,
        requestStateFilter: exportRequestStateFilter,
        evidenceStateFilter: exportEvidenceStateFilter,
        paymentMethodFilter: exportPaymentMethodFilter,
        fromDate: trimmedFrom || null,
        toDate: trimmedTo || null,
        executedOnly: exportExecutedOnly,
        appliedSearch: exportSearch,
      });

      const response = await fetch(exportUrl, {
        method: "GET",
        cache: "no-store",
      });

      if (!response.ok) {
        const json = (await response.json().catch(() => null)) as
          | { code?: string }
          | null;
        const code = json?.code ?? "SALARY_ADVANCE_UNAVAILABLE";
        const msg = salaryAdvanceErrorMessage(code);
        setExportError(msg);
        setExportDialogError(msg);
        notify.error({
          title: "Không thể xuất tệp Excel",
          description: msg,
        });
        return;
      }

      const blob = await response.blob();
      const contentDisposition =
        response.headers.get("Content-Disposition") ?? "";
      const filenameMatch = contentDisposition.match(/filename="?([^";]+)"?/i);
      const filename =
        filenameMatch?.[1] ??
        `ung-luong-doi-soat-${new Date().toISOString().slice(0, 10)}.xlsx`;

      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(objectUrl);

      setExportDialogOpen(false);
      notify.success({
        title: "Đã xuất tệp Excel ứng lương",
        description: exportExecutedOnly
          ? "Tệp Excel các khoản ứng lương đã thực hiện theo điều kiện lọc đã được tải xuống."
          : "Tệp Excel danh sách ứng lương theo điều kiện lọc đã được tải xuống.",
      });
    } catch {
      const msg = salaryAdvanceErrorMessage("SALARY_ADVANCE_NETWORK_ERROR");
      setExportError(msg);
      setExportDialogError(msg);
      notify.error({
        title: "Không thể xuất tệp Excel",
        description: msg,
      });
    } finally {
      setExportingExcel(false);
    }
  };

  const handleSubmitCreateRequest = async () => {
    setCreateError(null);
    const validation = validateCreateSalaryAdvanceDraft({
      projectId: createProjectId,
      hasActiveAccountant: selectedCreateProject?.has_active_accountant,
      workerEntryId: createWorkerEntryId,
      workerSearchText: workerSearchInput,
      paymentMethod: createPaymentMethod,
      selectedWorker: selectedCreateWorker,
      requestedAmountRaw: createAmountRaw,
      initialContent: createInitialContent,
    });

    if (!validation.ok) {
      setCreateError(validation.message);
      return;
    }

    setCreateSubmitting(true);
    try {
      const idempotencyKey = createIdempotencyKeyRef.current;
      const response = await fetch("/api/salary-advance/requests", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          ...validation.payload,
          idempotency_key: idempotencyKey,
        }),
      });

      const json = (await response.json().catch(() => null)) as
        | {
            ok?: boolean;
            data?: SalaryAdvanceMutationDetailResponse;
            code?: string;
          }
        | null;

      if (!response.ok || !json?.ok || !json.data) {
        const code = json?.code ?? "SALARY_ADVANCE_UNAVAILABLE";
        if (isSalaryAdvanceConflictError(response.status, code)) {
          createIdempotencyKeyRef.current =
            newSalaryAdvanceIdempotencyKey("sa-create");
        }
        setCreateError(salaryAdvanceErrorMessage(code));
        return;
      }

      createIdempotencyKeyRef.current =
        newSalaryAdvanceIdempotencyKey("sa-create");
      if (historyDialogTarget?.kind === "project_worker") {
        resetHistoryDialogState();
      }
      setCreateDialogOpen(false);
      notify.success({
        title: "Đã tạo yêu cầu ứng lương",
        description: `Yêu cầu ứng lương cho ${json.data.request.worker_display_name} đã được chuyển tới Kế toán dự án.`,
      });

      applyMutationDetailResponse(json.data, { forceSelect: true });
      await loadRequests({ includeBadge: true });
    } catch {
      setCreateError(
        salaryAdvanceErrorMessage("SALARY_ADVANCE_NETWORK_ERROR")
      );
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleSendMessage = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeDetail) return;
    const targetRequest = activeDetail.request;
    setMessageError(null);

    const validation = validateMessageInput(messageText);
    if (!validation.ok) {
      setMessageError(validation.message);
      return;
    }

    setMessageSubmitting(true);
    try {
      const idempotencyKey = messageIdempotencyKeyRef.current;
      const response = await fetch(
        `/api/salary-advance/requests/${encodeURIComponent(
          targetRequest.request_id
        )}/messages`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            expected_version: targetRequest.version,
            message_text: validation.normalizedMessage,
            idempotency_key: idempotencyKey,
          }),
        }
      );

      const json = (await response.json().catch(() => null)) as
        | {
            ok?: boolean;
            data?: SalaryAdvanceMutationDetailResponse;
            code?: string;
          }
        | null;

      if (!response.ok || !json?.ok || !json.data) {
        const code = json?.code ?? "SALARY_ADVANCE_UNAVAILABLE";
        if (isSalaryAdvanceConflictError(response.status, code)) {
          messageIdempotencyKeyRef.current =
            newSalaryAdvanceIdempotencyKey("sa-msg");
        }
        const failureOutcome = resolveScopedMutationFailureOutcome({
          targetRequestId: targetRequest.request_id,
          currentSelectedRequestId: selectedRequestIdRef.current,
          status: response.status,
          code,
        });
        if (
          !failureOutcome.shouldUpdateSelectedRequestUi ||
          selectedRequestIdRef.current !== targetRequest.request_id
        ) {
          if (failureOutcome.shouldReloadRequestList) {
            await loadRequests({ includeBadge: true });
          }
          return;
        }
        if (failureOutcome.shouldReloadSelectedDetail) {
          await handleConflictReload(targetRequest.request_id, code);
          return;
        }
        setMessageError(failureOutcome.errorMessage);
        return;
      }

      messageIdempotencyKeyRef.current =
        newSalaryAdvanceIdempotencyKey("sa-msg");
      if (selectedRequestIdRef.current === targetRequest.request_id) {
        setMessageText("");
      }
      applyMutationDetailResponse(json.data);
      notify.success({
        title: "Đã gửi tin nhắn",
        description: "Tin nhắn đã được ghi vào lịch sử trao đổi của yêu cầu.",
      });
    } catch {
      if (selectedRequestIdRef.current === targetRequest.request_id) {
        setMessageError(
          salaryAdvanceErrorMessage("SALARY_ADVANCE_NETWORK_ERROR")
        );
      }
    } finally {
      setMessageSubmitting(false);
    }
  };

  const openTransitionActionDialog = (action: SalaryAdvanceTransitionAction) => {
    setTransitionMessageText("");
    setTransitionConfirmDisbursed(false);
    clearTransitionReceiptItems();
    setTransitionError(null);
    transitionIdempotencyKeyRef.current =
      newSalaryAdvanceIdempotencyKey("sa-act");
    transitionDisburseIdempotencyKeyRef.current =
      newSalaryAdvanceIdempotencyKey("sa-disb");

    switch (action) {
      case "APPROVE":
        setTransitionDialog({
          open: true,
          action: "APPROVE",
          title: "Chấp thuận yêu cầu ứng lương",
          description: context?.is_disbursing_accountant
            ? "Kiểm tra đúng số tiền và người đề nghị bên dưới trước khi chấp thuận. Nếu đã chi tiền ngay, tick «Xác nhận đã chi tiền» để tải lên Bill chuyển khoản hoặc Phiếu chi."
            : "Kiểm tra đúng số tiền và người đề nghị bên dưới trước khi chấp thuận. Sau khi chấp thuận, đơn sẽ chuyển sang Kế toán chi tiền thực hiện chi trả.",
          submitLabel: "Xác nhận chấp thuận",
          submitVariant: "primary",
          requireMessage: false,
          messageLabel: "Ghi chú phê duyệt (không bắt buộc)",
          messagePlaceholder:
            "Nhập ghi chú phê duyệt hoặc hướng dẫn cho QLDA (nếu cần)...",
        });
        break;
      case "REJECT":
        setTransitionDialog({
          open: true,
          action: "REJECT",
          title: "Từ chối yêu cầu ứng lương",
          description:
            "Từ chối yêu cầu ứng lương này. Bạn có thể ghi thêm lý do (không bắt buộc) để QLDA nắm được thông tin.",
          submitLabel: "Xác nhận từ chối",
          submitVariant: "danger",
          requireMessage: false,
          messageLabel: "Lý do từ chối (không bắt buộc)",
          messagePlaceholder:
            "Nhập lý do từ chối yêu cầu ứng lương nếu cần...",
        });
        break;
      case "REQUEST_INFO":
        setTransitionDialog({
          open: true,
          action: "REQUEST_INFO",
          title: "Yêu cầu QLDA bổ sung thông tin",
          description:
            "Chuyển trạng thái sang «Cần bổ sung thông tin» để Quản lý dự án cập nhật lại.",
          submitLabel: "Gửi yêu cầu bổ sung",
          submitVariant: "secondary",
          requireMessage: false,
          messageLabel: "Nội dung cần QLDA làm rõ (không bắt buộc)",
          messagePlaceholder:
            "Nhập câu hỏi hoặc thông tin cần QLDA cung cấp thêm nếu cần...",
        });
        break;
      case "PROVIDE_INFO":
        setTransitionDialog({
          open: true,
          action: "PROVIDE_INFO",
          title: "Phản hồi bổ sung thông tin cho Kế toán",
          description:
            "Chuyển yêu cầu trở lại hàng đợi «Đang chờ xử lý» của Kế toán dự án.",
          submitLabel: "Gửi thông tin bổ sung",
          submitVariant: "primary",
          requireMessage: false,
          messageLabel: "Nội dung bổ sung thông tin (không bắt buộc)",
          messagePlaceholder:
            "Nhập thông tin giải trình theo yêu cầu của Kế toán dự án nếu cần...",
        });
        break;
      case "WITHDRAW":
        setTransitionDialog({
          open: true,
          action: "WITHDRAW",
          title: "Rút yêu cầu ứng lương",
          description:
            "Yêu cầu sẽ chuyển sang trạng thái «Đã rút» và kết thúc luồng xử lý. Bạn chỉ có thể rút trước khi Kế toán ra quyết định.",
          submitLabel: "Xác nhận rút yêu cầu",
          submitVariant: "danger",
          requireMessage: false,
          messageLabel: "Lý do rút yêu cầu (không bắt buộc)",
          messagePlaceholder: "Nhập lý do rút yêu cầu nếu cần...",
        });
        break;
      case "MARK_HANDLED_EXTERNALLY":
        setTransitionDialog({
          open: true,
          action: "MARK_HANDLED_EXTERNALLY",
          title: "Đánh dấu đã xử lý ngoài BI",
          description:
            "Sử dụng khi yêu cầu ứng lương này đã được xử lý thông qua quy trình ngoài hệ thống BI.",
          submitLabel: "Xác nhận đã xử lý ngoài BI",
          submitVariant: "secondary",
          requireMessage: false,
          messageLabel: "Ghi chú xử lý ngoài BI (không bắt buộc)",
          messagePlaceholder:
            "Nhập mã chứng từ hoặc ghi chú quy trình ngoài BI...",
        });
        break;
      case "CONFIRM_DISBURSED":
        setTransitionDialog({
          open: true,
          action: "CONFIRM_DISBURSED",
          title: "Xác nhận đã chi tiền ứng lương",
          description:
            "Đối chiếu đúng số tiền và người đề nghị bên dưới, sau đó tick «Xác nhận đã chi tiền» để mở nút tải lên Bill chuyển khoản hoặc Phiếu chi (tùy chọn).",
          submitLabel: "Xác nhận đã chi tiền",
          submitVariant: "primary",
          requireMessage: false,
          messageLabel: "Ghi chú chi tiền (không bắt buộc)",
          messagePlaceholder:
            "VD: Đã chuyển khoản ngân hàng lúc 16:30 / Đã giao tiền mặt...",
        });
        break;
    }
  };

  const closeTransitionDialog = () => {
    if (transitionSubmitting) return;
    setTransitionDialog(null);
    setTransitionConfirmDisbursed(false);
    clearTransitionReceiptItems();
    setTransitionError(null);
  };

  const handleToggleTransitionConfirmDisbursed = (checked: boolean) => {
    setTransitionConfirmDisbursed(checked);
    setTransitionError(null);
    if (!checked) {
      clearTransitionReceiptItems();
    }
  };

  const handleTransitionReceiptSelection = (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    setTransitionError(null);
    const chosenList = Array.from(event.target.files ?? []);
    if (transitionReceiptInputRef.current) {
      transitionReceiptInputRef.current.value = "";
    }
    if (chosenList.length === 0) return;

    const existingCount =
      transitionDialog?.action === "APPROVE" ? 0 : currentCycleEvidenceCount;
    const mergedFiles = [
      ...transitionReceiptItemsRef.current.map((item) => item.file),
      ...chosenList,
    ];
    const preflight = validateEvidenceFilesPreflight(
      mergedFiles,
      existingCount
    );
    if (!preflight.ok) {
      setTransitionError(preflight.message);
      return;
    }

    const appended = chosenList.map((file) => ({
      file,
      previewUrl: URL.createObjectURL(file),
    }));
    const nextItems = [...transitionReceiptItemsRef.current, ...appended];
    transitionReceiptItemsRef.current = nextItems;
    setTransitionReceiptItems(nextItems);
  };

  const handleRemoveTransitionReceiptItem = (indexToRemove: number) => {
    setTransitionError(null);
    const target = transitionReceiptItemsRef.current[indexToRemove];
    if (target) {
      URL.revokeObjectURL(target.previewUrl);
    }
    const nextItems = transitionReceiptItemsRef.current.filter(
      (_, idx) => idx !== indexToRemove
    );
    transitionReceiptItemsRef.current = nextItems;
    setTransitionReceiptItems(nextItems);
  };

  const handleSubmitTransitionAction = async () => {
    if (!activeDetail || !transitionDialog) return;
    const targetRequest = activeDetail.request;
    setTransitionError(null);

    const validation = validateTransitionActionInput({
      action: transitionDialog.action,
      messageText: transitionMessageText,
    });

    if (!validation.ok) {
      setTransitionError(validation.message);
      return;
    }

    if (
      transitionDialog.action === "CONFIRM_DISBURSED" &&
      !transitionConfirmDisbursed
    ) {
      setTransitionError(
        "Vui lòng tick «Xác nhận đã chi tiền» sau khi đối chiếu số tiền và người đề nghị."
      );
      return;
    }

    const canInlineDisburseOnApprove = Boolean(
      context?.is_disbursing_accountant
    );
    const shouldChainConfirmDisbursed =
      transitionDialog.action === "APPROVE" &&
      canInlineDisburseOnApprove &&
      transitionConfirmDisbursed;
    const receiptFilesToUpload =
      ((transitionDialog.action === "APPROVE" && canInlineDisburseOnApprove) ||
        transitionDialog.action === "CONFIRM_DISBURSED") &&
      transitionConfirmDisbursed
        ? transitionReceiptItemsRef.current.map((item) => item.file)
        : [];
    const existingCountForUpload =
      transitionDialog.action === "APPROVE" ? 0 : currentCycleEvidenceCount;

    setTransitionSubmitting(true);
    setTransitionReceiptUploadProgress(null);
    try {
      const idempotencyKey = transitionIdempotencyKeyRef.current;
      const response = await fetch(
        `/api/salary-advance/requests/${encodeURIComponent(
          targetRequest.request_id
        )}/actions`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            action: transitionDialog.action,
            expected_version: targetRequest.version,
            message_text: validation.normalizedMessage,
            idempotency_key: idempotencyKey,
          }),
        }
      );

      const json = (await response.json().catch(() => null)) as
        | {
            ok?: boolean;
            data?: SalaryAdvanceMutationDetailResponse;
            code?: string;
          }
        | null;

      if (!response.ok || !json?.ok || !json.data) {
        const code = json?.code ?? "SALARY_ADVANCE_UNAVAILABLE";
        if (isSalaryAdvanceConflictError(response.status, code)) {
          transitionIdempotencyKeyRef.current =
            newSalaryAdvanceIdempotencyKey("sa-act");
        }
        const failureOutcome = resolveScopedMutationFailureOutcome({
          targetRequestId: targetRequest.request_id,
          currentSelectedRequestId: selectedRequestIdRef.current,
          status: response.status,
          code,
        });
        if (
          !failureOutcome.shouldUpdateSelectedRequestUi ||
          selectedRequestIdRef.current !== targetRequest.request_id
        ) {
          if (failureOutcome.shouldReloadRequestList) {
            await loadRequests({ includeBadge: true });
          }
          return;
        }
        if (failureOutcome.shouldReloadSelectedDetail) {
          setTransitionDialog(null);
          setTransitionConfirmDisbursed(false);
          clearTransitionReceiptItems();
          await handleConflictReload(targetRequest.request_id, code);
          return;
        }
        setTransitionError(failureOutcome.errorMessage);
        return;
      }

      transitionIdempotencyKeyRef.current =
        newSalaryAdvanceIdempotencyKey("sa-act");
      let latestMutationData: SalaryAdvanceMutationDetailResponse = json.data;
      applyMutationDetailResponse(latestMutationData);

      // Step 2 (when APPROVE + checkbox "Xác nhận đã chi tiền" is ticked):
      // Chain CONFIRM_DISBURSED using the updated request version.
      if (shouldChainConfirmDisbursed) {
        const disburseKey = transitionDisburseIdempotencyKeyRef.current;
        const disburseRes = await fetch(
          `/api/salary-advance/requests/${encodeURIComponent(
            targetRequest.request_id
          )}/actions`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": disburseKey,
            },
            body: JSON.stringify({
              action: "CONFIRM_DISBURSED",
              expected_version: latestMutationData.request.version,
              message_text: validation.normalizedMessage,
              idempotency_key: disburseKey,
            }),
          }
        );

        const disburseJson = (await disburseRes.json().catch(() => null)) as
          | {
              ok?: boolean;
              data?: SalaryAdvanceMutationDetailResponse;
              code?: string;
            }
          | null;

        if (!disburseRes.ok || !disburseJson?.ok || !disburseJson.data) {
          transitionDisburseIdempotencyKeyRef.current =
            newSalaryAdvanceIdempotencyKey("sa-disb");
          if (selectedRequestIdRef.current === targetRequest.request_id) {
            setTransitionDialog(null);
            setTransitionMessageText("");
            setTransitionConfirmDisbursed(false);
            clearTransitionReceiptItems();
          }
          notify.warning({
            title: "Đã chấp thuận ứng lương, chưa hoàn tất xác nhận chi tiền",
            description:
              "Phiếu đã chuyển sang trạng thái Đã chấp thuận. Vui lòng bấm «Xác nhận đã chi tiền» để hoàn tất bước chi và tải chứng từ.",
          });
          await loadRequests({ includeBadge: true });
          return;
        }

        transitionDisburseIdempotencyKeyRef.current =
          newSalaryAdvanceIdempotencyKey("sa-disb");
        latestMutationData = disburseJson.data;
        applyMutationDetailResponse(latestMutationData);
      }

      // Step 3 (optional): Upload attached Bill CK / Phiếu chi images
      if (receiptFilesToUpload.length > 0) {
        if (selectedRequestIdRef.current === targetRequest.request_id) {
          setTransitionReceiptUploadProgress({
            current: 1,
            total: receiptFilesToUpload.length,
          });
        }
        const uploadResult = await uploadSalaryAdvanceEvidenceBatch({
          requestId: targetRequest.request_id,
          expectedVersion: latestMutationData.request.version,
          files: receiptFilesToUpload,
          existingCountInCycle: existingCountForUpload,
          captionNote: validation.normalizedMessage,
          onProgress: (current, total) => {
            if (selectedRequestIdRef.current === targetRequest.request_id) {
              setTransitionReceiptUploadProgress({ current, total });
            }
          },
        });

        if (!uploadResult.ok) {
          if (uploadResult.latestData) {
            applyMutationDetailResponse(uploadResult.latestData);
          }
          if (selectedRequestIdRef.current === targetRequest.request_id) {
            setTransitionDialog(null);
            setTransitionMessageText("");
            setTransitionConfirmDisbursed(false);
            clearTransitionReceiptItems();
          }
          notify.warning({
            title: shouldChainConfirmDisbursed
              ? "Đã chấp thuận & xác nhận chi tiền, nhưng chưa tải được ảnh chứng từ"
              : "Đã xác nhận chi tiền, nhưng chưa tải được ảnh chứng từ",
            description: `${uploadResult.message} Bạn có thể tải lại Bill CK / Phiếu chi ở khung chứng từ bên dưới.`,
          });
          await loadRequests({ includeBadge: true });
          return;
        }

        latestMutationData = uploadResult.data;
        applyMutationDetailResponse(latestMutationData);
      }

      if (selectedRequestIdRef.current === targetRequest.request_id) {
        setTransitionDialog(null);
        setTransitionMessageText("");
        setTransitionConfirmDisbursed(false);
        clearTransitionReceiptItems();
      }

      if (shouldChainConfirmDisbursed) {
        notify.success({
          title:
            receiptFilesToUpload.length > 0
              ? "Đã chấp thuận, xác nhận chi tiền & tải chứng từ"
              : "Đã chấp thuận & xác nhận đã chi tiền",
          description: `${formatVndAmount(targetRequest.requested_amount_vnd)} · ${targetRequest.worker_display_name}`,
        });
      } else if (transitionDialog.action === "CONFIRM_DISBURSED") {
        notify.success({
          title:
            receiptFilesToUpload.length > 0
              ? "Đã xác nhận chi tiền & tải chứng từ"
              : "Đã xác nhận đã chi tiền ứng lương",
          description: `${formatVndAmount(targetRequest.requested_amount_vnd)} · ${targetRequest.worker_display_name}`,
        });
      } else {
        notify.success({
          title: "Đã cập nhật trạng thái yêu cầu",
          description: getRequestStateMeta(
            latestMutationData.request.request_state
          ).label,
        });
      }
      await loadRequests({ includeBadge: true });
    } catch {
      if (selectedRequestIdRef.current === targetRequest.request_id) {
        setTransitionError(
          salaryAdvanceErrorMessage("SALARY_ADVANCE_NETWORK_ERROR")
        );
      }
    } finally {
      setTransitionSubmitting(false);
      setTransitionReceiptUploadProgress(null);
    }
  };

  const openAdminEditDialog = () => {
    if (!activeDetail || !activeDetail.request.can_admin_edit) return;
    const req = activeDetail.request;
    const snap = req.payment_destination_snapshot ?? null;
    adminEditIdempotencyKeyRef.current =
      newSalaryAdvanceIdempotencyKey("sa-admin-edit");
    setAdminEditPaymentMethod(req.payment_method ?? "CASH");
    setAdminEditAmountVnd(req.requested_amount_vnd);
    setAdminEditInitialContent(req.initial_content);
    setAdminEditBankInstitution(snap?.institution_name ?? "");
    setAdminEditBankAccountNumber(snap?.account_number ?? "");
    setAdminEditBankAccountHolder(snap?.account_holder_name ?? "");
    setAdminEditReason("");
    setAdminEditError(null);
    setAdminEditOpen(true);
  };

  const handleSubmitAdminEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeDetail || adminEditSubmitting) return;
    const targetRequest = activeDetail.request;

    const trimmedAmount = adminEditAmountVnd.replace(/[^0-9]/g, "");
    if (!trimmedAmount || trimmedAmount === "0") {
      setAdminEditError("Vui lòng nhập số tiền đề nghị ứng hợp lệ (VNĐ > 0).");
      return;
    }
    const trimmedContent = adminEditInitialContent.trim();
    if (trimmedContent.length > 2000) {
      setAdminEditError(
        "Nội dung đề nghị ứng lương không được vượt quá 2000 ký tự."
      );
      return;
    }
    const trimmedReason = adminEditReason.trim();
    if (trimmedReason.length > 500) {
      setAdminEditError("Lý do chỉnh sửa không được vượt quá 500 ký tự.");
      return;
    }

    const bankInst = adminEditBankInstitution.trim();
    const bankAcc = adminEditBankAccountNumber.trim();
    const bankHolder = adminEditBankAccountHolder.trim();
    const hasAnyBank = Boolean(bankInst || bankAcc || bankHolder);
    if (
      adminEditPaymentMethod === "BANK_TRANSFER" &&
      hasAnyBank &&
      (!bankInst || !bankAcc || !bankHolder)
    ) {
      setAdminEditError(
        "Khi nhập thông tin tài khoản nhận tiền, vui lòng điền đủ Ngân hàng/Ví, Số tài khoản và Tên chủ tài khoản (hoặc để trống cả 3 để lấy theo hồ sơ NLĐ)."
      );
      return;
    }

    setAdminEditSubmitting(true);
    setAdminEditError(null);
    try {
      const response = await fetch(
        `/api/salary-advance/requests/${encodeURIComponent(targetRequest.request_id)}`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "idempotency-key": adminEditIdempotencyKeyRef.current,
          },
          body: JSON.stringify({
            expected_version: targetRequest.version,
            payment_method: adminEditPaymentMethod,
            requested_amount_vnd: trimmedAmount,
            initial_content: trimmedContent,
            edit_reason: trimmedReason || null,
            bank_institution_name:
              adminEditPaymentMethod === "BANK_TRANSFER" && bankInst
                ? bankInst
                : null,
            bank_account_number:
              adminEditPaymentMethod === "BANK_TRANSFER" && bankAcc
                ? bankAcc
                : null,
            bank_account_holder_name:
              adminEditPaymentMethod === "BANK_TRANSFER" && bankHolder
                ? bankHolder
                : null,
          }),
        }
      );

      const json = (await response.json().catch(() => null)) as {
        ok?: boolean;
        code?: string;
        data?: SalaryAdvanceMutationDetailResponse;
      } | null;

      if (!response.ok || !json?.ok || !json.data) {
        const code =
          json?.code ??
          (response.status === 401
            ? "UNAUTHENTICATED"
            : response.status === 403
              ? "SALARY_ADVANCE_ACCESS_DENIED"
              : "SALARY_ADVANCE_UNAVAILABLE");
        if (isSalaryAdvanceConflictError(response.status, code)) {
          adminEditIdempotencyKeyRef.current =
            newSalaryAdvanceIdempotencyKey("sa-admin-edit");
        }
        if (code === "SALARY_ADVANCE_BANK_ACCOUNT_MISSING") {
          setAdminEditError(
            "Hồ sơ NLĐ chưa có STK ngân hàng. Vui lòng nhập trực tiếp Ngân hàng/Ví, Số tài khoản và Tên chủ tài khoản bên trên."
          );
          return;
        }
        const failureOutcome = resolveScopedMutationFailureOutcome({
          targetRequestId: targetRequest.request_id,
          currentSelectedRequestId: selectedRequestIdRef.current,
          status: response.status,
          code,
        });
        if (
          !failureOutcome.shouldUpdateSelectedRequestUi ||
          selectedRequestIdRef.current !== targetRequest.request_id
        ) {
          if (failureOutcome.shouldReloadRequestList) {
            await loadRequests({ includeBadge: true });
          }
          return;
        }
        if (failureOutcome.shouldReloadSelectedDetail) {
          setAdminEditOpen(false);
          await handleConflictReload(targetRequest.request_id, code);
          return;
        }
        setAdminEditError(failureOutcome.errorMessage);
        return;
      }

      adminEditIdempotencyKeyRef.current =
        newSalaryAdvanceIdempotencyKey("sa-admin-edit");
      if (selectedRequestIdRef.current === targetRequest.request_id) {
        setAdminEditOpen(false);
        setAdminEditReason("");
      }
      applyMutationDetailResponse(json.data);
      notify.success({
        title: "Đã cập nhật phiếu ứng lương",
        description: `Phương thức: ${getPaymentMethodMeta(json.data.request.payment_method).label} · ${formatVndAmount(json.data.request.requested_amount_vnd)}`,
      });
      await loadRequests({ includeBadge: true });
    } catch {
      if (selectedRequestIdRef.current === targetRequest.request_id) {
        setAdminEditError(
          salaryAdvanceErrorMessage("SALARY_ADVANCE_NETWORK_ERROR")
        );
      }
    } finally {
      setAdminEditSubmitting(false);
    }
  };

  const currentCycleEvidenceCount = activeDetail
    ? countCurrentCycleEvidencePhotos(activeDetail)
    : 0;
  const remainingEvidenceSlots = Math.max(
    0,
    SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS - currentCycleEvidenceCount
  );

  const handleEvidenceFileSelection = (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    setEvidenceUploadError(null);
    const chosenList = Array.from(event.target.files ?? []);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    if (chosenList.length === 0) {
      return;
    }

    const merged = [...evidenceFiles, ...chosenList];
    const preflight = validateEvidenceFilesPreflight(
      merged,
      currentCycleEvidenceCount
    );
    if (!preflight.ok) {
      setEvidenceUploadError(preflight.message);
      return;
    }

    setEvidenceFiles(merged);
  };

  const handleRemoveSelectedEvidenceFile = (indexToRemove: number) => {
    setEvidenceUploadError(null);
    setEvidenceFiles((prev) => prev.filter((_, idx) => idx !== indexToRemove));
  };

  const handleUploadEvidenceSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeDetail || evidenceFiles.length === 0) {
      setEvidenceUploadError(
        `Vui lòng chọn từ 1 đến ${SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS} tệp ảnh (JPEG hoặc PNG).`
      );
      return;
    }
    const targetRequest = activeDetail.request;
    const filesToUpload = [...evidenceFiles];

    setEvidenceUploadError(null);
    setEvidenceUploading(true);
    setEvidenceUploadProgress({ current: 1, total: filesToUpload.length });

    try {
      const result = await uploadSalaryAdvanceEvidenceBatch({
        requestId: targetRequest.request_id,
        expectedVersion: targetRequest.version,
        files: filesToUpload,
        existingCountInCycle: currentCycleEvidenceCount,
        captionNote: evidenceCaptionNote,
        onProgress: (current, total) => {
          if (selectedRequestIdRef.current === targetRequest.request_id) {
            setEvidenceUploadProgress({ current, total });
          }
        },
      });

      if (!result.ok) {
        if (result.latestData) {
          applyMutationDetailResponse(result.latestData);
          if (selectedRequestIdRef.current === targetRequest.request_id) {
            setEvidenceFiles((prev) => prev.slice(result.uploadedCount));
          }
        }
        const failureOutcome = resolveScopedMutationFailureOutcome({
          targetRequestId: targetRequest.request_id,
          currentSelectedRequestId: selectedRequestIdRef.current,
          status: result.status,
          code: result.code,
          fallbackMessage: result.message,
        });
        if (
          !failureOutcome.shouldUpdateSelectedRequestUi ||
          selectedRequestIdRef.current !== targetRequest.request_id
        ) {
          if (failureOutcome.shouldReloadRequestList || result.uploadedCount > 0) {
            await loadRequests({ includeBadge: true });
          }
          return;
        }
        if (failureOutcome.shouldReloadSelectedDetail) {
          await handleConflictReload(targetRequest.request_id, result.code);
          return;
        }
        setEvidenceUploadError(failureOutcome.errorMessage);
        if (result.uploadedCount > 0) {
          await loadRequests({ includeBadge: true });
        }
        return;
      }

      if (selectedRequestIdRef.current === targetRequest.request_id) {
        setEvidenceFiles([]);
        setEvidenceCaptionNote("");
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
      }

      applyMutationDetailResponse(result.data);
      notify.success({
        title:
          result.uploadedCount > 1
            ? `Đã tải lên ${result.uploadedCount} ảnh minh chứng`
            : "Đã tải lên ảnh minh chứng",
        description:
          "Ảnh minh chứng đã được lưu và chuyển sang trạng thái chờ Kế toán đối chiếu.",
      });
      await loadRequests({ includeBadge: true });
    } catch {
      if (selectedRequestIdRef.current === targetRequest.request_id) {
        setEvidenceUploadError(
          salaryAdvanceErrorMessage("SALARY_ADVANCE_NETWORK_ERROR")
        );
      }
    } finally {
      setEvidenceUploading(false);
      setEvidenceUploadProgress(null);
    }
  };

  const comparisonModel = activeDetail
    ? evaluateEvidenceComparisonPanel(activeDetail, selectedEvidenceVersion)
    : null;

  const singleDisbursementBills = useMemo(
    () => extractSingleDisbursementAccountantBills(activeDetail),
    [activeDetail]
  );

  const remainingSingleBillSlots = Math.max(
    0,
    SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS - singleDisbursementBills.length
  );

  const qldaHandoverEvidence = useMemo(
    () => extractQldaHandoverEvidenceItems(activeDetail),
    [activeDetail]
  );

  const isCurrentRequestProjectManager = Boolean(
    activeDetail &&
      context?.is_project_manager &&
      context.managed_projects.some(
        (p) => p.project_id === activeDetail.request.project_id
      )
  );

  const isPureQldaViewer = Boolean(
    isCurrentRequestProjectManager &&
      !context?.is_disbursing_accountant &&
      !context?.is_project_accountant &&
      !context?.is_supervisory_viewer
  );

  const hideRedundantDisburserUploadForm = Boolean(
    activeDetail?.request.disbursed_at &&
      context?.is_disbursing_accountant &&
      !isCurrentRequestProjectManager
  );

  const activeQldaEvidence = useMemo(() => {
    if (qldaHandoverEvidence.length === 0) return null;
    if (typeof selectedEvidenceVersion === "number") {
      const matched = qldaHandoverEvidence.find(
        (item) => item.evidenceVersion === selectedEvidenceVersion
      );
      if (matched) return matched;
    }
    return qldaHandoverEvidence[qldaHandoverEvidence.length - 1] ?? null;
  }, [qldaHandoverEvidence, selectedEvidenceVersion]);

  const handleQuickSingleBillUpload = async (chosenList: File[]) => {
    if (!activeDetail || chosenList.length === 0 || singleBillUploading) return;
    const targetRequest = activeDetail.request;
    const preflight = validateEvidenceFilesPreflight(
      chosenList,
      singleDisbursementBills.length
    );
    if (!preflight.ok) {
      notify.error({
        title: "Không thể tải chứng từ chi tiền",
        description: preflight.message,
      });
      return;
    }

    setSingleBillUploading(true);
    try {
      const result = await uploadSalaryAdvanceEvidenceBatch({
        requestId: targetRequest.request_id,
        expectedVersion: targetRequest.version,
        files: chosenList,
        existingCountInCycle: singleDisbursementBills.length,
        captionNote: "Chứng từ chi tiền lẻ (Bill CK / Phiếu chi)",
      });

      if (!result.ok) {
        if (result.latestData) {
          applyMutationDetailResponse(result.latestData);
        }
        notify.error({
          title: "Tải lên chứng từ chi tiền thất bại",
          description: result.message,
        });
        return;
      }

      applyMutationDetailResponse(result.data);
      notify.success({
        title: "Đã tải lên chứng từ chi tiền lẻ",
        description:
          "QLDA, Kế toán dự án và Ban Giám đốc đã có thể xem ngay trên phiếu này.",
      });
      await loadRequests({ includeBadge: true });
    } catch {
      notify.error({
        title: "Lỗi kết nối khi tải chứng từ",
        description: salaryAdvanceErrorMessage("SALARY_ADVANCE_NETWORK_ERROR"),
      });
    } finally {
      setSingleBillUploading(false);
      if (singleBillInputRef.current) {
        singleBillInputRef.current.value = "";
      }
    }
  };

  const availableActions = resolveAvailableRequestActions(
    activeDetail?.request.allowed_actions
  );

  const filteredByDisbursementRequests = useMemo(() => {
    if (!undisbursedOnlyFilter) return requests;
    return requests.filter(
      (r) => r.request_state === "APPROVED" && !r.disbursed_at
    );
  }, [requests, undisbursedOnlyFilter]);

  const queueRoleMode = useMemo(
    () =>
      resolveSalaryAdvanceQueueRoleMode({
        tabId: currentTabId,
        isDisbursingAccountant: context?.is_disbursing_accountant,
        isProjectAccountant: context?.is_project_accountant,
      }),
    [
      currentTabId,
      context?.is_disbursing_accountant,
      context?.is_project_accountant,
    ]
  );

  const completionFilterCopy = useMemo(
    () => getSalaryAdvanceCompletionFilterCopy(queueRoleMode),
    [queueRoleMode]
  );

  const listView = useMemo(
    () =>
      filterAndPaginateSalaryAdvanceRequests({
        requests: filteredByDisbursementRequests,
        completionFilter,
        roleMode: queueRoleMode,
        requestStateFilter,
        evidenceStateFilter,
        appliedSearch,
        page: listPage,
        pageSize: SALARY_ADVANCE_LIST_PAGE_SIZE,
      }),
    [
      filteredByDisbursementRequests,
      completionFilter,
      queueRoleMode,
      requestStateFilter,
      evidenceStateFilter,
      appliedSearch,
      listPage,
    ]
  );

  const decisionGuide = activeDetail
    ? buildSalaryAdvanceDecisionGuide(activeDetail.request, availableActions)
    : null;

  const handleChangeCompletionFilter = useCallback(
    (next: SalaryAdvanceCompletionFilter) => {
      completionFilterRef.current = next;
      setCompletionFilter(next);
      setListPage(1);
      const nextView = filterAndPaginateSalaryAdvanceRequests({
        requests: filteredByDisbursementRequests,
        completionFilter: next,
        roleMode: queueRoleMode,
        requestStateFilter,
        evidenceStateFilter,
        appliedSearch,
        page: 1,
        pageSize: SALARY_ADVANCE_LIST_PAGE_SIZE,
      });
      const nextSelected = reconcileSelectedRequestIdFromList(
        selectedRequestIdRef.current,
        nextView.visibleRequests
      );
      if (nextSelected !== selectedRequestIdRef.current) {
        selectRequest(nextSelected);
      }
    },
    [
      filteredByDisbursementRequests,
      queueRoleMode,
      requestStateFilter,
      evidenceStateFilter,
      appliedSearch,
      selectRequest,
    ]
  );

  const handleCopyAccountNumber = useCallback(
    async (accountNumber: string) => {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(accountNumber);
          notify.success({
            title: "Đã sao chép số tài khoản",
            description: accountNumber,
          });
        }
      } catch {
        notify.error({
          title: "Không thể sao chép tự động",
          description: "Vui lòng bôi đen và sao chép số tài khoản thủ công.",
        });
      }
    },
    [notify]
  );

  const chronologicalEvents = activeDetail
    ? sortEventsChronologically(activeDetail.events)
    : [];

  const handleSubmitEvidenceReview = async (
    decision: SalaryAdvanceEvidenceReviewDecision
  ) => {
    if (!activeDetail || !comparisonModel?.selectedEvidence) return;
    const targetRequest = activeDetail.request;
    const targetEvidenceVersion =
      comparisonModel.selectedEvidence.evidenceVersion;
    setEvidenceReviewError(null);

    const validation = validateEvidenceReviewInput({
      decision,
      note: evidenceReviewNote,
      evidenceKind: comparisonModel.evidenceKind,
      workerPortrait: comparisonModel.workerPortrait
        ? {
            documentId: comparisonModel.workerPortrait.documentId,
            version: comparisonModel.workerPortrait.version,
          }
        : null,
    });

    if (!validation.ok) {
      setEvidenceReviewError(validation.message);
      return;
    }

    setEvidenceReviewSubmitting(true);
    try {
      const idempotencyKey = evidenceReviewKeyRef.current;
      const response = await fetch(
        `/api/salary-advance/requests/${encodeURIComponent(
          targetRequest.request_id
        )}/evidence/review`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            expected_version: targetRequest.version,
            evidence_version: targetEvidenceVersion,
            decision,
            evidence_kind: validation.evidenceKind,
            expected_worker_portrait_document_id:
              validation.expectedWorkerPortraitDocumentId,
            expected_worker_portrait_version:
              validation.expectedWorkerPortraitVersion,
            note: validation.normalizedNote,
            idempotency_key: idempotencyKey,
          }),
        }
      );

      const json = (await response.json().catch(() => null)) as
        | {
            ok?: boolean;
            data?: SalaryAdvanceMutationDetailResponse;
            code?: string;
          }
        | null;

      if (!response.ok || !json?.ok || !json.data) {
        const code = json?.code ?? "SALARY_ADVANCE_UNAVAILABLE";
        if (isSalaryAdvanceConflictError(response.status, code)) {
          evidenceReviewKeyRef.current =
            newSalaryAdvanceIdempotencyKey("sa-ev-rev");
        }
        const failureOutcome = resolveScopedMutationFailureOutcome({
          targetRequestId: targetRequest.request_id,
          currentSelectedRequestId: selectedRequestIdRef.current,
          status: response.status,
          code,
        });
        if (
          !failureOutcome.shouldUpdateSelectedRequestUi ||
          selectedRequestIdRef.current !== targetRequest.request_id
        ) {
          if (failureOutcome.shouldReloadRequestList) {
            await loadRequests({ includeBadge: true });
          }
          return;
        }
        if (failureOutcome.shouldReloadSelectedDetail) {
          await handleConflictReload(targetRequest.request_id, code);
          return;
        }
        setEvidenceReviewError(failureOutcome.errorMessage);
        return;
      }

      evidenceReviewKeyRef.current =
        newSalaryAdvanceIdempotencyKey("sa-ev-rev");
      if (selectedRequestIdRef.current === targetRequest.request_id) {
        setEvidenceReviewNote("");
      }
      applyMutationDetailResponse(json.data);
      notify.success({
        title:
          decision === "REVIEWED"
            ? "Đã xác nhận đối chiếu ảnh nhận tiền"
            : "Đã yêu cầu QLDA chụp/gửi lại ảnh",
        description: getEvidenceReviewStateMeta(
          json.data.request.evidence_review_state
        ).label,
      });
      await loadRequests({ includeBadge: true });
    } catch {
      if (selectedRequestIdRef.current === targetRequest.request_id) {
        setEvidenceReviewError(
          salaryAdvanceErrorMessage("SALARY_ADVANCE_NETWORK_ERROR")
        );
      }
    } finally {
      setEvidenceReviewSubmitting(false);
    }
  };

  const previewFormattedCreateAmount = useMemo(() => {
    const normalized = normalizePositiveVndInput(createAmountRaw);
    return normalized ? formatVndAmount(normalized) : null;
  }, [createAmountRaw]);

  const projectFilterOptions = useMemo<CatalogFilterOption[]>(
    () =>
      availableProjectsForCurrentTab.map((project) => ({
        id: project.project_id,
        label: `${project.display_name}${!project.active ? " (Ngưng HĐ)" : ""}`,
        keywords: project.project_id,
      })),
    [availableProjectsForCurrentTab]
  );

  const creatorFilterOptions = useMemo<CatalogFilterOption[]>(() => {
    const byId = new Map<string, string>();
    for (const creator of context?.request_creators ?? []) {
      if (creator.user_id && !byId.has(creator.user_id)) {
        byId.set(
          creator.user_id,
          resolveSalaryAdvanceActorDisplayName(creator.display_name)
        );
      }
    }
    for (const row of requests) {
      if (row.created_by_user_id && !byId.has(row.created_by_user_id)) {
        byId.set(
          row.created_by_user_id,
          resolveSalaryAdvanceActorDisplayName(row.created_by_display_name)
        );
      }
    }
    return Array.from(byId.entries())
      .map(([id, label]) => ({ id, label }))
      .sort((a, b) => a.label.localeCompare(b.label, "vi"));
  }, [context?.request_creators, requests]);

  if (contextLoading) {
    return (
      <PageShell>
        <PageHeader title="Ứng lương NLĐ" />
        <Card>
          <p className="text-sm text-[var(--color-text-secondary)]">
            Đang đồng bộ phạm vi dự án QLDA / Kế toán dự án từ máy chủ...
          </p>
        </Card>
      </PageShell>
    );
  }

  if (contextError && contextErrorCode !== "SALARY_ADVANCE_ACCESS_DENIED") {
    return (
      <PageShell>
        <PageHeader title="Ứng lương NLĐ" />
        <ErrorState
          title="Không thể tải ngữ cảnh phân hệ Ứng lương"
          detail={contextError}
        />
        <div>
          <Button variant="primary" onClick={() => void loadContext()}>
            Thử lại
          </Button>
        </div>
      </PageShell>
    );
  }

  if (
    contextErrorCode === "SALARY_ADVANCE_ACCESS_DENIED" ||
    !canAccessSalaryAdvanceContext(context)
  ) {
    return (
      <PageShell>
        <PageHeader title="Ứng lương NLĐ" />
        <div data-testid="salary-advance-access-denied">
          <Card>
            <EmptyState
              title="Chưa được phân công dự án trong phân hệ Ứng lương"
              description="Tài khoản của bạn hiện chưa được gán vai trò Quản lý dự án (QLDA), Kế toán dự án hoặc quyền Giám sát toàn miền. Nếu bạn cần sử dụng phân hệ Ứng lương, vui lòng liên hệ Admin để được phân công dự án."
            />
          </Card>
        </div>
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        title="Ứng lương NLĐ"
        actions={
          <div
            className="flex flex-wrap items-center justify-start gap-2 sm:justify-end"
            data-testid="salary-advance-header-actions"
          >
            {visibleTabs.length > 0 ? (
              <div
                className="flex flex-wrap items-center gap-2"
                role="tablist"
                aria-label="Khu vực làm việc Ứng lương"
                data-testid="salary-advance-header-tablist"
              >
                {visibleTabs.map((tab) => (
                  <HeaderTabButton
                    key={tab.id}
                    tab={tab}
                    isSelected={currentTabConfig?.id === tab.id}
                    onSelect={handleTabChange}
                  />
                ))}
              </div>
            ) : null}
            {context?.is_project_manager ||
            context?.is_project_accountant ||
            context?.is_disbursing_accountant ||
            context?.is_supervisory_viewer ? (
              <div
                className="flex flex-wrap items-center gap-2"
                data-testid="salary-advance-header-cta-actions"
              >
                {context?.is_project_manager ? (
                  <Button
                    variant="primary"
                    size="md"
                    onClick={handleOpenCreateDialog}
                    data-testid="salary-advance-open-create-btn"
                  >
                    + Tạo yêu cầu ứng lương
                  </Button>
                ) : null}
                <Button
                  variant="secondary"
                  size="md"
                  onClick={() => {
                    setBatchesManagerFocusId(null);
                    setBatchesManagerOpen(true);
                  }}
                  data-testid="salary-advance-open-batches-manager-btn"
                >
                  <Layers className="h-4 w-4" aria-hidden="true" />
                  Đợt chi gộp
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  onClick={handleOpenBatchPrintDialog}
                  data-testid="salary-advance-open-batch-print-btn"
                >
                  <Printer className="h-4 w-4" aria-hidden="true" />
                  In hàng loạt
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  loading={exportingExcel}
                  disabled={exportingExcel}
                  onClick={handleOpenExportDialog}
                  data-testid="salary-advance-export-excel-btn"
                >
                  {exportingExcel ? "Đang xuất Excel..." : "Xuất Excel"}
                </Button>
              </div>
            ) : null}
          </div>
        }
      />

      {exportError ? (
        <div data-testid="salary-advance-export-error-banner">
          <StatusBanner
            tone="error"
            title="Không thể xuất tệp Excel"
            onDismiss={() => setExportError(null)}
            dismissLabel="Đóng thông báo lỗi xuất Excel"
          >
            {exportError}
          </StatusBanner>
        </div>
      ) : null}

      {/* Filter Toolbar — balanced 2-row full-width layout */}
      <FilterToolbar dataTestId="salary-advance-filter-toolbar">
        <div className="space-y-2.5">
          {/* Row 0: Role-scoped queue progress filter (moved out of left queue header) */}
          <div
            data-testid="salary-advance-completion-filter"
            className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[var(--color-border)]/70"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-medium text-[var(--color-text-secondary)] mr-1">
                Phạm vi xử lý:
              </span>
              {(
                [
                  {
                    value: "PENDING" as const,
                    label: `${completionFilterCopy.pendingLabel} (${listView.pendingCount})`,
                  },
                  {
                    value: "COMPLETED" as const,
                    label: `${completionFilterCopy.completedLabel} (${listView.completedCount})`,
                  },
                  {
                    value: "ALL" as const,
                    label: `${completionFilterCopy.allLabel} (${listView.pendingCount + listView.completedCount})`,
                  },
                ] as const
              ).map((option) => {
                const isActive = completionFilter === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    data-testid={`salary-advance-completion-filter-${option.value.toLowerCase()}`}
                    aria-pressed={isActive}
                    onClick={() => handleChangeCompletionFilter(option.value)}
                    className={`h-8 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      isActive
                        ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-white shadow-xs"
                        : "border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-primary)] hover:border-[var(--color-primary)]/40 hover:text-[var(--color-primary)]"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            <span className="text-[11px] text-[var(--color-text-secondary)]">
              {completionFilter === "PENDING"
                ? completionFilterCopy.pendingHint
                : completionFilter === "COMPLETED"
                  ? "Đang xem các phiếu đã hoàn tất ở bước của bạn"
                  : "Đang hiển thị toàn bộ phiếu (gồm cả phiếu đã xong)"}
            </span>
          </div>

          {/* Row 1: 4 evenly balanced select/combobox filters across full width */}
          <div
            data-testid="salary-advance-filter-grid"
            className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4 lg:items-end"
          >
            <CatalogFilterCombobox
              id="salary-advance-project-filter"
              dataTestId="salary-advance-project-filter"
              label="Dự án"
              allLabel="Tất cả dự án"
              placeholder="Gõ tên dự án để tìm..."
              options={projectFilterOptions}
              value={projectFilter === "ALL" ? "" : projectFilter}
              onChange={(next) => setProjectFilter(next || "ALL")}
              allowClear
              containerClassName="relative flex min-w-0 flex-col gap-1"
              labelClassName="truncate text-xs font-medium text-[var(--color-text-secondary)]"
              inputClassName="h-9 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
            />

            <CatalogFilterCombobox
              id="salary-advance-creator-filter"
              dataTestId="salary-advance-creator-filter"
              label="Người tạo phiếu ứng"
              allLabel="Tất cả người tạo"
              placeholder="Gõ tên người tạo..."
              options={creatorFilterOptions}
              value={createdByFilter === "ALL" ? "" : createdByFilter}
              onChange={(next) => setCreatedByFilter(next || "ALL")}
              allowClear
              searchOptionId={false}
              containerClassName="relative flex min-w-0 flex-col gap-1"
              labelClassName="truncate text-xs font-medium text-[var(--color-text-secondary)]"
              inputClassName="h-9 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
            />

            <div className="flex flex-col gap-1 min-w-0">
              <label
                htmlFor="salary-advance-state-filter"
                className="truncate text-xs font-medium text-[var(--color-text-secondary)]"
              >
                Trạng thái yêu cầu
              </label>
              <select
                id="salary-advance-state-filter"
                data-testid="salary-advance-state-filter"
                value={requestStateFilter}
                onChange={(event) =>
                  setRequestStateFilter(
                    event.target.value as "ALL" | SalaryAdvanceRequestState
                  )
                }
                className="h-9 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
              >
                {REQUEST_STATE_FILTER_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1 min-w-0">
              <label
                htmlFor="salary-advance-evidence-filter"
                className="truncate text-xs font-medium text-[var(--color-text-secondary)]"
              >
                Trạng thái đối chiếu ảnh
              </label>
              <select
                id="salary-advance-evidence-filter"
                data-testid="salary-advance-evidence-filter"
                value={evidenceStateFilter}
                onChange={(event) =>
                  setEvidenceStateFilter(
                    event.target.value as "ALL" | SalaryAdvanceEvidenceReviewState
                  )
                }
                className="h-9 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
              >
                {EVIDENCE_STATE_FILTER_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Row 2A: Quick Period Chips (Tuần này | Tháng này | Tháng trước | Tất cả) + Month Picker MM/YYYY */}
          <div
            data-testid="salary-advance-quick-period-bar"
            className="pt-2.5 border-t border-[var(--color-border)]/70 flex flex-wrap items-center justify-between gap-2"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-medium text-[var(--color-text-secondary)] mr-1">
                Kỳ nhanh:
              </span>
              {SALARY_ADVANCE_QUICK_PERIOD_CHIPS.map((chip) => {
                const isActive = periodPreset === chip.preset;
                return (
                  <button
                    key={chip.preset}
                    type="button"
                    data-testid={chip.testId}
                    aria-pressed={isActive}
                    onClick={() => applyQuickPeriodPreset(chip.preset)}
                    className={`h-8 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      isActive
                        ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-white shadow-xs"
                        : "border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-primary)] hover:border-[var(--color-primary)]/40 hover:text-[var(--color-primary)]"
                    }`}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <label
                htmlFor="salary-advance-period-month-select"
                className="text-xs font-medium text-[var(--color-text-secondary)] whitespace-nowrap"
              >
                Chọn tháng:
              </label>
              <select
                id="salary-advance-period-month-select"
                data-testid="salary-advance-period-month-select"
                value={periodMonthFilter}
                onChange={(event) => applyPeriodMonthSelection(event.target.value)}
                className="h-8 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-xs font-medium text-[var(--color-text-primary)]"
              >
                <option value="">-- MM/YYYY --</option>
                {periodMonthOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Row 2B: Date range + quick pills + expanding search input + aligned actions */}
          <div
            data-testid="salary-advance-date-filter-row"
            className="pt-2.5 border-t border-[var(--color-border)]/70 flex flex-col gap-2.5 lg:flex-row lg:items-end"
          >
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-end shrink-0">
              <div className="flex flex-col gap-1 sm:w-36">
                <label
                  htmlFor="salary-advance-from-date-filter"
                  className="text-xs font-medium text-[var(--color-text-secondary)]"
                >
                  Từ ngày
                </label>
                <VnDateField
                  id="salary-advance-from-date-filter"
                  data-testid="salary-advance-from-date-filter"
                  value={fromDateFilter}
                  onChange={(iso) => applyManualDateRange(iso, toDateFilter)}
                  className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
                />
              </div>
              <div className="flex flex-col gap-1 sm:w-36">
                <label
                  htmlFor="salary-advance-to-date-filter"
                  className="text-xs font-medium text-[var(--color-text-secondary)]"
                >
                  Đến ngày
                </label>
                <VnDateField
                  id="salary-advance-to-date-filter"
                  data-testid="salary-advance-to-date-filter"
                  value={toDateFilter}
                  onChange={(iso) => applyManualDateRange(fromDateFilter, iso)}
                  className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
                />
              </div>
              <div className="col-span-2 flex flex-wrap items-center gap-1.5 sm:h-9">
                <button
                  type="button"
                  onClick={() => applyQueueDatePreset("TODAY")}
                  data-testid="salary-advance-date-preset-today"
                  className="h-8 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2.5 text-xs font-medium text-[var(--color-text-primary)] hover:border-[var(--color-primary)]/40 hover:text-[var(--color-primary)] transition-colors whitespace-nowrap"
                >
                  Hôm nay
                </button>
                <button
                  type="button"
                  onClick={() => applyQueueDatePreset("LAST_7_DAYS")}
                  data-testid="salary-advance-date-preset-7d"
                  className="h-8 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2.5 text-xs font-medium text-[var(--color-text-primary)] hover:border-[var(--color-primary)]/40 hover:text-[var(--color-primary)] transition-colors whitespace-nowrap"
                >
                  7 ngày
                </button>
                {context?.is_disbursing_accountant ||
                context?.is_supervisory_viewer ? (
                  <button
                    type="button"
                    onClick={() => {
                      setUndisbursedOnlyFilter((prev) => !prev);
                      setListPage(1);
                    }}
                    data-testid="salary-advance-filter-undisbursed-only"
                    aria-pressed={undisbursedOnlyFilter}
                    className={`h-8 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      undisbursedOnlyFilter
                        ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-white"
                        : "border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-primary)] hover:border-[var(--color-primary)]/40 hover:text-[var(--color-primary)]"
                    }`}
                  >
                    Chờ chi tiền
                  </button>
                ) : null}
                {fromDateFilter || toDateFilter ? (
                  <button
                    type="button"
                    onClick={() => applyQueueDatePreset("CLEAR")}
                    data-testid="salary-advance-date-preset-clear"
                    className="h-8 rounded-lg px-2 text-xs font-medium text-red-600 hover:bg-red-50 transition-colors whitespace-nowrap"
                  >
                    Xóa ngày
                  </button>
                ) : null}
              </div>
            </div>

            <div className="flex flex-col gap-1 flex-1 min-w-0">
              <label
                htmlFor="salary-advance-search-input"
                className="truncate text-xs font-medium text-[var(--color-text-secondary)]"
              >
                Tìm NLĐ
              </label>
              <input
                id="salary-advance-search-input"
                data-testid="salary-advance-search-input"
                type="search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    setAppliedSearch(searchInput);
                  }
                }}
                placeholder="Tên (có/không dấu), mã NLD, mã đợt, SĐT..."
                className="h-9 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm text-[var(--color-text-primary)]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 shrink-0">
              <Button
                variant="secondary"
                size="sm"
                className="md:h-9 md:min-h-9 px-3.5 text-sm whitespace-nowrap shrink-0"
                onClick={() => {
                  setAppliedSearch(searchInput);
                }}
                data-testid="salary-advance-apply-search-btn"
              >
                Tìm kiếm
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="md:h-9 md:min-h-9 px-3 text-sm whitespace-nowrap shrink-0"
                onClick={() => {
                  void loadRequests({ includeBadge: true });
                  if (selectedRequestId) {
                    void loadRequestDetail(selectedRequestId);
                  }
                }}
                data-testid="salary-advance-refresh-btn"
              >
                Làm mới
              </Button>
            </div>
          </div>

          {fromDateFilter && toDateFilter && fromDateFilter > toDateFilter ? (
            <p className="text-xs text-red-600">
              «Từ ngày» không được lớn hơn «Đến ngày».
            </p>
          ) : null}
        </div>
      </FilterToolbar>

      {/* Main Split Workspace: Request Queue List (zero horizontal scroll, numbered pager) + Decision Detail Panel */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left / Top: Queue List */}
        <div className="xl:col-span-5 flex flex-col gap-3 xl:sticky xl:top-20">
          <Card className="p-0 overflow-hidden flex flex-col">
            <div className="px-4 py-3 border-b border-[var(--color-border)] flex flex-wrap items-start justify-between gap-2">
              <CardHeader
                title={
                  currentTabConfig?.id === "pm"
                    ? "Yêu cầu tôi tạo"
                    : currentTabConfig?.id === "accountant"
                      ? context?.is_disbursing_accountant &&
                        !context?.is_project_accountant
                        ? "Hàng đợi Chi tiền & Up bill"
                        : "Hàng đợi Cần xử lý"
                      : "Giám sát toàn miền"
                }
                description={
                  requestsLoading
                    ? "Đang tải danh sách yêu cầu..."
                    : requestsError
                      ? "Không thể tải danh sách yêu cầu"
                      : listView.totalVisible === 0
                        ? completionFilter === "PENDING" &&
                          listView.completedCount > 0
                          ? "Không còn phiếu nào chờ bạn xử lý"
                          : "Không có yêu cầu phù hợp"
                        : `Hiển thị ${listView.rangeStart}–${listView.rangeEnd} / ${listView.totalVisible}${requestsHasMore ? "+" : ""} phiếu`
                }
              />
            </div>

            {requestsLoading ? (
              <div className="p-6 text-sm text-[var(--color-text-secondary)]">
                Đang tải danh sách yêu cầu ứng lương...
              </div>
            ) : requestsError ? (
              <div className="p-4 space-y-3">
                <ErrorState
                  title="Không thể tải danh sách yêu cầu"
                  detail={requestsError}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void loadRequests()}
                >
                  Thử lại
                </Button>
              </div>
            ) : listView.totalVisible === 0 ? (
              <div className="p-6 space-y-3">
                <EmptyState
                  title={
                    completionFilter === "PENDING" &&
                    listView.autoHidingCompleted &&
                    listView.completedCount > 0
                      ? "Không còn phiếu nào chờ bạn xử lý"
                      : "Chưa có yêu cầu ứng lương phù hợp"
                  }
                  description={
                    completionFilter === "PENDING" &&
                    listView.autoHidingCompleted &&
                    listView.completedCount > 0
                      ? `Tất cả ${listView.completedCount} phiếu hiện có đã hoàn tất ở bước của bạn. Chọn bộ lọc «${completionFilterCopy.completedLabel}» hoặc «Tất cả» ở thanh lọc phía trên để tra cứu lại.`
                      : currentTabConfig?.id === "pm"
                        ? "Bạn có thể nhấn «+ Tạo yêu cầu ứng lương» để gửi đề nghị ứng lương mới cho người lao động trong dự án."
                        : "Hiện không có yêu cầu ứng lương nào khớp với bộ lọc đang chọn."
                  }
                />
                {completionFilter === "PENDING" &&
                listView.autoHidingCompleted &&
                listView.completedCount > 0 ? (
                  <div className="flex justify-center">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => handleChangeCompletionFilter("COMPLETED")}
                    >
                      Xem {listView.completedCount} phiếu {completionFilterCopy.completedLabel.toLowerCase()}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : (
              <>
                {/* Disbursement Batch Multi-Select Bar (for Disbursing & Project Accountants) */}
                {(() => {
                  const canBatchDisburse = Boolean(
                    context?.is_disbursing_accountant ||
                      context?.is_project_accountant
                  );
                  if (!canBatchDisburse) return null;

                  const eligibleInLoaded = requests.filter(
                    (r) => r.can_add_to_disbursement_batch === true
                  );
                  const eligibleOnPage = listView.pageItems.filter(
                    (r) => r.can_add_to_disbursement_batch === true
                  );
                  const selectedEligible = eligibleInLoaded.filter((r) =>
                    selectedBatchRequestIds.includes(r.request_id)
                  );
                  if (eligibleOnPage.length === 0 && selectedEligible.length === 0) {
                    return null;
                  }

                  let selectedTotal = BigInt(0);
                  const selectedCreatorIds = new Set<string>();
                  for (const req of selectedEligible) {
                    if (/^\d+$/.test(req.requested_amount_vnd)) {
                      selectedTotal += BigInt(req.requested_amount_vnd);
                    }
                    if (req.created_by_user_id) {
                      selectedCreatorIds.add(req.created_by_user_id);
                    }
                  }
                  const singleCreatorId =
                    selectedCreatorIds.size === 1
                      ? Array.from(selectedCreatorIds)[0]
                      : null;
                  const sameQldaExtraIds = singleCreatorId
                    ? eligibleInLoaded
                        .filter(
                          (r) =>
                            r.created_by_user_id === singleCreatorId &&
                            !selectedBatchRequestIds.includes(r.request_id)
                        )
                        .map((r) => r.request_id)
                    : [];
                  const allPageEligibleSelected =
                    eligibleOnPage.length > 0 &&
                    eligibleOnPage.every((r) =>
                      selectedBatchRequestIds.includes(r.request_id)
                    );

                  return (
                    <div
                      data-testid="salary-advance-batch-selection-bar"
                      className={`px-3.5 py-2.5 border-b border-[var(--color-border)] text-xs space-y-2 ${
                        selectedEligible.length > 0
                          ? "bg-[var(--color-primary)]/10"
                          : "bg-[var(--color-surface-subtle)]"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="inline-flex items-center gap-2 cursor-pointer font-medium text-[var(--color-text-primary)]">
                          <input
                            type="checkbox"
                            checked={allPageEligibleSelected}
                            onChange={() => {
                              if (allPageEligibleSelected) {
                                const pageSet = new Set(
                                  eligibleOnPage.map((r) => r.request_id)
                                );
                                setSelectedBatchRequestIds((prev) =>
                                  prev.filter((id) => !pageSet.has(id))
                                );
                              } else {
                                setSelectedBatchRequestIds((prev) => {
                                  const next = new Set(prev);
                                  for (const r of eligibleOnPage) {
                                    next.add(r.request_id);
                                  }
                                  return Array.from(next);
                                });
                              }
                            }}
                            className="h-4 w-4 rounded border-[var(--color-border)] accent-[var(--color-primary)]"
                            data-testid="salary-advance-select-all-page-batch-chk"
                          />
                          <span>
                            {selectedEligible.length > 0
                              ? `Đã chọn ${selectedEligible.length} đơn · Tổng `
                              : `Chọn gom bill (${eligibleOnPage.length} đơn trang này)`}
                            {selectedEligible.length > 0 ? (
                              <strong className="font-mono text-[var(--color-primary)]">
                                {formatVndAmount(selectedTotal.toString())}
                              </strong>
                            ) : null}
                          </span>
                        </label>

                        {selectedEligible.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {sameQldaExtraIds.length > 0 ? (
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() =>
                                  setSelectedBatchRequestIds((prev) =>
                                    Array.from(
                                      new Set([...prev, ...sameQldaExtraIds])
                                    )
                                  )
                                }
                              >
                                + Thêm cùng QLDA ({sameQldaExtraIds.length})
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              onClick={() => setCreateBatchModalOpen(true)}
                              data-testid="salary-advance-open-create-batch-btn"
                            >
                              <Receipt className="h-3.5 w-3.5" aria-hidden="true" />
                              Gom chi &amp; Up bill ({selectedEligible.length})
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setSelectedBatchRequestIds([])}
                            >
                              Bỏ chọn
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })()}

                <DataTableContainer
                  className="rounded-none border-0 shadow-none"
                  scrollClassName="overflow-x-hidden xl:max-h-[calc(100vh-19.5rem)] xl:min-h-[460px] xl:overflow-y-auto"
                >
                  <table
                    className="w-full table-fixed text-left border-collapse"
                    data-testid="salary-advance-requests-table"
                  >
                    <thead className="sr-only">
                      <tr>
                        <th>Danh sách yêu cầu ứng lương</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border)] text-sm">
                      {listView.pageItems.map((item) => {
                        const isSelected =
                          item.request_id === selectedRequestId;
                        const canCheckForBatch = Boolean(
                          (context?.is_disbursing_accountant ||
                            context?.is_project_accountant) &&
                            item.can_add_to_disbursement_batch
                        );
                        const isCheckedForBatch =
                          canCheckForBatch &&
                          selectedBatchRequestIds.includes(item.request_id);
                        const reqMeta = getRequestStateMeta(item.request_state);
                        const evMeta = getEvidenceReviewStateMeta(
                          item.evidence_review_state
                        );
                        const payMeta = getPaymentMethodMeta(
                          item.payment_method
                        );
                        const itemWorkerElig = item.worker_eligibility
                          ? describeWorkerEligibility(item.worker_eligibility)
                          : null;
                        const itemBorrowedBadge =
                          formatSalaryAdvanceBorrowedIdBadge(item);
                        const attention = evaluateRequestAttentionForTab(
                          item,
                          currentTabConfig?.id ?? "pm"
                        );
                        const attentionCoversEvidence = Boolean(
                          attention.needsAttention &&
                            item.request_state === "APPROVED" &&
                            !item.can_confirm_disbursed
                        );

                        return (
                          <tr
                            key={item.request_id}
                            data-testid={`salary-advance-row-${item.request_id}`}
                            onClick={() => selectRequest(item.request_id)}
                            className={`cursor-pointer transition-colors ${
                              isSelected
                                ? "bg-[var(--selected-bg)]"
                                : isCheckedForBatch
                                  ? "bg-[var(--color-primary)]/5"
                                  : "hover:bg-[var(--color-surface-subtle)]"
                            }`}
                          >
                            <td
                              className={`px-3.5 py-3 align-top border-l-[3px] ${
                                isSelected
                                  ? "border-l-[var(--primary)]"
                                  : "border-l-transparent"
                              }`}
                            >
                              {/* Line 1: Optional batch checkbox + Worker name + prominent Amount */}
                              <div className="flex items-baseline justify-between gap-2 min-w-0">
                                <div className="flex items-center gap-2 min-w-0">
                                  {canCheckForBatch ? (
                                    <input
                                      type="checkbox"
                                      checked={isCheckedForBatch}
                                      aria-label={`Chọn đơn ${item.worker_display_name} vào đợt chi gộp`}
                                      data-testid={`salary-advance-batch-chk-${item.request_id}`}
                                      onClick={(e) => e.stopPropagation()}
                                      onChange={() => {
                                        setSelectedBatchRequestIds((prev) =>
                                          prev.includes(item.request_id)
                                            ? prev.filter(
                                                (id) => id !== item.request_id
                                              )
                                            : [...prev, item.request_id]
                                        );
                                      }}
                                      className="h-4 w-4 shrink-0 rounded border-[var(--color-border)] accent-[var(--color-primary)]"
                                    />
                                  ) : null}
                                  <span className="truncate font-semibold text-[var(--color-text-primary)]">
                                    {item.worker_display_name}
                                  </span>
                                </div>
                                <span className="shrink-0 font-mono text-sm font-bold tabular-nums text-[var(--color-primary)]">
                                  {formatVndAmount(item.requested_amount_vnd)}
                                </span>
                              </div>

                              {/* Line 2: Code · Project + Payment method */}
                              <div className="mt-0.5 flex items-center justify-between gap-2 min-w-0">
                                <span className="truncate text-xs text-[var(--color-text-secondary)]">
                                  {item.worker_employee_code} ·{" "}
                                  {item.project_display_name}
                                </span>
                                <span className="shrink-0 text-[11px] font-medium text-[var(--color-text-secondary)]">
                                  {payMeta.shortLabel}
                                </span>
                              </div>

                              {/* Line 3: Compact status badges + timestamp */}
                              <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                                <div className="flex flex-wrap items-center gap-1 min-w-0">
                                  <StatusBadge tone={reqMeta.tone}>
                                    {reqMeta.shortLabel}
                                  </StatusBadge>
                                  {item.disbursed_at ? (
                                    <StatusBadge tone="success">
                                      Đã chi tiền
                                    </StatusBadge>
                                  ) : null}
                                  {item.disbursed_at &&
                                  !item.disbursement_batch?.has_bill &&
                                  !item.current_evidence ? (
                                    <StatusBadge
                                      tone="warning"
                                      dot
                                      dataTestId={`salary-advance-row-missing-bill-badge-${item.request_id}`}
                                    >
                                      Chưa up bill
                                    </StatusBadge>
                                  ) : null}
                                  {item.disbursement_batch ? (
                                    <StatusBadge tone="info">
                                      {item.disbursement_batch.has_bill
                                        ? `Bill gộp: ${item.disbursement_batch.batch_code}`
                                        : `Chi gộp: ${item.disbursement_batch.batch_code}`}
                                    </StatusBadge>
                                  ) : null}
                                  {item.request_state === "APPROVED" &&
                                  !attentionCoversEvidence ? (
                                    <StatusBadge tone={evMeta.tone}>
                                      {evMeta.shortLabel}
                                    </StatusBadge>
                                  ) : null}
                                  {itemBorrowedBadge ? (
                                    <StatusBadge
                                      tone="warning"
                                      dataTestId={`salary-advance-row-borrowed-badge-${item.request_id}`}
                                    >
                                      {itemBorrowedBadge}
                                    </StatusBadge>
                                  ) : null}
                                  {itemWorkerElig && !itemWorkerElig.isEligible ? (
                                    <StatusBadge tone="danger">
                                      {itemWorkerElig.statusLabel}
                                    </StatusBadge>
                                  ) : null}
                                  {attention.needsAttention && attention.label ? (
                                    <StatusBadge tone={attention.tone} dot>
                                      {attention.label}
                                    </StatusBadge>
                                  ) : null}
                                </div>
                                <span className="shrink-0 font-mono text-[11px] text-[var(--color-text-secondary)]">
                                  {formatDateTimeVi(item.last_activity_at)}
                                </span>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </DataTableContainer>

                {/* Numbered Pagination Footer */}
                <div
                  className="px-3.5 py-2.5 border-t border-[var(--color-border)] bg-[var(--color-surface)] space-y-2"
                  data-testid="salary-advance-list-pagination"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-mono tabular-nums text-[var(--color-text-secondary)]">
                      Trang {listView.safePage}/{listView.totalPages}
                    </span>

                    <nav
                      aria-label="Phân trang danh sách phiếu ứng lương"
                      className="flex items-center gap-1"
                    >
                      <button
                        type="button"
                        aria-label="Trang trước"
                        data-testid="salary-advance-page-prev"
                        disabled={listView.safePage <= 1}
                        onClick={() =>
                          setListPage(Math.max(1, listView.safePage - 1))
                        }
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                      </button>

                      {listView.pageNumbers.map((token, idx) =>
                        token === "ellipsis" ? (
                          <span
                            key={`ellipsis-${idx}`}
                            className="px-1 text-xs text-[var(--color-text-secondary)]"
                          >
                            …
                          </span>
                        ) : (
                          <button
                            key={token}
                            type="button"
                            data-testid={`salary-advance-page-${token}`}
                            aria-current={
                              token === listView.safePage ? "page" : undefined
                            }
                            onClick={() => setListPage(token)}
                            className={`inline-flex h-8 min-w-8 items-center justify-center rounded-lg border px-2 text-xs font-semibold tabular-nums transition-colors ${
                              token === listView.safePage
                                ? "border-[var(--primary)] bg-[var(--primary)] text-white"
                                : "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-subtle)]"
                            }`}
                          >
                            {token}
                          </button>
                        )
                      )}

                      <button
                        type="button"
                        aria-label="Trang sau"
                        data-testid="salary-advance-page-next"
                        disabled={listView.safePage >= listView.totalPages}
                        onClick={() =>
                          setListPage(
                            Math.min(listView.totalPages, listView.safePage + 1)
                          )
                        }
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <ChevronRight className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </nav>
                  </div>

                  {requestsHasMore ? (
                    <CursorLoadMore
                      hasMore={requestsHasMore}
                      loading={requestsLoadingMore}
                      onLoadMore={() =>
                        void loadRequests({
                          cursor: requestsNextCursor,
                          append: true,
                        })
                      }
                      label="Tải thêm phiếu cũ hơn từ máy chủ"
                    />
                  ) : null}
                </div>
              </>
            )}
          </Card>
        </div>

        {/* Right / Bottom: Decision-Focused Detail, Action Bar, Side-by-Side Photo Comparison, & Timeline */}
        <div className="xl:col-span-7 flex flex-col gap-5">
          {!selectedRequestId ? (
            <Card>
              <EmptyState
                title="Chọn một yêu cầu ứng lương để xem chi tiết"
                description="Nhấn vào một phiếu bên trái để xem hướng dẫn bước xử lý, số tiền, lịch sử ứng 30 ngày và thực hiện phê duyệt hoặc đối chiếu chứng từ."
              />
            </Card>
          ) : detailLoading && !activeDetail ? (
            <Card>
              <p className="text-sm text-[var(--color-text-secondary)]">
                Đang tải chi tiết yêu cầu ứng lương và lịch sử đối chiếu...
              </p>
            </Card>
          ) : detailError && !activeDetail ? (
            <div className="space-y-3">
              <ErrorState
                title="Không thể tải chi tiết yêu cầu ứng lương"
                detail={detailError}
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void loadRequestDetail(selectedRequestId)}
              >
                Thử lại
              </Button>
            </div>
          ) : activeDetail ? (
            <>
              {conflictBannerMessage ? (
                <div data-testid="salary-advance-conflict-banner">
                  <StatusBanner
                    tone="warning"
                    title="Dữ liệu vừa được làm mới tự động do xung đột phiên bản (409)"
                  >
                    {conflictBannerMessage}
                  </StatusBanner>
                </div>
              ) : null}

              {/* Request Summary & Allowed Actions Card */}
              <div data-testid="salary-advance-detail-card">
                <Card className="space-y-4">
                  {/* Tier 1: Guided 3-Step Workflow Strip — What to check & do first */}
                  {decisionGuide ? (
                    <div
                      data-testid="salary-advance-decision-guide"
                      className={`rounded-xl border px-3.5 py-3 ${
                        decisionGuide.tone === "success"
                          ? "border-emerald-500/35 bg-emerald-500/10"
                          : decisionGuide.tone === "danger"
                            ? "border-rose-500/35 bg-rose-500/10"
                            : decisionGuide.tone === "warning"
                              ? "border-amber-500/40 bg-amber-500/10"
                              : "border-[var(--primary)]/30 bg-[var(--primary-soft)]"
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        {decisionGuide.steps.map((step, idx) => (
                          <React.Fragment key={step.id}>
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                step.status === "done"
                                  ? "bg-emerald-600/15 text-emerald-800 dark:text-emerald-200"
                                  : step.status === "current"
                                    ? "bg-[var(--primary)] text-white"
                                    : step.status === "blocked"
                                      ? "bg-rose-600/15 text-rose-800 dark:text-rose-200"
                                      : "bg-[var(--color-surface)]/70 text-[var(--color-text-secondary)]"
                              }`}
                            >
                              {step.status === "done" ? (
                                <CheckCircle2
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                              ) : null}
                              {step.label}
                            </span>
                            {idx < decisionGuide.steps.length - 1 ? (
                              <span
                                aria-hidden="true"
                                className="text-xs text-[var(--color-text-secondary)]"
                              >
                                →
                              </span>
                            ) : null}
                          </React.Fragment>
                        ))}
                      </div>
                      <p className="mt-2 text-sm font-bold text-[var(--color-text-primary)]">
                        {decisionGuide.headline}
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">
                        {decisionGuide.checklist}
                      </p>
                    </div>
                  ) : null}

                  {/* Tier 2: High-Contrast Hero Header (Who + Giant Focal Amount) */}
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between border-b border-[var(--color-border)] pb-4">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <h2 className="text-lg sm:text-xl font-bold tracking-tight text-[var(--color-text-primary)]">
                          {activeDetail.request.worker_display_name}
                        </h2>
                        <span className="rounded bg-[var(--color-surface-subtle)] px-1.5 py-0.5 font-mono text-xs font-semibold text-[var(--color-text-secondary)]">
                          {activeDetail.request.worker_employee_code}
                        </span>
                      </div>
                      <p className="text-sm text-[var(--color-text-secondary)]">
                        Dự án:{" "}
                        <strong className="font-semibold text-[var(--color-text-primary)]">
                          {activeDetail.request.project_display_name}
                        </strong>{" "}
                        <span className="text-xs">
                          · v{activeDetail.request.version}
                        </span>
                      </p>

                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <StatusBadge
                          tone={
                            getRequestStateMeta(
                              activeDetail.request.request_state
                            ).tone
                          }
                        >
                          {
                            getRequestStateMeta(
                              activeDetail.request.request_state
                            ).label
                          }
                        </StatusBadge>
                        {activeDetail.request.disbursed_at ? (
                          <StatusBadge
                            tone="success"
                            dataTestId="salary-advance-detail-disbursed-badge"
                          >
                            Đã chi tiền
                          </StatusBadge>
                        ) : null}
                        <StatusBadge
                          tone={
                            getEvidenceReviewStateMeta(
                              activeDetail.request.evidence_review_state
                            ).tone
                          }
                        >
                          {
                            getEvidenceReviewStateMeta(
                              activeDetail.request.evidence_review_state
                            ).label
                          }
                        </StatusBadge>
                        {formatSalaryAdvanceBorrowedIdBadge(
                          activeDetail.request
                        ) ? (
                          <StatusBadge
                            tone="warning"
                            dataTestId="salary-advance-detail-borrowed-badge"
                          >
                            {formatSalaryAdvanceBorrowedIdBadge(
                              activeDetail.request
                            )}
                          </StatusBadge>
                        ) : null}
                      </div>
                    </div>

                    {/* Focal Amount Box */}
                    <div className="shrink-0 rounded-xl border border-[var(--primary)]/25 bg-[var(--primary-soft)] px-4 py-2.5 sm:text-right">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-secondary)]">
                        Số tiền đề nghị ứng
                      </div>
                      <div
                        className="mt-0.5 font-mono text-2xl font-extrabold tabular-nums tracking-tight text-[var(--color-primary)]"
                        data-testid="salary-advance-detail-amount"
                      >
                        {formatVndAmount(
                          activeDetail.request.requested_amount_vnd
                        )}
                      </div>
                      <div
                        className="mt-1 inline-flex"
                        data-testid="salary-advance-detail-payment-method"
                      >
                        <StatusBadge
                          tone={
                            getPaymentMethodMeta(
                              activeDetail.request.payment_method
                            ).tone
                          }
                        >
                          {
                            getPaymentMethodMeta(
                              activeDetail.request.payment_method
                            ).label
                          }
                        </StatusBadge>
                      </div>
                    </div>
                  </div>

                  {/* Risk / Eligibility Banners (Immediate Attention before Deciding) */}
                  {formatSalaryAdvanceBorrowedIdReminder(
                    activeDetail.request
                  ) ? (
                    <div data-testid="salary-advance-detail-borrowed-id-banner">
                      <StatusBanner tone="warning" title="Hồ sơ mượn CCCD">
                        {formatSalaryAdvanceBorrowedIdReminder(
                          activeDetail.request
                        )}
                      </StatusBanner>
                    </div>
                  ) : null}

                  {activeDetail.request.worker_eligibility
                    ?.is_recent_off_eligible ? (
                    <div data-testid="salary-advance-detail-recent-off-banner">
                      <StatusBanner
                        tone="warning"
                        title="NLĐ đã nghỉ việc trong 31 ngày gần nhất"
                      >
                        NLĐ đã nghỉ việc
                        {activeDetail.request.worker_eligibility.off_leave_date
                          ? ` từ ngày ${formatVnDate(
                              activeDetail.request.worker_eligibility
                                .off_leave_date
                            )}`
                          : ""}
                        {typeof activeDetail.request.worker_eligibility
                          .off_days_since_leave === "number"
                          ? ` (${Math.max(
                              0,
                              activeDetail.request.worker_eligibility
                                .off_days_since_leave
                            )} ngày trước)`
                          : ""}{" "}
                        — vẫn trong hạn 31 ngày chờ thanh toán lương. Vui lòng
                        đối chiếu số công còn lại trước khi duyệt chi.
                      </StatusBanner>
                    </div>
                  ) : null}

                  {activeDetail.request.worker_eligibility &&
                  !describeWorkerEligibility(
                    activeDetail.request.worker_eligibility
                  ).isEligible ? (
                    <div data-testid="salary-advance-detail-worker-ineligible-banner">
                      <StatusBanner
                        tone="error"
                        title="Cảnh báo: Người lao động hiện không còn đủ điều kiện ứng lương"
                      >
                        <div className="space-y-2">
                          <p>
                            {
                              describeWorkerEligibility(
                                activeDetail.request.worker_eligibility
                              ).blockingMessage
                            }{" "}
                            Không thể chấp thuận (phê duyệt) yêu cầu này khi NLĐ
                            không đủ điều kiện.
                          </p>
                          {canSwitchPayrollMode ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              data-testid="salary-advance-detail-switch-mode-btn"
                              onClick={() =>
                                setModeSwitchWorker({
                                  workerEntryId:
                                    activeDetail.request.worker_entry_id,
                                  displayName:
                                    activeDetail.request.worker_display_name,
                                })
                              }
                            >
                              <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Chuyển chế độ lương (Tuần ↔ Tháng)</span>
                            </Button>
                          ) : null}
                        </div>
                      </StatusBanner>
                    </div>
                  ) : null}

                  {/* Tier 3: Compact 2-Column Decision Cards (Risk/History + Payment Channel) */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {/* Card A: Worker History & 30d Advance Check */}
                    <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5 space-y-3">
                      <div
                        className="grid grid-cols-2 gap-2 text-sm"
                        data-testid="salary-advance-detail-work-info"
                      >
                        <div>
                          <div className="text-[11px] font-medium text-[var(--color-text-secondary)]">
                            Ngày đầu tiên làm việc
                          </div>
                          <div
                            className="mt-0.5 font-semibold text-[var(--color-text-primary)]"
                            data-testid="salary-advance-detail-first-work-date"
                          >
                            {formatWorkDateVi(
                              activeDetail.request.worker_first_work_date
                            )}
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="text-[11px] font-medium text-[var(--color-text-secondary)]">
                            Người tuyển dụng
                          </div>
                          <div
                            className="mt-0.5 truncate font-semibold text-[var(--color-text-primary)]"
                            data-testid="salary-advance-detail-recruiter"
                            title={formatWorkerRecruiterLabel({
                              recruiterDisplayName:
                                activeDetail.request
                                  .worker_recruiter_display_name,
                              recruiterCode:
                                activeDetail.request.worker_recruiter_code,
                              providerType:
                                activeDetail.request.worker_provider_type,
                            })}
                          >
                            {formatWorkerRecruiterLabel({
                              recruiterDisplayName:
                                activeDetail.request
                                  .worker_recruiter_display_name,
                              recruiterCode:
                                activeDetail.request.worker_recruiter_code,
                              providerType:
                                activeDetail.request.worker_provider_type,
                            })}
                          </div>
                        </div>
                      </div>

                      {activeWorker30dSummary ? (
                        <div
                          className="border-t border-[var(--color-border)] pt-2.5 space-y-2"
                          data-testid="salary-advance-detail-30d-summary"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-secondary)]"
                              title={SALARY_ADVANCE_30D_SUMMARY_RULE_NOTICE}
                            >
                              Tóm tắt ứng lương 30 ngày gần nhất
                            </span>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => handleOpenWorkerHistoryDialog()}
                              data-testid="salary-advance-open-worker-history-btn"
                            >
                              Xem lịch sử
                            </Button>
                          </div>

                          <div
                            className={`grid grid-cols-2 gap-2 rounded-lg border p-2.5 ${
                              activeWorker30dSummary.total_count > 0
                                ? "border-amber-500/40 bg-amber-500/10"
                                : "border-[var(--color-border)] bg-[var(--color-surface)]"
                            }`}
                          >
                            <div>
                              <div className="text-[11px] text-[var(--color-text-secondary)]">
                                Số lần đã ứng
                              </div>
                              <div
                                className="text-base font-bold tabular-nums text-[var(--color-text-primary)]"
                                data-testid="salary-advance-detail-30d-count"
                              >
                                {activeWorker30dSummary.total_count} lần
                              </div>
                            </div>
                            <div>
                              <div className="text-[11px] text-[var(--color-text-secondary)]">
                                Tổng đã ứng (30 ngày)
                              </div>
                              <div
                                className="font-mono text-base font-bold tabular-nums text-[var(--color-primary)]"
                                data-testid="salary-advance-detail-30d-amount"
                              >
                                {formatVndAmount(
                                  activeWorker30dSummary.total_amount_vnd
                                )}
                              </div>
                            </div>
                          </div>

                          <details className="text-[11px] text-[var(--color-text-secondary)]">
                            <summary className="cursor-pointer select-none hover:text-[var(--color-text-primary)]">
                              Quy tắc tính ({formatWorkDateVi(activeWorker30dSummary.window_from_date)} – {formatWorkDateVi(activeWorker30dSummary.window_to_date)})
                            </summary>
                            <p className="mt-1 leading-relaxed">
                              {SALARY_ADVANCE_30D_SUMMARY_RULE_NOTICE}
                            </p>
                          </details>
                        </div>
                      ) : null}
                    </div>

                    {/* Card B: Payment Channel & Actors */}
                    <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5 flex flex-col justify-between gap-3">
                      {activeDetail.request.payment_method ===
                        "BANK_TRANSFER" &&
                      activeDetail.request.payment_destination_snapshot ? (
                        <div
                          className="space-y-1.5"
                          data-testid="salary-advance-detail-bank-destination"
                        >
                          <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-secondary)]">
                            {activeDetail.request.is_borrowed_id
                              ? "Tài khoản nhận CK (Mượn CCCD)"
                              : "Tài khoản ngân hàng chính chủ"}
                          </div>
                          <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-2.5 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <strong className="font-mono text-base tracking-wide text-[var(--color-text-primary)] select-all">
                                {
                                  activeDetail.request
                                    .payment_destination_snapshot.account_number
                                }
                              </strong>
                              <button
                                type="button"
                                data-testid="salary-advance-copy-account-btn"
                                onClick={() =>
                                  void handleCopyAccountNumber(
                                    activeDetail.request
                                      .payment_destination_snapshot!
                                      .account_number
                                  )
                                }
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2 text-[11px] font-semibold text-[var(--color-text-primary)] hover:bg-[var(--color-surface)] shrink-0"
                              >
                                <Copy className="h-3 w-3" aria-hidden="true" />
                                Sao chép
                              </button>
                            </div>
                            <div className="text-xs font-semibold text-[var(--color-text-primary)]">
                              {
                                activeDetail.request
                                  .payment_destination_snapshot
                                  .account_holder_name
                              }
                            </div>
                            <div className="text-xs text-[var(--color-text-secondary)]">
                              {
                                activeDetail.request
                                  .payment_destination_snapshot.institution_name
                              }
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-secondary)]">
                            Hình thức chi trả
                          </div>
                          <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-2.5 text-xs text-[var(--color-text-primary)]">
                            <strong>
                              {
                                getPaymentMethodMeta(
                                  activeDetail.request.payment_method
                                ).label
                              }
                            </strong>
                            <p className="mt-0.5 text-[var(--color-text-secondary)]">
                              Chứng từ:{" "}
                              {
                                getPaymentMethodMeta(
                                  activeDetail.request.payment_method
                                ).evidenceShortTitle
                              }
                            </p>
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2 border-t border-[var(--color-border)] pt-2.5 text-xs">
                        <div className="min-w-0">
                          <div className="text-[11px] text-[var(--color-text-secondary)]">
                            QLDA tạo yêu cầu
                          </div>
                          <div className="truncate font-semibold text-[var(--color-text-primary)]">
                            {resolveSalaryAdvanceActorDisplayName(
                              activeDetail.request.created_by_display_name
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-[var(--color-text-secondary)]">
                            {formatDateTimeVi(activeDetail.request.created_at)}
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="text-[11px] text-[var(--color-text-secondary)]">
                            Kế toán phụ trách
                          </div>
                          <div className="truncate font-semibold text-[var(--color-text-primary)]">
                            {activeDetail.request.current_project_accountant
                              ? resolveSalaryAdvanceActorDisplayName(
                                  activeDetail.request
                                    .current_project_accountant.display_name
                                )
                              : "Chưa phân công"}
                          </div>
                          <div className="font-mono text-[11px] text-[var(--color-text-secondary)]">
                            {formatDateTimeVi(
                              activeDetail.request.last_activity_at
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* PM Justification Callout */}
                  <div className="rounded-xl border border-[var(--color-border)] border-l-4 border-l-[var(--primary)]/60 bg-[var(--color-surface-subtle)]/70 px-3.5 py-2.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-secondary)]">
                      Nội dung đề nghị của QLDA
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-sm font-medium text-[var(--color-text-primary)]">
                      {activeDetail.request.initial_content || "—"}
                    </p>
                  </div>

                  {/* Decision / Rejection / Withdrawal / External Handling Summary */}
                  {activeDetail.request.decision_note ? (
                    <StatusBanner
                      tone={
                        activeDetail.request.request_state === "REJECTED"
                          ? "error"
                          : "info"
                      }
                      title={
                        activeDetail.request.request_state === "REJECTED"
                          ? "Lý do từ chối của Kế toán dự án"
                          : "Ghi chú quyết định của Kế toán dự án"
                      }
                    >
                      {activeDetail.request.decision_note}
                    </StatusBanner>
                  ) : null}

                  {activeDetail.request.disbursed_at ? (
                    <div
                      className="space-y-2"
                      data-testid="salary-advance-detail-disbursed-banner"
                    >
                      <StatusBanner
                        tone="success"
                        title={`Đã xác nhận chi tiền${
                          activeDetail.request.disbursed_by_display_name
                            ? ` · ${resolveSalaryAdvanceActorDisplayName(
                                activeDetail.request.disbursed_by_display_name
                              )}`
                            : ""
                        } (${formatDateTimeVi(activeDetail.request.disbursed_at)})`}
                      >
                        {activeDetail.request.disbursed_note
                          ? activeDetail.request.disbursed_note
                          : "Kế toán đã xác nhận hoàn tất chi tiền ứng lương."}
                      </StatusBanner>

                      {activeDetail.request.disbursement_batch ? (
                        <div
                          data-testid="salary-advance-detail-batch-card"
                          className="rounded-xl border border-[var(--color-primary)]/30 bg-[var(--color-primary)]/5 px-3.5 py-2.5 space-y-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2.5">
                            <div className="space-y-0.5 min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono font-bold text-[var(--color-primary)]">
                                  Đợt chi gộp{" "}
                                  {activeDetail.request.disbursement_batch.batch_code}
                                </span>
                                <StatusBadge tone="info">
                                  {
                                    activeDetail.request.disbursement_batch
                                      .request_count
                                  }{" "}
                                  đơn · Tổng{" "}
                                  {formatVndAmount(
                                    activeDetail.request.disbursement_batch
                                      .total_amount_vnd
                                  )}
                                </StatusBadge>
                                {activeDetail.request.disbursement_batch.has_bill ? (
                                  <StatusBadge tone="success">
                                    Đã đính kèm{" "}
                                    {activeDetail.request.disbursement_batch.bill_count ??
                                      activeDetail.request.disbursement_batch.bills?.length ??
                                      1}{" "}
                                    bill
                                  </StatusBadge>
                                ) : null}
                              </div>
                              <p className="text-[var(--color-text-secondary)]">
                                Kế toán chi 1 cục cho:{" "}
                                <strong className="text-[var(--color-text-primary)]">
                                  {
                                    activeDetail.request.disbursement_batch
                                      .recipient_display_name
                                  }
                                </strong>
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              {activeDetail.request.disbursement_batch.has_bill ? (
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => {
                                    const b =
                                      activeDetail.request.disbursement_batch!;
                                    const firstBill = b.bills?.[0];
                                    setLightboxImage({
                                      src: buildDisbursementBatchBillUrl(
                                        b.batch_id,
                                        firstBill?.uploaded_at,
                                        firstBill?.bill_id ?? null
                                      ),
                                      alt: `Bill chuyển tiền gộp ${b.batch_code}`,
                                      title: `Bill chuyển tiền gộp ${b.batch_code}`,
                                      subtitle: `Chi cho ${b.recipient_display_name} · ${formatVndAmount(b.total_amount_vnd)} (${b.request_count} đơn)`,
                                    });
                                  }}
                                  data-testid="salary-advance-detail-view-batch-bill-btn"
                                >
                                  <Receipt className="h-3.5 w-3.5" />
                                  Xem bill gộp
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => {
                                  setBatchesManagerFocusId(
                                    activeDetail.request.disbursement_batch!
                                      .batch_id
                                  );
                                  setBatchesManagerOpen(true);
                                }}
                                data-testid="salary-advance-detail-manage-batch-btn"
                              >
                                <Layers className="h-3.5 w-3.5" />
                                Xem / Sửa đợt
                              </Button>
                              <a
                                href={buildDisbursementBatchPrintUrl(
                                  activeDetail.request.disbursement_batch.batch_id
                                )}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-subtle)]"
                                data-testid="salary-advance-detail-print-batch-link"
                              >
                                <Printer className="h-3.5 w-3.5" />
                                In bill gộp
                              </a>
                            </div>
                          </div>

                          {activeDetail.request.disbursement_batch.has_bill ? (
                            <div
                              className="flex flex-wrap items-start gap-2"
                              data-testid="salary-advance-detail-batch-bill-thumbnails"
                            >
                              {(activeDetail.request.disbursement_batch.bills &&
                              activeDetail.request.disbursement_batch.bills.length > 0
                                ? activeDetail.request.disbursement_batch.bills
                                : [
                                    {
                                      bill_id: "",
                                      uploaded_at:
                                        activeDetail.request.disbursement_batch.disbursed_at,
                                    },
                                  ]
                              ).map((billEntry, idx) => {
                                const b = activeDetail.request.disbursement_batch!;
                                const url = buildDisbursementBatchBillUrl(
                                  b.batch_id,
                                  billEntry.uploaded_at,
                                  billEntry.bill_id || null
                                );
                                return (
                                  <button
                                    key={billEntry.bill_id || `batch-bill-${idx}`}
                                    type="button"
                                    onClick={() =>
                                      setLightboxImage({
                                        src: url,
                                        alt: `Bill chi gộp ${b.batch_code} #${idx + 1}`,
                                        title: `Bill chi gộp ${b.batch_code} · Ảnh #${idx + 1}`,
                                        subtitle: `Chi cho ${b.recipient_display_name} · ${formatVndAmount(b.total_amount_vnd)} (${b.request_count} đơn)`,
                                      })
                                    }
                                    title="Bấm để phóng to ảnh bill gộp"
                                    className="group relative h-20 w-20 overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] hover:border-[var(--color-primary)]"
                                  >
                                    <img
                                      src={url}
                                      alt={`Bill chi gộp ${b.batch_code} #${idx + 1}`}
                                      className="h-full w-full object-cover"
                                    />
                                    <span className="absolute bottom-0.5 right-0.5 rounded bg-black/75 px-1 text-[10px] font-semibold text-white">
                                      #{idx + 1}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <div
                          data-testid="salary-advance-detail-single-bill-card"
                          className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-3 space-y-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-[var(--color-text-primary)]">
                                  {isPureQldaViewer
                                    ? "Bill Kế toán chuyển tiền cho bạn"
                                    : "Chứng từ Kế toán chi tiền (KT → QLDA)"}
                                </span>
                                {singleDisbursementBills.length > 0 ? (
                                  <StatusBadge tone="success">
                                    Đã đính kèm {singleDisbursementBills.length} ảnh
                                  </StatusBadge>
                                ) : (
                                  <StatusBadge tone="neutral">
                                    Chưa có bill
                                  </StatusBadge>
                                )}
                              </div>
                              {singleDisbursementBills.length > 0 ? (
                                <p className="mt-0.5 text-[11px] text-[var(--color-text-secondary)]">
                                  Kế toán tải lên:{" "}
                                  <strong className="text-[var(--color-text-primary)]">
                                    {singleDisbursementBills[0]!.uploadedByDisplayName}
                                  </strong>{" "}
                                  · {formatDateTimeVi(singleDisbursementBills[0]!.uploadedAt)}
                                </p>
                              ) : (
                                <p className="mt-0.5 text-[11px] text-[var(--color-text-secondary)]">
                                  Kế toán chi tiền chưa đính kèm bill chuyển khoản / phiếu chi lẻ.
                                </p>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              {singleDisbursementBills.length > 0 ? (
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  data-testid="salary-advance-detail-view-single-bill-btn"
                                  onClick={() => {
                                    const bill = singleDisbursementBills[0]!;
                                    setLightboxImage({
                                      src: bill.previewUrl,
                                      alt: "Bill Kế toán chi tiền",
                                      title: "Chứng từ Kế toán chi tiền (Bill CK / Phiếu chi)",
                                      subtitle: `Tải bởi ${bill.uploadedByDisplayName} · ${formatDateTimeVi(bill.uploadedAt)}`,
                                    });
                                  }}
                                >
                                  <Receipt className="h-3.5 w-3.5" aria-hidden="true" />
                                  Xem bill / phiếu chi
                                </Button>
                              ) : null}

                              {comparisonModel?.canUploadEvidence &&
                              remainingSingleBillSlots > 0 &&
                              Boolean(context?.is_disbursing_accountant) ? (
                                <>
                                  <input
                                    ref={singleBillInputRef}
                                    type="file"
                                    multiple
                                    accept="image/jpeg,image/png"
                                    className="sr-only"
                                    data-testid="salary-advance-detail-single-bill-input"
                                    disabled={singleBillUploading}
                                    onChange={(event) => {
                                      const files = Array.from(
                                        event.target.files ?? []
                                      );
                                      if (files.length > 0) {
                                        void handleQuickSingleBillUpload(files);
                                      }
                                    }}
                                  />
                                  {singleDisbursementBills.length === 0 ? (
                                    <Button
                                      type="button"
                                      variant="primary"
                                      size="sm"
                                      loading={singleBillUploading}
                                      disabled={singleBillUploading}
                                      data-testid="salary-advance-detail-upload-single-bill-btn"
                                      onClick={() =>
                                        singleBillInputRef.current?.click()
                                      }
                                    >
                                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                                      {singleBillUploading
                                        ? "Đang tải bill..."
                                        : "Tải lên Bill CK / Phiếu chi"}
                                    </Button>
                                  ) : (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      loading={singleBillUploading}
                                      disabled={singleBillUploading}
                                      data-testid="salary-advance-detail-upload-single-bill-btn"
                                      onClick={() =>
                                        singleBillInputRef.current?.click()
                                      }
                                    >
                                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                                      {singleBillUploading
                                        ? "Đang tải..."
                                        : "Thêm ảnh bill"}
                                    </Button>
                                  )}
                                </>
                              ) : null}
                            </div>
                          </div>

                          {singleDisbursementBills.length > 0 ? (
                            <div
                              className="flex flex-wrap items-start gap-2.5 pt-1"
                              data-testid="salary-advance-detail-single-bill-thumbnails"
                            >
                              {singleDisbursementBills.map((bill, idx) => (
                                <button
                                  key={bill.evidenceVersion}
                                  type="button"
                                  onClick={() =>
                                    setLightboxImage({
                                      src: bill.previewUrl,
                                      alt: `Chứng từ Kế toán chi tiền #${idx + 1}`,
                                      title: `Chứng từ Kế toán chi tiền · Ảnh #${idx + 1}`,
                                      subtitle: `Tải bởi ${bill.uploadedByDisplayName} · ${formatDateTimeVi(bill.uploadedAt)}`,
                                    })
                                  }
                                  title="Bấm để phóng to xem rõ chứng từ chi tiền"
                                  className="group relative flex flex-col overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-1 text-left transition-colors hover:border-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                                >
                                  <div className="relative h-24 w-24 sm:h-28 sm:w-28 overflow-hidden rounded-lg bg-[var(--color-surface)]">
                                    <img
                                      src={bill.previewUrl}
                                      alt={`Bill chi tiền #${idx + 1}`}
                                      className="h-full w-full object-cover"
                                    />
                                    <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                                      Ảnh #{idx + 1} · Phóng to
                                    </span>
                                  </div>
                                  {bill.captionNote ? (
                                    <span className="mt-1 max-w-[7rem] truncate px-0.5 text-[10px] text-[var(--color-text-secondary)]">
                                      {bill.captionNote}
                                    </span>
                                  ) : null}
                                </button>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      )}
                    </div>
                  ) : null}

                  {activeDetail.request.handled_externally_note ? (
                    <StatusBanner
                      tone="info"
                      title="Ghi chú xử lý ngoài hệ thống BI"
                    >
                      {activeDetail.request.handled_externally_note}
                    </StatusBanner>
                  ) : null}

                  {/* Action Bar driven strictly by server-returned allowed_actions */}
                  <div
                    className="pt-3 border-t border-[var(--color-border)] flex flex-wrap items-center gap-2"
                    data-testid="salary-advance-action-bar"
                  >
                    {availableActions.canApprove ? (
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={Boolean(
                          activeDetail.request.worker_eligibility &&
                            !describeWorkerEligibility(
                              activeDetail.request.worker_eligibility
                            ).isEligible
                        )}
                        data-testid="salary-advance-action-approve"
                        onClick={() => openTransitionActionDialog("APPROVE")}
                      >
                        Chấp thuận ứng lương
                      </Button>
                    ) : null}

                    {availableActions.canRequestInfo ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        data-testid="salary-advance-action-request-info"
                        onClick={() =>
                          openTransitionActionDialog("REQUEST_INFO")
                        }
                      >
                        Yêu cầu bổ sung thông tin
                      </Button>
                    ) : null}

                    {activeDetail.request.can_confirm_disbursed ? (
                      <Button
                        variant="primary"
                        size="sm"
                        data-testid="salary-advance-action-confirm-disbursed"
                        onClick={() =>
                          openTransitionActionDialog("CONFIRM_DISBURSED")
                        }
                      >
                        Xác nhận đã chi tiền
                      </Button>
                    ) : null}

                    {activeDetail.request.can_add_to_disbursement_batch &&
                    (context?.is_disbursing_accountant ||
                      context?.is_project_accountant) ? (
                      <Button
                        variant={
                          activeDetail.request.disbursed_at
                            ? "primary"
                            : "secondary"
                        }
                        size="sm"
                        data-testid="salary-advance-action-batch-up-bill"
                        onClick={() => {
                          const reqId = activeDetail.request.request_id;
                          setSelectedBatchRequestIds((prev) =>
                            prev.includes(reqId) ? prev : [...prev, reqId]
                          );
                          setCreateBatchModalOpen(true);
                        }}
                      >
                        <Receipt className="h-3.5 w-3.5" aria-hidden="true" />
                        Gom chi &amp; Up bill
                      </Button>
                    ) : null}

                    {availableActions.canReject ? (
                      <Button
                        variant="danger"
                        size="sm"
                        data-testid="salary-advance-action-reject"
                        onClick={() => openTransitionActionDialog("REJECT")}
                      >
                        {activeDetail.request.request_state === "APPROVED"
                          ? "Từ chối duyệt chi"
                          : "Từ chối"}
                      </Button>
                    ) : null}

                    {availableActions.canProvideInfo ? (
                      <Button
                        variant="primary"
                        size="sm"
                        data-testid="salary-advance-action-provide-info"
                        onClick={() =>
                          openTransitionActionDialog("PROVIDE_INFO")
                        }
                      >
                        Bổ sung thông tin cho Kế toán
                      </Button>
                    ) : null}

                    {availableActions.canWithdraw ? (
                      <Button
                        variant="danger"
                        size="sm"
                        data-testid="salary-advance-action-withdraw"
                        onClick={() => openTransitionActionDialog("WITHDRAW")}
                      >
                        Rút yêu cầu
                      </Button>
                    ) : null}

                    {activeDetail.request.can_admin_edit ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        data-testid="salary-advance-action-admin-edit"
                        onClick={openAdminEditDialog}
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        Chỉnh sửa phiếu (Admin/BoD)
                      </Button>
                    ) : null}

                    {!availableActions.hasAnyMutation &&
                    !activeDetail.request.can_admin_edit &&
                    !activeDetail.request.can_confirm_disbursed ? (
                      <span className="text-xs text-[var(--color-text-secondary)]">
                        Chế độ chỉ xem — không có thao tác cập nhật khả dụng ở
                        trạng thái hiện tại.
                      </span>
                    ) : null}

                    <Link
                      href={buildSalaryAdvancePrintVoucherUrl(
                        activeDetail.request.request_id
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="salary-advance-action-print-voucher"
                      className="ml-auto inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--color-text-primary)] hover:bg-[var(--color-surface-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/40"
                    >
                      <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                      In phiếu ứng lương
                    </Link>
                  </div>
                </Card>
              </div>

              {/* Side-by-Side Photo / Receipt Comparison Panel (Simplified for QLDA; Full 2-Stage Comparison for Accountants/BoD) */}
              {comparisonModel ? (
                <div data-testid="salary-advance-photo-comparison-panel">
                  <Card>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <CardHeader
                        title={
                          isPureQldaViewer
                            ? comparisonModel.requiresWorkerPortraitComparison
                              ? "Gửi ảnh giao tiền mặt cho NLĐ"
                              : "Gửi ảnh chuyển tiền cho NLĐ"
                            : comparisonModel.requiresWorkerPortraitComparison
                              ? "Chứng từ & Đối chiếu ảnh nhận tiền"
                              : "Chứng từ & Đối chiếu chuyển khoản"
                        }
                        description={
                          isPureQldaViewer
                            ? "Sau khi nhận tiền từ Kế toán và giao/chuyển cho NLĐ, chụp hoặc chọn ảnh gửi lên tại đây."
                            : comparisonModel.requiresWorkerPortraitComparison
                              ? "Đối chiếu ảnh chân dung hồ sơ gốc với ảnh QLDA giao tiền mặt cho NLĐ"
                              : "Đối chiếu tài khoản thụ hưởng với chứng từ QLDA chuyển tiền cho NLĐ (tách riêng với bill KT → QLDA ở trên)"
                        }
                      />
                    </div>

                    {/* Step 1 (Top): QLDA Handover Upload — hidden for Disbursing Accountant who already has the top bill/batch card */}
                    {comparisonModel.canUploadEvidence &&
                    !hideRedundantDisburserUploadForm ? (
                      <form
                        onSubmit={(event) =>
                          void handleUploadEvidenceSubmit(event)
                        }
                        className={`mt-4 rounded-xl border p-4 ${
                          qldaHandoverEvidence.length > 0
                            ? "border-[var(--color-border)] bg-[var(--color-surface-subtle)]/40"
                            : "border-[var(--color-primary)]/35 bg-[var(--color-primary-bg)]/20"
                        }`}
                        data-testid="salary-advance-evidence-upload-form"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            {!isPureQldaViewer ? (
                              <span
                                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                  qldaHandoverEvidence.length > 0
                                    ? "bg-[var(--color-surface-subtle)] text-[var(--color-text-secondary)] border border-[var(--color-border)]"
                                    : "bg-[var(--color-primary)] text-white"
                                }`}
                              >
                                Bước 1
                              </span>
                            ) : null}
                            <Upload
                              className="h-4 w-4 text-[var(--color-primary)]"
                              aria-hidden="true"
                            />
                            <div className="text-sm font-semibold text-[var(--color-text-primary)]">
                              {comparisonModel.requiresWorkerPortraitComparison
                                ? "Tải ảnh QLDA giao tiền mặt cho NLĐ"
                                : "Tải ảnh QLDA chuyển tiền cho NLĐ"}
                            </div>
                          </div>
                          <StatusBadge
                            tone={remainingEvidenceSlots > 0 ? "info" : "warning"}
                            dataTestId="salary-advance-evidence-quota-badge"
                          >
                            {qldaHandoverEvidence.length + evidenceFiles.length}{" "}
                            ảnh đã chọn/gửi
                          </StatusBadge>
                        </div>
                        <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                          Có thể chọn nhiều ảnh cùng lúc (tối đa{" "}
                          <strong>{remainingEvidenceSlots} ảnh</strong> thêm,
                          JPEG/PNG ≤ 10 MB).
                        </p>

                        {comparisonModel.borrowedIdReminder ? (
                          <div
                            className="mt-2.5"
                            data-testid="salary-advance-upload-borrowed-id-banner"
                          >
                            <StatusBanner tone="warning" title="Lưu ý mượn CCCD (QLDA)">
                              {comparisonModel.borrowedIdReminder}
                            </StatusBanner>
                          </div>
                        ) : null}

                        {remainingEvidenceSlots <= 0 ? (
                          <div className="mt-2.5">
                            <StatusBanner tone="warning">
                              Đã đạt giới hạn tối đa{" "}
                              {SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS} ảnh cho đợt gửi
                              hiện tại. Nếu cần thay ảnh mới, Kế toán cần bấm «Yêu
                              cầu chụp/gửi lại ảnh».
                            </StatusBanner>
                          </div>
                        ) : null}

                        {evidenceUploadError ? (
                          <div className="mt-2.5">
                            <StatusBanner tone="error">
                              {evidenceUploadError}
                            </StatusBanner>
                          </div>
                        ) : null}

                        <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="flex flex-col gap-1.5">
                            <label
                              htmlFor="salary-advance-evidence-file-input"
                              className="text-xs font-medium text-[var(--color-text-secondary)]"
                            >
                              Chọn tệp ảnh (tối đa {remainingEvidenceSlots} ảnh thêm) (*)
                            </label>
                            <input
                              ref={fileInputRef}
                              id="salary-advance-evidence-file-input"
                              data-testid="salary-advance-evidence-file-input"
                              type="file"
                              multiple
                              accept="image/jpeg,image/png"
                              onChange={handleEvidenceFileSelection}
                              disabled={
                                evidenceUploading ||
                                remainingEvidenceSlots - evidenceFiles.length <= 0
                              }
                              className="sr-only"
                            />
                            <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-dashed border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2">
                              <button
                                type="button"
                                data-testid="salary-advance-evidence-pick-btn"
                                disabled={
                                  evidenceUploading ||
                                  remainingEvidenceSlots - evidenceFiles.length <= 0
                                }
                                onClick={() => fileInputRef.current?.click()}
                                className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-primary)] bg-[var(--color-primary)]/10 px-3 text-xs font-semibold text-[var(--color-primary)] transition-colors hover:bg-[var(--color-primary)]/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/30 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <Upload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                {evidenceFiles.length > 0
                                  ? "Chọn thêm ảnh"
                                  : "Chọn ảnh từ thiết bị"}
                              </button>
                              <span className="min-w-0 text-xs text-[var(--color-text-secondary)]">
                                {evidenceFiles.length > 0
                                  ? `Đã chọn ${evidenceFiles.length}/${remainingEvidenceSlots} ảnh`
                                  : "Chưa chọn ảnh · JPEG/PNG ≤ 10 MB"}
                              </span>
                            </div>
                            {evidenceFiles.length > 0 ? (
                              <ul
                                className="mt-1 flex flex-col gap-1"
                                data-testid="salary-advance-evidence-selected-list"
                              >
                                {evidenceFiles.map((file, idx) => (
                                  <li
                                    key={`${file.name}-${file.size}-${idx}`}
                                    className="flex items-center justify-between gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1 text-xs"
                                  >
                                    <span className="truncate text-[var(--color-text-primary)]">
                                      {idx + 1}. {file.name} (
                                      {formatFileSizeBytes(file.size)})
                                    </span>
                                    <button
                                      type="button"
                                      disabled={evidenceUploading}
                                      onClick={() =>
                                        handleRemoveSelectedEvidenceFile(idx)
                                      }
                                      className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-rose-600 hover:bg-rose-500/10 disabled:opacity-50"
                                      aria-label={`Bỏ ảnh ${file.name}`}
                                    >
                                      Bỏ
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            ) : null}
                          </div>

                          <div className="flex flex-col justify-between gap-2">
                            <div className="flex flex-col gap-1.5">
                              <label
                                htmlFor="salary-advance-evidence-caption-input"
                                className="text-xs font-medium text-[var(--color-text-secondary)]"
                              >
                                {comparisonModel.requiresWorkerPortraitComparison
                                  ? "Ghi chú ảnh nhận tiền (không bắt buộc)"
                                  : "Ghi chú chứng từ chuyển khoản (không bắt buộc)"}
                              </label>
                              <input
                                id="salary-advance-evidence-caption-input"
                                data-testid="salary-advance-evidence-caption-input"
                                type="text"
                                value={evidenceCaptionNote}
                                onChange={(event) =>
                                  setEvidenceCaptionNote(event.target.value)
                                }
                                placeholder={
                                  comparisonModel.requiresWorkerPortraitComparison
                                    ? "VD: Đã trao tiền mặt tại công trường..."
                                    : "VD: Mã giao dịch ngân hàng FT..."
                                }
                                disabled={evidenceUploading}
                                className="h-[42px] rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-xs text-[var(--color-text-primary)]"
                              />
                            </div>
                            <div className="flex justify-end">
                              <Button
                                type="submit"
                                variant="primary"
                                size="sm"
                                loading={evidenceUploading}
                                disabled={
                                  evidenceFiles.length === 0 ||
                                  evidenceUploading ||
                                  remainingEvidenceSlots <= 0
                                }
                                data-testid="salary-advance-upload-evidence-btn"
                              >
                                {evidenceUploadProgress
                                  ? `Đang tải ảnh ${evidenceUploadProgress.current}/${evidenceUploadProgress.total}…`
                                  : comparisonModel.requiresWorkerPortraitComparison
                                    ? evidenceFiles.length > 1
                                      ? `Tải ${evidenceFiles.length} ảnh nhận tiền lên`
                                      : "Tải ảnh nhận tiền lên"
                                    : evidenceFiles.length > 1
                                      ? `Tải ${evidenceFiles.length} chứng từ lên`
                                      : "Tải chứng từ chuyển khoản lên"}
                              </Button>
                            </div>
                          </div>
                        </div>
                      </form>
                    ) : null}

                    {/* Step 2 / QLDA Simple Gallery vs Accountant Comparison */}
                    {isPureQldaViewer ? (
                      <div
                        className="mt-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 space-y-3"
                        data-testid="salary-advance-qlda-simple-gallery"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-[var(--color-text-primary)]">
                            Ảnh bạn đã gửi cho NLĐ ({qldaHandoverEvidence.length} ảnh)
                          </span>
                          <StatusBadge
                            tone={
                              getEvidenceReviewStateMeta(
                                activeDetail.request.evidence_review_state
                              ).tone
                            }
                          >
                            {
                              getEvidenceReviewStateMeta(
                                activeDetail.request.evidence_review_state
                              ).label
                            }
                          </StatusBadge>
                        </div>

                        {qldaHandoverEvidence.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-[var(--color-border)] bg-[var(--color-surface-subtle)]/40 px-4 py-6 text-center text-xs text-[var(--color-text-secondary)]">
                            Bạn chưa gửi ảnh giao/chuyển tiền cho NLĐ. Hãy bấm{" "}
                            <strong className="text-[var(--color-text-primary)]">
                              «Chọn ảnh từ thiết bị»
                            </strong>{" "}
                            ở khung phía trên để gửi.
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-start gap-3">
                            {qldaHandoverEvidence.map((item, idx) => (
                              <button
                                key={item.evidenceVersion}
                                type="button"
                                onClick={() =>
                                  setLightboxImage({
                                    src: item.previewUrl,
                                    alt: `Ảnh QLDA gửi cho NLĐ #${idx + 1}`,
                                    title: `Ảnh QLDA giao/chuyển tiền cho NLĐ · Ảnh #${idx + 1}`,
                                    subtitle: `Gửi bởi ${item.uploadedByDisplayName} · ${formatDateTimeVi(item.uploadedAt)}`,
                                  })
                                }
                                title="Bấm để phóng to"
                                className="group flex flex-col overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-1.5 text-left hover:border-[var(--color-primary)]"
                              >
                                <div className="relative h-28 w-28 overflow-hidden rounded-lg bg-[var(--color-surface)]">
                                  <img
                                    src={item.previewUrl}
                                    alt={`Ảnh QLDA gửi cho NLĐ #${idx + 1}`}
                                    className="h-full w-full object-cover"
                                  />
                                  <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                                    Ảnh #{idx + 1} · Phóng to
                                  </span>
                                </div>
                                <span className="mt-1 max-w-[7rem] truncate text-[10px] text-[var(--color-text-secondary)]">
                                  {formatDateTimeVi(item.uploadedAt)}
                                </span>
                                {item.captionNote ? (
                                  <span className="max-w-[7rem] truncate text-[10px] text-[var(--color-text-primary)]">
                                    {item.captionNote}
                                  </span>
                                ) : null}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                    {/* Step 2: Comparison Header + Missing Portrait Alert */}
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] pt-4">
                      <div className="flex items-center gap-2">
                        {comparisonModel.canUploadEvidence &&
                        !hideRedundantDisburserUploadForm ? (
                          <span
                            className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                              qldaHandoverEvidence.length > 0
                                ? "bg-[var(--color-primary)] text-white"
                                : "bg-[var(--color-surface-subtle)] text-[var(--color-text-secondary)] border border-[var(--color-border)]"
                            }`}
                          >
                            Bước 2
                          </span>
                        ) : null}
                        {comparisonModel.requiresWorkerPortraitComparison ? (
                          <UserCheck
                            className="h-4 w-4 text-[var(--color-text-secondary)]"
                            aria-hidden="true"
                          />
                        ) : (
                          <Receipt
                            className="h-4 w-4 text-[var(--color-text-secondary)]"
                            aria-hidden="true"
                          />
                        )}
                        <h4 className="text-sm font-semibold text-[var(--color-text-primary)]">
                          {comparisonModel.requiresWorkerPortraitComparison
                            ? "Đối chiếu ảnh chân dung & ảnh QLDA giao tiền cho NLĐ"
                            : "Đối chiếu tài khoản thụ hưởng & ảnh QLDA chuyển tiền cho NLĐ"}
                        </h4>
                      </div>
                    </div>

                    {/* Warning if worker portrait is missing (CASH only) */}
                    {comparisonModel.missingPortraitWarning ? (
                      <div
                        className="mt-3"
                        data-testid="salary-advance-missing-portrait-warning"
                      >
                        <StatusBanner
                          tone="warning"
                          title="Thiếu ảnh chân dung chuẩn — Khóa xác nhận «Đã đối chiếu»"
                        >
                          {comparisonModel.missingPortraitWarning}
                        </StatusBanner>
                      </div>
                    ) : null}

                    {/* Side-by-Side Grid on wide screens, stacked vertically on narrow screens */}
                    <div className="mt-3 grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {/* Column 1: System Worker Portrait (CASH) OR Self-Owned Bank Destination (BANK_TRANSFER) */}
                      {comparisonModel.requiresWorkerPortraitComparison ? (
                        <div
                          className="flex flex-col overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]"
                          data-testid="salary-advance-worker-portrait-card"
                        >
                          <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3.5 py-2.5">
                            <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--color-text-primary)]">
                              <UserCheck className="h-3.5 w-3.5 text-[var(--color-text-secondary)]" aria-hidden="true" />
                              1. Ảnh chân dung hồ sơ NLĐ
                            </span>
                            {comparisonModel.workerPortrait ? (
                              <StatusBadge tone="info">
                                Hồ sơ v{comparisonModel.workerPortrait.version}
                              </StatusBadge>
                            ) : (
                              <StatusBadge tone="warning">
                                Chưa có ảnh hồ sơ
                              </StatusBadge>
                            )}
                          </div>
                          <div className="flex flex-1 flex-col p-3.5">

                            {comparisonModel.workerPortrait ? (
                              <>
                                <div className="mt-1 text-xs text-[var(--color-text-secondary)]">
                                  Nguồn:{" "}
                                  <strong>
                                    {comparisonModel.workerPortrait.sourceLabel}
                                  </strong>
                                </div>
                                <div className="text-xs text-[var(--color-text-secondary)]">
                                  Định dạng:{" "}
                                  {comparisonModel.workerPortrait.mimeType} ·{" "}
                                  {formatFileSizeBytes(
                                    comparisonModel.workerPortrait.sizeBytes
                                  )}
                                </div>

                                <div className="mt-3 flex min-h-[240px] items-center justify-center overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-2">
                                  {!portraitImgError ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setLightboxImage({
                                          src: comparisonModel.workerPortrait!
                                            .previewUrl,
                                          alt: `Ảnh hồ sơ NLĐ ${comparisonModel.workerDisplayName}`,
                                          title: `Ảnh chân dung hồ sơ NLĐ · ${comparisonModel.workerDisplayName}`,
                                          subtitle: `Hồ sơ v${comparisonModel.workerPortrait!.version} · ${comparisonModel.workerPortrait!.sourceLabel}`,
                                        })
                                      }
                                      title="Bấm để phóng to xem rõ"
                                      className="group relative cursor-zoom-in rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                                    >
                                      <img
                                        src={
                                          comparisonModel.workerPortrait
                                            .previewUrl
                                        }
                                        alt={`Ảnh hồ sơ NLĐ ${comparisonModel.workerDisplayName}`}
                                        data-testid="salary-advance-worker-portrait-img"
                                        className="max-h-[320px] w-auto object-contain rounded"
                                        onError={() => setPortraitImgError(true)}
                                      />
                                      <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-85 group-hover:opacity-100">
                                        Phóng to
                                      </span>
                                    </button>
                                  ) : (
                                    <div className="p-4 text-center text-xs text-[var(--color-text-secondary)]">
                                      <p>Không tải được ảnh hồ sơ NLĐ.</p>
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        className="mt-2"
                                        onClick={() => setPortraitImgError(false)}
                                      >
                                        Tải lại ảnh hồ sơ
                                      </Button>
                                    </div>
                                  )}
                                </div>
                              </>
                            ) : (
                              <div className="flex flex-1 min-h-[200px] flex-col items-center justify-center rounded-lg border border-dashed border-amber-300/80 bg-amber-50/40 dark:bg-amber-950/15 p-5 text-center">
                                <div className="flex h-11 w-11 items-center justify-center rounded-full bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
                                  <UserCheck className="h-5 w-5" aria-hidden="true" />
                                </div>
                                <p className="mt-2.5 text-xs font-semibold text-[var(--color-text-primary)]">
                                  Chưa có ảnh chân dung chuẩn
                                </p>
                                <p className="mt-1 max-w-xs text-[11px] leading-relaxed text-[var(--color-text-secondary)]">
                                  Cập nhật ảnh chân dung hồ sơ của{" "}
                                  <strong className="text-[var(--color-text-primary)]">
                                    {comparisonModel.workerDisplayName}
                                  </strong>{" "}
                                  ({comparisonModel.workerEmployeeCode}) để Kế toán mở khóa xác nhận «Đã đối chiếu».
                                </p>

                                {detailPortraitUploadError ? (
                                  <div className="mt-2.5 w-full max-w-xs text-left">
                                    <StatusBanner tone="error">
                                      {detailPortraitUploadError}
                                    </StatusBanner>
                                  </div>
                                ) : null}

                                {isCurrentRequestProjectManager ||
                                context?.is_supervisory_viewer ? (
                                  <div className="mt-3 flex flex-col items-center gap-1.5">
                                    <input
                                      ref={detailPortraitInputRef}
                                      type="file"
                                      accept="image/jpeg,image/png"
                                      className="hidden"
                                      data-testid="salary-advance-detail-upload-portrait-input"
                                      disabled={detailPortraitUploading}
                                      onChange={(event) => {
                                        const picked =
                                          event.target.files?.[0] ?? null;
                                        void handleDetailWorkerPortraitUpload(
                                          picked
                                        );
                                      }}
                                    />
                                    <Button
                                      type="button"
                                      variant="primary"
                                      size="sm"
                                      loading={detailPortraitUploading}
                                      disabled={detailPortraitUploading}
                                      data-testid="salary-advance-detail-upload-portrait-btn"
                                      onClick={() =>
                                        detailPortraitInputRef.current?.click()
                                      }
                                    >
                                      <Upload
                                        className="h-3.5 w-3.5"
                                        aria-hidden="true"
                                      />
                                      {detailPortraitUploading
                                        ? "Đang tải ảnh hồ sơ..."
                                        : "Tải ảnh chân dung NLĐ lên ngay"}
                                    </Button>
                                    <span className="text-[11px] text-[var(--color-text-secondary)]">
                                      JPEG / PNG · tối đa 10 MB · lưu thẳng vào hồ sơ NLĐ
                                    </span>
                                  </div>
                                ) : null}
                              </div>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div
                          className="flex flex-col justify-between rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5"
                          data-testid="salary-advance-bank-destination-card"
                        >
                          <div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-secondary)]">
                                1. Tài khoản ngân hàng nhận chuyển khoản
                              </span>
                              <StatusBadge
                                tone={comparisonModel.isBorrowedId ? "warning" : "success"}
                              >
                                {comparisonModel.isBorrowedId
                                  ? "Mượn CCCD · STK người thân/chủ CCCD"
                                  : "Tài khoản chính chủ"}
                              </StatusBadge>
                            </div>

                            <div className="mt-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5 text-sm">
                              <dl className="flex flex-col gap-2">
                                <div>
                                  <dt className="text-xs text-[var(--color-text-secondary)]">
                                    Người lao động thụ hưởng
                                  </dt>
                                  <dd className="font-semibold text-[var(--color-text-primary)]">
                                    {comparisonModel.workerDisplayName} (
                                    {comparisonModel.workerEmployeeCode})
                                  </dd>
                                </div>
                                <div>
                                  <dt className="text-xs text-[var(--color-text-secondary)]">
                                    Ngân hàng
                                  </dt>
                                  <dd className="font-semibold text-[var(--color-text-primary)]">
                                    {comparisonModel.paymentDestinationSnapshot
                                      ?.institution_name ?? "Chưa có thông tin"}
                                  </dd>
                                </div>
                                <div>
                                  <dt className="text-xs text-[var(--color-text-secondary)]">
                                    Số tài khoản
                                  </dt>
                                  <dd className="font-mono font-semibold text-[var(--color-text-primary)]">
                                    {comparisonModel.paymentDestinationSnapshot
                                      ?.account_number ?? "Chưa có thông tin"}
                                  </dd>
                                </div>
                                <div>
                                  <dt className="text-xs text-[var(--color-text-secondary)]">
                                    {comparisonModel.isBorrowedId
                                      ? "Chủ tài khoản (STK người thân/chủ CCCD)"
                                      : "Chủ tài khoản (đã đối khớp chính chủ)"}
                                  </dt>
                                  <dd className="font-semibold text-[var(--color-text-primary)]">
                                    {comparisonModel.paymentDestinationSnapshot
                                      ?.account_holder_name ??
                                      comparisonModel.workerDisplayName}
                                  </dd>
                                </div>
                              </dl>
                            </div>

                            {/* Worker Bank / ZaloPay / MoMo QR Code Image */}
                            <div
                              className="mt-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
                              data-testid="salary-advance-worker-bank-qr-section"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-[var(--color-text-primary)]">
                                  Ảnh mã QR nhận tiền (Bank / ZaloPay / MoMo)
                                </span>
                                {activeDetail.request.worker_bank_qr ? (
                                  <StatusBadge tone="info">
                                    QR v{activeDetail.request.worker_bank_qr.version}
                                  </StatusBadge>
                                ) : (
                                  <StatusBadge tone="neutral">
                                    Chưa có mã QR
                                  </StatusBadge>
                                )}
                              </div>

                              {bankQrUploadError ? (
                                <div className="mt-2">
                                  <StatusBanner tone="error">
                                    {bankQrUploadError}
                                  </StatusBanner>
                                </div>
                              ) : null}

                              {activeDetail.request.worker_bank_qr ? (
                                <div className="mt-2.5 flex min-h-[180px] items-center justify-center overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-2">
                                  {!bankQrImgError ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const qrUrl =
                                          buildSalaryAdvanceWorkerBankQrPreviewUrl(
                                            activeDetail.request.request_id,
                                            activeDetail.request.worker_bank_qr!
                                              .document_id
                                          );
                                        if (!qrUrl) return;
                                        setLightboxImage({
                                          src: qrUrl,
                                          alt: `Ảnh mã QR tài khoản của ${comparisonModel.workerDisplayName}`,
                                          title: `Ảnh mã QR nhận tiền · ${comparisonModel.workerDisplayName}`,
                                          subtitle: `QR v${activeDetail.request.worker_bank_qr!.version}`,
                                        });
                                      }}
                                      title="Bấm để phóng to quét mã QR"
                                      className="group relative cursor-zoom-in rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                                    >
                                      <img
                                        src={
                                          buildSalaryAdvanceWorkerBankQrPreviewUrl(
                                            activeDetail.request.request_id,
                                            activeDetail.request.worker_bank_qr
                                              .document_id
                                          ) ?? ""
                                        }
                                        alt={`Ảnh mã QR tài khoản của ${comparisonModel.workerDisplayName}`}
                                        data-testid="salary-advance-worker-bank-qr-img"
                                        className="max-h-[260px] w-auto rounded object-contain"
                                        onError={() => setBankQrImgError(true)}
                                      />
                                      <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-85 group-hover:opacity-100">
                                        Phóng to
                                      </span>
                                    </button>
                                  ) : (
                                    <div className="p-3 text-center text-xs text-[var(--color-text-secondary)]">
                                      <p>Không tải được ảnh mã QR.</p>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="mt-1.5"
                                        onClick={() => setBankQrImgError(false)}
                                      >
                                        Tải lại ảnh QR
                                      </Button>
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <p className="mt-1.5 text-xs text-[var(--color-text-secondary)]">
                                  Chưa có ảnh mã QR trong hồ sơ NLĐ. QLDA có thể tải ảnh mã QR (Ngân hàng, ZaloPay, MoMo...) để Kế toán quét chuyển khoản nhanh.
                                </p>
                              )}

                              {context?.is_project_manager &&
                              context.managed_projects.some(
                                (p) =>
                                  p.project_id === activeDetail.request.project_id
                              ) ? (
                                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                                  <input
                                    ref={bankQrInputRef}
                                    type="file"
                                    accept="image/jpeg,image/png"
                                    className="hidden"
                                    data-testid="salary-advance-upload-bank-qr-input"
                                    disabled={bankQrUploading}
                                    onChange={(event) => {
                                      const picked =
                                        event.target.files?.[0] ?? null;
                                      void handleUploadWorkerBankQr(picked);
                                    }}
                                  />
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    loading={bankQrUploading}
                                    disabled={bankQrUploading}
                                    data-testid="salary-advance-upload-bank-qr-btn"
                                    onClick={() =>
                                      bankQrInputRef.current?.click()
                                    }
                                  >
                                    {activeDetail.request.worker_bank_qr
                                      ? "Cập nhật ảnh mã QR"
                                      : "Tải ảnh mã QR tài khoản"}
                                  </Button>
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Column 2: QLDA -> NLĐ Handover Photo / Transfer Receipt (strictly separated from KT -> QLDA bills) */}
                      <div
                        className="flex flex-col overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]"
                        data-testid="salary-advance-evidence-photo-card"
                      >
                        <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3.5 py-2.5">
                          <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--color-text-primary)]">
                            {comparisonModel.requiresWorkerPortraitComparison ? (
                              <ImagePlus className="h-3.5 w-3.5 text-[var(--color-text-secondary)]" aria-hidden="true" />
                            ) : (
                              <Receipt className="h-3.5 w-3.5 text-[var(--color-text-secondary)]" aria-hidden="true" />
                            )}
                            {comparisonModel.requiresWorkerPortraitComparison
                              ? "2. Ảnh NLĐ nhận tiền mặt (QLDA → NLĐ)"
                              : "2. Ảnh chuyển tiền cho NLĐ (QLDA → NLĐ)"}
                          </span>
                          {activeQldaEvidence ? (
                            <div className="flex items-center gap-1.5">
                              <StatusBadge tone="primary">
                                {qldaHandoverEvidence.length} ảnh QLDA
                              </StatusBadge>
                              <StatusBadge
                                tone={
                                  getEvidenceReviewStateMeta(
                                    activeDetail.request.evidence_review_state
                                  ).tone
                                }
                              >
                                {
                                  getEvidenceReviewStateMeta(
                                    activeDetail.request.evidence_review_state
                                  ).shortLabel
                                }
                              </StatusBadge>
                            </div>
                          ) : (
                            <StatusBadge tone="neutral">
                              Chưa có ảnh QLDA
                            </StatusBadge>
                          )}
                        </div>
                        <div className="flex flex-1 flex-col p-3.5">

                          {activeQldaEvidence ? (
                            <>
                              <div className="text-xs text-[var(--color-text-secondary)]">
                                QLDA gửi cho NLĐ:{" "}
                                <strong className="text-[var(--color-text-primary)]">
                                  {activeQldaEvidence.uploadedByDisplayName}
                                </strong>{" "}
                                · {formatDateTimeVi(activeQldaEvidence.uploadedAt)}
                              </div>
                              {activeQldaEvidence.captionNote ? (
                                <div className="mt-1 rounded bg-[var(--color-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--color-text-primary)]">
                                  Ghi chú: {activeQldaEvidence.captionNote}
                                </div>
                              ) : null}

                              {comparisonModel.selectedEvidence?.reviewedAt ? (
                                <div className="mt-1 rounded bg-[var(--color-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--color-text-secondary)]">
                                  Đối chiếu bởi:{" "}
                                  <strong>
                                    {resolveSalaryAdvanceActorDisplayName(
                                      comparisonModel.selectedEvidence
                                        .reviewedByDisplayName
                                    )}
                                  </strong>{" "}
                                  ({formatDateTimeVi(
                                    comparisonModel.selectedEvidence.reviewedAt
                                  )})
                                  {comparisonModel.selectedEvidence.reviewNote
                                    ? ` — Ghi chú: ${comparisonModel.selectedEvidence.reviewNote}`
                                    : ""}
                                </div>
                              ) : null}

                              <div className="mt-3 flex min-h-[240px] items-center justify-center overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-2">
                                {!evidenceImgError ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setLightboxImage({
                                        src: activeQldaEvidence.previewUrl,
                                        alt: "Ảnh QLDA giao/chuyển tiền cho NLĐ",
                                        title: `Ảnh QLDA giao/chuyển tiền cho NLĐ · ${comparisonModel.workerDisplayName}`,
                                        subtitle: `Gửi bởi ${activeQldaEvidence.uploadedByDisplayName} · ${formatDateTimeVi(activeQldaEvidence.uploadedAt)}`,
                                      })
                                    }
                                    title="Bấm để phóng to xem rõ chứng từ"
                                    className="group relative cursor-zoom-in rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                                  >
                                    <img
                                      src={activeQldaEvidence.previewUrl}
                                      alt="Ảnh QLDA giao/chuyển tiền cho NLĐ"
                                      data-testid="salary-advance-evidence-photo-img"
                                      className="max-h-[320px] w-auto object-contain rounded"
                                      onError={() => setEvidenceImgError(true)}
                                    />
                                    <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-85 group-hover:opacity-100">
                                      Phóng to
                                    </span>
                                  </button>
                                ) : (
                                  <div className="p-4 text-center text-xs text-[var(--color-text-secondary)]">
                                    <p>Không tải được ảnh minh chứng.</p>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      className="mt-2"
                                      onClick={() => setEvidenceImgError(false)}
                                    >
                                      Tải lại ảnh
                                    </Button>
                                  </div>
                                )}
                              </div>

                              {qldaHandoverEvidence.length > 1 ? (
                                <div
                                  className="mt-2.5 flex flex-wrap items-center gap-2"
                                  data-testid="salary-advance-evidence-thumbnails"
                                >
                                  {qldaHandoverEvidence.map((item, idx) => {
                                    const isSelectedVer =
                                      item.evidenceVersion ===
                                      activeQldaEvidence.evidenceVersion;
                                    return (
                                      <button
                                        key={item.evidenceVersion}
                                        type="button"
                                        onClick={() => {
                                          setSelectedEvidenceVersion(
                                            item.evidenceVersion
                                          );
                                          setEvidenceImgError(false);
                                        }}
                                        aria-pressed={isSelectedVer}
                                        className={`group relative overflow-hidden rounded-lg border p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 ${
                                          isSelectedVer
                                            ? "border-primary ring-2 ring-primary/30"
                                            : "border-[var(--color-border)] hover:border-primary/60"
                                        }`}
                                        title={`Ảnh QLDA #${idx + 1}`}
                                      >
                                        <img
                                          src={item.previewUrl}
                                          alt={`Ảnh QLDA #${idx + 1}`}
                                          className="h-12 w-12 rounded object-cover"
                                        />
                                        <span className="absolute bottom-0.5 right-0.5 rounded bg-black/70 px-1 text-[10px] font-semibold text-white">
                                          Ảnh #{idx + 1}
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              ) : null}
                            </>
                          ) : (
                            <div className="flex flex-1 min-h-[200px] flex-col items-center justify-center rounded-lg border border-dashed border-[var(--color-border)] bg-[var(--color-surface-subtle)]/40 p-5 text-center">
                              <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--color-surface-subtle)] text-[var(--color-text-secondary)]">
                                {comparisonModel.requiresWorkerPortraitComparison ? (
                                  <ImagePlus className="h-5 w-5" aria-hidden="true" />
                                ) : (
                                  <Receipt className="h-5 w-5" aria-hidden="true" />
                                )}
                              </div>
                              <p className="mt-2.5 text-xs font-semibold text-[var(--color-text-primary)]">
                                {comparisonModel.requiresWorkerPortraitComparison
                                  ? "Chưa có ảnh QLDA giao tiền mặt cho NLĐ"
                                  : "QLDA chưa gửi ảnh chuyển tiền cho NLĐ"}
                              </p>
                              {!comparisonModel.requiresWorkerPortraitComparison &&
                              singleDisbursementBills.length > 0 ? (
                                <>
                                  <p className="mt-1 max-w-xs text-[11px] leading-relaxed text-[var(--color-text-secondary)]">
                                    Kế toán chi tiền đã đính kèm{" "}
                                    <strong>{singleDisbursementBills.length} bill</strong>{" "}
                                    ở mục <strong>Chứng từ Kế toán chi tiền</strong> phía trên (nếu KT chuyển thẳng cho NLĐ thì đối chiếu trực tiếp bill đó).
                                  </p>
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    className="mt-2.5"
                                    onClick={() => {
                                      const bill = singleDisbursementBills[0]!;
                                      setLightboxImage({
                                        src: bill.previewUrl,
                                        alt: "Bill Kế toán chi tiền",
                                        title: "Chứng từ Kế toán chi tiền (Bill CK)",
                                        subtitle: `Tải bởi ${bill.uploadedByDisplayName} · ${formatDateTimeVi(bill.uploadedAt)}`,
                                      });
                                    }}
                                  >
                                    <Receipt className="h-3.5 w-3.5" aria-hidden="true" />
                                    Xem bill của Kế toán
                                  </Button>
                                </>
                              ) : (
                                <p className="mt-1 max-w-xs text-[11px] leading-relaxed text-[var(--color-text-secondary)]">
                                  Chờ QLDA giao/chuyển tiền cho NLĐ và tải ảnh xác nhận lên hệ thống.
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Anti-Fraud Prior Advance Photos Comparison Strip (compact secondary footer) */}
                    <div
                      className="mt-3.5 rounded-xl border border-dashed border-[var(--color-border)] bg-[var(--color-surface-subtle)]/45 px-3.5 py-2.5"
                      data-testid="salary-advance-prior-photos-strip"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <History
                            className="h-3.5 w-3.5 text-[var(--color-text-secondary)]"
                            aria-hidden="true"
                          />
                          <span className="text-xs font-semibold text-[var(--color-text-secondary)]">
                            Ảnh các lần ứng lương trước
                          </span>
                          <StatusBadge
                            tone={priorHistoryItems.length > 0 ? "info" : "neutral"}
                          >
                            {priorHistoryLoading
                              ? "Đang tải..."
                              : `${priorHistoryItems.length} lần có ảnh`}
                          </StatusBadge>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          data-testid="salary-advance-open-photo-grid-btn"
                          onClick={() =>
                            handleOpenWorkerHistoryDialog({
                              initialPeriodMode: "ALL",
                              initialViewMode: "PHOTO_GRID",
                            })
                          }
                        >
                          Mở lưới so sánh ảnh
                        </Button>
                      </div>

                      {priorHistoryLoading ? (
                        <p className="mt-1.5 text-[11px] text-[var(--color-text-secondary)]">
                          Đang tải ảnh chứng từ các lần ứng lương trước...
                        </p>
                      ) : priorHistoryItems.length === 0 ? null : (
                        <>
                          <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                            Chọn một ảnh bên dưới để đặt so sánh trực tiếp với ảnh phiếu hiện tại nhằm phát hiện bất thường/gian lận.
                          </p>
                          <div className="mt-2.5 flex flex-wrap gap-2.5">
                            {priorHistoryItems.map((priorItem) => {
                              const previewUrl =
                                buildSalaryAdvanceHistoryEvidencePreviewUrl(
                                  priorItem
                                );
                              if (!previewUrl) return null;
                              const isSelectedPrior =
                                selectedPriorCompareItem?.request_id ===
                                priorItem.request_id;
                              const payMeta = getPaymentMethodMeta(
                                priorItem.payment_method
                              );
                              return (
                                <button
                                  key={priorItem.request_id}
                                  type="button"
                                  data-testid={`salary-advance-prior-photo-thumb-${priorItem.request_id}`}
                                  onClick={() =>
                                    setSelectedPriorCompareRequestId((prev) =>
                                      prev === priorItem.request_id
                                        ? null
                                        : priorItem.request_id
                                    )
                                  }
                                  aria-pressed={isSelectedPrior}
                                  className={`flex w-[148px] flex-col overflow-hidden rounded-lg border bg-[var(--color-surface)] text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 ${
                                    isSelectedPrior
                                      ? "border-[var(--color-primary)] ring-2 ring-[var(--color-primary)]/25"
                                      : "border-[var(--color-border)] hover:border-[var(--color-primary)]/60"
                                  }`}
                                >
                                  <div className="relative flex h-24 w-full items-center justify-center bg-[var(--color-surface-subtle)]">
                                    <img
                                      src={previewUrl}
                                      alt={`Ảnh ứng lương ngày ${formatWorkDateVi(priorItem.effective_date)}`}
                                      className="h-full w-full object-cover"
                                      loading="lazy"
                                    />
                                    <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                                      {payMeta.shortLabel}
                                    </span>
                                  </div>
                                  <div className="p-2 text-[11px] leading-snug">
                                    <div className="font-semibold text-[var(--color-text-primary)]">
                                      {formatWorkDateVi(priorItem.effective_date)}
                                    </div>
                                    <div className="font-semibold text-[var(--color-primary)]">
                                      {formatVndAmount(priorItem.requested_amount_vnd)}
                                    </div>
                                    <div className="truncate text-[var(--color-text-secondary)]">
                                      {priorItem.project_display_name}
                                    </div>
                                  </div>
                                </button>
                              );
                            })}
                          </div>

                          {selectedPriorCompareItem ? (
                            <div
                              className="mt-3 rounded-xl border border-[var(--color-primary)]/35 bg-[var(--color-surface)] p-3.5"
                              data-testid="salary-advance-prior-photo-compare"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] pb-2">
                                <div className="text-xs font-semibold text-[var(--color-text-primary)]">
                                  So sánh trực tiếp: Lần ứng ngày{" "}
                                  {formatWorkDateVi(
                                    selectedPriorCompareItem.effective_date
                                  )}{" "}
                                  vs Phiếu hiện tại
                                </div>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() =>
                                    setSelectedPriorCompareRequestId(null)
                                  }
                                >
                                  Đóng so sánh
                                </Button>
                              </div>

                              <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                                <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-2.5">
                                  <div className="flex items-center justify-between gap-2 text-xs">
                                    <span className="font-semibold text-[var(--color-text-primary)]">
                                      Lần trước ({formatWorkDateVi(selectedPriorCompareItem.effective_date)})
                                    </span>
                                    <span className="font-semibold text-[var(--color-primary)]">
                                      {formatVndAmount(
                                        selectedPriorCompareItem.requested_amount_vnd
                                      )}
                                    </span>
                                  </div>
                                  <div className="mt-0.5 text-[11px] text-[var(--color-text-secondary)]">
                                    {selectedPriorCompareItem.project_display_name} ·{" "}
                                    {getPaymentMethodMeta(
                                      selectedPriorCompareItem.payment_method
                                    ).label}
                                  </div>
                                  <div className="mt-2 flex min-h-[220px] items-center justify-center overflow-hidden rounded border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const url =
                                          buildSalaryAdvanceHistoryEvidencePreviewUrl(
                                            selectedPriorCompareItem
                                          );
                                        if (!url) return;
                                        setLightboxImage({
                                          src: url,
                                          alt: `Ảnh lần ứng trước ngày ${formatWorkDateVi(selectedPriorCompareItem.effective_date)}`,
                                          title: `Ảnh lần ứng trước (${formatWorkDateVi(selectedPriorCompareItem.effective_date)})`,
                                          subtitle: `${selectedPriorCompareItem.project_display_name} · ${formatVndAmount(selectedPriorCompareItem.requested_amount_vnd)}`,
                                        });
                                      }}
                                      title="Bấm để phóng to xem rõ"
                                      className="group relative cursor-zoom-in rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                                    >
                                      <img
                                        src={
                                          buildSalaryAdvanceHistoryEvidencePreviewUrl(
                                            selectedPriorCompareItem
                                          ) ?? ""
                                        }
                                        alt={`Ảnh lần ứng trước ngày ${formatWorkDateVi(selectedPriorCompareItem.effective_date)}`}
                                        data-testid="salary-advance-prior-compare-img"
                                        className="max-h-[300px] w-auto rounded object-contain"
                                      />
                                      <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-85 group-hover:opacity-100">
                                        Phóng to
                                      </span>
                                    </button>
                                  </div>
                                </div>

                                <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-2.5">
                                  <div className="flex items-center justify-between gap-2 text-xs">
                                    <span className="font-semibold text-[var(--color-text-primary)]">
                                      {comparisonModel.selectedEvidence
                                        ? `Phiếu hiện tại (#${comparisonModel.selectedEvidence.evidenceVersion})`
                                        : "Ảnh chân dung hồ sơ gốc"}
                                    </span>
                                    <span className="font-semibold text-[var(--color-primary)]">
                                      {formatVndAmount(
                                        activeDetail.request.requested_amount_vnd
                                      )}
                                    </span>
                                  </div>
                                  <div className="mt-0.5 text-[11px] text-[var(--color-text-secondary)]">
                                    {activeDetail.request.project_display_name} ·{" "}
                                    {getPaymentMethodMeta(
                                      activeDetail.request.payment_method
                                    ).label}
                                  </div>
                                  <div className="mt-2 flex min-h-[220px] items-center justify-center overflow-hidden rounded border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5">
                                    {comparisonModel.selectedEvidence ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setLightboxImage({
                                            src: comparisonModel
                                              .selectedEvidence!.previewUrl,
                                            alt: "Ảnh phiếu ứng lương hiện tại",
                                            title: `Ảnh phiếu hiện tại (#${comparisonModel.selectedEvidence!.evidenceVersion})`,
                                            subtitle: `${activeDetail.request.project_display_name} · ${formatVndAmount(activeDetail.request.requested_amount_vnd)}`,
                                          })
                                        }
                                        title="Bấm để phóng to xem rõ"
                                        className="group relative cursor-zoom-in rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                                      >
                                        <img
                                          src={
                                            comparisonModel.selectedEvidence
                                              .previewUrl
                                          }
                                          alt="Ảnh phiếu ứng lương hiện tại"
                                          className="max-h-[300px] w-auto rounded object-contain"
                                        />
                                        <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-85 group-hover:opacity-100">
                                          Phóng to
                                        </span>
                                      </button>
                                    ) : comparisonModel.workerPortrait ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setLightboxImage({
                                            src: comparisonModel.workerPortrait!
                                              .previewUrl,
                                            alt: "Ảnh chân dung hồ sơ gốc",
                                            title: `Ảnh chân dung hồ sơ gốc · ${comparisonModel.workerDisplayName}`,
                                          })
                                        }
                                        title="Bấm để phóng to xem rõ"
                                        className="group relative cursor-zoom-in rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                                      >
                                        <img
                                          src={
                                            comparisonModel.workerPortrait
                                              .previewUrl
                                          }
                                          alt="Ảnh chân dung hồ sơ gốc"
                                          className="max-h-[300px] w-auto rounded object-contain"
                                        />
                                        <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-85 group-hover:opacity-100">
                                          Phóng to
                                        </span>
                                      </button>
                                    ) : (
                                      <p className="p-4 text-center text-xs text-[var(--color-text-secondary)]">
                                        Phiếu hiện tại chưa tải ảnh minh chứng.
                                      </p>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </div>
                          ) : null}
                        </>
                      )}
                    </div>

                    {/* Accountant Review Evidence Section (strictly gated by allowed_actions.can_review_evidence) */}
                      </>
                    )}
                    {comparisonModel.canReviewEvidence ? (
                      <div
                        className="mt-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
                        data-testid="salary-advance-evidence-review-panel"
                      >
                        <div className="text-sm font-semibold text-[var(--color-text-primary)]">
                          Kết luận đối chiếu ảnh của Kế toán dự án
                        </div>

                        {comparisonModel.borrowedIdReminder ? (
                          <div
                            className="mt-2"
                            data-testid="salary-advance-review-borrowed-id-banner"
                          >
                            <StatusBanner tone="warning" title="Lưu ý đối chiếu hồ sơ mượn CCCD">
                              {comparisonModel.borrowedIdReminder}
                            </StatusBanner>
                          </div>
                        ) : null}

                        {comparisonModel.confirmReviewedLockReason ? (
                          <div className="mt-2">
                            <StatusBanner tone="warning">
                              {comparisonModel.confirmReviewedLockReason}
                            </StatusBanner>
                          </div>
                        ) : null}

                        {evidenceReviewError ? (
                          <div className="mt-2">
                            <StatusBanner tone="error">
                              {evidenceReviewError}
                            </StatusBanner>
                          </div>
                        ) : null}

                        <div className="mt-3 flex flex-col gap-1">
                          <label
                            htmlFor="salary-advance-evidence-review-note"
                            className="text-xs font-medium text-[var(--color-text-secondary)]"
                          >
                            Ghi chú đối chiếu hoặc lý do yêu cầu gửi lại ảnh (không bắt buộc)
                          </label>
                          <textarea
                            id="salary-advance-evidence-review-note"
                            data-testid="salary-advance-evidence-review-note"
                            rows={2}
                            value={evidenceReviewNote}
                            onChange={(event) =>
                              setEvidenceReviewNote(event.target.value)
                            }
                            disabled={evidenceReviewSubmitting}
                            placeholder="Nhập nhận xét đối chiếu ảnh hoặc hướng dẫn QLDA gửi lại ảnh..."
                            className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-2.5 text-sm text-[var(--color-text-primary)]"
                          />
                        </div>

                        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                          <Button
                            type="button"
                            variant="danger"
                            size="sm"
                            loading={evidenceReviewSubmitting}
                            disabled={
                              !comparisonModel.canRequestRetake ||
                              evidenceReviewSubmitting
                            }
                            data-testid="salary-advance-request-retake-btn"
                            onClick={() =>
                              void handleSubmitEvidenceReview("RETAKE_REQUIRED")
                            }
                          >
                            Yêu cầu gửi lại ảnh
                          </Button>
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            loading={evidenceReviewSubmitting}
                            disabled={
                              !comparisonModel.canConfirmReviewed ||
                              evidenceReviewSubmitting
                            }
                            data-testid="salary-advance-confirm-reviewed-btn"
                            onClick={() =>
                              void handleSubmitEvidenceReview("REVIEWED")
                            }
                          >
                            Đã đối chiếu ảnh hợp lệ
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </Card>
                </div>
              ) : null}

              {/* Message Exchange & Chronological Event Timeline */}
              <div data-testid="salary-advance-timeline-card">
                <Card>
                  <CardHeader
                    title="Lịch sử trao đổi & Dòng thời gian sự kiện"
                    description="Ghi nhận đầy đủ theo thứ tự thời gian từ lúc tạo yêu cầu đến khi hoàn tất đối chiếu"
                  />

                  {availableActions.canPostMessage ? (
                    <form
                      onSubmit={(event) => void handleSendMessage(event)}
                      className="mt-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5"
                      data-testid="salary-advance-message-form"
                    >
                      <label
                        htmlFor="salary-advance-message-input"
                        className="text-xs font-medium text-[var(--color-text-secondary)]"
                      >
                        Gửi tin nhắn trao đổi trực tiếp trên yêu cầu này
                      </label>
                      {messageError ? (
                        <div className="mt-2">
                          <StatusBanner tone="error">
                            {messageError}
                          </StatusBanner>
                        </div>
                      ) : null}
                      <div className="mt-1.5 flex flex-col sm:flex-row gap-2">
                        <textarea
                          id="salary-advance-message-input"
                          data-testid="salary-advance-message-input"
                          rows={2}
                          value={messageText}
                          onChange={(event) =>
                            setMessageText(event.target.value)
                          }
                          disabled={messageSubmitting}
                          placeholder="Nhập nội dung trao đổi giữa QLDA và Kế toán dự án..."
                          className="flex-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-2.5 text-sm text-[var(--color-text-primary)]"
                        />
                        <div className="flex items-end">
                          <Button
                            type="submit"
                            variant="secondary"
                            size="sm"
                            loading={messageSubmitting}
                            disabled={messageSubmitting}
                            data-testid="salary-advance-send-message-btn"
                          >
                            Gửi tin nhắn
                          </Button>
                        </div>
                      </div>
                    </form>
                  ) : null}

                  <ol
                    className="mt-4 divide-y divide-[var(--color-border)]"
                    data-testid="salary-advance-timeline"
                  >
                    {chronologicalEvents.map((ev) => (
                      <li
                        key={ev.event_id}
                        data-testid={`salary-advance-event-${ev.event_seq}`}
                        className="py-3 first:pt-0 last:pb-0 text-sm"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-mono text-[var(--color-text-secondary)]">
                              #{ev.event_seq}
                            </span>
                            <StatusBadge
                              tone={getSalaryAdvanceEventTone(ev.event_type)}
                            >
                              {getSalaryAdvanceEventTypeLabel(
                                ev.event_type,
                                ev.evidence_kind
                              )}
                            </StatusBadge>
                            <span className="font-semibold text-[var(--color-text-primary)]">
                              {resolveSalaryAdvanceActorDisplayName(
                                ev.actor_display_name
                              )}
                            </span>
                            <StatusBadge tone="neutral">
                              {getSalaryAdvanceActorRoleLabel(ev.actor_role)}
                            </StatusBadge>
                            {ev.evidence_version ? (
                              <StatusBadge tone="primary">
                                Ảnh #{ev.evidence_version}
                              </StatusBadge>
                            ) : null}
                          </div>
                          <span className="text-xs text-[var(--color-text-secondary)]">
                            {formatDateTimeVi(ev.created_at)}
                          </span>
                        </div>

                        {ev.message_text ? (
                          <p className="mt-1.5 whitespace-pre-wrap rounded-lg bg-[var(--color-surface-subtle)] px-3 py-2 text-sm text-[var(--color-text-primary)]">
                            {ev.message_text}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                </Card>
              </div>
            </>
          ) : null}
        </div>
      </div>

      {/* Create Salary Advance Request Dialog (PM) */}
      <FormDialog
        open={createDialogOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !createSubmitting) {
            if (historyDialogTarget?.kind === "project_worker") {
              resetHistoryDialogState();
            }
            setWorkerPickerOpen(false);
            setWorkerPickerActiveIndex(-1);
            setCreateDialogOpen(false);
          }
        }}
        closeDisabled={createSubmitting}
        title="Tạo yêu cầu ứng lương mới"
        description="Chọn dự án đang quản lý, chọn người lao động đủ điều kiện, phương thức nhận tiền và nhập số tiền VNĐ cùng nội dung đề nghị."
      >
        <div className="flex flex-col gap-4">
          {createError ? (
            <StatusBanner tone="error">{createError}</StatusBanner>
          ) : null}

          <div className="flex flex-col gap-1">
            <CatalogFilterCombobox
              id="salary-advance-create-project"
              dataTestId="salary-advance-create-project"
              label="Dự án quản lý (*)"
              allLabel="-- Chọn dự án --"
              includeAllOption={false}
              placeholder="Gõ tên dự án quản lý để tìm nhanh..."
              value={createProjectId}
              disabled={createSubmitting}
              options={activeManagedProjects.map((project) => ({
                id: project.project_id,
                label: `${project.display_name}${
                  project.has_active_accountant
                    ? ` (Kế toán: ${resolveSalaryAdvanceActorDisplayName(
                        project.accountant_display_name
                      )})`
                    : " (Chưa gán Kế toán dự án)"
                }`,
                keywords: `${project.project_id} ${project.display_name}`,
              }))}
              onChange={(nextProjectId) => {
                getRequestTracker(workersTrackerRef).cancelAll();
                if (historyDialogTarget?.kind === "project_worker") {
                  resetHistoryDialogState();
                }
                setCreateProjectId(nextProjectId);
                setCreateWorkerEntryId("");
                setWorkerSearchInput("");
                setWorkersLoadedAllMode(false);
                setWorkerPickerOpen(false);
                setWorkerPickerActiveIndex(-1);
                setWorkers([]);
                setWorkersHasMore(false);
                setWorkersNextCursor(null);
                setWorkersError(null);
              }}
              containerClassName="relative flex min-w-0 flex-col gap-1"
              labelClassName="text-xs font-medium text-[var(--color-text-secondary)]"
              inputClassName="h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm text-[var(--color-text-primary)] focus:border-[var(--color-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 disabled:cursor-not-allowed disabled:opacity-65"
            />
          </div>

          {selectedCreateProject &&
          !selectedCreateProject.has_active_accountant ? (
            <div data-testid="salary-advance-unassigned-accountant-warning">
              <StatusBanner
                tone="warning"
                title="Dự án chưa được gán Kế toán dự án đang hoạt động"
              >
                Dự án <strong>{selectedCreateProject.display_name}</strong> hiện
                chưa có Kế toán dự án phụ trách. Vui lòng liên hệ Admin cấu hình
                Kế toán dự án trước khi tạo yêu cầu ứng lương.
              </StatusBanner>
            </div>
          ) : null}

          <div
            ref={workerPickerContainerRef}
            className="flex flex-col gap-1"
            data-testid="salary-advance-create-worker-combobox"
          >
            <label
              htmlFor="salary-advance-create-worker"
              className="text-xs font-medium text-[var(--color-text-secondary)]"
            >
              Chọn người lao động (*)
            </label>
            {workersError ? (
              <StatusBanner tone="error">{workersError}</StatusBanner>
            ) : null}
            <div className="relative flex items-center">
              <input
                ref={workerPickerInputRef}
                id="salary-advance-create-worker"
                data-testid="salary-advance-create-worker"
                data-selected-value={createWorkerEntryId}
                type="text"
                role="combobox"
                aria-autocomplete="list"
                aria-controls="salary-advance-create-worker-listbox"
                aria-expanded={workerPickerOpen}
                aria-activedescendant={
                  workerPickerOpen &&
                  workerPickerActiveIndex >= 0 &&
                  workerPickerActiveIndex < selectableCreateWorkers.length
                    ? `salary-advance-create-worker-option-${selectableCreateWorkers[workerPickerActiveIndex].worker_entry_id}`
                    : undefined
                }
                value={
                  workerPickerOpen
                    ? workerSearchInput
                    : selectedCreateWorker
                      ? `${selectedCreateWorker.display_name} (${selectedCreateWorker.worker_code ? `${selectedCreateWorker.worker_code} · ` : ""}${selectedCreateWorker.employee_code})`
                      : workerSearchInput
                }
                onFocus={(event) => {
                  if (!createProjectId || createSubmitting) return;
                  setWorkerPickerOpen(true);
                  setWorkerPickerActiveIndex(-1);
                  if (workerSearchInput.length > 0) {
                    event.currentTarget.select();
                  }
                }}
                onClick={() => {
                  if (!createProjectId || createSubmitting) return;
                  setWorkerPickerOpen(true);
                }}
                onChange={(event) => {
                  setWorkerSearchInput(event.target.value);
                  setWorkerPickerOpen(true);
                  setWorkerPickerActiveIndex(-1);
                }}
                onKeyDown={handleWorkerPickerKeyDown}
                disabled={!createProjectId || createSubmitting}
                placeholder={
                  !createProjectId
                    ? "Chọn dự án trước..."
                    : workersLoading && selectableCreateWorkers.length === 0
                      ? "Đang tải danh sách NLĐ..."
                      : "Gõ tên (có/không dấu), mã NLD, mã đợt, SĐT hoặc CCCD..."
                }
                className="h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] pl-3 pr-16 text-sm text-[var(--color-text-primary)] focus:border-[var(--color-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 disabled:cursor-not-allowed disabled:opacity-65"
              />
              <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
                {(createWorkerEntryId !== "" || workerSearchInput !== "") &&
                !createSubmitting &&
                Boolean(createProjectId) ? (
                  <button
                    type="button"
                    aria-label="Xóa lựa chọn người lao động"
                    data-testid="salary-advance-create-worker-clear"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      if (historyDialogTarget?.kind === "project_worker") {
                        resetHistoryDialogState();
                      }
                      setCreateWorkerEntryId("");
                      setWorkerSearchInput("");
                      setWorkerPickerActiveIndex(-1);
                      setWorkerPickerOpen(true);
                      workerPickerInputRef.current?.focus();
                    }}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-sm font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-text-primary)]"
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-label={
                    workerPickerOpen
                      ? "Thu gọn danh sách người lao động"
                      : "Mở danh sách người lao động"
                  }
                  data-testid="salary-advance-create-worker-toggle"
                  disabled={!createProjectId || createSubmitting}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (!createProjectId || createSubmitting) return;
                    setWorkerPickerOpen((prev) => !prev);
                    setWorkerPickerActiveIndex(-1);
                    workerPickerInputRef.current?.focus();
                  }}
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                    className={`h-3.5 w-3.5 ${workerPickerOpen ? "rotate-180" : ""}`}
                  >
                    <path
                      d="M4 6l4 4 4-4"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </div>
            </div>

            {workerPickerOpen && Boolean(createProjectId) ? (
              <div className="mt-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] shadow-md">
                <div className="flex items-center justify-between border-b border-[var(--color-border)] px-3 py-1.5 text-[11px] text-[var(--color-text-secondary)]">
                  <span>
                    {workersLoading && selectableCreateWorkers.length === 0
                      ? "Đang tìm người lao động..."
                      : workerSearchInput.trim().length === 0 && !workersLoadedAllMode
                        ? "Gõ tên (không dấu), mã NLD, mã đợt, SĐT hoặc CCCD để tìm nhanh"
                        : `${selectableCreateWorkers.length} NLĐ${workersHasMore ? "+" : ""}${workerSearchInput.trim() ? ` khớp "${workerSearchInput.trim()}"` : " trong dự án"}`}
                  </span>
                  {workersLoading && selectableCreateWorkers.length > 0 ? (
                    <span>Đang lọc...</span>
                  ) : workerSearchInput.trim().length === 0 && !workersLoadedAllMode ? (
                    <button
                      type="button"
                      data-testid="salary-advance-browse-all-workers-btn"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => setWorkersLoadedAllMode(true)}
                      className="shrink-0 font-medium text-[var(--color-primary)] hover:underline"
                    >
                      Xem danh sách NLĐ
                    </button>
                  ) : null}
                </div>
                <ul
                  id="salary-advance-create-worker-listbox"
                  data-testid="salary-advance-create-worker-listbox"
                  role="listbox"
                  aria-label="Danh sách người lao động trong dự án"
                  className="max-h-64 overflow-y-auto py-1"
                >
                  {workersLoading && selectableCreateWorkers.length === 0 ? (
                    <li
                      role="presentation"
                      className="px-3 py-2.5 text-xs text-[var(--color-text-secondary)]"
                    >
                      Đang tìm người lao động...
                    </li>
                  ) : workerSearchInput.trim().length === 0 &&
                    !workersLoadedAllMode &&
                    selectableCreateWorkers.length === 0 ? (
                    <li
                      role="presentation"
                      className="px-3 py-3 text-xs text-[var(--color-text-secondary)]"
                    >
                      Nhập ít nhất 1 ký tự (VD: <strong>hieu</strong>,{" "}
                      <strong>NLD-0000867</strong>, <strong>098...</strong>) để gợi ý
                      tức thì, hoặc bấm <strong>Xem danh sách NLĐ</strong> ở góc trên.
                    </li>
                  ) : selectableCreateWorkers.length === 0 ? (
                    <li
                      role="presentation"
                      className="px-3 py-2.5 text-xs text-[var(--color-text-secondary)]"
                    >
                      -- Không tìm thấy NLĐ phù hợp --
                    </li>
                  ) : (
                    selectableCreateWorkers.map((worker, index) => {
                      const eligibility = describeWorkerEligibility(worker);
                      const isSelected =
                        worker.worker_entry_id === createWorkerEntryId;
                      const isActive = index === workerPickerActiveIndex;
                      return (
                        <li
                          key={worker.worker_entry_id}
                          id={`salary-advance-create-worker-option-${worker.worker_entry_id}`}
                          data-option-value={worker.worker_entry_id}
                          role="option"
                          aria-selected={isSelected}
                          onMouseDown={(event) => event.preventDefault()}
                          onMouseEnter={() =>
                            setWorkerPickerActiveIndex(index)
                          }
                          onClick={() =>
                            handleSelectCreateWorker(worker.worker_entry_id)
                          }
                          className={`cursor-pointer border-b border-[var(--color-border)]/40 px-3 py-2 text-sm last:border-b-0 ${
                            isSelected
                              ? "bg-[var(--color-primary)]/10"
                              : isActive
                                ? "bg-[var(--color-surface-subtle)]"
                                : "hover:bg-[var(--color-surface-subtle)]"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 truncate">
                              <span className="font-medium text-[var(--color-text-primary)]">
                                {worker.display_name}
                              </span>{" "}
                              <span className="font-mono text-xs text-[var(--color-text-secondary)]">
                                ({worker.worker_code ? `${worker.worker_code} · ` : ""}
                                {worker.employee_code})
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {formatSalaryAdvanceBorrowedIdBadge(worker) ? (
                                <StatusBadge tone="warning">
                                  {formatSalaryAdvanceBorrowedIdBadge(worker)}
                                </StatusBadge>
                              ) : null}
                              {worker.is_recent_off_eligible ? (
                                <StatusBadge tone="warning">
                                  Đã nghỉ ≤ 31 ngày
                                </StatusBadge>
                              ) : null}
                              {worker.ineligible_reason_code ===
                                "WEEKLY_PAYROLL_WORKER" ||
                              worker.payroll_mode === "WEEKLY_PAYROLL" ? (
                                <StatusBadge
                                  tone="warning"
                                  dataTestId={`salary-advance-worker-weekly-badge-${worker.worker_entry_id}`}
                                >
                                  Lương tuần
                                </StatusBadge>
                              ) : null}
                              <StatusBadge
                                tone={eligibility.isEligible ? "success" : "danger"}
                              >
                                {eligibility.isEligible
                                  ? "Đủ ĐK"
                                  : eligibility.reasonCodes.includes(
                                        "WEEKLY_PAYROLL_WORKER"
                                      )
                                    ? "Không thể ứng"
                                    : "Không đủ ĐK"}
                              </StatusBadge>
                            </div>
                          </div>
                          <div
                            className={`mt-0.5 text-xs leading-snug ${
                              eligibility.isEligible
                                ? "text-[var(--color-text-secondary)]"
                                : "text-[var(--color-danger)]"
                            }`}
                          >
                            Ngày công đầu: {formatVnDate(worker.first_work_date)}
                            {worker.is_recent_off_eligible && worker.off_leave_date
                              ? ` · Nghỉ việc: ${formatVnDate(worker.off_leave_date)}${typeof worker.off_days_since_leave === "number" ? ` (${Math.max(0, worker.off_days_since_leave)} ngày)` : ""}`
                              : ""}{" "}
                            ·{" "}
                            {eligibility.isEligible
                              ? `${worker.has_portrait ? "Đã có ảnh hồ sơ" : "Chưa có ảnh hồ sơ"} · ${worker.bank_transfer_eligible ? (worker.is_borrowed_id && !worker.bank_account?.is_self_owned ? "Cho phép CK (Mượn CCCD)" : "Có TK chính chủ") : "Chưa đủ TK chính chủ"}`
                              : `[Không đủ ĐK: ${eligibility.reasonLabels.join("; ") || eligibility.statusLabel}]`}
                          </div>
                        </li>
                      );
                    })
                  )}
                </ul>
                {workersHasMore ? (
                  <div className="border-t border-[var(--color-border)] px-3 py-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      data-testid="salary-advance-load-more-workers-btn"
                      loading={workersLoadingMore}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() =>
                        void loadProjectWorkers(
                          createProjectId,
                          workerSearchInput,
                          {
                            cursor: workersNextCursor,
                            append: true,
                          }
                        )
                      }
                    >
                      Tải thêm người lao động
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {selectedCreateWorker ? (
            <div className="flex flex-col gap-3">
              {formatSalaryAdvanceBorrowedIdReminder(selectedCreateWorker) ? (
                <div data-testid="salary-advance-create-borrowed-id-banner">
                  <StatusBanner tone="warning" title="Hồ sơ mượn CCCD">
                    {formatSalaryAdvanceBorrowedIdReminder(selectedCreateWorker)}
                  </StatusBanner>
                </div>
              ) : null}
              <div
                className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3 text-sm"
                data-testid="salary-advance-create-worker-work-info"
              >
                <div>
                  <div className="text-xs text-[var(--color-text-secondary)]">
                    Ngày đầu tiên làm việc
                  </div>
                  <div
                    className="font-medium text-[var(--color-text-primary)]"
                    data-testid="salary-advance-create-worker-first-work-date"
                  >
                    {formatWorkDateVi(selectedCreateWorker.first_work_date)}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-[var(--color-text-secondary)]">
                    Người tuyển dụng
                  </div>
                  <div
                    className="font-medium text-[var(--color-text-primary)]"
                    data-testid="salary-advance-create-worker-recruiter"
                  >
                    {formatWorkerRecruiterLabel({
                      recruiterDisplayName:
                        selectedCreateWorker.recruiter_display_name,
                      recruiterCode: selectedCreateWorker.recruiter_code,
                      providerType: selectedCreateWorker.provider_type,
                    })}
                  </div>
                </div>
              </div>

              <div
                className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3 text-sm"
                data-testid="salary-advance-create-worker-30d-summary"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-secondary)]">
                      Tóm tắt ứng lương 30 ngày gần nhất (Đã duyệt &amp; đối
                      chiếu nhận tiền)
                    </div>
                    {selectedCreateWorker30dSummary?.window_from_date &&
                    selectedCreateWorker30dSummary?.window_to_date ? (
                      <div className="mt-0.5 text-xs text-[var(--color-text-secondary)]">
                        Khoảng ngày:{" "}
                        <strong>
                          {formatWorkDateVi(
                            selectedCreateWorker30dSummary.window_from_date
                          )}
                        </strong>{" "}
                        –{" "}
                        <strong>
                          {formatWorkDateVi(
                            selectedCreateWorker30dSummary.window_to_date
                          )}
                        </strong>
                      </div>
                    ) : null}
                  </div>

                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleOpenCreateWorkerHistoryDialog}
                    data-testid="salary-advance-create-open-worker-history-btn"
                  >
                    Xem lịch sử ứng lương
                  </Button>
                </div>

                <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
                  <div>
                    <div className="text-xs text-[var(--color-text-secondary)]">
                      Số lần đã ứng trong 30 ngày gần nhất
                    </div>
                    <div
                      className="text-base font-bold text-[var(--color-text-primary)]"
                      data-testid="salary-advance-create-worker-30d-count"
                    >
                      {selectedCreateWorker30dSummary?.total_count ?? 0} lần
                    </div>
                  </div>

                  <div>
                    <div className="text-xs text-[var(--color-text-secondary)]">
                      Tổng số tiền đã ứng trong 30 ngày gần nhất
                    </div>
                    <div
                      className="text-base font-bold text-[var(--color-primary)]"
                      data-testid="salary-advance-create-worker-30d-amount"
                    >
                      {formatVndAmount(
                        selectedCreateWorker30dSummary?.total_amount_vnd ?? "0"
                      )}
                    </div>
                  </div>
                </div>

                <p className="mt-2 text-xs text-[var(--color-text-secondary)]">
                  {SALARY_ADVANCE_30D_SUMMARY_RULE_NOTICE}
                </p>
              </div>
            </div>
          ) : null}

          {selectedCreateWorker &&
          selectedCreateWorkerEligibility &&
          !selectedCreateWorkerEligibility.isEligible ? (
            <div data-testid="salary-advance-worker-eligibility-banner">
              <StatusBanner
                tone={
                  selectedCreateWorkerEligibility.reasonCodes.includes(
                    "WEEKLY_PAYROLL_WORKER"
                  )
                    ? "warning"
                    : "error"
                }
                title={
                  selectedCreateWorkerEligibility.reasonCodes.includes(
                    "WEEKLY_PAYROLL_WORKER"
                  )
                    ? "Không thể ứng lương — NLĐ đang hưởng Lương tuần"
                    : selectedCreateWorkerEligibility.statusLabel
                }
              >
                <div className="space-y-2">
                  <ul className="list-disc pl-4 text-xs">
                    {selectedCreateWorkerEligibility.reasonLabels.map(
                      (reason) => (
                        <li key={reason}>{reason}</li>
                      )
                    )}
                  </ul>
                  {canSwitchPayrollMode &&
                  selectedCreateWorkerEligibility.reasonCodes.includes(
                    "WEEKLY_PAYROLL_WORKER"
                  ) ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="salary-advance-create-switch-mode-btn"
                      onClick={() =>
                        setModeSwitchWorker({
                          workerEntryId: selectedCreateWorker.worker_entry_id,
                          displayName: selectedCreateWorker.display_name,
                        })
                      }
                    >
                      <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Chuyển chế độ lương (Tuần ↔ Tháng)</span>
                    </Button>
                  ) : null}
                </div>
              </StatusBanner>
            </div>
          ) : null}

          <div
            className="flex flex-col gap-1.5"
            data-testid="salary-advance-create-payment-method"
          >
            <span className="text-xs font-medium text-[var(--color-text-secondary)]">
              Phương thức nhận tiền (*)
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-sm transition-colors ${
                  createPaymentMethod === "CASH"
                    ? "border-[var(--color-primary)] bg-[var(--color-surface-subtle)]"
                    : "border-[var(--color-border)] bg-[var(--color-surface)]"
                }`}
              >
                <input
                  type="radio"
                  name="salary-advance-payment-method"
                  value="CASH"
                  checked={createPaymentMethod === "CASH"}
                  onChange={() => setCreatePaymentMethod("CASH")}
                  disabled={createSubmitting}
                  data-testid="salary-advance-payment-method-cash"
                  className="mt-0.5"
                />
                <div className="flex flex-col">
                  <span className="font-semibold text-[var(--color-text-primary)]">
                    Tiền mặt
                  </span>
                  <span className="text-xs text-[var(--color-text-secondary)]">
                    QLDA tải ảnh NLĐ nhận tiền mặt, Kế toán đối chiếu chân dung
                    hồ sơ
                  </span>
                </div>
              </label>

              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-sm transition-colors ${
                  createPaymentMethod === "BANK_TRANSFER"
                    ? "border-[var(--color-primary)] bg-[var(--color-surface-subtle)]"
                    : "border-[var(--color-border)] bg-[var(--color-surface)]"
                }`}
              >
                <input
                  type="radio"
                  name="salary-advance-payment-method"
                  value="BANK_TRANSFER"
                  checked={createPaymentMethod === "BANK_TRANSFER"}
                  onChange={() => setCreatePaymentMethod("BANK_TRANSFER")}
                  disabled={createSubmitting}
                  data-testid="salary-advance-payment-method-bank-transfer"
                  className="mt-0.5"
                />
                <div className="flex flex-col">
                  <span className="font-semibold text-[var(--color-text-primary)]">
                    Chuyển khoản
                  </span>
                  <span className="text-xs text-[var(--color-text-secondary)]">
                    Chuyển vào tài khoản ngân hàng chính chủ của NLĐ và đối
                    chiếu chứng từ (Bill)
                  </span>
                </div>
              </label>
            </div>

            {createPaymentMethod === "CASH" && selectedCreateWorker ? (
              !selectedCreateWorker.has_portrait ? (
                <div
                  className="mt-1 rounded-lg border border-amber-300/80 bg-amber-50/60 dark:bg-amber-950/20 p-3 text-xs space-y-2"
                  data-testid="salary-advance-create-missing-portrait-box"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--color-text-primary)]">
                      NLĐ chưa có ảnh chân dung hồ sơ
                    </span>
                    <StatusBadge tone="warning">
                      Cần bổ sung để đối chiếu
                    </StatusBadge>
                  </div>
                  <p className="text-[var(--color-text-secondary)] leading-relaxed">
                    Ứng lương tiền mặt cần ảnh chân dung chuẩn trong hồ sơ của{" "}
                    <strong className="text-[var(--color-text-primary)]">
                      {selectedCreateWorker.display_name}
                    </strong>{" "}
                    để Kế toán đối chiếu. Bạn có thể tải nhanh ngay tại đây hoặc bổ sung sau khi tạo đơn.
                  </p>
                  {quickPortraitError ? (
                    <StatusBanner tone="error">{quickPortraitError}</StatusBanner>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={quickPortraitInputRef}
                      type="file"
                      accept="image/jpeg,image/png"
                      className="hidden"
                      data-testid="salary-advance-create-upload-portrait-input"
                      disabled={quickPortraitUploading || createSubmitting}
                      onChange={(event) => {
                        const picked = event.target.files?.[0] ?? null;
                        void handleQuickCreateWorkerPortraitUpload(picked);
                      }}
                    />
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      loading={quickPortraitUploading}
                      disabled={quickPortraitUploading || createSubmitting}
                      data-testid="salary-advance-create-upload-portrait-btn"
                      onClick={() => quickPortraitInputRef.current?.click()}
                    >
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      {quickPortraitUploading
                        ? "Đang tải ảnh chân dung..."
                        : "Tải ảnh chân dung NLĐ ngay"}
                    </Button>
                    <span className="text-[11px] text-[var(--color-text-secondary)]">
                      JPEG / PNG · tối đa 10 MB
                    </span>
                  </div>
                </div>
              ) : (
                <div
                  className="mt-1 flex items-center gap-2 rounded-lg border border-emerald-200/80 bg-emerald-50/50 dark:bg-emerald-950/15 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200"
                  data-testid="salary-advance-create-has-portrait-badge"
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    Hồ sơ NLĐ đã có ảnh chân dung chuẩn — sẵn sàng đối chiếu ứng lương tiền mặt.
                  </span>
                </div>
              )
            ) : null}

            {createPaymentMethod === "BANK_TRANSFER" &&
            selectedCreateWorker &&
            selectedCreateWorkerBankEligibility ? (
              <div
                className="mt-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3 text-xs space-y-2.5"
                data-testid="salary-advance-worker-bank-info"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--color-text-primary)]">
                    Tài khoản ngân hàng trong hồ sơ NLĐ
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge
                      tone={selectedCreateWorkerBankEligibility.tone}
                    >
                      {selectedCreateWorkerBankEligibility.statusLabel}
                    </StatusBadge>
                    <Button
                      type="button"
                      variant={
                        selectedCreateWorkerBankEligibility.canUseBankTransfer
                          ? "ghost"
                          : "secondary"
                      }
                      size="sm"
                      disabled={
                        createSubmitting || quickBankSaving || quickQrUploading
                      }
                      onClick={handleToggleQuickBankPanel}
                      data-testid="salary-advance-create-toggle-quick-bank-btn"
                    >
                      {quickBankOpen
                        ? "Đóng cập nhật nhanh"
                        : "Cập nhật nhanh STK / Mã QR"}
                    </Button>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[var(--color-text-secondary)]">
                  <div>
                    Ngân hàng:{" "}
                    <strong className="text-[var(--color-text-primary)]">
                      {selectedCreateWorkerBankEligibility.institutionName ??
                        "Chưa cập nhật"}
                    </strong>
                  </div>
                  <div>
                    Số TK:{" "}
                    <strong className="font-mono text-[var(--color-text-primary)]">
                      {selectedCreateWorkerBankEligibility.accountNumber ??
                        "Chưa cập nhật"}
                    </strong>
                  </div>
                  <div>
                    Chủ TK:{" "}
                    <strong className="text-[var(--color-text-primary)]">
                      {selectedCreateWorkerBankEligibility.accountHolderName ??
                        "Chưa cập nhật"}
                    </strong>
                  </div>
                </div>
                {!selectedCreateWorkerBankEligibility.canUseBankTransfer &&
                selectedCreateWorkerBankEligibility.blockingMessage ? (
                  <p className="text-[var(--color-danger)]">
                    {selectedCreateWorkerBankEligibility.blockingMessage}
                  </p>
                ) : null}

                {quickBankOpen ? (
                  <div
                    data-testid="salary-advance-create-quick-bank-panel"
                    className="rounded-lg border border-[var(--color-primary)]/30 bg-[var(--color-surface)] p-3 space-y-3"
                  >
                    <div className="text-xs font-semibold text-[var(--color-text-primary)]">
                      Cập nhật nhanh vào hồ sơ NLĐ ({selectedCreateWorker.display_name})
                    </div>

                    {/* Method 1: Quick Bank Account (STK) */}
                    <div className="space-y-2">
                      <div className="text-[11px] font-medium text-[var(--color-text-secondary)]">
                        Cách 1: Nhập số tài khoản ngân hàng chính chủ
                      </div>
                      {quickBankError ? (
                        <StatusBanner tone="error">{quickBankError}</StatusBanner>
                      ) : null}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div className="flex flex-col gap-1">
                          <label
                            htmlFor="salary-advance-quick-bank-select"
                            className="text-[11px] font-medium text-[var(--color-text-secondary)]"
                          >
                            Ngân hàng
                          </label>
                          {quickBankCatalog.length > 0 ? (
                            <select
                              id="salary-advance-quick-bank-select"
                              data-testid="salary-advance-quick-bank-select"
                              value={quickBankId}
                              disabled={quickBankSaving || quickQrUploading}
                              onChange={(event) => {
                                const val = event.target.value;
                                setQuickBankId(val);
                                if (val && val !== "__OTHER__") {
                                  const match = quickBankCatalog.find(
                                    (b) => b.bank_id === val
                                  );
                                  if (match) {
                                    setQuickBankCustomName(match.display_name);
                                  }
                                }
                              }}
                              className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-xs text-[var(--color-text-primary)]"
                            >
                              <option value="">
                                -- Chọn ngân hàng (hoặc nhập tay bên dưới) --
                              </option>
                              {quickBankCatalog.map((bank) => (
                                <option key={bank.bank_id} value={bank.bank_id}>
                                  {bank.display_name} ({bank.bank_id})
                                </option>
                              ))}
                              <option value="__OTHER__">
                                Ngân hàng / Ví khác (nhập tay)
                              </option>
                            </select>
                          ) : (
                            <input
                              id="salary-advance-quick-bank-select"
                              data-testid="salary-advance-quick-bank-name"
                              type="text"
                              value={quickBankCustomName}
                              disabled={quickBankSaving || quickQrUploading}
                              onChange={(event) =>
                                setQuickBankCustomName(event.target.value)
                              }
                              placeholder={
                                quickBankCatalogLoading
                                  ? "Đang tải danh sách ngân hàng..."
                                  : "VD: Vietcombank, MBBank, Techcombank..."
                              }
                              className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-xs text-[var(--color-text-primary)]"
                            />
                          )}
                        </div>

                        {quickBankCatalog.length > 0 &&
                        (!quickBankId || quickBankId === "__OTHER__") ? (
                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor="salary-advance-quick-bank-custom"
                              className="text-[11px] font-medium text-[var(--color-text-secondary)]"
                            >
                              Tên ngân hàng / Ví (nhập tay)
                            </label>
                            <input
                              id="salary-advance-quick-bank-custom"
                              data-testid="salary-advance-quick-bank-name"
                              type="text"
                              value={quickBankCustomName}
                              disabled={quickBankSaving || quickQrUploading}
                              onChange={(event) =>
                                setQuickBankCustomName(event.target.value)
                              }
                              placeholder="VD: Vietcombank, MBBank, ZaloPay..."
                              className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-xs text-[var(--color-text-primary)]"
                            />
                          </div>
                        ) : null}

                        <div className="flex flex-col gap-1">
                          <label
                            htmlFor="salary-advance-quick-bank-account"
                            className="text-[11px] font-medium text-[var(--color-text-secondary)]"
                          >
                            Số tài khoản (hỗ trợ chữ &amp; số)
                          </label>
                          <input
                            id="salary-advance-quick-bank-account"
                            data-testid="salary-advance-quick-bank-account"
                            type="text"
                            value={quickBankAccountNumber}
                            disabled={quickBankSaving || quickQrUploading}
                            onChange={(event) =>
                              setQuickBankAccountNumber(event.target.value)
                            }
                            placeholder="VD: 19031234567890 hoặc 99MM25362M..."
                            className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 font-mono text-xs text-[var(--color-text-primary)]"
                          />
                        </div>

                        <div className="flex flex-col gap-1">
                          <label
                            htmlFor="salary-advance-quick-bank-holder"
                            className="text-[11px] font-medium text-[var(--color-text-secondary)]"
                          >
                            Tên chủ tài khoản (chính chủ NLĐ)
                          </label>
                          <input
                            id="salary-advance-quick-bank-holder"
                            data-testid="salary-advance-quick-bank-holder"
                            type="text"
                            value={quickBankAccountHolder}
                            disabled={quickBankSaving || quickQrUploading}
                            onChange={(event) =>
                              setQuickBankAccountHolder(event.target.value)
                            }
                            placeholder="Trùng họ tên NLĐ"
                            className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-xs text-[var(--color-text-primary)]"
                          />
                        </div>
                      </div>
                      <div className="flex justify-end">
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          loading={quickBankSaving}
                          disabled={quickBankSaving || quickQrUploading}
                          onClick={() => void handleSaveQuickBankAccount()}
                          data-testid="salary-advance-create-save-bank-btn"
                        >
                          Lưu STK vào hồ sơ NLĐ
                        </Button>
                      </div>
                    </div>

                    {/* Method 2: Quick Bank QR Image Upload */}
                    <div className="border-t border-[var(--color-border)] pt-2.5 space-y-2">
                      <div className="text-[11px] font-medium text-[var(--color-text-secondary)]">
                        Cách 2: Tải ảnh mã QR nhận tiền (Ngân hàng / MoMo / ZaloPay)
                      </div>
                      {quickQrError ? (
                        <StatusBanner tone="error">{quickQrError}</StatusBanner>
                      ) : null}
                      <input
                        ref={quickQrInputRef}
                        type="file"
                        accept="image/jpeg,image/png"
                        className="sr-only"
                        data-testid="salary-advance-create-upload-qr-input"
                        disabled={quickQrUploading || quickBankSaving}
                        onChange={(event) => {
                          const chosen = event.target.files?.[0] ?? null;
                          void handleUploadQuickBankQr(chosen);
                        }}
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          loading={quickQrUploading}
                          disabled={quickQrUploading || quickBankSaving}
                          onClick={() => quickQrInputRef.current?.click()}
                          data-testid="salary-advance-create-upload-qr-btn"
                        >
                          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                          {quickQrUploading
                            ? "Đang tải ảnh mã QR..."
                            : "Tải ảnh mã QR nhận tiền"}
                        </Button>
                        <span className="text-[11px] text-[var(--color-text-secondary)]">
                          Chấp nhận JPEG/PNG (tối đa 10 MB). Có mã QR sẽ đủ điều
                          kiện tạo đơn chuyển khoản ngay.
                        </span>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="salary-advance-create-amount"
              className="text-xs font-medium text-[var(--color-text-secondary)]"
            >
              Số tiền đề nghị ứng (VNĐ, số nguyên dương) (*)
            </label>
            <input
              id="salary-advance-create-amount"
              data-testid="salary-advance-create-amount"
              type="text"
              inputMode="numeric"
              value={createAmountRaw}
              onChange={(event) => setCreateAmountRaw(event.target.value)}
              disabled={createSubmitting}
              placeholder="VD: 2000000"
              className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm text-[var(--color-text-primary)]"
            />
            {previewFormattedCreateAmount ? (
              <span className="text-xs text-[var(--color-text-secondary)]">
                Số tiền hiển thị:{" "}
                <strong>{previewFormattedCreateAmount}</strong>
              </span>
            ) : null}
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="salary-advance-create-content"
              className="text-xs font-medium text-[var(--color-text-secondary)]"
            >
              Nội dung / Ghi chú đề nghị ứng lương (không bắt buộc)
            </label>
            <textarea
              id="salary-advance-create-content"
              data-testid="salary-advance-create-content"
              rows={3}
              value={createInitialContent}
              onChange={(event) => setCreateInitialContent(event.target.value)}
              disabled={createSubmitting}
              placeholder="Ghi chú thêm nếu cần (không bắt buộc)..."
              className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-2.5 text-sm text-[var(--color-text-primary)]"
            />
          </div>

          <div className="mt-2 flex items-center justify-end gap-2 border-t border-[var(--color-border)] pt-3">
            <Button
              variant="ghost"
              onClick={() => {
                if (historyDialogTarget?.kind === "project_worker") {
                  resetHistoryDialogState();
                }
                setCreateDialogOpen(false);
              }}
              disabled={createSubmitting}
            >
              Hủy
            </Button>
            <Button
              variant="primary"
              loading={createSubmitting}
              disabled={
                createSubmitting ||
                selectedCreateProject?.has_active_accountant === false ||
                Boolean(
                  selectedCreateWorkerEligibility &&
                    !selectedCreateWorkerEligibility.isEligible
                ) ||
                Boolean(
                  createPaymentMethod === "BANK_TRANSFER" &&
                    selectedCreateWorkerBankEligibility &&
                    !selectedCreateWorkerBankEligibility.canUseBankTransfer
                )
              }
              onClick={() => void handleSubmitCreateRequest()}
              data-testid="salary-advance-submit-create-btn"
            >
              Gửi yêu cầu ứng lương
            </Button>
          </div>
        </div>
      </FormDialog>

      {/* Transition Action Dialog */}
      {(() => {
        const transitionRemainingSlots =
          transitionDialog?.action === "APPROVE"
            ? SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS
            : remainingEvidenceSlots;
        const transitionDisbursementUi = transitionDialog
          ? resolveTransitionDisbursementUiState({
              action: transitionDialog.action,
              paymentMethod: activeDetail?.request.payment_method,
              canDisburse: Boolean(context?.is_disbursing_accountant),
              confirmDisbursedChecked: transitionConfirmDisbursed,
              selectedFileCount: transitionReceiptItems.length,
              remainingEvidenceSlots: transitionRemainingSlots,
              defaultSubmitLabel: transitionDialog.submitLabel,
            })
          : null;
        const transitionReq = activeDetail?.request ?? null;
        const transitionPayMeta = transitionReq
          ? getPaymentMethodMeta(transitionReq.payment_method)
          : null;
        const transitionBankSnap =
          transitionReq?.payment_method === "BANK_TRANSFER"
            ? transitionReq.payment_destination_snapshot ?? null
            : null;

        return (
          <FormDialog
            open={Boolean(transitionDialog?.open)}
            onOpenChange={(nextOpen) => {
              if (!nextOpen && !transitionSubmitting) {
                closeTransitionDialog();
              }
            }}
            closeDisabled={transitionSubmitting}
            contentClassName={
              transitionDisbursementUi?.showDisbursementSection
                ? "sm:w-[min(36rem,calc(100vw-2rem))]"
                : undefined
            }
            dataTestId="salary-advance-transition-dialog"
            title={transitionDialog?.title ?? "Thực hiện thao tác"}
            description={transitionDialog?.description}
          >
            <div className="flex flex-col gap-3.5">
              {transitionError ? (
                <StatusBanner tone="error">{transitionError}</StatusBanner>
              ) : null}

              {/* Prominent disbursement context card to prevent disbursing wrong request */}
              {transitionReq ? (
                <div
                  data-testid="salary-advance-transition-summary"
                  className="rounded-xl border border-[var(--color-primary)]/30 bg-[var(--color-primary)]/5 p-3.5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-secondary)]">
                        Số tiền đợt chi
                      </p>
                      <p
                        data-testid="salary-advance-transition-amount"
                        className="mt-0.5 font-mono text-xl font-bold tabular-nums text-[var(--color-primary)]"
                      >
                        {formatVndAmount(transitionReq.requested_amount_vnd)}
                      </p>
                      <p className="mt-0.5 text-[11px] italic text-[var(--color-text-secondary)]">
                        Bằng chữ:{" "}
                        {formatVndAmountInWordsVi(
                          transitionReq.requested_amount_vnd
                        )}
                      </p>
                    </div>
                    {transitionPayMeta ? (
                      <StatusBadge tone={transitionPayMeta.tone}>
                        {transitionPayMeta.label}
                      </StatusBadge>
                    ) : null}
                  </div>

                  <div className="grid grid-cols-1 gap-2 border-t border-[var(--color-primary)]/15 pt-2.5 text-xs sm:grid-cols-2">
                    <div className="min-w-0">
                      <span className="block text-[11px] text-[var(--color-text-secondary)]">
                        Người đề nghị (QLDA)
                      </span>
                      <span
                        data-testid="salary-advance-transition-requester"
                        className="block truncate font-semibold text-[var(--color-text-primary)]"
                      >
                        {resolveSalaryAdvanceActorDisplayName(
                          transitionReq.created_by_display_name
                        )}
                      </span>
                    </div>
                    <div className="min-w-0">
                      <span className="block text-[11px] text-[var(--color-text-secondary)]">
                        Người lao động
                      </span>
                      <span className="block truncate font-medium text-[var(--color-text-primary)]">
                        {transitionReq.worker_display_name} (
                        {transitionReq.worker_employee_code})
                      </span>
                    </div>
                    <div className="min-w-0 sm:col-span-2">
                      <span className="block text-[11px] text-[var(--color-text-secondary)]">
                        Dự án
                      </span>
                      <span className="block truncate font-medium text-[var(--color-text-primary)]">
                        {transitionReq.project_display_name}
                      </span>
                    </div>
                    {transitionBankSnap &&
                    (transitionBankSnap.institution_name ||
                      transitionBankSnap.account_number) ? (
                      <div className="min-w-0 sm:col-span-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5">
                        <span className="block text-[11px] text-[var(--color-text-secondary)]">
                          Tài khoản nhận chuyển khoản
                        </span>
                        <span className="block font-medium text-[var(--color-text-primary)]">
                          {transitionBankSnap.institution_name ?? "—"} ·{" "}
                          <span className="font-mono font-semibold">
                            {transitionBankSnap.account_number ?? "—"}
                          </span>
                          {transitionBankSnap.account_holder_name
                            ? ` · ${transitionBankSnap.account_holder_name}`
                            : ""}
                        </span>
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="salary-advance-transition-message"
                  className="text-xs font-medium text-[var(--color-text-secondary)]"
                >
                  {transitionDialog?.messageLabel}
                </label>
                <textarea
                  id="salary-advance-transition-message"
                  data-testid="salary-advance-transition-message"
                  rows={3}
                  value={transitionMessageText}
                  onChange={(event) =>
                    setTransitionMessageText(event.target.value)
                  }
                  disabled={transitionSubmitting}
                  placeholder={transitionDialog?.messagePlaceholder}
                  className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-2.5 text-sm text-[var(--color-text-primary)]"
                />
              </div>

              {/* Disbursement confirmation checkbox + gated Bill CK / Phiếu chi upload */}
              {transitionDisbursementUi?.showDisbursementSection ? (
                <div
                  data-testid="salary-advance-transition-disbursement-section"
                  className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5 space-y-3"
                >
                  <label
                    htmlFor="salary-advance-transition-confirm-disbursed"
                    className="flex cursor-pointer items-start gap-2.5 select-none"
                  >
                    <input
                      id="salary-advance-transition-confirm-disbursed"
                      data-testid="salary-advance-transition-confirm-disbursed-checkbox"
                      type="checkbox"
                      checked={transitionConfirmDisbursed}
                      disabled={transitionSubmitting}
                      onChange={(event) =>
                        handleToggleTransitionConfirmDisbursed(
                          event.target.checked
                        )
                      }
                      className="mt-0.5 h-4 w-4 shrink-0 rounded border-[var(--color-border)] accent-[var(--color-primary)]"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-[var(--color-text-primary)]">
                        Xác nhận đã chi tiền
                      </span>
                      <span className="block text-xs text-[var(--color-text-secondary)]">
                        {transitionDialog?.action === "APPROVE"
                          ? "Tick nếu đã chuyển khoản / chi tiền mặt ngay lúc duyệt để mở nút tải lên Bill CK hoặc Phiếu chi."
                          : "Tick sau khi đã đối chiếu đúng số tiền & người đề nghị để mở nút tải lên Bill CK hoặc Phiếu chi."}
                      </span>
                    </span>
                  </label>

                  <div
                    className={`rounded-lg border border-dashed p-3 space-y-2 transition-colors ${
                      transitionDisbursementUi.uploadButtonEnabled
                        ? "border-[var(--color-primary)]/45 bg-[var(--color-surface)]"
                        : "border-[var(--color-border)] bg-[var(--color-surface)]/50 opacity-75"
                    }`}
                    data-testid="salary-advance-transition-receipt-upload-box"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--color-text-primary)]">
                        {transitionDisbursementUi.uploadSectionLabel}
                      </span>
                      {transitionReceiptItems.length > 0 ? (
                        <StatusBadge tone="info">
                          {transitionReceiptItems.length} tệp đã chọn
                        </StatusBadge>
                      ) : null}
                    </div>

                    <input
                      ref={transitionReceiptInputRef}
                      type="file"
                      multiple
                      accept="image/jpeg,image/png"
                      className="sr-only"
                      data-testid="salary-advance-transition-receipt-input"
                      disabled={
                        !transitionDisbursementUi.uploadButtonEnabled ||
                        transitionSubmitting
                      }
                      onChange={handleTransitionReceiptSelection}
                    />

                    <div className="flex flex-wrap items-center gap-2.5">
                      <Button
                        type="button"
                        variant={
                          transitionDisbursementUi.uploadButtonEnabled
                            ? "secondary"
                            : "outline"
                        }
                        size="sm"
                        disabled={
                          !transitionDisbursementUi.uploadButtonEnabled ||
                          transitionSubmitting
                        }
                        data-testid="salary-advance-transition-receipt-upload-btn"
                        onClick={() =>
                          transitionReceiptInputRef.current?.click()
                        }
                      >
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        {transitionDisbursementUi.uploadButtonLabel}
                      </Button>
                      <span className="text-[11px] text-[var(--color-text-secondary)]">
                        {transitionDisbursementUi.uploadHelperText}
                      </span>
                    </div>

                    {transitionReceiptItems.length > 0 ? (
                      <ul
                        data-testid="salary-advance-transition-receipt-list"
                        className="mt-2 flex flex-col gap-1.5"
                      >
                        {transitionReceiptItems.map((item, idx) => (
                          <li
                            key={`${item.file.name}-${item.file.size}-${idx}`}
                            className="flex items-center justify-between gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2.5 py-1.5 text-xs"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setLightboxImage({
                                    src: item.previewUrl,
                                    alt: item.file.name,
                                    title: `Xem trước chứng từ · ${item.file.name}`,
                                    subtitle: transitionReq
                                      ? `${formatVndAmount(transitionReq.requested_amount_vnd)} · ${transitionReq.worker_display_name}`
                                      : undefined,
                                  })
                                }
                                title="Bấm để phóng to ảnh"
                                className="shrink-0 overflow-hidden rounded border border-[var(--color-border)] bg-[var(--color-surface)] cursor-zoom-in"
                              >
                                <img
                                  src={item.previewUrl}
                                  alt={item.file.name}
                                  className="h-9 w-9 object-cover"
                                />
                              </button>
                              <div className="min-w-0">
                                <p className="truncate font-medium text-[var(--color-text-primary)]">
                                  {item.file.name}
                                </p>
                                <p className="text-[11px] text-[var(--color-text-secondary)]">
                                  {formatFileSizeBytes(item.file.size)}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={transitionSubmitting}
                              onClick={() =>
                                handleRemoveTransitionReceiptItem(idx)
                              }
                              aria-label={`Bỏ ảnh ${item.file.name}`}
                              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--color-text-secondary)] hover:bg-rose-500/10 hover:text-rose-600 disabled:opacity-50"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <div className="mt-1 flex items-center justify-end gap-2 border-t border-[var(--color-border)] pt-3">
                <Button
                  variant="ghost"
                  onClick={closeTransitionDialog}
                  disabled={transitionSubmitting}
                >
                  Hủy
                </Button>
                <Button
                  variant={transitionDialog?.submitVariant ?? "primary"}
                  loading={transitionSubmitting}
                  disabled={
                    transitionSubmitting ||
                    Boolean(transitionDisbursementUi?.submitBlockedByCheckbox)
                  }
                  onClick={() => void handleSubmitTransitionAction()}
                  data-testid="salary-advance-confirm-transition-btn"
                >
                  {transitionReceiptUploadProgress
                    ? `Đang tải chứng từ ${transitionReceiptUploadProgress.current}/${transitionReceiptUploadProgress.total}…`
                    : (transitionDisbursementUi?.submitLabel ??
                      transitionDialog?.submitLabel ??
                      "Xác nhận")}
                </Button>
              </div>
            </div>
          </FormDialog>
        );
      })()}

      {/* Worker Salary Advance History Dialog (PM / Accountant / Supervisory) */}
      <FormDialog
        open={historyDialogOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setHistoryDialogOpen(false);
          }
        }}
        contentClassName="sm:w-[min(56rem,calc(100vw-2rem))]"
        title={
          historyDialogTarget
            ? `Lịch sử ứng lương — ${historyDialogTarget.workerDisplayName} (${historyDialogTarget.workerEmployeeCode})`
            : activeDetail
              ? `Lịch sử ứng lương — ${activeDetail.request.worker_display_name} (${activeDetail.request.worker_employee_code})`
              : "Lịch sử ứng lương của người lao động"
        }
        description="Danh sách các lần đã được Kế toán chấp thuận ứng lương trong phạm vi dự án được phân quyền."
      >
        <div
          className="flex flex-col gap-4"
          data-testid="salary-advance-worker-history-dialog"
        >
          {/* Period Filter Controls */}
          <div className="flex flex-col gap-2.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3">
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { mode: "THIS_MONTH", label: "Tháng này" },
                  { mode: "LAST_30_DAYS", label: "30 ngày gần nhất" },
                  { mode: "MONTH", label: "Chọn tháng" },
                  { mode: "ALL", label: "Toàn bộ" },
                  { mode: "CUSTOM_RANGE", label: "Tùy chỉnh khoảng ngày" },
                ] as const
              ).map((opt) => {
                const isSelected = historyPeriodMode === opt.mode;
                return (
                  <button
                    key={opt.mode}
                    type="button"
                    data-testid={`salary-advance-history-mode-${opt.mode}`}
                    onClick={() => {
                      setHistoryError(null);
                      setHistoryPeriodMode(opt.mode);
                    }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                      isSelected
                        ? "border-[var(--color-primary-border)] bg-[var(--color-primary-bg)] text-[var(--color-primary)]"
                        : "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {historyPeriodMode === "MONTH" ? (
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="salary-advance-history-month-input"
                  className="text-xs font-medium text-[var(--color-text-secondary)]"
                >
                  Tháng cần xem:
                </label>
                <input
                  id="salary-advance-history-month-input"
                  data-testid="salary-advance-history-month-input"
                  type="month"
                  value={historyMonth}
                  onChange={(event) => {
                    setHistoryError(null);
                    setHistoryMonth(event.target.value);
                  }}
                  className="h-8 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-xs text-[var(--color-text-primary)]"
                />
              </div>
            ) : null}

            {historyPeriodMode === "CUSTOM_RANGE" ? (
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="salary-advance-history-from-date"
                    className="text-xs font-medium text-[var(--color-text-secondary)]"
                  >
                    Từ ngày
                  </label>
                  <VnDateField
                    id="salary-advance-history-from-date"
                    data-testid="salary-advance-history-from-date"
                    value={historyFromDateInput}
                    onChange={(iso) => setHistoryFromDateInput(iso)}
                    className="h-8 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-xs text-[var(--color-text-primary)]"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="salary-advance-history-to-date"
                    className="text-xs font-medium text-[var(--color-text-secondary)]"
                  >
                    Đến ngày
                  </label>
                  <VnDateField
                    id="salary-advance-history-to-date"
                    data-testid="salary-advance-history-to-date"
                    value={historyToDateInput}
                    onChange={(iso) => setHistoryToDateInput(iso)}
                    className="h-8 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-xs text-[var(--color-text-primary)]"
                  />
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  data-testid="salary-advance-history-apply-range-btn"
                  onClick={() => {
                    const fromTrimmed = historyFromDateInput.trim();
                    const toTrimmed = historyToDateInput.trim();
                    if (
                      !/^\d{4}-\d{2}-\d{2}$/.test(fromTrimmed) ||
                      !/^\d{4}-\d{2}-\d{2}$/.test(toTrimmed)
                    ) {
                      setHistoryError(
                        "Vui lòng chọn đầy đủ từ ngày và đến ngày hợp lệ."
                      );
                      return;
                    }
                    if (fromTrimmed > toTrimmed) {
                      setHistoryError(
                        "Ngày bắt đầu không được lớn hơn ngày kết thúc."
                      );
                      return;
                    }
                    setHistoryError(null);
                    if (
                      fromTrimmed === appliedHistoryFromDate &&
                      toTrimmed === appliedHistoryToDate &&
                      historyDialogTarget
                    ) {
                      void loadWorkerHistory(
                        historyDialogTarget,
                        "CUSTOM_RANGE",
                        {
                          month: historyMonth,
                          fromDate: fromTrimmed,
                          toDate: toTrimmed,
                        }
                      );
                    } else {
                      setAppliedHistoryFromDate(fromTrimmed);
                      setAppliedHistoryToDate(toTrimmed);
                    }
                  }}
                >
                  Áp dụng khoảng ngày
                </Button>
              </div>
            ) : null}
          </div>

          {/* Totals Summary for Active Filter */}
          <div
            className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-sm"
            data-testid="salary-advance-worker-history-totals"
          >
            <div>
              <div className="text-xs text-[var(--color-text-secondary)]">
                Tổng số lần đã ứng (theo bộ lọc)
              </div>
              <div
                className="text-base font-bold text-[var(--color-text-primary)]"
                data-testid="salary-advance-worker-history-total-count"
              >
                {historyData ? `${historyData.total_count} lần` : "0 lần"}
              </div>
            </div>

            <div>
              <div className="text-xs text-[var(--color-text-secondary)]">
                Tổng số tiền đã ứng (theo bộ lọc)
              </div>
              <div
                className="text-base font-bold text-[var(--color-primary)]"
                data-testid="salary-advance-worker-history-total-amount"
              >
                {formatVndAmount(historyData?.total_amount_vnd ?? "0")}
              </div>
            </div>
          </div>

          <div
            className="flex flex-wrap items-center justify-between gap-2"
            data-testid="salary-advance-history-view-toggle"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="salary-advance-history-view-table"
                onClick={() => setHistoryViewMode("TABLE")}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  historyViewMode === "TABLE"
                    ? "border-[var(--color-primary-border)] bg-[var(--color-primary-bg)] text-[var(--color-primary)]"
                    : "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)]"
                }`}
              >
                Bảng chi tiết
              </button>
              <button
                type="button"
                data-testid="salary-advance-history-view-photo-grid"
                onClick={() => setHistoryViewMode("PHOTO_GRID")}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  historyViewMode === "PHOTO_GRID"
                    ? "border-[var(--color-primary-border)] bg-[var(--color-primary-bg)] text-[var(--color-primary)]"
                    : "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)]"
                }`}
              >
                Lưới so sánh ảnh ({historyItems.filter((item) => Boolean(buildSalaryAdvanceHistoryEvidencePreviewUrl(item))).length})
              </button>
            </div>
          </div>

          {historyError ? (
            <StatusBanner tone="error">{historyError}</StatusBanner>
          ) : null}

          {historyLoading ? (
            <div className="p-4 text-sm text-[var(--color-text-secondary)]">
              Đang tải lịch sử ứng lương của người lao động...
            </div>
          ) : historyItems.length === 0 ? (
            <div
              className="rounded-lg border border-dashed border-[var(--color-border)] p-6 text-center text-sm text-[var(--color-text-secondary)]"
              data-testid="salary-advance-worker-history-empty"
            >
              Chưa có lần ứng lương nào được chấp thuận trong khoảng thời gian đã
              chọn.
            </div>
          ) : (
            <>
              {historyViewMode === "PHOTO_GRID" ? (
                <div
                  className="grid grid-cols-1 gap-3 sm:grid-cols-2"
                  data-testid="salary-advance-history-photo-grid"
                >
                  {historyDialogTarget?.kind === "request" &&
                  comparisonModel?.workerPortrait ? (
                    <div className="flex flex-col rounded-xl border-2 border-[var(--color-primary)]/40 bg-[var(--color-surface-subtle)] p-3">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-[var(--color-primary)]">
                          Ảnh chân dung hồ sơ gốc (Chuẩn)
                        </span>
                        <StatusBadge tone="info">
                          Hồ sơ v{comparisonModel.workerPortrait.version}
                        </StatusBadge>
                      </div>
                      <div className="mt-2 flex min-h-[200px] items-center justify-center overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setLightboxImage({
                              src: comparisonModel.workerPortrait!.previewUrl,
                              alt: "Ảnh chân dung hồ sơ gốc NLĐ",
                              title: `Ảnh chân dung hồ sơ gốc · ${comparisonModel.workerDisplayName}`,
                              subtitle: `Hồ sơ v${comparisonModel.workerPortrait!.version}`,
                            })
                          }
                          title="Bấm để phóng to xem rõ"
                          className="group relative cursor-zoom-in rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                        >
                          <img
                            src={comparisonModel.workerPortrait.previewUrl}
                            alt="Ảnh chân dung hồ sơ gốc NLĐ"
                            className="max-h-[260px] w-auto rounded object-contain"
                          />
                          <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-85 group-hover:opacity-100">
                            Phóng to
                          </span>
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {historyItems.map((item) => {
                    const previewUrl =
                      buildSalaryAdvanceHistoryEvidencePreviewUrl(item);
                    const payMeta = getPaymentMethodMeta(item.payment_method);
                    return (
                      <div
                        key={item.request_id}
                        data-testid={`salary-advance-history-photo-card-${item.request_id}`}
                        className="flex flex-col rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
                          <span className="font-semibold text-[var(--color-text-primary)]">
                            {formatWorkDateVi(item.effective_date)}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <StatusBadge tone={payMeta.tone}>
                              {payMeta.shortLabel}
                            </StatusBadge>
                            <span className="font-semibold text-[var(--color-primary)]">
                              {formatVndAmount(item.requested_amount_vnd)}
                            </span>
                          </div>
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--color-text-secondary)]">
                          {item.project_display_name}
                          {item.evidence_reviewed_by_display_name
                            ? ` · ĐC: ${resolveSalaryAdvanceActorDisplayName(
                                item.evidence_reviewed_by_display_name
                              )}`
                            : ""}
                        </div>
                        <div className="mt-2 flex min-h-[200px] items-center justify-center overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5">
                          {previewUrl ? (
                            <button
                              type="button"
                              onClick={() =>
                                setLightboxImage({
                                  src: previewUrl,
                                  alt: `Ảnh ứng lương ngày ${formatWorkDateVi(item.effective_date)}`,
                                  title: `Ảnh ứng lương ngày ${formatWorkDateVi(item.effective_date)}`,
                                  subtitle: `${item.project_display_name} · ${formatVndAmount(item.requested_amount_vnd)}`,
                                })
                              }
                              title="Bấm để phóng to xem rõ"
                              className="group relative cursor-zoom-in rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                            >
                              <img
                                src={previewUrl}
                                alt={`Ảnh ứng lương ngày ${formatWorkDateVi(item.effective_date)}`}
                                className="max-h-[260px] w-auto rounded object-contain"
                                loading="lazy"
                              />
                              <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-85 group-hover:opacity-100">
                                Phóng to
                              </span>
                            </button>
                          ) : (
                            <span className="text-xs text-[var(--color-text-secondary)]">
                              Chưa có ảnh chứng từ
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <DataTableContainer>
                  <table
                    className="w-full text-left border-collapse r22-card-table"
                    data-testid="salary-advance-worker-history-table"
                  >
                    <thead>
                      <tr className="border-b border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-xs font-semibold text-[var(--color-text-secondary)]">
                        <th className="py-2 px-3">Ngày duyệt ứng</th>
                        <th className="py-2 px-3">Ảnh chứng từ</th>
                        <th className="py-2 px-3">Số tiền ứng</th>
                        <th className="py-2 px-3">Hình thức</th>
                        <th className="py-2 px-3">Dự án</th>
                        <th className="py-2 px-3">Trạng thái / Ghi chú</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border)] text-xs">
                      {historyItems.map((item) => {
                        const payMeta = getPaymentMethodMeta(item.payment_method);
                        const reqMeta = getRequestStateMeta(item.request_state);
                        const evMeta = getEvidenceReviewStateMeta(
                          item.evidence_review_state
                        );
                        const previewUrl =
                          buildSalaryAdvanceHistoryEvidencePreviewUrl(item);
                        return (
                          <tr
                            key={item.request_id}
                            data-testid={`salary-advance-history-row-${item.request_id}`}
                          >
                            <td className="py-2.5 px-3 align-top whitespace-nowrap">
                              <div className="font-semibold text-[var(--color-text-primary)]">
                                Ngày duyệt:{" "}
                                {formatWorkDateVi(item.effective_date)}
                              </div>
                              {item.decided_at ? (
                                <div className="text-[11px] text-[var(--color-text-secondary)]">
                                  Giờ duyệt:{" "}
                                  {formatDateTimeVi(item.decided_at)}
                                </div>
                              ) : null}
                              {item.evidence_reviewed_at ? (
                                <div className="text-[11px] text-[var(--color-text-secondary)]">
                                  Đối chiếu:{" "}
                                  {formatDateTimeVi(item.evidence_reviewed_at)}
                                </div>
                              ) : null}
                              <div className="text-[11px] text-[var(--color-text-secondary)]">
                                Tạo yêu cầu: {formatDateTimeVi(item.created_at)}
                              </div>
                            </td>

                            <td className="py-2.5 px-3 align-top">
                              {previewUrl ? (
                                <button
                                  type="button"
                                  onClick={() => setHistoryViewMode("PHOTO_GRID")}
                                  title="Bấm để mở lưới so sánh ảnh"
                                  className="group overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] hover:border-[var(--color-primary)]"
                                >
                                  <img
                                    src={previewUrl}
                                    alt={`Ảnh ứng lương ngày ${formatWorkDateVi(item.effective_date)}`}
                                    className="h-12 w-12 object-cover"
                                    loading="lazy"
                                  />
                                </button>
                              ) : (
                                <span className="text-[11px] text-[var(--color-text-secondary)]">
                                  —
                                </span>
                              )}
                            </td>

                            <td className="py-2.5 px-3 align-top font-semibold text-[var(--color-primary)] whitespace-nowrap">
                              {formatVndAmount(item.requested_amount_vnd)}
                            </td>

                            <td className="py-2.5 px-3 align-top whitespace-nowrap">
                              <StatusBadge tone={payMeta.tone}>
                                {payMeta.shortLabel}
                              </StatusBadge>
                            </td>

                            <td className="py-2.5 px-3 align-top">
                              <div className="font-medium text-[var(--color-text-primary)]">
                                {item.project_display_name}
                              </div>
                            </td>

                            <td className="py-2.5 px-3 align-top">
                              <div className="flex flex-wrap items-center gap-1">
                                <StatusBadge tone={reqMeta.tone}>
                                  {reqMeta.shortLabel}
                                </StatusBadge>
                                <StatusBadge tone={evMeta.tone}>
                                  {evMeta.shortLabel}
                                </StatusBadge>
                              </div>
                              {item.initial_content ? (
                                <div className="mt-1 text-[var(--color-text-secondary)] line-clamp-2">
                                  {item.initial_content}
                                </div>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </DataTableContainer>
              )}

              {historyHasMore ? (
                <div>
                  <CursorLoadMore
                    hasMore={historyHasMore}
                    loading={historyLoadingMore}
                    onLoadMore={() => {
                      if (!historyDialogTarget) return;
                      void loadWorkerHistory(
                        historyDialogTarget,
                        historyPeriodMode,
                        {
                          month: historyMonth,
                          fromDate: appliedHistoryFromDate,
                          toDate: appliedHistoryToDate,
                          cursor: historyNextCursor,
                          append: true,
                        }
                      );
                    }}
                    label="Tải thêm lịch sử ứng lương"
                  />
                </div>
              ) : null}
            </>
          )}

          <div className="flex justify-end border-t border-[var(--color-border)] pt-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setHistoryDialogOpen(false)}
              data-testid="salary-advance-close-worker-history-btn"
            >
              Đóng
            </Button>
          </div>
        </div>
      </FormDialog>

      {/* Export Excel Filter Dialog */}
      <FormDialog
        open={exportDialogOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !exportingExcel) {
            setExportDialogOpen(false);
          }
        }}
        closeDisabled={exportingExcel}
        title="Xuất Excel danh sách ứng lương"
        description={`Phạm vi đang chọn: ${currentTabConfig?.label ?? "Ứng lương"}. Chọn điều kiện lọc để tải tệp đối soát (.xlsx).`}
        dataTestId="salary-advance-export-dialog"
      >
        <div className="flex flex-col gap-3.5">
          {exportDialogError ? (
            <StatusBanner tone="error">{exportDialogError}</StatusBanner>
          ) : null}

          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3 text-sm">
            <input
              type="checkbox"
              checked={exportExecutedOnly}
              disabled={exportingExcel}
              data-testid="salary-advance-export-executed-only"
              onChange={(event) => {
                const checked = event.target.checked;
                setExportExecutedOnly(checked);
                if (
                  checked &&
                  exportRequestStateFilter !== "ALL" &&
                  exportRequestStateFilter !== "APPROVED" &&
                  exportRequestStateFilter !== "HANDLED_EXTERNALLY"
                ) {
                  setExportRequestStateFilter("ALL");
                }
              }}
              className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]"
            />
            <div className="flex flex-col">
              <span className="font-semibold text-[var(--color-text-primary)]">
                Chỉ xuất các ứng lương đã thực hiện
              </span>
              <span className="text-xs text-[var(--color-text-secondary)]">
                Chỉ gồm các phiếu Đã duyệt chi trả và Đã xử lý ngoài hệ thống (loại bỏ phiếu chờ duyệt, bị từ chối hoặc đã rút).
              </span>
            </div>
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <CatalogFilterCombobox
              id="salary-advance-export-project"
              dataTestId="salary-advance-export-project"
              label="Dự án"
              allLabel="Tất cả dự án"
              placeholder="Gõ tên dự án để tìm..."
              options={projectFilterOptions}
              value={exportProjectFilter === "ALL" ? "" : exportProjectFilter}
              disabled={exportingExcel}
              onChange={(next) => setExportProjectFilter(next || "ALL")}
              allowClear
              containerClassName="relative flex min-w-0 flex-col gap-1"
              labelClassName="text-xs font-medium text-[var(--color-text-secondary)]"
              inputClassName="h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
            />

            <CatalogFilterCombobox
              id="salary-advance-export-creator"
              dataTestId="salary-advance-export-creator"
              label="Người tạo phiếu ứng"
              allLabel="Tất cả người tạo"
              placeholder="Gõ tên người tạo..."
              options={creatorFilterOptions}
              value={exportCreatedByFilter === "ALL" ? "" : exportCreatedByFilter}
              disabled={exportingExcel}
              onChange={(next) => setExportCreatedByFilter(next || "ALL")}
              allowClear
              searchOptionId={false}
              containerClassName="relative flex min-w-0 flex-col gap-1"
              labelClassName="text-xs font-medium text-[var(--color-text-secondary)]"
              inputClassName="h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
            />

            <div className="flex flex-col gap-1">
              <label
                htmlFor="salary-advance-export-payment-method"
                className="text-xs font-medium text-[var(--color-text-secondary)]"
              >
                Phương thức nhận tiền
              </label>
              <select
                id="salary-advance-export-payment-method"
                data-testid="salary-advance-export-payment-method"
                value={exportPaymentMethodFilter}
                disabled={exportingExcel}
                onChange={(event) =>
                  setExportPaymentMethodFilter(
                    event.target.value as "ALL" | SalaryAdvancePaymentMethod
                  )
                }
                className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
              >
                <option value="ALL">Tất cả phương thức</option>
                <option value="CASH">Nhận tiền mặt</option>
                <option value="BANK_TRANSFER">Chuyển khoản ngân hàng</option>
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="salary-advance-export-state"
                className="text-xs font-medium text-[var(--color-text-secondary)]"
              >
                Trạng thái yêu cầu
              </label>
              <select
                id="salary-advance-export-state"
                data-testid="salary-advance-export-state"
                value={exportRequestStateFilter}
                disabled={exportingExcel}
                onChange={(event) =>
                  setExportRequestStateFilter(
                    event.target.value as "ALL" | SalaryAdvanceRequestState
                  )
                }
                className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
              >
                {exportExecutedOnly ? (
                  <>
                    <option value="ALL">Tất cả đã thực hiện (Đã duyệt &amp; Xử lý ngoài)</option>
                    <option value="APPROVED">Chỉ phiếu Đã duyệt</option>
                    <option value="HANDLED_EXTERNALLY">Chỉ phiếu Đã xử lý ngoài</option>
                  </>
                ) : (
                  REQUEST_STATE_FILTER_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="salary-advance-export-evidence"
                className="text-xs font-medium text-[var(--color-text-secondary)]"
              >
                Trạng thái đối chiếu ảnh / bill
              </label>
              <select
                id="salary-advance-export-evidence"
                data-testid="salary-advance-export-evidence"
                value={exportEvidenceStateFilter}
                disabled={exportingExcel}
                onChange={(event) =>
                  setExportEvidenceStateFilter(
                    event.target.value as
                      | "ALL"
                      | SalaryAdvanceEvidenceReviewState
                  )
                }
                className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
              >
                {EVIDENCE_STATE_FILTER_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                Khoảng ngày tạo phiếu (tùy chọn)
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={exportingExcel}
                  onClick={() => applyExportDatePreset("THIS_MONTH")}
                >
                  Tháng này
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={exportingExcel}
                  onClick={() => applyExportDatePreset("LAST_30_DAYS")}
                >
                  30 ngày gần nhất
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={exportingExcel}
                  onClick={() => applyExportDatePreset("ALL")}
                >
                  Tất cả
                </Button>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="salary-advance-export-from-date"
                  className="text-xs text-[var(--color-text-secondary)]"
                >
                  Từ ngày
                </label>
                <VnDateField
                  id="salary-advance-export-from-date"
                  data-testid="salary-advance-export-from-date"
                  value={exportFromDate}
                  onChange={(iso) => setExportFromDate(iso)}
                  disabled={exportingExcel}
                  className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="salary-advance-export-to-date"
                  className="text-xs text-[var(--color-text-secondary)]"
                >
                  Đến ngày
                </label>
                <VnDateField
                  id="salary-advance-export-to-date"
                  data-testid="salary-advance-export-to-date"
                  value={exportToDate}
                  onChange={(iso) => setExportToDate(iso)}
                  disabled={exportingExcel}
                  className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="salary-advance-export-search"
              className="text-xs font-medium text-[var(--color-text-secondary)]"
            >
              Tìm theo NLĐ (tùy chọn)
            </label>
            <input
              id="salary-advance-export-search"
              data-testid="salary-advance-export-search"
              type="search"
              value={exportSearch}
              disabled={exportingExcel}
              onChange={(event) => setExportSearch(event.target.value)}
              placeholder="Mã NV hoặc họ tên NLĐ..."
              className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm text-[var(--color-text-primary)]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--color-border)] pt-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={exportingExcel}
              onClick={() => setExportDialogOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={exportingExcel}
              disabled={exportingExcel}
              onClick={() => void handleExportExcel()}
              data-testid="salary-advance-export-submit-btn"
            >
              {exportingExcel ? "Đang tạo tệp Excel..." : "Tải tệp Excel (.xlsx)"}
            </Button>
          </div>
        </div>
      </FormDialog>

      {/* Batch Print Filter Dialog */}
      <FormDialog
        open={batchPrintDialogOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setBatchPrintDialogOpen(false);
          }
        }}
        title="In hàng loạt phiếu ứng lương"
        description={`Phạm vi đang chọn: ${currentTabConfig?.label ?? "Ứng lương"}. Chọn điều kiện lọc để mở bộ phiếu in A4 (tối đa 100 phiếu/đợt).`}
        dataTestId="salary-advance-batch-print-dialog"
      >
        <div className="flex flex-col gap-3.5">
          {exportDialogError ? (
            <StatusBanner tone="error">{exportDialogError}</StatusBanner>
          ) : null}

          <div className="space-y-2">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3 text-sm">
              <input
                type="checkbox"
                checked={exportExecutedOnly}
                data-testid="salary-advance-batch-print-executed-only"
                onChange={(event) => {
                  const checked = event.target.checked;
                  setExportExecutedOnly(checked);
                  if (
                    checked &&
                    exportRequestStateFilter !== "ALL" &&
                    exportRequestStateFilter !== "APPROVED" &&
                    exportRequestStateFilter !== "HANDLED_EXTERNALLY"
                  ) {
                    setExportRequestStateFilter("ALL");
                  }
                }}
                className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]"
              />
              <div className="flex flex-col">
                <span className="font-semibold text-[var(--color-text-primary)]">
                  Chỉ in các phiếu đã thực hiện (Đã duyệt / Xử lý ngoài)
                </span>
                <span className="text-xs text-[var(--color-text-secondary)]">
                  Bỏ chọn nếu muốn in cả các phiếu đang chờ duyệt để ký đề nghị trước.
                </span>
              </div>
            </label>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3 text-sm">
              <input
                type="checkbox"
                checked={batchPrintIncludeCover}
                data-testid="salary-advance-batch-print-include-cover"
                onChange={(event) =>
                  setBatchPrintIncludeCover(event.target.checked)
                }
                className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]"
              />
              <div className="flex flex-col">
                <span className="font-semibold text-[var(--color-text-primary)]">
                  In kèm trang Bảng kê tổng hợp đầu tập
                </span>
                <span className="text-xs text-[var(--color-text-secondary)]">
                  Trang 1 liệt kê toàn bộ phiếu, tổng số tiền bằng số &amp; bằng chữ kèm ô ký bàn giao bộ chứng từ.
                </span>
              </div>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <CatalogFilterCombobox
              id="salary-advance-batch-project"
              dataTestId="salary-advance-batch-project"
              label="Dự án"
              allLabel="Tất cả dự án"
              placeholder="Gõ tên dự án để tìm..."
              options={projectFilterOptions}
              value={exportProjectFilter === "ALL" ? "" : exportProjectFilter}
              onChange={(next) => setExportProjectFilter(next || "ALL")}
              allowClear
              containerClassName="relative flex min-w-0 flex-col gap-1"
              labelClassName="text-xs font-medium text-[var(--color-text-secondary)]"
              inputClassName="h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
            />

            <CatalogFilterCombobox
              id="salary-advance-batch-creator"
              dataTestId="salary-advance-batch-creator"
              label="Người tạo phiếu ứng"
              allLabel="Tất cả người tạo"
              placeholder="Gõ tên người tạo..."
              options={creatorFilterOptions}
              value={
                exportCreatedByFilter === "ALL" ? "" : exportCreatedByFilter
              }
              onChange={(next) => setExportCreatedByFilter(next || "ALL")}
              allowClear
              searchOptionId={false}
              containerClassName="relative flex min-w-0 flex-col gap-1"
              labelClassName="text-xs font-medium text-[var(--color-text-secondary)]"
              inputClassName="h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
            />

            <div className="flex flex-col gap-1">
              <label
                htmlFor="salary-advance-batch-payment-method"
                className="text-xs font-medium text-[var(--color-text-secondary)]"
              >
                Phương thức nhận tiền
              </label>
              <select
                id="salary-advance-batch-payment-method"
                data-testid="salary-advance-batch-payment-method"
                value={exportPaymentMethodFilter}
                onChange={(event) =>
                  setExportPaymentMethodFilter(
                    event.target.value as "ALL" | SalaryAdvancePaymentMethod
                  )
                }
                className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
              >
                <option value="ALL">Tất cả phương thức</option>
                <option value="CASH">Nhận tiền mặt</option>
                <option value="BANK_TRANSFER">Chuyển khoản ngân hàng</option>
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="salary-advance-batch-state"
                className="text-xs font-medium text-[var(--color-text-secondary)]"
              >
                Trạng thái yêu cầu
              </label>
              <select
                id="salary-advance-batch-state"
                data-testid="salary-advance-batch-state"
                value={exportRequestStateFilter}
                onChange={(event) =>
                  setExportRequestStateFilter(
                    event.target.value as "ALL" | SalaryAdvanceRequestState
                  )
                }
                className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
              >
                {exportExecutedOnly ? (
                  <>
                    <option value="ALL">
                      Tất cả đã thực hiện (Đã duyệt &amp; Xử lý ngoài)
                    </option>
                    <option value="APPROVED">Chỉ phiếu Đã duyệt</option>
                    <option value="HANDLED_EXTERNALLY">
                      Chỉ phiếu Đã xử lý ngoài
                    </option>
                  </>
                ) : (
                  REQUEST_STATE_FILTER_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                Khoảng ngày tạo phiếu (tùy chọn)
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => applyExportDatePreset("TODAY")}
                >
                  Hôm nay
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => applyExportDatePreset("THIS_MONTH")}
                >
                  Tháng này
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => applyExportDatePreset("LAST_30_DAYS")}
                >
                  30 ngày
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => applyExportDatePreset("ALL")}
                >
                  Tất cả
                </Button>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="salary-advance-batch-from-date"
                  className="text-xs text-[var(--color-text-secondary)]"
                >
                  Từ ngày
                </label>
                <VnDateField
                  id="salary-advance-batch-from-date"
                  data-testid="salary-advance-batch-from-date"
                  value={exportFromDate}
                  onChange={(iso) => setExportFromDate(iso)}
                  className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="salary-advance-batch-to-date"
                  className="text-xs text-[var(--color-text-secondary)]"
                >
                  Đến ngày
                </label>
                <VnDateField
                  id="salary-advance-batch-to-date"
                  data-testid="salary-advance-batch-to-date"
                  value={exportToDate}
                  onChange={(iso) => setExportToDate(iso)}
                  className="h-9 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-sm text-[var(--color-text-primary)]"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--color-border)] pt-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setBatchPrintDialogOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={handleLaunchBatchPrint}
              data-testid="salary-advance-batch-print-submit-btn"
            >
              <Printer className="h-4 w-4" aria-hidden="true" />
              Mở bản in hàng loạt
            </Button>
          </div>
        </div>
      </FormDialog>

      <FormDialog
        open={adminEditOpen}
        onOpenChange={(open) => {
          if (!adminEditSubmitting) {
            setAdminEditOpen(open);
            if (!open) setAdminEditError(null);
          }
        }}
        title="Chỉnh sửa phiếu ứng lương (Admin / BoD)"
        description={
          activeDetail
            ? `${activeDetail.request.worker_display_name} (${activeDetail.request.worker_employee_code}) · ${activeDetail.request.project_display_name}`
            : undefined
        }
      >
        <form
          onSubmit={(event) => void handleSubmitAdminEdit(event)}
          className="space-y-4"
          data-testid="salary-advance-admin-edit-dialog"
        >
          {adminEditError ? (
            <StatusBanner tone="error" title="Không thể cập nhật phiếu">
              {adminEditError}
            </StatusBanner>
          ) : null}

          <div className="space-y-2">
            <span className="block text-xs font-semibold text-[var(--color-text-primary)]">
              Phương thức nhận tiền (*)
            </span>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors ${
                  adminEditPaymentMethod === "CASH"
                    ? "border-[var(--color-primary)] bg-[var(--color-primary)]/5"
                    : "border-[var(--color-border)] bg-[var(--color-surface)] hover:border-[var(--color-primary)]/50"
                }`}
              >
                <input
                  type="radio"
                  name="admin_edit_payment_method"
                  value="CASH"
                  checked={adminEditPaymentMethod === "CASH"}
                  onChange={() => setAdminEditPaymentMethod("CASH")}
                  data-testid="salary-advance-admin-edit-method-cash"
                  className="mt-0.5"
                />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[var(--color-text-primary)]">
                    Tiền mặt
                  </div>
                  <p className="text-xs text-[var(--color-text-secondary)]">
                    QLDA chi tiền mặt &amp; đối chiếu ảnh chân dung NLĐ
                  </p>
                </div>
              </label>

              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors ${
                  adminEditPaymentMethod === "BANK_TRANSFER"
                    ? "border-[var(--color-primary)] bg-[var(--color-primary)]/5"
                    : "border-[var(--color-border)] bg-[var(--color-surface)] hover:border-[var(--color-primary)]/50"
                }`}
              >
                <input
                  type="radio"
                  name="admin_edit_payment_method"
                  value="BANK_TRANSFER"
                  checked={adminEditPaymentMethod === "BANK_TRANSFER"}
                  onChange={() => setAdminEditPaymentMethod("BANK_TRANSFER")}
                  data-testid="salary-advance-admin-edit-method-bank"
                  className="mt-0.5"
                />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[var(--color-text-primary)]">
                    Chuyển khoản (Bank / Ví)
                  </div>
                  <p className="text-xs text-[var(--color-text-secondary)]">
                    Đối chiếu Bill chuyển khoản (MB, VCB, MoMo, ZaloPay...)
                  </p>
                </div>
              </label>
            </div>
          </div>

          {adminEditPaymentMethod === "BANK_TRANSFER" ? (
            <div className="space-y-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3.5">
              <div>
                <div className="text-xs font-semibold text-[var(--color-text-primary)]">
                  Thông tin tài khoản / ví nhận tiền
                </div>
                <p className="mt-0.5 text-[11px] text-[var(--color-text-secondary)]">
                  Để trống cả 3 ô nếu muốn tự động lấy theo STK đã lưu trên hồ
                  sơ NLĐ, hoặc nhập trực tiếp thông tin từ bill chuyển khoản
                  (hỗ trợ STK có chữ như MoMo/ZaloPay).
                </p>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <label
                    htmlFor="salary-advance-admin-edit-bank-inst"
                    className="block text-xs font-medium text-[var(--color-text-secondary)]"
                  >
                    Ngân hàng / Ví nhận
                  </label>
                  <input
                    id="salary-advance-admin-edit-bank-inst"
                    type="text"
                    value={adminEditBankInstitution}
                    onChange={(e) => setAdminEditBankInstitution(e.target.value)}
                    placeholder="VD: BVBank, MBBank, VCB..."
                    data-testid="salary-advance-admin-edit-bank-inst"
                    className="h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm text-[var(--color-text-primary)]"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="salary-advance-admin-edit-bank-acc"
                    className="block text-xs font-medium text-[var(--color-text-secondary)]"
                  >
                    Số tài khoản nhận
                  </label>
                  <input
                    id="salary-advance-admin-edit-bank-acc"
                    type="text"
                    value={adminEditBankAccountNumber}
                    onChange={(e) =>
                      setAdminEditBankAccountNumber(e.target.value)
                    }
                    placeholder="VD: 99MM25362M50194647"
                    data-testid="salary-advance-admin-edit-bank-acc"
                    className="h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-sm text-[var(--color-text-primary)]"
                  />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <label
                    htmlFor="salary-advance-admin-edit-bank-holder"
                    className="block text-xs font-medium text-[var(--color-text-secondary)]"
                  >
                    Tên chủ tài khoản nhận
                  </label>
                  <input
                    id="salary-advance-admin-edit-bank-holder"
                    type="text"
                    value={adminEditBankAccountHolder}
                    onChange={(e) =>
                      setAdminEditBankAccountHolder(e.target.value)
                    }
                    placeholder="VD: MOMO_NGUYEN THI HIEN hoặc NGUYEN VAN A"
                    data-testid="salary-advance-admin-edit-bank-holder"
                    className="h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm text-[var(--color-text-primary)]"
                  />
                </div>
              </div>
            </div>
          ) : null}

          <div className="space-y-1">
            <label
              htmlFor="salary-advance-admin-edit-amount"
              className="block text-xs font-semibold text-[var(--color-text-primary)]"
            >
              Số tiền đề nghị ứng (VNĐ) (*)
            </label>
            <input
              id="salary-advance-admin-edit-amount"
              type="text"
              inputMode="numeric"
              value={adminEditAmountVnd}
              onChange={(e) =>
                setAdminEditAmountVnd(e.target.value.replace(/[^0-9]/g, ""))
              }
              data-testid="salary-advance-admin-edit-amount"
              className="h-10 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-sm text-[var(--color-text-primary)]"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="salary-advance-admin-edit-content"
              className="block text-xs font-semibold text-[var(--color-text-primary)]"
            >
              Nội dung đề nghị ứng lương (không bắt buộc)
            </label>
            <textarea
              id="salary-advance-admin-edit-content"
              rows={2}
              value={adminEditInitialContent}
              onChange={(e) => setAdminEditInitialContent(e.target.value)}
              data-testid="salary-advance-admin-edit-content"
              className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text-primary)]"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="salary-advance-admin-edit-reason"
              className="block text-xs font-semibold text-[var(--color-text-primary)]"
            >
              Lý do chỉnh sửa (không bắt buộc)
            </label>
            <textarea
              id="salary-advance-admin-edit-reason"
              rows={2}
              value={adminEditReason}
              onChange={(e) => setAdminEditReason(e.target.value)}
              placeholder="VD: Đổi luồng từ Tiền mặt sang Chuyển khoản theo chứng từ thực tế (không bắt buộc)"
              data-testid="salary-advance-admin-edit-reason"
              className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text-primary)]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--color-border)] pt-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={adminEditSubmitting}
              onClick={() => setAdminEditOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={adminEditSubmitting}
              data-testid="salary-advance-admin-edit-submit"
            >
              {adminEditSubmitting ? "Đang lưu..." : "Lưu thay đổi phiếu"}
            </Button>
          </div>
        </form>
      </FormDialog>

      <CreateDisbursementBatchModal
        open={createBatchModalOpen}
        onClose={() => setCreateBatchModalOpen(false)}
        selectedRequests={(() => {
          const byId = new Map<string, SalaryAdvanceRequestSummary>();
          for (const r of requests) {
            if (
              selectedBatchRequestIds.includes(r.request_id) &&
              r.can_add_to_disbursement_batch === true
            ) {
              byId.set(r.request_id, r);
            }
          }
          if (
            activeDetail?.request &&
            selectedBatchRequestIds.includes(activeDetail.request.request_id) &&
            activeDetail.request.can_add_to_disbursement_batch === true &&
            !byId.has(activeDetail.request.request_id)
          ) {
            byId.set(activeDetail.request.request_id, activeDetail.request);
          }
          return Array.from(byId.values());
        })()}
        onRemoveRequest={(reqId) =>
          setSelectedBatchRequestIds((prev) =>
            prev.filter((id) => id !== reqId)
          )
        }
        onSuccess={(createdBatch) => {
          setSelectedBatchRequestIds([]);
          notify.success({
            title: `Đã tạo đợt chi gộp ${createdBatch.batch_code}`,
            description: `${createdBatch.request_count} đơn · Tổng ${formatVndAmount(createdBatch.total_amount_vnd)} · Chi cho ${createdBatch.recipient_display_name}`,
          });
          void loadRequests({ includeBadge: true });
          if (selectedRequestId) {
            void loadRequestDetail(selectedRequestId);
          }
        }}
        onZoomImage={(src, alt, subtitle) =>
          setLightboxImage({ src, alt, title: alt, subtitle })
        }
      />

      <DisbursementBatchesManagerModal
        open={batchesManagerOpen}
        onClose={() => setBatchesManagerOpen(false)}
        focusBatchId={batchesManagerFocusId}
        onSelectRequest={(reqId) => {
          selectRequest(reqId);
        }}
        onBatchMutated={() => {
          setSelectedBatchRequestIds([]);
          void loadRequests({ includeBadge: true });
          if (selectedRequestId) {
            void loadRequestDetail(selectedRequestId);
          }
        }}
        onZoomImage={(src, alt, subtitle) =>
          setLightboxImage({ src, alt, title: alt, subtitle })
        }
      />

      <ImageLightboxDialog
        target={lightboxImage}
        onClose={() => setLightboxImage(null)}
      />

      <WorkerPayrollModeSwitchDialog
        open={Boolean(modeSwitchWorker)}
        onOpenChange={(next) => {
          if (!next) setModeSwitchWorker(null);
        }}
        workerEntryId={modeSwitchWorker?.workerEntryId ?? null}
        workerDisplayName={modeSwitchWorker?.displayName ?? null}
        onSwitched={async () => {
          if (createProjectId) {
            await loadProjectWorkers(createProjectId, workerSearchInput);
          }
          if (selectedRequestId) {
            await loadRequestDetail(selectedRequestId);
          }
        }}
      />
    </PageShell>
  );
}

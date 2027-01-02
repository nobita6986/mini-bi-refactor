"use client";

/**
 * P2.5-W06-R2 - Worker Operations UI.
 *
 * Cac view KHONG tron quyen. Moi tab giu page state rieng: 403 cua mot audience chi la
 * loi CUC BO trong tab do, khong thao ca trang/tab khac.
 *
 * Pagination: projectSubmissionListPage / projectWorkerDirectoryPage;
 * append dedupe theo stable id; doi tab/filter reset cursor.
 * Direct-edit and proposal CTAs use their server-projected row actions.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Dialog } from "radix-ui";

import { useOrgBranding } from "@/lib/appearance/branding-context";
import { WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT } from "@/components/app-shell/transfer-notifications-control";
import {
  WORKER_LOCKED_NATIONAL_ID_HINT,
  WorkerAccountProvisionDialog,
  WorkerAccountQuickCreate,
  WorkerAccountResetPasswordDialog,
  WorkerAccountUsernameDialog,
  type WorkerAccountProvisionDialogTarget,
  type WorkerAccountUsernameDialogTarget,
} from "@/components/direct-entry/worker-account-provision-control";
import { WorkerDetailDialog } from "@/components/direct-entry/worker-detail-dialog";
import { PermanentOver90dAuditDialog } from "@/components/direct-entry/permanent-over-90d-audit-dialog";
import { RootWorkerProfileDetailDialog } from "@/components/direct-entry/root-worker-profile-detail-dialog";
import { formatBorrowedCccdBadge } from "./borrowed-cccd-helpers";
import {
  CRM_HANDOFFS_ENDPOINT,
  CrmPendingHandoffsPanel,
  parseCrmPendingHandoffsResponse,
  type CrmHandoffDetailTarget,
} from "@/components/direct-entry/crm-pending-handoffs-panel";
import { WorkerReviewHoldsPanel } from "@/components/direct-entry/worker-review-holds-panel";
import { StatusBadge, submissionStateBadgeProps } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import { CatalogFilterCombobox, type CatalogFilterOption } from "@/components/ui/catalog-filter-combobox";
import { CursorLoadMore } from "@/components/ui/cursor-load-more";
import { VnDateField } from "@/components/ui/vn-date-field";
import {
  DATA_TABLE_CLASS,
  DATA_TABLE_HEAD_CLASS,
  DATA_TABLE_ROW_CLASS,
  DATA_TABLE_TD_CLASS,
  DATA_TABLE_TH_CLASS,
  DataTableContainer,
  RowActionCluster,
} from "@/components/ui/data-table";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { PageHeader } from "@/components/ui/page-shell";
import { useNotify } from "@/components/ui/notify-provider";
import { shortRef } from "@/lib/direct-entry/submission-lifecycle";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";
import {
  fetchWorkerProfileAccountStatus,
} from "@/lib/worker-portal/client";
import {
  sanitizeWorkerSensitiveText,
} from "@/lib/worker-portal/ui-helpers";
import type {
  WorkerIdentityStatus,
  WorkerSearchAccountState,
} from "@/lib/direct-entry/worker-identity-contract";
import {
  BANK_ACCOUNT_SECTION_LABEL,
  DIRECT_EDIT_DOCUMENT_ACCEPT,
  DIRECT_EDIT_DOCUMENT_LABELS,
  DIRECT_EDIT_DOCUMENT_TYPES,
  EMPTY_WORKER_DIRECTORY_FILTERS,
  WORKER_CONFLICT_MESSAGE,
  WORKER_OPERATIONS_TAB_HINTS,
  WORKER_OPERATIONS_TAB_LABELS,
  WORKER_PAGE_SIZE,
  WORKER_PROPOSE_TARGETS,
  WORKER_PROPOSE_TARGET_LABELS,
  WORKER_PROVIDER_TYPES,
  applyPage,
  canActorFlexibleStatusEdit,
  canSelectQuickOffboardingWorker,
  buildDirectEditEntryFieldProposal,
  buildDirectEditPaymentPatch,
  buildWorkerEditCollaboratorOptions,
  buildWorkerEditProjectOptions,
  buildWorkerEditRecruiterOptions,
  checkDirectEditDocumentFile,
  directEditDocumentErrorMessage,
  directEditWorkerFormFromBaseline,
  emptyTabPage,
  failLoad,
  hasActiveWorkerDirectoryFilters,
  initialDirectEditBankQueryText,
  initialWorkerTab,
  intakeBatchesQuery,
  isPhoneLikeSearchQuery,
  isSensitiveWorkerSearchQuery,
  LOAN_ZERO_KPI_RECRUITER_LOCKED_MESSAGE,
  mergeVietQrBankCatalog,
  parseIntakeBatchPageResponse,
  parseSessionWorkerPermissionsResponse,
  parseWorkerPageResponse,
  privilegedEditErrorMessage,
  proposeCta,
  reconcileWorkerOperationsPermissions,
  resetTabPage,
  resolveBankCatalogOption,
  resolveInitialWorkerTab,
  submissionRowKey,
  tabScope,
  updateWorkerDirectoryFilter,
  uploadDirectEditDocument,
  validateWorkerDirectoryDateRange,
  visibleWorkerTabs,
  workerListErrorMessage,
  WORKER_LOAD_FAILED_MESSAGE,
  WORKER_NO_USABLE_TAB_MESSAGE,
  workerNameAvailability,
  workerProviderTypeLabel,
  workerRowKey,
  workerStatusLabel,
  workersQuery,
  type DirectEditDocumentType,
  type MergedBankCatalogOption,
  type PageState,
  type TabPage,
  type WorkerOperationsActor,
  type WorkerOperationsTab,
  type WorkerDirectoryFilters,
  type WorkerProposeTarget,
} from "@/lib/direct-entry/worker-operations-model";
import { filterCatalogSearchOptions } from "@/lib/direct-entry/catalog-search";
import { moveTypeaheadIndex, typeaheadKeyAction } from "@/lib/direct-entry/typeahead";
import {
  buildWorkerExportRequest,
  exportScopeForTab,
  isUsableWorkerExportBlob,
  workerExportErrorMessage,
  workerExportFilename,
  workerExportRequestMessage,
  WORKER_EXPORT_EMPTY_FILE_MESSAGE,
  WORKER_EXPORT_REASON_MAX,
  type WorkerExportScope,
} from "@/lib/direct-entry/worker-export-ui-model";
import type {
  IntakeBatchListItem,
  IntakeBatchScope,
  WorkerDirectoryRow,
} from "@/lib/direct-entry/worker-operations-model";
import {
  AdminDeleteEpisodeDialog,
  type AdminDeleteEpisodeTarget,
} from "./admin-delete-episode-dialog";
import {
  CancelPendingIntakeDialog,
  IntakeBatchDetailDialog,
  type CancelPendingIntakeTarget,
} from "./intake-batch-dialogs";
import {
  WORKER_EMPLOYMENT_STATUSES,
  WORKER_INTAKE_CONFIRMATION_STATUSES,
  type WorkerDirectoryIntakeConfirmationStatus,
  type WorkerDirectorySummary,
} from "@/lib/direct-entry/worker-directory-contract.ts";
import {
  WORKER_NO_PROJECT_LABEL,
  genderUiLabel,
  intakeConfirmationStatusUiLabel,
} from "@/lib/direct-entry/display-labels";
import styles from "./worker-operations.module.css";
import {
  buildChangeRequestItem,
  buildEntryFieldProposal,
  buildPaymentProposal,
  buildWorkStatusProposal,
  allowedWorkStatusTargets,
  hcmTodayDate,
  proposalErrorMessage,
  projectWorkerDetailsForProposal,
  workerEntryFormFromBaseline,
  WORKER_FORM_FIELDS,
  type WorkerFieldForm,
  type WorkerEntryFieldBaseline,
  type WorkerEntryFieldForm,
} from "@/lib/direct-entry/change-request-proposal-builders";
import { parseDirectEntryCatalogResponse } from "@/lib/direct-entry/catalog-response";
import {
  OPTIONAL_STATE_LABELS,
  PAYMENT_STATE_LABELS,
  WORKER_FIELD_LABELS,
} from "@/lib/direct-entry/change-request-read-projection";
import type { DraftCatalog } from "@/lib/direct-entry/write-repository";
import { projectPaymentInput, type PaymentState } from "@/lib/direct-entry/payment-contract";
import type { WorkerDetails, WorkerStatus } from "@/lib/contracts/direct-entry-v1";
import { isCanonicalLaborTypeKey } from "@/lib/contracts/direct-entry-v1";
import { sortedActiveLaborTypes } from "@/lib/direct-entry/labor-type-catalog-ui";
import { canManageWorkerReviewHolds } from "@/lib/navigation/registry-capability";

const API = "/api/direct-entry";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_PROJECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RAW_DIGIT_ID_RE = /^[0-9]{9,12}$/;

export type WorkerPageTab = "workers" | "crm-handoff" | "review-holds";

function formatBirthYear(dateOfBirth: string | null | undefined): string | null {
  if (typeof dateOfBirth !== "string") return null;
  const match = /^([0-9]{4})-[0-9]{2}-[0-9]{2}$/.exec(dateOfBirth.trim());
  return match ? match[1] : null;
}

function readReviewHoldsOpenCount(payload: unknown): number | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const record = payload as { ok?: unknown; total_count?: unknown; items?: unknown };
  if (record.ok !== true) return null;
  if (
    typeof record.total_count === "number" &&
    Number.isSafeInteger(record.total_count) &&
    record.total_count >= 0
  ) {
    return record.total_count;
  }
  return Array.isArray(record.items) ? record.items.length : null;
}

type WorkerScopeTab = "recruited" | "managed" | "team" | "all";
type WorkerDirectoryDisplayRow = WorkerDirectoryRow & {
  can_self_withdraw?: boolean;
};
type Incoming<T> = {
  items: readonly T[];
  next_cursor: string | null;
  has_more: boolean;
  summary?: WorkerDirectorySummary;
  is_full_admin?: boolean;
};
type DirectoryCccdSearchState =
  | { status: "idle" }
  | { status: "searching"; queryKey: string }
  | { status: "matched_single"; queryKey: string; profile: RootProfileSearchResultItem }
  | {
      status: "matched_multiple";
      queryKey: string;
      profiles: readonly RootProfileSearchResultItem[];
      selectedWorkerId: string | null;
    }
  | { status: "empty"; queryKey: string }
  | { status: "forbidden"; queryKey: string }
  | { status: "error"; queryKey: string };
type FetchOutcome<T> = { ok: true; page: Incoming<T> } | { ok: false; state: PageState; message: string | null };

const tabClass =
  "inline-flex min-h-11 items-center rounded-t-lg px-3.5 text-sm font-medium whitespace-nowrap " +
  "transition-colors duration-[var(--ui-motion-tab,200ms)] ease-[var(--ui-motion-ease,cubic-bezier(0.22,1,0.36,1))] " +
  "motion-reduce:transition-none outline-none focus-visible:ring-2 focus-visible:ring-ring/40";
const buttonClass = buttonClasses({ variant: "secondary", size: "md" });
const primaryClass = buttonClasses({ variant: "primary", size: "md" });
const inputClass =
  "min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 text-base sm:text-sm text-foreground " +
  "outline-none transition-colors duration-[var(--ui-motion-hover,160ms)] motion-reduce:transition-none " +
  "focus:border-primary focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed " +
  "disabled:bg-muted/10 disabled:text-muted";
const errorClass =
  "rounded-lg border border-red-500/40 bg-red-50 p-3 text-sm text-red-700 " +
  "dark:bg-red-950/40 dark:text-red-300";
/** Thong tin/huong dan: mau khac han voi loi (do) va voi thanh cong (xanh la). */
const infoClass =
  "rounded-lg border border-sky-500/40 bg-sky-50 p-3 text-sm text-sky-800 " +
  "dark:bg-sky-950/40 dark:text-sky-200";
/** P2.5-HF-R5A: 403 (khong co quyen doc danh muc) KHAC 5xx/network (loi that). */
const CATALOG_DENIED = "CATALOG_DENIED";
const CATALOG_UNAVAILABLE = "CATALOG_UNAVAILABLE";

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function httpFailure(status: number): FetchOutcome<never> {
  if (status === 403) return { ok: false, state: "denied", message: workerListErrorMessage(403) };
  if (status >= 500) return { ok: false, state: "unavailable", message: workerListErrorMessage(500) };
  return { ok: false, state: "error", message: workerListErrorMessage(status) };
}

export function WorkerOperations({
  allowedTabs,
  canReadCatalog,
  canSeeAllWorkers = false,
  canSeeTeamWorkers = false,
  canExport = false,
  canExportAll = false,
  canManageReviewHolds,
  canAuditPermanentOver90d = false,
  actor = null,
  workerPortalEnabled = false,
  canResetWorkerPassword = false,
  initialPageTab,
  initialScope,
  initialProjectId,
  initialEntryId,
  initialWorkerId,
  initialIntakeConfirmationStatus,
  initialFirstWorkDateFrom,
  initialFirstWorkDateTo,
}: {
  /** Server-authorized list of genuinely usable tabs; client never assumes `managed` or `uploader`. */
  allowedTabs?: readonly WorkerOperationsTab[];
  /** Server-resolved catalog read capability (`entry_create` | `entry_own`). */
  canReadCatalog?: boolean;
  canSeeAllWorkers?: boolean;
  /** Server-projected team audience controls only tab visibility; the RPC rechecks access. */
  canSeeTeamWorkers?: boolean;
  /** Resolved business actor may use recruited/managed/team export; the RPC enforces row authority. */
  canExport?: boolean;
  /** Admin/BoD/Kế toán xuat toan bo (all scope): export caps + all scope + (entry_admin|change_review). */
  canExportAll?: boolean;
  /** Server-resolved review holds management authority matching SQL assert_review_hold_ops. */
  canManageReviewHolds?: boolean;
  /** Admin / BoD ONLY server-resolved authority for Permanent > 90d ON -> OFF audit. */
  canAuditPermanentOver90d?: boolean;
  actor?: WorkerOperationsActor | null;
  /** Gates internal NLĐ account provisioning section strictly on `WORKER_PORTAL_ENABLED`. */
  workerPortalEnabled?: boolean;
  /** Full Admin only (`entry_admin` + `recruiter_master_manage` + `team_master_manage` @ ALL). */
  canResetWorkerPassword?: boolean;
  /** Sanitized deep-link query params from server page. */
  initialPageTab?: WorkerPageTab | "profiles";
  initialScope?: WorkerScopeTab;
  initialProjectId?: string;
  initialEntryId?: string;
  initialWorkerId?: string;
  initialIntakeConfirmationStatus?: WorkerDirectoryIntakeConfirmationStatus;
  initialFirstWorkDateFrom?: string;
  initialFirstWorkDateTo?: string;
}) {
  const [revokedTabs, setRevokedTabs] = useState<readonly WorkerOperationsTab[]>([]);
  const propAllowedTabs = useMemo(
    () =>
      allowedTabs !== undefined
        ? visibleWorkerTabs(allowedTabs)
        : visibleWorkerTabs({
            ...(actor ?? {}),
            canSeeAllWorkers,
            canSeeTeamWorkers,
          }),
    [allowedTabs, actor, canSeeAllWorkers, canSeeTeamWorkers],
  );
  const propAllowedTabsKey = propAllowedTabs.join(",");
  const propCanReadCatalog =
    canReadCatalog !== undefined
      ? canReadCatalog
      : actor?.capabilities.includes("entry_create") === true ||
        actor?.capabilities.includes("entry_own") === true;
  const propCanUploadDocuments = actor?.capabilities.includes("document_upload") === true;
  const [sessionPermissionOverride, setSessionPermissionOverride] = useState<{
    baseKey: string;
    allowedTabs: readonly WorkerOperationsTab[];
    canReadCatalog: boolean;
    canUploadDocuments: boolean;
  } | null>(null);
  const activeSessionOverride =
    sessionPermissionOverride !== null && sessionPermissionOverride.baseKey === propAllowedTabsKey
      ? sessionPermissionOverride
      : null;
  const serverTabs = activeSessionOverride ? activeSessionOverride.allowedTabs : propAllowedTabs;
  const tabs = useMemo(
    () => serverTabs.filter((value) => !revokedTabs.includes(value)),
    [serverTabs, revokedTabs],
  );
  /** W2S1: capability document_upload do server-resolved actor quyet dinh, khong suy tu tab/role. */
  const canUploadDocuments = activeSessionOverride
    ? activeSessionOverride.canUploadDocuments
    : propCanUploadDocuments;
  const mayReadCatalog = activeSessionOverride
    ? activeSessionOverride.canReadCatalog
    : propCanReadCatalog;
  const [selectedTab, setTab] = useState<WorkerOperationsTab | null>(() => {
    const fallback = initialWorkerTab(actor, canSeeAllWorkers, canSeeTeamWorkers, undefined, undefined, undefined, allowedTabs);
    return initialScope && propAllowedTabs.includes(initialScope) ? initialScope : fallback;
  });
  const tab: WorkerOperationsTab | null =
    selectedTab !== null && (tabs.includes(selectedTab) || revokedTabs.includes(selectedTab))
      ? selectedTab
      : resolveInitialWorkerTab(tabs);
  const [filters, setFilters] = useState<WorkerDirectoryFilters>(() => ({
    ...EMPTY_WORKER_DIRECTORY_FILTERS,
    ...(initialProjectId ? { projectId: initialProjectId } : {}),
    ...(initialEntryId ? { entryId: initialEntryId } : {}),
    ...(initialWorkerId ? { workerId: initialWorkerId } : {}),
    ...(initialFirstWorkDateFrom ? { firstWorkDateFrom: initialFirstWorkDateFrom } : {}),
    ...(initialFirstWorkDateTo ? { firstWorkDateTo: initialFirstWorkDateTo } : {}),
  }));
  const [intakeConfirmationStatus, setIntakeConfirmationStatus] = useState<
    "" | WorkerDirectoryIntakeConfirmationStatus
  >(() => initialIntakeConfirmationStatus ?? "");
  const [borrowedIdOnly, setBorrowedIdOnly] = useState(false);
  const [hasWorkerAccountOnly, setHasWorkerAccountOnly] = useState(false);
  const canManageWorkerUsername = Boolean(
    canAuditPermanentOver90d || actor?.capabilities.includes("entry_admin") === true,
  );
  const [rootProvisionDialogTarget, setRootProvisionDialogTarget] =
    useState<WorkerAccountProvisionDialogTarget | null>(null);
  const [reviewHoldsAccessDenied, setReviewHoldsAccessDenied] = useState(false);
  const [crmHandoffAccessDenied, setCrmHandoffAccessDenied] = useState(false);
  const [crmHandoffCount, setCrmHandoffCount] = useState<number | null>(null);
  const propCanManageReviewHolds =
    canManageReviewHolds !== undefined
      ? Boolean(canManageReviewHolds)
      : canManageWorkerReviewHolds(actor);
  const effectiveCanManageReviewHolds = propCanManageReviewHolds && !reviewHoldsAccessDenied;
  const [pageTab, setPageTab] = useState<WorkerPageTab>(() =>
    initialPageTab === "crm-handoff" ||
    initialPageTab === "review-holds"
      ? initialPageTab
      : "workers",
  );
  const [onlyUnattached, setOnlyUnattached] = useState<boolean>(
    () => initialPageTab === "profiles",
  );
  const isPmOrAdminScope =
    tabs.includes("managed") || tabs.includes("all") || effectiveCanManageReviewHolds;
  const showCrmHandoffTab =
    !crmHandoffAccessDenied &&
    (isPmOrAdminScope ||
      pageTab === "crm-handoff" ||
      (crmHandoffCount !== null && crmHandoffCount > 0));
  const pageTabs = useMemo<readonly WorkerPageTab[]>(() => {
    const out: WorkerPageTab[] = ["workers"];
    if (showCrmHandoffTab) out.push("crm-handoff");
    if (effectiveCanManageReviewHolds) out.push("review-holds");
    return out;
  }, [showCrmHandoffTab, effectiveCanManageReviewHolds]);
  const activePageTab: WorkerPageTab =
    (pageTab === "review-holds" && !effectiveCanManageReviewHolds) ||
    (pageTab === "crm-handoff" && crmHandoffAccessDenied)
      ? "workers"
      : pageTab;
  const [reviewHoldsOpenCount, setReviewHoldsOpenCount] = useState<number | null>(null);
  const [cccdSearch, setCccdSearch] = useState<DirectoryCccdSearchState>({ status: "idle" });
  const [cccdSearchRetryTick, setCccdSearchRetryTick] = useState(0);
  const [systemProfileSearch, setSystemProfileSearch] = useState<{
    status: "idle" | "loading" | "ready" | "error";
    queryKey: string;
    items: RootProfileSearchResultItem[];
  }>({ status: "idle", queryKey: "", items: [] });
  const [unattachedProvisioningWorkerId, setUnattachedProvisioningWorkerId] = useState<string | null>(null);
  const [unattachedTotal, setUnattachedTotal] = useState<number | null>(null);
  const propDeepLinkSignature = [
    initialPageTab ?? "",
    initialScope ?? "",
    initialProjectId ?? "",
    initialEntryId ?? "",
    initialWorkerId ?? "",
    initialIntakeConfirmationStatus ?? "",
    initialFirstWorkDateFrom ?? "",
    initialFirstWorkDateTo ?? "",
  ].join("|");
  const appliedPropDeepLinkRef = useRef(propDeepLinkSignature);
  const urlHydratedRef = useRef(false);
  const lastSyncedUrlRef = useRef<string | null>(null);
  const latestSyncSnapshotRef = useRef({
    tab,
    activePageTab,
    onlyUnattached,
    hasWorkerAccountOnly,
    filters,
    intakeConfirmationStatus,
    effectiveCanManageReviewHolds,
    crmHandoffAccessDenied,
  });
  const pageTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const intakeConfirmationFilterId = useId();
  const onlyUnattachedFilterId = useId();
  const borrowedIdOnlyFilterId = useId();
  const hasWorkerAccountOnlyFilterId = useId();
  const [filterCatalogState, setFilterCatalogState] =
    useState<"loading" | "ready" | "denied" | "unavailable">(
      () => (mayReadCatalog ? "loading" : "denied"),
    );
  const [workerPages, setWorkerPages] = useState<Record<WorkerScopeTab, TabPage<WorkerDirectoryRow>>>(
    () => ({ recruited: emptyTabPage(), managed: emptyTabPage(), team: emptyTabPage(), all: emptyTabPage() }));
  const [workerSummary, setWorkerSummary] = useState<WorkerDirectorySummary | null>(null);
  const [submissionPage, setSubmissionPage] =
    useState<TabPage<IntakeBatchListItem>>(emptyTabPage);
  const [batchScope, setBatchScope] = useState<IntakeBatchScope>("own");
  const [batchOnlyPending, setBatchOnlyPending] = useState(false);
  const [batchSearch, setBatchSearch] = useState("");
  const [canViewAllBatches, setCanViewAllBatches] = useState(false);
  const [selectedBatchSubmissionId, setSelectedBatchSubmissionId] = useState<string | null>(null);
  const [batchDetailRefreshSeq, setBatchDetailRefreshSeq] = useState(0);
  const [cancelPendingTarget, setCancelPendingTarget] = useState<CancelPendingIntakeTarget | null>(null);
  const [adminDeleteTarget, setAdminDeleteTarget] = useState<AdminDeleteEpisodeTarget | null>(null);
  const adminDeleteOpenerRef = useRef<HTMLElement | null>(null);
  const batchDetailOpenerRef = useRef<HTMLElement | null>(null);
  const cancelPendingOpenerRef = useRef<HTMLElement | null>(null);
  const submissionQueryGeneration = useRef(0);
  const batchSearchInputId = useId();

  useEffect(() => {
    if (appliedPropDeepLinkRef.current === propDeepLinkSignature) return;
    appliedPropDeepLinkRef.current = propDeepLinkSignature;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const nextPageTab: WorkerPageTab =
        initialPageTab === "crm-handoff" ||
        initialPageTab === "review-holds"
          ? initialPageTab
          : "workers";
      const nextOnlyUnattached = initialPageTab === "profiles";
      const nextEffectivePageTab: WorkerPageTab =
        (nextPageTab === "review-holds" && !effectiveCanManageReviewHolds) ||
        (nextPageTab === "crm-handoff" && crmHandoffAccessDenied)
          ? "workers"
          : nextPageTab;
      const nextScopeTab =
        initialScope && tabs.includes(initialScope) ? initialScope : tab;
      const nextFilters: WorkerDirectoryFilters = {
        ...EMPTY_WORKER_DIRECTORY_FILTERS,
        ...(initialProjectId ? { projectId: initialProjectId } : {}),
        ...(initialEntryId ? { entryId: initialEntryId } : {}),
        ...(initialWorkerId ? { workerId: initialWorkerId } : {}),
        ...(initialFirstWorkDateFrom ? { firstWorkDateFrom: initialFirstWorkDateFrom } : {}),
        ...(initialFirstWorkDateTo ? { firstWorkDateTo: initialFirstWorkDateTo } : {}),
      };
      const nextIntake = initialIntakeConfirmationStatus ?? "";
      if (typeof window !== "undefined") {
        const nextSearch = buildWorkerDirectoryUrlSearch({
          pageTab: nextEffectivePageTab,
          tab: nextScopeTab,
          onlyUnattached: nextOnlyUnattached,
          projectId: nextFilters.projectId,
          entryId: nextFilters.entryId ?? "",
          workerId: nextFilters.workerId ?? "",
          intakeConfirmationStatus: nextIntake,
          firstWorkDateFrom: nextFilters.firstWorkDateFrom ?? "",
          firstWorkDateTo: nextFilters.firstWorkDateTo ?? "",
        });
        lastSyncedUrlRef.current =
          window.location.pathname + (nextSearch ? "?" + nextSearch : "");
      }
      setWorkerSummary(null);
      setCccdSearch({ status: "idle" });
      setOnlyUnattached(nextOnlyUnattached);
      setPageTab(nextPageTab);
      if (initialScope && tabs.includes(initialScope)) {
        setTab(initialScope);
        setWorkerPages((pages) => ({ ...pages, [initialScope]: resetTabPage() }));
      }
      setFilters(nextFilters);
      setIntakeConfirmationStatus(nextIntake);
    });
    return () => {
      cancelled = true;
    };
  }, [
    propDeepLinkSignature,
    initialPageTab,
    initialScope,
    initialProjectId,
    initialEntryId,
    initialWorkerId,
    initialIntakeConfirmationStatus,
    initialFirstWorkDateFrom,
    initialFirstWorkDateTo,
    effectiveCanManageReviewHolds,
    crmHandoffAccessDenied,
    tab,
    tabs,
  ]);
  const notify = useNotify();
  const [conflict, setConflict] = useState<string | null>(null);
  const [drawerRow, setDrawerRow] = useState<WorkerDirectoryRow | null>(null);
  const [drawerMode, setDrawerMode] = useState<"proposal" | "correction">("proposal");
  /** W2S1: mot dialog chi tiet NLĐ dung chung cho moi danh sach; khong route thu hai. */
  const [detailRow, setDetailRow] = useState<WorkerDirectoryRow | null>(null);
  const [rootDetailItem, setRootDetailItem] = useState<RootProfileSearchResultItem | null>(null);
  const [openingRootDetailWorkerId, setOpeningRootDetailWorkerId] = useState<string | null>(null);
  const [rootProfileRowPatches, setRootProfileRowPatches] = useState<
    Record<string, Partial<RootProfileSearchResultItem>>
  >({});
  const [rootSearchRefreshSeq, setRootSearchRefreshSeq] = useState(0);
  const [resetPasswordRow, setResetPasswordRow] = useState<
    Pick<WorkerDirectoryRow, "entry_id" | "entry_version" | "display_name"> | null
  >(null);
  const [editUsernameTarget, setEditUsernameTarget] =
    useState<WorkerAccountUsernameDialogTarget | null>(null);
  const editUsernameOpenerRef = useRef<HTMLElement | null>(null);
  const [busyRequestId, setBusyRequestId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [dateFilterResetSeq, setDateFilterResetSeq] = useState(0);
  const [dateFilterValidity, setDateFilterValidity] = useState({ from: true, to: true });
  const [quickOffboardingMode, setQuickOffboardingMode] = useState(false);
  const [quickOffboardingIds, setQuickOffboardingIds] = useState<Set<string>>(() => new Set());
  const [quickOffboardingOpen, setQuickOffboardingOpen] = useState(false);
  const [quickOffboardingReason, setQuickOffboardingReason] = useState("");
  const [quickOffboardingBusy, setQuickOffboardingBusy] = useState(false);
  const [quickOffboardingProgress, setQuickOffboardingProgress] = useState(0);
  const [permanentOver90dOpen, setPermanentOver90dOpen] = useState(false);
  const [loanDecisionBusyEntryId, setLoanDecisionBusyEntryId] = useState<string | null>(null);
  const [catalogs, setCatalogs] = useState<Record<string, DraftCatalog>>({});
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  /** Radix Dialog khong tu tra focus khi khong dung Dialog.Trigger. */
  const drawerOpenerRef = useRef<HTMLElement | null>(null);
  const detailOpenerRef = useRef<HTMLElement | null>(null);
  const rootDetailOpenSeqRef = useRef(0);
  useEffect(() => () => { rootDetailOpenSeqRef.current += 1; }, []);
  const resetPasswordOpenerRef = useRef<HTMLElement | null>(null);
  const quickOffboardingOpenerRef = useRef<HTMLElement | null>(null);
  const permanentOver90dOpenerRef = useRef<HTMLElement | null>(null);
  const filterId = useId();
  const providerTypeFilterId = useId();
  const firstWorkDateFromId = useId();
  const firstWorkDateToId = useId();
  const projectFilterId = useId();
  const recruiterFilterId = useId();
  const laborTypeFilterId = useId();
  const searchId = useId();
  const workerQueryGeneration = useRef(0);
  const today = hcmTodayDate();
  const filterCatalog = catalogs[today];
  const projectFilterOptions = useMemo<CatalogFilterOption[]>(
    () => (filterCatalog?.projects ?? []).map((project) => ({
      id: project.project_id, label: project.display_name, keywords: project.project_id,
    })),
    [filterCatalog],
  );
  const recruiterFilterOptions = useMemo<CatalogFilterOption[]>(
    () => (filterCatalog?.recruiters ?? []).map((recruiter) => ({
      id: recruiter.recruiter_id,
      label: recruiter.label,
      keywords: `${recruiter.display_name} ${recruiter.personnel_code ?? ""}`,
    })),
    [filterCatalog],
  );
  const laborTypeFilterOptions = useMemo(
    () => sortedActiveLaborTypes(filterCatalog?.labor_types),
    [filterCatalog],
  );

  const catalogFor = useCallback((date: string) => catalogs[date], [catalogs]);
  const ensureCatalog = useCallback((date: string): Promise<DraftCatalog> => {
    const cached = catalogs[date];
    if (cached) return Promise.resolve(cached);
    return fetch(API + "/catalog?effective_date=" + encodeURIComponent(date), {
      headers: { accept: "application/json" },
    })
      .then(async (response) => ({ status: response.status, body: await readJson(response) }))
      .then((result) => {
        if (result.status === 403) throw new Error(CATALOG_DENIED);
        const parsed = result.status === 200
          ? parseDirectEntryCatalogResponse(result.body, date) : null;
        if (parsed === null) throw new Error(CATALOG_UNAVAILABLE);
        setCatalogs((current) => ({ ...current, [date]: parsed }));
        return parsed;
      });
  }, [catalogs]);

  useEffect(() => {
    if (
      activePageTab !== "workers" ||
      tab === null ||
      tab === "uploader" ||
      !mayReadCatalog ||
      filterCatalog !== undefined
    ) {
      return;
    }
    let active = true;
    ensureCatalog(today).then(
      () => { if (active) setFilterCatalogState("ready"); },
      (error: unknown) => {
        if (active) setFilterCatalogState(
          error instanceof Error && error.message === CATALOG_DENIED ? "denied" : "unavailable");
      },
    );
    return () => { active = false; };
  }, [activePageTab, tab, mayReadCatalog, filterCatalog, ensureCatalog, today]);

  useEffect(() => {
    if (!effectiveCanManageReviewHolds) return;
    const controller = new AbortController();
    fetch("/api/direct-entry/worker-profiles/review-holds?status=OPEN&limit=1&offset=0", {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
      headers: { accept: "application/json" },
    })
      .then(async (response) => {
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          setReviewHoldsAccessDenied(true);
          setReviewHoldsOpenCount(null);
          return;
        }
        if (response.status !== 200) return;
        const payload = await readJson(response);
        if (controller.signal.aborted) return;
        const openCount = readReviewHoldsOpenCount(payload);
        if (openCount !== null) {
          setReviewHoldsOpenCount(openCount);
        }
      })
      .catch(() => {
        // Keep tab visible on transient network failure; panel surfaces errors when opened.
      });
    return () => {
      controller.abort();
    };
  }, [effectiveCanManageReviewHolds]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(CRM_HANDOFFS_ENDPOINT, {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
      headers: { accept: "application/json" },
    })
      .then(async (response) => {
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          setCrmHandoffCount(0);
          if (response.status === 401 || response.status === 403) {
            setCrmHandoffAccessDenied(true);
          }
          return;
        }
        if (response.status !== 200) return;
        const payload = await readJson(response);
        if (controller.signal.aborted) return;
        const parsed = parseCrmPendingHandoffsResponse(payload);
        setCrmHandoffCount(parsed.actionable_total_count);
      })
      .catch(() => {
        // Fail-open on transient network error; panel surfaces errors when opened.
      });
    return () => {
      controller.abort();
    };
  }, []);

  /* ---------- fetchers (khong setState) ---------- */

  const fetchWorkers = useCallback(async (
    scope: WorkerScopeTab,
    workerFilters: WorkerDirectoryFilters,
    cursor: string | null,
    confirmationStatus: "" | WorkerDirectoryIntakeConfirmationStatus = "",
    borrowedOnly = false,
    hasAccountOnly = false,
  ): Promise<FetchOutcome<WorkerDirectoryRow>> => {
    const dateError = validateWorkerDirectoryDateRange(workerFilters);
    if (dateError !== null) {
      return { ok: false, state: "error", message: dateError };
    }
    let queryString = workersQuery({
      scope, ...workerFilters, cursor,
    });
    if (confirmationStatus === "PENDING" || confirmationStatus === "CONFIRMED") {
      queryString += "&intake_confirmation_status=" + encodeURIComponent(confirmationStatus);
    }
    if (borrowedOnly && !queryString.includes("borrowed_id_only=")) {
      queryString += "&borrowed_id_only=true";
    }
    if (hasAccountOnly && !queryString.includes("has_worker_account_only=")) {
      queryString += "&has_worker_account_only=true";
    }
    const response = await fetch(API + "/workers" + queryString,
      { headers: { accept: "application/json" } });
    const payload = await readJson(response);
    if (response.status !== 200) {
      return httpFailure(response.status);
    }
    const parsed = parseWorkerPageResponse(payload, { scope, page_size: WORKER_PAGE_SIZE });
    if (parsed === null) return { ok: false, state: "error", message: workerListErrorMessage(200) };
    return { ok: true, page: { items: parsed.items, next_cursor: parsed.next_cursor,
      has_more: parsed.has_more, summary: parsed.summary } };
  }, []);

  const fetchSubmissions = useCallback(async (
    cursor: string | null,
  ): Promise<FetchOutcome<IntakeBatchListItem>> => {
    const response = await fetch(
      API +
        "/intake-batches" +
        intakeBatchesQuery({
          scope: batchScope,
          onlyPending: batchOnlyPending,
          search: batchSearch,
          cursor,
        }),
      { headers: { accept: "application/json" } },
    );
    const payload = await readJson(response);
    if (response.status !== 200) return httpFailure(response.status);
    const parsed = parseIntakeBatchPageResponse(payload, { page_size: WORKER_PAGE_SIZE });
    if (parsed === null) return { ok: false, state: "error", message: workerListErrorMessage(200) };
    return {
      ok: true,
      page: {
        items: parsed.items,
        next_cursor: parsed.next_cursor,
        has_more: parsed.has_more,
        is_full_admin: parsed.is_full_admin,
      },
    };
  }, [batchScope, batchOnlyPending, batchSearch]);

  /* ---------- appliers ---------- */

  const syncSessionPermissions = useCallback(async (
    revokedTab: WorkerOperationsTab,
    denialMessage: string | null,
  ): Promise<void> => {
    const response = await fetch(API + "/session", {
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    }).catch(() => null);
    if (response === null) return;
    if (response.status === 401 || response.status === 403) {
      setSessionPermissionOverride({
        baseKey: propAllowedTabsKey,
        allowedTabs: [],
        canReadCatalog: false,
        canUploadDocuments: false,
      });
      setFilterCatalogState("denied");
      return;
    }
    if (response.status !== 200) return;
    const sessionBody = await readJson(response);
    const parsed = parseSessionWorkerPermissionsResponse(sessionBody);
    if (parsed === null) return;
    const sessionActor =
      typeof sessionBody === "object" &&
      sessionBody !== null &&
      !Array.isArray(sessionBody) &&
      typeof (sessionBody as { actor?: unknown }).actor === "object" &&
      (sessionBody as { actor?: unknown }).actor !== null
        ? ((sessionBody as { actor: { capabilities?: unknown } }).actor)
        : null;
    const nextCanUploadDocuments =
      Array.isArray(sessionActor?.capabilities) &&
      sessionActor.capabilities.includes("document_upload");
    const effectiveAllowed = parsed.allowedTabs.filter((item) => item !== revokedTab);
    setSessionPermissionOverride({
      baseKey: propAllowedTabsKey,
      allowedTabs: effectiveAllowed,
      canReadCatalog: parsed.canReadCatalog,
      canUploadDocuments: nextCanUploadDocuments,
    });
    if (!parsed.canReadCatalog) {
      setFilterCatalogState("denied");
    }
    setWorkerPages((currentWorkerPages) => {
      const reconciled = reconcileWorkerOperationsPermissions(
        {
          allowedTabs: effectiveAllowed,
          activeTab: revokedTab,
          workerPages: currentWorkerPages,
          submissionPage: emptyTabPage(),
          workerSummary: null,
        },
        {
          nextAllowedTabs: effectiveAllowed,
          preserveDeniedActiveTab: true,
          denialMessage: denialMessage ?? undefined,
        },
      );
      return { ...reconciled.workerPages };
    });
    if (!effectiveAllowed.includes("uploader") && revokedTab !== "uploader") {
      setSubmissionPage(emptyTabPage());
    }
  }, [propAllowedTabsKey]);

  const applyWorkerPage = useCallback((
    scope: WorkerScopeTab, outcome: FetchOutcome<WorkerDirectoryRow>, append: boolean,
  ) => {
    const snap = latestSyncSnapshotRef.current;
    const isNarrowFiltered =
      snap.filters.projectId.trim() !== "" || (snap.filters.entryId ?? "").trim() !== "";
    if (outcome.ok) {
      setWorkerSummary(outcome.page.summary ?? null);
    } else if (!append || outcome.state === "denied") {
      setWorkerSummary(null);
    }
    const deniedMessage = isNarrowFiltered
      ? "Bạn không có quyền xem dự án hoặc đợt làm việc đang lọc."
      : outcome.ok
        ? null
        : outcome.message;
    if (!outcome.ok && outcome.state === "denied") {
      setDrawerRow(null);
      setDetailRow(null);
      if (!isNarrowFiltered) {
        setRevokedTabs((current) => (current.includes(scope) ? current : [...current, scope]));
        void syncSessionPermissions(scope, outcome.message);
      }
    }
    setWorkerPages((pages) => ({
      ...pages,
      [scope]: outcome.ok
        ? applyPage(pages[scope], outcome.page, workerRowKey, append)
        : failLoad(pages[scope], outcome.state, deniedMessage),
    }));
  }, [syncSessionPermissions]);

  const applySubmissionPage = useCallback((
    outcome: FetchOutcome<IntakeBatchListItem>, append: boolean,
  ) => {
    if (outcome.ok && typeof outcome.page.is_full_admin === "boolean") {
      setCanViewAllBatches(outcome.page.is_full_admin);
    }
    if (!outcome.ok && outcome.state === "denied") {
      setRevokedTabs((current) => (current.includes("uploader") ? current : [...current, "uploader"]));
      void syncSessionPermissions("uploader", outcome.message);
    }
    setSubmissionPage((page) => outcome.ok
      ? applyPage(page, outcome.page, submissionRowKey, append)
      : failLoad(page, outcome.state, outcome.message));
  }, [syncSessionPermissions]);

  /* ---------- bidirectional URL query sync (S3-02/03) ---------- */

  useEffect(() => {
    latestSyncSnapshotRef.current = {
      tab,
      activePageTab,
      onlyUnattached,
      hasWorkerAccountOnly,
      filters,
      intakeConfirmationStatus,
      effectiveCanManageReviewHolds,
      crmHandoffAccessDenied,
    };
  }, [tab, activePageTab, onlyUnattached, hasWorkerAccountOnly, filters, intakeConfirmationStatus, effectiveCanManageReviewHolds, crmHandoffAccessDenied]);

  useEffect(() => {
    const applyFromLocation = (event?: Event) => {
      if (typeof window === "undefined") return;
      const isPopState = event?.type === "popstate";
      const parsed = readWorkerDirectoryQueryFromSearch(window.location.search);
      const snapshot = latestSyncSnapshotRef.current;
      const nextTab =
        parsed.scope && tabs.includes(parsed.scope) ? parsed.scope : snapshot.tab;
      if (parsed.scope && tabs.includes(parsed.scope)) {
        setTab(parsed.scope);
      }
      const parsedPageTab: WorkerPageTab | undefined =
        parsed.tab === "crm-handoff"
          ? "crm-handoff"
          : parsed.tab === "review-holds"
            ? "review-holds"
            : parsed.tab === "workers" || parsed.legacyProfilesTab
              ? "workers"
              : undefined;
      const nextPageTab: WorkerPageTab = isPopState
        ? (parsedPageTab ?? "workers")
        : (parsedPageTab ?? snapshot.activePageTab);
      if (isPopState) {
        setPageTab(parsedPageTab ?? "workers");
      } else if (parsedPageTab !== undefined) {
        setPageTab(parsedPageTab);
      }
      const nextOnlyUnattached = isPopState
        ? (parsed.legacyProfilesTab === true || parsed.onlyUnattached === true)
        : (parsed.legacyProfilesTab === true
            ? true
            : parsed.onlyUnattached !== undefined
              ? parsed.onlyUnattached
              : snapshot.onlyUnattached);
      if (isPopState || parsed.legacyProfilesTab === true || parsed.onlyUnattached !== undefined) {
        setOnlyUnattached(nextOnlyUnattached);
      }
      const nextHasWorkerAccountOnly = isPopState
        ? parsed.hasWorkerAccountOnly === true
        : parsed.hasWorkerAccountOnly !== undefined
          ? parsed.hasWorkerAccountOnly
          : snapshot.hasWorkerAccountOnly;
      if (isPopState || parsed.hasWorkerAccountOnly !== undefined) {
        setHasWorkerAccountOnly(nextHasWorkerAccountOnly);
      }
      const nextIntakeConfirmationStatus = isPopState
        ? (parsed.intakeConfirmationStatus ?? "")
        : (parsed.intakeConfirmationStatus ?? snapshot.intakeConfirmationStatus);
      setIntakeConfirmationStatus((current) =>
        isPopState
          ? (parsed.intakeConfirmationStatus ?? "")
          : parsed.intakeConfirmationStatus !== undefined
            ? parsed.intakeConfirmationStatus
            : current,
      );
      const nextFilters =
        isPopState || parsed.hasDirectoryParams
          ? {
              ...snapshot.filters,
              projectId: parsed.projectId ?? "",
              entryId: parsed.entryId ?? "",
              workerId: parsed.workerId ?? "",
              firstWorkDateFrom: parsed.firstWorkDateFrom ?? "",
              firstWorkDateTo: parsed.firstWorkDateTo ?? "",
            }
          : snapshot.filters;
      setFilters((current) =>
        isPopState || parsed.hasDirectoryParams
          ? {
              ...current,
              projectId: parsed.projectId ?? "",
              entryId: parsed.entryId ?? "",
              workerId: parsed.workerId ?? "",
              firstWorkDateFrom: parsed.firstWorkDateFrom ?? "",
              firstWorkDateTo: parsed.firstWorkDateTo ?? "",
            }
          : current,
      );
      const effectivePageTab: WorkerPageTab =
        (nextPageTab === "review-holds" && !snapshot.effectiveCanManageReviewHolds) ||
        (nextPageTab === "crm-handoff" && snapshot.crmHandoffAccessDenied)
          ? "workers"
          : nextPageTab;
      const normalizedSearch = buildWorkerDirectoryUrlSearch({
        pageTab: effectivePageTab,
        tab: nextTab,
        onlyUnattached: nextOnlyUnattached,
        hasWorkerAccountOnly: nextHasWorkerAccountOnly,
        projectId: nextFilters.projectId,
        entryId: nextFilters.entryId ?? "",
        workerId: nextFilters.workerId ?? "",
        intakeConfirmationStatus: nextIntakeConfirmationStatus,
        firstWorkDateFrom: nextFilters.firstWorkDateFrom ?? "",
        firstWorkDateTo: nextFilters.firstWorkDateTo ?? "",
      });
      lastSyncedUrlRef.current =
        window.location.pathname + (normalizedSearch ? "?" + normalizedSearch : "");
    };
    let cancelled = false;
    if (!urlHydratedRef.current) {
      queueMicrotask(() => {
        if (!cancelled) {
          applyFromLocation();
          urlHydratedRef.current = true;
        }
      });
    }
    window.addEventListener("popstate", applyFromLocation);
    return () => {
      cancelled = true;
      window.removeEventListener("popstate", applyFromLocation);
    };
  }, [tabs]);

  useEffect(() => {
    if (!urlHydratedRef.current || typeof window === "undefined") return;
    const nextSearch = buildWorkerDirectoryUrlSearch({
      pageTab: activePageTab,
      tab,
      onlyUnattached,
      hasWorkerAccountOnly,
      projectId: filters.projectId,
      entryId: filters.entryId ?? "",
      workerId: filters.workerId ?? "",
      intakeConfirmationStatus,
      firstWorkDateFrom: filters.firstWorkDateFrom ?? "",
      firstWorkDateTo: filters.firstWorkDateTo ?? "",
    });
    const nextRelativeUrl = window.location.pathname + (nextSearch ? "?" + nextSearch : "");
    if (lastSyncedUrlRef.current === nextRelativeUrl) return;
    lastSyncedUrlRef.current = nextRelativeUrl;
    const currentRelativeUrl = window.location.pathname + window.location.search;
    if (nextRelativeUrl !== currentRelativeUrl) {
      window.history.replaceState(window.history.state ?? null, "", nextRelativeUrl);
    }
  }, [
    activePageTab,
    tab,
    onlyUnattached,
    hasWorkerAccountOnly,
    filters.projectId,
    filters.entryId,
    filters.workerId,
    filters.firstWorkDateFrom,
    filters.firstWorkDateTo,
    intakeConfirmationStatus,
  ]);

  const canIntakeEdit =
    mayReadCatalog ||
    actor?.capabilities.includes("entry_create") === true ||
    actor?.capabilities.includes("submission_create") === true ||
    actor?.capabilities.includes("entry_admin") === true ||
    actor?.capabilities.includes("entry_privileged_edit") === true ||
    tabs.includes("managed");
  const trimmedMainSearch = filters.search.trim();
  const isSensitiveMainSearch =
    !onlyUnattached &&
    activePageTab === "workers" &&
    tab !== null &&
    tab !== "uploader" &&
    isSensitiveWorkerSearchQuery(trimmedMainSearch);
  const isPhoneMainSearch = isSensitiveMainSearch && isPhoneLikeSearchQuery(trimmedMainSearch) && !/^[0-9]{12}$/.test(trimmedMainSearch.replace(/[\s.-]+/g, ""));
  const cccdQueryKey = isSensitiveMainSearch
    ? trimmedMainSearch.startsWith("+")
      ? "+" + trimmedMainSearch.replace(/\D+/g, "")
      : trimmedMainSearch.replace(/[\s.()-]+/g, "")
    : "";
  const activeCccdSearch: DirectoryCccdSearchState =
    isSensitiveMainSearch && cccdSearch.status !== "idle" && cccdSearch.queryKey === cccdQueryKey
      ? cccdSearch
      : isSensitiveMainSearch
        ? { status: "searching", queryKey: cccdQueryKey }
        : { status: "idle" };
  const selectedCccdProfile: RootProfileSearchResultItem | null =
    activeCccdSearch.status === "matched_single"
      ? activeCccdSearch.profile
      : activeCccdSearch.status === "matched_multiple" && activeCccdSearch.selectedWorkerId !== null
        ? (activeCccdSearch.profiles.find((p) => p.worker_id === activeCccdSearch.selectedWorkerId) ?? null)
        : null;
  const resolvedCccdWorkerId = selectedCccdProfile?.worker_id ?? "";
  const cccdSearchBlocksDirectory = isSensitiveMainSearch && resolvedCccdWorkerId === "";
  const effectiveDirectoryFilters = useMemo<WorkerDirectoryFilters>(
    () =>
      isSensitiveMainSearch
        ? {
            ...filters,
            search: "",
            workerId: resolvedCccdWorkerId,
          }
        : filters,
    [filters, isSensitiveMainSearch, resolvedCccdWorkerId],
  );

  /* ---------- effect: CCCD/phone-like search resolved strictly via POST JSON body (never GET URL) ---------- */

  useEffect(() => {
    if (!isSensitiveMainSearch || cccdQueryKey === "") return;
    const controller = new AbortController();
    const requestPayload = buildRootProfileSearchPayload(cccdQueryKey);
    fetch(API + "/worker-profiles/search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      credentials: "same-origin",
      signal: controller.signal,
      body: JSON.stringify(requestPayload),
    })
      .then(async (response) => {
        if (controller.signal.aborted) return;
        if (response.status === 403) {
          setCccdSearch({ status: "forbidden", queryKey: cccdQueryKey });
          return;
        }
        const body = await readJson(response);
        if (controller.signal.aborted) return;
        const parsed = response.status === 200 ? parseRootProfileSearchItems(body) : null;
        if (parsed === null) {
          setCccdSearch({ status: "error", queryKey: cccdQueryKey });
          return;
        }
        if (parsed.length === 0) {
          setCccdSearch({ status: "empty", queryKey: cccdQueryKey });
          return;
        }
        if (parsed.length === 1) {
          setCccdSearch({ status: "matched_single", queryKey: cccdQueryKey, profile: parsed[0] });
          return;
        }
        setCccdSearch({
          status: "matched_multiple",
          queryKey: cccdQueryKey,
          profiles: parsed,
          selectedWorkerId: null,
        });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setCccdSearch({ status: "error", queryKey: cccdQueryKey });
      });
    return () => {
      controller.abort();
    };
  }, [isSensitiveMainSearch, cccdQueryKey, cccdSearchRetryTick]);

  /* ---------- effect: global masked profile search when searching in default view with canIntakeEdit ---------- */

  const shouldRunGlobalProfileSearch =
    !onlyUnattached &&
    activePageTab === "workers" &&
    tab !== null &&
    tab !== "uploader" &&
    canIntakeEdit &&
    trimmedMainSearch !== "" &&
    !isSensitiveMainSearch;

  useEffect(() => {
    if (!shouldRunGlobalProfileSearch) return;
    const controller = new AbortController();
    const queryKey = trimmedMainSearch;
    const requestPayload = buildRootProfileSearchPayload(queryKey, {
      pageSize: ROOT_PROFILE_PAGE_SIZE,
      offset: 0,
    });
    queueMicrotask(() => {
      if (!controller.signal.aborted) {
        setSystemProfileSearch((prev) =>
          prev.status === "loading" && prev.queryKey === queryKey
            ? prev
            : { status: "loading", queryKey, items: [] },
        );
      }
    });
    fetch(API + "/worker-profiles/search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      credentials: "same-origin",
      signal: controller.signal,
      body: JSON.stringify(requestPayload),
    })
      .then(async (response) => {
        if (controller.signal.aborted) return;
        if (response.status !== 200) {
          setSystemProfileSearch({ status: "error", queryKey, items: [] });
          return;
        }
        const body = await readJson(response);
        if (controller.signal.aborted) return;
        const parsed = parseRootProfileSearchItems(body);
        if (parsed === null) {
          setSystemProfileSearch({ status: "error", queryKey, items: [] });
          return;
        }
        setSystemProfileSearch({ status: "ready", queryKey, items: parsed });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setSystemProfileSearch({ status: "error", queryKey, items: [] });
      });
    return () => {
      controller.abort();
    };
  }, [shouldRunGlobalProfileSearch, trimmedMainSearch, rootSearchRefreshSeq]);

  /* ---------- effect: page 1 cho tab hien tai (moi tab doc lap) ---------- */

  useEffect(() => {
    if (activePageTab !== "workers" || tab === null || !tabs.includes(tab)) return;
    if (onlyUnattached) return;
    let active = true;
    if (tab === "uploader") {
      const generation = submissionQueryGeneration.current;
      fetchSubmissions(null).then(
        (outcome) => { if (active && submissionQueryGeneration.current === generation) applySubmissionPage(outcome, false); },
        () => { if (active && submissionQueryGeneration.current === generation) setSubmissionPage((page) => failLoad(page, "unavailable", WORKER_LOAD_FAILED_MESSAGE)); },
      );
    } else {
      if (cccdSearchBlocksDirectory) {
        return () => { active = false; };
      }
      const scope = tab as WorkerScopeTab;
      fetchWorkers(scope, effectiveDirectoryFilters, null, intakeConfirmationStatus, borrowedIdOnly, hasWorkerAccountOnly).then(
        (outcome) => { if (active) applyWorkerPage(scope, outcome, false); },
        () => { if (active) applyWorkerPage(scope, { ok: false, state: "unavailable", message: WORKER_LOAD_FAILED_MESSAGE }, false); },
      );
    }
    return () => { active = false; };
  }, [activePageTab, onlyUnattached, tab, tabs, cccdSearchBlocksDirectory, effectiveDirectoryFilters, intakeConfirmationStatus, borrowedIdOnly, hasWorkerAccountOnly, fetchSubmissions, fetchWorkers, applySubmissionPage, applyWorkerPage]);

  /* ---------- load more ---------- */

  async function loadMore<T>(
    page: TabPage<T>, fetcher: (cursor: string | null) => Promise<FetchOutcome<T>>,
    apply: (outcome: FetchOutcome<T>, append: boolean) => void,
    isCurrent: () => boolean = () => true,
  ): Promise<void> {
    if (quickOffboardingBusy || page.cursor === null || !page.hasMore) return;
    setBusyRequestId("more");
    const outcome = await fetcher(page.cursor).catch(
      () => ({ ok: false as const, state: "unavailable" as PageState, message: WORKER_LOAD_FAILED_MESSAGE }));
    setBusyRequestId(null);
    if (!isCurrent()) return;
    if (!outcome.ok) {
      notify.error({
        title: outcome.message ?? WORKER_LOAD_FAILED_MESSAGE,
        dedupeKey: "worker-load-more-err",
      });
    }
    apply(outcome, true);
  }

  function selectTab(next: WorkerOperationsTab, focus = true) {
    if (quickOffboardingBusy || !tabs.includes(next)) return;
    if (next === tab && !onlyUnattached) {
      if (focus) tabRefs.current[tabs.indexOf(next)]?.focus();
      return;
    }
    workerQueryGeneration.current += 1;
    cancelQuickOffboarding();
    setWorkerSummary(null);
    setCccdSearch({ status: "idle" });
    setOnlyUnattached(false);
    setUnattachedTotal(null);
    setFilters({ ...EMPTY_WORKER_DIRECTORY_FILTERS });
    setIntakeConfirmationStatus("");
    setBorrowedIdOnly(false);
    setHasWorkerAccountOnly(false);
    setDateFilterResetSeq((seq) => seq + 1);
    setDateFilterValidity({ from: true, to: true });
    if (next === "uploader") {
      submissionQueryGeneration.current += 1;
      setSubmissionPage(resetTabPage());
    }
    else setWorkerPages((pages) => ({ ...pages, [next as WorkerScopeTab]: resetTabPage() }));
    setTab(next);
    if (focus) tabRefs.current[tabs.indexOf(next)]?.focus();
  }

  function toggleOnlyUnattached(nextChecked: boolean) {
    if (quickOffboardingBusy) return;
    cancelQuickOffboarding();
    setCccdSearch({ status: "idle" });
    if (nextChecked && tab === "uploader" && directoryFallbackTab !== null) {
      setTab(directoryFallbackTab);
    }
    if (!nextChecked) {
      setUnattachedTotal(null);
      if (tab !== null && tabScope(tab) !== null) {
        const scope = tabScope(tab) as WorkerScopeTab;
        workerQueryGeneration.current += 1;
        setWorkerSummary(null);
        setWorkerPages((pages) => ({ ...pages, [scope]: resetTabPage() }));
      }
    }
    setOnlyUnattached(nextChecked);
  }

  function toggleBorrowedIdOnly(nextChecked: boolean) {
    if (quickOffboardingBusy || tab === null) return;
    const scope = tabScope(tab);
    if (scope === null) return;
    workerQueryGeneration.current += 1;
    cancelQuickOffboarding();
    setWorkerSummary(null);
    setBorrowedIdOnly(nextChecked);
    setWorkerPages((pages) => ({ ...pages, [scope]: resetTabPage() }));
  }

  function toggleHasWorkerAccountOnly(nextChecked: boolean) {
    if (quickOffboardingBusy || tab === null) return;
    const scope = tabScope(tab);
    if (scope === null) return;
    workerQueryGeneration.current += 1;
    cancelQuickOffboarding();
    setWorkerSummary(null);
    setHasWorkerAccountOnly(nextChecked);
    setWorkerPages((pages) => ({ ...pages, [scope]: resetTabPage() }));
  }

  function changeIntakeConfirmationFilter(value: string) {
    if (quickOffboardingBusy || tab === null) return;
    const scope = tabScope(tab);
    if (scope === null) return;
    const normalized: "" | WorkerDirectoryIntakeConfirmationStatus =
      value === "PENDING" || value === "CONFIRMED" ? value : "";
    workerQueryGeneration.current += 1;
    cancelQuickOffboarding();
    setWorkerSummary(null);
    setIntakeConfirmationStatus(normalized);
    setWorkerPages((pages) => ({ ...pages, [scope]: resetTabPage() }));
  }

  function changeFilter(field: keyof WorkerDirectoryFilters, value: string) {
    if (quickOffboardingBusy || tab === null) return;
    const scope = tabScope(tab);
    if (scope === null) {
      if (field === "search" && onlyUnattached) {
        setFilters((curr) => ({ ...curr, search: value }));
      }
      return;
    }
    workerQueryGeneration.current += 1;
    cancelQuickOffboarding();
    setWorkerSummary(null);
    const next = updateWorkerDirectoryFilter({
      page: workerPages[scope], filters, field, value,
    });
    if (field !== "entryId" && field !== "workerId" && (next.filters.entryId || next.filters.workerId)) {
      next.filters = { ...next.filters, entryId: "", workerId: "" };
    }
    if (field === "search" && !isSensitiveWorkerSearchQuery(value)) {
      setCccdSearch({ status: "idle" });
    } else if (field === "workerId" && isSensitiveWorkerSearchQuery(next.filters.search)) {
      next.filters = { ...next.filters, search: "" };
      setCccdSearch({ status: "idle" });
    }
    setFilters(next.filters);
    setWorkerPages((pages) => ({ ...pages, [scope]: next.page }));
  }

  function clearFilters() {
    if (quickOffboardingBusy || tab === null) return;
    const scope = tabScope(tab);
    workerQueryGeneration.current += 1;
    cancelQuickOffboarding();
    setWorkerSummary(null);
    setCccdSearch({ status: "idle" });
    setOnlyUnattached(false);
    setUnattachedTotal(null);
    setFilters({ ...EMPTY_WORKER_DIRECTORY_FILTERS });
    setIntakeConfirmationStatus("");
    setBorrowedIdOnly(false);
    setHasWorkerAccountOnly(false);
    setDateFilterResetSeq((seq) => seq + 1);
    setDateFilterValidity({ from: true, to: true });
    if (scope !== null) {
      setWorkerPages((pages) => ({ ...pages, [scope]: resetTabPage() }));
    }
  }

  const workerPageGeneration = workerQueryGeneration.current;
  const submissionPageGeneration = submissionQueryGeneration.current;

  async function reload(): Promise<void> {
    if (quickOffboardingBusy || tab === null || !tabs.includes(tab)) return;
    setConflict(null);
    cancelQuickOffboarding();
    if (tab === "uploader") {
      submissionQueryGeneration.current += 1;
      const generation = submissionQueryGeneration.current;
      setSubmissionPage(resetTabPage());
      const outcome = await fetchSubmissions(null).catch(
        () => ({ ok: false as const, state: "unavailable" as PageState, message: WORKER_LOAD_FAILED_MESSAGE }));
      if (generation === submissionQueryGeneration.current) applySubmissionPage(outcome, false);
    } else {
      const scope = tab as WorkerScopeTab;
      if (cccdSearchBlocksDirectory) {
        setWorkerSummary(null);
        setCccdSearchRetryTick((tick) => tick + 1);
        return;
      }
      const dateError = validateWorkerDirectoryDateRange(effectiveDirectoryFilters);
      if (dateError !== null) {
        setWorkerSummary(null);
        setWorkerPages((pages) => ({
          ...pages,
          [scope]: failLoad(emptyTabPage(), "error", dateError),
        }));
        return;
      }
      workerQueryGeneration.current += 1;
      const generation = workerQueryGeneration.current;
      setWorkerSummary(null);
      setWorkerPages((pages) => ({ ...pages, [scope]: resetTabPage() }));
      const outcome = await fetchWorkers(scope, effectiveDirectoryFilters, null, intakeConfirmationStatus, borrowedIdOnly, hasWorkerAccountOnly).catch(
        () => ({ ok: false as const, state: "unavailable" as PageState, message: WORKER_LOAD_FAILED_MESSAGE }));
      if (generation === workerQueryGeneration.current) applyWorkerPage(scope, outcome, false);
    }
  }

  function onTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number): void {
    if (tabs.length === 0) return;
    const last = tabs.length - 1;
    let next = -1;
    if (event.key === "ArrowRight") next = index === last ? 0 : index + 1;
    else if (event.key === "ArrowLeft") next = index === 0 ? last : index - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    if (next < 0) return;
    event.preventDefault();
    selectTab(tabs[next]);
  }

  const pushHistorySearch = useCallback((nextSearch: string) => {
    if (typeof window === "undefined") return;
    const nextRelativeUrl = window.location.pathname + (nextSearch ? "?" + nextSearch : "");
    const currentRelativeUrl = window.location.pathname + window.location.search;
    if (
      nextRelativeUrl !== currentRelativeUrl &&
      typeof window.history?.pushState === "function"
    ) {
      lastSyncedUrlRef.current = nextRelativeUrl;
      window.history.pushState(window.history.state ?? null, "", nextRelativeUrl);
    }
  }, []);

  const directoryFallbackTab = resolveInitialWorkerTab(
    tabs.filter((value) => tabScope(value) !== null),
  );
  const directoryTargetTab = tab !== null && tabScope(tab) !== null ? tab : directoryFallbackTab;

  function selectPageTab(nextPageTab: WorkerPageTab, focus = true): void {
    if (quickOffboardingBusy) return;
    if (nextPageTab === "review-holds" && !effectiveCanManageReviewHolds) return;
    if (nextPageTab === "crm-handoff" && crmHandoffAccessDenied) return;
    if (nextPageTab === activePageTab) {
      if (focus) pageTabRefs.current[pageTabs.indexOf(nextPageTab)]?.focus();
      return;
    }
    cancelQuickOffboarding();
    rootDetailOpenSeqRef.current += 1;
    setOpeningRootDetailWorkerId(null);
    const nextSearch = buildWorkerDirectoryUrlSearch({
      pageTab: nextPageTab,
      tab,
      onlyUnattached,
      projectId: filters.projectId,
      entryId: filters.entryId ?? "",
      workerId: filters.workerId ?? "",
      intakeConfirmationStatus,
    });
    pushHistorySearch(nextSearch);
    setPageTab(nextPageTab);
    if (focus) pageTabRefs.current[pageTabs.indexOf(nextPageTab)]?.focus();
  }

  function onPageTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number): void {
    if (pageTabs.length === 0) return;
    const last = pageTabs.length - 1;
    let next = -1;
    if (event.key === "ArrowRight") next = index === last ? 0 : index + 1;
    else if (event.key === "ArrowLeft") next = index === 0 ? last : index - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    if (next < 0) return;
    event.preventDefault();
    selectPageTab(pageTabs[next]);
  }

  function handleOpenEntryFromBatch(entryId: string): void {
    if (quickOffboardingBusy || directoryTargetTab === null) return;
    const targetScope = tabScope(directoryTargetTab) as WorkerScopeTab;
    workerQueryGeneration.current += 1;
    cancelQuickOffboarding();
    setWorkerSummary(null);
    setCccdSearch({ status: "idle" });
    setOnlyUnattached(false);
    setUnattachedTotal(null);
    const nextFilters: WorkerDirectoryFilters = {
      ...EMPTY_WORKER_DIRECTORY_FILTERS,
      entryId,
    };
    const nextSearch = buildWorkerDirectoryUrlSearch({
      pageTab: "workers",
      tab: directoryTargetTab,
      onlyUnattached: false,
      projectId: "",
      entryId,
      workerId: "",
      intakeConfirmationStatus: "",
    });
    pushHistorySearch(nextSearch);
    if (directoryTargetTab !== tab) {
      setTab(directoryTargetTab);
    }
    setIntakeConfirmationStatus("");
    setBorrowedIdOnly(false);
    setHasWorkerAccountOnly(false);
    setFilters(nextFilters);
    setWorkerPages((pages) => ({ ...pages, [targetScope]: resetTabPage() }));
    setPageTab("workers");
  }

  function handlePendingIntakeCancelled(): void {
    setCancelPendingTarget(null);
    setBatchDetailRefreshSeq((seq) => seq + 1);
    setWorkerSummary(null);
    setWorkerPages({
      recruited: emptyTabPage(),
      managed: emptyTabPage(),
      team: emptyTabPage(),
      all: emptyTabPage(),
    });
    submissionQueryGeneration.current += 1;
    setSubmissionPage(resetTabPage());
    if (tab === "uploader") {
      const generation = submissionQueryGeneration.current;
      void fetchSubmissions(null).then(
        (outcome) => {
          if (submissionQueryGeneration.current === generation) applySubmissionPage(outcome, false);
        },
        () => {
          if (submissionQueryGeneration.current === generation) {
            setSubmissionPage((page) => ({ ...page, state: "unavailable", message: WORKER_LOAD_FAILED_MESSAGE }));
          }
        },
      );
    } else if (tab !== null && tabScope(tab) !== null && !cccdSearchBlocksDirectory) {
      const currentScope = tab as WorkerScopeTab;
      workerQueryGeneration.current += 1;
      const generation = workerQueryGeneration.current;
      void fetchWorkers(currentScope, effectiveDirectoryFilters, null, intakeConfirmationStatus, borrowedIdOnly, hasWorkerAccountOnly).then(
        (outcome) => {
          if (workerQueryGeneration.current === generation) {
            applyWorkerPage(currentScope, outcome, false);
          }
        },
        () => {
          if (workerQueryGeneration.current === generation) {
            applyWorkerPage(
              currentScope,
              { ok: false, state: "unavailable", message: WORKER_LOAD_FAILED_MESSAGE },
              false,
            );
          }
        },
      );
    }
  }

  function handleFilterByRootWorkerId(workerId: string): void {
    if (quickOffboardingBusy || directoryTargetTab === null) return;
    const targetScope = tabScope(directoryTargetTab) as WorkerScopeTab;
    workerQueryGeneration.current += 1;
    cancelQuickOffboarding();
    setWorkerSummary(null);
    setCccdSearch({ status: "idle" });
    setOnlyUnattached(false);
    setUnattachedTotal(null);
    const nextFilters: WorkerDirectoryFilters = {
      ...filters,
      workerId,
      entryId: "",
      ...(isSensitiveWorkerSearchQuery(filters.search) ? { search: "" } : {}),
    };
    const nextSearch = buildWorkerDirectoryUrlSearch({
      pageTab: "workers",
      tab: directoryTargetTab,
      onlyUnattached: false,
      projectId: nextFilters.projectId,
      entryId: "",
      workerId,
      intakeConfirmationStatus,
    });
    pushHistorySearch(nextSearch);
    if (directoryTargetTab !== tab) {
      setTab(directoryTargetTab);
    }
    setFilters(nextFilters);
    setWorkerPages((pages) => ({ ...pages, [targetScope]: resetTabPage() }));
    setPageTab("workers");
  }

  async function handleViewRootProfileDetail(
    item: RootProfileSearchResultItem,
    opener: HTMLElement | null,
    options?: { probeEpisodes?: boolean },
  ): Promise<void> {
    const seq = ++rootDetailOpenSeqRef.current;
    detailOpenerRef.current = opener;

    if (item.in_my_scope !== false && (item.episode_count > 0 || options?.probeEpisodes)) {
      const lookupScopes = resolveRootProfileEpisodeLookupScopes(tabs, directoryTargetTab);
      if (lookupScopes.length > 0) {
        setOpeningRootDetailWorkerId(item.worker_id);
        let latestRow: WorkerDirectoryRow | null = null;
        for (const lookupScope of lookupScopes) {
          const outcome = await fetchWorkers(
            lookupScope,
            { ...EMPTY_WORKER_DIRECTORY_FILTERS, workerId: item.worker_id },
            null,
            "",
          ).catch(() => null);
          if (rootDetailOpenSeqRef.current !== seq) return;
          if (outcome && outcome.ok) {
            if (outcome.page.items.length > 0) {
              latestRow = outcome.page.items[0];
              break;
            }
            if (lookupScope === "all") break;
          }
        }
        if (rootDetailOpenSeqRef.current !== seq) return;
        setOpeningRootDetailWorkerId(null);
        if (latestRow !== null) {
          setRootDetailItem(null);
          setDetailRow(latestRow);
          return;
        }
      }
    }

    if (rootDetailOpenSeqRef.current !== seq) return;
    setOpeningRootDetailWorkerId(null);
    setDetailRow(null);
    setRootDetailItem(item);
  }

  function handleViewCrmHandoffDetail(
    item: CrmHandoffDetailTarget,
    opener: HTMLElement | null,
  ): void {
    void handleViewRootProfileDetail(
      {
        worker_id: item.worker_id,
        worker_code: item.worker_code,
        display_name: item.full_name,
        national_id: item.national_id,
        national_id_masked: item.national_id_masked,
        episode_count: 0,
        matched_via: "LIST",
      },
      opener,
      { probeEpisodes: true },
    );
  }

  const handleReviewHoldResolved = useCallback(() => {
    setWorkerSummary(null);
    setWorkerPages({
      recruited: emptyTabPage(),
      managed: emptyTabPage(),
      team: emptyTabPage(),
      all: emptyTabPage(),
    });
  }, []);

  const scope = tab === null ? null : tabScope(tab);
  const exportScope = exportScopeForTab(tab);
  const canExportThisTab = exportScope === "all" ? canExportAll : canExport;
  const workerPage =
    scope !== null && tabs.includes(scope)
      ? workerPages[scope as WorkerScopeTab]
      : scope !== null && revokedTabs.includes(scope)
        ? workerPages[scope as WorkerScopeTab]
        : null;
  const activePage: { state: PageState; message: string | null } =
    tab === null
      ? emptyTabPage()
      : workerPage ?? submissionPage;

  function cancelQuickOffboarding(): void {
    if (quickOffboardingBusy) return;
    setQuickOffboardingMode(false);
    setQuickOffboardingIds(new Set());
    setQuickOffboardingOpen(false);
    setQuickOffboardingReason("");
  }

  function toggleQuickOffboardingWorker(entryId: string): void {
    setQuickOffboardingIds((current) => {
      const next = new Set(current);
      if (next.has(entryId)) next.delete(entryId);
      else next.add(entryId);
      return next;
    });
  }

  function markAccountProvisioned(
    entryId: string,
    verifiedLink = false,
    workerId?: string | null,
  ): void {
    let resolvedWorkerId =
      typeof workerId === "string" && workerId.trim() !== "" ? workerId.trim() : null;
    setWorkerPages((pages) => {
      if (!resolvedWorkerId && entryId) {
        for (const scope of ["recruited", "managed", "team", "all"] as const) {
          const match = pages[scope].items.find((r) => r.entry_id === entryId && r.worker_id);
          if (match?.worker_id) {
            resolvedWorkerId = match.worker_id;
            break;
          }
        }
      }
      const next = { ...pages };
      for (const scope of ["recruited", "managed", "team", "all"] as const) {
        next[scope] = {
          ...pages[scope],
          items: pages[scope].items.map((row) => {
            const sameEntry = Boolean(entryId && row.entry_id === entryId);
            const sameWorker = Boolean(resolvedWorkerId && row.worker_id === resolvedWorkerId);
            if (!sameEntry && !sameWorker) return row;
            if (verifiedLink) {
              return {
                ...row,
                worker_account_state: "EXISTS",
                worker_account_linked: true,
                can_reset_worker_password: canResetWorkerPassword,
                cccd_locked: true,
              };
            }
            return row.worker_account_state === "AVAILABLE" ? { ...row, worker_account_state: "EXISTS" } : row;
          }),
        };
      }
      return next;
    });
    if (resolvedWorkerId) {
      setCccdSearch((curr) => {
        if (curr.status === "matched_single" && curr.profile.worker_id === resolvedWorkerId) {
          return {
            ...curr,
            profile: {
              ...curr.profile,
              worker_account_state: "EXISTS",
              ...(verifiedLink
                ? {
                    worker_account_linked: true,
                    can_reset_worker_password: canResetWorkerPassword,
                  }
                : {}),
            },
          };
        }
        if (curr.status === "matched_multiple") {
          return {
            ...curr,
            profiles: curr.profiles.map((profile) =>
              profile.worker_id === resolvedWorkerId
                ? {
                    ...profile,
                    worker_account_state: "EXISTS",
                    ...(verifiedLink
                      ? {
                          worker_account_linked: true,
                          can_reset_worker_password: canResetWorkerPassword,
                        }
                      : {}),
                  }
                : profile,
            ),
          };
        }
        return curr;
      });
      const workerIdKey = resolvedWorkerId;
      setRootProfileRowPatches((curr) => ({
        ...curr,
        [workerIdKey]: {
          ...curr[workerIdKey],
          worker_account_state: "EXISTS",
          ...(verifiedLink
            ? {
                worker_account_linked: true,
                can_reset_worker_password: canResetWorkerPassword,
              }
            : {}),
        },
      }));
      setSystemProfileSearch((curr) => ({
        ...curr,
        items: curr.items.map((profile) =>
          profile.worker_id === resolvedWorkerId
            ? {
                ...profile,
                worker_account_state: "EXISTS",
                ...(verifiedLink
                  ? {
                      worker_account_linked: true,
                      can_reset_worker_password: canResetWorkerPassword,
                    }
                  : {}),
              }
            : profile,
        ),
      }));
    }
    setDetailRow((curr) => {
      if (!curr) return curr;
      const sameEntry = Boolean(entryId && curr.entry_id === entryId);
      const sameWorker = Boolean(resolvedWorkerId && curr.worker_id === resolvedWorkerId);
      if (!sameEntry && !sameWorker) return curr;
      if (verifiedLink) {
        return {
          ...curr,
          worker_account_state: "EXISTS",
          worker_account_linked: true,
          can_reset_worker_password: canResetWorkerPassword,
          cccd_locked: true,
        };
      }
      return curr.worker_account_state === "AVAILABLE"
        ? { ...curr, worker_account_state: "EXISTS" }
        : curr;
    });
  }

  async function provisionSystemProfileItem(item: RootProfileSearchResultItem): Promise<void> {
    if (
      unattachedProvisioningWorkerId !== null ||
      item.worker_account_state !== "AVAILABLE" ||
      item.in_my_scope === false
    ) {
      return;
    }
    let expectedVersion = item.version ?? null;
    if (expectedVersion === null) {
      setUnattachedProvisioningWorkerId(item.worker_id);
      const statusRes = await fetchWorkerProfileAccountStatus(item.worker_id);
      setUnattachedProvisioningWorkerId(null);
      if (!statusRes.ok) {
        notify.error({ title: sanitizeWorkerSensitiveText(statusRes.message) });
        return;
      }
      expectedVersion = statusRes.data.profile_version;
    }
    setRootProvisionDialogTarget({
      mode: "profile",
      workerId: item.worker_id,
      expectedVersion,
      displayName: item.display_name,
      workerCode: item.worker_code,
      cccdMasked: item.national_id_masked,
    });
  }

  const currentRowWorkerIds = useMemo(() => {
    const ids = new Set<string>();
    for (const row of workerPage?.items ?? []) {
      if (row.worker_id) ids.add(row.worker_id);
    }
    return ids;
  }, [workerPage]);

  const outsideListProfiles = useMemo(() => {
    if (!shouldRunGlobalProfileSearch) return [];
    if (systemProfileSearch.status !== "ready" || systemProfileSearch.queryKey !== trimmedMainSearch) {
      return [];
    }
    return systemProfileSearch.items.filter((item) => !currentRowWorkerIds.has(item.worker_id));
  }, [shouldRunGlobalProfileSearch, systemProfileSearch, trimmedMainSearch, currentRowWorkerIds]);

  async function submitQuickOffboarding(): Promise<void> {
    if (quickOffboardingBusy || workerPage === null) return;
    const reason = quickOffboardingReason.trim();
    if (reason === "" || reason.length > 4000) return;
    const selected = workerPage.items.filter((row) =>
      quickOffboardingIds.has(row.entry_id) && canSelectQuickOffboardingWorker(row));
    if (selected.length === 0) return;

    setQuickOffboardingBusy(true);
    setQuickOffboardingProgress(0);
    let succeeded = 0;
    let failureMessage: string | null = null;
    for (const row of selected) {
      const status = buildWorkStatusProposal({
        baseline: row.employment_status === null ? null : {
          status: row.employment_status,
          effective_date: row.first_work_date,
        },
        status: "OFF",
        effectiveDate: today,
        leaveReason: reason,
        today,
      });
      if (!status.ok) {
        failureMessage = proposalErrorMessage(status.code);
        break;
      }
      try {
        const response = await fetch(API + "/entries/" + encodeURIComponent(row.entry_id) +
          "/privileged-edit", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": crypto.randomUUID(),
          },
          credentials: "same-origin",
          body: JSON.stringify({
            expected_entry_version: row.entry_version,
            patch: { employment_status: status.proposal },
            reason,
          }),
        });
        const payload = await readJson(response);
        if (response.status !== 200) {
          const errorCode = typeof payload === "object" && payload !== null &&
              typeof (payload as { code?: unknown }).code === "string"
            ? (payload as { code: string }).code
            : undefined;
          failureMessage = privilegedEditErrorMessage(response.status, errorCode);
          break;
        }
        succeeded += 1;
        setQuickOffboardingProgress(succeeded);
      } catch {
        failureMessage = "Mất kết nối khi cập nhật. Hãy tải lại danh sách để kiểm tra trạng thái từng hồ sơ.";
        break;
      }
    }

    setQuickOffboardingBusy(false);
    setQuickOffboardingOpen(false);
    setQuickOffboardingMode(false);
    setQuickOffboardingIds(new Set());
    setQuickOffboardingReason("");
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT));
    }
    await reload();
    if (failureMessage !== null) {
      notify.error({
        title: succeeded > 0
          ? `Đã cho nghỉ ${succeeded}/${selected.length} NLĐ. Dừng ở lỗi: ${failureMessage}`
          : failureMessage,
        dedupeKey: "worker-quick-offboarding-err",
      });
    } else {
      notify.success({
        title: `Đã cho nghỉ ${succeeded} NLĐ.`,
        dedupeKey: "worker-quick-offboarding-done",
      });
    }
  }

  async function handleTemporaryLoanDecision(
    targetEntryId: string,
    workerName: string,
    decision: "APPROVE" | "REJECT",
  ): Promise<void> {
    if (loanDecisionBusyEntryId !== null) return;
    setLoanDecisionBusyEntryId(targetEntryId);
    try {
      const response = await fetch(
        API + "/entries/" + encodeURIComponent(targetEntryId) + "/temporary-loan/decision",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "idempotency-key": makeStableKey(),
          },
          credentials: "same-origin",
          body: JSON.stringify({ decision }),
        },
      );
      const body = await readJson(response);
      if (!response.ok) {
        const code =
          typeof body === "object" &&
          body !== null &&
          typeof (body as { code?: unknown }).code === "string"
            ? (body as { code: string }).code
            : "";
        notify.error({
          title:
            response.status === 403
              ? "Bạn không có quyền xác nhận tăng cường cho dự án chính này."
              : code === "LOAN_ALREADY_CONFIRMED" || code === "LOAN_ALREADY_REJECTED"
                ? "Đề nghị tăng cường này đã được xử lý trước đó."
                : "Không thể xử lý yêu cầu tăng cường lúc này. Vui lòng thử lại.",
          dedupeKey: "worker-loan-decision-err:" + targetEntryId,
        });
        return;
      }
      const suppressed =
        typeof body === "object" &&
        body !== null &&
        (body as { duplicate_kpi_suppressed?: unknown }).duplicate_kpi_suppressed === true;
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT));
      }
      await reload();
      notify.success({
        title:
          decision === "APPROVE"
            ? `Đã xác nhận tăng cường cho ${workerName}.${
                suppressed ? " (Không cộng công tuyển lặp trong 30 ngày cho cùng dự án.)" : ""
              }`
            : `Đã từ chối đề nghị tăng cường cho ${workerName}.`,
        dedupeKey: "worker-loan-decision-ok:" + targetEntryId,
      });
    } catch {
      notify.error({
        title: "Mất kết nối khi xử lý tăng cường. Vui lòng thử lại.",
        dedupeKey: "worker-loan-decision-net-err:" + targetEntryId,
      });
    } finally {
      setLoanDecisionBusyEntryId(null);
    }
  }

  return (
    <main
      data-bi-page-frame="true"
      className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 px-4 py-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:gap-5 sm:px-6 sm:py-6 overflow-x-clip"
    >
      <PageHeader
        title="Người lao động"
        badge={
          <StatusBadge tone="primary">
            {activePageTab === "crm-handoff"
              ? crmHandoffCount !== null
                ? `${crmHandoffCount.toLocaleString("vi-VN")} chờ tiếp nhận`
                : "Chờ tiếp nhận từ CRM"
              : activePageTab === "review-holds"
                ? reviewHoldsOpenCount !== null
                  ? `${reviewHoldsOpenCount.toLocaleString("vi-VN")} chờ xử lý`
                  : "Đối chiếu"
                : onlyUnattached
                  ? unattachedTotal !== null
                    ? `${unattachedTotal.toLocaleString("vi-VN")} hồ sơ chưa vào dự án`
                    : "Chưa vào dự án"
                  : tab === "uploader"
                    ? `${submissionPage.items.length} đợt`
                    : workerSummary !== null
                      ? `${workerSummary.total_workers.toLocaleString("vi-VN")} hồ sơ`
                      : `${workerPage?.items.length ?? 0} hồ sơ`}
          </StatusBadge>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {activePageTab === "workers" && !onlyUnattached && canExportThisTab && exportScope !== null ? (
              <div className="flex flex-col items-start gap-1 sm:items-end">
                <button type="button" className={primaryClass} onClick={() => setExportOpen(true)}>
                  Xuất Excel
                </button>
              </div>
            ) : null}
          </div>
        }
      />

      <div
        role="tablist"
        aria-label="Phân khu quản lý người lao động"
        className="flex flex-wrap gap-1 border-b border-border"
      >
        {pageTabs.map((value, index) => {
          const selected = activePageTab === value;
          const label =
            value === "workers"
              ? "Đợt làm việc"
              : value === "crm-handoff"
                ? "Chờ tiếp nhận từ CRM"
                : "Đối chiếu & chuyển dự án";
          return (
            <button
              key={value}
              ref={(element) => {
                pageTabRefs.current[index] = element;
              }}
              type="button"
              role="tab"
              id={`workers-page-tab-${value}`}
              data-testid={value === "crm-handoff" ? "workers-tab-crm-handoff" : `workers-page-tab-${value}`}
              aria-selected={selected}
              aria-controls={`workers-page-panel-${value}`}
              tabIndex={selected ? 0 : -1}
              className={
                tabClass +
                " gap-2" +
                (selected
                  ? " border-b-2 border-primary bg-primary/5 text-foreground"
                  : " text-muted hover:text-foreground")
              }
              onClick={() => selectPageTab(value, false)}
              onKeyDown={(event) => onPageTabKeyDown(event, index)}
            >
              <span>{label}</span>
              {value === "crm-handoff" && crmHandoffCount !== null ? (
                <StatusBadge
                  tone={crmHandoffCount > 0 ? "warning" : "neutral"}
                  dataTestId="workers-tab-crm-handoff-badge"
                  className={
                    selected
                      ? "border-white/35 bg-white/20 text-on-primary font-semibold dark:border-white/30 dark:bg-white/20 dark:text-on-primary"
                      : undefined
                  }
                >
                  {crmHandoffCount}
                </StatusBadge>
              ) : null}
              {value === "review-holds" && reviewHoldsOpenCount !== null ? (
                <StatusBadge
                  tone={reviewHoldsOpenCount > 0 ? "warning" : "neutral"}
                  dataTestId="workers-page-tab-review-holds-badge"
                  className={
                    selected
                      ? "border-white/35 bg-white/20 text-on-primary font-semibold dark:border-white/30 dark:bg-white/20 dark:text-on-primary"
                      : undefined
                  }
                >
                  {reviewHoldsOpenCount}
                </StatusBadge>
              ) : null}
            </button>
          );
        })}
      </div>

      <section
        role="tabpanel"
        id={`workers-page-panel-${activePageTab}`}
        aria-labelledby={`workers-page-tab-${activePageTab}`}
        data-testid={`workers-page-panel-${activePageTab}`}
        data-ui-panel-motion="true"
        className="flex flex-col gap-3.5"
      >
      {activePageTab === "workers" ? (
      <>
      <div role="tablist" aria-label="Quan hệ người lao động" className="flex flex-wrap gap-1 border-b border-border">
        {tabs.map((value, index) => (
          <button
            key={value}
            ref={(element) => { tabRefs.current[index] = element; }}
            type="button"
            role="tab"
            id={"workers-tab-" + value}
            aria-selected={tab === value}
            aria-controls={"workers-panel-" + value}
            tabIndex={tab === value ? 0 : -1}
            className={tabClass + (tab === value
              ? " border-b-2 border-primary bg-primary/5 text-foreground" : " text-muted hover:text-foreground")}
            onClick={() => selectTab(value, false)}
            onKeyDown={(event) => onTabKeyDown(event, index)}
          >
            {WORKER_OPERATIONS_TAB_LABELS[value]}
          </button>
        ))}
      </div>

      {conflict ? (
        <div role="alert"
          className={"flex flex-col gap-2 " + errorClass}>
          <span>{conflict}</span>
          <button type="button" className={buttonClass} onClick={() => void reload()}>
            Tải lại dữ liệu
          </button>
        </div>
      ) : null}

      {tab === null ? (
        <section
          role="status"
          data-testid="worker-no-usable-tabs"
          className={infoClass}
        >
          {WORKER_NO_USABLE_TAB_MESSAGE}
        </section>
      ) : (
      <section
        role="tabpanel"
        id={"workers-panel-" + tab}
        aria-labelledby={"workers-tab-" + tab}
        data-ui-panel-motion="true"
        className="flex flex-col gap-3.5"
        aria-busy={activePage.state === "loading" || activeCccdSearch.status === "searching"}
      >
        <p className="sr-only">{WORKER_OPERATIONS_TAB_HINTS[tab]}</p>

        {tab === "uploader" && !onlyUnattached ? (
          <FilterToolbar
            summary={
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {canViewAllBatches ? (
                    <div
                      role="group"
                      aria-label="Phạm vi đợt nhập liệu"
                      className="inline-flex rounded-xl border border-border bg-surface-muted p-0.5"
                    >
                      <button
                        type="button"
                        data-testid="intake-batch-scope-own"
                        className={
                          "rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors " +
                          (batchScope === "own"
                            ? "bg-primary text-white shadow-sm"
                            : "text-muted hover:text-foreground")
                        }
                        onClick={() => {
                          if (batchScope === "own") return;
                          submissionQueryGeneration.current += 1;
                          setSubmissionPage(resetTabPage());
                          setBatchScope("own");
                        }}
                      >
                        Đợt tôi đã nhập
                      </button>
                      <button
                        type="button"
                        data-testid="intake-batch-scope-all"
                        className={
                          "rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors " +
                          (batchScope === "all"
                            ? "bg-primary text-white shadow-sm"
                            : "text-muted hover:text-foreground")
                        }
                        onClick={() => {
                          if (batchScope === "all") return;
                          submissionQueryGeneration.current += 1;
                          setSubmissionPage(resetTabPage());
                          setBatchScope("all");
                        }}
                      >
                        Toàn bộ đợt nhập (mọi QLDA)
                      </button>
                    </div>
                  ) : (
                    <span className="text-sm font-semibold text-navy">
                      Danh sách đợt nhập liệu (bấm vào từng đợt để xem các hồ sơ đã nhập)
                    </span>
                  )}
                </div>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  {batchSearch.trim() !== "" || batchOnlyPending ? (
                    <button
                      type="button"
                      data-testid="intake-batch-clear-filters"
                      className={buttonClass + " whitespace-nowrap shrink-0"}
                      onClick={() => {
                        submissionQueryGeneration.current += 1;
                        setSubmissionPage(resetTabPage());
                        setBatchSearch("");
                        setBatchOnlyPending(false);
                      }}
                    >
                      Xóa bộ lọc đợt
                    </button>
                  ) : null}
                </div>
              </>
            }
          >
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex min-w-[240px] flex-1 flex-col gap-1">
                <label htmlFor={batchSearchInputId} className="text-xs font-medium text-muted">
                  Tìm kiếm đợt nhập
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id={batchSearchInputId}
                    type="search"
                    data-testid="intake-batch-search-input"
                    className={inputClass + " min-w-0 flex-1"}
                    placeholder="Tìm theo mã đợt (#...), tên NLĐ, mã NLĐ (NLD-), dự án hoặc người nhập..."
                    maxLength={100}
                    value={batchSearch}
                    onChange={(event) => {
                      submissionQueryGeneration.current += 1;
                      setSubmissionPage(resetTabPage());
                      setBatchSearch(event.target.value);
                    }}
                  />
                  {batchSearch !== "" ? (
                    <button
                      type="button"
                      className={buttonClass + " whitespace-nowrap shrink-0"}
                      onClick={() => {
                        submissionQueryGeneration.current += 1;
                        setSubmissionPage(resetTabPage());
                        setBatchSearch("");
                      }}
                    >
                      Xóa
                    </button>
                  ) : null}
                </div>
              </div>
              <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  data-testid="intake-batch-only-pending"
                  className="size-4 accent-primary"
                  checked={batchOnlyPending}
                  onChange={(event) => {
                    submissionQueryGeneration.current += 1;
                    setSubmissionPage(resetTabPage());
                    setBatchOnlyPending(event.target.checked);
                  }}
                />
                <span>Chỉ đợt có hồ sơ Chờ xác nhận</span>
              </label>
            </div>
          </FilterToolbar>
        ) : (
          <>
            {(filters.entryId ?? "").trim() !== "" ? (
              <div role="status" data-testid="worker-entry-focus-banner" className={styles.focusBanner}>
                <span>Đang hiển thị đợt làm việc cụ thể theo liên kết thông báo.</span>
                <button
                  type="button"
                  data-testid="worker-clear-entry-focus"
                  className={buttonClass}
                  onClick={() => changeFilter("entryId", "")}
                >
                  Bỏ lọc đợt cụ thể
                </button>
              </div>
            ) : null}
            {(filters.workerId ?? "").trim() !== "" && (filters.entryId ?? "").trim() === "" ? (
              <div role="status" data-testid="worker-profile-focus-banner" className={styles.focusBanner}>
                <span>Đang lọc các đợt làm việc của một hồ sơ NLĐ cụ thể.</span>
                <button
                  type="button"
                  data-testid="worker-clear-worker-focus"
                  className={buttonClass}
                  onClick={() => changeFilter("workerId", "")}
                >
                  Bỏ lọc hồ sơ NLĐ
                </button>
              </div>
            ) : null}
            <FilterToolbar
              summary={
                <>
                  <p role="status" aria-live="polite" data-testid="worker-filter-summary"
                    className="min-w-0 text-sm sm:text-base font-bold text-foreground">
                    {onlyUnattached ? (
                      unattachedTotal === null
                        ? "Đang tải hồ sơ gốc chưa vào dự án…"
                        : <>Đang lọc: <span className="text-primary">Chưa vào dự án (hồ sơ gốc)</span> — <span className="font-semibold text-primary">{unattachedTotal.toLocaleString("vi-VN")}</span> hồ sơ.{filters.search.trim() !== "" ? <> Từ khóa: “{filters.search.trim()}”.</> : null}</>
                    ) : cccdSearchBlocksDirectory ? (
                      activeCccdSearch.status === "searching"
                        ? isPhoneMainSearch
                          ? "Đang tra cứu hồ sơ theo SĐT…"
                          : "Đang tra cứu hồ sơ theo số CCCD…"
                        : activeCccdSearch.status === "matched_multiple"
                          ? `Tìm thấy ${activeCccdSearch.profiles.length} hồ sơ phù hợp — vui lòng chọn 1 hồ sơ bên dưới.`
                          : isPhoneMainSearch
                            ? "0 người lao động phù hợp theo tra cứu SĐT."
                            : "0 người lao động phù hợp theo tra cứu CCCD."
                    ) : workerSummary === null ? "Đang tính tổng theo bộ lọc…" : (
                      <>
                        Tổng số NLĐ:{" "}
                        <span className="text-red-600 dark:text-red-400">
                          {workerSummary.total_workers.toLocaleString("vi-VN")}
                        </span>{" "}
                        — trong{" "}
                        <span className="text-red-600 dark:text-red-400">
                          {workerSummary.project_count.toLocaleString("vi-VN")}
                        </span>{" "}
                        dự án và{" "}
                        <span className="text-red-600 dark:text-red-400">
                          {workerSummary.recruiter_count.toLocaleString("vi-VN")}
                        </span>{" "}
                        người tuyển; trạng thái làm việc:{" "}
                        {filters.status === "" ? "Tất cả" : workerStatusLabel(filters.status)}; nguồn tuyển:{" "}
                        {workerProviderTypeLabel(filters.providerType)}.
                        {(filters.firstWorkDateFrom ?? "") !== "" || (filters.firstWorkDateTo ?? "") !== "" ? (
                          <>
                            {" "}Ngày vào làm:{" "}
                            {(filters.firstWorkDateFrom ?? "") !== "" ? formatVnDate(filters.firstWorkDateFrom) : "…"} →{" "}
                            {(filters.firstWorkDateTo ?? "") !== "" ? formatVnDate(filters.firstWorkDateTo) : "…"}.
                          </>
                        ) : null}
                        {borrowedIdOnly ? <> Đang lọc: Mượn CCCD.</> : null}
                        {hasWorkerAccountOnly ? <> Đang lọc: Đã có tài khoản.</> : null}
                        {isSensitiveMainSearch
                          ? selectedCccdProfile
                            ? <> Hồ sơ: {selectedCccdProfile.worker_code}.</>
                            : null
                          : filters.search.trim() === ""
                            ? null
                            : <> Từ khóa: “{filters.search.trim()}”.</>}
                      </>
                    )}
                  </p>
                  <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      data-testid="worker-clear-filters"
                      className={buttonClass + " whitespace-nowrap shrink-0"}
                      disabled={
                        !onlyUnattached &&
                        !borrowedIdOnly &&
                        !hasWorkerAccountOnly &&
                        !hasActiveWorkerDirectoryFilters(filters) &&
                        intakeConfirmationStatus === "" &&
                        dateFilterValidity.from &&
                        dateFilterValidity.to
                      }
                      onClick={clearFilters}
                    >
                      Xóa bộ lọc
                    </button>
                    {!onlyUnattached && workerPage !== null && workerPage.state === "ready" ? (
                      quickOffboardingMode ? (
                        <>
                          <span role="status" className="text-sm text-muted">
                            Đã chọn {quickOffboardingIds.size} NLĐ; lựa chọn được giữ khi tải thêm.
                          </span>
                          <button type="button" className={buttonClass + " whitespace-nowrap shrink-0"}
                            disabled={quickOffboardingBusy} onClick={cancelQuickOffboarding}>
                            Hủy chọn
                          </button>
                          <button type="button" className={primaryClass + " whitespace-nowrap shrink-0"}
                            data-testid="worker-quick-offboarding-submit"
                            disabled={quickOffboardingIds.size === 0 || quickOffboardingBusy}
                            onClick={(event) => {
                              quickOffboardingOpenerRef.current = event.currentTarget;
                              setQuickOffboardingReason("");
                              setQuickOffboardingOpen(true);
                            }}>
                            Cho nghỉ
                          </button>
                        </>
                      ) : (
                        <button type="button" className={buttonClass + " whitespace-nowrap shrink-0"}
                          data-testid="worker-quick-offboarding-start"
                          onClick={(event) => {
                            quickOffboardingOpenerRef.current = event.currentTarget;
                            setQuickOffboardingIds(new Set());
                            setQuickOffboardingMode(true);
                          }}>
                          Cho nghỉ nhanh
                        </button>
                      )
                    ) : null}
                    {canAuditPermanentOver90d &&
                      !onlyUnattached &&
                      !quickOffboardingMode &&
                      workerPage !== null &&
                      workerPage.state === "ready" &&
                      tab === "all" ? (
                      <button
                        type="button"
                        className={buttonClass + " whitespace-nowrap shrink-0"}
                        data-testid="worker-permanent-over-90d-audit-btn"
                        onClick={(event) => {
                          permanentOver90dOpenerRef.current = event.currentTarget;
                          setPermanentOver90dOpen(true);
                        }}
                      >
                        Rà soát Chính thức &gt; 90 ngày
                      </button>
                    ) : null}
                  </div>
                </>
              }
            >
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-12 lg:items-end">
                <div className="min-w-0 flex flex-col gap-1 sm:col-span-2 lg:col-span-4">
                  <label htmlFor={searchId} className="text-xs font-medium text-muted">Tìm kiếm người lao động</label>
                  <div className="flex items-center gap-2 min-w-0">
                    <input id={searchId} type="search" className={inputClass + " min-w-0 flex-1"}
                      placeholder="Tìm theo tên NLĐ, tên/CCCD người cho mượn, mã NLD-/hrp-, SĐT hoặc CCCD..."
                      maxLength={100} value={filters.search}
                      onChange={(event) => changeFilter("search", event.target.value)} />
                    <button type="button" className={buttonClass + " whitespace-nowrap shrink-0"} disabled={filters.search === ""}
                      onClick={() => changeFilter("search", "")}>
                      Xóa tìm kiếm
                    </button>
                  </div>
                </div>
                <div className="min-w-0 flex flex-col gap-1 lg:col-span-2">
                  <label htmlFor={filterId} className="text-xs font-medium text-muted">Trạng thái làm việc</label>
                  <select id={filterId} className={inputClass} value={filters.status}
                    disabled={onlyUnattached}
                    onChange={(event) => changeFilter("status", event.target.value)}>
                    <option value="">Tất cả</option>
                    {WORKER_EMPLOYMENT_STATUSES.map((status) => (
                      <option key={status} value={status}>{workerStatusLabel(status)}</option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0 flex flex-col gap-1 lg:col-span-2">
                  <label htmlFor={providerTypeFilterId} className="text-xs font-medium text-muted">Nguồn tuyển</label>
                  <select
                    id={providerTypeFilterId}
                    data-testid="worker-filter-provider-type"
                    className={inputClass}
                    disabled={onlyUnattached}
                    value={filters.providerType ?? ""}
                    onChange={(event) => changeFilter("providerType", event.target.value)}
                  >
                    <option value="">Tất cả</option>
                    {WORKER_PROVIDER_TYPES.map((providerType) => (
                      <option key={providerType} value={providerType}>
                        {workerProviderTypeLabel(providerType)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0 flex flex-col gap-1 lg:col-span-2">
                  <label htmlFor={firstWorkDateFromId} className="text-xs font-medium text-muted">Từ ngày</label>
                  <VnDateField
                    id={firstWorkDateFromId}
                    data-testid="worker-filter-date-from"
                    showCalendarButton
                    calendarButtonAriaLabel="Chọn Từ ngày từ lịch"
                    resetSeq={dateFilterResetSeq}
                    disabled={onlyUnattached}
                    max={(filters.firstWorkDateTo ?? "") || undefined}
                    className={inputClass}
                    value={filters.firstWorkDateFrom ?? ""}
                    onValidityChange={(valid) =>
                      setDateFilterValidity((prev) => (prev.from === valid ? prev : { ...prev, from: valid }))
                    }
                    onChange={(iso) => changeFilter("firstWorkDateFrom", iso)}
                  />
                </div>
                <div className="min-w-0 flex flex-col gap-1 lg:col-span-2">
                  <label htmlFor={firstWorkDateToId} className="text-xs font-medium text-muted">Đến ngày</label>
                  <VnDateField
                    id={firstWorkDateToId}
                    data-testid="worker-filter-date-to"
                    showCalendarButton
                    calendarButtonAriaLabel="Chọn Đến ngày từ lịch"
                    resetSeq={dateFilterResetSeq}
                    disabled={onlyUnattached}
                    min={(filters.firstWorkDateFrom ?? "") || undefined}
                    className={inputClass}
                    value={filters.firstWorkDateTo ?? ""}
                    onValidityChange={(valid) =>
                      setDateFilterValidity((prev) => (prev.to === valid ? prev : { ...prev, to: valid }))
                    }
                    onChange={(iso) => changeFilter("firstWorkDateTo", iso)}
                  />
                </div>
                {filterCatalog && !onlyUnattached ? (
                  <>
                    <div className="min-w-0 lg:col-span-3">
                      <CatalogFilterCombobox
                        id={projectFilterId}
                        label="Dự án"
                        allLabel="Tất cả dự án"
                        placeholder="Gõ tên hoặc mã dự án"
                        options={projectFilterOptions}
                        value={filters.projectId}
                        containerClassName="relative flex min-w-0 flex-col gap-1"
                        labelClassName="text-xs font-medium text-muted"
                        inputClassName={inputClass}
                        onChange={(nextValue) => changeFilter("projectId", nextValue)}
                      />
                    </div>
                    <div className="min-w-0 lg:col-span-3">
                      <CatalogFilterCombobox
                        id={recruiterFilterId}
                        label="Người tuyển"
                        allLabel="Tất cả người tuyển"
                        placeholder="Gõ tên, mã hoặc login người tuyển"
                        options={recruiterFilterOptions}
                        value={filters.recruiterId}
                        containerClassName="relative flex min-w-0 flex-col gap-1"
                        labelClassName="text-xs font-medium text-muted"
                        inputClassName={inputClass}
                        onChange={(nextValue) => changeFilter("recruiterId", nextValue)}
                      />
                    </div>
                    <div className="min-w-0 flex flex-col gap-1 lg:col-span-3">
                      <label htmlFor={laborTypeFilterId} className="text-xs font-medium text-muted">
                        Loại hình lao động
                      </label>
                      <select
                        id={laborTypeFilterId}
                        data-testid="worker-filter-labor-type"
                        className={inputClass}
                        value={filters.laborType ?? ""}
                        onChange={(event) => changeFilter("laborType", event.target.value)}
                      >
                        <option value="">Tất cả</option>
                        {laborTypeFilterOptions.map((option) => (
                          <option key={option.labor_type_key} value={option.labor_type_key}>
                            {option.display_name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                ) : null}
                <div className="min-w-0 flex flex-col gap-1 lg:col-span-3">
                  <label htmlFor={intakeConfirmationFilterId} className="text-xs font-medium text-muted">
                    Xác nhận tiếp nhận
                  </label>
                  <select
                    id={intakeConfirmationFilterId}
                    data-testid="worker-filter-intake-confirmation"
                    className={inputClass}
                    disabled={onlyUnattached}
                    value={intakeConfirmationStatus}
                    onChange={(event) => changeIntakeConfirmationFilter(event.target.value)}
                  >
                    <option value="">Tất cả</option>
                    {WORKER_INTAKE_CONFIRMATION_STATUSES.map((status) => (
                      <option key={status} value={status}>
                        {intakeConfirmationStatusUiLabel(status)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0 flex items-end sm:col-span-2 lg:col-span-4">
                  <label
                    htmlFor={onlyUnattachedFilterId}
                    className="inline-flex min-h-11 sm:min-h-10 w-full cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface px-3 text-sm font-medium text-foreground transition-colors hover:border-primary/50"
                  >
                    <input
                      id={onlyUnattachedFilterId}
                      type="checkbox"
                      data-testid="worker-filter-only-unattached"
                      className="size-4 shrink-0 accent-primary"
                      checked={onlyUnattached}
                      onChange={(event) => toggleOnlyUnattached(event.target.checked)}
                    />
                    <span>Chưa vào dự án (hồ sơ gốc)</span>
                  </label>
                </div>
                <div className="min-w-0 flex items-end sm:col-span-2 lg:col-span-3">
                  <label
                    htmlFor={borrowedIdOnlyFilterId}
                    className="inline-flex min-h-11 sm:min-h-10 w-full cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface px-3 text-sm font-medium text-foreground transition-colors hover:border-primary/50"
                  >
                    <input
                      id={borrowedIdOnlyFilterId}
                      type="checkbox"
                      data-testid="worker-filter-borrowed-id-only"
                      className="size-4 shrink-0 accent-primary"
                      disabled={onlyUnattached}
                      checked={borrowedIdOnly}
                      onChange={(event) => toggleBorrowedIdOnly(event.currentTarget.checked)}
                    />
                    <span>Đang mượn CCCD</span>
                  </label>
                </div>
                <div className="min-w-0 flex items-end sm:col-span-2 lg:col-span-5">
                  <label
                    htmlFor={hasWorkerAccountOnlyFilterId}
                    className="inline-flex min-h-11 sm:min-h-10 w-full cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface px-3 text-sm font-medium text-foreground transition-colors hover:border-primary/50"
                  >
                    <input
                      id={hasWorkerAccountOnlyFilterId}
                      type="checkbox"
                      data-testid="worker-filter-has-worker-account-only"
                      className="size-4 shrink-0 accent-primary"
                      disabled={onlyUnattached}
                      checked={hasWorkerAccountOnly}
                      onChange={(event) => toggleHasWorkerAccountOnly(event.currentTarget.checked)}
                    />
                    <span>Đã có tài khoản (App Việc làm)</span>
                  </label>
                </div>
              </div>
            </FilterToolbar>
            {filterCatalog === undefined && filterCatalogState === "loading" ? (
              <p role="status" className="text-sm text-blue-700 dark:text-blue-300">
                Đang tải bộ lọc dự án và người tuyển…
              </p>
            ) : null}
            {filterCatalogState === "denied" ? (
              <p role="status" className={infoClass}>
                Vai trò hiện tại không có quyền đọc danh mục dự án và người tuyển, nên chỉ lọc được
                theo trạng thái làm việc. Đây là giới hạn quyền, không phải lỗi hệ thống.
              </p>
            ) : null}
            {filterCatalogState === "unavailable" ? (
              <p role="alert" className={errorClass}>
                Không tải được danh mục dự án và người tuyển. Bộ lọc trạng thái vẫn hoạt động.
              </p>
            ) : null}
          </>
        )}

        {onlyUnattached ? (
          <RootProfileSearchPanel
            canFilterDirectory={directoryTargetTab !== null}
            workerPortalEnabled={workerPortalEnabled}
            canSetUsername={canManageWorkerUsername}
            openingDetailWorkerId={openingRootDetailWorkerId}
            externalRowPatches={rootProfileRowPatches}
            refreshSeq={rootSearchRefreshSeq}
            controlledQuery={filters.search}
            embeddedUnattachedMode
            onTotalChange={setUnattachedTotal}
            onSearchLoaded={() => setRootProfileRowPatches({})}
            onFilterByWorkerId={handleFilterByRootWorkerId}
            onViewProfileDetail={(item, opener) => void handleViewRootProfileDetail(item, opener)}
            onAccountProvisioned={markAccountProvisioned}
            onEditRootUsername={(item, opener) => {
              editUsernameOpenerRef.current = opener;
              setEditUsernameTarget({
                mode: "profile",
                workerId: item.worker_id,
                displayName: item.display_name,
                workerCode: item.worker_code ?? null,
              });
            }}
          />
        ) : (
        <>
        {isSensitiveMainSearch ? (
          <>
            {activeCccdSearch.status === "searching" ? (
              <p role="status" data-testid="worker-cccd-search-loading" className={infoClass}>
                {isPhoneMainSearch
                  ? "Đang tra cứu hồ sơ theo SĐT qua kênh bảo mật…"
                  : "Đang tra cứu hồ sơ theo số CCCD qua kênh bảo mật…"}
              </p>
            ) : null}
            {activeCccdSearch.status === "empty" ? (
              <p role="status" data-testid="worker-cccd-search-empty" className={infoClass}>
                {isPhoneMainSearch
                  ? "Không tìm thấy hồ sơ người lao động phù hợp với số điện thoại đã nhập."
                  : <>Không tìm thấy hồ sơ người lao động phù hợp với số CCCD/CMND đã nhập.{cccdQueryKey.length < 12 ? " Nếu tra cứu CCCD mới, vui lòng nhập đủ 12 chữ số." : ""}</>}
              </p>
            ) : null}
            {activeCccdSearch.status === "forbidden" ? (
              <p role="alert" data-testid="worker-cccd-search-forbidden" className={errorClass}>
                Tài khoản hiện tại không có quyền tra cứu hồ sơ theo số CCCD/SĐT. Vui lòng tìm theo họ tên hoặc mã người lao động (NLD- / hrp-).
              </p>
            ) : null}
            {activeCccdSearch.status === "error" ? (
              <div role="alert" data-testid="worker-cccd-search-error" className={"flex flex-col gap-2 " + errorClass}>
                <span>
                  {isPhoneMainSearch
                    ? "Không thể tra cứu hồ sơ theo SĐT lúc này. Vui lòng thử lại."
                    : "Không thể tra cứu hồ sơ theo số CCCD lúc này. Vui lòng thử lại."}
                </span>
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() => setCccdSearchRetryTick((tick) => tick + 1)}
                >
                  Thử lại
                </button>
              </div>
            ) : null}
            {activeCccdSearch.status === "matched_multiple" ? (
              <div
                role="region"
                aria-label="Chọn hồ sơ người lao động"
                data-testid="worker-cccd-search-selector"
                className={styles.rootSearchCard}
              >
                <p className="text-sm font-medium text-navy">
                  Tìm thấy {activeCccdSearch.profiles.length} hồ sơ phù hợp. Chọn 1 hồ sơ để lọc danh sách đợt làm việc:
                </p>
                <ul className={styles.rootSearchList}>
                  {activeCccdSearch.profiles.map((profile) => {
                    const isSelected = activeCccdSearch.selectedWorkerId === profile.worker_id;
                    return (
                      <li key={profile.worker_id} className={styles.rootSearchItem}>
                        <div className={styles.rootSearchMeta}>
                          <div className={styles.rootSearchBadges}>
                            <strong className="text-sm text-navy">{profile.display_name}</strong>
                            <span className="inline-flex items-center rounded-md border border-border bg-surface px-2 py-0.5 font-mono text-xs font-semibold text-navy">
                              {profile.worker_code}
                            </span>
                            <RootProfileStatusPills item={profile} />
                            {profile.in_my_scope === false ? (
                              <StatusBadge tone="neutral">Ngoài phạm vi quản lý</StatusBadge>
                            ) : null}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-xs text-muted">
                            <span>CCCD: {profile.national_id_masked ?? profile.national_id ?? "—"}</span>
                            {profile.phone ? <span>SĐT: {profile.phone}</span> : null}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            className={buttonClass}
                            disabled={openingRootDetailWorkerId === profile.worker_id}
                            onClick={(event) => void handleViewRootProfileDetail(profile, event.currentTarget)}
                          >
                            {openingRootDetailWorkerId === profile.worker_id ? "Đang mở…" : "Xem chi tiết"}
                          </button>
                          <button
                            type="button"
                            data-testid={`worker-cccd-select-${profile.worker_id}`}
                            className={isSelected ? primaryClass : buttonClass}
                            onClick={() => {
                              if (scope !== null) {
                                workerQueryGeneration.current += 1;
                                setWorkerSummary(null);
                                setWorkerPages((pages) => ({ ...pages, [scope]: resetTabPage() }));
                              }
                              setCccdSearch({
                                ...activeCccdSearch,
                                selectedWorkerId: profile.worker_id,
                              });
                            }}
                          >
                            {isSelected ? "Đang lọc hồ sơ này" : "Chọn hồ sơ"}
                          </button>
                          {profile.episode_count === 0 || profile.in_my_scope === false ? (
                            <Link
                              href={`/direct-entry?worker_id=${encodeURIComponent(profile.worker_id)}`}
                              className={primaryClass}
                            >
                              Thêm vào dự án
                            </Link>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
            {selectedCccdProfile !== null ? (
              <div role="status" data-testid="worker-cccd-search-match" className={styles.focusBanner}>
                <div className="flex flex-wrap items-center gap-2">
                  <span>
                    Đã khớp hồ sơ: <strong>{selectedCccdProfile.display_name}</strong>{" "}
                    <span className="font-mono text-xs">({selectedCccdProfile.worker_code})</span>
                    {selectedCccdProfile.national_id_masked ? (
                      <> · CCCD: <span className="font-mono text-xs">{selectedCccdProfile.national_id_masked}</span></>
                    ) : null}
                    {selectedCccdProfile.phone ? (
                      <> · SĐT: <span className="font-mono text-xs">{selectedCccdProfile.phone}</span></>
                    ) : null}
                  </span>
                  {selectedCccdProfile.episode_count === 0 ? (
                    <StatusBadge tone="warning">{WORKER_NO_PROJECT_LABEL}</StatusBadge>
                  ) : selectedCccdProfile.in_my_scope === false ? (
                    <StatusBadge tone="neutral">Ngoài phạm vi quản lý</StatusBadge>
                  ) : workerPage !== null && workerPage.state === "empty" ? (
                    <StatusBadge tone="warning">{WORKER_NO_PROJECT_LABEL}</StatusBadge>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="worker-cccd-search-detail-btn"
                    className={buttonClass}
                    disabled={openingRootDetailWorkerId === selectedCccdProfile.worker_id}
                    onClick={(event) =>
                      void handleViewRootProfileDetail(selectedCccdProfile, event.currentTarget)
                    }
                  >
                    {openingRootDetailWorkerId === selectedCccdProfile.worker_id ? "Đang mở…" : "Xem chi tiết"}
                  </button>
                  {selectedCccdProfile.episode_count === 0 ||
                  selectedCccdProfile.in_my_scope === false ||
                  (workerPage !== null && workerPage.state === "empty") ? (
                    <Link
                      href={`/direct-entry?worker_id=${encodeURIComponent(selectedCccdProfile.worker_id)}`}
                      data-testid="worker-cccd-search-attach-link"
                      className={primaryClass}
                    >
                      Thêm vào dự án
                    </Link>
                  ) : null}
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() => changeFilter("search", "")}
                  >
                    Xóa tìm kiếm
                  </button>
                </div>
              </div>
            ) : null}
          </>
        ) : null}

        {!cccdSearchBlocksDirectory && (activePage.state === "loading" || activePage.state === "idle") ? (
          <p role="status" className={infoClass}>Đang tải dữ liệu…</p>
        ) : null}
        {!cccdSearchBlocksDirectory && activePage.state === "empty" ? (
          <p role="status" className={infoClass}>
            {tab === "uploader"
              ? "Không có đợt nhập liệu nào phù hợp với bộ lọc hiện tại."
              : isSensitiveMainSearch && selectedCccdProfile !== null
                ? selectedCccdProfile.in_my_scope === false
                  ? "Hồ sơ này đang thuộc dự án ngoài phạm vi quản lý của bạn. Bạn có thể bấm Xem chi tiết hoặc Thêm vào dự án."
                  : "Hồ sơ này chưa có đợt làm việc trong phạm vi tab hiện tại."
                : filters.search.trim() === ""
                  ? "0 người lao động trong quan hệ này."
                  : "Không tìm thấy người lao động phù hợp với từ khóa và bộ lọc hiện tại."}
          </p>
        ) : null}
        {!cccdSearchBlocksDirectory && (activePage.state === "error" || activePage.state === "denied" ||
         activePage.state === "unavailable") ? (
          <div role="alert"
            className={"flex flex-col gap-2 " + errorClass}>
            <span>{activePage.message ?? "Không tải được danh sách trong quan hệ này."}</span>
            <div className="flex flex-wrap items-center gap-2">
              {filters.projectId.trim() !== "" || (filters.entryId ?? "").trim() !== "" ? (
                <button
                  type="button"
                  data-testid="worker-clear-narrow-filters"
                  className={primaryClass}
                  onClick={() => clearFilters()}
                >
                  {tab === "managed" ? "Xem tất cả dự án tôi quản lý" : "Bỏ lọc dự án / đợt"}
                </button>
              ) : null}
              <button type="button" className={buttonClass} onClick={() => void reload()}>
                Thử lại
              </button>
            </div>
          </div>
        ) : null}

        {/* P2.5-HF-R5A: "Tai them" loi thi GIU rows da tai va phai BAO cho nguoi dung. */}
        {!cccdSearchBlocksDirectory && activePage.state === "ready" && activePage.message !== null ? (
          <div role="alert" className={"flex flex-col gap-2 " + errorClass}>
            <span>{activePage.message}</span>
            <button type="button" className={buttonClass} onClick={() => void reload()}>
              Thử lại
            </button>
          </div>
        ) : null}

        {tab === "uploader" && submissionPage.state === "ready" ? (
          <>
            <SubmissionTable
              submissions={submissionPage.items}
              showCreatorName={batchScope === "all" || canViewAllBatches}
              onOpenBatch={(batchId, opener) => {
                batchDetailOpenerRef.current = opener;
                setSelectedBatchSubmissionId(batchId);
              }}
              onCancelBatchPending={(item, opener) => {
                cancelPendingOpenerRef.current = opener;
                setCancelPendingTarget({
                  submissionId: item.submission_id,
                  entryId: null,
                  pendingCountInBatch: item.pending_confirmation_count,
                  siblingPendingCount: Math.max(0, item.pending_confirmation_count - 1),
                  defaultMode: "batch",
                });
              }}
            />
            <LoadMore state={submissionPage.state} hasMore={submissionPage.hasMore}
              busy={busyRequestId === "more"}
              onLoadMore={() => void loadMore(
                submissionPage,
                fetchSubmissions,
                applySubmissionPage,
                () => tab === "uploader" && submissionQueryGeneration.current === submissionPageGeneration,
              )} />
          </>
        ) : null}
        {!cccdSearchBlocksDirectory && workerPage !== null && workerPage.state === "ready" ? (
          <>
            <WorkerTable rows={workerPage.items}
              actor={actor}
              focusedEntryId={(filters.entryId ?? "").trim()}
              workerPortalEnabled={workerPortalEnabled}
              canSetUsername={canManageWorkerUsername}
              onAccountProvisioned={markAccountProvisioned}
              onResetPassword={(row, opener) => {
                resetPasswordOpenerRef.current = opener;
                setResetPasswordRow(row);
              }}
              onEditUsername={(row, opener) => {
                editUsernameOpenerRef.current = opener;
                setEditUsernameTarget({
                  mode: "entry",
                  entryId: row.entry_id,
                  displayName: row.display_name,
                  workerCode: row.worker_code ?? null,
                });
              }}
              quickOffboardingMode={quickOffboardingMode}
              selectedQuickOffboardingIds={quickOffboardingIds}
              onToggleQuickOffboarding={toggleQuickOffboardingWorker}
              loanDecisionBusyEntryId={loanDecisionBusyEntryId}
              canDecideTemporaryLoanAsAdmin={
                canResetWorkerPassword === true ||
                (actor?.capabilities.includes("entry_admin") === true &&
                  canSeeAllWorkers === true)
              }
              onTemporaryLoanDecision={handleTemporaryLoanDecision}
              onCancelPendingIntake={(row, opener) => {
                if (!row.submission_id) return;
                cancelPendingOpenerRef.current = opener;
                const siblingPending = row.sibling_pending_intake_count ?? 0;
                setCancelPendingTarget({
                  submissionId: row.submission_id,
                  entryId: row.entry_id,
                  workerName: row.display_name,
                  employeeCode: row.employee_code,
                  projectDisplay: row.project_display,
                  pendingCountInBatch: siblingPending + 1,
                  siblingPendingCount: siblingPending,
                  defaultMode: "single",
                  allowScopeChoice: false,
                });
              }}
              onAdminDeleteEpisode={(row, opener) => {
                adminDeleteOpenerRef.current = opener;
                setAdminDeleteTarget({
                  entryId: row.entry_id,
                  entryVersion: row.entry_version,
                  displayName: row.display_name,
                  workerCode: row.worker_code ?? null,
                  employeeCode: row.employee_code,
                  projectDisplay: row.project_display,
                  firstWorkDate: row.first_work_date,
                });
              }}
              onViewDetail={(row, opener) => {
                detailOpenerRef.current = opener;
                setDetailRow(row);
              }}
              onPropose={(row, opener) => {
                drawerOpenerRef.current = opener;
                setDrawerMode("proposal");
                setDrawerRow(row);
              }}
              onCorrect={(row, opener) => {
                drawerOpenerRef.current = opener;
                setDrawerMode("correction");
                setDrawerRow(row);
              }} />
            <LoadMore state={workerPage.state} hasMore={workerPage.hasMore}
              busy={busyRequestId === "more"}
              onLoadMore={() => void loadMore(workerPage, (cursor) =>
                fetchWorkers(tab as WorkerScopeTab, effectiveDirectoryFilters, cursor, intakeConfirmationStatus, borrowedIdOnly, hasWorkerAccountOnly), (outcome, append) =>
                applyWorkerPage(tab as WorkerScopeTab, outcome, append),
              () => workerQueryGeneration.current === workerPageGeneration)} />
          </>
        ) : null}
        {outsideListProfiles.length > 0 && workerPage?.state !== "loading" ? (
          <section
            aria-labelledby="worker-system-profiles-outside-heading"
            data-testid="worker-system-profiles-outside-list"
            className={styles.rootSearchCard}
          >
            <div className={styles.rootSearchHeader}>
              <div>
                <h2 id="worker-system-profiles-outside-heading" className="text-base font-semibold text-navy">
                  Hồ sơ NLĐ trên hệ thống (ngoài danh sách hiện tại)
                </h2>
                <p className="text-xs text-muted">
                  Các hồ sơ NLĐ khớp từ khóa tìm kiếm trên hệ thống nhưng chưa hiển thị trong danh sách đợt làm việc hiện tại.
                </p>
              </div>
            </div>
            <ul className={styles.rootSearchList}>
              {outsideListProfiles.map((profile) => {
                const birthYear = formatBirthYear(profile.date_of_birth);
                const genderLabel = genderUiLabel(profile.gender);
                const cccdDisplay =
                  profile.national_id_masked ??
                  profile.national_id ??
                  (profile.worker_account_origin === "SELF_REGISTERED"
                    ? "Chưa cập nhật CCCD"
                    : "—");
                const phoneDisplay = profile.phone ?? "—";
                return (
                  <li
                    key={profile.worker_id}
                    data-testid={`system-profile-item-${profile.worker_code}`}
                    className={styles.rootSearchItem}
                  >
                    <div className={styles.rootSearchMeta}>
                      <div className={styles.rootSearchBadges}>
                        <strong className="text-sm text-navy">{profile.display_name}</strong>
                        <span className="inline-flex items-center rounded-md border border-border bg-surface px-2 py-0.5 font-mono text-xs font-semibold text-navy">
                          {profile.worker_code}
                        </span>
                        {profile.episode_count === 0 ? (
                          <StatusBadge tone="warning">{WORKER_NO_PROJECT_LABEL}</StatusBadge>
                        ) : (
                          <StatusBadge tone="neutral">Ngoài phạm vi quản lý</StatusBadge>
                        )}
                        {workerPortalEnabled && profile.in_my_scope !== false ? (
                          <RootProfileAccountStatusBadge item={profile} />
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
                        {birthYear || genderLabel ? (
                          <span>
                            {[birthYear ? `Năm sinh: ${birthYear}` : "", genderLabel].filter(Boolean).join(" · ")}
                          </span>
                        ) : null}
                        <span className="font-mono">CCCD: {cccdDisplay}</span>
                        <span className="font-mono">SĐT: {phoneDisplay}</span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid={`system-profile-detail-${profile.worker_code}`}
                        className={buttonClass}
                        disabled={openingRootDetailWorkerId === profile.worker_id}
                        aria-busy={openingRootDetailWorkerId === profile.worker_id || undefined}
                        onClick={(event) => void handleViewRootProfileDetail(profile, event.currentTarget)}
                      >
                        {openingRootDetailWorkerId === profile.worker_id ? "Đang mở…" : "Xem chi tiết"}
                      </button>
                      {workerPortalEnabled &&
                      profile.worker_account_state === "AVAILABLE" &&
                      profile.in_my_scope !== false ? (
                        <button
                          type="button"
                          data-testid={`system-profile-provision-${profile.worker_code}`}
                          className={buttonClass}
                          disabled={unattachedProvisioningWorkerId === profile.worker_id}
                          onClick={() => void provisionSystemProfileItem(profile)}
                        >
                          {unattachedProvisioningWorkerId === profile.worker_id ? "Đang tạo…" : "Tạo tài khoản"}
                        </button>
                      ) : null}
                      <Link
                        href={`/direct-entry?worker_id=${encodeURIComponent(profile.worker_id)}`}
                        data-testid={`system-profile-attach-${profile.worker_code}`}
                        className={primaryClass}
                      >
                        Thêm vào dự án
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
        </>
        )}
      </section>
      )}
      </>
      ) : activePageTab === "crm-handoff" && !crmHandoffAccessDenied ? (
        <CrmPendingHandoffsPanel
          openingDetailWorkerId={openingRootDetailWorkerId}
          onViewWorkerDetail={handleViewCrmHandoffDetail}
          onPendingCountChange={setCrmHandoffCount}
          onAccessDenied={() => {
            setCrmHandoffAccessDenied(true);
            setCrmHandoffCount(0);
          }}
        />
      ) : activePageTab === "review-holds" && effectiveCanManageReviewHolds ? (
        <WorkerReviewHoldsPanel
          embeddedInTab
          onOpenCountChange={setReviewHoldsOpenCount}
          onAccessDenied={() => setReviewHoldsAccessDenied(true)}
          onResolved={handleReviewHoldResolved}
        />
      ) : null}
      </section>

      <WorkerExportDialog
        key={exportOpen ? "export-open" : "export-closed"}
        open={exportOpen}
        scope={exportScope}
        filters={effectiveDirectoryFilters}
        onOpenChange={(open) => { if (!open) setExportOpen(false); }}
        onDone={(message) => {
          setExportOpen(false);
          notify.success({ title: message, dedupeKey: "worker-export-done" });
        }}
      />

      <ProposeDrawer
        key={drawerRow === null ? "none" : drawerRow.entry_id + ":" + drawerMode}
        row={drawerRow}
        mode={drawerMode}
        actor={actor}
        canUploadDocuments={canUploadDocuments}
        openerRef={drawerOpenerRef}
        catalogDenied={filterCatalogState === "denied"}
        catalogFor={catalogFor}
        ensureCatalog={ensureCatalog}
        onOpenChange={(open) => { if (!open) setDrawerRow(null); }}
        onSyncSuccess={() => { void reload(); }}
        onDone={(message) => {
          setDrawerRow(null);
          void reload();
          notify.success({
            title: message,
            dedupeKey: "worker-mutation:" + message,
            action: message.includes("Đã gửi yêu cầu thay đổi")
              ? {
                  label: "Mở Yêu cầu thay đổi",
                  href: "/direct-entry/change-requests",
                  dataTestId: "worker-change-request-module-link",
                }
              : undefined,
          });
        }}
        onConflict={() => {
          setDrawerRow(null);
          setConflict(WORKER_CONFLICT_MESSAGE);
          notify.warning({ title: WORKER_CONFLICT_MESSAGE, dedupeKey: "worker-conflict" });
        }}
      />

      <WorkerDetailDialog
        key={detailRow === null ? "none" : detailRow.entry_id}
        row={detailRow}
        openerRef={detailOpenerRef}
        workerPortalEnabled={workerPortalEnabled}
        onAccountProvisioned={(entryId, workerId) => markAccountProvisioned(entryId, true, workerId)}
        onProfileUpdated={() => {
          void reload();
          if (onlyUnattached || shouldRunGlobalProfileSearch) {
            setRootSearchRefreshSeq((seq) => seq + 1);
          }
        }}
        onAdminDeleteEpisode={(row) => {
          setDetailRow(null);
          setAdminDeleteTarget({
            entryId: row.entry_id,
            entryVersion: row.entry_version,
            displayName: row.display_name,
            workerCode: row.worker_code ?? null,
            employeeCode: row.employee_code,
            projectDisplay: row.project_display,
            firstWorkDate: row.first_work_date,
          });
        }}
        onOpenChange={(open) => { if (!open) setDetailRow(null); }}
      />
      <RootWorkerProfileDetailDialog
        key={rootDetailItem === null ? "root-none" : rootDetailItem.worker_id}
        item={rootDetailItem}
        openerRef={detailOpenerRef}
        workerPortalEnabled={workerPortalEnabled}
        onAccountProvisioned={(entryId, workerId) => markAccountProvisioned(entryId, true, workerId)}
        onProfileUpdated={(updated) => {
          setRootDetailItem((curr) =>
            curr && curr.worker_id === updated.worker_id
              ? {
                  ...curr,
                  display_name: updated.display_name,
                  national_id: updated.national_id,
                  national_id_masked: updated.national_id_masked,
                  version: updated.version,
                }
              : curr,
          );
          setRootProfileRowPatches((curr) => ({
            ...curr,
            [updated.worker_id]: {
              ...curr[updated.worker_id],
              display_name: updated.display_name,
              national_id: updated.national_id,
              national_id_masked: updated.national_id_masked,
              version: updated.version,
            },
          }));
          if (activePageTab === "workers" && !onlyUnattached) {
            void reload();
          }
        }}
        onOpenChange={(open) => { if (!open) setRootDetailItem(null); }}
      />
      <WorkerAccountResetPasswordDialog
        key={resetPasswordRow === null ? "reset-none" : resetPasswordRow.entry_id}
        row={resetPasswordRow}
        openerRef={resetPasswordOpenerRef}
        onOpenChange={(open) => { if (!open) setResetPasswordRow(null); }}
      />
      <WorkerAccountUsernameDialog
        key={
          editUsernameTarget === null
            ? "username-none"
            : `${editUsernameTarget.mode}:${
                editUsernameTarget.mode === "profile"
                  ? editUsernameTarget.workerId
                  : editUsernameTarget.entryId
              }`
        }
        target={editUsernameTarget}
        openerRef={editUsernameOpenerRef}
        onOpenChange={(open) => { if (!open) setEditUsernameTarget(null); }}
      />
      <WorkerAccountProvisionDialog
        target={rootProvisionDialogTarget}
        canSetUsername={canManageWorkerUsername}
        onOpenChange={(open) => { if (!open) setRootProvisionDialogTarget(null); }}
        onSuccess={(result) => {
          const targetWorkerId =
            result.worker_id ??
            (rootProvisionDialogTarget?.mode === "profile"
              ? rootProvisionDialogTarget.workerId
              : null);
          markAccountProvisioned("", true, targetWorkerId);
        }}
        onAlreadyProvisionedOrLocked={() => {
          const targetWorkerId =
            rootProvisionDialogTarget?.mode === "profile"
              ? rootProvisionDialogTarget.workerId
              : null;
          markAccountProvisioned("", false, targetWorkerId);
        }}
        onStaleProfile={() => {
          setRootProvisionDialogTarget(null);
          notify.error({ title: "Hồ sơ vừa thay đổi. Đang tải lại kết quả…" });
          setRootSearchRefreshSeq((seq) => seq + 1);
        }}
      />

      <Dialog.Root open={quickOffboardingOpen}
        onOpenChange={(open) => { if (!open && !quickOffboardingBusy) setQuickOffboardingOpen(false); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-[var(--backdrop)] backdrop-blur-[7px]" data-ui-overlay-motion="true" />
          <Dialog.Content
            data-ui-dialog-motion="true"
            onCloseAutoFocus={(event) => {
              const opener = quickOffboardingOpenerRef.current;
              if (opener && opener.isConnected) {
                event.preventDefault();
                opener.focus();
              }
            }}
            className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)]
              w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2
              overflow-hidden rounded-2xl border border-border bg-surface border-t-2 border-t-primary text-foreground shadow-[var(--shadow-dialog)] outline-none"
          >
            <form className="flex min-h-0 w-full flex-col"
              onSubmit={(event) => { event.preventDefault(); void submitQuickOffboarding(); }}>
              <header className="flex shrink-0 items-start justify-between gap-4 border-b-2 border-border
                bg-surface px-4 py-4 sm:px-5">
                <div>
                  <Dialog.Title className="text-xl font-semibold text-navy">Cho nghỉ {quickOffboardingIds.size} NLĐ</Dialog.Title>
                  <Dialog.Description className="mt-1 text-sm text-muted">
                    Trạng thái có hiệu lực từ hôm nay ({formatVnDate(today)}). Nếu một hồ sơ cập nhật lỗi, hệ thống dừng
                    tại hồ sơ đó và báo số hồ sơ đã xử lý.
                  </Dialog.Description>
                </div>
                <button type="button" aria-label="Đóng xác nhận cho nghỉ" disabled={quickOffboardingBusy}
                  className="inline-flex size-10 shrink-0 items-center justify-center rounded-full
                    border border-border bg-surface text-xl text-muted hover:bg-muted/10
                    hover:text-foreground focus-visible:outline-none focus-visible:ring-2
                    focus-visible:ring-ring/40 disabled:opacity-50"
                  onClick={() => setQuickOffboardingOpen(false)}>×</button>
              </header>
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-surface-muted px-4 py-4 sm:px-5">
                <div className="flex flex-col gap-1.5 rounded-xl border border-border bg-surface p-4 shadow-[var(--shadow-card)]">
                  <label htmlFor="worker-quick-offboarding-reason" className="text-sm font-medium text-navy">
                    Lý do nghỉ
                  </label>
                  <textarea id="worker-quick-offboarding-reason" required maxLength={4000}
                    disabled={quickOffboardingBusy}
                    className="min-h-24 w-full rounded-md border border-border bg-surface p-3 text-sm
                      text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60"
                    value={quickOffboardingReason}
                    onChange={(event) => setQuickOffboardingReason(event.target.value)} />
                </div>
                {quickOffboardingBusy ? (
                  <p role="status" aria-live="polite" className={infoClass}>
                    Đang xử lý {quickOffboardingProgress}/{quickOffboardingIds.size} hồ sơ…
                  </p>
                ) : null}
              </div>
              <footer className="flex shrink-0 justify-end gap-2 border-t border-border bg-surface px-4 py-3 sm:px-5">
                <button type="button" className={buttonClass} disabled={quickOffboardingBusy}
                  onClick={() => setQuickOffboardingOpen(false)}>Hủy</button>
                <button type="submit" className={primaryClass}
                  disabled={quickOffboardingBusy || quickOffboardingReason.trim() === ""}
                  aria-busy={quickOffboardingBusy}>
                  {quickOffboardingBusy ? "Đang xử lý…" : "Xác nhận cho nghỉ"}
                </button>
              </footer>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {canAuditPermanentOver90d ? (
        <PermanentOver90dAuditDialog
          open={permanentOver90dOpen}
          onOpenChange={setPermanentOver90dOpen}
          openerRef={permanentOver90dOpenerRef}
          onCompleted={() => reload()}
        />
      ) : null}

      <IntakeBatchDetailDialog
        submissionId={selectedBatchSubmissionId}
        refreshSeq={batchDetailRefreshSeq}
        openerRef={batchDetailOpenerRef}
        onClose={() => setSelectedBatchSubmissionId(null)}
        onOpenEntryInDirectory={
          directoryTargetTab !== null ? handleOpenEntryFromBatch : undefined
        }
        onRequestCancelPending={(target, opener) => {
          cancelPendingOpenerRef.current = opener;
          setCancelPendingTarget(target);
        }}
      />

      <CancelPendingIntakeDialog
        target={cancelPendingTarget}
        openerRef={cancelPendingOpenerRef}
        onClose={() => setCancelPendingTarget(null)}
        onCancelled={() => handlePendingIntakeCancelled()}
      />

      <AdminDeleteEpisodeDialog
        target={adminDeleteTarget}
        openerRef={adminDeleteOpenerRef}
        onClose={() => setAdminDeleteTarget(null)}
        onDeleted={() => {
          void reload();
          if (onlyUnattached || shouldRunGlobalProfileSearch) {
            setRootSearchRefreshSeq((seq) => seq + 1);
          }
        }}
      />

    </main>
  );
}

function LoadMore({
  state, hasMore, busy, onLoadMore,
}: { state: PageState; hasMore: boolean; busy: boolean; onLoadMore: () => void }) {
  return (
    <div className="flex justify-center">
      <CursorLoadMore
        hasMore={hasMore}
        loading={busy || state === "loading"}
        label="Tải thêm"
        onLoadMore={onLoadMore}
      />
    </div>
  );
}

function SubmissionTable({
  submissions,
  showCreatorName = false,
  onOpenBatch,
  onCancelBatchPending,
}: {
  submissions: readonly IntakeBatchListItem[];
  showCreatorName?: boolean;
  onOpenBatch: (submissionId: string, opener: HTMLElement | null) => void;
  onCancelBatchPending: (item: IntakeBatchListItem, opener: HTMLElement | null) => void;
}) {
  const compactActionClass = " md:!h-7 md:!min-h-7 md:!px-2.5 md:!py-0.5 md:!text-[11px] justify-center";
  const rowSecondaryBtn = buttonClasses({ variant: "secondary", size: "sm" }) + compactActionClass;
  const rowDangerBtn =
    "inline-flex min-h-9 items-center justify-center rounded-lg border border-red-500/40 bg-red-50 px-3 py-1.5 text-sm font-medium text-red-700 transition-colors hover:enabled:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-red-950/40 dark:text-red-300" +
    compactActionClass;
  return (
    <DataTableContainer scrollClassName="overflow-x-auto">
      <table className={DATA_TABLE_CLASS + " min-w-[760px]"}>
        <caption className="sr-only">Danh sách đợt nhập liệu (bấm vào từng đợt để xem hồ sơ)</caption>
        <thead className={DATA_TABLE_HEAD_CLASS}>
          <tr>
            <th scope="col" className={DATA_TABLE_TH_CLASS}>Trạng thái</th>
            <th scope="col" className={DATA_TABLE_TH_CLASS}>
              {showCreatorName ? "Người nhập & Dự án" : "Dự án"}
            </th>
            <th scope="col" className={DATA_TABLE_TH_CLASS}>Hồ sơ trong đợt</th>
            <th scope="col" className={DATA_TABLE_TH_CLASS}>Số dòng</th>
            <th scope="col" className={DATA_TABLE_TH_CLASS}>Cập nhật</th>
            <th scope="col" className={DATA_TABLE_TH_CLASS + " text-right"}>Thao tác</th>
          </tr>
        </thead>
        <tbody>
          {submissions.map((item) => {
            const badge = submissionStateBadgeProps(item.state);
            const refCode = shortRef(item.submission_id);
            const formattedUpdatedAt = item.submitted_at
              ? formatVnDateTime(item.submitted_at)
              : formatVnDateTime(item.updated_at);
            const extraWorkers = Math.max(0, item.total_entry_count - item.sample_worker_names.length);
            return (
              <tr
                key={item.submission_id}
                data-testid={`intake-batch-row-${refCode}`}
                className={DATA_TABLE_ROW_CLASS + " cursor-pointer"}
                onClick={(event) => {
                  const targetEl = event.target as HTMLElement | null;
                  if (targetEl?.closest("button, a")) return;
                  const focusableOpener =
                    event.currentTarget.querySelector<HTMLElement>("button") ?? event.currentTarget;
                  onOpenBatch(item.submission_id, focusableOpener);
                }}
              >
                <td className={DATA_TABLE_TD_CLASS} data-card-header="true">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone={badge.tone} dot>{badge.label}</StatusBadge>
                    <button
                      type="button"
                      className="font-mono text-xs font-semibold text-navy underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      title="Xem danh sách hồ sơ trong đợt nhập này"
                      onClick={(event) => onOpenBatch(item.submission_id, event.currentTarget)}
                    >
                      #{refCode}
                    </button>
                  </div>
                </td>
                <td className={DATA_TABLE_TD_CLASS} data-label={showCreatorName ? "Người nhập & Dự án" : "Dự án"}>
                  <div>
                    {showCreatorName || item.project_scoped ? (
                      <div className="text-xs font-semibold text-navy">{item.creator_display_name}</div>
                    ) : null}
                    <div className="max-w-[240px] truncate text-xs text-muted" title={item.project_names.join(", ")}>
                      {item.project_names.length > 0 ? item.project_names.join(", ") : "—"}
                    </div>
                  </div>
                </td>
                <td className={DATA_TABLE_TD_CLASS} data-label="Hồ sơ trong đợt">
                  <div className="max-w-[260px] truncate text-xs font-medium text-foreground" title={item.sample_worker_names.join(", ")}>
                    {item.sample_worker_names.length > 0
                      ? item.sample_worker_names.join(", ") + (extraWorkers > 0 ? ` (+${extraWorkers})` : "")
                      : "—"}
                  </div>
                </td>
                <td className={DATA_TABLE_TD_CLASS + " whitespace-nowrap"} data-label="Số dòng">
                  <div className={styles.statusBadgeGroup}>
                    <span className="font-mono text-xs font-medium tabular-nums">
                      {item.active_entry_count} dòng
                    </span>
                    {item.pending_confirmation_count > 0 ? (
                      <StatusBadge tone="warning">
                        {item.pending_confirmation_count} chờ xác nhận
                      </StatusBadge>
                    ) : null}
                    {item.voided_entry_count > 0 ? (
                      <StatusBadge tone="neutral">
                        {item.voided_entry_count} đã hủy
                      </StatusBadge>
                    ) : null}
                  </div>
                </td>
                <td className={DATA_TABLE_TD_CLASS + " font-mono text-xs tabular-nums text-muted whitespace-nowrap"} data-label="Cập nhật">
                  {formattedUpdatedAt}
                </td>
                <td className={DATA_TABLE_TD_CLASS + " text-right"} data-card-actions="true">
                  <RowActionCluster className="justify-end">
                    <button
                      type="button"
                      data-testid="intake-batch-view-btn"
                      className={rowSecondaryBtn}
                      onClick={(event) => onOpenBatch(item.submission_id, event.currentTarget)}
                    >
                      Xem hồ sơ
                    </button>
                    {item.can_cancel_pending ? (
                      <button
                        type="button"
                        data-testid="intake-batch-cancel-pending-btn"
                        className={rowDangerBtn}
                        onClick={(event) => onCancelBatchPending(item, event.currentTarget)}
                      >
                        Hủy đợt chờ
                      </button>
                    ) : null}
                  </RowActionCluster>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </DataTableContainer>
  );
}

function WorkerTable({
  rows, focusedEntryId, workerPortalEnabled, canSetUsername = false, quickOffboardingMode, selectedQuickOffboardingIds, onToggleQuickOffboarding,
  onViewDetail, onPropose, onCorrect, onAccountProvisioned, onResetPassword, onEditUsername,
  loanDecisionBusyEntryId, canDecideTemporaryLoanAsAdmin = false, onTemporaryLoanDecision, onCancelPendingIntake, onAdminDeleteEpisode,
}: {
  rows: readonly WorkerDirectoryDisplayRow[];
  actor?: WorkerOperationsActor | null;
  focusedEntryId: string;
  workerPortalEnabled: boolean;
  canSetUsername?: boolean;
  onAccountProvisioned: (entryId: string, verifiedLink?: boolean, workerId?: string | null) => void;
  onResetPassword: (
    row: Pick<WorkerDirectoryRow, "entry_id" | "entry_version" | "display_name">,
    opener: HTMLElement | null,
  ) => void;
  onEditUsername?: (
    row: Pick<WorkerDirectoryRow, "entry_id" | "display_name" | "worker_code">,
    opener: HTMLElement | null,
  ) => void;
  quickOffboardingMode: boolean;
  selectedQuickOffboardingIds: ReadonlySet<string>;
  onToggleQuickOffboarding: (entryId: string) => void;
  /** W2S1: mo dialog chi tiet dung chung; `allowed_actions.view` luon true theo server. */
  onViewDetail: (row: WorkerDirectoryRow, opener: HTMLElement | null) => void;
  /** P2.5-HF-R5A: nhan kem nut da bam de tra focus khi dong drawer. */
  onPropose: (row: WorkerDirectoryRow, opener: HTMLElement | null) => void;
  onCorrect: (row: WorkerDirectoryRow, opener: HTMLElement | null) => void;
  loanDecisionBusyEntryId?: string | null;
  canDecideTemporaryLoanAsAdmin?: boolean;
  onTemporaryLoanDecision?: (
    targetEntryId: string,
    workerName: string,
    decision: "APPROVE" | "REJECT",
  ) => Promise<void>;
  onCancelPendingIntake?: (row: WorkerDirectoryRow, opener: HTMLElement | null) => void;
  onAdminDeleteEpisode?: (row: WorkerDirectoryRow, opener: HTMLElement | null) => void;
}) {
  const compactActionClass =
    " w-full md:!h-7 md:!min-h-7 md:!px-2 md:!py-0.5 md:!text-[11px] justify-center whitespace-nowrap";
  const rowSecondaryBtn = buttonClasses({ variant: "secondary", size: "sm" }) + compactActionClass;
  const rowPrimaryBtn = buttonClasses({ variant: "soft", size: "sm" }) + compactActionClass;
  const rowSoftBtn = buttonClasses({ variant: "soft", size: "sm" }) + compactActionClass;
  const rowOffboardBtn =
    "inline-flex min-h-9 items-center justify-center rounded-full border border-red-500/40 bg-red-50 px-3 py-1.5 text-sm font-medium text-red-700 transition-colors hover:enabled:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-red-950/40 dark:text-red-300" +
    compactActionClass;
  return (
    <DataTableContainer scrollClassName="overflow-x-auto">
      <table className={DATA_TABLE_CLASS + " md:table-fixed w-full " + styles.workerDirectoryTable}>
        <caption className="sr-only">Danh sách người lao động theo quan hệ đã chọn</caption>
        <thead className={DATA_TABLE_HEAD_CLASS}>
          <tr>
            <th scope="col" className={DATA_TABLE_TH_CLASS + " md:w-[21%]"}>Người lao động</th>
            <th scope="col" className={DATA_TABLE_TH_CLASS + " md:w-[25%]"}>Dự án & Đợt làm việc</th>
            <th scope="col" className={DATA_TABLE_TH_CLASS + " md:w-[15%]"}>Người tuyển</th>
            <th scope="col" className={DATA_TABLE_TH_CLASS + " md:w-[14%]"}>Trạng thái</th>
            <th scope="col" className={DATA_TABLE_TH_CLASS + " md:w-[25%] text-right"}>Thao tác</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const cta = proposeCta(row);
            const canDirectEdit = row.allowed_actions.direct_edit;
            const canQuickOffboard = canSelectQuickOffboardingWorker(row);
            const canCancelPendingRow =
              row.intake_confirmation_status === "PENDING" &&
              row.can_cancel_pending_intake === true &&
              Boolean(row.submission_id) &&
              Boolean(onCancelPendingIntake);
            const rowWithBorrowed = row as WorkerDirectoryDisplayRow & {
              is_borrowed_id?: boolean;
              borrowed_holder_full_name?: string | null;
              borrowed_holder_cccd_masked?: string | null;
            };
            const isFocused = focusedEntryId !== "" && row.entry_id === focusedEntryId;
            const statusTone = row.employment_status === "ON"
              ? "success"
              : row.employment_status === "UNCONFIRMED"
                ? "warning"
                : "neutral";
            return (
              <tr
                key={row.entry_id}
                data-focused-entry={isFocused ? "true" : undefined}
                className={DATA_TABLE_ROW_CLASS + (isFocused ? " " + styles.focusedRow : "")}
              >
                <td className={DATA_TABLE_TD_CLASS + " md:!px-2.5 md:!py-2.5 align-top font-semibold text-[var(--navy)]"} data-card-header="true">
                  <div className="flex flex-col gap-1 min-w-0">
                    <span className="flex items-start gap-2 min-w-0">
                      {quickOffboardingMode ? (
                        <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary"
                          aria-label={`Chọn ${row.display_name} (${row.employee_code}) để cho nghỉ`}
                          checked={selectedQuickOffboardingIds.has(row.entry_id)}
                          disabled={!canQuickOffboard}
                          title={!canQuickOffboard
                            ? row.intake_confirmation_status === "PENDING"
                              ? "Đợt làm việc đang chờ xác nhận — vui lòng dùng Hủy đợt chờ"
                              : row.employment_status === "OFF"
                                ? "NLĐ đã nghỉ việc"
                                : "Bạn không có quyền sửa trạng thái NLĐ này"
                            : undefined}
                          onChange={() => onToggleQuickOffboarding(row.entry_id)} />
                      ) : null}
                      <span className="break-words leading-snug">{row.display_name}</span>
                    </span>
                    <div className={styles.codeStack} data-label={row.worker_code ? "Mã NLĐ" : "Mã đợt"}>
                      {row.worker_code ? (
                        <>
                          <span
                            data-testid="worker-row-worker-code"
                            className="inline-flex items-center rounded-md border border-border/80 bg-surface-muted/75 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--navy)]"
                          >
                            {row.worker_code}
                          </span>
                          <span className={styles.legacyCodeHint + " break-all"}>
                            Mã đợt: {row.employee_code}
                          </span>
                        </>
                      ) : (
                        <span
                          title="Mã đợt"
                          className="inline-flex items-center rounded-md border border-border/80 bg-surface-muted/75 px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--navy)]"
                        >
                          {row.employee_code}
                        </span>
                      )}
                    </div>
                    {rowWithBorrowed.is_borrowed_id === true ? (
                      <StatusBadge
                        tone="warning"
                        className="!h-auto max-w-full !whitespace-normal text-left leading-snug w-fit"
                        data-testid="worker-row-borrowed-cccd-badge"
                      >
                        {formatBorrowedCccdBadge(
                          rowWithBorrowed.borrowed_holder_full_name,
                          rowWithBorrowed.borrowed_holder_cccd_masked,
                        )}
                      </StatusBadge>
                    ) : null}
                  </div>
                </td>
                <td className={DATA_TABLE_TD_CLASS + " md:!px-2.5 md:!py-2.5 align-top font-medium text-foreground"} data-label="Dự án & Đợt làm việc">
                  <div className="break-words leading-snug">{row.project_display}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-normal text-muted">
                    <span className="font-mono tabular-nums" data-testid="worker-row-first-work-date">
                      {formatVnDate(row.first_work_date)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span data-testid="worker-row-labor-type">{row.labor_type_display}</span>
                  </div>
                  {row.assignment_kind === "TEMPORARY_LOAN" && row.loan_home_project_name ? (
                    <div
                      className="mt-0.5 break-words text-xs font-normal text-muted"
                      data-testid="worker-row-loan-home-project"
                    >
                      Biên chế gốc: {row.loan_home_project_name}
                    </div>
                  ) : null}
                  {row.assignment_kind !== "TEMPORARY_LOAN" && row.active_loan_out_project_name ? (
                    <div className="mt-1 max-w-full">
                      <StatusBadge
                        tone="info"
                        className="!h-auto max-w-full !whitespace-normal text-left leading-snug"
                        data-testid="worker-row-active-loan-out-badge"
                      >
                        Đang tăng cường tại {row.active_loan_out_project_name}
                      </StatusBadge>
                    </div>
                  ) : null}
                </td>
                <td className={DATA_TABLE_TD_CLASS + " md:!px-2.5 md:!py-2.5 align-top font-medium"} data-label="Người tuyển">
                  <div className="break-words leading-snug">{row.recruiter_display}</div>
                  {row.collaborator_id ? (
                    <div className="mt-0.5 break-words text-xs font-normal text-muted">
                      CTV: {row.collaborator_display_name ?? row.collaborator_id}
                    </div>
                  ) : null}
                </td>
                <td className={DATA_TABLE_TD_CLASS} data-label="Trạng thái">
                  <div className={styles.statusBadgeGroup} data-testid="worker-row-status-group">
                    <StatusBadge tone={statusTone} dot className="whitespace-nowrap w-fit">
                      {workerStatusLabel(row.employment_status)}
                    </StatusBadge>
                    {row.intake_confirmation_status === "CONFIRMED" ? (
                      <StatusBadge tone="info" className="whitespace-nowrap w-fit">
                        {intakeConfirmationStatusUiLabel("CONFIRMED")}
                      </StatusBadge>
                    ) : row.intake_confirmation_status === "PENDING" ? (
                      <StatusBadge tone="warning" className="whitespace-nowrap w-fit">
                        {intakeConfirmationStatusUiLabel("PENDING")}
                      </StatusBadge>
                    ) : null}
                    {row.assignment_kind === "TEMPORARY_LOAN" ? (
                      <StatusBadge tone="info" className="whitespace-nowrap w-fit" data-testid="worker-row-temporary-loan-badge">
                        Tăng cường
                      </StatusBadge>
                    ) : null}
                    {row.assignment_kind === "TEMPORARY_LOAN" &&
                    row.intake_confirmation_status === "CONFIRMED" &&
                    row.counts_for_recruitment_kpi === false ? (
                      <span
                        className="text-[11px] font-normal leading-snug text-muted"
                        data-testid="worker-row-kpi-suppressed"
                      >
                        Không tính công lặp 30 ngày
                      </span>
                    ) : null}
                  </div>
                </td>
                <td className={DATA_TABLE_TD_CLASS + " md:!px-2.5 md:!py-2.5 align-top text-right"} data-card-actions="true">
                  <div className={styles.actionCellStack}>
                    {row.pending_loan_target_entry_id &&
                    (row.is_project_manager === true || canDecideTemporaryLoanAsAdmin) &&
                    onTemporaryLoanDecision ? (
                      <div
                        className={styles.actionLoanRow}
                        data-testid="worker-row-pending-loan-actions"
                        title={
                          row.pending_loan_target_project_name
                            ? `Đề nghị tăng cường tới ${row.pending_loan_target_project_name}`
                            : "Đề nghị tăng cường đang chờ xác nhận"
                        }
                      >
                        <button
                          type="button"
                          data-testid="worker-row-loan-approve-btn"
                          className={rowPrimaryBtn}
                          disabled={loanDecisionBusyEntryId !== null}
                          onClick={() =>
                            void onTemporaryLoanDecision(
                              row.pending_loan_target_entry_id!,
                              row.display_name,
                              "APPROVE",
                            )
                          }
                        >
                          {loanDecisionBusyEntryId === row.pending_loan_target_entry_id
                            ? "Đang xử lý…"
                            : "Xác nhận tăng cường"}
                        </button>
                        <button
                          type="button"
                          data-testid="worker-row-loan-reject-btn"
                          className={rowOffboardBtn}
                          disabled={loanDecisionBusyEntryId !== null}
                          onClick={() =>
                            void onTemporaryLoanDecision(
                              row.pending_loan_target_entry_id!,
                              row.display_name,
                              "REJECT",
                            )
                          }
                        >
                          Từ chối
                        </button>
                      </div>
                    ) : null}
                    <RowActionCluster className={styles.actionGrid}>
                      <button type="button" className={rowSecondaryBtn}
                        onClick={(event) => onViewDetail(row, event.currentTarget)}>
                        Xem chi tiết
                      </button>
                      {!canDirectEdit && cta.show ? (
                        <button type="button" className={rowSoftBtn}
                          onClick={(event) => onPropose(row, event.currentTarget)}>
                          Đề xuất thay đổi
                        </button>
                      ) : null}
                      {canDirectEdit ? (
                        <button type="button" className={rowPrimaryBtn}
                          onClick={(event) => onCorrect(row, event.currentTarget)}>
                          Sửa thông tin
                        </button>
                      ) : null}
                      {row.worker_id ? (
                        <Link
                          href={`/direct-entry?worker_id=${encodeURIComponent(row.worker_id)}`}
                          data-testid="worker-row-attach-project-link"
                          className={rowSecondaryBtn}
                        >
                          Thêm vào dự án
                        </Link>
                      ) : null}
                      {workerPortalEnabled ? (
                        <WorkerAccountQuickCreate
                          row={row}
                          className={rowPrimaryBtn}
                          canSetUsername={canSetUsername}
                          onCreated={onAccountProvisioned}
                          onResetPassword={onResetPassword}
                          onEditUsername={onEditUsername}
                        />
                      ) : null}
                      {canCancelPendingRow && onCancelPendingIntake ? (
                        <button
                          type="button"
                          data-testid="worker-row-cancel-pending-btn"
                          className={rowOffboardBtn}
                          onClick={(event) => onCancelPendingIntake(row, event.currentTarget)}
                        >
                          Hủy đợt chờ
                        </button>
                      ) : null}
                      {row.can_admin_delete_episode === true && onAdminDeleteEpisode ? (
                        <button
                          type="button"
                          data-testid="worker-row-admin-delete-episode-btn"
                          className={rowOffboardBtn}
                          onClick={(event) => onAdminDeleteEpisode(row, event.currentTarget)}
                        >
                          Xóa đợt
                        </button>
                      ) : null}
                    </RowActionCluster>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </DataTableContainer>
  );
}

const DIRECT_EDIT_FILE_KINDS = DIRECT_EDIT_DOCUMENT_TYPES;
type DirectEditFileKind = DirectEditDocumentType;
type DirectEditFileStatus = {
  state: "selected" | "uploading" | "saved" | "error";
  text: string;
};
const successClass =
  "rounded-lg border border-emerald-500/40 bg-emerald-50 p-3 text-sm text-emerald-800 " +
  "dark:bg-emerald-950/40 dark:text-emerald-200";

type EntryBaseline = {
  version: number;
  projectId: string;
  firstWorkDate: string;
  employeeCode: string;
  recruiterId: string;
  collaboratorId: string | null;
  collaboratorDisplayName: string | null;
  laborType: string;
  laborTypeDisplay: string;
  workerDetails: WorkerDetails | null;
  providerType: "hrp" | "vendor" | null;
  status: WorkerStatus | null;
  effectiveDate: string | null;
  subsequentEpisodeFirstWorkDate: string | null;
  subsequentEpisodeProjectName: string | null;
  suggestedOffDate: string | null;
  payment: { state: PaymentState; account_number: string | null; bank_id: string | null;
    bank_name: string | null; account_holder_name: string | null } | null;
  fileVersions: Readonly<Partial<Record<DirectEditFileKind, number>>>;
  cccdLocked: boolean;
};

async function fetchBaseline(entryId: string): Promise<EntryBaseline | null> {
  try {
    const response = await fetch(API + "/entries/" + encodeURIComponent(entryId), {
      headers: { accept: "application/json" },
      cache: "no-store",
      credentials: "same-origin",
    });
    if (response.status !== 200) return null;
    const body = await readJson(response);
    if (typeof body !== "object" || body === null) return null;
    const entry = (body as Record<string, unknown>).entry;
    if (typeof entry !== "object" || entry === null) return null;
    const row = entry as Record<string, unknown>;
    if (typeof row.version !== "number" || typeof row.project_id !== "string" ||
        typeof row.first_work_date !== "string" || typeof row.employee_code !== "string" ||
        typeof row.recruiter_id !== "string" ||
        !isCanonicalLaborTypeKey(row.labor_type) ||
        typeof row.labor_type_display !== "string" || row.labor_type_display.length === 0) return null;
    const details = projectWorkerDetailsForProposal(row.worker_details);
    const status = typeof row.employment_status === "object" && row.employment_status !== null
      ? row.employment_status as Record<string, unknown> : null;
    const payment = typeof row.payment === "object" && row.payment !== null
      ? row.payment as Record<string, unknown> : null;
    const fileVersions: Partial<Record<DirectEditFileKind, number>> = {};
    if (typeof row.worker_portrait === "object" && row.worker_portrait !== null) {
      const currentPortrait = (row.worker_portrait as Record<string, unknown>).current;
      if (typeof currentPortrait === "object" && currentPortrait !== null &&
          typeof (currentPortrait as Record<string, unknown>).version === "number") {
        fileVersions.WORKER_PORTRAIT = (currentPortrait as { version: number }).version;
      }
    }
    if (Array.isArray(row.documents)) {
      for (const item of row.documents) {
        if (typeof item !== "object" || item === null) continue;
        const docRecord = item as Record<string, unknown>;
        const docType = docRecord.document_type;
        const docVersion = docRecord.version;
        if (typeof docType === "string" &&
            (DIRECT_EDIT_FILE_KINDS as readonly string[]).includes(docType) &&
            typeof docVersion === "number") {
          const kind = docType as DirectEditFileKind;
          fileVersions[kind] = Math.max(fileVersions[kind] ?? 0, docVersion);
        }
      }
    }
    return {
      version: row.version,
      projectId: row.project_id,
      firstWorkDate: row.first_work_date,
      employeeCode: row.employee_code,
      recruiterId: row.recruiter_id,
      collaboratorId: typeof row.collaborator_id === "string" && row.collaborator_id.length > 0
        ? row.collaborator_id : null,
      collaboratorDisplayName: typeof row.collaborator_display_name === "string" &&
        row.collaborator_display_name.length > 0
        ? row.collaborator_display_name : null,
      laborType: row.labor_type,
      laborTypeDisplay: row.labor_type_display,
      workerDetails: details,
      providerType: row.provider_type === "hrp" || row.provider_type === "vendor"
        ? row.provider_type : null,
      status: status && typeof status.status === "string" ? status.status as WorkerStatus : null,
      effectiveDate: status && typeof status.effective_date === "string"
        ? status.effective_date : null,
      subsequentEpisodeFirstWorkDate:
        typeof row.subsequent_episode_first_work_date === "string" &&
        row.subsequent_episode_first_work_date.length === 10
          ? row.subsequent_episode_first_work_date
          : null,
      subsequentEpisodeProjectName:
        typeof row.subsequent_episode_project_name === "string" &&
        row.subsequent_episode_project_name.trim().length > 0
          ? row.subsequent_episode_project_name.trim()
          : null,
      suggestedOffDate:
        typeof row.suggested_off_date === "string" &&
        row.suggested_off_date.length === 10
          ? row.suggested_off_date
          : null,
      payment: payment === null ? null : {
        state: payment.state as PaymentState,
        account_number: typeof payment.account_number === "string" ? payment.account_number : null,
        bank_id: typeof payment.bank_id === "string" ? payment.bank_id : null,
        bank_name: typeof payment.bank_name === "string" ? payment.bank_name : null,
        account_holder_name: typeof payment.account_holder_name === "string"
          ? payment.account_holder_name : null,
      },
      fileVersions,
      cccdLocked: row.cccd_locked === true,
    };
  } catch {
    return null;
  }
}

export function ProposeDrawer({
  row, mode, actor, canUploadDocuments = false, openerRef, catalogDenied, catalogFor, ensureCatalog,
  onOpenChange, onSyncSuccess, onDone, onConflict,
}: {
  row: WorkerDirectoryRow | null;
  mode: "proposal" | "correction";
  actor?: WorkerOperationsActor | null;
  canUploadDocuments?: boolean;
  openerRef: { current: HTMLElement | null };
  /** True khi catalog bi tu choi (403) — gap #2 da biet; copy phai la gioi han quyen, khong phai loi. */
  catalogDenied: boolean;
  catalogFor: (date: string) => DraftCatalog | undefined;
  ensureCatalog: (date: string) => Promise<DraftCatalog>;
  onOpenChange: (open: boolean) => void;
  onSyncSuccess?: () => void;
  onDone: (message: string) => void;
  onConflict: () => void;
}) {
  const reasonId = useId();
  const notify = useNotify();
  const { shortName } = useOrgBranding();
  const [baseline, setBaseline] = useState<EntryBaseline | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [profileSaveNotice, setProfileSaveNotice] = useState("");
  const [selectedFiles, setSelectedFiles] =
    useState<Partial<Record<DirectEditFileKind, File>>>({});
  const [fileStatuses, setFileStatuses] =
    useState<Partial<Record<DirectEditFileKind, DirectEditFileStatus>>>({});
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState<WorkerProposeTarget>("WORKER");
  const [entryForm, setEntryForm] = useState<WorkerEntryFieldForm | null>(null);
  const [paymentState, setPaymentState] = useState<PaymentState>("omitted");
  const [accountNumber, setAccountNumber] = useState("");
  const [bankId, setBankId] = useState("");
  const [bankQuery, setBankQuery] = useState("");
  const [accountHolder, setAccountHolder] = useState("");
  const [targetStatus, setTargetStatus] = useState("");
  const [effectiveDate, setEffectiveDate] = useState("");
  const [leaveReason, setLeaveReason] = useState("");
  const today = hcmTodayDate();
  const catalog = catalogFor(today);
  const mergedBankOptions = useMemo<MergedBankCatalogOption[]>(
    () => mergeVietQrBankCatalog(catalog?.banks ?? []),
    [catalog],
  );
  // The row has already passed server-side worker view and scope; edits still require the existing action.
  const workerFieldMode = mode === "correction" || target === "WORKER";
  const cccdLocked = baseline?.cccdLocked === true || row?.cccd_locked === true;
  const isZeroKpiLoanRecruiterLocked =
    row?.assignment_kind === "TEMPORARY_LOAN" &&
    row?.loan_counts_for_recruitment_kpi === false;
  const nameAvailability = workerNameAvailability({
    proposeChange: mode === "correction" ? true : row?.allowed_actions.propose_change === true,
    hasBaseline: entryForm !== null,
  });

  useEffect(() => {
    if (row === null) return;
    let active = true;
    fetchBaseline(row.entry_id).then(
      (value) => {
        if (!active) return;
        setBaseline(value);
        setLoading(false);
        setEffectiveDate(value?.suggestedOffDate ?? hcmTodayDate());
        if (value?.workerDetails) {
          const entryBaseline: WorkerEntryFieldBaseline = {
            project_id: value.projectId,
            first_work_date: value.firstWorkDate,
            employee_code: value.employeeCode,
            recruiter_id: value.recruiterId,
            collaborator_id: value.collaboratorId,
            labor_type: value.laborType,
            worker_details: value.workerDetails,
          };
          setEntryForm(
            mode === "correction"
              ? directEditWorkerFormFromBaseline(entryBaseline)
              : workerEntryFormFromBaseline(entryBaseline),
          );
        }
        if (value?.payment) {
          setPaymentState(value.payment.state);
          setAccountNumber(
            value.payment.state === "provided"
              ? (value.payment.account_number ?? "")
              : "",
          );
          setBankId(
            value.payment.state === "provided"
              ? (value.payment.bank_id ?? "")
              : "",
          );
          setBankQuery(
            initialDirectEditBankQueryText(
              value.payment,
              catalogFor(today)?.banks ?? [],
            ),
          );
          setAccountHolder(
            value.payment.state === "provided"
              ? (value.payment.account_holder_name ?? "")
              : "",
          );
        }
      },
      () => { if (active) { setBaseline(null); setLoading(false); } },
    );
    return () => { active = false; };
  }, [row, mode, catalogFor, today]);

  useEffect(() => {
    if (row !== null) void ensureCatalog(today).catch(() => undefined);
  }, [row, ensureCatalog, today]);

  async function retrySingleFile(kind: DirectEditFileKind): Promise<void> {
    if (row === null || baseline === null || busy) return;
    const file = selectedFiles[kind];
    if (!file) return;
    if (!canUploadDocuments) {
      setMessage("Tài khoản hiện tại không có quyền tải tài liệu hồ sơ.");
      return;
    }
    const trimmed = reason.trim();
    const actionReason = trimmed === "" ? null : trimmed;
    setBusy(true);
    setMessage(null);
    setFileStatuses((prev) => ({
      ...prev,
      [kind]: { state: "uploading", text: "Đang tải và xác thực tệp…" },
    }));
    const outcome = await uploadDirectEditDocument({
      entryId: row.entry_id,
      expectedEntryVersion: baseline.version,
      docType: kind,
      file,
      reason: actionReason,
    });
    setBaseline((prev) => prev === null ? null : {
      ...prev,
      version: outcome.entryVersion,
      fileVersions: outcome.ok
        ? { ...prev.fileVersions, [kind]: outcome.documentVersion }
        : prev.fileVersions,
    });
    if (outcome.ok) {
      setSelectedFiles((prev) => {
        const next = { ...prev };
        delete next[kind];
        return next;
      });
      setFileStatuses((prev) => ({
        ...prev,
        [kind]: {
          state: "saved",
          text: "Đã lưu tài liệu thành công (v" + outcome.documentVersion + ").",
        },
      }));
      onSyncSuccess?.();
      notify.success({
        title: "Đã tải tài liệu hồ sơ thành công.",
        dedupeKey: "worker-file-retry:" + kind,
      });
    } else {
      setFileStatuses((prev) => ({
        ...prev,
        [kind]: { state: "error", text: outcome.message },
      }));
    }
    setBusy(false);
  }

  async function submit(): Promise<void> {
    if (row === null || baseline === null) return;
    const trimmed = reason.trim();
    const actionReason = trimmed === "" ? null : trimmed;
    let proposal: Record<string, unknown> | null = null;
    let targetKind: "ENTRY_FIELD" | "PAYMENT" | "WORK_STATUS" = "ENTRY_FIELD";
    if (mode === "correction" || target === "WORKER") {
      if (entryForm === null || baseline.workerDetails === null) {
        setMessage("Chưa đọc được thông tin người lao động.");
        return;
      }
      const entryBaseline: WorkerEntryFieldBaseline = {
        project_id: baseline.projectId,
        first_work_date: baseline.firstWorkDate,
        employee_code: baseline.employeeCode,
        recruiter_id: baseline.recruiterId,
        collaborator_id: baseline.collaboratorId,
        labor_type: baseline.laborType,
        worker_details: baseline.workerDetails,
      };
      const built = buildEntryFieldProposal({
        entryId: row.entry_id,
        expectedVersion: baseline.version,
        baseline: entryBaseline,
        form: entryForm,
      });
      if (mode === "correction") {
        const directBuilt = buildDirectEditEntryFieldProposal({
          baseline: entryBaseline,
          form: entryForm,
        });
        const patch: Record<string, unknown> = directBuilt.ok ? { ...directBuilt.proposal } : {};
        if (!directBuilt.ok && directBuilt.code !== "WORKER_UNCHANGED") {
          setMessage(proposalErrorMessage(directBuilt.code));
          return;
        }
        const paymentBuilt = buildDirectEditPaymentPatch({
          baseline: baseline.payment,
          accountNumber,
          bankId,
          bankQueryText: bankQuery,
          accountHolderName: accountHolder,
          catalogBanks: catalog?.banks ?? [],
        });
        if (paymentBuilt.kind === "invalid") {
          setMessage(paymentBuilt.message);
          return;
        }
        if (paymentBuilt.kind === "changed") {
          patch.payment = paymentBuilt.proposal;
        }
        if (targetStatus !== "") {
          if (baseline.status === "OFF" && actionReason === null) {
            setMessage("Vui lòng nhập lý do khi khôi phục hoặc chỉnh sửa trạng thái nghỉ việc.");
            return;
          }
          const allowFlexible = canActorFlexibleStatusEdit(actor, row);
          const status = buildWorkStatusProposal({
            baseline: baseline.status === null ? null : {
              status: baseline.status, effective_date: baseline.effectiveDate ?? row.first_work_date,
            },
            status: targetStatus as WorkerStatus,
            effectiveDate: effectiveDate === ""
              ? (baseline.effectiveDate ?? row.first_work_date) : effectiveDate,
            leaveReason,
            today,
            firstWorkDate: baseline.firstWorkDate,
            allowFlexibleReopen: allowFlexible,
          });
          if (!status.ok) { setMessage(proposalErrorMessage(status.code)); return; }
          patch.employment_status = status.proposal;
        }
        const pendingFileKinds = DIRECT_EDIT_FILE_KINDS.filter(
          (kind) => selectedFiles[kind] !== undefined,
        );
        if (pendingFileKinds.length > 0 && !canUploadDocuments) {
          setMessage("Tài khoản hiện tại không có quyền tải tài liệu hồ sơ.");
          return;
        }
        const hasFieldPatch = Object.keys(patch).length > 0;
        if (!hasFieldPatch && pendingFileKinds.length === 0) {
          setMessage("Hồ sơ chưa có thay đổi.");
          return;
        }
        setBusy(true);
        setMessage(null);
        let currentVersion = baseline.version;
        if (hasFieldPatch) {
          try {
            const response = await fetch(API + "/entries/" + encodeURIComponent(row.entry_id) +
              "/privileged-edit", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "idempotency-key": crypto.randomUUID(),
              },
              credentials: "same-origin",
              body: JSON.stringify({
                expected_entry_version: currentVersion,
                patch,
                reason: actionReason,
              }),
            });
            const payload = await response.json().catch(() => null);
            if (response.status !== 200) {
              setBusy(false);
              const errorCode =
                typeof payload === "object" &&
                payload !== null &&
                typeof (payload as { code?: unknown }).code === "string"
                  ? (payload as { code: string }).code
                  : undefined;
              if (response.status === 409 && (errorCode === undefined || errorCode === "VERSION_CONFLICT")) {
                onConflict();
                return;
              }
              const errTitle = privilegedEditErrorMessage(response.status, errorCode);
              if (
                errorCode === "INTAKE_PENDING_CANNOT_OFFBOARD" ||
                errorCode === "LOAN_ZERO_KPI_RECRUITER_LOCKED"
              ) {
                setMessage(errTitle);
              }
              notify.error({
                title: errTitle,
                dedupeKey: "worker-privileged-edit-err",
              });
              return;
            }
            const nextVersion =
              typeof payload === "object" &&
              payload !== null &&
              typeof (payload as { version?: unknown }).version === "number"
                ? (payload as { version: number }).version
                : currentVersion + 1;
            currentVersion = nextVersion;
            const nextWorkerDetails: WorkerDetails =
              patch.worker_details !== undefined
                ? (patch.worker_details as WorkerDetails)
                : baseline.workerDetails;
            const nextStatus: WorkerStatus | null =
              targetStatus !== "" ? (targetStatus as WorkerStatus) : baseline.status;
            const nextEffectiveDate: string | null =
              targetStatus !== ""
                ? (effectiveDate === ""
                    ? (baseline.effectiveDate ?? row.first_work_date)
                    : effectiveDate)
                : baseline.effectiveDate;
            const nextPayment =
              paymentBuilt.kind === "changed"
                ? {
                    state: paymentBuilt.proposal.state,
                    account_number: paymentBuilt.proposal.account_number,
                    bank_id: paymentBuilt.proposal.bank_id,
                    bank_name: paymentBuilt.proposal.bank_name ?? null,
                    account_holder_name: paymentBuilt.proposal.account_holder_name,
                  }
                : baseline.payment;
            setBaseline((prev) => prev === null ? null : {
              ...prev,
              version: nextVersion,
              projectId: entryForm.project_id,
              firstWorkDate: entryForm.first_work_date,
              employeeCode: entryForm.employee_code,
              recruiterId: entryForm.recruiter_id,
              collaboratorId: entryForm.collaborator_id ?? null,
              collaboratorDisplayName: entryForm.collaborator_id
                ? (catalog?.collaborators?.find(
                    (c) => c.collaborator_id === entryForm.collaborator_id,
                  )?.display_name ?? prev.collaboratorDisplayName)
                : null,
              laborType: entryForm.labor_type,
              workerDetails: nextWorkerDetails,
              status: nextStatus,
              effectiveDate: nextEffectiveDate,
              payment: nextPayment,
            });
            if (targetStatus !== "") {
              setTargetStatus("");
              setLeaveReason("");
            }
            setProfileSaveNotice(
              "Thông tin hồ sơ (cá nhân, công việc, ngân hàng): Đã lưu thành công.",
            );
            if (pendingFileKinds.length > 0) {
              onSyncSuccess?.();
            }
          } catch {
            setBusy(false);
            notify.error({
              title: "Không lưu được chỉnh sửa trực tiếp. Vui lòng thử lại.",
              dedupeKey: "worker-privileged-edit-err",
            });
            return;
          }
        }
        if (pendingFileKinds.length === 0) {
          setBusy(false);
          onDone("Đã lưu chỉnh sửa trực tiếp.");
          return;
        }
        let failedCount = 0;
        for (const kind of pendingFileKinds) {
          const file = selectedFiles[kind];
          if (!file) continue;
          setFileStatuses((prev) => ({
            ...prev,
            [kind]: { state: "uploading", text: "Đang tải và xác thực tệp…" },
          }));
          const outcome = await uploadDirectEditDocument({
            entryId: row.entry_id,
            expectedEntryVersion: currentVersion,
            docType: kind,
            file,
            reason: actionReason,
          });
          currentVersion = outcome.entryVersion;
          setBaseline((prev) => prev === null ? null : {
            ...prev,
            version: outcome.entryVersion,
            fileVersions: outcome.ok
              ? { ...prev.fileVersions, [kind]: outcome.documentVersion }
              : prev.fileVersions,
          });
          if (outcome.ok) {
            setSelectedFiles((prev) => {
              const next = { ...prev };
              delete next[kind];
              return next;
            });
            setFileStatuses((prev) => ({
              ...prev,
              [kind]: {
                state: "saved",
                text: "Đã lưu tài liệu thành công (v" + outcome.documentVersion + ").",
              },
            }));
            onSyncSuccess?.();
          } else {
            failedCount += 1;
            setFileStatuses((prev) => ({
              ...prev,
              [kind]: { state: "error", text: outcome.message },
            }));
          }
        }
        setBusy(false);
        if (failedCount === 0) {
          onDone("Đã lưu chỉnh sửa trực tiếp.");
          return;
        }
        setMessage(
          hasFieldPatch
            ? "Thông tin hồ sơ đã được lưu. Một số tài liệu chưa tải lên được — vui lòng kiểm tra từng tệp bên dưới và thử lại."
            : "Một số tài liệu chưa tải lên được — vui lòng kiểm tra từng tệp bên dưới và thử lại.",
        );
        return;
      }
      if (!built.ok) { setMessage(proposalErrorMessage(built.code)); return; }
      proposal = built.proposal;
      targetKind = "ENTRY_FIELD";
    } else if (target === "PAYMENT") {
      const activeBankIds = new Set((catalog?.banks ?? []).map((bank) => bank.bank_id));
      const built = buildPaymentProposal({
        baseline: baseline.payment === null ? null : projectPaymentInput({
          state: baseline.payment.state,
          account_number: baseline.payment.account_number,
          bank_id: baseline.payment.bank_id,
          account_holder_name: baseline.payment.account_holder_name,
        }, activeBankIds),
        draft: { state: paymentState, account_number: accountNumber === "" ? null : accountNumber,
          bank_id: bankId === "" ? null : bankId,
          account_holder_name: accountHolder === "" ? null : accountHolder },
        activeBankIds,
      });
      if (!built.ok) { setMessage(proposalErrorMessage(built.code)); return; }
      proposal = built.proposal;
      targetKind = "PAYMENT";
    } else {
      if (targetStatus === "") { setMessage("Chọn trạng thái làm việc mới."); return; }
      if (targetStatus === "OFF" && row.intake_confirmation_status === "PENDING") {
        setMessage("Đợt làm việc đang chờ xác nhận — nếu NLĐ không vào làm, vui lòng dùng Hủy đợt chờ.");
        return;
      }
      const built = buildWorkStatusProposal({
        baseline: baseline.status === null ? null : {
          status: baseline.status, effective_date: baseline.effectiveDate ?? row.first_work_date },
        status: targetStatus as WorkerStatus,
        effectiveDate: effectiveDate === "" ? (baseline.effectiveDate ?? row.first_work_date) : effectiveDate,
        leaveReason,
        today,
      });
      if (!built.ok) { setMessage(proposalErrorMessage(built.code)); return; }
      proposal = built.proposal;
      targetKind = "WORK_STATUS";
    }
    const item = buildChangeRequestItem({
      entryId: row.entry_id, expectedVersion: baseline.version,
      targetKind, proposal: proposal as Record<string, unknown>,
    });
    if (item === null) { setMessage("Đề xuất không hợp lệ."); return; }
    setBusy(true);
    try {
      const response = await fetch(API + "/change-requests", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items: [item], reason: actionReason, idempotency_key: crypto.randomUUID() }),
      });
      setBusy(false);
      if (response.status !== 200 && response.status !== 201) {
        const errBody = await readJson(response);
        const errCode =
          typeof errBody === "object" &&
          errBody !== null &&
          typeof (errBody as { code?: unknown }).code === "string"
            ? (errBody as { code: string }).code
            : undefined;
        if (errCode === "INTAKE_PENDING_CANNOT_OFFBOARD") {
          const pendingMsg =
            "Đợt làm việc đang chờ xác nhận — nếu NLĐ không vào làm, vui lòng dùng Hủy đợt chờ.";
          setMessage(pendingMsg);
          notify.error({
            title: pendingMsg,
            dedupeKey: "worker-propose-pending-offboard",
          });
          return;
        }
        if (errCode === "LOAN_ZERO_KPI_RECRUITER_LOCKED") {
          setMessage(LOAN_ZERO_KPI_RECRUITER_LOCKED_MESSAGE);
          notify.error({
            title: LOAN_ZERO_KPI_RECRUITER_LOCKED_MESSAGE,
            dedupeKey: "worker-propose-loan-recruiter-locked",
          });
          return;
        }
        if (response.status === 409 && (errCode === undefined || errCode === "VERSION_CONFLICT")) {
          onConflict();
          return;
        }
        if (response.status === 403) {
          notify.error({
            title: "Bạn không còn quyền đề xuất thay đổi.",
            dedupeKey: "worker-propose-err",
          });
          return;
        }
        notify.error({
          title: "Không gửi được yêu cầu thay đổi. Vui lòng thử lại.",
          dedupeKey: "worker-propose-err",
        });
        return;
      }
      onDone("Đã gửi yêu cầu thay đổi.");
    } catch {
      setBusy(false);
      notify.error({
        title: "Không gửi được yêu cầu thay đổi. Vui lòng thử lại.",
        dedupeKey: "worker-propose-err",
      });
    }
  }

  return (
    <Dialog.Root open={row !== null} onOpenChange={(open) => { if (!open && !busy) onOpenChange(false); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-[var(--backdrop)] backdrop-blur-[7px]" data-ui-overlay-motion="true" />
        <Dialog.Content
          data-ui-dialog-motion="true"
          onCloseAutoFocus={(event) => {
            const opener = openerRef.current;
            if (opener && opener.isConnected) {
              event.preventDefault();
              opener.focus();
            }
          }}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)]
            w-[calc(100vw-2rem)] max-w-3xl -translate-x-1/2 -translate-y-1/2
            overflow-hidden rounded-2xl border border-border bg-surface border-t-2 border-t-primary text-foreground shadow-[var(--shadow-dialog)]
            outline-none"
        >
          <form className="flex min-h-0 w-full flex-col"
            onSubmit={(event) => { event.preventDefault(); void submit(); }}>
            <header className="flex shrink-0 items-start justify-between gap-4 border-b-2 border-border
              bg-surface px-4 py-4 sm:px-6">
              <div>
                <Dialog.Title className="text-xl font-semibold text-navy">
                  {mode === "correction" ? "Sửa trực tiếp hồ sơ" : "Đề xuất thay đổi"}
                </Dialog.Title>
                <Dialog.Description className="mt-1 text-sm text-muted">
                  {mode === "correction"
                    ? "Dữ liệu hiện tại được nạp sẵn — chỉnh phần cần sửa. Lý do thao tác không bắt buộc."
                    : "Dữ liệu hiện tại được nạp sẵn — chỉnh phần cần đổi rồi gửi duyệt. Lý do thao tác không bắt buộc."}
                </Dialog.Description>
              </div>
              <button type="button" aria-label="Đóng đề xuất" disabled={busy}
                className="inline-flex size-10 shrink-0 items-center justify-center rounded-full
                  border border-border bg-surface text-xl text-muted hover:bg-muted/10
                  hover:text-foreground focus-visible:outline-none focus-visible:ring-2
                  focus-visible:ring-ring/40 disabled:opacity-50"
                onClick={() => onOpenChange(false)}>×</button>
            </header>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-surface-muted px-4 py-4 sm:px-6">
              {row !== null ? (
                <section aria-labelledby="proposal-current-profile"
                  className="rounded-xl border border-border bg-surface p-4 shadow-[var(--shadow-card)]">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/15 pb-2">
                    <h3 id="proposal-current-profile" className="text-[15px] font-semibold text-navy">Hồ sơ hiện tại</h3>
                  </div>
                  <dl className="mt-3 grid gap-x-5 gap-y-3 text-sm sm:grid-cols-2">
                    {[
                      ["Họ và tên", row.display_name],
                      ["Mã người lao động", row.employee_code],
                      ["Dự án", row.project_display],
                      ["Ngày bắt đầu làm việc", formatVnDate(row.first_work_date)],
                      ["Người tuyển / Vendor", row.recruiter_display],
                      ["Nguồn tuyển", (baseline?.collaboratorId ?? row.collaborator_id)
                        ? "CTV"
                        : baseline?.providerType === "hrp"
                          ? shortName
                          : baseline?.providerType === "vendor"
                            ? "Vendor"
                            : "—"],
                      ...((baseline?.collaboratorId ?? row.collaborator_id)
                        ? [[
                            "Cộng tác viên (CTV)",
                            (baseline?.collaboratorDisplayName ?? row.collaborator_display_name)
                              ? `${baseline?.collaboratorDisplayName ?? row.collaborator_display_name} (${baseline?.collaboratorId ?? row.collaborator_id})`
                              : (baseline?.collaboratorId ?? row.collaborator_id ?? "—"),
                          ]]
                        : []),
                      ["Loại hình lao động", row.labor_type_display],
                      ["Trạng thái làm việc", workerStatusLabel(baseline?.status ?? row.employment_status)],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <dt className="text-xs font-medium uppercase tracking-wide text-muted">{label}</dt>
                        <dd className="mt-0.5 break-words font-medium text-foreground">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
      ) : null}
              <p className="rounded-lg border border-primary/25 bg-surface p-3 text-sm text-navy shadow-[var(--shadow-card)]">
                Các giá trị hiện tại được nạp sẵn. Chỉ nội dung đã thay đổi mới được gửi; dữ liệu khác
                giữ nguyên theo hồ sơ đang lưu.
              </p>
              {profileSaveNotice !== "" ? (
                <p role="status" data-testid="direct-edit-profile-status" className={successClass}>
                  {profileSaveNotice}
                </p>
              ) : null}
              {loading ? (
                <p role="status" className="rounded-lg border border-primary/25 bg-surface p-3 text-sm
                  text-navy shadow-[var(--shadow-card)]">
                  Đang tải dữ liệu…
                </p>
              ) : null}
              {!loading && baseline === null ? (
                <p role="alert" className={errorClass}>
                  Không đọc được dữ liệu hiện tại của dòng này. Vui lòng đóng và thử lại.
                </p>
              ) : null}

              {mode === "proposal" ? (
                <div className="flex flex-col gap-1.5 rounded-xl border border-border bg-surface p-4 shadow-[var(--shadow-card)]">
                  <label htmlFor="propose-target" className="text-sm font-medium text-navy">Nội dung đề xuất</label>
                  <select id="propose-target" className={inputClass} value={target}
                    disabled={loading || baseline === null}
                    onChange={(event) => { setTarget(event.target.value as WorkerProposeTarget); setMessage(null); }}>
                    {WORKER_PROPOSE_TARGETS.map((value) => (
                      <option key={value} value={value}>{WORKER_PROPOSE_TARGET_LABELS[value]}</option>
                    ))}
                  </select>
                </div>
              ) : null}

              {workerFieldMode ? (
                entryForm !== null && nameAvailability.available ? (
                <section aria-labelledby="worker-profile-fields" className="space-y-4 rounded-xl
                  border border-border bg-surface p-4 shadow-[var(--shadow-card)]">
                  <div className="border-b border-primary/15 pb-2">
                    <h3 id="worker-profile-fields" className="text-[15px] font-semibold text-navy">Thông tin người lao động</h3>
                    <p className="mt-1 text-xs text-muted">Chỉnh trên giá trị hiện tại.</p>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="worker-display-name" className="text-sm font-medium">Họ và tên</label>
                    <input id="worker-display-name" className={inputClass}
                      value={entryForm.workerDetails.display_name}
                      onChange={(event) => setEntryForm({ ...entryForm,
                        workerDetails: { ...entryForm.workerDetails, display_name: event.target.value } })} />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="worker-employee-code" className="text-sm font-medium">
                      Mã người lao động
                    </label>
                    <input id="worker-employee-code" className={inputClass}
                      value={entryForm.employee_code}
                      onChange={(event) => setEntryForm({ ...entryForm,
                        employee_code: event.target.value })} />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="worker-project" className="text-sm font-medium">Dự án</label>
                    <select id="worker-project" className={inputClass} value={entryForm.project_id}
                      disabled={loading || catalog === undefined}
                      onChange={(event) => setEntryForm({ ...entryForm, project_id: event.target.value })}>
                      {buildWorkerEditProjectOptions({
                        catalogProjects: catalog?.projects,
                        currentProjectId: baseline?.projectId ?? entryForm.project_id,
                        currentProjectDisplay: row?.project_display,
                      }).map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="worker-first-work-date" className="text-sm font-medium">
                      Ngày bắt đầu làm việc
                    </label>
                    <VnDateField id="worker-first-work-date" className={inputClass}
                      value={entryForm.first_work_date}
                      onChange={(iso) => setEntryForm({ ...entryForm,
                        first_work_date: iso })} />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="worker-recruiter" className="text-sm font-medium">
                      Người tuyển
                    </label>
                    <select id="worker-recruiter" className={inputClass} value={entryForm.recruiter_id}
                      disabled={loading || catalog === undefined || isZeroKpiLoanRecruiterLocked}
                      onChange={(event) => {
                        const nextRecruiterId = event.target.value;
                        const nextRecruiter = catalog?.recruiters.find(
                          (item) => item.recruiter_id === nextRecruiterId,
                        );
                        setEntryForm({
                          ...entryForm,
                          recruiter_id: nextRecruiterId,
                          ...(nextRecruiter?.provider_type === "vendor"
                            ? { collaborator_id: null }
                            : {}),
                        });
                      }}>
                      {buildWorkerEditRecruiterOptions({
                        catalogRecruiters: catalog?.recruiters,
                        currentRecruiterId: baseline?.recruiterId ?? entryForm.recruiter_id,
                        currentRecruiterDisplay: row?.recruiter_display,
                      }).map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {(() => {
                    const currentRecruiter = catalog?.recruiters.find(
                      (item) => item.recruiter_id === entryForm.recruiter_id,
                    );
                    const isVendor = currentRecruiter?.provider_type === "vendor" ||
                      (currentRecruiter === undefined && baseline?.providerType === "vendor");
                    return (
                      <div className="flex flex-col gap-1.5">
                        <label htmlFor="worker-collaborator" className="text-sm font-medium">
                          Cộng tác viên (CTV)
                        </label>
                        <select
                          id="worker-collaborator"
                          className={inputClass}
                          value={isVendor ? "" : (entryForm.collaborator_id ?? "")}
                          disabled={
                            loading ||
                            catalog === undefined ||
                            isVendor ||
                            isZeroKpiLoanRecruiterLocked
                          }
                          onChange={(event) => setEntryForm({
                            ...entryForm,
                            collaborator_id: event.target.value === "" ? null : event.target.value,
                          })}
                        >
                          {buildWorkerEditCollaboratorOptions({
                            catalogCollaborators: catalog?.collaborators,
                            currentCollaboratorId: isVendor
                              ? null
                              : (baseline?.collaboratorId ?? entryForm.collaborator_id ?? null),
                            currentCollaboratorDisplay:
                              baseline?.collaboratorDisplayName ?? row?.collaborator_display_name ?? null,
                          }).map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                        {isZeroKpiLoanRecruiterLocked ? (
                          <p
                            className="text-xs text-muted"
                            data-testid="worker-edit-loan-locked-recruiter-hint"
                          >
                            {LOAN_ZERO_KPI_RECRUITER_LOCKED_MESSAGE}
                          </p>
                        ) : null}
                      </div>
                    );
                  })()}
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="worker-labor-type" className="text-sm font-medium">
                      Loại hình lao động
                    </label>
                    <select id="worker-labor-type" className={inputClass}
                      value={(catalog?.labor_types ?? []).some((option) =>
                        option.labor_type_key === entryForm.labor_type) ? entryForm.labor_type : ""}
                      disabled={loading || catalog === undefined ||
                        (catalog.labor_types ?? []).length === 0}
                      onChange={(event) => setEntryForm({ ...entryForm,
                        labor_type: event.target.value })}>
                      <option value="">Chọn loại hình</option>
                      {sortedActiveLaborTypes(catalog?.labor_types).map((option) => (
                        <option key={option.labor_type_key} value={option.labor_type_key}>
                          {option.display_name}
                        </option>
                      ))}
                    </select>
                    {baseline !== null &&
                      !(catalog?.labor_types ?? []).some((option) =>
                        option.labor_type_key === baseline.laborType) && (
                      <small>Hiện tại: {baseline.laborTypeDisplay} · không còn hoạt động</small>
                    )}
                  </div>
                  {!loading && catalog === undefined && catalogDenied ? (
                    <p role="status" className={infoClass}>
                      Vai trò hiện tại không có quyền đọc danh mục; không thể chọn giá trị danh mục mới.
                    </p>
                  ) : null}
                  {!loading && catalog === undefined && !catalogDenied ? (
                    <p role="alert" className={errorClass}>
                      Không tải được danh mục hiện có. Không thể chọn dự án hoặc người tuyển mới.
                    </p>
                  ) : null}
                  {WORKER_FORM_FIELDS.map((field) => (
                    <div key={field} className="flex flex-col gap-1.5">
                      <label htmlFor={"worker-" + field} className="text-sm font-medium">
                        {WORKER_FIELD_LABELS[field]}
                      </label>
                      {mode === "correction" ? (
                        field === "gender" ? (
                          <select id="worker-gender" className={inputClass}
                            aria-label="Giới tính người lao động"
                            value={entryForm.workerDetails.gender.text}
                            onChange={(event) => setEntryForm({
                              ...entryForm,
                              workerDetails: {
                                ...entryForm.workerDetails,
                                gender: { state: "provided", text: event.target.value },
                              },
                            })}>
                            <option value="">Chưa chọn</option>
                            <option value="FEMALE">Nữ</option>
                            <option value="MALE">Nam</option>
                            <option value="OTHER">Khác</option>
                          </select>
                        ) : field === "date_of_birth" || field === "national_id_issued_at" ? (
                          <VnDateField id={"worker-" + field} className={inputClass}
                            aria-label={WORKER_FIELD_LABELS[field] + " người lao động"}
                            value={entryForm.workerDetails[field].text}
                            onChange={(iso) => setEntryForm({
                              ...entryForm,
                              workerDetails: {
                                ...entryForm.workerDetails,
                                [field]: { state: "provided", text: iso },
                              },
                            })} />
                        ) : (
                          <input id={"worker-" + field} className={inputClass}
                            aria-label={WORKER_FIELD_LABELS[field] + " người lao động"}
                            aria-describedby={field === "national_id" && cccdLocked ? "worker-national_id-locked-hint" : undefined}
                            inputMode={field === "national_id" || field === "phone" ? "numeric" : undefined}
                            readOnly={field === "national_id" && cccdLocked}
                            disabled={field === "national_id" && cccdLocked}
                            value={entryForm.workerDetails[field].text}
                            onChange={(event) => {
                              if (field === "national_id" && cccdLocked) return;
                              setEntryForm({
                                ...entryForm,
                                workerDetails: {
                                  ...entryForm.workerDetails,
                                  [field]: { state: "provided", text: event.target.value },
                                },
                              });
                            }} />
                        )
                      ) : (
                        <div className="grid gap-2 sm:grid-cols-[11rem_1fr]">
                          <select id={"worker-" + field + "-state"} className={inputClass}
                            aria-label={"Trạng thái " + WORKER_FIELD_LABELS[field]}
                            disabled={field === "national_id" && cccdLocked}
                            value={entryForm.workerDetails[field].state}
                            onChange={(event) => {
                              if (field === "national_id" && cccdLocked) return;
                              const state = event.target.value as WorkerFieldForm["state"];
                              setEntryForm({
                                ...entryForm,
                                workerDetails: {
                                  ...entryForm.workerDetails,
                                  [field]: { state, text: state === "provided"
                                    ? entryForm.workerDetails[field].text : "" },
                                },
                              });
                            }}>
                            <option value="provided">Có giá trị</option>
                            <option value="omitted">{OPTIONAL_STATE_LABELS.omitted}</option>
                            <option value="unknown">{OPTIONAL_STATE_LABELS.unknown}</option>
                             {field === "gender" ? null : (
                               <option value="intentionally_blank">
                                 {OPTIONAL_STATE_LABELS.intentionally_blank}
                               </option>
                             )}
                          </select>
                          {field === "gender" ? (
                            <select id="worker-gender" className={inputClass}
                              aria-label="Giới tính người lao động"
                              disabled={entryForm.workerDetails.gender.state !== "provided"}
                              value={entryForm.workerDetails.gender.text}
                              onChange={(event) => setEntryForm({ ...entryForm,
                                workerDetails: { ...entryForm.workerDetails,
                                  gender: { state: "provided", text: event.target.value } } })}>
                              <option value="">Chọn giới tính</option>
                              <option value="FEMALE">Nữ</option>
                              <option value="MALE">Nam</option>
                              <option value="OTHER">Khác</option>
                            </select>
                          ) : (
                            <input id={"worker-" + field} className={inputClass}
                              aria-label={WORKER_FIELD_LABELS[field] + " người lao động"}
                              aria-describedby={field === "national_id" && cccdLocked ? "worker-national_id-locked-hint" : undefined}
                              inputMode={field === "national_id" || field === "phone" ? "numeric" : undefined}
                              placeholder={field === "date_of_birth" || field === "national_id_issued_at"
                                ? "DD/MM/YYYY" : undefined}
                              readOnly={field === "national_id" && cccdLocked}
                              disabled={entryForm.workerDetails[field].state !== "provided" || (field === "national_id" && cccdLocked)}
                              value={entryForm.workerDetails[field].text}
                              onChange={(event) => {
                                if (field === "national_id" && cccdLocked) return;
                                setEntryForm({
                                  ...entryForm,
                                  workerDetails: {
                                    ...entryForm.workerDetails,
                                    [field]: { state: "provided", text: event.target.value },
                                  },
                                });
                              }} />
                          )}
                        </div>
                      )}
                      {field === "national_id" && cccdLocked ? (
                        <p id="worker-national_id-locked-hint" className="text-xs text-muted">
                          {WORKER_LOCKED_NATIONAL_ID_HINT}
                        </p>
                      ) : null}
                    </div>
                  ))}
                </section>
                ) : (
                  <p role="status" className={infoClass} data-testid="propose-worker-unavailable">
                    {nameAvailability.message}
                  </p>
                )
              ) : null}

              {(mode === "correction" || (mode === "proposal" && target === "PAYMENT")) ? (
                <section aria-labelledby="worker-bank-fields" className="space-y-4 rounded-xl
                  border border-border bg-surface p-4 shadow-[var(--shadow-card)]">
                  <div className="border-b border-primary/15 pb-2">
                    <h3 id="worker-bank-fields" className="text-[15px] font-semibold text-navy">{BANK_ACCOUNT_SECTION_LABEL}</h3>
                    <p className="mt-1 text-xs text-muted">
                      Cập nhật tên chủ tài khoản, số tài khoản và ngân hàng.
                    </p>
                  </div>
                  {mode === "correction" ? (
                    <>
                      <div className="flex flex-col gap-1.5">
                        <label htmlFor="bank-account" className="text-sm font-medium">Số tài khoản</label>
                        <input id="bank-account" className={inputClass} value={accountNumber}
                          inputMode="text"
                          placeholder="Nhập số tài khoản (chữ không dấu và số)"
                          onChange={(event) => setAccountNumber(event.target.value)} />
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <label htmlFor="bank-id" className="text-sm font-medium">Ngân hàng</label>
                        <DirectEditBankCombobox
                          id="bank-id"
                          options={mergedBankOptions}
                          selectedBankId={bankId}
                          queryText={bankQuery}
                          disabled={busy || loading}
                          onChange={(nextBankId, nextQueryText) => {
                            setBankId(nextBankId);
                            setBankQuery(nextQueryText);
                          }}
                        />
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <label htmlFor="bank-holder" className="text-sm font-medium">Tên chủ tài khoản</label>
                        <input id="bank-holder" className={inputClass} value={accountHolder}
                          placeholder="Nhập tên chủ tài khoản"
                          onChange={(event) => setAccountHolder(event.target.value)} />
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex flex-col gap-1.5">
                        <label htmlFor="bank-state" className="text-sm font-medium">
                          Trạng thái thông tin tài khoản ngân hàng
                        </label>
                        <select id="bank-state" className={inputClass} value={paymentState}
                          onChange={(event) => setPaymentState(event.target.value as PaymentState)}>
                          <option value="omitted">{PAYMENT_STATE_LABELS.omitted}</option>
                          <option value="unknown">{PAYMENT_STATE_LABELS.unknown}</option>
                          <option value="intentionally_blank">{PAYMENT_STATE_LABELS.intentionally_blank}</option>
                          <option value="provided">{PAYMENT_STATE_LABELS.provided}</option>
                        </select>
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <label htmlFor="bank-account" className="text-sm font-medium">Số tài khoản</label>
                        <input id="bank-account" className={inputClass} value={accountNumber}
                          disabled={paymentState !== "provided"}
                          onChange={(event) => setAccountNumber(event.target.value)} />
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <label htmlFor="bank-id" className="text-sm font-medium">Ngân hàng</label>
                        <select id="bank-id" className={inputClass} value={bankId}
                          disabled={paymentState !== "provided"}
                          onChange={(event) => setBankId(event.target.value)}>
                          <option value="">Chọn ngân hàng</option>
                          {bankId !== "" && !(catalog?.banks ?? []).some((bank) => bank.bank_id === bankId) ? (
                            <option value={bankId}>{baseline?.payment?.bank_name ?? "Ngân hàng hiện tại"}</option>
                          ) : null}
                          {(catalog?.banks ?? []).map((bank) => (
                            <option key={bank.bank_id} value={bank.bank_id}>{bank.display_name}</option>
                          ))}
                        </select>
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <label htmlFor="bank-holder" className="text-sm font-medium">Tên chủ tài khoản</label>
                        <input id="bank-holder" className={inputClass} value={accountHolder}
                          disabled={paymentState !== "provided"}
                          onChange={(event) => setAccountHolder(event.target.value)} />
                      </div>
                    </>
                  )}
                </section>
              ) : null}

              {(mode === "correction" || target === "WORK_STATUS") ? (
                <section aria-labelledby="worker-status-heading"
                  className="space-y-3 rounded-xl border border-border bg-surface p-4 shadow-[var(--shadow-card)]">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/15 pb-2">
                    <h3 id="worker-status-heading" className="text-[15px] font-semibold text-navy">
                      Trạng thái làm việc
                    </h3>
                    <p className="text-sm text-muted">
                      Trạng thái hiện tại: <strong className="text-foreground">
                        {workerStatusLabel(baseline?.status ?? row?.employment_status ?? null)}
                      </strong>
                    </p>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="worker-target-status" className="text-sm font-medium">
                      Trạng thái làm việc mới
                    </label>
                    <select id="worker-target-status" className={inputClass} value={targetStatus}
                      disabled={loading || baseline?.status == null}
                      onChange={(event) => { setTargetStatus(event.target.value); setMessage(null); }}>
                      <option value="">
                        {mode === "correction" ? "Giữ nguyên trạng thái" : "Chọn trạng thái"}
                      </option>
                      {(mode === "correction" && canActorFlexibleStatusEdit(actor, row)
                        ? allowedWorkStatusTargets(baseline?.status ?? null, { allowFlexibleReopen: true })
                        : allowedWorkStatusTargets(baseline?.status ?? null)
                      ).map((status) => (
                        <option
                          key={status}
                          value={status}
                          disabled={status === "OFF" && row?.intake_confirmation_status === "PENDING"}
                        >
                          {workerStatusLabel(status)}
                        </option>
                      ))}
                    </select>
                    {row?.intake_confirmation_status === "PENDING" ? (
                      <p
                        data-testid="propose-drawer-pending-offboard-note"
                        className="text-xs text-amber-700 dark:text-amber-300"
                      >
                        Đợt làm việc đang chờ xác nhận — nếu NLĐ không vào làm, vui lòng dùng Hủy đợt chờ.
                      </p>
                    ) : null}
                  </div>
                  {targetStatus !== "" ? <div className="flex flex-col gap-1.5">
                    <label htmlFor="worker-effective-date" className="text-sm font-medium">
                      {targetStatus === "OFF" ? "Ngày nghỉ việc" : "Ngày hiệu lực"}
                    </label>
                    <VnDateField id="worker-effective-date" className={inputClass}
                      min={(mode === "correction" && canActorFlexibleStatusEdit(actor, row)
                        ? (baseline?.firstWorkDate ?? row?.first_work_date)
                        : (baseline?.effectiveDate ?? row?.first_work_date)) ?? undefined}
                      max={
                        targetStatus === "OFF" &&
                        baseline?.subsequentEpisodeFirstWorkDate &&
                        baseline.subsequentEpisodeFirstWorkDate < today
                          ? baseline.subsequentEpisodeFirstWorkDate
                          : today
                      }
                      value={effectiveDate}
                      disabled={loading || baseline === null}
                      onChange={(iso) => setEffectiveDate(iso)} />
                    {targetStatus === "OFF" && baseline?.subsequentEpisodeFirstWorkDate ? (
                      <p
                        data-testid="propose-drawer-transfer-off-date-hint"
                        className="text-xs text-sky-700 dark:text-sky-300"
                      >
                        Tự động chọn ngày nghỉ không trùng đợt mới
                        {baseline.subsequentEpisodeProjectName
                          ? ` tại ${baseline.subsequentEpisodeProjectName}`
                          : ""}{" "}
                        (bắt đầu {formatVnDate(baseline.subsequentEpisodeFirstWorkDate)}). Bạn vẫn có thể sửa nếu nhớ ngày nghỉ thực tế sớm hơn.
                      </p>
                    ) : null}
                  </div> : null}
                  {targetStatus === "OFF" ? (
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor="worker-leave-reason" className="text-sm font-medium">Lý do nghỉ</label>
                      <input id="worker-leave-reason" className={inputClass} value={leaveReason}
                        required aria-required="true"
                        onChange={(event) => setLeaveReason(event.target.value)} />
                    </div>
                  ) : null}
                </section>
              ) : null}

              {mode === "correction" ? (
                <DirectEditFilesSection
                  canUpload={canUploadDocuments}
                  disabled={busy || loading || baseline === null}
                  fileVersions={baseline?.fileVersions ?? {}}
                  selectedFiles={selectedFiles}
                  fileStatuses={fileStatuses}
                  onSelectFile={(kind, file) => {
                    setMessage(null);
                    if (file === null) {
                      setSelectedFiles((prev) => {
                        const next = { ...prev };
                        delete next[kind];
                        return next;
                      });
                      setFileStatuses((prev) => {
                        const next = { ...prev };
                        delete next[kind];
                        return next;
                      });
                      return;
                    }
                    const check = checkDirectEditDocumentFile(kind, file);
                    if (!check.ok) {
                      setSelectedFiles((prev) => {
                        const next = { ...prev };
                        delete next[kind];
                        return next;
                      });
                      setFileStatuses((prev) => ({
                        ...prev,
                        [kind]: {
                          state: "error",
                          text: directEditDocumentErrorMessage(kind, check.code),
                        },
                      }));
                      return;
                    }
                    const hasExisting = (baseline?.fileVersions?.[kind] ?? 0) > 0;
                    setSelectedFiles((prev) => ({ ...prev, [kind]: file }));
                    setFileStatuses((prev) => ({
                      ...prev,
                      [kind]: {
                        state: "selected",
                        text: hasExisting
                          ? "Đã chọn tệp mới để thay thế tài liệu hiện có."
                          : "Đã chọn tệp mới để tải lên.",
                      },
                    }));
                  }}
                  onRetryFile={(kind) => { void retrySingleFile(kind); }}
                />
              ) : null}

              <div className="flex flex-col gap-1.5 rounded-xl border border-border bg-surface p-4 shadow-[var(--shadow-card)]">
                <label htmlFor={reasonId} className="text-sm font-medium text-navy">
                  {mode === "correction" && baseline?.status === "OFF" && targetStatus !== ""
                    ? "Lý do khôi phục / chỉnh sửa trạng thái (bắt buộc)"
                    : mode === "correction"
                      ? "Lý do chỉnh sửa (không bắt buộc)"
                      : "Lý do đề xuất (không bắt buộc)"}
                </label>
                <textarea id={reasonId}
                  maxLength={mode === "correction" ? 1000 : 4000}
                  aria-required={mode === "correction" && baseline?.status === "OFF" && targetStatus !== "" ? "true" : undefined}
                  className="min-h-24 w-full rounded-md border border-border bg-surface-muted p-3 text-sm
                    text-foreground outline-none focus:bg-surface focus-visible:ring-2 focus-visible:ring-ring/40"
                  value={reason} onChange={(event) => setReason(event.target.value)} />
              </div>
              {message ? <p role="alert" className={errorClass}>{message}</p> : null}
            </div>

            <footer className="flex shrink-0 justify-end gap-2 border-t border-border bg-surface px-4 py-3 sm:px-6">
              <button type="button" className={buttonClass} disabled={busy}
                onClick={() => onOpenChange(false)}>Huỷ</button>
              <button type="submit" className={primaryClass}
                disabled={busy || loading || baseline === null ||
                  (workerFieldMode && !nameAvailability.available)} aria-busy={busy}>
                {mode === "correction" ? "Lưu chỉnh sửa trực tiếp" : "Gửi đề xuất"}
              </button>
            </footer>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Tai Blob tu response thanh file; khong dung XLSX phia client va khong doc PII tu bang. */
function downloadFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * PRE-W2-P1 (T1A): hop thoai "Xuat Excel".
 *
 * Chi gui `scope` + bo loc hien tai + optional `reason` toi POST /api/direct-entry/workers/export;
 * khong gui authority va khong gui PII tu bang. Thanh cong => tai .xlsx tu response Blob. 422
 * row-limit => bao ro gioi han, khong tai file thieu dong. Khong log reason/body/PII.
 */
function WorkerExportDialog({
  open, scope, filters, onOpenChange, onDone,
}: {
  open: boolean;
  scope: WorkerExportScope | null;
  filters: WorkerDirectoryFilters;
  onOpenChange: (open: boolean) => void;
  onDone: (message: string) => void;
}) {
  const reasonId = useId();
  const notify = useNotify();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function submit(): Promise<void> {
    if (scope === null || busy) return;
    const request = buildWorkerExportRequest({
      scope, filters, reason: reason.trim() === "" ? null : reason.trim(),
    });
    if (!request.ok) { setMessage(workerExportRequestMessage(request.code)); return; }
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(API + "/workers/export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(request.body),
      });
      if (response.status === 200) {
        const blob = await response.blob();
        if (!(await isUsableWorkerExportBlob(blob, response.headers.get("content-type")))) {
          setBusy(false);
          notify.error({
            title: WORKER_EXPORT_EMPTY_FILE_MESSAGE,
            dedupeKey: "worker-export-err",
          });
          return;
        }
        downloadFile(blob, workerExportFilename(
          response.headers.get("content-disposition"), hcmTodayDate()));
        setBusy(false);
        onDone("Đã tải danh sách người lao động (.xlsx).");
        return;
      }
      const payload = await readJson(response);
      setBusy(false);
      notify.error({
        title: workerExportErrorMessage(response.status, payload),
        dedupeKey: "worker-export-err",
      });
    } catch {
      setBusy(false);
      notify.error({
        title: workerExportErrorMessage(0, null),
        dedupeKey: "worker-export-err",
      });
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next && !busy) onOpenChange(false); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-[var(--backdrop)] backdrop-blur-[7px]" data-ui-overlay-motion="true" />
        <Dialog.Content
          data-ui-dialog-motion="true"
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)]
            w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2
            overflow-hidden rounded-2xl border border-border bg-surface border-t-2 border-t-primary text-foreground shadow-[var(--shadow-dialog)]
            outline-none"
        >
          <form className="flex min-h-0 w-full flex-col"
            onSubmit={(event) => { event.preventDefault(); void submit(); }}>
            <header className="flex shrink-0 items-start justify-between gap-4 border-b-2 border-border
              bg-surface px-4 py-4 sm:px-5">
              <div>
                <Dialog.Title className="text-xl font-semibold text-navy">Xuất Excel</Dialog.Title>
                <Dialog.Description className="mt-1 text-sm text-muted">
                  Xuất danh sách người lao động theo đúng quan hệ và bộ lọc đang chọn. Lý do không
                  bắt buộc; thao tác vẫn được ghi nhận vào nhật ký.
                </Dialog.Description>
              </div>
              <button type="button" aria-label="Đóng xuất Excel" disabled={busy}
                className="inline-flex size-10 shrink-0 items-center justify-center rounded-full
                  border border-border bg-surface text-xl text-muted hover:bg-muted/10
                  hover:text-foreground focus-visible:outline-none focus-visible:ring-2
                  focus-visible:ring-ring/40 disabled:opacity-50"
                onClick={() => onOpenChange(false)}>×</button>
            </header>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-surface-muted px-4 py-4 sm:px-5">
              <p className={infoClass}>
                File có thể chứa đầy đủ CCCD, ngày sinh, số điện thoại, địa chỉ và thông tin tài
                khoản ngân hàng. Chỉ lưu hoặc chia sẻ với người có thẩm quyền.
              </p>
              <div className="flex flex-col gap-1.5 rounded-xl border border-border bg-surface p-4 shadow-[var(--shadow-card)]">
                <label htmlFor={reasonId} className="text-sm font-medium text-navy">
                  Lý do xuất (không bắt buộc)
                </label>
                <textarea id={reasonId}
                  maxLength={WORKER_EXPORT_REASON_MAX}
                  disabled={busy}
                  className="min-h-24 w-full rounded-md border border-border bg-surface-muted p-3 text-sm
                    text-foreground outline-none focus:bg-surface focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60"
                  value={reason} onChange={(event) => setReason(event.target.value)} />
              </div>
              {busy ? (
                <div role="status" aria-live="polite" data-testid="worker-export-pending" className={infoClass}>
                  <p>Đang tổng hợp dữ liệu và tạo tệp Excel trên máy chủ…</p>
                  <progress aria-label="Đang xuất danh sách người lao động" className="mt-2 h-2 w-full" />
                </div>
              ) : null}
              {message ? <p role="alert" className={errorClass}>{message}</p> : null}
            </div>

            <footer className="flex shrink-0 justify-end gap-2 border-t border-border bg-surface px-4 py-3 sm:px-5">
              <button type="button" className={buttonClass} disabled={busy}
                onClick={() => onOpenChange(false)}>Huỷ</button>
              <button type="submit" className={primaryClass}
                disabled={busy || scope === null} aria-busy={busy}>
                {busy ? "Đang xuất…" : "Tải xuống"}
              </button>
            </footer>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function DirectEditFilesSection({
  canUpload,
  disabled,
  fileVersions,
  selectedFiles,
  fileStatuses,
  onSelectFile,
  onRetryFile,
}: {
  canUpload: boolean;
  disabled: boolean;
  fileVersions: Readonly<Partial<Record<DirectEditDocumentType, number>>>;
  selectedFiles: Readonly<Partial<Record<DirectEditDocumentType, File>>>;
  fileStatuses: Readonly<Partial<Record<DirectEditDocumentType, DirectEditFileStatus>>>;
  onSelectFile: (kind: DirectEditDocumentType, file: File | null) => void;
  onRetryFile: (kind: DirectEditDocumentType) => void;
}) {
  const smallBtnClass = buttonClasses({ variant: "secondary", size: "sm" });
  return (
    <section
      aria-labelledby="worker-files-heading"
      data-testid="direct-edit-documents-section"
      className="space-y-4 rounded-xl border border-border bg-surface p-4 shadow-[var(--shadow-card)]"
    >
      <div className="border-b border-primary/15 pb-2">
        <h3 id="worker-files-heading" className="text-[15px] font-semibold text-navy">Tài liệu hồ sơ</h3>
        <p className="mt-1 text-xs text-muted">
          Tải mới hoặc thay thế ảnh NLĐ, CCCD mặt trước, CCCD mặt sau và hợp đồng lao động. Mỗi tệp
          được tải lên kho lưu trữ riêng tư và xác thực độc lập.
        </p>
      </div>
      {!canUpload ? (
        <p role="status" data-testid="direct-edit-documents-denied" className={infoClass}>
          Tài khoản hiện tại chưa được cấp quyền tải tài liệu hồ sơ (document_upload). Bạn vẫn có
          thể lưu thông tin cá nhân, công việc và tài khoản ngân hàng.
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {DIRECT_EDIT_DOCUMENT_TYPES.map((kind) => {
          const currentVersion = fileVersions[kind] ?? 0;
          const selectedFile = selectedFiles[kind];
          const status = fileStatuses[kind];
          const inputId = "direct-edit-doc-" + kind;
          return (
            <div
              key={kind}
              data-testid={"direct-edit-doc-row-" + kind}
              className="rounded-lg border border-border bg-surface-muted p-3 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={inputId} className="text-sm font-medium text-navy">
                  {DIRECT_EDIT_DOCUMENT_LABELS[kind]}
                </label>
                <StatusBadge tone={currentVersion > 0 ? "success" : "neutral"}>
                  {currentVersion > 0
                    ? "Hiện có v" + currentVersion + " · Thay thế"
                    : "Chưa có · Tải mới"}
                </StatusBadge>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id={inputId}
                  data-testid={"direct-edit-doc-input-" + kind}
                  type="file"
                  accept={DIRECT_EDIT_DOCUMENT_ACCEPT[kind]}
                  disabled={disabled || !canUpload || status?.state === "uploading"}
                  className="sr-only"
                  onChange={(event) => {
                    const nextFile = event.currentTarget.files?.[0] ?? null;
                    onSelectFile(kind, nextFile);
                    event.currentTarget.value = "";
                  }}
                />
                <label
                  htmlFor={inputId}
                  className={
                    "inline-flex h-9 items-center gap-1.5 rounded-lg border border-primary/50 bg-primary/10 px-3.5 text-xs font-semibold text-primary transition-colors " +
                    (disabled || !canUpload || status?.state === "uploading"
                      ? "cursor-not-allowed opacity-50 pointer-events-none"
                      : "cursor-pointer hover:bg-primary/15")
                  }
                >
                  {selectedFile !== undefined
                    ? "Chọn lại tệp"
                    : currentVersion > 0
                      ? "Chọn ảnh / tệp thay thế"
                      : "Chọn ảnh / tệp tải lên"}
                </label>
                <span className="text-xs text-muted">
                  {selectedFile !== undefined
                    ? `Tệp đã chọn · ${(selectedFile.size / (1024 * 1024)).toFixed(2)} MiB`
                    : "Chưa chọn tệp nào"}
                </span>
                {selectedFile !== undefined && status?.state !== "uploading" ? (
                  <button
                    type="button"
                    className={smallBtnClass}
                    disabled={disabled}
                    onClick={() => onSelectFile(kind, null)}
                  >
                    Bỏ chọn
                  </button>
                ) : null}
              </div>
              {status !== undefined ? (
                <div
                  role={status.state === "error" ? "alert" : "status"}
                  data-testid={"direct-edit-doc-status-" + kind}
                  className={
                    status.state === "error"
                      ? "flex flex-wrap items-center justify-between gap-2 " + errorClass
                      : status.state === "saved"
                        ? successClass
                        : infoClass
                  }
                >
                  <span>{status.text}</span>
                  {status.state === "error" && selectedFile !== undefined ? (
                    <button
                      type="button"
                      data-testid={"direct-edit-doc-retry-" + kind}
                      className={smallBtnClass}
                      disabled={disabled}
                      onClick={() => onRetryFile(kind)}
                    >
                      Thử lại tệp này
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function DirectEditBankCombobox({
  id,
  options,
  selectedBankId,
  queryText,
  disabled,
  onChange,
}: {
  id: string;
  options: readonly MergedBankCatalogOption[];
  selectedBankId: string;
  queryText: string;
  disabled: boolean;
  onChange: (bankId: string, queryText: string) => void;
}) {
  const listboxId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const searchItems = useMemo(
    () =>
      options.map((option) => ({
        id: option.bank_id,
        label: option.label,
        keywords: option.keywords,
      })),
    [options],
  );

  const filteredItems = useMemo(
    () => filterCatalogSearchOptions(searchItems, queryText),
    [searchItems, queryText],
  );

  const optionById = useMemo(
    () => new Map(options.map((option) => [option.bank_id, option])),
    [options],
  );

  const selectedOption = useMemo(
    () =>
      (selectedBankId !== "" ? optionById.get(selectedBankId) : undefined) ??
      resolveBankCatalogOption(options, queryText),
    [optionById, options, queryText, selectedBankId],
  );

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent): void {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  function selectBankOption(option: MergedBankCatalogOption): void {
    onChange(option.bank_id, option.short_name);
    setOpen(false);
  }

  return (
    <div ref={rootRef} className="relative flex flex-col gap-1">
      <input
        id={id}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listboxId}
        disabled={disabled}
        className={inputClass}
        value={queryText}
        placeholder="Tìm mã ngân hàng, tên thường gọi hoặc tên đầy đủ (VD: TCB, Techcombank)"
        onFocus={() => {
          if (!disabled) {
            setOpen(true);
            setActiveIndex(0);
          }
        }}
        onChange={(event) => {
          const nextText = event.target.value;
          const resolved = resolveBankCatalogOption(options, nextText);
          onChange(resolved?.bank_id ?? "", nextText);
          setOpen(true);
          setActiveIndex(0);
        }}
        onKeyDown={(event) => {
          const action = typeaheadKeyAction(event.key, event.nativeEvent.isComposing);
          if (action === "up" || action === "down") {
            event.preventDefault();
            setOpen(true);
            setActiveIndex((current) =>
              moveTypeaheadIndex(current, filteredItems.length, action),
            );
          } else if (action === "close" || action === "tab") {
            setOpen(false);
          } else if (action === "commit") {
            const candidate = filteredItems[activeIndex];
            const bankOption = candidate ? optionById.get(candidate.id) : undefined;
            if (bankOption !== undefined) {
              event.preventDefault();
              selectBankOption(bankOption);
            }
          }
        }}
      />
      {selectedOption !== null && selectedOption !== undefined ? (
        <p className="text-xs text-muted" data-testid="direct-edit-bank-resolved">
          {selectedOption.label}
        </p>
      ) : queryText.trim() !== "" ? (
        <p className="text-xs text-muted" data-testid="direct-edit-bank-custom">
          Chưa có trong danh mục — sẽ lưu tên ngân hàng dạng tham chiếu.
        </p>
      ) : null}
      {open ? (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Danh mục ngân hàng VietQR"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-60 overflow-y-auto rounded-xl border border-border bg-surface p-1 text-foreground shadow-lg"
        >
          {filteredItems.length === 0 ? (
            <p className="px-3 py-2 text-xs text-muted">
              Không khớp danh mục VietQR — nhấn Lưu để giữ tên ngân hàng đã nhập làm tham chiếu.
            </p>
          ) : (
            filteredItems.slice(0, 30).map((item, index) => {
              const bankOption = optionById.get(item.id);
              if (bankOption === undefined) return null;
              const isSelected = selectedOption?.bank_id === bankOption.bank_id;
              return (
                <button
                  key={bankOption.bank_id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={
                    "flex w-full flex-col items-start rounded-lg px-3 py-2 text-left text-sm " +
                    (index === activeIndex ? "bg-muted/15 font-medium" : "hover:bg-muted/10")
                  }
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectBankOption(bankOption)}
                >
                  <span>
                    {bankOption.short_name} ({bankOption.bank_code})
                  </span>
                  <span className="text-xs text-muted">{bankOption.official_name}</span>
                </button>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}

/* ---------- Phase 5.3: URL sync helpers, direct Cho nghỉ & root profile search ---------- */

function sanitizeClientUuid(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

function sanitizeClientProjectId(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!SAFE_PROJECT_ID_RE.test(trimmed) || RAW_DIGIT_ID_RE.test(trimmed)) return null;
  return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

const ISO_DATE_PARAM_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

function sanitizeClientIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = ISO_DATE_PARAM_RE.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() + 1 !== month ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return trimmed;
}

export function readWorkerDirectoryQueryFromSearch(search: string): {
  scope?: WorkerScopeTab;
  projectId?: string;
  entryId?: string;
  workerId?: string;
  intakeConfirmationStatus?: "" | WorkerDirectoryIntakeConfirmationStatus;
  firstWorkDateFrom?: string;
  firstWorkDateTo?: string;
  tab?: string;
  onlyUnattached?: boolean;
  hasWorkerAccountOnly?: boolean;
  legacyProfilesTab?: boolean;
  hasDirectoryParams: boolean;
} {
  const params = new URLSearchParams(search);
  const rawScope = params.get("scope")?.trim();
  const scope =
    rawScope === "managed" || rawScope === "recruited" || rawScope === "team" || rawScope === "all"
      ? rawScope
      : undefined;
  const projectId = sanitizeClientProjectId(params.get("project_id")) ?? undefined;
  const entryId = sanitizeClientUuid(params.get("entry_id")) ?? undefined;
  const workerId = sanitizeClientUuid(params.get("worker_id")) ?? undefined;
  const rawConfirmation = params.get("intake_confirmation_status")?.trim();
  const intakeConfirmationStatus =
    rawConfirmation === "PENDING" || rawConfirmation === "CONFIRMED"
      ? rawConfirmation
      : params.has("intake_confirmation_status")
        ? ""
        : undefined;
  const firstWorkDateFrom = sanitizeClientIsoDate(params.get("first_work_date_from")) ?? undefined;
  const firstWorkDateTo = sanitizeClientIsoDate(params.get("first_work_date_to")) ?? undefined;
  const tab = params.get("tab")?.trim() || undefined;
  const pageTabParam = params.get("page_tab")?.trim() || undefined;
  const legacyProfilesTab = tab === "profiles" || pageTabParam === "profiles";
  const rawOnlyUnattached = params.get("only_unattached")?.trim();
  const onlyUnattached =
    legacyProfilesTab || rawOnlyUnattached === "true"
      ? true
      : rawOnlyUnattached === "false"
        ? false
        : undefined;
  const rawHasWorkerAccountOnly = params.get("has_worker_account_only")?.trim();
  const hasWorkerAccountOnly =
    rawHasWorkerAccountOnly === "true" || rawHasWorkerAccountOnly === "1"
      ? true
      : rawHasWorkerAccountOnly === "false" || rawHasWorkerAccountOnly === "0"
        ? false
        : undefined;
  const hasDirectoryParams =
    params.has("project_id") ||
    params.has("entry_id") ||
    params.has("worker_id") ||
    params.has("first_work_date_from") ||
    params.has("first_work_date_to");
  return {
    scope,
    projectId,
    entryId,
    workerId,
    intakeConfirmationStatus,
    firstWorkDateFrom,
    firstWorkDateTo,
    tab,
    ...(onlyUnattached !== undefined ? { onlyUnattached } : {}),
    ...(hasWorkerAccountOnly !== undefined ? { hasWorkerAccountOnly } : {}),
    ...(legacyProfilesTab ? { legacyProfilesTab } : {}),
    hasDirectoryParams,
  };
}

export function buildWorkerDirectoryUrlSearch(input: {
  pageTab?: WorkerPageTab | "profiles";
  tab: WorkerOperationsTab | null;
  onlyUnattached?: boolean;
  hasWorkerAccountOnly?: boolean;
  projectId: string;
  entryId: string;
  workerId: string;
  intakeConfirmationStatus: "" | WorkerDirectoryIntakeConfirmationStatus;
  firstWorkDateFrom?: string;
  firstWorkDateTo?: string;
  keepReviewHoldsTab?: boolean;
}): string {
  const params = new URLSearchParams();
  const activeScope = input.tab !== null ? tabScope(input.tab) : null;
  if (activeScope !== null) {
    params.set("scope", activeScope);
  }
  const safeProject = sanitizeClientProjectId(input.projectId);
  if (safeProject) params.set("project_id", safeProject);
  const safeEntry = sanitizeClientUuid(input.entryId);
  if (safeEntry) params.set("entry_id", safeEntry);
  const safeWorker = sanitizeClientUuid(input.workerId);
  if (safeWorker) params.set("worker_id", safeWorker);
  if (
    input.intakeConfirmationStatus === "PENDING" ||
    input.intakeConfirmationStatus === "CONFIRMED"
  ) {
    params.set("intake_confirmation_status", input.intakeConfirmationStatus);
  }
  const safeDateFrom = sanitizeClientIsoDate(input.firstWorkDateFrom);
  const safeDateTo = sanitizeClientIsoDate(input.firstWorkDateTo);
  if (!safeDateFrom || !safeDateTo || safeDateFrom <= safeDateTo) {
    if (safeDateFrom) params.set("first_work_date_from", safeDateFrom);
    if (safeDateTo) params.set("first_work_date_to", safeDateTo);
  }
  if (input.onlyUnattached) {
    params.set("only_unattached", "true");
  }
  if (input.hasWorkerAccountOnly && !input.onlyUnattached) {
    params.set("has_worker_account_only", "true");
  }
  if (
    input.pageTab === "crm-handoff" ||
    input.pageTab === "review-holds"
  ) {
    params.set("tab", input.pageTab);
  } else if (input.pageTab === undefined && input.keepReviewHoldsTab) {
    params.set("tab", "review-holds");
  }
  return params.toString();
}

const ROOT_PROFILE_PAGE_SIZE = 25;

export function buildRootProfileSearchPayload(
  rawInput: string,
  options?: {
    onlyUnattached?: boolean;
    pageSize?: number;
    offset?: number;
  },
): Record<string, unknown> {
  const pageSize =
    typeof options?.pageSize === "number" &&
    Number.isSafeInteger(options.pageSize) &&
    options.pageSize > 0
      ? options.pageSize
      : ROOT_PROFILE_PAGE_SIZE;
  const offset =
    typeof options?.offset === "number" &&
    Number.isSafeInteger(options.offset) &&
    options.offset >= 0
      ? options.offset
      : 0;
  const base: Record<string, unknown> = {
    page_size: pageSize,
    offset,
    ...(typeof options?.onlyUnattached === "boolean"
      ? { only_unattached: options.onlyUnattached }
      : {}),
  };
  const trimmed = rawInput.trim();
  if (trimmed === "") {
    return base;
  }
  const compactDigits = trimmed.replace(/[\s.-]+/g, "");
  if (/^[0-9]{12}$/.test(compactDigits) && compactDigits !== "000000000000") {
    const key = "national" + "_id";
    return { [key]: compactDigits, ...base };
  }
  if (/^(?:NLD-[0-9]{1,}|hrp-[0-9a-z-]{1,})$/i.test(trimmed)) {
    return { code: trimmed, ...base };
  }
  return { query: trimmed, ...base };
}

type RootProfileSearchResultItem = {
  worker_id: string;
  worker_code: string;
  display_name: string;
  date_of_birth?: string | null;
  gender?: string | null;
  phone?: string | null;
  phone_masked?: boolean;
  in_my_scope?: boolean;
  national_id: string | null;
  national_id_masked: string | null;
  version?: number;
  identity_status?: WorkerIdentityStatus;
  worker_account_id?: string | null;
  worker_account_linked?: boolean;
  can_reset_worker_password?: boolean;
  worker_account_state?: WorkerSearchAccountState | null;
  worker_account_origin?: string | null;
  worker_registration_phone?: string | null;
  worker_login_username?: string | null;
  worker_account_has_cccd?: boolean;
  episode_count: number;
  active_episode_count?: number;
  off_episode_count?: number;
  matched_via: string;
};

type RootProfileSearchPage = {
  items: RootProfileSearchResultItem[];
  total: number;
  page_size: number;
  offset: number;
};

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function readSearchAccountState(value: unknown): WorkerSearchAccountState | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (
    value === "AVAILABLE" ||
    value === "MISSING_CCCD" ||
    value === "EXISTS" ||
    value === "NEEDS_VERIFICATION"
  ) {
    return value;
  }
  return undefined;
}

export function resolveRootProfileEpisodeLookupScopes(
  allowedTabs: readonly WorkerOperationsTab[],
  preferredTab: WorkerOperationsTab | null,
): WorkerScopeTab[] {
  const scopes: WorkerScopeTab[] = [];
  const pushIfAllowed = (candidate: WorkerOperationsTab | null) => {
    if (candidate === null) return;
    const candidateScope = tabScope(candidate);
    if (
      candidateScope !== null &&
      allowedTabs.includes(candidate) &&
      !scopes.includes(candidateScope)
    ) {
      scopes.push(candidateScope);
    }
  };
  pushIfAllowed("all");
  pushIfAllowed(preferredTab);
  pushIfAllowed("team");
  pushIfAllowed("managed");
  pushIfAllowed("recruited");
  return scopes;
}

export function parseRootProfileSearchResponse(payload: unknown): RootProfileSearchPage | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  if (record.ok !== true || !Array.isArray(record.items)) return null;
  const out: RootProfileSearchResultItem[] = [];
  for (const item of record.items) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    if (
      typeof row.worker_id !== "string" ||
      typeof row.worker_code !== "string" ||
      typeof row.display_name !== "string" ||
      typeof row.episode_count !== "number"
    ) {
      return null;
    }
    const accountState = readSearchAccountState(row.worker_account_state);
    const identityStatus =
      row.identity_status === "VERIFIED" ||
      row.identity_status === "PENDING_VERIFICATION" ||
      row.identity_status === "LEGACY_UNVERIFIED"
        ? row.identity_status
        : undefined;
    out.push({
      worker_id: row.worker_id,
      worker_code: row.worker_code,
      display_name: row.display_name,
      ...(typeof row.date_of_birth === "string" || row.date_of_birth === null
        ? { date_of_birth: row.date_of_birth }
        : {}),
      ...(typeof row.gender === "string" || row.gender === null
        ? { gender: row.gender }
        : {}),
      ...(typeof row.phone === "string" || row.phone === null
        ? { phone: row.phone }
        : {}),
      ...(typeof row.phone_masked === "boolean"
        ? { phone_masked: row.phone_masked }
        : {}),
      ...(typeof row.in_my_scope === "boolean"
        ? { in_my_scope: row.in_my_scope }
        : {}),
      national_id: typeof row.national_id === "string" ? row.national_id : null,
      national_id_masked: typeof row.national_id_masked === "string" ? row.national_id_masked : null,
      ...(typeof row.version === "number" && Number.isSafeInteger(row.version) && row.version >= 1
        ? { version: row.version }
        : {}),
      ...(identityStatus !== undefined ? { identity_status: identityStatus } : {}),
      ...(typeof row.worker_account_id === "string" || row.worker_account_id === null
        ? { worker_account_id: row.worker_account_id }
        : {}),
      ...(typeof row.worker_account_linked === "boolean"
        ? { worker_account_linked: row.worker_account_linked }
        : {}),
      ...(typeof row.can_reset_worker_password === "boolean"
        ? { can_reset_worker_password: row.can_reset_worker_password }
        : {}),
      ...(accountState !== undefined ? { worker_account_state: accountState } : {}),
      ...(typeof row.worker_account_origin === "string" || row.worker_account_origin === null
        ? { worker_account_origin: row.worker_account_origin }
        : {}),
      ...(typeof row.worker_registration_phone === "string" || row.worker_registration_phone === null
        ? { worker_registration_phone: row.worker_registration_phone }
        : {}),
      ...(typeof row.worker_login_username === "string" || row.worker_login_username === null
        ? { worker_login_username: row.worker_login_username }
        : {}),
      ...(typeof row.worker_account_has_cccd === "boolean"
        ? { worker_account_has_cccd: row.worker_account_has_cccd }
        : {}),
      episode_count: row.episode_count,
      ...(isNonNegativeInt(row.active_episode_count)
        ? { active_episode_count: row.active_episode_count }
        : {}),
      ...(isNonNegativeInt(row.off_episode_count)
        ? { off_episode_count: row.off_episode_count }
        : {}),
      matched_via: typeof row.matched_via === "string" ? row.matched_via : "LIST",
    });
  }
  const total = isNonNegativeInt(record.total) ? record.total : out.length;
  const pageSize =
    isNonNegativeInt(record.page_size) && record.page_size > 0
      ? record.page_size
      : ROOT_PROFILE_PAGE_SIZE;
  const offset = isNonNegativeInt(record.offset) ? record.offset : 0;
  return { items: out, total, page_size: pageSize, offset };
}

function parseRootProfileSearchItems(payload: unknown): RootProfileSearchResultItem[] | null {
  return parseRootProfileSearchResponse(payload)?.items ?? null;
}

function RootProfileStatusPills({
  item,
}: {
  item: Pick<
    RootProfileSearchResultItem,
    "episode_count" | "active_episode_count" | "off_episode_count"
  >;
}) {
  if (item.episode_count === 0) {
    return <StatusBadge tone="warning">{WORKER_NO_PROJECT_LABEL}</StatusBadge>;
  }
  const hasBreakdown =
    typeof item.active_episode_count === "number" ||
    typeof item.off_episode_count === "number";
  if (hasBreakdown) {
    const activeCount = item.active_episode_count ?? 0;
    const offCount = item.off_episode_count ?? 0;
    if (activeCount > 0 || offCount > 0) {
      return (
        <>
          {activeCount > 0 ? (
            <StatusBadge tone="success" dot>
              Đang làm ({activeCount})
            </StatusBadge>
          ) : null}
          {offCount > 0 ? (
            <StatusBadge tone="neutral">
              Đã nghỉ ({offCount})
            </StatusBadge>
          ) : null}
        </>
      );
    }
  }
  return <StatusBadge tone="neutral">{item.episode_count} đợt làm việc</StatusBadge>;
}

function makeStableKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "op-" + String(Date.now()) + "-" + Math.random().toString(36).slice(2, 10);
}

function RootProfileAccountStatusBadge({
  item,
}: {
  item: Pick<
    RootProfileSearchResultItem,
    "worker_code" | "worker_account_state" | "worker_account_origin" | "worker_account_has_cccd"
  >;
}) {
  const isSelfRegistered = item.worker_account_origin === "SELF_REGISTERED";
  const missingCccdAfterSelfReg =
    isSelfRegistered && item.worker_account_has_cccd === false;
  if (item.worker_account_state === "EXISTS") {
    return (
      <>
        <StatusBadge
          tone="success"
          dataTestId={`root-profile-account-exists-${item.worker_code}`}
        >
          Đã có tài khoản
        </StatusBadge>
        {isSelfRegistered ? (
          <StatusBadge
            tone="info"
            dataTestId={`root-profile-self-registered-${item.worker_code}`}
          >
            Tự đăng ký
          </StatusBadge>
        ) : null}
        {missingCccdAfterSelfReg ? (
          <StatusBadge
            tone="warning"
            dataTestId={`root-profile-missing-cccd-${item.worker_code}`}
          >
            Chưa cập nhật CCCD
          </StatusBadge>
        ) : null}
      </>
    );
  }
  if (item.worker_account_state === "MISSING_CCCD") {
    return (
      <StatusBadge
        tone="warning"
        dataTestId={`root-profile-account-missing-cccd-${item.worker_code}`}
      >
        Thiếu CCCD
      </StatusBadge>
    );
  }
  if (item.worker_account_state === "NEEDS_VERIFICATION") {
    return (
      <StatusBadge
        tone="warning"
        dataTestId={`root-profile-account-needs-verification-${item.worker_code}`}
      >
        Cần xác minh CCCD / hồ sơ
      </StatusBadge>
    );
  }
  return null;
}

function RootProfileSearchPanel({
  canFilterDirectory,
  workerPortalEnabled = false,
  canSetUsername = false,
  openingDetailWorkerId = null,
  externalRowPatches,
  refreshSeq = 0,
  controlledQuery,
  embeddedUnattachedMode = false,
  onTotalChange,
  onSearchLoaded,
  onFilterByWorkerId,
  onViewProfileDetail,
  onAccountProvisioned,
  onEditRootUsername,
}: {
  canFilterDirectory: boolean;
  workerPortalEnabled?: boolean;
  canSetUsername?: boolean;
  openingDetailWorkerId?: string | null;
  externalRowPatches?: Readonly<Record<string, Partial<RootProfileSearchResultItem>>>;
  refreshSeq?: number;
  controlledQuery?: string;
  embeddedUnattachedMode?: boolean;
  onTotalChange?: (total: number | null) => void;
  onSearchLoaded?: () => void;
  onFilterByWorkerId: (workerId: string) => void;
  onViewProfileDetail: (item: RootProfileSearchResultItem, opener: HTMLElement | null) => void;
  onAccountProvisioned?: (entryId: string, verifiedLink?: boolean, workerId?: string | null) => void;
  onEditRootUsername?: (item: RootProfileSearchResultItem, opener: HTMLElement | null) => void;
}) {
  const notify = useNotify();
  const inputId = useId();
  const [queryText, setQueryText] = useState("");
  const [onlyUnassigned, setOnlyUnassigned] = useState(embeddedUnattachedMode);
  const [activeSearch, setActiveSearch] = useState({
    queryText: controlledQuery ?? "",
    onlyUnassigned: embeddedUnattachedMode,
  });
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [errorText, setErrorText] = useState("");
  const [items, setItems] = useState<RootProfileSearchResultItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState(ROOT_PROFILE_PAGE_SIZE);
  const [provisioningWorkerId, setProvisioningWorkerId] = useState<string | null>(null);
  const [provisionDialogTarget, setProvisionDialogTarget] =
    useState<WorkerAccountProvisionDialogTarget | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const lastRefreshSeqRef = useRef(refreshSeq);
  const activeSearchRef = useRef({ state, activeSearch, offset });
  const onSearchLoadedRef = useRef(onSearchLoaded);
  const onTotalChangeRef = useRef(onTotalChange);

  useEffect(() => () => controllerRef.current?.abort(), []);

  useEffect(() => {
    activeSearchRef.current = { state, activeSearch, offset };
    onSearchLoadedRef.current = onSearchLoaded;
    onTotalChangeRef.current = onTotalChange;
  }, [state, activeSearch, offset, onSearchLoaded, onTotalChange]);

  const visibleItems = useMemo(() => {
    if (!externalRowPatches) return items;
    return items.map((row) => {
      const patch = externalRowPatches[row.worker_id];
      return patch ? { ...row, ...patch } : row;
    });
  }, [items, externalRowPatches]);

  async function provisionRootProfile(item: RootProfileSearchResultItem): Promise<void> {
    if (provisioningWorkerId !== null || item.worker_account_state !== "AVAILABLE") return;
    let expectedVersion = item.version ?? null;
    if (expectedVersion === null) {
      setProvisioningWorkerId(item.worker_id);
      const statusRes = await fetchWorkerProfileAccountStatus(item.worker_id);
      setProvisioningWorkerId(null);
      if (!statusRes.ok) {
        notify.error({ title: sanitizeWorkerSensitiveText(statusRes.message) });
        return;
      }
      expectedVersion = statusRes.data.profile_version;
    }
    setProvisionDialogTarget({
      mode: "profile",
      workerId: item.worker_id,
      expectedVersion,
      displayName: item.display_name,
      workerCode: item.worker_code,
      cccdMasked: item.national_id_masked,
    });
  }

  const runSearch = useCallback(async (
    nextQueryText: string,
    nextOnlyUnassigned: boolean,
    nextOffset = 0,
  ): Promise<void> => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const safeOffset = Math.max(0, nextOffset);
    const requestPayload = buildRootProfileSearchPayload(nextQueryText, {
      onlyUnattached: nextOnlyUnassigned,
      pageSize: ROOT_PROFILE_PAGE_SIZE,
      offset: safeOffset,
    });
    const requestJson = JSON.stringify(requestPayload);

    setActiveSearch({ queryText: nextQueryText, onlyUnassigned: nextOnlyUnassigned });
    setState("loading");
    setErrorText("");
    try {
      const response = await fetch(API + "/worker-profiles/search", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        credentials: "same-origin",
        signal: controller.signal,
        body: requestJson,
      });
      if (controller.signal.aborted) return;
      const body = await readJson(response);
      if (controller.signal.aborted) return;
      if (response.status === 403) {
        setState("error");
        setErrorText("Tài khoản hiện tại không có quyền tra cứu hồ sơ NLĐ.");
        setItems([]);
        setTotal(0);
        setOffset(0);
        return;
      }
      const parsed = response.status === 200 ? parseRootProfileSearchResponse(body) : null;
      if (parsed === null) {
        setState("error");
        setErrorText("Không tải được kết quả tra cứu hồ sơ NLĐ. Vui lòng thử lại.");
        setItems([]);
        setTotal(0);
        setOffset(0);
        return;
      }
      setItems(parsed.items);
      setTotal(parsed.total);
      setOffset(parsed.offset);
      setPageSize(parsed.page_size);
      setState("ready");
      onTotalChangeRef.current?.(parsed.total);
      onSearchLoadedRef.current?.();
    } catch {
      if (controller.signal.aborted) return;
      setState("error");
      setErrorText("Mất kết nối khi tra cứu hồ sơ NLĐ.");
    }
  }, []);

  useEffect(() => {
    if (!embeddedUnattachedMode) return;
    queueMicrotask(() => {
      void runSearch(controlledQuery ?? "", true, 0);
    });
  }, [embeddedUnattachedMode, controlledQuery, runSearch]);

  useEffect(() => {
    if (refreshSeq === lastRefreshSeqRef.current) return;
    lastRefreshSeqRef.current = refreshSeq;
    const snap = activeSearchRef.current;
    if (snap.state === "ready") {
      void runSearch(snap.activeSearch.queryText, snap.activeSearch.onlyUnassigned, snap.offset);
    }
  }, [refreshSeq, runSearch]);

  const rangeStart = items.length > 0 ? offset + 1 : 0;
  const rangeEnd = offset + items.length;
  const hasPrevPage = offset > 0;
  const hasNextPage = rangeEnd < total;

  return (
    <section
      aria-labelledby="root-profile-search-heading"
      data-testid="root-profile-search-panel"
      className={styles.rootSearchCard}
    >
      {embeddedUnattachedMode ? (
        <div className={styles.rootSearchHeader}>
          <div>
            <h2 id="root-profile-search-heading" className="text-base font-semibold text-navy">
              Hồ sơ NLĐ chưa vào dự án
            </h2>
            <p className="text-xs text-muted">
              Các hồ sơ gốc đã có mã NLD- nhưng chưa gắn đợt làm việc tại dự án nào.
            </p>
          </div>
        </div>
      ) : (
        <>
          <div className={styles.rootSearchHeader}>
            <div>
              <h2 id="root-profile-search-heading" className="text-base font-semibold text-navy">
                Hồ sơ NLĐ / Chưa vào dự án
              </h2>
              <p className="text-xs text-muted">
                Tra cứu theo họ tên tiếng Việt, số CCCD 12 số, mã NLD-xxxxxxx hoặc mã đợt (bao gồm Chưa vào dự án — hồ sơ đã có mã NLD-, chưa gắn đợt làm việc — và NLĐ đã nghỉ việc).
              </p>
            </div>
            <button
              type="button"
              data-testid="root-profile-load-unassigned"
              className={buttonClass}
              disabled={state === "loading"}
              onClick={() => {
                setQueryText("");
                setOnlyUnassigned(true);
                void runSearch("", true, 0);
              }}
            >
              Xem hồ sơ chưa vào dự án
            </button>
          </div>

          <form
            className={styles.rootSearchForm}
            onSubmit={(event) => {
              event.preventDefault();
              void runSearch(queryText, onlyUnassigned, 0);
            }}
          >
            <label htmlFor={inputId} className="sr-only">
              Tìm hồ sơ NLĐ theo tên, CCCD, mã NLD hoặc mã đợt
            </label>
            <input
              id={inputId}
              data-testid="root-profile-search-input"
              type="search"
              maxLength={200}
              className={inputClass + " " + styles.rootSearchInput}
              placeholder="Nhập họ tên, CCCD 12 số, NLD-xxxxxxx hoặc mã đợt…"
              value={queryText}
              onChange={(event) => setQueryText(event.target.value)}
            />
            <label className="inline-flex items-center gap-1.5 text-xs text-muted">
              <input
                type="checkbox"
                data-testid="root-profile-only-unassigned"
                className="size-4 accent-primary"
                checked={onlyUnassigned}
                onChange={(event) => {
                  const nextChecked = event.target.checked;
                  setOnlyUnassigned(nextChecked);
                  if (state === "ready" || state === "error") {
                    void runSearch(queryText, nextChecked, 0);
                  }
                }}
              />
              <span>Chưa vào dự án (hồ sơ đã có mã NLD-, chưa gắn đợt làm việc)</span>
            </label>
            <button
              type="submit"
              data-testid="root-profile-search-submit"
              className={primaryClass}
              disabled={state === "loading"}
            >
              {state === "loading" ? "Đang tìm…" : "Tra cứu hồ sơ NLĐ"}
            </button>
          </form>
        </>
      )}

      {state === "loading" && embeddedUnattachedMode ? (
        <p role="status" className={infoClass}>
          Đang tải danh sách hồ sơ NLĐ chưa vào dự án…
        </p>
      ) : null}

      {state === "error" ? (
        <p role="alert" className={errorClass}>
          {errorText}
        </p>
      ) : null}

      {state === "ready" && items.length === 0 ? (
        <p role="status" className={infoClass}>
          {activeSearch.onlyUnassigned
            ? "Không tìm thấy hồ sơ NLĐ nào đang ở trạng thái Chưa vào dự án."
            : "Không tìm thấy hồ sơ NLĐ phù hợp."}
        </p>
      ) : null}

      {visibleItems.length > 0 ? (
        <>
          <ul className={styles.rootSearchList} data-testid="root-profile-search-results">
            {visibleItems.map((item) => {
              const cccdText =
                item.national_id_masked ??
                item.national_id ??
                (item.worker_account_origin === "SELF_REGISTERED"
                  ? "Chưa cập nhật CCCD"
                  : "—");
              const birthYear = formatBirthYear(item.date_of_birth);
              const genderLabel = genderUiLabel(item.gender);
              return (
                <li
                  key={item.worker_id}
                  data-testid={`root-profile-item-${item.worker_code}`}
                  className={styles.rootSearchItem}
                >
                  <div className={styles.rootSearchMeta}>
                    <div className={styles.rootSearchBadges}>
                      <strong className="text-sm text-navy">{item.display_name}</strong>
                      <span className="inline-flex items-center rounded-md border border-border bg-surface px-2 py-0.5 font-mono text-xs font-semibold text-navy">
                        {item.worker_code}
                      </span>
                      <RootProfileStatusPills item={item} />
                      {workerPortalEnabled && item.in_my_scope !== false ? (
                        <RootProfileAccountStatusBadge item={item} />
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
                      {birthYear || genderLabel ? (
                        <span>
                          {[birthYear ? `Năm sinh: ${birthYear}` : "", genderLabel].filter(Boolean).join(" · ")}
                        </span>
                      ) : null}
                      <span className="font-mono">CCCD: {cccdText}</span>
                      {item.phone ? <span className="font-mono">SĐT: {item.phone}</span> : null}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid={`root-profile-detail-${item.worker_code}`}
                      className={buttonClass}
                      disabled={openingDetailWorkerId === item.worker_id}
                      aria-busy={openingDetailWorkerId === item.worker_id || undefined}
                      onClick={(event) => onViewProfileDetail(item, event.currentTarget)}
                    >
                      {openingDetailWorkerId === item.worker_id ? "Đang mở…" : "Xem chi tiết"}
                    </button>
                    {workerPortalEnabled &&
                    item.worker_account_state === "AVAILABLE" &&
                    item.in_my_scope !== false ? (
                      <button
                        type="button"
                        data-testid={`root-profile-provision-${item.worker_code}`}
                        className={buttonClass}
                        disabled={provisioningWorkerId === item.worker_id}
                        onClick={() => void provisionRootProfile(item)}
                      >
                        {provisioningWorkerId === item.worker_id
                          ? "Đang tạo…"
                          : "Tạo tài khoản"}
                      </button>
                    ) : null}
                    {workerPortalEnabled &&
                    canSetUsername &&
                    item.worker_account_state === "EXISTS" &&
                    item.in_my_scope !== false &&
                    onEditRootUsername ? (
                      <button
                        type="button"
                        data-testid={`root-profile-edit-username-${item.worker_code}`}
                        className={buttonClass}
                        onClick={(event) => onEditRootUsername(item, event.currentTarget)}
                      >
                        Sửa username
                      </button>
                    ) : null}
                    {canFilterDirectory && item.episode_count > 0 ? (
                      <button
                        type="button"
                        className={buttonClass}
                        onClick={() => onFilterByWorkerId(item.worker_id)}
                      >
                        Xem đợt làm việc
                      </button>
                    ) : null}
                    <Link
                      href={`/direct-entry?worker_id=${encodeURIComponent(item.worker_id)}`}
                      data-testid={`root-profile-attach-${item.worker_code}`}
                      className={primaryClass}
                    >
                      Thêm vào dự án
                    </Link>
                  </div>
                </li>
              );
            })}
          </ul>
          <div
            data-testid="root-profile-pagination"
            className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted"
          >
            <span data-testid="root-profile-pagination-summary" role="status">
              Đang hiển thị {rangeStart}–{rangeEnd} / {total}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="root-profile-page-prev"
                className={buttonClass}
                disabled={state === "loading" || !hasPrevPage}
                onClick={() =>
                  void runSearch(
                    activeSearch.queryText,
                    activeSearch.onlyUnassigned,
                    Math.max(0, offset - pageSize),
                  )
                }
              >
                Trang trước
              </button>
              <button
                type="button"
                data-testid="root-profile-page-next"
                className={buttonClass}
                disabled={state === "loading" || !hasNextPage}
                onClick={() =>
                  void runSearch(
                    activeSearch.queryText,
                    activeSearch.onlyUnassigned,
                    offset + pageSize,
                  )
                }
              >
                Trang sau
              </button>
            </div>
          </div>
        </>
      ) : null}
      <WorkerAccountProvisionDialog
        target={provisionDialogTarget}
        canSetUsername={canSetUsername}
        onOpenChange={(open) => {
          if (!open) setProvisionDialogTarget(null);
        }}
        onSuccess={(result) => {
          const targetWorkerId =
            result.worker_id ??
            (provisionDialogTarget?.mode === "profile"
              ? provisionDialogTarget.workerId
              : null);
          if (targetWorkerId) {
            setItems((curr) =>
              curr.map((row) =>
                row.worker_id === targetWorkerId
                  ? {
                      ...row,
                      worker_account_state: "EXISTS",
                      worker_account_linked: true,
                      worker_account_id: result.worker_account_id,
                      ...(result.profile_version !== undefined && result.profile_version !== null
                        ? { version: result.profile_version }
                        : {}),
                    }
                  : row,
              ),
            );
            onAccountProvisioned?.("", true, targetWorkerId);
          }
        }}
        onAlreadyProvisionedOrLocked={() => {
          const targetWorkerId =
            provisionDialogTarget?.mode === "profile"
              ? provisionDialogTarget.workerId
              : null;
          if (targetWorkerId) {
            setItems((curr) =>
              curr.map((row) =>
                row.worker_id === targetWorkerId ? { ...row, worker_account_state: "EXISTS" } : row,
              ),
            );
            onAccountProvisioned?.("", false, targetWorkerId);
          }
        }}
        onStaleProfile={() => {
          setProvisionDialogTarget(null);
          notify.error({ title: "Hồ sơ vừa thay đổi. Đang tải lại danh sách hồ sơ NLĐ…" });
          void runSearch(activeSearch.queryText, activeSearch.onlyUnassigned, offset);
        }}
      />
    </section>
  );
}

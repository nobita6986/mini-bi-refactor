import type { ActorResolution } from "../auth/direct-entry-v2.ts";
import {
  decideSessionPageAccess,
  type SessionPageDecision,
} from "../auth/session-page-access.ts";
import {
  SALARY_ADVANCE_EVIDENCE_MAX_BYTES,
  SALARY_ADVANCE_HISTORY_PERIOD_MODES,
  SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS,
  SALARY_ADVANCE_PAYMENT_METHODS,
  isSelfOwnedBankAccountNameMatch,
  type SalaryAdvanceActorContext,
  type SalaryAdvanceActorRole,
  type SalaryAdvanceAllowedActions,
  type SalaryAdvanceBankIneligibleReason,
  type SalaryAdvanceErrorCode,
  type SalaryAdvanceEventItem,
  type SalaryAdvanceEventType,
  type SalaryAdvanceEvidenceKind,
  type SalaryAdvanceEvidenceMimeType,
  type SalaryAdvanceEvidenceReserveResponse,
  type SalaryAdvanceEvidenceReviewDecision,
  type SalaryAdvanceEvidenceReviewState,
  type SalaryAdvanceEvidenceVersionItem,
  type SalaryAdvanceHistoryPeriodMode,
  type SalaryAdvanceMutationDetailResponse,
  type SalaryAdvancePaymentDestinationSnapshot,
  type SalaryAdvancePaymentMethod,
  type SalaryAdvanceQueue,
  type SalaryAdvanceRequestDetail,
  type SalaryAdvanceRequestListResponse,
  type SalaryAdvanceRequestState,
  type SalaryAdvanceRequestSummary,
  type SalaryAdvanceTransitionAction,
  type SalaryAdvanceWorker30dSummary,
  type SalaryAdvanceWorkerEligibilitySummary,
  type SalaryAdvanceWorkerEmploymentStatus,
  type SalaryAdvanceWorkerHistoryItem,
  type SalaryAdvanceWorkerHistoryResponse,
  type SalaryAdvanceWorkerIneligibleReason,
  type SalaryAdvanceWorkerOption,
  type SalaryAdvanceWorkerProviderType,
} from "./salary-advance-contract.ts";

export { SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS };

export function countCurrentCycleEvidencePhotos(
  detail: Pick<SalaryAdvanceRequestDetail, "evidence_versions" | "events">
): number {
  const events = detail.events ?? [];
  let latestRetakeSeq = -1;
  for (const ev of events) {
    if (
      ev.event_type === "EVIDENCE_RETAKE_REQUESTED" &&
      ev.event_seq > latestRetakeSeq
    ) {
      latestRetakeSeq = ev.event_seq;
    }
  }
  if (latestRetakeSeq < 0) {
    return detail.evidence_versions.length;
  }
  const uploadedAfterRetakeIds = new Set(
    events
      .filter(
        (ev) =>
          ev.event_type === "EVIDENCE_UPLOADED" &&
          ev.event_seq > latestRetakeSeq
      )
      .map((ev) => ev.event_id)
  );
  return detail.evidence_versions.filter((ver) =>
    uploadedAfterRetakeIds.has(ver.event_id)
  ).length;
}

export function validateEvidenceFilesPreflight(
  files: ReadonlyArray<{ type: string; size: number; name?: string }>,
  existingCountInCycle = 0
):
  | {
      ok: true;
      files: Array<{ mimeType: SalaryAdvanceEvidenceMimeType; sizeBytes: number }>;
    }
  | { ok: false; message: string } {
  const safeExisting = Math.max(0, Math.trunc(existingCountInCycle));
  if (files.length === 0) {
    return {
      ok: false,
      message: "Vui lòng chọn ít nhất 1 tệp ảnh (JPEG hoặc PNG).",
    };
  }
  const remaining = Math.max(0, SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS - safeExisting);
  if (remaining <= 0) {
    return {
      ok: false,
      message: `Đã đạt giới hạn tối đa ${SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS} ảnh minh chứng cho đợt gửi hiện tại.`,
    };
  }
  if (files.length > remaining) {
    return {
      ok: false,
      message:
        safeExisting > 0
          ? `Tối đa ${SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS} ảnh minh chứng cho mỗi đợt gửi (hiện đã tải ${safeExisting}/${SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS}, chỉ chọn thêm tối đa ${remaining} ảnh).`
          : `Chỉ được chọn tối đa ${SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS} ảnh minh chứng cho mỗi lần gửi.`,
    };
  }
  const validated: Array<{
    mimeType: SalaryAdvanceEvidenceMimeType;
    sizeBytes: number;
  }> = [];
  for (let idx = 0; idx < files.length; idx += 1) {
    const res = validateEvidenceFilePreflight(files[idx]);
    if (!res.ok) {
      const label = files[idx].name?.trim() || `Ảnh #${idx + 1}`;
      return {
        ok: false,
        message: `${label}: ${res.message}`,
      };
    }
    validated.push({ mimeType: res.mimeType, sizeBytes: res.sizeBytes });
  }
  return { ok: true, files: validated };
}

export async function uploadSalaryAdvanceEvidenceBatch(params: {
  requestId: string;
  expectedVersion: number;
  files: ReadonlyArray<Blob & { type: string; size: number; name?: string }>;
  existingCountInCycle?: number;
  captionNote?: string | null;
  fetchImpl?: typeof fetch;
  computeSha256Hex?: (file: Blob) => Promise<string>;
  onProgress?: (current: number, total: number) => void;
}): Promise<
  | {
      ok: true;
      data: SalaryAdvanceMutationDetailResponse;
      uploadedCount: number;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      uploadedCount: number;
      latestData: SalaryAdvanceMutationDetailResponse | null;
    }
> {
  const preflight = validateEvidenceFilesPreflight(
    params.files,
    params.existingCountInCycle ?? 0
  );
  if (!preflight.ok) {
    return {
      ok: false,
      status: 400,
      code: "SALARY_ADVANCE_PAYLOAD_INVALID",
      message: preflight.message,
      uploadedCount: 0,
      latestData: null,
    };
  }

  let nextExpectedVersion = params.expectedVersion;
  let latestData: SalaryAdvanceMutationDetailResponse | null = null;
  let uploadedCount = 0;

  for (let idx = 0; idx < params.files.length; idx += 1) {
    params.onProgress?.(idx + 1, params.files.length);
    const res = await uploadSalaryAdvanceEvidence({
      requestId: params.requestId,
      expectedVersion: nextExpectedVersion,
      file: params.files[idx],
      captionNote: params.captionNote,
      reserveIdempotencyKey: newSalaryAdvanceIdempotencyKey("sa-ev-res"),
      finalizeIdempotencyKey: newSalaryAdvanceIdempotencyKey("sa-ev-fin"),
      fetchImpl: params.fetchImpl,
      computeSha256Hex: params.computeSha256Hex,
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: res.code,
        message:
          uploadedCount > 0
            ? `Đã tải ${uploadedCount}/${params.files.length} ảnh, lỗi ở ảnh #${idx + 1}: ${res.message}`
            : res.message,
        uploadedCount,
        latestData,
      };
    }
    uploadedCount += 1;
    latestData = res.data;
    nextExpectedVersion = res.data.request.version;
  }

  return {
    ok: true,
    data: latestData as SalaryAdvanceMutationDetailResponse,
    uploadedCount,
  };
}

export type SalaryAdvancePageAccessDecision =
  | "NOT_FOUND"
  | SessionPageDecision
  | "ACCESS_DENIED";

export type SalaryAdvanceWorkspaceTabId = "pm" | "accountant" | "supervisory";

export type SalaryAdvanceWorkspaceTab = {
  id: SalaryAdvanceWorkspaceTabId;
  label: string;
  description: string;
  queue: Extract<SalaryAdvanceQueue, "PM" | "ACCOUNTANT" | "SUPERVISORY">;
  badgeCount: number;
  badgeCapped: boolean;
  badgeDisplayText: string;
};

export type SalaryAdvanceBadgeTone =
  | "neutral"
  | "primary"
  | "success"
  | "warning"
  | "danger"
  | "info";

export type SalaryAdvanceRequestStateMeta = {
  state: SalaryAdvanceRequestState;
  label: string;
  shortLabel: string;
  tone: SalaryAdvanceBadgeTone;
  isTerminal: boolean;
};

export type SalaryAdvanceEvidenceReviewStateMeta = {
  state: SalaryAdvanceEvidenceReviewState;
  label: string;
  shortLabel: string;
  tone: SalaryAdvanceBadgeTone;
};

export type SalaryAdvancePaymentMethodMeta = {
  method: SalaryAdvancePaymentMethod;
  label: string;
  shortLabel: string;
  evidenceKind: SalaryAdvanceEvidenceKind;
  evidenceTitle: string;
  evidenceShortTitle: string;
  tone: SalaryAdvanceBadgeTone;
};

export type SalaryAdvanceWorkerEligibilityView = {
  employmentStatus: SalaryAdvanceWorkerEmploymentStatus;
  activeOnProjectCount: number;
  hasDuplicateCccd: boolean;
  isEligible: boolean;
  statusLabel: string;
  tone: SalaryAdvanceBadgeTone;
  reasonCodes: SalaryAdvanceWorkerIneligibleReason[];
  reasonLabels: string[];
  blockingMessage: string | null;
};

export type SalaryAdvanceWorkerBankTransferView = {
  canUseBankTransfer: boolean;
  hasBankAccount: boolean;
  isSelfOwned: boolean;
  statusLabel: string;
  tone: SalaryAdvanceBadgeTone;
  reasonCode: SalaryAdvanceBankIneligibleReason | null;
  blockingMessage: string | null;
  bankId: string | null;
  institutionName: string | null;
  accountNumber: string | null;
  accountNumberMasked: string | null;
  accountHolderName: string | null;
};

export type SalaryAdvanceAvailableActionsView = {
  canPostMessage: boolean;
  canProvideInfo: boolean;
  canWithdraw: boolean;
  canUploadEvidence: boolean;
  canRequestInfo: boolean;
  canApprove: boolean;
  canReject: boolean;
  canMarkHandledExternally: boolean;
  canReviewEvidence: boolean;
  hasAnyPmMutation: boolean;
  hasAnyAccountantDecision: boolean;
  hasAnyMutation: boolean;
};

export type SalaryAdvanceAttentionIndicator = {
  needsAttention: boolean;
  label: string | null;
  tone: SalaryAdvanceBadgeTone;
};

export type SalaryAdvanceBorrowedIdInfo = {
  is_borrowed_id?: boolean | null;
  borrowed_holder_full_name?: string | null;
  borrowed_holder_cccd_masked?: string | null;
};

export function formatSalaryAdvanceBorrowedIdBadge(
  info: SalaryAdvanceBorrowedIdInfo | null | undefined,
): string | null {
  if (!info?.is_borrowed_id) return null;
  const holderName = info.borrowed_holder_full_name?.trim() || "Chủ CCCD";
  const masked = info.borrowed_holder_cccd_masked?.trim();
  return masked
    ? `Mượn CCCD: ${holderName} (${masked})`
    : `Mượn CCCD: ${holderName}`;
}

export function formatSalaryAdvanceBorrowedIdReminder(
  info: SalaryAdvanceBorrowedIdInfo | null | undefined,
): string | null {
  const badge = formatSalaryAdvanceBorrowedIdBadge(info);
  if (!badge) return null;
  return `${badge} — cho phép CK qua STK người thân/chủ CCCD; QLDA cần tải kèm ảnh chứng minh mối quan hệ (tối đa ${SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS} ảnh)`;
}

export type SalaryAdvanceComparisonPanelModel = {
  requestId: string;
  paymentMethod: SalaryAdvancePaymentMethod;
  evidenceKind: SalaryAdvanceEvidenceKind;
  requiresWorkerPortraitComparison: boolean;
  paymentDestinationSnapshot: SalaryAdvancePaymentDestinationSnapshot | null;
  workerEntryId: string;
  workerEmployeeCode: string;
  workerDisplayName: string;
  isBorrowedId: boolean;
  borrowedIdBadge: string | null;
  borrowedIdReminder: string | null;
  hasWorkerPortrait: boolean;
  workerPortrait: {
    documentId: string;
    version: number;
    mimeType: string;
    sizeBytes: number;
    previewUrl: string;
    sourceLabel: string;
  } | null;
  missingPortraitWarning: string | null;
  hasEvidencePhoto: boolean;
  selectedEvidence: {
    eventId: string;
    evidenceVersion: number;
    evidenceKind: SalaryAdvanceEvidenceKind;
    mimeType: SalaryAdvanceEvidenceMimeType;
    sizeBytes: number;
    captionNote: string | null;
    uploadedByUserId: string;
    uploadedByDisplayName: string | null;
    uploadedAt: string;
    reviewState: SalaryAdvanceEvidenceReviewState;
    reviewedByUserId: string | null;
    reviewedByDisplayName: string | null;
    reviewedAt: string | null;
    reviewNote: string | null;
    workerPortraitDocumentId: string | null;
    workerPortraitVersion: number | null;
    isCurrent: boolean;
    previewUrl: string;
    sourceLabel: string;
  } | null;
  evidenceVersions: Array<{
    evidenceVersion: number;
    evidenceKind: SalaryAdvanceEvidenceKind;
    isCurrent: boolean;
    reviewState: SalaryAdvanceEvidenceReviewState;
    uploadedAt: string;
    uploadedByDisplayName: string | null;
    previewUrl: string;
  }>;
  canUploadEvidence: boolean;
  canReviewEvidence: boolean;
  canConfirmReviewed: boolean;
  canRequestRetake: boolean;
  confirmReviewedLockReason: string | null;
};

export type CreateSalaryAdvanceDraftInput = {
  projectId: string;
  hasActiveAccountant?: boolean;
  workerEntryId: string;
  workerSearchText?: string;
  requestedAmountRaw: string;
  paymentMethod?: string | null;
  selectedWorker?: SalaryAdvanceWorkerOption | null;
  initialContent: string;
};

export type CreateSalaryAdvanceValidationResult =
  | {
      ok: true;
      payload: {
        project_id: string;
        worker_entry_id: string;
        requested_amount_vnd: string;
        payment_method: SalaryAdvancePaymentMethod;
        initial_content: string;
      };
    }
  | {
      ok: false;
      message: string;
      fieldErrors: Partial<
        Record<
          | "projectId"
          | "workerEntryId"
          | "requestedAmountRaw"
          | "paymentMethod"
          | "initialContent",
          string
        >
      >;
    };

export const SALARY_ADVANCE_NON_ACCOUNTING_NOTICE =
  "Phân hệ Ứng lương chỉ phục vụ trao đổi, phê duyệt nội bộ và đối chiếu ảnh nhận tiền mặt giữa QLDA và Kế toán dự án; không tự động tạo bút toán hay lệnh chi trong BI.";

export const SALARY_ADVANCE_MISSING_PORTRAIT_WARNING =
  "Hồ sơ người lao động hiện chưa có ảnh chân dung chuẩn trong hệ thống. Không thể xác nhận «Đã đối chiếu» cho đến khi ảnh hồ sơ NLĐ được cập nhật, nhưng yêu cầu và ảnh nhận tiền mặt đã tải lên vẫn được giữ nguyên.";

const REQUEST_STATE_META: Record<
  SalaryAdvanceRequestState,
  SalaryAdvanceRequestStateMeta
> = {
  OPEN: {
    state: "OPEN",
    label: "Đang chờ Kế toán xử lý",
    shortLabel: "Đang mở",
    tone: "warning",
    isTerminal: false,
  },
  NEEDS_INFO: {
    state: "NEEDS_INFO",
    label: "Cần QLDA bổ sung thông tin",
    shortLabel: "Cần bổ sung",
    tone: "info",
    isTerminal: false,
  },
  APPROVED: {
    state: "APPROVED",
    label: "Đã chấp thuận ứng lương",
    shortLabel: "Đã chấp thuận",
    tone: "success",
    isTerminal: true,
  },
  REJECTED: {
    state: "REJECTED",
    label: "Đã từ chối",
    shortLabel: "Đã từ chối",
    tone: "danger",
    isTerminal: true,
  },
  WITHDRAWN: {
    state: "WITHDRAWN",
    label: "QLDA đã rút yêu cầu",
    shortLabel: "Đã rút",
    tone: "neutral",
    isTerminal: true,
  },
  HANDLED_EXTERNALLY: {
    state: "HANDLED_EXTERNALLY",
    label: "Đã xử lý ngoài BI",
    shortLabel: "Xử lý ngoài BI",
    tone: "primary",
    isTerminal: true,
  },
};

const EVIDENCE_REVIEW_STATE_META: Record<
  SalaryAdvanceEvidenceReviewState,
  SalaryAdvanceEvidenceReviewStateMeta
> = {
  NOT_UPLOADED: {
    state: "NOT_UPLOADED",
    label: "Chưa tải ảnh nhận tiền",
    shortLabel: "Chưa có ảnh",
    tone: "neutral",
  },
  PENDING_REVIEW: {
    state: "PENDING_REVIEW",
    label: "Chờ Kế toán đối chiếu ảnh",
    shortLabel: "Chờ đối chiếu",
    tone: "warning",
  },
  REVIEWED: {
    state: "REVIEWED",
    label: "Đã đối chiếu ảnh nhận tiền",
    shortLabel: "Đã đối chiếu",
    tone: "success",
  },
  RETAKE_REQUIRED: {
    state: "RETAKE_REQUIRED",
    label: "Yêu cầu chụp/gửi lại ảnh",
    shortLabel: "Cần gửi lại ảnh",
    tone: "danger",
  },
};

const EVENT_TYPE_LABELS: Record<SalaryAdvanceEventType, string> = {
  REQUEST_CREATED: "Tạo yêu cầu ứng lương",
  MESSAGE_POSTED: "Gửi tin nhắn trao đổi",
  INFO_REQUESTED: "Yêu cầu bổ sung thông tin",
  INFO_PROVIDED: "Đã bổ sung thông tin",
  REQUEST_APPROVED: "Chấp thuận yêu cầu",
  REQUEST_REJECTED: "Từ chối yêu cầu",
  REQUEST_WITHDRAWN: "Rút yêu cầu ứng lương",
  HANDLED_EXTERNALLY_MARKED: "Đánh dấu đã xử lý ngoài BI",
  DISBURSEMENT_CONFIRMED: "Xác nhận đã chi tiền",
  REQUEST_ADMIN_EDITED: "Admin/BoD chỉnh sửa phiếu",
  EVIDENCE_UPLOADED: "Tải lên ảnh NLĐ nhận tiền mặt",
  EVIDENCE_REVIEWED: "Xác nhận đã đối chiếu ảnh nhận tiền",
  EVIDENCE_RETAKE_REQUESTED: "Yêu cầu chụp/gửi lại ảnh nhận tiền",
};

const ACTOR_ROLE_LABELS: Record<SalaryAdvanceActorRole, string> = {
  PROJECT_MANAGER: "Quản lý dự án (QLDA)",
  PROJECT_ACCOUNTANT: "Kế toán dự án",
  ADMIN_BOD: "Admin / Ban Giám đốc",
};

const CONFLICT_ERROR_CODES = new Set<string>([
  "SALARY_ADVANCE_VERSION_CONFLICT",
  "SALARY_ADVANCE_STATE_CONFLICT",
  "SALARY_ADVANCE_EVIDENCE_VERSION_CONFLICT",
  "SALARY_ADVANCE_WORKER_PORTRAIT_VERSION_CONFLICT",
  "SALARY_ADVANCE_IDEMPOTENCY_CONFLICT",
]);

export function decideSalaryAdvancePageAccess(params: {
  enabledFlag: string | undefined;
  actor: ActorResolution | null;
  canAccess?: boolean | null;
  contextErrorCode?: string | null;
}): SalaryAdvancePageAccessDecision {
  if (params.enabledFlag !== "true") {
    return "NOT_FOUND";
  }

  const sessionDecision = decideSessionPageAccess(params.actor);
  if (sessionDecision !== "ALLOW") {
    return sessionDecision;
  }

  if (
    params.canAccess === false ||
    params.contextErrorCode === "SALARY_ADVANCE_ACCESS_DENIED"
  ) {
    return "ACCESS_DENIED";
  }

  if (params.canAccess !== true || Boolean(params.contextErrorCode)) {
    return "TEMPORARY_UNAVAILABLE";
  }

  return "ALLOW";
}

export function canAccessSalaryAdvanceContext(
  context: Pick<
    SalaryAdvanceActorContext,
    | "is_project_manager"
    | "is_project_accountant"
    | "is_disbursing_accountant"
    | "is_supervisory_viewer"
  > | null
): boolean {
  if (!context) return false;
  return Boolean(
    context.is_project_manager ||
      context.is_project_accountant ||
      context.is_disbursing_accountant ||
      context.is_supervisory_viewer
  );
}

export function formatTabBadgeDisplayText(
  badgeCount: number,
  badgeCapped?: boolean
): string {
  const normalized =
    typeof badgeCount === "number" && Number.isFinite(badgeCount)
      ? Math.max(0, Math.trunc(badgeCount))
      : 0;
  return badgeCapped ? `${normalized}+` : String(normalized);
}

export function resolveVisibleSalaryAdvanceTabs(
  context: Pick<
    SalaryAdvanceActorContext,
    | "is_project_manager"
    | "is_project_accountant"
    | "is_disbursing_accountant"
    | "is_supervisory_viewer"
    | "badge_counts_capped"
  >,
  badgeCounts?: Partial<Record<SalaryAdvanceWorkspaceTabId, number>>,
  badgeCountsCapped?: Partial<Record<SalaryAdvanceWorkspaceTabId, boolean>>
): SalaryAdvanceWorkspaceTab[] {
  const tabs: SalaryAdvanceWorkspaceTab[] = [];

  if (context.is_project_manager) {
    const pmCount = Math.max(0, Math.trunc(badgeCounts?.pm ?? 0));
    const pmCapped = Boolean(
      badgeCountsCapped?.pm ?? context.badge_counts_capped?.pm
    );
    tabs.push({
      id: "pm",
      label: "Yêu cầu tôi tạo",
      description:
        "Tạo yêu cầu ứng lương cho NLĐ thuộc dự án quản lý, phản hồi thông tin và tải ảnh NLĐ nhận tiền mặt.",
      queue: "PM",
      badgeCount: pmCount,
      badgeCapped: pmCapped,
      badgeDisplayText: formatTabBadgeDisplayText(pmCount, pmCapped),
    });
  }

  if (context.is_project_accountant || context.is_disbursing_accountant) {
    const accountantCount = Math.max(
      0,
      Math.trunc(badgeCounts?.accountant ?? 0)
    );
    const accountantCapped = Boolean(
      badgeCountsCapped?.accountant ?? context.badge_counts_capped?.accountant
    );
    const isDisbursingOnly = Boolean(
      context.is_disbursing_accountant && !context.is_project_accountant
    );
    tabs.push({
      id: "accountant",
      label: isDisbursingOnly ? "Chi tiền & Up bill" : "Cần xử lý",
      description: isDisbursingOnly
        ? "Hàng đợi Kế toán chi tiền toàn miền — xác nhận đã chi tiền và tải chứng từ chuyển khoản (Bill) cho các phiếu đã được duyệt."
        : "Hàng đợi Kế toán dự án tiếp nhận, trao đổi, phê duyệt/từ chối và đối chiếu ảnh nhận tiền mặt.",
      queue: "ACCOUNTANT",
      badgeCount: accountantCount,
      badgeCapped: accountantCapped,
      badgeDisplayText: formatTabBadgeDisplayText(
        accountantCount,
        accountantCapped
      ),
    });
  }

  if (context.is_supervisory_viewer) {
    const supervisoryCount = Math.max(
      0,
      Math.trunc(badgeCounts?.supervisory ?? 0)
    );
    const supervisoryCapped = Boolean(
      badgeCountsCapped?.supervisory ?? context.badge_counts_capped?.supervisory
    );
    tabs.push({
      id: "supervisory",
      label: "Giám sát toàn miền",
      description:
        "Tra cứu chỉ đọc toàn bộ yêu cầu ứng lương và lịch sử đối chiếu ảnh trên hệ thống.",
      queue: "SUPERVISORY",
      badgeCount: supervisoryCount,
      badgeCapped: supervisoryCapped,
      badgeDisplayText: formatTabBadgeDisplayText(
        supervisoryCount,
        supervisoryCapped
      ),
    });
  }

  return tabs;
}

const PAYMENT_METHOD_META: Record<
  SalaryAdvancePaymentMethod,
  SalaryAdvancePaymentMethodMeta
> = {
  CASH: {
    method: "CASH",
    label: "Nhận tiền mặt",
    shortLabel: "Tiền mặt",
    evidenceKind: "CASH_HANDOVER_PHOTO",
    evidenceTitle: "Ảnh NLĐ nhận tiền mặt",
    evidenceShortTitle: "Ảnh nhận tiền mặt",
    tone: "info",
  },
  BANK_TRANSFER: {
    method: "BANK_TRANSFER",
    label: "Chuyển khoản ngân hàng",
    shortLabel: "Chuyển khoản",
    evidenceKind: "BANK_TRANSFER_RECEIPT",
    evidenceTitle: "Chứng từ chuyển khoản",
    evidenceShortTitle: "Bill chuyển khoản",
    tone: "primary",
  },
};

const WORKER_INELIGIBLE_REASON_LABELS: Record<
  SalaryAdvanceWorkerIneligibleReason,
  string
> = {
  WORKER_STATUS_OFF: "NLĐ đã nghỉ việc (OFF) quá 31 ngày",
  WORKER_STATUS_UNCONFIRMED: "Trạng thái làm việc chưa xác nhận (UNCONFIRMED)",
  WORKER_VENDOR_RECRUITED:
    "Người lao động do Vendor tuyển dụng không thuộc diện ứng lương trên BI",
  WORKER_MULTI_PROJECT_ON: "NLĐ đang ON tại từ 2 dự án trở lên",
  WORKER_DUPLICATE_CCCD: "Hồ sơ thuộc nhóm trùng CCCD cần rà soát",
  WEEKLY_PAYROLL_WORKER:
    "Không thể ứng lương — NLĐ đang hưởng Lương tuần. Nếu cần đổi sang Lương tháng, vui lòng báo Kế toán dự án chuyển chế độ",
};

const BANK_INELIGIBLE_REASON_LABELS: Record<
  SalaryAdvanceBankIneligibleReason,
  string
> = {
  BANK_ACCOUNT_MISSING:
    "Hồ sơ NLĐ chưa có đầy đủ thông tin tài khoản ngân hàng",
  BANK_ACCOUNT_NOT_SELF_OWNED:
    "Tên chủ tài khoản ngân hàng không trùng khớp với họ tên NLĐ (không chính chủ)",
};

export function getPaymentMethodMeta(
  method: SalaryAdvancePaymentMethod | string | null | undefined
): SalaryAdvancePaymentMethodMeta {
  if (method === "BANK_TRANSFER") {
    return PAYMENT_METHOD_META.BANK_TRANSFER;
  }
  return PAYMENT_METHOD_META.CASH;
}

export function getEvidenceKindLabel(
  kind: SalaryAdvanceEvidenceKind | string | null | undefined
): string {
  if (kind === "BANK_TRANSFER_RECEIPT") {
    return "Chứng từ chuyển khoản";
  }
  return "Ảnh NLĐ nhận tiền mặt";
}

export function getWorkerIneligibleReasonLabel(
  reason: SalaryAdvanceWorkerIneligibleReason | string
): string {
  return (
    WORKER_INELIGIBLE_REASON_LABELS[
      reason as SalaryAdvanceWorkerIneligibleReason
    ] ?? reason
  );
}

export function getBankIneligibleReasonLabel(
  reason: SalaryAdvanceBankIneligibleReason | string
): string {
  return (
    BANK_INELIGIBLE_REASON_LABELS[
      reason as SalaryAdvanceBankIneligibleReason
    ] ?? reason
  );
}

export function describeWorkerEligibility(
  worker:
    | (Pick<
        SalaryAdvanceWorkerOption,
        | "employment_status"
        | "off_leave_date"
        | "off_days_since_leave"
        | "is_recent_off_eligible"
        | "active_on_project_count"
        | "has_duplicate_cccd"
        | "is_eligible"
        | "eligible"
        | "ineligible_reasons"
        | "ineligible_reason_code"
        | "ineligible_detail"
        | "payroll_mode"
        | "latest_weekly_period_label"
      > & {
        provider_type?: SalaryAdvanceWorkerProviderType | null;
      })
    | SalaryAdvanceWorkerEligibilitySummary
    | null
    | undefined
): SalaryAdvanceWorkerEligibilityView {
  const employmentStatus: SalaryAdvanceWorkerEmploymentStatus =
    worker?.employment_status === "OFF" ||
    worker?.employment_status === "UNCONFIRMED"
      ? worker.employment_status
      : "ON";
  const activeOnProjectCount =
    typeof worker?.active_on_project_count === "number" &&
    Number.isFinite(worker.active_on_project_count)
      ? Math.max(0, Math.trunc(worker.active_on_project_count))
      : employmentStatus === "ON"
        ? 1
        : 0;
  const hasDuplicateCccd = Boolean(worker?.has_duplicate_cccd);

  const derivedReasons: SalaryAdvanceWorkerIneligibleReason[] = [];
  if (Array.isArray(worker?.ineligible_reasons)) {
    for (const r of worker.ineligible_reasons) {
      if (!derivedReasons.includes(r)) {
        derivedReasons.push(r);
      }
    }
  }
  const isRecentOffEligible =
    employmentStatus === "OFF" && worker?.is_recent_off_eligible === true;

  if (
    employmentStatus === "OFF" &&
    !isRecentOffEligible &&
    !derivedReasons.includes("WORKER_STATUS_OFF")
  ) {
    derivedReasons.push("WORKER_STATUS_OFF");
  }
  if (
    employmentStatus === "UNCONFIRMED" &&
    !derivedReasons.includes("WORKER_STATUS_UNCONFIRMED")
  ) {
    derivedReasons.push("WORKER_STATUS_UNCONFIRMED");
  }
  if (
    worker &&
    "provider_type" in worker &&
    worker.provider_type === "vendor" &&
    !derivedReasons.includes("WORKER_VENDOR_RECRUITED")
  ) {
    derivedReasons.push("WORKER_VENDOR_RECRUITED");
  }
  if (
    activeOnProjectCount >= 2 &&
    !derivedReasons.includes("WORKER_MULTI_PROJECT_ON")
  ) {
    derivedReasons.push("WORKER_MULTI_PROJECT_ON");
  }
  if (
    hasDuplicateCccd &&
    !derivedReasons.includes("WORKER_DUPLICATE_CCCD")
  ) {
    derivedReasons.push("WORKER_DUPLICATE_CCCD");
  }
  const hasWeeklyReason =
    (worker &&
      "ineligible_reason_code" in worker &&
      worker.ineligible_reason_code === "WEEKLY_PAYROLL_WORKER") ||
    (worker &&
      "payroll_mode" in worker &&
      worker.payroll_mode === "WEEKLY_PAYROLL");
  if (hasWeeklyReason && !derivedReasons.includes("WEEKLY_PAYROLL_WORKER")) {
    derivedReasons.push("WEEKLY_PAYROLL_WORKER");
  }

  const isEligible =
    worker?.is_eligible === false ||
    (worker && "eligible" in worker && worker.eligible === false)
      ? false
      : derivedReasons.length === 0;
  const vendorRecruiterName =
    worker &&
    "recruiter_display_name" in worker &&
    typeof worker.recruiter_display_name === "string"
      ? worker.recruiter_display_name.trim()
      : "";
  const weeklyDetail =
    worker &&
    "ineligible_detail" in worker &&
    typeof worker.ineligible_detail === "string"
      ? worker.ineligible_detail.trim()
      : "";
  const weeklyPeriodLabel =
    worker &&
    "latest_weekly_period_label" in worker &&
    typeof worker.latest_weekly_period_label === "string"
      ? worker.latest_weekly_period_label.trim()
      : "";
  const reasonLabels = derivedReasons.map((code) => {
    if (code === "WORKER_VENDOR_RECRUITED" && vendorRecruiterName.length > 0) {
      return `Người lao động do Vendor tuyển dụng (${vendorRecruiterName}) không thuộc diện ứng lương trên BI`;
    }
    if (code === "WEEKLY_PAYROLL_WORKER") {
      if (weeklyDetail.length > 0) return weeklyDetail;
      if (weeklyPeriodLabel.length > 0) {
        return `Không thể ứng lương — NLĐ đang hưởng Lương tuần (${weeklyPeriodLabel}). Nếu cần đổi sang Lương tháng, vui lòng báo Kế toán dự án chuyển chế độ.`;
      }
    }
    return getWorkerIneligibleReasonLabel(code);
  });

  if (!isEligible) {
    const joinedReasons =
      reasonLabels.length > 0
        ? reasonLabels.join("; ")
        : "Không đủ điều kiện nghiệp vụ";
    const isWeeklyOnly =
      derivedReasons.length === 1 &&
      derivedReasons[0] === "WEEKLY_PAYROLL_WORKER";
    return {
      employmentStatus,
      activeOnProjectCount,
      hasDuplicateCccd,
      isEligible: false,
      statusLabel: isWeeklyOnly
        ? "Đang hưởng Lương tuần"
        : "Không đủ điều kiện",
      tone: "danger",
      reasonCodes: derivedReasons,
      reasonLabels,
      blockingMessage: isWeeklyOnly
        ? reasonLabels[0] ?? WORKER_INELIGIBLE_REASON_LABELS.WEEKLY_PAYROLL_WORKER
        : `Không thể ứng lương cho NLĐ này: ${joinedReasons}.`,
    };
  }

  if (isRecentOffEligible) {
    const leaveHint =
      typeof worker?.off_leave_date === "string" &&
      worker.off_leave_date.trim().length > 0
        ? ` (nghỉ ${worker.off_leave_date.split("-").reverse().join("/")})`
        : "";
    return {
      employmentStatus,
      activeOnProjectCount,
      hasDuplicateCccd,
      isEligible: true,
      statusLabel: `Đã nghỉ ≤ 31 ngày${leaveHint}`,
      tone: "warning",
      reasonCodes: [],
      reasonLabels: [],
      blockingMessage: null,
    };
  }

  return {
    employmentStatus,
    activeOnProjectCount,
    hasDuplicateCccd,
    isEligible: true,
    statusLabel: "Đủ điều kiện (ON)",
    tone: "success",
    reasonCodes: [],
    reasonLabels: [],
    blockingMessage: null,
  };
}

export function describeWorkerBankTransferEligibility(
  worker:
    | Pick<
        SalaryAdvanceWorkerOption,
        | "display_name"
        | "bank_transfer_eligible"
        | "bank_ineligible_reason"
        | "bank_account"
        | "is_borrowed_id"
      >
    | null
    | undefined
): SalaryAdvanceWorkerBankTransferView {
  const bankAccount = worker?.bank_account;
  const institutionName =
    typeof bankAccount?.institution_name === "string" &&
    bankAccount.institution_name.trim().length > 0
      ? bankAccount.institution_name.trim()
      : null;
  const accountNumber =
    typeof bankAccount?.account_number === "string" &&
    bankAccount.account_number.trim().length > 0
      ? bankAccount.account_number.trim()
      : null;
  const accountNumberMasked =
    typeof bankAccount?.account_number_masked === "string" &&
    bankAccount.account_number_masked.trim().length > 0
      ? bankAccount.account_number_masked.trim()
      : accountNumber;
  const accountHolderName =
    typeof bankAccount?.account_holder_name === "string" &&
    bankAccount.account_holder_name.trim().length > 0
      ? bankAccount.account_holder_name.trim()
      : null;
  const bankId =
    typeof bankAccount?.bank_id === "string" &&
    bankAccount.bank_id.trim().length > 0
      ? bankAccount.bank_id.trim()
      : null;

  const hasBankAccount = Boolean(
    bankAccount?.has_bank_account ?? (accountNumber && accountHolderName)
  );
  const isQrOnly = Boolean(bankAccount?.is_qr_only);
  const isBorrowedId = Boolean(worker?.is_borrowed_id);
  const nameMatches = Boolean(
    hasBankAccount &&
      worker?.display_name &&
      accountHolderName &&
      isSelfOwnedBankAccountNameMatch(worker.display_name, accountHolderName)
  );
  const isSelfOwned = isQrOnly
    ? true
    : typeof bankAccount?.is_self_owned === "boolean"
      ? bankAccount.is_self_owned && nameMatches
      : nameMatches;

  // Owner-locked decision: for borrowed-ID episodes, relax BANK_ACCOUNT_NOT_SELF_OWNED
  // when a valid bank account is on file; keep strict self-owned check for normal episodes.
  // QR-only workers (validated BANK_QR on file without text bank fields) are also eligible.
  const allowsBorrowedBank = isBorrowedId && hasBankAccount;
  const canUseBankTransfer =
    typeof worker?.bank_transfer_eligible === "boolean"
      ? worker.bank_transfer_eligible &&
        (isQrOnly || (hasBankAccount && (isSelfOwned || allowsBorrowedBank)))
      : isQrOnly || (hasBankAccount && (isSelfOwned || allowsBorrowedBank));

  if (canUseBankTransfer) {
    return {
      canUseBankTransfer: true,
      hasBankAccount: true,
      isSelfOwned,
      statusLabel: isQrOnly
        ? "Hợp lệ (Chuyển khoản qua ảnh mã QR)"
        : isSelfOwned
          ? "Tài khoản chính chủ hợp lệ"
          : "Hợp lệ (Mượn CCCD · STK người thân/chủ CCCD)",
      tone: isQrOnly || isSelfOwned ? "success" : "info",
      reasonCode: null,
      blockingMessage: null,
      bankId,
      institutionName,
      accountNumber,
      accountNumberMasked,
      accountHolderName,
    };
  }

  const reasonCode: SalaryAdvanceBankIneligibleReason =
    worker?.bank_ineligible_reason === "BANK_ACCOUNT_NOT_SELF_OWNED" ||
    (hasBankAccount && !isSelfOwned && !isBorrowedId)
      ? "BANK_ACCOUNT_NOT_SELF_OWNED"
      : "BANK_ACCOUNT_MISSING";

  return {
    canUseBankTransfer: false,
    hasBankAccount,
    isSelfOwned: false,
    statusLabel:
      reasonCode === "BANK_ACCOUNT_NOT_SELF_OWNED"
        ? "Tài khoản không chính chủ"
        : "Thiếu tài khoản ngân hàng",
    tone: "danger",
    reasonCode,
    blockingMessage: `${getBankIneligibleReasonLabel(reasonCode)}.`,
    bankId,
    institutionName,
    accountNumber,
    accountNumberMasked,
    accountHolderName,
  };
}

export function getRequestStateMeta(
  state: SalaryAdvanceRequestState
): SalaryAdvanceRequestStateMeta {
  return (
    REQUEST_STATE_META[state] ?? {
      state,
      label: state,
      shortLabel: state,
      tone: "neutral",
      isTerminal: false,
    }
  );
}

export function getEvidenceReviewStateMeta(
  state: SalaryAdvanceEvidenceReviewState
): SalaryAdvanceEvidenceReviewStateMeta {
  return (
    EVIDENCE_REVIEW_STATE_META[state] ?? {
      state,
      label: state,
      shortLabel: state,
      tone: "neutral",
    }
  );
}

export function getSalaryAdvanceEventTypeLabel(
  eventType: SalaryAdvanceEventType,
  evidenceKind?: SalaryAdvanceEvidenceKind | null
): string {
  if (evidenceKind === "BANK_TRANSFER_RECEIPT") {
    if (eventType === "EVIDENCE_UPLOADED") {
      return "Tải lên chứng từ chuyển khoản";
    }
    if (eventType === "EVIDENCE_REVIEWED") {
      return "Xác nhận đã đối chiếu chứng từ chuyển khoản";
    }
    if (eventType === "EVIDENCE_RETAKE_REQUESTED") {
      return "Yêu cầu gửi lại chứng từ chuyển khoản";
    }
  }
  return EVENT_TYPE_LABELS[eventType] ?? eventType;
}

export function getSalaryAdvanceEventTone(
  eventType: SalaryAdvanceEventType
): SalaryAdvanceBadgeTone {
  switch (eventType) {
    case "REQUEST_APPROVED":
    case "EVIDENCE_REVIEWED":
    case "DISBURSEMENT_CONFIRMED":
      return "success";
    case "REQUEST_REJECTED":
    case "EVIDENCE_RETAKE_REQUESTED":
      return "danger";
    case "INFO_REQUESTED":
    case "EVIDENCE_UPLOADED":
      return "warning";
    case "INFO_PROVIDED":
    case "MESSAGE_POSTED":
    case "REQUEST_ADMIN_EDITED":
      return "info";
    case "HANDLED_EXTERNALLY_MARKED":
      return "primary";
    case "REQUEST_CREATED":
    case "REQUEST_WITHDRAWN":
    default:
      return "neutral";
  }
}

export function getSalaryAdvanceActorRoleLabel(
  role: SalaryAdvanceActorRole
): string {
  return ACTOR_ROLE_LABELS[role] ?? role;
}

export function resolveAvailableRequestActions(
  allowedActions: SalaryAdvanceAllowedActions | null | undefined
): SalaryAdvanceAvailableActionsView {
  const safe: SalaryAdvanceAllowedActions = allowedActions ?? {
    can_post_message: false,
    can_provide_info: false,
    can_withdraw: false,
    can_upload_evidence: false,
    can_request_info: false,
    can_approve: false,
    can_reject: false,
    can_mark_handled_externally: false,
    can_review_evidence: false,
  };

  const canPostMessage = Boolean(safe.can_post_message);
  const canProvideInfo = Boolean(safe.can_provide_info);
  const canWithdraw = Boolean(safe.can_withdraw);
  const canUploadEvidence = Boolean(safe.can_upload_evidence);
  const canRequestInfo = Boolean(safe.can_request_info);
  const canApprove = Boolean(safe.can_approve);
  const canReject = Boolean(safe.can_reject);
  const canMarkHandledExternally = Boolean(safe.can_mark_handled_externally);
  const canReviewEvidence = Boolean(safe.can_review_evidence);

  const hasAnyPmMutation =
    canProvideInfo || canWithdraw || canUploadEvidence || canPostMessage;
  const hasAnyAccountantDecision =
    canRequestInfo ||
    canApprove ||
    canReject ||
    canMarkHandledExternally ||
    canReviewEvidence;
  const hasAnyMutation = hasAnyPmMutation || hasAnyAccountantDecision;

  return {
    canPostMessage,
    canProvideInfo,
    canWithdraw,
    canUploadEvidence,
    canRequestInfo,
    canApprove,
    canReject,
    canMarkHandledExternally,
    canReviewEvidence,
    hasAnyPmMutation,
    hasAnyAccountantDecision,
    hasAnyMutation,
  };
}

export function evaluateRequestAttentionForTab(
  request: Pick<
    SalaryAdvanceRequestSummary,
    | "request_state"
    | "evidence_review_state"
    | "allowed_actions"
    | "can_confirm_disbursed"
  >,
  tabId: SalaryAdvanceWorkspaceTabId
): SalaryAdvanceAttentionIndicator {
  if (tabId === "pm") {
    if (
      request.request_state === "NEEDS_INFO" &&
      request.allowed_actions.can_provide_info
    ) {
      return {
        needsAttention: true,
        label: "Cần bổ sung thông tin",
        tone: "info",
      };
    }
    if (
      request.evidence_review_state === "RETAKE_REQUIRED" &&
      request.allowed_actions.can_upload_evidence
    ) {
      return {
        needsAttention: true,
        label: "Cần gửi lại ảnh nhận tiền",
        tone: "danger",
      };
    }
    if (
      request.request_state === "APPROVED" &&
      request.evidence_review_state === "NOT_UPLOADED" &&
      request.allowed_actions.can_upload_evidence
    ) {
      return {
        needsAttention: true,
        label: "Chờ tải ảnh nhận tiền",
        tone: "warning",
      };
    }
    return { needsAttention: false, label: null, tone: "neutral" };
  }

  if (tabId === "accountant") {
    if (
      request.request_state === "OPEN" &&
      (request.allowed_actions.can_approve ||
        request.allowed_actions.can_reject ||
        request.allowed_actions.can_request_info ||
        request.allowed_actions.can_mark_handled_externally)
    ) {
      return {
        needsAttention: true,
        label: "Chờ Kế toán ra quyết định",
        tone: "warning",
      };
    }
    if (
      request.evidence_review_state === "PENDING_REVIEW" &&
      request.allowed_actions.can_review_evidence
    ) {
      return {
        needsAttention: true,
        label: "Chờ đối chiếu ảnh nhận tiền",
        tone: "warning",
      };
    }
    if (
      request.request_state === "APPROVED" &&
      request.can_confirm_disbursed === true
    ) {
      return {
        needsAttention: true,
        label: "Chờ Kế toán chi tiền",
        tone: "warning",
      };
    }
    return { needsAttention: false, label: null, tone: "neutral" };
  }

  if (request.evidence_review_state === "PENDING_REVIEW") {
    return {
      needsAttention: true,
      label: "Đang chờ đối chiếu ảnh",
      tone: "warning",
    };
  }
  if (request.request_state === "OPEN" || request.request_state === "NEEDS_INFO") {
    return {
      needsAttention: true,
      label: "Đang xử lý",
      tone: "info",
    };
  }
  return { needsAttention: false, label: null, tone: "neutral" };
}

export function isRequestOpenInStateMachine(
  request: Pick<SalaryAdvanceRequestSummary, "request_state">
): boolean {
  return !getRequestStateMeta(request.request_state).isTerminal;
}

export function countOpenRequestsForPmTab(
  requests: ReadonlyArray<Pick<SalaryAdvanceRequestSummary, "request_state">>
): number {
  let count = 0;
  for (const item of requests) {
    if (isRequestOpenInStateMachine(item)) {
      count += 1;
    }
  }
  return count;
}

export function countActionableRequestsForTab(
  requests: ReadonlyArray<
    Pick<
      SalaryAdvanceRequestSummary,
      | "request_state"
      | "evidence_review_state"
      | "allowed_actions"
      | "can_confirm_disbursed"
    >
  >,
  tabId: SalaryAdvanceWorkspaceTabId
): number {
  if (tabId === "pm") {
    return countOpenRequestsForPmTab(requests);
  }
  let count = 0;
  for (const item of requests) {
    if (evaluateRequestAttentionForTab(item, tabId).needsAttention) {
      count += 1;
    }
  }
  return count;
}

export type UpdateTabBadgeCountOptions = {
  serverBadgeCount?: number | null;
  isUnfiltered?: boolean;
  hasMore?: boolean;
};

export function updateTabBadgeCountsForTab(
  currentCounts: Partial<Record<SalaryAdvanceWorkspaceTabId, number>>,
  tabId: SalaryAdvanceWorkspaceTabId,
  requests: ReadonlyArray<
    Pick<
      SalaryAdvanceRequestSummary,
      "request_state" | "evidence_review_state" | "allowed_actions"
    >
  >,
  options?: UpdateTabBadgeCountOptions
): Partial<Record<SalaryAdvanceWorkspaceTabId, number>> {
  let nextCount: number;
  if (
    typeof options?.serverBadgeCount === "number" &&
    Number.isFinite(options.serverBadgeCount) &&
    options.serverBadgeCount >= 0
  ) {
    nextCount = Math.trunc(options.serverBadgeCount);
  } else if (options?.isUnfiltered === false || options?.hasMore === true) {
    return currentCounts;
  } else {
    nextCount = countActionableRequestsForTab(requests, tabId);
  }

  if (currentCounts[tabId] === nextCount) {
    return currentCounts;
  }
  return {
    ...currentCounts,
    [tabId]: nextCount,
  };
}

export type UpdateTabBadgeCappedOptions = {
  serverBadgeCount?: number | null;
  serverBadgeCapped?: boolean | null;
  isUnfiltered?: boolean;
  hasMore?: boolean;
};

export function updateTabBadgeCappedForTab(
  currentCapped: Partial<Record<SalaryAdvanceWorkspaceTabId, boolean>>,
  tabId: SalaryAdvanceWorkspaceTabId,
  options?: UpdateTabBadgeCappedOptions
): Partial<Record<SalaryAdvanceWorkspaceTabId, boolean>> {
  let nextCapped: boolean;
  if (
    typeof options?.serverBadgeCount === "number" &&
    Number.isFinite(options.serverBadgeCount) &&
    options.serverBadgeCount >= 0
  ) {
    nextCapped = Boolean(options.serverBadgeCapped);
  } else if (options?.isUnfiltered === false || options?.hasMore === true) {
    return currentCapped;
  } else {
    nextCapped = false;
  }

  if (Boolean(currentCapped[tabId]) === nextCapped) {
    return currentCapped;
  }
  return {
    ...currentCapped,
    [tabId]: nextCapped,
  };
}

const UUID_DISPLAY_NAME_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SalaryAdvanceActorNameSource = {
  recruiterDisplayName?: string | null;
  verifiedCurrentRecruiterLink?: boolean;
  displayName?: string | null;
  loginId?: string | null;
};

function sanitizeNonUuidActorLabel(
  candidate: string | null | undefined
): string | null {
  if (typeof candidate !== "string") return null;
  const trimmed = candidate.trim();
  if (!trimmed || UUID_DISPLAY_NAME_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function sanitizeLoginIdCandidate(
  candidate: string | null | undefined
): string | null {
  const sanitized = sanitizeNonUuidActorLabel(candidate);
  if (!sanitized) return null;
  const localPart = sanitized.includes("@")
    ? sanitized.split("@")[0].trim().toLowerCase()
    : sanitized;
  if (!localPart || UUID_DISPLAY_NAME_PATTERN.test(localPart)) {
    return null;
  }
  return localPart;
}

export function resolveSalaryAdvanceActorDisplayName(
  input: string | SalaryAdvanceActorNameSource | null | undefined,
  fallbackLabel = "Chưa cập nhật tên"
): string {
  const safeFallback =
    sanitizeNonUuidActorLabel(fallbackLabel) ?? "Chưa cập nhật tên";

  if (typeof input === "string" || input === null || input === undefined) {
    return sanitizeNonUuidActorLabel(input) ?? safeFallback;
  }

  if (input.verifiedCurrentRecruiterLink !== false) {
    const linkedRecruiterName = sanitizeNonUuidActorLabel(
      input.recruiterDisplayName
    );
    if (linkedRecruiterName) {
      return linkedRecruiterName;
    }
  }

  const accountDisplayName = sanitizeNonUuidActorLabel(input.displayName);
  if (accountDisplayName) {
    return accountDisplayName;
  }

  const loginId = sanitizeLoginIdCandidate(input.loginId);
  if (loginId) {
    return loginId;
  }

  return safeFallback;
}

export function buildWorkerPortraitPreviewUrl(
  requestId: string,
  expectedDocumentId: string
): string {
  return `/api/salary-advance/requests/${encodeURIComponent(
    requestId
  )}/worker-portrait?expected_document_id=${encodeURIComponent(
    expectedDocumentId
  )}`;
}

export function buildEvidencePhotoPreviewUrl(
  requestId: string,
  evidenceVersion: number
): string {
  return `/api/salary-advance/requests/${encodeURIComponent(
    requestId
  )}/evidence/${encodeURIComponent(String(evidenceVersion))}/preview`;
}

export function evaluateEvidenceComparisonPanel(
  detail: SalaryAdvanceRequestDetail,
  selectedEvidenceVersion?: number | null
): SalaryAdvanceComparisonPanelModel {
  const { request, evidence_versions } = detail;
  const paymentMethod: SalaryAdvancePaymentMethod =
    request.payment_method === "BANK_TRANSFER" ? "BANK_TRANSFER" : "CASH";
  const evidenceKind: SalaryAdvanceEvidenceKind =
    paymentMethod === "BANK_TRANSFER"
      ? "BANK_TRANSFER_RECEIPT"
      : "CASH_HANDOVER_PHOTO";
  const requiresWorkerPortraitComparison = paymentMethod === "CASH";
  const workerPortrait = request.worker_portrait;
  const hasWorkerPortrait = workerPortrait !== null;

  const sortedVersions = [...evidence_versions].sort(
    (a, b) => b.evidence_version - a.evidence_version
  );

  const currentVersionNumber =
    request.current_evidence?.evidence_version ??
    sortedVersions[0]?.evidence_version ??
    null;

  let resolvedVersionItem: SalaryAdvanceEvidenceVersionItem | null = null;
  if (
    typeof selectedEvidenceVersion === "number" &&
    Number.isInteger(selectedEvidenceVersion)
  ) {
    resolvedVersionItem =
      sortedVersions.find(
        (item) => item.evidence_version === selectedEvidenceVersion
      ) ?? null;
  }

  if (!resolvedVersionItem) {
    if (sortedVersions.length > 0) {
      resolvedVersionItem = sortedVersions[0];
    } else if (request.current_evidence) {
      resolvedVersionItem = {
        evidence_version: request.current_evidence.evidence_version,
        evidence_kind:
          request.current_evidence.evidence_kind ?? evidenceKind,
        event_id: `ev-${request.current_evidence.evidence_version}`,
        mime_type: request.current_evidence.mime_type,
        size_bytes: request.current_evidence.size_bytes,
        checksum_sha256: request.current_evidence.checksum_sha256,
        caption_note: null,
        uploaded_by_user_id: request.current_evidence.uploaded_by_user_id,
        uploaded_by_display_name:
          request.current_evidence.uploaded_by_display_name,
        uploaded_at: request.current_evidence.uploaded_at,
      };
    }
  }

  const isViewingCurrentEvidence = Boolean(
    resolvedVersionItem !== null &&
      currentVersionNumber !== null &&
      resolvedVersionItem.evidence_version === currentVersionNumber
  );

  const canUploadEvidence = Boolean(request.allowed_actions.can_upload_evidence);
  const canReviewEvidence = Boolean(request.allowed_actions.can_review_evidence);

  const canConfirmReviewed = Boolean(
    canReviewEvidence &&
      (requiresWorkerPortraitComparison ? hasWorkerPortrait : true) &&
      resolvedVersionItem !== null &&
      isViewingCurrentEvidence
  );

  const canRequestRetake = Boolean(
    canReviewEvidence &&
      resolvedVersionItem !== null &&
      isViewingCurrentEvidence
  );

  let confirmReviewedLockReason: string | null = null;
  if (canReviewEvidence) {
    if (!resolvedVersionItem) {
      confirmReviewedLockReason = requiresWorkerPortraitComparison
        ? "Chưa có ảnh NLĐ nhận tiền mặt để xác nhận đối chiếu."
        : "Chưa có chứng từ chuyển khoản để xác nhận đối chiếu.";
    } else if (!isViewingCurrentEvidence) {
      confirmReviewedLockReason = requiresWorkerPortraitComparison
        ? "Bạn đang xem phiên bản ảnh lịch sử. Chỉ có thể đối chiếu trên phiên bản ảnh hiện hành mới nhất."
        : "Bạn đang xem phiên bản chứng từ lịch sử. Chỉ có thể đối chiếu trên phiên bản chứng từ hiện hành mới nhất.";
    } else if (requiresWorkerPortraitComparison && !hasWorkerPortrait) {
      confirmReviewedLockReason =
        "Không thể xác nhận «Đã đối chiếu» vì người lao động chưa có ảnh hồ sơ chuẩn trong hệ thống. Bạn vẫn có thể yêu cầu gửi lại ảnh hoặc giữ nguyên yêu cầu chờ cập nhật hồ sơ.";
    }
  }

  const currentEvMeta = request.current_evidence;

  return {
    requestId: request.request_id,
    paymentMethod,
    evidenceKind,
    requiresWorkerPortraitComparison,
    paymentDestinationSnapshot: request.payment_destination_snapshot ?? null,
    workerEntryId: request.worker_entry_id,
    workerEmployeeCode: request.worker_employee_code,
    workerDisplayName: request.worker_display_name,
    isBorrowedId: Boolean(request.is_borrowed_id),
    borrowedIdBadge: formatSalaryAdvanceBorrowedIdBadge(request),
    borrowedIdReminder: formatSalaryAdvanceBorrowedIdReminder(request),
    hasWorkerPortrait,
    workerPortrait: workerPortrait
      ? {
          documentId: workerPortrait.document_id,
          version: workerPortrait.version,
          mimeType: workerPortrait.mime_type,
          sizeBytes: workerPortrait.size_bytes,
          previewUrl: buildWorkerPortraitPreviewUrl(
            request.request_id,
            workerPortrait.document_id
          ),
          sourceLabel: "Ảnh chân dung hồ sơ NLĐ trong hệ thống",
        }
      : null,
    missingPortraitWarning:
      !requiresWorkerPortraitComparison || hasWorkerPortrait
        ? null
        : SALARY_ADVANCE_MISSING_PORTRAIT_WARNING,
    hasEvidencePhoto: resolvedVersionItem !== null,
    selectedEvidence: resolvedVersionItem
      ? {
          eventId: resolvedVersionItem.event_id,
          evidenceVersion: resolvedVersionItem.evidence_version,
          evidenceKind: resolvedVersionItem.evidence_kind ?? evidenceKind,
          mimeType: resolvedVersionItem.mime_type,
          sizeBytes: resolvedVersionItem.size_bytes,
          captionNote: resolvedVersionItem.caption_note,
          uploadedByUserId: resolvedVersionItem.uploaded_by_user_id,
          uploadedByDisplayName: resolveSalaryAdvanceActorDisplayName(
            resolvedVersionItem.uploaded_by_display_name
          ),
          uploadedAt: resolvedVersionItem.uploaded_at,
          reviewState: isViewingCurrentEvidence
            ? request.evidence_review_state
            : "RETAKE_REQUIRED",
          reviewedByUserId:
            isViewingCurrentEvidence && currentEvMeta
              ? currentEvMeta.reviewed_by_user_id
              : null,
          reviewedByDisplayName:
            isViewingCurrentEvidence &&
            currentEvMeta &&
            (currentEvMeta.reviewed_at !== null ||
              currentEvMeta.reviewed_by_user_id !== null ||
              currentEvMeta.reviewed_by_display_name !== null)
              ? resolveSalaryAdvanceActorDisplayName(
                  currentEvMeta.reviewed_by_display_name
                )
              : null,
          reviewedAt:
            isViewingCurrentEvidence && currentEvMeta
              ? currentEvMeta.reviewed_at
              : null,
          reviewNote:
            isViewingCurrentEvidence && currentEvMeta
              ? currentEvMeta.review_note
              : null,
          workerPortraitDocumentId:
            isViewingCurrentEvidence && currentEvMeta
              ? currentEvMeta.reviewed_worker_portrait_document_id
              : null,
          workerPortraitVersion:
            isViewingCurrentEvidence && currentEvMeta
              ? currentEvMeta.reviewed_worker_portrait_version
              : null,
          isCurrent: isViewingCurrentEvidence,
          previewUrl: buildEvidencePhotoPreviewUrl(
            request.request_id,
            resolvedVersionItem.evidence_version
          ),
          sourceLabel:
            (isViewingCurrentEvidence
              ? evidenceKind
              : (resolvedVersionItem.evidence_kind ?? evidenceKind)) ===
            "BANK_TRANSFER_RECEIPT"
              ? "Chứng từ chuyển khoản (bill) đã tải lên"
              : "Ảnh NLĐ nhận tiền mặt do QLDA tải lên",
        }
      : null,
    evidenceVersions: sortedVersions.map((item) => {
      const isCurrent =
        currentVersionNumber !== null &&
        item.evidence_version === currentVersionNumber;
      return {
        evidenceVersion: item.evidence_version,
        evidenceKind: item.evidence_kind ?? evidenceKind,
        isCurrent,
        reviewState: isCurrent
          ? request.evidence_review_state
          : "RETAKE_REQUIRED",
        uploadedAt: item.uploaded_at,
        uploadedByDisplayName: resolveSalaryAdvanceActorDisplayName(
          item.uploaded_by_display_name
        ),
        previewUrl: buildEvidencePhotoPreviewUrl(
          request.request_id,
          item.evidence_version
        ),
      };
    }),
    canUploadEvidence,
    canReviewEvidence,
    canConfirmReviewed,
    canRequestRetake,
    confirmReviewedLockReason,
  };
}

export type LatestRequestTicket = {
  readonly seq: number;
  readonly signal: AbortSignal;
  isCurrent: () => boolean;
};

export type LatestRequestTracker = {
  begin: () => LatestRequestTicket;
  cancelAll: () => void;
  isCurrent: (seq: number) => boolean;
  getCurrentSeq: () => number;
};

export function createLatestRequestTracker(): LatestRequestTracker {
  let currentSeq = 0;
  let activeController: AbortController | null = null;

  return {
    begin(): LatestRequestTicket {
      if (activeController && !activeController.signal.aborted) {
        activeController.abort();
      }
      currentSeq += 1;
      const seq = currentSeq;
      const controller = new AbortController();
      activeController = controller;

      return {
        seq,
        signal: controller.signal,
        isCurrent: () =>
          seq === currentSeq &&
          activeController === controller &&
          !controller.signal.aborted,
      };
    },
    cancelAll(): void {
      currentSeq += 1;
      if (activeController && !activeController.signal.aborted) {
        activeController.abort();
      }
      activeController = null;
    },
    isCurrent(seq: number): boolean {
      return Boolean(
        seq === currentSeq &&
          activeController !== null &&
          !activeController.signal.aborted
      );
    },
    getCurrentSeq(): number {
      return currentSeq;
    },
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isValidRequestSummaryItem(
  value: unknown
): value is SalaryAdvanceRequestSummary {
  if (!isPlainRecord(value)) return false;
  if (typeof value.request_id !== "string" || !value.request_id.trim()) {
    return false;
  }
  if (typeof value.project_id !== "string" || !value.project_id.trim()) {
    return false;
  }
  if (
    typeof value.worker_entry_id !== "string" ||
    !value.worker_entry_id.trim()
  ) {
    return false;
  }
  if (typeof value.request_state !== "string" || !value.request_state.trim()) {
    return false;
  }
  if (
    typeof value.evidence_review_state !== "string" ||
    !value.evidence_review_state.trim()
  ) {
    return false;
  }
  if (!isPlainRecord(value.allowed_actions)) {
    return false;
  }
  return true;
}

export function parseSalaryAdvanceRequestListPayload(raw: unknown):
  | {
      ok: true;
      data: SalaryAdvanceRequestListResponse;
    }
  | {
      ok: false;
      code: string;
      message: string;
    } {
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      code: "SALARY_ADVANCE_PAYLOAD_INVALID",
      message: salaryAdvanceErrorMessage("SALARY_ADVANCE_PAYLOAD_INVALID"),
    };
  }

  if (!Array.isArray(raw.requests)) {
    return {
      ok: false,
      code: "SALARY_ADVANCE_PAYLOAD_INVALID",
      message: salaryAdvanceErrorMessage("SALARY_ADVANCE_PAYLOAD_INVALID"),
    };
  }

  for (const item of raw.requests) {
    if (!isValidRequestSummaryItem(item)) {
      return {
        ok: false,
        code: "SALARY_ADVANCE_PAYLOAD_INVALID",
        message: salaryAdvanceErrorMessage("SALARY_ADVANCE_PAYLOAD_INVALID"),
      };
    }
  }

  if (typeof raw.has_more !== "boolean") {
    return {
      ok: false,
      code: "SALARY_ADVANCE_PAYLOAD_INVALID",
      message: salaryAdvanceErrorMessage("SALARY_ADVANCE_PAYLOAD_INVALID"),
    };
  }

  if (
    raw.next_cursor !== null &&
    raw.next_cursor !== undefined &&
    typeof raw.next_cursor !== "string"
  ) {
    return {
      ok: false,
      code: "SALARY_ADVANCE_PAYLOAD_INVALID",
      message: salaryAdvanceErrorMessage("SALARY_ADVANCE_PAYLOAD_INVALID"),
    };
  }

  if (
    raw.badge_count !== undefined &&
    raw.badge_count !== null &&
    (typeof raw.badge_count !== "number" ||
      !Number.isFinite(raw.badge_count) ||
      raw.badge_count < 0)
  ) {
    return {
      ok: false,
      code: "SALARY_ADVANCE_PAYLOAD_INVALID",
      message: salaryAdvanceErrorMessage("SALARY_ADVANCE_PAYLOAD_INVALID"),
    };
  }

  if (
    raw.badge_count_capped !== undefined &&
    raw.badge_count_capped !== null &&
    typeof raw.badge_count_capped !== "boolean"
  ) {
    return {
      ok: false,
      code: "SALARY_ADVANCE_PAYLOAD_INVALID",
      message: salaryAdvanceErrorMessage("SALARY_ADVANCE_PAYLOAD_INVALID"),
    };
  }

  const parsedData: SalaryAdvanceRequestListResponse = {
    requests: raw.requests,
    has_more: raw.has_more,
    next_cursor: typeof raw.next_cursor === "string" ? raw.next_cursor : null,
  };
  if (typeof raw.badge_count === "number") {
    parsedData.badge_count = Math.trunc(raw.badge_count);
  }
  if (typeof raw.badge_count_capped === "boolean") {
    parsedData.badge_count_capped = raw.badge_count_capped;
  }

  return {
    ok: true,
    data: parsedData,
  };
}

export type SalaryAdvanceRequestListFetchOutcome =
  | {
      status: "success";
      data: SalaryAdvanceRequestListResponse;
      isEmpty: boolean;
    }
  | {
      status: "error";
      code: string;
      message: string;
    }
  | {
      status: "stale";
    };

export async function fetchSalaryAdvanceRequestListPage(params: {
  queue: Extract<SalaryAdvanceQueue, "PM" | "ACCOUNTANT" | "SUPERVISORY">;
  projectFilter: string;
  createdByFilter?: string;
  requestStateFilter: "ALL" | SalaryAdvanceRequestState;
  evidenceStateFilter: "ALL" | SalaryAdvanceEvidenceReviewState;
  fromDate?: string;
  toDate?: string;
  appliedSearch: string;
  cursor?: string | null;
  append?: boolean;
  includeBadge?: boolean;
  pageSize?: number;
  ticket: LatestRequestTicket;
  fetchImpl?: typeof fetch;
}): Promise<SalaryAdvanceRequestListFetchOutcome> {
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const queryParams = new URLSearchParams();
  queryParams.set("queue", params.queue);
  queryParams.set("page_size", String(params.pageSize ?? 25));

  if (params.projectFilter !== "ALL") {
    queryParams.set("project_id", params.projectFilter);
  }
  if (params.createdByFilter && params.createdByFilter !== "ALL") {
    queryParams.set("created_by_user_id", params.createdByFilter);
  }
  if (params.requestStateFilter !== "ALL") {
    queryParams.set("request_state", params.requestStateFilter);
  }
  if (params.evidenceStateFilter !== "ALL") {
    queryParams.set("evidence_review_state", params.evidenceStateFilter);
  }
  if (params.fromDate && params.fromDate.trim().length > 0) {
    queryParams.set("from_date", params.fromDate.trim());
  }
  if (params.toDate && params.toDate.trim().length > 0) {
    queryParams.set("to_date", params.toDate.trim());
  }
  if (params.appliedSearch.trim().length > 0) {
    queryParams.set("search", params.appliedSearch.trim());
  }
  if (params.append && params.cursor) {
    queryParams.set("cursor", params.cursor);
  }
  if (params.includeBadge) {
    queryParams.set("include_badge", "1");
  }

  try {
    const response = await fetchFn(
      `/api/salary-advance/requests?${queryParams.toString()}`,
      {
        method: "GET",
        cache: "no-store",
        signal: params.ticket.signal,
      }
    );

    const json = (await response.json().catch(() => null)) as
      | {
          ok?: boolean;
          data?: unknown;
          code?: string;
        }
      | null;

    if (!params.ticket.isCurrent()) {
      return { status: "stale" };
    }

    if (!response.ok || !json?.ok || json.data === undefined || json.data === null) {
      const code = json?.code ?? "SALARY_ADVANCE_UNAVAILABLE";
      return {
        status: "error",
        code,
        message: salaryAdvanceErrorMessage(code),
      };
    }

    const parsed = parseSalaryAdvanceRequestListPayload(json.data);
    if (!parsed.ok) {
      return {
        status: "error",
        code: parsed.code,
        message: parsed.message,
      };
    }

    return {
      status: "success",
      data: parsed.data,
      isEmpty: parsed.data.requests.length === 0,
    };
  } catch {
    if (!params.ticket.isCurrent()) {
      return { status: "stale" };
    }
    return {
      status: "error",
      code: "SALARY_ADVANCE_UNAVAILABLE",
      message: salaryAdvanceErrorMessage("SALARY_ADVANCE_UNAVAILABLE"),
    };
  }
}

export function buildSalaryAdvanceExportUrl(params: {
  queue?: SalaryAdvanceQueue | null;
  projectFilter: string;
  createdByFilter?: string;
  requestStateFilter: "ALL" | SalaryAdvanceRequestState;
  evidenceStateFilter: "ALL" | SalaryAdvanceEvidenceReviewState;
  paymentMethodFilter?: "ALL" | SalaryAdvancePaymentMethod;
  fromDate?: string | null;
  toDate?: string | null;
  executedOnly?: boolean;
  appliedSearch: string;
}): string {
  const queryParams = new URLSearchParams();
  if (params.queue) {
    queryParams.set("queue", params.queue);
  }
  if (params.projectFilter !== "ALL") {
    queryParams.set("project_id", params.projectFilter);
  }
  if (params.createdByFilter && params.createdByFilter !== "ALL") {
    queryParams.set("created_by_user_id", params.createdByFilter);
  }
  if (params.requestStateFilter !== "ALL") {
    queryParams.set("request_state", params.requestStateFilter);
  }
  if (params.evidenceStateFilter !== "ALL") {
    queryParams.set("evidence_review_state", params.evidenceStateFilter);
  }
  if (
    params.paymentMethodFilter &&
    params.paymentMethodFilter !== "ALL"
  ) {
    queryParams.set("payment_method", params.paymentMethodFilter);
  }
  if (typeof params.fromDate === "string" && params.fromDate.trim().length > 0) {
    queryParams.set("from_date", params.fromDate.trim());
  }
  if (typeof params.toDate === "string" && params.toDate.trim().length > 0) {
    queryParams.set("to_date", params.toDate.trim());
  }
  if (params.executedOnly) {
    queryParams.set("executed_only", "1");
  }
  if (params.appliedSearch.trim().length > 0) {
    queryParams.set("search", params.appliedSearch.trim());
  }
  const qs = queryParams.toString();
  return qs.length > 0
    ? `/api/salary-advance/requests/export?${qs}`
    : "/api/salary-advance/requests/export";
}

export function isProjectWorkerHiddenFromPicker(
  worker:
    | (Pick<
        SalaryAdvanceWorkerOption,
        "employment_status" | "ineligible_reasons" | "is_recent_off_eligible"
      > & {
        provider_type?: SalaryAdvanceWorkerProviderType | null;
      })
    | null
    | undefined
): boolean {
  if (!worker) return true;
  if (worker.provider_type === "vendor") {
    return true;
  }
  if (
    Array.isArray(worker.ineligible_reasons) &&
    (worker.ineligible_reasons.includes("WORKER_STATUS_OFF") ||
      worker.ineligible_reasons.includes("WORKER_VENDOR_RECRUITED"))
  ) {
    return true;
  }
  if (
    worker.employment_status === "OFF" &&
    worker.is_recent_off_eligible !== true
  ) {
    return true;
  }
  return false;
}

export function filterSelectableProjectWorkers<
  T extends Pick<
    SalaryAdvanceWorkerOption,
    "employment_status" | "ineligible_reasons"
  > & {
    provider_type?: SalaryAdvanceWorkerProviderType | null;
    is_eligible?: boolean | null;
    eligible?: boolean | null;
    is_recent_off_eligible?: boolean;
  },
>(
  workers: ReadonlyArray<T>,
  options?: { includeIneligibleOnSearch?: boolean }
): T[] {
  if (options?.includeIneligibleOnSearch) {
    const eligibleFirst: T[] = [];
    const ineligibleAfter: T[] = [];
    for (const worker of workers) {
      const hidden = isProjectWorkerHiddenFromPicker(worker);
      if (!hidden && worker.is_eligible !== false && worker.eligible !== false) {
        eligibleFirst.push(worker);
      } else {
        ineligibleAfter.push(worker);
      }
    }
    return [...eligibleFirst, ...ineligibleAfter];
  }
  return workers.filter((worker) => !isProjectWorkerHiddenFromPicker(worker));
}

export function reconcileSelectedWorkerEntryId(
  currentWorkerEntryId: string,
  workers: ReadonlyArray<
    Pick<
      SalaryAdvanceWorkerOption,
      | "worker_entry_id"
      | "is_eligible"
      | "ineligible_reasons"
      | "employment_status"
      | "active_on_project_count"
      | "has_duplicate_cccd"
    > & {
      provider_type?: SalaryAdvanceWorkerProviderType | null;
    }
  >
): string {
  const trimmed = currentWorkerEntryId.trim();
  if (!trimmed || workers.length === 0) {
    return "";
  }
  const match = workers.find((worker) => worker.worker_entry_id === trimmed);
  if (!match || isProjectWorkerHiddenFromPicker(match)) {
    return "";
  }
  return describeWorkerEligibility(match).isEligible ? trimmed : "";
}

export function reconcileSelectedRequestIdFromList(
  currentSelectedRequestId: string | null,
  requests: ReadonlyArray<Pick<SalaryAdvanceRequestSummary, "request_id">>
): string | null {
  if (requests.length === 0) {
    return null;
  }
  if (
    currentSelectedRequestId &&
    requests.some((item) => item.request_id === currentSelectedRequestId)
  ) {
    return currentSelectedRequestId;
  }
  return requests[0].request_id;
}

export function resolveActiveRequestDetail(
  detail: SalaryAdvanceRequestDetail | null,
  selectedRequestId: string | null
): SalaryAdvanceRequestDetail | null {
  if (!detail || !selectedRequestId) {
    return null;
  }
  return detail.request.request_id === selectedRequestId ? detail : null;
}

export type ScopedMutationUiOutcome = {
  shouldUpdateSelectedRequestUi: boolean;
  conflictBannerMessage: string | null;
  errorMessage: string | null;
  shouldReloadSelectedDetail: boolean;
  shouldReloadRequestList: boolean;
};

export function resolveScopedMutationFailureOutcome(params: {
  targetRequestId: string;
  currentSelectedRequestId: string | null;
  status: number;
  code: string | null | undefined;
  fallbackMessage?: string;
}): ScopedMutationUiOutcome {
  const isSelected =
    Boolean(params.currentSelectedRequestId) &&
    params.currentSelectedRequestId === params.targetRequestId;
  const isConflict = isSalaryAdvanceConflictError(params.status, params.code);
  const resolvedMessage =
    params.fallbackMessage ??
    salaryAdvanceErrorMessage(params.code ?? "SALARY_ADVANCE_UNAVAILABLE");

  if (!isSelected) {
    return {
      shouldUpdateSelectedRequestUi: false,
      conflictBannerMessage: null,
      errorMessage: null,
      shouldReloadSelectedDetail: false,
      shouldReloadRequestList: isConflict,
    };
  }

  if (isConflict) {
    return {
      shouldUpdateSelectedRequestUi: true,
      conflictBannerMessage: salaryAdvanceErrorMessage(
        params.code ?? "SALARY_ADVANCE_VERSION_CONFLICT"
      ),
      errorMessage: null,
      shouldReloadSelectedDetail: true,
      shouldReloadRequestList: true,
    };
  }

  return {
    shouldUpdateSelectedRequestUi: true,
    conflictBannerMessage: null,
    errorMessage: resolvedMessage,
    shouldReloadSelectedDetail: false,
    shouldReloadRequestList: false,
  };
}

export function sortEventsChronologically(
  events: ReadonlyArray<SalaryAdvanceEventItem>
): SalaryAdvanceEventItem[] {
  return [...events].sort((a, b) => a.event_seq - b.event_seq);
}

export function formatVndAmount(
  amountVnd: number | bigint | string | null | undefined
): string {
  if (amountVnd === null || amountVnd === undefined) {
    return "0 ₫";
  }
  if (typeof amountVnd === "bigint") {
    return amountVnd < BigInt(0)
      ? "0 ₫"
      : `${amountVnd.toLocaleString("vi-VN")} ₫`;
  }
  if (typeof amountVnd === "string") {
    const trimmed = amountVnd.trim();
    if (/^\d+$/.test(trimmed)) {
      return `${BigInt(trimmed).toLocaleString("vi-VN")} ₫`;
    }
  }
  const numeric =
    typeof amountVnd === "string" ? Number(amountVnd.trim()) : amountVnd;
  if (typeof numeric !== "number" || !Number.isFinite(numeric) || numeric < 0) {
    return "0 ₫";
  }
  return `${Math.trunc(numeric).toLocaleString("vi-VN")} ₫`;
}

export const SALARY_ADVANCE_30D_SUMMARY_RULE_NOTICE =
  "Tính tất cả các yêu cầu ứng lương đã được Kế toán chấp thuận (APPROVED), tính theo ngày duyệt ứng (múi giờ Asia/Ho_Chi_Minh). Không tính yêu cầu đang mở, chờ bổ sung, từ chối hoặc đã rút.";

const ISO_CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function formatWorkDateVi(
  isoDate: string | null | undefined,
  fallbackLabel = "Chưa cập nhật"
): string {
  if (typeof isoDate !== "string") return fallbackLabel;
  const trimmed = isoDate.trim();
  if (!trimmed) return fallbackLabel;
  const match = ISO_CALENDAR_DATE_PATTERN.exec(trimmed);
  if (match) {
    const [, yearStr, monthStr, dayStr] = match;
    const year = Number(yearStr);
    const month = Number(monthStr);
    const day = Number(dayStr);
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (
      dt.getUTCFullYear() === year &&
      dt.getUTCMonth() === month - 1 &&
      dt.getUTCDate() === day
    ) {
      return `${dayStr}/${monthStr}/${yearStr}`;
    }
    return fallbackLabel;
  }
  return fallbackLabel;
}

export function formatWorkerRecruiterLabel(
  input:
    | {
        recruiterDisplayName?: string | null;
        recruiterCode?: string | null;
        providerType?: SalaryAdvanceWorkerProviderType | string | null;
      }
    | null
    | undefined,
  fallbackLabel = "Chưa cập nhật"
): string {
  if (!input) return fallbackLabel;
  const safeName = sanitizeNonUuidActorLabel(input.recruiterDisplayName);
  const safeCode = sanitizeNonUuidActorLabel(input.recruiterCode);
  const isVendor = input.providerType === "vendor";

  let base = safeName ?? safeCode;
  if (!base) {
    return isVendor ? "Vendor (Chưa cập nhật tên)" : fallbackLabel;
  }
  if (safeName && safeCode && safeName.toLowerCase() !== safeCode.toLowerCase() && !safeName.includes(safeCode)) {
    base = `${safeName} (${safeCode})`;
  }
  return isVendor && !base.toLowerCase().includes("vendor")
    ? `${base} · Vendor`
    : base;
}

export function sanitizeWorker30dSummary(
  raw: SalaryAdvanceWorker30dSummary | unknown
): SalaryAdvanceWorker30dSummary | null {
  if (!isPlainRecord(raw)) return null;
  if (
    typeof raw.window_days !== "number" ||
    !Number.isSafeInteger(raw.window_days) ||
    raw.window_days <= 0 ||
    typeof raw.window_from_date !== "string" ||
    !ISO_CALENDAR_DATE_PATTERN.test(raw.window_from_date) ||
    typeof raw.window_to_date !== "string" ||
    !ISO_CALENDAR_DATE_PATTERN.test(raw.window_to_date) ||
    typeof raw.total_count !== "number" ||
    !Number.isSafeInteger(raw.total_count) ||
    raw.total_count < 0 ||
    typeof raw.total_amount_vnd !== "string" ||
    !/^\d+$/.test(raw.total_amount_vnd)
  ) {
    return null;
  }
  return {
    window_days: raw.window_days,
    window_from_date: raw.window_from_date,
    window_to_date: raw.window_to_date,
    timezone:
      typeof raw.timezone === "string" && raw.timezone.trim()
        ? raw.timezone.trim()
        : "Asia/Ho_Chi_Minh",
    qualifying_rule:
      raw.qualifying_rule === "APPROVED_AND_EVIDENCE_REVIEWED"
        ? "APPROVED_AND_EVIDENCE_REVIEWED"
        : "APPROVED",
    total_count: raw.total_count,
    total_amount_vnd: raw.total_amount_vnd,
  };
}

function isValidWorkerHistoryItem(
  value: unknown
): value is SalaryAdvanceWorkerHistoryItem {
  if (!isPlainRecord(value)) return false;
  if (typeof value.request_id !== "string" || !value.request_id.trim()) {
    return false;
  }
  if (typeof value.project_id !== "string" || !value.project_id.trim()) {
    return false;
  }
  if (
    typeof value.project_display_name !== "string" ||
    !value.project_display_name.trim()
  ) {
    return false;
  }
  if (
    typeof value.effective_date !== "string" ||
    !ISO_CALENDAR_DATE_PATTERN.test(value.effective_date)
  ) {
    return false;
  }
  if (
    typeof value.requested_amount_vnd !== "string" ||
    !/^[1-9]\d*$/.test(value.requested_amount_vnd)
  ) {
    return false;
  }
  if (
    value.payment_method !== "CASH" &&
    value.payment_method !== "BANK_TRANSFER"
  ) {
    return false;
  }
  if (
    typeof value.request_state !== "string" ||
    typeof value.evidence_review_state !== "string" ||
    typeof value.created_at !== "string"
  ) {
    return false;
  }
  return true;
}

export function buildSalaryAdvanceHistoryEvidencePreviewUrl(
  item:
    | Pick<
        SalaryAdvanceWorkerHistoryItem,
        "request_id" | "current_evidence_version"
      >
    | null
    | undefined
): string | null {
  if (!item || typeof item.request_id !== "string" || !item.request_id.trim()) {
    return null;
  }
  const version = item.current_evidence_version;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    return null;
  }
  return `/api/salary-advance/requests/${encodeURIComponent(
    item.request_id.trim()
  )}/evidence/${encodeURIComponent(String(version))}/preview`;
}

export function buildSalaryAdvanceWorkerBankQrPreviewUrl(
  requestId: string | null | undefined,
  documentId?: string | null
): string | null {
  if (typeof requestId !== "string" || !requestId.trim()) {
    return null;
  }
  const base = `/api/salary-advance/requests/${encodeURIComponent(
    requestId.trim()
  )}/bank-qr`;
  if (typeof documentId === "string" && documentId.trim().length > 0) {
    return `${base}?doc=${encodeURIComponent(documentId.trim())}`;
  }
  return base;
}

export function parseSalaryAdvanceWorkerHistoryPayload(raw: unknown):
  | {
      ok: true;
      data: SalaryAdvanceWorkerHistoryResponse;
    }
  | {
      ok: false;
      code: string;
      message: string;
    } {
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      code: "SALARY_ADVANCE_PAYLOAD_INVALID",
      message: salaryAdvanceErrorMessage("SALARY_ADVANCE_PAYLOAD_INVALID"),
    };
  }
  if (
    (raw.request_id !== null &&
      (typeof raw.request_id !== "string" || !raw.request_id.trim())) ||
    typeof raw.worker_entry_id !== "string" ||
    !raw.worker_entry_id.trim() ||
    typeof raw.worker_employee_code !== "string" ||
    typeof raw.worker_display_name !== "string" ||
    typeof raw.period_mode !== "string" ||
    !SALARY_ADVANCE_HISTORY_PERIOD_MODES.includes(
      raw.period_mode as SalaryAdvanceHistoryPeriodMode
    ) ||
    typeof raw.total_count !== "number" ||
    !Number.isSafeInteger(raw.total_count) ||
    raw.total_count < 0 ||
    typeof raw.total_amount_vnd !== "string" ||
    !/^\d+$/.test(raw.total_amount_vnd) ||
    !Array.isArray(raw.items) ||
    typeof raw.has_more !== "boolean" ||
    (raw.next_cursor !== null &&
      raw.next_cursor !== undefined &&
      typeof raw.next_cursor !== "string")
  ) {
    return {
      ok: false,
      code: "SALARY_ADVANCE_PAYLOAD_INVALID",
      message: salaryAdvanceErrorMessage("SALARY_ADVANCE_PAYLOAD_INVALID"),
    };
  }

  for (const item of raw.items) {
    if (!isValidWorkerHistoryItem(item)) {
      return {
        ok: false,
        code: "SALARY_ADVANCE_PAYLOAD_INVALID",
        message: salaryAdvanceErrorMessage("SALARY_ADVANCE_PAYLOAD_INVALID"),
      };
    }
  }

  return {
    ok: true,
    data: {
      request_id: typeof raw.request_id === "string" ? raw.request_id : null,
      worker_entry_id: raw.worker_entry_id,
      worker_employee_code: raw.worker_employee_code,
      worker_display_name: raw.worker_display_name,
      period_mode: raw.period_mode as SalaryAdvanceHistoryPeriodMode,
      month: typeof raw.month === "string" ? raw.month : null,
      from_date: typeof raw.from_date === "string" ? raw.from_date : null,
      to_date: typeof raw.to_date === "string" ? raw.to_date : null,
      timezone:
        typeof raw.timezone === "string" && raw.timezone.trim()
          ? raw.timezone.trim()
          : "Asia/Ho_Chi_Minh",
      qualifying_rule:
        raw.qualifying_rule === "APPROVED_AND_EVIDENCE_REVIEWED"
          ? "APPROVED_AND_EVIDENCE_REVIEWED"
          : "APPROVED",
      total_count: raw.total_count,
      total_amount_vnd: raw.total_amount_vnd,
      items: raw.items,
      has_more: raw.has_more,
      next_cursor: typeof raw.next_cursor === "string" ? raw.next_cursor : null,
    },
  };
}

export type SalaryAdvanceWorkerHistoryTarget =
  | {
      requestId: string;
      projectId?: undefined;
      workerEntryId?: undefined;
    }
  | {
      requestId?: null | undefined;
      projectId: string;
      workerEntryId: string;
    };

export function buildSalaryAdvanceWorkerHistoryUrl(
  params: SalaryAdvanceWorkerHistoryTarget & {
    periodMode: SalaryAdvanceHistoryPeriodMode;
    month?: string | null;
    fromDate?: string | null;
    toDate?: string | null;
    cursor?: string | null;
    pageSize?: number;
  }
): string {
  const queryParams = new URLSearchParams();
  queryParams.set("period_mode", params.periodMode);
  queryParams.set("page_size", String(params.pageSize ?? 20));
  if (params.periodMode === "MONTH" && params.month) {
    queryParams.set("month", params.month.trim());
  }
  if (params.periodMode === "CUSTOM_RANGE") {
    if (params.fromDate) {
      queryParams.set("from_date", params.fromDate.trim());
    }
    if (params.toDate) {
      queryParams.set("to_date", params.toDate.trim());
    }
  }
  if (params.cursor) {
    queryParams.set("cursor", params.cursor);
  }
  if (params.projectId && params.workerEntryId) {
    return `/api/salary-advance/projects/${encodeURIComponent(
      params.projectId
    )}/workers/${encodeURIComponent(
      params.workerEntryId
    )}/worker-history?${queryParams.toString()}`;
  }
  return `/api/salary-advance/requests/${encodeURIComponent(
    params.requestId ?? ""
  )}/worker-history?${queryParams.toString()}`;
}

export type SalaryAdvanceWorkerHistoryFetchOutcome =
  | {
      status: "success";
      data: SalaryAdvanceWorkerHistoryResponse;
    }
  | {
      status: "error";
      code: string;
      message: string;
    }
  | {
      status: "stale";
    };

export async function fetchSalaryAdvanceWorkerHistoryPage(
  params: SalaryAdvanceWorkerHistoryTarget & {
    periodMode: SalaryAdvanceHistoryPeriodMode;
    month?: string | null;
    fromDate?: string | null;
    toDate?: string | null;
    cursor?: string | null;
    append?: boolean;
    pageSize?: number;
    ticket: LatestRequestTicket;
    fetchImpl?: typeof fetch;
  }
): Promise<SalaryAdvanceWorkerHistoryFetchOutcome> {
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const target: SalaryAdvanceWorkerHistoryTarget =
    params.projectId && params.workerEntryId
      ? {
          projectId: params.projectId,
          workerEntryId: params.workerEntryId,
        }
      : {
          requestId: params.requestId ?? "",
        };
  const url = buildSalaryAdvanceWorkerHistoryUrl({
    ...target,
    periodMode: params.periodMode,
    month: params.month,
    fromDate: params.fromDate,
    toDate: params.toDate,
    cursor: params.append ? params.cursor ?? null : null,
    pageSize: params.pageSize,
  });

  try {
    const response = await fetchFn(url, {
      method: "GET",
      cache: "no-store",
      signal: params.ticket.signal,
    });

    const json = (await response.json().catch(() => null)) as
      | {
          ok?: boolean;
          data?: unknown;
          code?: string;
        }
      | null;

    if (!params.ticket.isCurrent()) {
      return { status: "stale" };
    }

    if (
      !response.ok ||
      !json?.ok ||
      json.data === undefined ||
      json.data === null
    ) {
      const code = json?.code ?? "SALARY_ADVANCE_UNAVAILABLE";
      return {
        status: "error",
        code,
        message: salaryAdvanceErrorMessage(code),
      };
    }

    const parsed = parseSalaryAdvanceWorkerHistoryPayload(json.data);
    if (!parsed.ok) {
      return {
        status: "error",
        code: parsed.code,
        message: parsed.message,
      };
    }

    return {
      status: "success",
      data: parsed.data,
    };
  } catch {
    if (!params.ticket.isCurrent()) {
      return { status: "stale" };
    }
    return {
      status: "error",
      code: "SALARY_ADVANCE_UNAVAILABLE",
      message: salaryAdvanceErrorMessage("SALARY_ADVANCE_UNAVAILABLE"),
    };
  }
}

export function formatFileSizeBytes(
  sizeBytes: number | null | undefined
): string {
  if (
    typeof sizeBytes !== "number" ||
    !Number.isFinite(sizeBytes) ||
    sizeBytes <= 0
  ) {
    return "0 B";
  }
  if (sizeBytes < 1024) {
    return `${Math.trunc(sizeBytes)} B`;
  }
  if (sizeBytes < 1024 * 1024) {
    return `${(sizeBytes / 1024).toFixed(1)} KB`;
  }
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDateTimeVi(iso: string | null | undefined): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function normalizePositiveVndInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^[0-9.,\s_]+$/.test(trimmed)) return null;
  const digitsOnly = trimmed.replace(/[.,\s_]/g, "");
  if (!/^[1-9][0-9]*$/.test(digitsOnly)) return null;
  const parsed = Number(digitsOnly);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

export function validateCreateSalaryAdvanceDraft(
  draft: CreateSalaryAdvanceDraftInput
): CreateSalaryAdvanceValidationResult {
  const fieldErrors: Partial<
    Record<
      | "projectId"
      | "workerEntryId"
      | "requestedAmountRaw"
      | "paymentMethod"
      | "initialContent",
      string
    >
  > = {};

  const projectId = draft.projectId.trim();
  if (!projectId) {
    fieldErrors.projectId = "Vui lòng chọn dự án.";
  } else if (draft.hasActiveAccountant === false) {
    fieldErrors.projectId =
      "Dự án này chưa được gán Kế toán dự án đang hoạt động. Vui lòng liên hệ Admin cấu hình trước khi tạo yêu cầu.";
  }

  const workerEntryId = draft.workerEntryId.trim();
  if (!workerEntryId) {
    fieldErrors.workerEntryId = draft.workerSearchText?.trim()
      ? "Vui lòng chọn một người lao động đủ điều kiện từ danh sách gợi ý bên dưới."
      : "Vui lòng chọn người lao động thuộc dự án.";
  } else if (draft.selectedWorker) {
    const eligibility = describeWorkerEligibility(draft.selectedWorker);
    if (!eligibility.isEligible) {
      fieldErrors.workerEntryId =
        eligibility.blockingMessage ??
        "Người lao động không đủ điều kiện ứng lương.";
    }
  }

  let resolvedPaymentMethod: SalaryAdvancePaymentMethod = "CASH";
  if (draft.paymentMethod !== undefined) {
    const rawMethod =
      typeof draft.paymentMethod === "string"
        ? draft.paymentMethod.trim().toUpperCase()
        : "";
    if (
      !SALARY_ADVANCE_PAYMENT_METHODS.includes(
        rawMethod as SalaryAdvancePaymentMethod
      )
    ) {
      fieldErrors.paymentMethod =
        "Vui lòng chọn phương thức nhận tiền (Tiền mặt hoặc Chuyển khoản).";
    } else {
      resolvedPaymentMethod = rawMethod as SalaryAdvancePaymentMethod;
      if (
        resolvedPaymentMethod === "BANK_TRANSFER" &&
        draft.selectedWorker
      ) {
        const bankEligibility = describeWorkerBankTransferEligibility(
          draft.selectedWorker
        );
        if (!bankEligibility.canUseBankTransfer) {
          fieldErrors.paymentMethod =
            bankEligibility.blockingMessage ??
            "Người lao động chưa có tài khoản ngân hàng chính chủ hợp lệ để nhận chuyển khoản.";
        }
      }
    }
  }

  const amountVnd = normalizePositiveVndInput(draft.requestedAmountRaw);
  if (amountVnd === null) {
    fieldErrors.requestedAmountRaw =
      "Số tiền ứng phải là số nguyên dương (VNĐ).";
  }

  const initialContent = draft.initialContent.trim();
  if (initialContent.length > 2000) {
    fieldErrors.initialContent =
      "Nội dung đề nghị ứng lương không được vượt quá 2.000 ký tự.";
  }

  const firstError =
    fieldErrors.projectId ??
    fieldErrors.workerEntryId ??
    fieldErrors.paymentMethod ??
    fieldErrors.requestedAmountRaw ??
    fieldErrors.initialContent;

  if (firstError || amountVnd === null) {
    return {
      ok: false,
      message: firstError ?? "Dữ liệu tạo yêu cầu ứng lương chưa hợp lệ.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    payload: {
      project_id: projectId,
      worker_entry_id: workerEntryId,
      requested_amount_vnd: String(amountVnd),
      payment_method: resolvedPaymentMethod,
      initial_content: initialContent,
    },
  };
}

export function validateTransitionActionInput(params: {
  action: SalaryAdvanceTransitionAction;
  messageText: string;
}):
  | { ok: true; normalizedMessage: string | null }
  | { ok: false; message: string } {
  const trimmed = params.messageText.trim();

  if (params.action === "REQUEST_INFO" || params.action === "PROVIDE_INFO") {
    if (trimmed.length > 2000) {
      return {
        ok: false,
        message: "Nội dung trao đổi không được vượt quá 2.000 ký tự.",
      };
    }
    return { ok: true, normalizedMessage: trimmed.length > 0 ? trimmed : null };
  }

  if (params.action === "REJECT") {
    if (trimmed.length > 1000) {
      return {
        ok: false,
        message: "Lý do từ chối không được vượt quá 1.000 ký tự.",
      };
    }
    return { ok: true, normalizedMessage: trimmed.length > 0 ? trimmed : null };
  }

  if (trimmed.length > 1000) {
    return {
      ok: false,
      message: "Ghi chú kèm theo không được vượt quá 1.000 ký tự.",
    };
  }

  return {
    ok: true,
    normalizedMessage: trimmed.length > 0 ? trimmed : null,
  };
}

export function validateMessageInput(messageText: string):
  | { ok: true; normalizedMessage: string }
  | { ok: false; message: string } {
  const trimmed = messageText.trim();
  if (!trimmed) {
    return { ok: false, message: "Vui lòng nhập nội dung tin nhắn." };
  }
  if (trimmed.length > 2000) {
    return {
      ok: false,
      message: "Nội dung tin nhắn không được vượt quá 2.000 ký tự.",
    };
  }
  return { ok: true, normalizedMessage: trimmed };
}

export function validateEvidenceReviewInput(params: {
  decision: SalaryAdvanceEvidenceReviewDecision;
  note: string;
  evidenceKind?: SalaryAdvanceEvidenceKind;
  workerPortrait: { documentId: string; version: number } | null;
}):
  | {
      ok: true;
      normalizedNote: string | null;
      evidenceKind: SalaryAdvanceEvidenceKind;
      expectedWorkerPortraitDocumentId: string | null;
      expectedWorkerPortraitVersion: number | null;
    }
  | { ok: false; message: string } {
  const trimmedNote = params.note.trim();
  if (trimmedNote.length > 1000) {
    return {
      ok: false,
      message: "Ghi chú đối chiếu chứng từ không được vượt quá 1.000 ký tự.",
    };
  }

  const evidenceKind: SalaryAdvanceEvidenceKind =
    params.evidenceKind === "BANK_TRANSFER_RECEIPT"
      ? "BANK_TRANSFER_RECEIPT"
      : "CASH_HANDOVER_PHOTO";

  if (evidenceKind === "BANK_TRANSFER_RECEIPT") {
    return {
      ok: true,
      normalizedNote: trimmedNote.length > 0 ? trimmedNote : null,
      evidenceKind: "BANK_TRANSFER_RECEIPT",
      expectedWorkerPortraitDocumentId: null,
      expectedWorkerPortraitVersion: null,
    };
  }

  if (params.decision === "REVIEWED") {
    if (!params.workerPortrait) {
      return {
        ok: false,
        message:
          "Không thể xác nhận «Đã đối chiếu» khi người lao động chưa có ảnh chân dung chuẩn trong hồ sơ.",
      };
    }
    return {
      ok: true,
      normalizedNote: trimmedNote.length > 0 ? trimmedNote : null,
      evidenceKind: "CASH_HANDOVER_PHOTO",
      expectedWorkerPortraitDocumentId: params.workerPortrait.documentId,
      expectedWorkerPortraitVersion: params.workerPortrait.version,
    };
  }

  return {
    ok: true,
    normalizedNote: trimmedNote.length > 0 ? trimmedNote : null,
    evidenceKind: "CASH_HANDOVER_PHOTO",
    expectedWorkerPortraitDocumentId: params.workerPortrait?.documentId ?? null,
    expectedWorkerPortraitVersion: params.workerPortrait?.version ?? null,
  };
}

export function validateEvidenceFilePreflight(file: {
  type: string;
  size: number;
  name?: string;
}):
  | { ok: true; mimeType: SalaryAdvanceEvidenceMimeType; sizeBytes: number }
  | { ok: false; message: string } {
  const normalizedMime = file.type.trim().toLowerCase();
  if (normalizedMime !== "image/jpeg" && normalizedMime !== "image/png") {
    return {
      ok: false,
      message:
        "Chỉ chấp nhận tệp ảnh định dạng JPEG (.jpg, .jpeg) hoặc PNG (.png).",
    };
  }

  if (
    !Number.isInteger(file.size) ||
    file.size <= 0 ||
    file.size > SALARY_ADVANCE_EVIDENCE_MAX_BYTES
  ) {
    return {
      ok: false,
      message: "Dung lượng ảnh phải lớn hơn 0 và tối đa 10 MB.",
    };
  }

  return {
    ok: true,
    mimeType: normalizedMime,
    sizeBytes: file.size,
  };
}

export async function computeBrowserSha256Hex(file: Blob): Promise<string> {
  const buffer = await file.arrayBuffer();
  const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function newSalaryAdvanceIdempotencyKey(prefix = "sa"): string {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 20) || "sa";
  const randomPart =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2, 12)}`;
  return `${safePrefix}-${randomPart}`;
}

export function isSalaryAdvanceConflictError(
  status: number,
  code: string | null | undefined
): boolean {
  if (status === 409) return true;
  if (!code) return false;
  return CONFLICT_ERROR_CODES.has(code);
}

/**
 * Sniffs actual JPEG/PNG magic bytes from a browser Blob so mislabeled files
 * (e.g. a JPEG saved with `.png` extension from Zalo/banking apps) declare their
 * true MIME type, and transcodes browser-decodable non-JPEG/PNG images (like WebP
 * renamed to `.png`) to clean JPEG before uploading.
 */
async function normalizeBrowserEvidenceBlob(
  file: Blob & { type: string; size: number; name?: string },
  fallbackMimeType: SalaryAdvanceEvidenceMimeType,
): Promise<{
  blob: Blob;
  mimeType: SalaryAdvanceEvidenceMimeType;
  sizeBytes: number;
}> {
  if (typeof file.slice !== "function" || typeof file.arrayBuffer !== "function") {
    return { blob: file, mimeType: fallbackMimeType, sizeBytes: file.size };
  }
  try {
    const headerBuf = await file.slice(0, 12).arrayBuffer();
    const h = new Uint8Array(headerBuf);
    const isPng =
      h.byteLength >= 8 &&
      h[0] === 0x89 &&
      h[1] === 0x50 &&
      h[2] === 0x4e &&
      h[3] === 0x47 &&
      h[4] === 0x0d &&
      h[5] === 0x0a &&
      h[6] === 0x1a &&
      h[7] === 0x0a;
    if (isPng) {
      return { blob: file, mimeType: "image/png", sizeBytes: file.size };
    }
    const isJpeg =
      h.byteLength >= 3 && h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff;
    if (isJpeg) {
      return { blob: file, mimeType: "image/jpeg", sizeBytes: file.size };
    }
    // Browser-only fallback: if a WebP/HEIC/other image was saved with `.png`/`.jpg`
    // extension, normalize it via canvas into clean JPEG so server inspection succeeds.
    if (
      typeof window !== "undefined" &&
      typeof document !== "undefined" &&
      typeof createImageBitmap === "function"
    ) {
      const bitmap = await createImageBitmap(file);
      try {
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0);
          const converted = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob((b) => resolve(b), "image/jpeg", 0.92),
          );
          if (
            converted &&
            converted.size > 0 &&
            converted.size <= SALARY_ADVANCE_EVIDENCE_MAX_BYTES
          ) {
            return {
              blob: converted,
              mimeType: "image/jpeg",
              sizeBytes: converted.size,
            };
          }
        }
      } finally {
        bitmap.close();
      }
    }
  } catch {
    // Fall back to preflight metadata if header sniff or canvas conversion fails
  }
  return { blob: file, mimeType: fallbackMimeType, sizeBytes: file.size };
}

export async function uploadSalaryAdvanceEvidence(params: {
  requestId: string;
  expectedVersion: number;
  file: Blob & { type: string; size: number; name?: string };
  captionNote?: string | null;
  reserveIdempotencyKey?: string;
  finalizeIdempotencyKey?: string;
  fetchImpl?: typeof fetch;
  computeSha256Hex?: (file: Blob) => Promise<string>;
}): Promise<
  | {
      ok: true;
      data: SalaryAdvanceMutationDetailResponse;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
    }
> {
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const sha256Fn = params.computeSha256Hex ?? computeBrowserSha256Hex;

  const preflight = validateEvidenceFilePreflight(params.file);
  if (!preflight.ok) {
    return {
      ok: false,
      status: 400,
      code: "SALARY_ADVANCE_PAYLOAD_INVALID",
      message: preflight.message,
    };
  }

  const trimmedCaption = params.captionNote?.trim() ?? "";
  if (trimmedCaption.length > 1000) {
    return {
      ok: false,
      status: 400,
      code: "SALARY_ADVANCE_PAYLOAD_INVALID",
      message: "Ghi chú ảnh nhận tiền không được vượt quá 1.000 ký tự.",
    };
  }

  const normalized = await normalizeBrowserEvidenceBlob(
    params.file,
    preflight.mimeType,
  );
  const checksumSha256 = await sha256Fn(normalized.blob);
  const reserveKey =
    params.reserveIdempotencyKey ?? newSalaryAdvanceIdempotencyKey("sa-ev-res");
  const finalizeKey =
    params.finalizeIdempotencyKey ?? newSalaryAdvanceIdempotencyKey("sa-ev-fin");

  const reserveResponse = await fetchFn(
    `/api/salary-advance/requests/${encodeURIComponent(
      params.requestId
    )}/evidence/reserve`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": reserveKey,
      },
      body: JSON.stringify({
        expected_version: params.expectedVersion,
        mime_type: normalized.mimeType,
        size_bytes: normalized.sizeBytes,
        checksum_sha256: checksumSha256,
        caption_note: trimmedCaption.length > 0 ? trimmedCaption : null,
        idempotency_key: reserveKey,
      }),
    }
  );

  const reserveJson = (await reserveResponse.json().catch(() => null)) as
    | {
        ok?: boolean;
        data?: SalaryAdvanceEvidenceReserveResponse;
        code?: string;
      }
    | null;

  if (!reserveResponse.ok || !reserveJson?.ok || !reserveJson.data) {
    const code = reserveJson?.code ?? "SALARY_ADVANCE_UNAVAILABLE";
    return {
      ok: false,
      status: reserveResponse.status,
      code,
      message: salaryAdvanceErrorMessage(code),
    };
  }

  const reservation = reserveJson.data;
  const putHeaders: Record<string, string> = {
    ...(reservation.upload.headers ?? {}),
  };
  if (!putHeaders["Content-Type"] && !putHeaders["content-type"]) {
    putHeaders["Content-Type"] = normalized.mimeType;
  }

  const putResponse = await fetchFn(reservation.upload.url, {
    method: reservation.upload.method || "PUT",
    headers: putHeaders,
    body: normalized.blob,
  });

  if (!putResponse.ok) {
    return {
      ok: false,
      status: putResponse.status || 502,
      code: "SALARY_ADVANCE_STORAGE_UNAVAILABLE",
      message: salaryAdvanceErrorMessage("SALARY_ADVANCE_STORAGE_UNAVAILABLE"),
    };
  }

  const finalizeResponse = await fetchFn(
    `/api/salary-advance/requests/${encodeURIComponent(
      params.requestId
    )}/evidence/${encodeURIComponent(reservation.upload_id)}/finalize`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": finalizeKey,
      },
      body: JSON.stringify({
        expected_version: reservation.expected_version,
        idempotency_key: finalizeKey,
      }),
    }
  );

  const finalizeJson = (await finalizeResponse.json().catch(() => null)) as
    | {
        ok?: boolean;
        data?: SalaryAdvanceMutationDetailResponse;
        code?: string;
      }
    | null;

  if (!finalizeResponse.ok || !finalizeJson?.ok || !finalizeJson.data) {
    const code = finalizeJson?.code ?? "SALARY_ADVANCE_UNAVAILABLE";
    return {
      ok: false,
      status: finalizeResponse.status,
      code,
      message: salaryAdvanceErrorMessage(code),
    };
  }

  return {
    ok: true,
    data: finalizeJson.data,
  };
}

export function salaryAdvanceErrorMessage(
  code: SalaryAdvanceErrorCode | string | null | undefined
): string {
  switch (code) {
    case "UNAUTHENTICATED":
    case "SALARY_ADVANCE_UNAUTHENTICATED":
      return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
    case "ACTOR_NOT_AVAILABLE":
    case "SALARY_ADVANCE_ACCOUNT_UNAVAILABLE":
      return "Tài khoản của bạn hiện chưa sẵn sàng để sử dụng phân hệ Ứng lương.";
    case "SALARY_ADVANCE_ACCESS_DENIED":
      return "Bạn không có quyền thực hiện thao tác này hoặc không được phân công vào dự án tương ứng.";
    case "SALARY_ADVANCE_PROJECT_NOT_FOUND":
    case "SALARY_ADVANCE_WORKER_NOT_FOUND":
    case "SALARY_ADVANCE_REQUEST_NOT_FOUND":
    case "SALARY_ADVANCE_EVIDENCE_NOT_FOUND":
    case "SALARY_ADVANCE_WORKER_PORTRAIT_NOT_FOUND":
    case "SALARY_ADVANCE_NOT_FOUND":
      return "Không tìm thấy yêu cầu ứng lương hoặc dữ liệu liên quan.";
    case "SALARY_ADVANCE_PROJECT_INACTIVE":
      return "Dự án được chọn hiện không còn ở trạng thái hoạt động.";
    case "SALARY_ADVANCE_PROJECT_ACCOUNTANT_UNASSIGNED":
      return "Dự án này chưa có Kế toán dự án đang hoạt động. Vui lòng liên hệ Admin cấu hình Kế toán dự án trước khi gửi yêu cầu.";
    case "SALARY_ADVANCE_WORKER_PROJECT_MISMATCH":
    case "SALARY_ADVANCE_WORKER_NOT_IN_PROJECT":
      return "Người lao động được chọn không thuộc phạm vi dự án này hoặc chưa có công hợp lệ.";
    case "SALARY_ADVANCE_WORKER_INELIGIBLE_STATUS":
      return "Người lao động hiện không ở trạng thái đang làm việc (ON) nên không đủ điều kiện ứng lương.";
    case "SALARY_ADVANCE_WORKER_VENDOR_RECRUITED":
      return "Người lao động do Vendor tuyển dụng không thuộc diện tạo yêu cầu ứng lương trên hệ thống.";
    case "SALARY_ADVANCE_BLOCKED_WEEKLY_WORKER":
      return "Không thể ứng lương — NLĐ đang hưởng Lương tuần. Nếu cần đổi sang Lương tháng, vui lòng báo Kế toán dự án chuyển chế độ.";
    case "SALARY_ADVANCE_WORKER_MULTI_PROJECT_ON":
      return "Người lao động đang ở trạng thái làm việc (ON) tại từ 2 dự án trở lên nên không đủ điều kiện ứng lương.";
    case "SALARY_ADVANCE_WORKER_DUPLICATE_CCCD":
      return "Hồ sơ người lao động đang thuộc nhóm trùng CCCD cần rà soát nên tạm thời bị chặn ứng lương.";
    case "SALARY_ADVANCE_PAYMENT_METHOD_INVALID":
      return "Vui lòng chọn phương thức nhận tiền hợp lệ (Tiền mặt hoặc Chuyển khoản).";
    case "SALARY_ADVANCE_BANK_ACCOUNT_MISSING":
      return "Hồ sơ người lao động chưa có đầy đủ thông tin tài khoản ngân hàng để nhận chuyển khoản.";
    case "SALARY_ADVANCE_BANK_ACCOUNT_NOT_SELF_OWNED":
      return "Tên chủ tài khoản ngân hàng không trùng khớp với họ tên người lao động (không chính chủ). Không thể tạo yêu cầu chuyển khoản.";
    case "SALARY_ADVANCE_AMOUNT_INVALID":
      return "Số tiền ứng lương không hợp lệ (phải là số nguyên dương VNĐ).";
    case "SALARY_ADVANCE_CONTENT_INVALID":
    case "SALARY_ADVANCE_NOTE_INVALID":
      return "Nội dung tin nhắn hoặc ghi chú không hợp lệ.";
    case "SALARY_ADVANCE_MESSAGE_REQUIRED":
      return "Vui lòng nhập nội dung trao đổi.";
    case "SALARY_ADVANCE_REASON_REQUIRED":
    case "SALARY_ADVANCE_REJECT_REASON_REQUIRED":
      return "Vui lòng nhập lý do từ chối yêu cầu ứng lương.";
    case "SALARY_ADVANCE_STATE_CONFLICT":
      return "Trạng thái yêu cầu ứng lương đã thay đổi và không còn cho phép thao tác này. Hệ thống đã tải lại dữ liệu mới nhất.";
    case "SALARY_ADVANCE_VERSION_CONFLICT":
      return "Yêu cầu ứng lương vừa được người dùng khác cập nhật. Hệ thống đã tải lại phiên bản mới nhất.";
    case "SALARY_ADVANCE_IDEMPOTENCY_INVALID":
    case "SALARY_ADVANCE_IDEMPOTENCY_REQUIRED":
      return "Thiếu hoặc sai định dạng mã chống gửi trùng (Idempotency-Key). Vui lòng thử lại.";
    case "SALARY_ADVANCE_IDEMPOTENCY_CONFLICT":
      return "Thao tác đang được xử lý hoặc mã chống gửi trùng bị xung đột. Hệ thống đã làm mới trạng thái.";
    case "SALARY_ADVANCE_EVIDENCE_MIME_INVALID":
      return "Định dạng ảnh không hợp lệ. Chỉ chấp nhận ảnh JPEG hoặc PNG.";
    case "SALARY_ADVANCE_EVIDENCE_SIZE_INVALID":
      return "Dung lượng ảnh vượt quá giới hạn 10 MB hoặc không hợp lệ.";
    case "SALARY_ADVANCE_EVIDENCE_CHECKSUM_INVALID":
      return "Mã kiểm tra toàn vẹn ảnh (SHA-256) không khớp. Vui lòng chọn lại ảnh và tải lên lại.";
    case "SALARY_ADVANCE_EVIDENCE_UPLOAD_MISSING":
      return "Tệp ảnh chưa được tải lên kho lưu trữ. Vui lòng thử tải lên lại.";
    case "SALARY_ADVANCE_EVIDENCE_CONTENT_INVALID":
      return "Nội dung tệp ảnh không đúng định dạng JPEG/PNG hợp lệ (hoặc tệp bị lỗi). Vui lòng chọn ảnh JPEG/PNG khác.";
    case "SALARY_ADVANCE_UPLOAD_SUPERSEDED":
    case "SALARY_ADVANCE_UPLOAD_EXPIRED":
      return "Phiên tải ảnh lên đã hết hạn hoặc bị thay thế. Vui lòng thực hiện tải ảnh lại.";
    case "SALARY_ADVANCE_EVIDENCE_VERSION_CONFLICT":
      return "Phiên bản ảnh nhận tiền mặt đã thay đổi. Hệ thống đã tải lại phiên bản mới nhất.";
    case "SALARY_ADVANCE_WORKER_PORTRAIT_MISSING":
    case "SALARY_ADVANCE_PORTRAIT_LOCK_INVALID":
      return "Người lao động chưa có ảnh chân dung chuẩn trong hồ sơ hệ thống nên chưa thể xác nhận «Đã đối chiếu».";
    case "SALARY_ADVANCE_WORKER_PORTRAIT_VERSION_CONFLICT":
      return "Ảnh chân dung hồ sơ của người lao động vừa thay đổi. Hệ thống đã tải lại ảnh mới nhất để bạn đối chiếu lại.";
    case "SALARY_ADVANCE_EXPORT_LIMIT_EXCEEDED":
      return "Số lượng dòng khớp bộ lọc vượt quá giới hạn xuất Excel cho phép (tối đa 5.000 dòng). Vui lòng thu hẹp bộ lọc theo dự án hoặc trạng thái.";
    case "SALARY_ADVANCE_EXPORT_INCOMPLETE":
      return "Không thể tải đầy đủ toàn bộ các trang dữ liệu để xuất Excel. Vui lòng thử lại.";
    case "SALARY_ADVANCE_STORAGE_UNAVAILABLE":
      return "Kho lưu trữ ảnh hiện tạm thời gián đoạn. Vui lòng thử lại sau ít phút.";
    case "SALARY_ADVANCE_QUERY_INVALID":
    case "SALARY_ADVANCE_PROJECT_INVALID":
    case "SALARY_ADVANCE_WORKER_INVALID":
    case "SALARY_ADVANCE_ACTION_INVALID":
    case "SALARY_ADVANCE_DECISION_INVALID":
    case "SALARY_ADVANCE_REQUEST_INVALID":
    case "SALARY_ADVANCE_EVIDENCE_VERSION_INVALID":
    case "SALARY_ADVANCE_UPLOAD_ID_INVALID":
    case "SALARY_ADVANCE_PAYLOAD_INVALID":
    case "INVALID_JSON":
      return "Dữ liệu gửi lên không hợp lệ. Vui lòng kiểm tra lại các trường thông tin.";
    case "SALARY_ADVANCE_NETWORK_ERROR":
      return "Không kết nối được tới máy chủ (mạng đang chập chờn hoặc gián đoạn). Vui lòng kiểm tra kết nối và bấm thử lại.";
    case "SALARY_ADVANCE_UNAVAILABLE":
    default:
      return "Hệ thống tạm thời chưa xử lý được yêu cầu. Vui lòng thử lại.";
  }
}

const VI_DIGITS = [
  "không",
  "một",
  "hai",
  "ba",
  "bốn",
  "năm",
  "sáu",
  "bảy",
  "tám",
  "chín",
] as const;

function readThreeDigitGroupVi(
  value: number,
  isHighestGroup: boolean
): string {
  const hundreds = Math.floor(value / 100);
  const tens = Math.floor((value % 100) / 10);
  const units = value % 10;
  const parts: string[] = [];

  if (!isHighestGroup || hundreds > 0) {
    parts.push(`${VI_DIGITS[hundreds]} trăm`);
  }

  if (tens === 0) {
    if (units > 0) {
      if (!isHighestGroup || hundreds > 0) {
        parts.push("lẻ", VI_DIGITS[units]);
      } else {
        parts.push(VI_DIGITS[units]);
      }
    }
  } else if (tens === 1) {
    parts.push("mười");
    if (units === 5) {
      parts.push("lăm");
    } else if (units > 0) {
      parts.push(VI_DIGITS[units]);
    }
  } else {
    parts.push(`${VI_DIGITS[tens]} mươi`);
    if (units === 1) {
      parts.push("mốt");
    } else if (units === 5) {
      parts.push("lăm");
    } else if (units > 0) {
      parts.push(VI_DIGITS[units]);
    }
  }

  return parts.join(" ");
}

/**
 * Convert a non-negative integer VND amount to formal Vietnamese accounting words
 * (e.g. `2000000` -> `"Hai triệu đồng chẵn."`).
 */
export function formatVndAmountInWordsVi(
  rawAmount: string | number | bigint | null | undefined
): string {
  if (rawAmount === null || rawAmount === undefined) {
    return "Không đồng.";
  }

  let amount: bigint;
  try {
    if (typeof rawAmount === "bigint") {
      amount = rawAmount;
    } else if (typeof rawAmount === "number") {
      if (!Number.isFinite(rawAmount)) {
        return "Không đồng.";
      }
      amount = BigInt(Math.trunc(rawAmount));
    } else {
      const cleaned = rawAmount.trim().replace(/[.,\s_]/g, "");
      if (!/^-?\d+$/.test(cleaned)) {
        return "Không đồng.";
      }
      amount = BigInt(cleaned);
    }
  } catch {
    return "Không đồng.";
  }

  const isNegative = amount < BigInt(0);
  const absAmount = isNegative ? -amount : amount;
  if (absAmount === BigInt(0)) {
    return "Không đồng.";
  }

  const groups: number[] = [];
  let cursor = absAmount;
  const thousand = BigInt(1000);
  while (cursor > BigInt(0)) {
    groups.push(Number(cursor % thousand));
    cursor = cursor / thousand;
  }

  const scaleNames = ["", "nghìn", "triệu", "tỷ"] as const;
  const chunks: string[] = [];
  const highestIndex = groups.length - 1;

  for (let i = highestIndex; i >= 0; i -= 1) {
    const groupValue = groups[i] ?? 0;
    const isBillionBoundary = i > 0 && i % 3 === 0;

    if (groupValue === 0) {
      if (isBillionBoundary && chunks.length > 0) {
        chunks.push("tỷ");
      }
      continue;
    }

    const groupWords = readThreeDigitGroupVi(groupValue, i === highestIndex);
    const scaleIndex = i % 3;
    const scale = isBillionBoundary ? "tỷ" : scaleNames[scaleIndex];
    chunks.push(scale ? `${groupWords} ${scale}` : groupWords);
  }

  const joined = `${isNegative ? "âm " : ""}${chunks.join(" ").trim()}`;
  if (!joined) {
    return "Không đồng.";
  }
  const capitalized = joined.charAt(0).toUpperCase() + joined.slice(1);
  return `${capitalized} đồng chẵn.`;
}

export function formatSalaryAdvanceVoucherCode(requestId: string): string {
  const compact = requestId.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  if (!compact) {
    return "UL-UNKNOWN";
  }
  return `UL-${compact.slice(0, 8)}`;
}

export function buildSalaryAdvancePrintVoucherUrl(requestId: string): string {
  return `/salary-advances/${encodeURIComponent(requestId)}/print`;
}

export function formatVietnamDateLineVi(
  iso: string | null | undefined
): string {
  if (!iso) {
    return "Ngày …… tháng …… năm …………";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "Ngày …… tháng …… năm …………";
  }
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(date);
  const day = parts.find((part) => part.type === "day")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const year = parts.find((part) => part.type === "year")?.value;
  if (!day || !month || !year) {
    return "Ngày …… tháng …… năm …………";
  }
  return `Ngày ${day} tháng ${month} năm ${year}`;
}

export function resolveSalaryAdvanceVoucherAccountantName(
  request: Pick<
    SalaryAdvanceRequestSummary,
    | "disbursed_by_display_name"
    | "decided_by_display_name"
    | "current_project_accountant"
  >
): string | null {
  const candidates = [
    request.disbursed_by_display_name,
    request.decided_by_display_name,
    request.current_project_accountant?.display_name,
  ];
  for (const raw of candidates) {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (trimmed) {
      return resolveSalaryAdvanceActorDisplayName(trimmed);
    }
  }
  return null;
}

export const SALARY_ADVANCE_LIST_PAGE_SIZE = 10;

export type SalaryAdvanceQueueRoleMode =
  | "DISBURSING_ONLY"
  | "PROJECT_ACCOUNTANT"
  | "PROJECT_ACCOUNTANT_AND_DISBURSING"
  | "PM"
  | "SUPERVISORY";

export type SalaryAdvanceCompletionFilter = "PENDING" | "COMPLETED" | "ALL";

export function resolveSalaryAdvanceQueueRoleMode(params: {
  tabId: SalaryAdvanceWorkspaceTabId | null | undefined;
  isDisbursingAccountant?: boolean | null;
  isProjectAccountant?: boolean | null;
}): SalaryAdvanceQueueRoleMode {
  if (params.tabId === "pm") {
    return "PM";
  }
  if (params.tabId === "supervisory") {
    return "SUPERVISORY";
  }
  if (params.isDisbursingAccountant && !params.isProjectAccountant) {
    return "DISBURSING_ONLY";
  }
  if (params.isDisbursingAccountant && params.isProjectAccountant) {
    return "PROJECT_ACCOUNTANT_AND_DISBURSING";
  }
  return "PROJECT_ACCOUNTANT";
}

export function getSalaryAdvanceCompletionFilterCopy(
  roleMode: SalaryAdvanceQueueRoleMode
): {
  pendingLabel: string;
  completedLabel: string;
  allLabel: string;
  pendingHint: string;
} {
  switch (roleMode) {
    case "DISBURSING_ONLY":
      return {
        pendingLabel: "Chờ chi tiền",
        completedLabel: "Đã chi xong",
        allLabel: "Tất cả",
        pendingHint: "Tự ẩn đơn đã xác nhận chi tiền (tải bill là tùy chọn)",
      };
    case "PM":
      return {
        pendingLabel: "Đang xử lý & chờ đối soát",
        completedLabel: "Đã xong",
        allLabel: "Tất cả",
        pendingHint: "Giữ hiện đơn chờ duyệt, chờ chi, chờ up ảnh hoặc chờ đối soát",
      };
    case "PROJECT_ACCOUNTANT":
    case "PROJECT_ACCOUNTANT_AND_DISBURSING":
      return {
        pendingLabel: "Chờ xử lý & đối soát",
        completedLabel: "Đã xong",
        allLabel: "Tất cả",
        pendingHint: "Giữ hiện đơn chờ duyệt và đơn còn chờ đối soát ảnh",
      };
    case "SUPERVISORY":
    default:
      return {
        pendingLabel: "Đang xử lý",
        completedLabel: "Đã xong",
        allLabel: "Tất cả",
        pendingHint: "Hiển thị các phiếu đang trong quy trình duyệt / chi / đối soát",
      };
  }
}

export function hasSalaryAdvanceDisbursementBill(
  request: Partial<
    Pick<
      SalaryAdvanceRequestSummary,
      "current_evidence" | "disbursement_batch"
    >
  >
): boolean {
  return Boolean(
    request.disbursement_batch?.has_bill || request.current_evidence
  );
}

export function isSalaryAdvanceRequestCompleted(
  request: Pick<
    SalaryAdvanceRequestSummary,
    "request_state" | "evidence_review_state" | "payment_method" | "disbursed_at"
  > &
    Partial<
      Pick<
        SalaryAdvanceRequestSummary,
        "current_evidence" | "disbursement_batch"
      >
    >,
  roleMode: SalaryAdvanceQueueRoleMode = "PROJECT_ACCOUNTANT_AND_DISBURSING"
): boolean {
  if (
    request.request_state === "REJECTED" ||
    request.request_state === "WITHDRAWN" ||
    request.request_state === "HANDLED_EXTERNALLY"
  ) {
    return true;
  }
  if (request.request_state === "APPROVED") {
    if (roleMode === "DISBURSING_ONLY") {
      // Bill upload is optional for Disbursing Accountant: once disbursed (or legacy REVIEWED),
      // the request moves to "Đã chi xong" while still allowing optional bill upload later.
      return (
        Boolean(request.disbursed_at) ||
        request.evidence_review_state === "REVIEWED"
      );
    }

    // PM, Project Accountant, and Supervisory close the request once evidence is REVIEWED
    // (both CASH and BANK_TRANSFER), regardless of whether Disbursing Accountant uploaded a bill.
    return request.evidence_review_state === "REVIEWED";
  }
  return false;
}

export function shouldAutoHideCompletedRequests(params: {
  hideCompleted?: boolean;
  completionFilter?: SalaryAdvanceCompletionFilter;
  requestStateFilter: "ALL" | SalaryAdvanceRequestState;
  evidenceStateFilter: "ALL" | SalaryAdvanceEvidenceReviewState;
  appliedSearch: string;
}): boolean {
  const mode: SalaryAdvanceCompletionFilter =
    params.completionFilter ?? (params.hideCompleted === false ? "ALL" : "PENDING");
  if (mode !== "PENDING") {
    return false;
  }
  if (
    params.requestStateFilter === "REJECTED" ||
    params.requestStateFilter === "WITHDRAWN" ||
    params.requestStateFilter === "HANDLED_EXTERNALLY"
  ) {
    return false;
  }
  if (params.evidenceStateFilter === "REVIEWED") {
    return false;
  }
  if (params.appliedSearch.trim().length > 0) {
    return false;
  }
  return true;
}

export type CompactPageToken = number | "ellipsis";

export function buildCompactPageNumbers(
  currentPage: number,
  totalPages: number
): CompactPageToken[] {
  const safeTotal = Math.max(1, Math.floor(totalPages));
  const safeCurrent = Math.min(safeTotal, Math.max(1, Math.floor(currentPage)));
  if (safeTotal <= 7) {
    return Array.from({ length: safeTotal }, (_, i) => i + 1);
  }
  const tokens: CompactPageToken[] = [1];
  const windowStart = Math.max(2, safeCurrent - 1);
  const windowEnd = Math.min(safeTotal - 1, safeCurrent + 1);
  if (windowStart > 2) {
    tokens.push("ellipsis");
  }
  for (let p = windowStart; p <= windowEnd; p += 1) {
    tokens.push(p);
  }
  if (windowEnd < safeTotal - 1) {
    tokens.push("ellipsis");
  }
  tokens.push(safeTotal);
  return tokens;
}

export function filterAndPaginateSalaryAdvanceRequests<
  T extends Pick<
    SalaryAdvanceRequestSummary,
    "request_state" | "evidence_review_state" | "payment_method" | "disbursed_at"
  > &
    Partial<
      Pick<
        SalaryAdvanceRequestSummary,
        "current_evidence" | "disbursement_batch"
      >
    >,
>(params: {
  requests: readonly T[];
  hideCompleted?: boolean;
  completionFilter?: SalaryAdvanceCompletionFilter;
  roleMode?: SalaryAdvanceQueueRoleMode;
  requestStateFilter: "ALL" | SalaryAdvanceRequestState;
  evidenceStateFilter: "ALL" | SalaryAdvanceEvidenceReviewState;
  appliedSearch: string;
  page: number;
  pageSize?: number;
}): {
  pendingCount: number;
  completedCount: number;
  autoHidingCompleted: boolean;
  visibleRequests: T[];
  totalVisible: number;
  totalPages: number;
  safePage: number;
  pageItems: T[];
  pageNumbers: CompactPageToken[];
  rangeStart: number;
  rangeEnd: number;
} {
  const pageSize = Math.max(
    1,
    Math.floor(params.pageSize ?? SALARY_ADVANCE_LIST_PAGE_SIZE)
  );
  const roleMode = params.roleMode ?? "PROJECT_ACCOUNTANT_AND_DISBURSING";
  const requestedFilter: SalaryAdvanceCompletionFilter =
    params.completionFilter ?? (params.hideCompleted === false ? "ALL" : "PENDING");

  let completedCount = 0;
  let pendingCount = 0;
  for (const item of params.requests) {
    if (isSalaryAdvanceRequestCompleted(item, roleMode)) {
      completedCount += 1;
    } else {
      pendingCount += 1;
    }
  }

  const autoHidingCompleted = shouldAutoHideCompletedRequests({
    completionFilter: requestedFilter,
    requestStateFilter: params.requestStateFilter,
    evidenceStateFilter: params.evidenceStateFilter,
    appliedSearch: params.appliedSearch,
  });

  let visibleRequests: T[];
  if (requestedFilter === "COMPLETED") {
    visibleRequests = params.requests.filter((item) =>
      isSalaryAdvanceRequestCompleted(item, roleMode)
    );
  } else if (autoHidingCompleted) {
    visibleRequests = params.requests.filter(
      (item) => !isSalaryAdvanceRequestCompleted(item, roleMode)
    );
  } else {
    visibleRequests = [...params.requests];
  }

  const totalVisible = visibleRequests.length;
  const totalPages = Math.max(1, Math.ceil(totalVisible / pageSize));
  const safePage = Math.min(totalPages, Math.max(1, Math.floor(params.page || 1)));
  const startIdx = (safePage - 1) * pageSize;
  const pageItems = visibleRequests.slice(startIdx, startIdx + pageSize);
  const rangeStart = totalVisible === 0 ? 0 : startIdx + 1;
  const rangeEnd = totalVisible === 0 ? 0 : startIdx + pageItems.length;

  return {
    pendingCount,
    completedCount,
    autoHidingCompleted,
    visibleRequests,
    totalVisible,
    totalPages,
    safePage,
    pageItems,
    pageNumbers: buildCompactPageNumbers(safePage, totalPages),
    rangeStart,
    rangeEnd,
  };
}

export type SalaryAdvanceDecisionStepStatus =
  | "done"
  | "current"
  | "pending"
  | "blocked";

export type SalaryAdvanceDecisionGuide = {
  tone: "info" | "warning" | "success" | "danger";
  headline: string;
  checklist: string;
  steps: {
    id: "approve" | "disburse" | "evidence";
    label: string;
    status: SalaryAdvanceDecisionStepStatus;
  }[];
};

export function buildSalaryAdvanceDecisionGuide(
  request: Pick<
    SalaryAdvanceRequestSummary,
    | "request_state"
    | "evidence_review_state"
    | "payment_method"
    | "disbursed_at"
    | "can_confirm_disbursed"
    | "worker_eligibility"
  >,
  availableActions: Pick<
    SalaryAdvanceAvailableActionsView,
    | "canApprove"
    | "canProvideInfo"
    | "canUploadEvidence"
    | "canReviewEvidence"
  >
): SalaryAdvanceDecisionGuide {
  const isBankTransfer = request.payment_method === "BANK_TRANSFER";
  const isDisbursed = Boolean(request.disbursed_at);
  const workerBlocked = Boolean(
    request.worker_eligibility &&
      !describeWorkerEligibility(request.worker_eligibility).isEligible
  );

  if (request.request_state === "REJECTED") {
    return {
      tone: "danger",
      headline: "Yêu cầu đã bị từ chối",
      checklist:
        "Phiếu đã kết thúc ở trạng thái Từ chối. Xem lý do bên dưới hoặc tạo yêu cầu mới nếu cần.",
      steps: [
        { id: "approve", label: "1. Duyệt đề nghị", status: "blocked" },
        { id: "disburse", label: "2. Chi tiền", status: "pending" },
        { id: "evidence", label: "3. Đối chiếu", status: "pending" },
      ],
    };
  }

  if (request.request_state === "WITHDRAWN") {
    return {
      tone: "warning",
      headline: "Yêu cầu đã được QLDA rút lại",
      checklist: "Phiếu đã đóng do QLDA tự rút trước khi hoàn tất.",
      steps: [
        { id: "approve", label: "1. Duyệt đề nghị", status: "blocked" },
        { id: "disburse", label: "2. Chi tiền", status: "pending" },
        { id: "evidence", label: "3. Đối chiếu", status: "pending" },
      ],
    };
  }

  if (request.request_state === "HANDLED_EXTERNALLY") {
    return {
      tone: "info",
      headline: "Đã xử lý ngoài hệ thống BI",
      checklist: "Kế toán dự án đã đánh dấu xử lý ngoài BI cho khoản ứng này.",
      steps: [
        { id: "approve", label: "1. Duyệt đề nghị", status: "done" },
        { id: "disburse", label: "2. Chi tiền", status: "done" },
        { id: "evidence", label: "3. Đối chiếu", status: "done" },
      ],
    };
  }

  if (request.request_state === "NEEDS_INFO") {
    return {
      tone: "warning",
      headline: "Bước 1/3 · Chờ QLDA bổ sung thông tin",
      checklist: availableActions.canProvideInfo
        ? "Đọc yêu cầu của Kế toán trong khung trao đổi, sau đó bấm «Bổ sung thông tin cho Kế toán»."
        : "Đã yêu cầu QLDA bổ sung thông tin. Đợi QLDA phản hồi trước khi duyệt chi.",
      steps: [
        { id: "approve", label: "1. Duyệt đề nghị", status: "current" },
        { id: "disburse", label: "2. Chi tiền", status: "pending" },
        { id: "evidence", label: "3. Đối chiếu", status: "pending" },
      ],
    };
  }

  if (request.request_state === "OPEN") {
    return {
      tone: workerBlocked ? "danger" : "info",
      headline: workerBlocked
        ? "Bước 1/3 · NLĐ hiện không đủ điều kiện ứng lương"
        : "Bước 1/3 · Chờ Kế toán duyệt đề nghị",
      checklist: workerBlocked
        ? "Kiểm tra cảnh báo điều kiện NLĐ bên dưới. Chỉ có thể Từ chối hoặc yêu cầu QLDA xử lý lại hồ sơ."
        : availableActions.canApprove
          ? "Kiểm tra nhanh Số tiền, Lịch sử ứng 30 ngày & Lý do của QLDA bên dưới, rồi bấm «Chấp thuận ứng lương» hoặc «Từ chối»."
          : "Đề nghị đang chờ Kế toán dự án kiểm tra và phê duyệt.",
      steps: [
        {
          id: "approve",
          label: "1. Duyệt đề nghị",
          status: workerBlocked ? "blocked" : "current",
        },
        { id: "disburse", label: "2. Chi tiền", status: "pending" },
        { id: "evidence", label: "3. Đối chiếu", status: "pending" },
      ],
    };
  }

  // APPROVED states
  if (request.evidence_review_state === "REVIEWED") {
    return {
      tone: "success",
      headline: "Hoàn tất ứng lương & đối chiếu chứng từ",
      checklist:
        "Phiếu đã được duyệt chi và xác nhận đầy đủ chứng từ nhận tiền.",
      steps: [
        { id: "approve", label: "1. Duyệt đề nghị", status: "done" },
        { id: "disburse", label: "2. Chi tiền", status: "done" },
        { id: "evidence", label: "3. Đối chiếu", status: "done" },
      ],
    };
  }

  if (request.evidence_review_state === "PENDING_REVIEW") {
    return {
      tone: "warning",
      headline: isBankTransfer
        ? "Bước 3/3 · Chờ Kế toán đối chiếu Bill chuyển khoản"
        : "Bước 3/3 · Chờ Kế toán đối chiếu ảnh NLĐ nhận tiền",
      checklist: availableActions.canReviewEvidence
        ? "Kéo xuống khung Đối chiếu bên dưới để so khớp thông tin/ảnh và bấm «Xác nhận đã đối chiếu» hoặc «Yêu cầu chụp lại»."
        : "Chứng từ đã tải lên, đang chờ Kế toán dự án xác nhận đối chiếu.",
      steps: [
        { id: "approve", label: "1. Duyệt đề nghị", status: "done" },
        { id: "disburse", label: "2. Chi tiền", status: "done" },
        { id: "evidence", label: "3. Đối chiếu", status: "current" },
      ],
    };
  }

  if (request.evidence_review_state === "RETAKE_REQUIRED") {
    return {
      tone: "warning",
      headline: "Bước 3/3 · Cần tải lại ảnh / chứng từ rõ nét hơn",
      checklist: availableActions.canUploadEvidence
        ? "Kế toán yêu cầu bổ sung lại chứng từ. Kéo xuống khung Đối chiếu bên dưới để tải ảnh mới."
        : "Đang chờ QLDA tải lại chứng từ rõ nét theo yêu cầu của Kế toán.",
      steps: [
        { id: "approve", label: "1. Duyệt đề nghị", status: "done" },
        { id: "disburse", label: "2. Chi tiền", status: "done" },
        { id: "evidence", label: "3. Đối chiếu", status: "current" },
      ],
    };
  }

  // APPROVED + NOT_UPLOADED
  if (isDisbursed && isBankTransfer) {
    return {
      tone: "success",
      headline: "Đã chi chuyển khoản (Hoàn tất · Tải bill tùy chọn)",
      checklist:
        "Kế toán đã xác nhận chuyển khoản cho NLĐ. Có thể tải thêm Bill chuyển khoản bên dưới nếu cần lưu đối chiếu.",
      steps: [
        { id: "approve", label: "1. Duyệt đề nghị", status: "done" },
        { id: "disburse", label: "2. Chi tiền", status: "done" },
        { id: "evidence", label: "3. Đối chiếu", status: "done" },
      ],
    };
  }

  if (!isDisbursed) {
    return {
      tone: "info",
      headline: isBankTransfer
        ? "Bước 2/3 · Đã duyệt — Chờ Kế toán chuyển khoản"
        : "Bước 2/3 · Đã duyệt — Chờ chi tiền mặt & tải ảnh nhận tiền",
      checklist: request.can_confirm_disbursed
        ? isBankTransfer
          ? "Kiểm tra STK chính chủ bên dưới, chuyển tiền rồi bấm «Xác nhận đã chi tiền» (tải bill tùy chọn)."
          : "Chi tiền mặt cho QLDA/NLĐ rồi bấm «Xác nhận đã chi tiền», hoặc in phiếu để các bên ký xác nhận."
        : isBankTransfer
          ? "Phiếu đã được duyệt. Đang chờ Kế toán chuyển khoản vào STK của NLĐ."
          : "Phiếu đã được duyệt. Sau khi nhận tiền mặt và giao NLĐ, QLDA chụp ảnh NLĐ nhận tiền tải lên bên dưới.",
      steps: [
        { id: "approve", label: "1. Duyệt đề nghị", status: "done" },
        { id: "disburse", label: "2. Chi tiền", status: "current" },
        { id: "evidence", label: "3. Đối chiếu", status: "pending" },
      ],
    };
  }

  // CASH + APPROVED + disbursed_at set + NOT_UPLOADED
  return {
    tone: "warning",
    headline: "Bước 3/3 · Đã chi tiền mặt — Chờ ảnh NLĐ nhận tiền",
    checklist: availableActions.canUploadEvidence
      ? "Kế toán đã xác nhận chi tiền. QLDA vui lòng chụp ảnh NLĐ nhận tiền mặt và tải lên khung bên dưới."
      : "Đã chi tiền mặt. Đang chờ QLDA tải lên ảnh NLĐ nhận tiền để Kế toán đối chiếu.",
    steps: [
      { id: "approve", label: "1. Duyệt đề nghị", status: "done" },
      { id: "disburse", label: "2. Chi tiền", status: "done" },
      { id: "evidence", label: "3. Đối chiếu", status: "current" },
    ],
  };
}

export const MAX_SALARY_ADVANCE_BATCH_PRINT_ROWS = 100;

export type SalaryAdvanceBatchPrintQueryInput = {
  queue?: SalaryAdvanceQueue;
  projectFilter?: string;
  createdByFilter?: string;
  requestStateFilter?: "ALL" | SalaryAdvanceRequestState;
  evidenceStateFilter?: "ALL" | SalaryAdvanceEvidenceReviewState;
  paymentMethodFilter?: "ALL" | SalaryAdvancePaymentMethod;
  executedOnly?: boolean;
  fromDate?: string;
  toDate?: string;
  search?: string;
  includeCover?: boolean;
};

export function buildSalaryAdvanceBatchPrintUrl(
  params: SalaryAdvanceBatchPrintQueryInput
): string {
  const sp = new URLSearchParams();
  if (params.queue && params.queue !== "ALL") {
    sp.set("queue", params.queue);
  }
  if (params.projectFilter && params.projectFilter !== "ALL") {
    sp.set("project_id", params.projectFilter);
  }
  if (params.createdByFilter && params.createdByFilter !== "ALL") {
    sp.set("created_by_user_id", params.createdByFilter);
  }
  if (params.requestStateFilter && params.requestStateFilter !== "ALL") {
    sp.set("request_state", params.requestStateFilter);
  }
  if (params.evidenceStateFilter && params.evidenceStateFilter !== "ALL") {
    sp.set("evidence_review_state", params.evidenceStateFilter);
  }
  if (params.paymentMethodFilter && params.paymentMethodFilter !== "ALL") {
    sp.set("payment_method", params.paymentMethodFilter);
  }
  if (params.executedOnly) {
    sp.set("executed_only", "1");
  }
  if (params.fromDate && /^\d{4}-\d{2}-\d{2}$/.test(params.fromDate.trim())) {
    sp.set("from_date", params.fromDate.trim());
  }
  if (params.toDate && /^\d{4}-\d{2}-\d{2}$/.test(params.toDate.trim())) {
    sp.set("to_date", params.toDate.trim());
  }
  if (params.search && params.search.trim().length > 0) {
    sp.set("search", params.search.trim());
  }
  if (params.includeCover === false) {
    sp.set("include_cover", "0");
  } else {
    sp.set("include_cover", "1");
  }
  const qs = sp.toString();
  return qs
    ? `/salary-advances/print-batch?${qs}`
    : "/salary-advances/print-batch";
}

function toVietnamIsoDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  if (!year || !month || !day) return null;
  return `${year}-${month}-${day}`;
}

export function filterSalaryAdvanceBatchPrintRows<
  T extends Pick<
    SalaryAdvanceRequestSummary,
    | "request_id"
    | "request_state"
    | "payment_method"
    | "requested_amount_vnd"
    | "created_at"
  >,
>(
  rows: readonly T[],
  filters: {
    executedOnly?: boolean;
    paymentMethodFilter?: "ALL" | SalaryAdvancePaymentMethod;
    fromDate?: string | null;
    toDate?: string | null;
    maxRows?: number;
  }
): {
  items: T[];
  totalMatched: number;
  truncated: boolean;
  totalAmountVnd: string;
} {
  const maxRows = Math.max(
    1,
    Math.floor(filters.maxRows ?? MAX_SALARY_ADVANCE_BATCH_PRINT_ROWS)
  );
  const fromDate =
    filters.fromDate && /^\d{4}-\d{2}-\d{2}$/.test(filters.fromDate.trim())
      ? filters.fromDate.trim()
      : null;
  const toDate =
    filters.toDate && /^\d{4}-\d{2}-\d{2}$/.test(filters.toDate.trim())
      ? filters.toDate.trim()
      : null;

  const matched: T[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.request_id)) continue;
    seen.add(row.request_id);

    if (
      filters.executedOnly &&
      row.request_state !== "APPROVED" &&
      row.request_state !== "HANDLED_EXTERNALLY"
    ) {
      continue;
    }
    if (
      filters.paymentMethodFilter &&
      filters.paymentMethodFilter !== "ALL" &&
      (row.payment_method ?? "CASH") !== filters.paymentMethodFilter
    ) {
      continue;
    }
    if (fromDate || toDate) {
      const vnDate = toVietnamIsoDate(row.created_at);
      if (!vnDate) continue;
      if (fromDate && vnDate < fromDate) continue;
      if (toDate && vnDate > toDate) continue;
    }
    matched.push(row);
  }

  const truncated = matched.length > maxRows;
  const items = truncated ? matched.slice(0, maxRows) : matched;
  let total = BigInt(0);
  for (const item of items) {
    try {
      const cleaned = String(item.requested_amount_vnd ?? "0")
        .trim()
        .replace(/[.,\s_]/g, "");
      if (/^-?\d+$/.test(cleaned)) {
        total += BigInt(cleaned);
      }
    } catch {
      // ignore malformed amount
    }
  }

  return {
    items,
    totalMatched: matched.length,
    truncated,
    totalAmountVnd: total.toString(),
  };
}

export type TransitionDisbursementUiState = {
  /** Whether the popup displays the "Xác nhận đã chi tiền" checkbox & bill/voucher upload section */
  showDisbursementSection: boolean;
  /** Whether checking "Xác nhận đã chi tiền" is required to submit (true on CONFIRM_DISBURSED) */
  requireDisbursedCheckboxToSubmit: boolean;
  /** Whether the Bill CK / Phiếu chi upload button is enabled */
  uploadButtonEnabled: boolean;
  /** Whether the submit button is blocked because the checkbox is not ticked yet */
  submitBlockedByCheckbox: boolean;
  /** Contextual button label for uploading Bill CK / Phiếu chi */
  uploadButtonLabel: string;
  /** Contextual label for the upload area */
  uploadSectionLabel: string;
  /** Helper text explaining the upload state */
  uploadHelperText: string;
  /** Dynamic submit button label */
  submitLabel: string;
};

export function resolveTransitionDisbursementUiState(params: {
  action: SalaryAdvanceTransitionAction;
  paymentMethod: SalaryAdvancePaymentMethod | null | undefined;
  /** True only when the current user is a Disbursing Accountant (`is_disbursing_accountant`). Project Accountants who are NOT Disbursing Accountants must NOT see the inline disburse/upload controls inside APPROVE. */
  canDisburse?: boolean;
  confirmDisbursedChecked: boolean;
  selectedFileCount: number;
  remainingEvidenceSlots: number;
  defaultSubmitLabel: string;
}): TransitionDisbursementUiState {
  const showDisbursementSection =
    params.action === "CONFIRM_DISBURSED" ||
    (params.action === "APPROVE" && params.canDisburse === true);
  const isBankTransfer = params.paymentMethod === "BANK_TRANSFER";
  const uploadSectionLabel = isBankTransfer
    ? "Bill chuyển khoản hoặc Phiếu chi (tùy chọn)"
    : "Phiếu chi hoặc Bill chuyển khoản (tùy chọn)";

  if (!showDisbursementSection) {
    return {
      showDisbursementSection: false,
      requireDisbursedCheckboxToSubmit: false,
      uploadButtonEnabled: false,
      submitBlockedByCheckbox: false,
      uploadButtonLabel: "Tải lên Bill CK / Phiếu chi",
      uploadSectionLabel,
      uploadHelperText: "",
      submitLabel: params.defaultSubmitLabel,
    };
  }

  const requireDisbursedCheckboxToSubmit =
    params.action === "CONFIRM_DISBURSED";
  const submitBlockedByCheckbox =
    requireDisbursedCheckboxToSubmit && !params.confirmDisbursedChecked;
  const hasRemainingSlots =
    params.remainingEvidenceSlots - params.selectedFileCount > 0;
  const uploadButtonEnabled =
    params.confirmDisbursedChecked && hasRemainingSlots;

  const uploadButtonLabel =
    params.selectedFileCount > 0
      ? "Chọn thêm ảnh Bill CK / Phiếu chi"
      : isBankTransfer
        ? "Tải lên Bill CK / Phiếu chi"
        : "Tải lên Phiếu chi / Bill CK";

  const uploadHelperText = !params.confirmDisbursedChecked
    ? "Tick «Xác nhận đã chi tiền» ở trên để bật nút tải lên Bill chuyển khoản hoặc Phiếu chi."
    : !hasRemainingSlots
      ? `Đã đạt giới hạn tối đa ${SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS} ảnh chứng từ cho đợt hiện tại.`
      : `Có thể chọn nhiều ảnh Bill CK / Phiếu chi cùng lúc (tối đa ${SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS} ảnh, JPEG/PNG ≤ 10 MB · tùy chọn).`;

  let submitLabel = params.defaultSubmitLabel;
  if (params.action === "APPROVE") {
    if (params.confirmDisbursedChecked) {
      submitLabel =
        params.selectedFileCount > 0
          ? "Chấp thuận, Xác nhận chi & Tải chứng từ"
          : "Chấp thuận & Xác nhận đã chi tiền";
    }
  } else if (params.action === "CONFIRM_DISBURSED") {
    submitLabel =
      params.selectedFileCount > 0
        ? "Xác nhận đã chi & Tải chứng từ"
        : params.defaultSubmitLabel;
  }

  return {
    showDisbursementSection: true,
    requireDisbursedCheckboxToSubmit,
    uploadButtonEnabled,
    uploadButtonLabel,
    submitBlockedByCheckbox,
    uploadSectionLabel,
    uploadHelperText,
    submitLabel,
  };
}

export type SalaryAdvanceSingleDisbursementBill = {
  evidenceVersion: number;
  previewUrl: string;
  uploadedByDisplayName: string;
  uploadedAt: string;
  captionNote: string | null;
  evidenceKind: SalaryAdvanceEvidenceKind;
  actorRole: string;
};

/**
 * Extracts ONLY payment bills / cash vouchers uploaded by the Disbursing Accountant
 * (`PROJECT_ACCOUNTANT` / `ADMIN_BOD` — Step: KT chi tiền → QLDA/NLĐ), strictly
 * separated from QLDA handover photos (`PROJECT_MANAGER` — Step: QLDA giao/chuyển → NLĐ).
 */
export function extractSingleDisbursementAccountantBills(
  detail: Pick<SalaryAdvanceRequestDetail, "request" | "events"> | null | undefined
): SalaryAdvanceSingleDisbursementBill[] {
  if (!detail) return [];
  const requestId = detail.request.request_id;
  const items: SalaryAdvanceSingleDisbursementBill[] = [];

  for (const ev of detail.events) {
    if (
      ev.event_type !== "EVIDENCE_UPLOADED" ||
      typeof ev.evidence_version !== "number" ||
      ev.evidence_version < 1
    ) {
      continue;
    }
    const isAccountantUpload =
      ev.actor_role === "PROJECT_ACCOUNTANT" || ev.actor_role === "ADMIN_BOD";
    if (!isAccountantUpload) {
      continue;
    }
    items.push({
      evidenceVersion: ev.evidence_version,
      previewUrl: `/api/salary-advance/requests/${encodeURIComponent(requestId)}/evidence/${ev.evidence_version}/preview`,
      uploadedByDisplayName: resolveSalaryAdvanceActorDisplayName(
        ev.actor_display_name
      ),
      uploadedAt: ev.created_at,
      captionNote: ev.message_text ?? null,
      evidenceKind:
        ev.evidence_kind === "BANK_TRANSFER_RECEIPT"
          ? "BANK_TRANSFER_RECEIPT"
          : "CASH_HANDOVER_PHOTO",
      actorRole: ev.actor_role,
    });
  }

  return items.sort((a, b) => b.evidenceVersion - a.evidenceVersion);
}

/**
 * Extracts ONLY worker handover / payout evidence uploaded by QLDA (`PROJECT_MANAGER` —
 * Step: QLDA giao/chuyển tiền → NLĐ), strictly separated from Disbursing Accountant bills.
 * Ordered oldest-to-newest so UI can label them naturally (`Ảnh 1`, `Ảnh 2`, ...).
 */
export function extractQldaHandoverEvidenceItems(
  detail: Pick<SalaryAdvanceRequestDetail, "request" | "events"> | null | undefined
): SalaryAdvanceSingleDisbursementBill[] {
  if (!detail) return [];
  const requestId = detail.request.request_id;
  const items: SalaryAdvanceSingleDisbursementBill[] = [];

  for (const ev of detail.events) {
    if (
      ev.event_type !== "EVIDENCE_UPLOADED" ||
      typeof ev.evidence_version !== "number" ||
      ev.evidence_version < 1
    ) {
      continue;
    }
    if (ev.actor_role !== "PROJECT_MANAGER") {
      continue;
    }
    items.push({
      evidenceVersion: ev.evidence_version,
      previewUrl: `/api/salary-advance/requests/${encodeURIComponent(requestId)}/evidence/${ev.evidence_version}/preview`,
      uploadedByDisplayName: resolveSalaryAdvanceActorDisplayName(
        ev.actor_display_name
      ),
      uploadedAt: ev.created_at,
      captionNote: ev.message_text ?? null,
      evidenceKind:
        ev.evidence_kind === "BANK_TRANSFER_RECEIPT"
          ? "BANK_TRANSFER_RECEIPT"
          : "CASH_HANDOVER_PHOTO",
      actorRole: ev.actor_role,
    });
  }

  return items.sort((a, b) => a.evidenceVersion - b.evidenceVersion);
}

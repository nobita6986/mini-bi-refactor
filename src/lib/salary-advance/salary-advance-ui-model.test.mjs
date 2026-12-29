import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MAX_SALARY_ADVANCE_BATCH_PRINT_ROWS,
  SALARY_ADVANCE_LIST_PAGE_SIZE,
  SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS,
  SALARY_ADVANCE_MISSING_PORTRAIT_WARNING,
  SALARY_ADVANCE_NON_ACCOUNTING_NOTICE,
  buildCompactPageNumbers,
  buildEvidencePhotoPreviewUrl,
  buildSalaryAdvanceBatchPrintUrl,
  buildSalaryAdvanceDecisionGuide,
  buildSalaryAdvanceExportUrl,
  buildSalaryAdvanceHistoryEvidencePreviewUrl,
  buildSalaryAdvancePrintVoucherUrl,
  buildSalaryAdvanceWorkerBankQrPreviewUrl,
  buildSalaryAdvanceWorkerHistoryUrl,
  buildWorkerPortraitPreviewUrl,
  canAccessSalaryAdvanceContext,
  countActionableRequestsForTab,
  countCurrentCycleEvidencePhotos,
  countOpenRequestsForPmTab,
  createLatestRequestTracker,
  decideSalaryAdvancePageAccess,
  describeWorkerBankTransferEligibility,
  describeWorkerEligibility,
  evaluateEvidenceComparisonPanel,
  evaluateRequestAttentionForTab,
  extractQldaHandoverEvidenceItems,
  extractSingleDisbursementAccountantBills,
  fetchSalaryAdvanceRequestListPage,
  fetchSalaryAdvanceWorkerHistoryPage,
  filterAndPaginateSalaryAdvanceRequests,
  filterSalaryAdvanceBatchPrintRows,
  filterSelectableProjectWorkers,
  formatFileSizeBytes,
  formatSalaryAdvanceBorrowedIdBadge,
  formatSalaryAdvanceBorrowedIdReminder,
  formatSalaryAdvanceVoucherCode,
  formatTabBadgeDisplayText,
  formatVietnamDateLineVi,
  formatVndAmount,
  formatVndAmountInWordsVi,
  formatWorkDateVi,
  formatWorkerRecruiterLabel,
  getEvidenceKindLabel,
  getEvidenceReviewStateMeta,
  getPaymentMethodMeta,
  getRequestStateMeta,
  getSalaryAdvanceActorRoleLabel,
  getSalaryAdvanceEventTone,
  getSalaryAdvanceEventTypeLabel,
  isProjectWorkerHiddenFromPicker,
  isRequestOpenInStateMachine,
  isSalaryAdvanceConflictError,
  isSalaryAdvanceRequestCompleted,
  shouldAutoHideCompletedRequests,
  newSalaryAdvanceIdempotencyKey,
  normalizePositiveVndInput,
  parseSalaryAdvanceRequestListPayload,
  parseSalaryAdvanceWorkerHistoryPayload,
  reconcileSelectedRequestIdFromList,
  reconcileSelectedWorkerEntryId,
  resolveActiveRequestDetail,
  resolveAvailableRequestActions,
  resolveSalaryAdvanceActorDisplayName,
  resolveSalaryAdvanceQueueRoleMode,
  resolveTransitionDisbursementUiState,
  resolveSalaryAdvanceVoucherAccountantName,
  resolveScopedMutationFailureOutcome,
  resolveVisibleSalaryAdvanceTabs,
  salaryAdvanceErrorMessage,
  sanitizeWorker30dSummary,
  sortEventsChronologically,
  updateTabBadgeCappedForTab,
  updateTabBadgeCountsForTab,
  uploadSalaryAdvanceEvidence,
  uploadSalaryAdvanceEvidenceBatch,
  validateCreateSalaryAdvanceDraft,
  validateEvidenceFilePreflight,
  validateEvidenceFilesPreflight,
  validateEvidenceReviewInput,
  validateMessageInput,
  validateTransitionActionInput,
} from "./salary-advance-ui-model.ts";

function makeAllowedActions(overrides = {}) {
  return {
    can_post_message: false,
    can_provide_info: false,
    can_withdraw: false,
    can_upload_evidence: false,
    can_request_info: false,
    can_approve: false,
    can_reject: false,
    can_mark_handled_externally: false,
    can_review_evidence: false,
    ...overrides,
  };
}

function makeRequestSummary(overrides = {}) {
  return {
    request_id: "11111111-1111-4111-8111-111111111111",
    project_id: "22222222-2222-4222-8222-222222222222",
    project_display_name: "Dự án Luxshare Bắc Giang",
    worker_entry_id: "33333333-3333-4333-8333-333333333333",
    worker_employee_code: "NV001",
    worker_display_name: "Nguyễn Văn An",
    requested_amount_vnd: 2500000,
    initial_content: "Ứng lương đợt 1 sau 12 ngày công",
    request_state: "OPEN",
    evidence_review_state: "NOT_UPLOADED",
    version: 3,
    created_by_user_id: "44444444-4444-4444-8444-444444444444",
    created_by_display_name: "Trần QLDA",
    project_accountant_user_id: "55555555-5555-4555-8555-555555555555",
    project_accountant_display_name: "Lê Kế Toán",
    created_at: "2026-10-29T08:00:00.000Z",
    updated_at: "2026-10-29T08:30:00.000Z",
    last_activity_at: "2026-10-29T08:30:00.000Z",
    decided_by_user_id: null,
    decided_by_display_name: null,
    decided_at: null,
    decision_reason: null,
    withdrawn_by_user_id: null,
    withdrawn_by_display_name: null,
    withdrawn_at: null,
    handled_externally_by_user_id: null,
    handled_externally_by_display_name: null,
    handled_externally_at: null,
    handled_externally_note: null,
    latest_message_preview: "Ứng lương đợt 1 sau 12 ngày công",
    current_evidence: null,
    worker_portrait: {
      document_id: "66666666-6666-4666-8666-666666666666",
      version: 2,
      mime_type: "image/jpeg",
      size_bytes: 120000,
      updated_at: "2026-10-20T09:00:00.000Z",
    },
    allowed_actions: makeAllowedActions(),
    ...overrides,
  };
}

test("decideSalaryAdvancePageAccess enforces feature flag, session state, and access denied", () => {
  assert.equal(
    decideSalaryAdvancePageAccess({
      enabledFlag: undefined,
      actor: { ok: true, actor: { app_user_id: "u1", auth_subject: "s1", capabilities: [], scopes: [] } },
    }),
    "NOT_FOUND"
  );
  assert.equal(
    decideSalaryAdvancePageAccess({
      enabledFlag: "false",
      actor: { ok: true, actor: { app_user_id: "u1", auth_subject: "s1", capabilities: [], scopes: [] } },
    }),
    "NOT_FOUND"
  );
  assert.equal(
    decideSalaryAdvancePageAccess({
      enabledFlag: "true",
      actor: { ok: false, reason: "UNAUTHENTICATED" },
    }),
    "REDIRECT_LOGIN"
  );
  assert.equal(
    decideSalaryAdvancePageAccess({
      enabledFlag: "true",
      actor: { ok: false, reason: "ACTOR_DISABLED" },
    }),
    "ACCOUNT_UNAVAILABLE"
  );
  assert.equal(
    decideSalaryAdvancePageAccess({
      enabledFlag: "true",
      actor: null,
    }),
    "TEMPORARY_UNAVAILABLE"
  );
  assert.equal(
    decideSalaryAdvancePageAccess({
      enabledFlag: "true",
      actor: { ok: true, actor: { app_user_id: "u1", auth_subject: "s1", capabilities: [], scopes: [] } },
      contextErrorCode: "SALARY_ADVANCE_ACCESS_DENIED",
    }),
    "ACCESS_DENIED"
  );
  assert.equal(
    decideSalaryAdvancePageAccess({
      enabledFlag: "true",
      actor: { ok: true, actor: { app_user_id: "u1", auth_subject: "s1", capabilities: [], scopes: [] } },
      canAccess: false,
    }),
    "ACCESS_DENIED"
  );
  assert.equal(
    decideSalaryAdvancePageAccess({
      enabledFlag: "true",
      actor: { ok: true, actor: { app_user_id: "u1", auth_subject: "s1", capabilities: [], scopes: [] } },
      canAccess: null,
    }),
    "TEMPORARY_UNAVAILABLE"
  );
  assert.equal(
    decideSalaryAdvancePageAccess({
      enabledFlag: "true",
      actor: { ok: true, actor: { app_user_id: "u1", auth_subject: "s1", capabilities: [], scopes: [] } },
      contextErrorCode: "SALARY_ADVANCE_UNAVAILABLE",
    }),
    "TEMPORARY_UNAVAILABLE"
  );
  assert.equal(
    decideSalaryAdvancePageAccess({
      enabledFlag: "true",
      actor: { ok: true, actor: { app_user_id: "u1", auth_subject: "s1", capabilities: [], scopes: [] } },
    }),
    "TEMPORARY_UNAVAILABLE"
  );
  assert.equal(
    decideSalaryAdvancePageAccess({
      enabledFlag: "true",
      actor: { ok: true, actor: { app_user_id: "u1", auth_subject: "s1", capabilities: [], scopes: [] } },
      canAccess: true,
    }),
    "ALLOW"
  );
});

test("resolveVisibleSalaryAdvanceTabs and canAccessSalaryAdvanceContext project PM, Accountant, and Supervisory tabs strictly from server context", () => {
  assert.equal(canAccessSalaryAdvanceContext(null), false);
  assert.equal(
    canAccessSalaryAdvanceContext({
      is_project_manager: false,
      is_project_accountant: false,
      is_supervisory_viewer: false,
    }),
    false
  );

  const pmOnlyTabs = resolveVisibleSalaryAdvanceTabs(
    {
      is_project_manager: true,
      is_project_accountant: false,
      is_supervisory_viewer: false,
    },
    { pm: 4 }
  );
  assert.equal(pmOnlyTabs.length, 1);
  assert.equal(pmOnlyTabs[0].id, "pm");
  assert.equal(pmOnlyTabs[0].label, "Yêu cầu tôi tạo");
  assert.equal(pmOnlyTabs[0].queue, "PM");
  assert.equal(pmOnlyTabs[0].badgeCount, 4);

  const accountantOnlyTabs = resolveVisibleSalaryAdvanceTabs(
    {
      is_project_manager: false,
      is_project_accountant: true,
      is_supervisory_viewer: false,
    },
    { accountant: 2 }
  );
  assert.equal(accountantOnlyTabs.length, 1);
  assert.equal(accountantOnlyTabs[0].id, "accountant");
  assert.equal(accountantOnlyTabs[0].label, "Cần xử lý");
  assert.equal(accountantOnlyTabs[0].queue, "ACCOUNTANT");
  assert.equal(accountantOnlyTabs[0].badgeCount, 2);

  const dualRoleAndSupervisory = resolveVisibleSalaryAdvanceTabs({
    is_project_manager: true,
    is_project_accountant: true,
    is_supervisory_viewer: true,
  });
  assert.deepEqual(
    dualRoleAndSupervisory.map((t) => t.id),
    ["pm", "accountant", "supervisory"]
  );
});

test("resolveAvailableRequestActions never enables actions outside server allowed_actions", () => {
  const none = resolveAvailableRequestActions(null);
  assert.equal(none.hasAnyMutation, false);
  assert.equal(none.canApprove, false);
  assert.equal(none.canWithdraw, false);
  assert.equal(none.canReviewEvidence, false);

  const pmActions = resolveAvailableRequestActions(
    makeAllowedActions({
      can_post_message: true,
      can_provide_info: true,
      can_withdraw: true,
    })
  );
  assert.equal(pmActions.canPostMessage, true);
  assert.equal(pmActions.canProvideInfo, true);
  assert.equal(pmActions.canWithdraw, true);
  assert.equal(pmActions.canApprove, false);
  assert.equal(pmActions.canReject, false);
  assert.equal(pmActions.hasAnyPmMutation, true);
  assert.equal(pmActions.hasAnyAccountantDecision, false);
  assert.equal(pmActions.hasAnyMutation, true);

  const accountantActions = resolveAvailableRequestActions(
    makeAllowedActions({
      can_approve: true,
      can_reject: true,
      can_request_info: true,
      can_mark_handled_externally: true,
    })
  );
  assert.equal(accountantActions.canApprove, true);
  assert.equal(accountantActions.canReject, true);
  assert.equal(accountantActions.canRequestInfo, true);
  assert.equal(accountantActions.canMarkHandledExternally, true);
  assert.equal(accountantActions.canWithdraw, false);
  assert.equal(accountantActions.hasAnyAccountantDecision, true);
});

test("evaluateRequestAttentionForTab and countActionableRequestsForTab count open non-terminal requests for PM badge and actionable items for Accountant badge", () => {
  const pmOpen = makeRequestSummary({
    request_state: "OPEN",
    allowed_actions: makeAllowedActions({ can_withdraw: true }),
  });
  const pmNeedsInfo = makeRequestSummary({
    request_state: "NEEDS_INFO",
    allowed_actions: makeAllowedActions({ can_provide_info: true }),
  });
  const pmRetake = makeRequestSummary({
    request_state: "APPROVED",
    evidence_review_state: "RETAKE_REQUIRED",
    allowed_actions: makeAllowedActions({ can_upload_evidence: true }),
  });
  const pmWaitingUpload = makeRequestSummary({
    request_state: "APPROVED",
    evidence_review_state: "NOT_UPLOADED",
    allowed_actions: makeAllowedActions({ can_upload_evidence: true }),
  });
  const pmClosed = makeRequestSummary({
    request_state: "REJECTED",
    allowed_actions: makeAllowedActions(),
  });
  const pmWithdrawn = makeRequestSummary({
    request_state: "WITHDRAWN",
    allowed_actions: makeAllowedActions(),
  });
  const pmHandledExternally = makeRequestSummary({
    request_state: "HANDLED_EXTERNALLY",
    allowed_actions: makeAllowedActions(),
  });

  // Row-level attention indicators for PM remain intact
  assert.equal(evaluateRequestAttentionForTab(pmNeedsInfo, "pm").needsAttention, true);
  assert.equal(evaluateRequestAttentionForTab(pmRetake, "pm").needsAttention, true);
  assert.equal(evaluateRequestAttentionForTab(pmWaitingUpload, "pm").needsAttention, true);
  assert.equal(evaluateRequestAttentionForTab(pmClosed, "pm").needsAttention, false);

  // State machine open check: OPEN and NEEDS_INFO are non-terminal; APPROVED, REJECTED, WITHDRAWN, HANDLED_EXTERNALLY are terminal
  assert.equal(isRequestOpenInStateMachine(pmOpen), true);
  assert.equal(isRequestOpenInStateMachine(pmNeedsInfo), true);
  assert.equal(isRequestOpenInStateMachine(pmRetake), false);
  assert.equal(isRequestOpenInStateMachine(pmWaitingUpload), false);
  assert.equal(isRequestOpenInStateMachine(pmClosed), false);
  assert.equal(isRequestOpenInStateMachine(pmWithdrawn), false);
  assert.equal(isRequestOpenInStateMachine(pmHandledExternally), false);

  // PM tab badge ("Yêu cầu tôi tạo") counts open non-terminal requests (OPEN + NEEDS_INFO) and excludes terminal states
  assert.equal(
    countOpenRequestsForPmTab([
      pmOpen,
      pmNeedsInfo,
      pmRetake,
      pmWaitingUpload,
      pmClosed,
      pmWithdrawn,
      pmHandledExternally,
    ]),
    2
  );
  assert.equal(
    countActionableRequestsForTab(
      [
        pmOpen,
        pmNeedsInfo,
        pmRetake,
        pmWaitingUpload,
        pmClosed,
        pmWithdrawn,
        pmHandledExternally,
      ],
      "pm"
    ),
    2
  );

  // Accountant tab badge ("Cần xử lý") continues to count actionable requests for the accountant
  const accOpen = makeRequestSummary({
    request_state: "OPEN",
    allowed_actions: makeAllowedActions({ can_approve: true, can_reject: true }),
  });
  const accPendingReview = makeRequestSummary({
    request_state: "APPROVED",
    evidence_review_state: "PENDING_REVIEW",
    allowed_actions: makeAllowedActions({ can_review_evidence: true }),
  });
  assert.equal(
    countActionableRequestsForTab([accOpen, accPendingReview, pmClosed], "accountant"),
    2
  );
});

test("evaluateEvidenceComparisonPanel builds private preview URLs, locks REVIEWED when worker portrait is missing, and preserves RETAKE_REQUIRED", () => {
  const currentEvidence = {
    evidence_version: 2,
    mime_type: "image/jpeg",
    size_bytes: 256000,
    checksum_sha256: "b".repeat(64),
    uploaded_by_user_id: "44444444-4444-4444-8444-444444444444",
    uploaded_by_display_name: "Trần QLDA",
    uploaded_at: "2026-10-29T09:00:00.000Z",
    reviewed_by_user_id: null,
    reviewed_by_display_name: null,
    reviewed_at: null,
    review_note: null,
    reviewed_worker_portrait_document_id: null,
    reviewed_worker_portrait_version: null,
  };

  const versionItem2 = {
    evidence_version: 2,
    event_id: "77777777-7777-4777-8777-777777777777",
    mime_type: "image/jpeg",
    size_bytes: 256000,
    checksum_sha256: "b".repeat(64),
    caption_note: "Đã nhận đủ 2.500.000đ tại văn phòng dự án",
    uploaded_by_user_id: "44444444-4444-4444-8444-444444444444",
    uploaded_by_display_name: "Trần QLDA",
    uploaded_at: "2026-10-29T09:00:00.000Z",
  };

  const versionItem1 = {
    ...versionItem2,
    event_id: "88888888-8888-4888-8888-888888888888",
    evidence_version: 1,
  };

  const detailWithPortrait = {
    request: makeRequestSummary({
      request_state: "APPROVED",
      evidence_review_state: "PENDING_REVIEW",
      current_evidence: currentEvidence,
      allowed_actions: makeAllowedActions({ can_review_evidence: true }),
    }),
    events: [],
    evidence_versions: [versionItem2, versionItem1],
  };

  const modelOk = evaluateEvidenceComparisonPanel(detailWithPortrait, 2);
  assert.equal(modelOk.hasWorkerPortrait, true);
  assert.equal(modelOk.missingPortraitWarning, null);
  assert.equal(modelOk.canConfirmReviewed, true);
  assert.equal(modelOk.canRequestRetake, true);
  assert.equal(modelOk.confirmReviewedLockReason, null);
  assert.equal(
    modelOk.workerPortrait?.previewUrl,
    buildWorkerPortraitPreviewUrl(
      detailWithPortrait.request.request_id,
      "66666666-6666-4666-8666-666666666666"
    )
  );
  assert.equal(
    modelOk.selectedEvidence?.previewUrl,
    buildEvidencePhotoPreviewUrl(detailWithPortrait.request.request_id, 2)
  );
  assert.equal(
    modelOk.selectedEvidence?.previewUrl.includes("?"),
    false,
    "evidence preview endpoint rejects query params via parseNoQueryParams"
  );

  // Viewing historical evidence version (#1) locks both review buttons
  const modelHistory = evaluateEvidenceComparisonPanel(detailWithPortrait, 1);
  assert.equal(modelHistory.selectedEvidence?.evidenceVersion, 1);
  assert.equal(modelHistory.canConfirmReviewed, false);
  assert.equal(modelHistory.canRequestRetake, false);
  assert.ok(modelHistory.confirmReviewedLockReason);

  // Missing worker portrait: warns user, locks REVIEWED, but keeps request/evidence intact and allows RETAKE_REQUIRED
  const detailMissingPortrait = {
    ...detailWithPortrait,
    request: {
      ...detailWithPortrait.request,
      worker_portrait: null,
    },
  };
  const modelMissingPortrait = evaluateEvidenceComparisonPanel(
    detailMissingPortrait,
    2
  );
  assert.equal(modelMissingPortrait.hasWorkerPortrait, false);
  assert.equal(modelMissingPortrait.workerPortrait, null);
  assert.equal(
    modelMissingPortrait.missingPortraitWarning,
    SALARY_ADVANCE_MISSING_PORTRAIT_WARNING
  );
  assert.equal(modelMissingPortrait.hasEvidencePhoto, true);
  assert.equal(modelMissingPortrait.selectedEvidence?.evidenceVersion, 2);
  assert.equal(
    modelMissingPortrait.canConfirmReviewed,
    false,
    "REVIEWED must be locked when worker portrait is missing"
  );
  assert.equal(
    modelMissingPortrait.canRequestRetake,
    true,
    "RETAKE_REQUIRED remains available even when worker portrait is missing"
  );
  assert.ok(modelMissingPortrait.confirmReviewedLockReason);
});

test("VND formatting, create request validation, transition input validation, and review input validation enforce WP1 rules", () => {
  assert.equal(normalizePositiveVndInput("2500000"), 2500000);
  assert.equal(normalizePositiveVndInput("2.500.000"), 2500000);
  assert.equal(normalizePositiveVndInput("2,500,000"), 2500000);
  assert.equal(normalizePositiveVndInput("0"), null);
  assert.equal(normalizePositiveVndInput("-500000"), null);
  assert.equal(normalizePositiveVndInput("abc"), null);
  assert.match(formatVndAmount(2500000), /2[.,]500[.,]000\s*₫/);
  assert.equal(formatFileSizeBytes(1536), "1.5 KB");

  // Project without active accountant is blocked client-side with clear guidance
  const unassignedResult = validateCreateSalaryAdvanceDraft({
    projectId: "22222222-2222-4222-8222-222222222222",
    hasActiveAccountant: false,
    workerEntryId: "33333333-3333-4333-8333-333333333333",
    requestedAmountRaw: "2000000",
    initialContent: "Ứng lương đợt 1",
  });
  assert.equal(unassignedResult.ok, false);

  const validCreate = validateCreateSalaryAdvanceDraft({
    projectId: "22222222-2222-4222-8222-222222222222",
    hasActiveAccountant: true,
    workerEntryId: "33333333-3333-4333-8333-333333333333",
    requestedAmountRaw: "2.000.000",
    initialContent: "Ứng lương đợt 1",
  });
  assert.equal(validCreate.ok, true);
  if (validCreate.ok) {
    assert.equal(validCreate.payload.requested_amount_vnd, "2000000");
  }

  // Blank initialContent is allowed when creating a salary advance
  const validBlankContentCreate = validateCreateSalaryAdvanceDraft({
    projectId: "22222222-2222-4222-8222-222222222222",
    hasActiveAccountant: true,
    workerEntryId: "33333333-3333-4333-8333-333333333333",
    requestedAmountRaw: "2.000.000",
    initialContent: "   ",
  });
  assert.equal(validBlankContentCreate.ok, true);
  if (validBlankContentCreate.ok) {
    assert.equal(validBlankContentCreate.payload.initial_content, "");
  }

  // Transition validation: notes/reasons are optional across all actions
  assert.equal(
    validateTransitionActionInput({ action: "REJECT", messageText: "   " }).ok,
    true,
    "REJECT allows optional reason"
  );
  assert.equal(
    validateTransitionActionInput({
      action: "REJECT",
      messageText: "Vượt định mức công hiện tại",
    }).ok,
    true
  );
  assert.equal(
    validateTransitionActionInput({
      action: "REQUEST_INFO",
      messageText: "",
    }).ok,
    true
  );
  assert.equal(
    validateTransitionActionInput({
      action: "PROVIDE_INFO",
      messageText: "",
    }).ok,
    true
  );
  assert.equal(
    validateTransitionActionInput({
      action: "APPROVE",
      messageText: "",
    }).ok,
    true
  );

  // Message validation
  assert.equal(validateMessageInput("   ").ok, false);
  assert.equal(validateMessageInput("Đã xác nhận bảng công").ok, true);

  // Evidence review validation blocks REVIEWED when workerPortrait is null
  assert.equal(
    validateEvidenceReviewInput({
      decision: "REVIEWED",
      note: "",
      workerPortrait: null,
    }).ok,
    false
  );
  const validReview = validateEvidenceReviewInput({
    decision: "REVIEWED",
    note: "Ảnh khớp khuôn mặt hồ sơ",
    workerPortrait: {
      documentId: "66666666-6666-4666-8666-666666666666",
      version: 2,
    },
  });
  assert.equal(validReview.ok, true);
  if (validReview.ok) {
    assert.equal(
      validReview.expectedWorkerPortraitDocumentId,
      "66666666-6666-4666-8666-666666666666"
    );
    assert.equal(validReview.expectedWorkerPortraitVersion, 2);
  }
});

test("uploadSalaryAdvanceEvidence executes 3-step reserve -> PUT -> finalize flow and propagates OCC 409 conflicts", async () => {
  const calls = [];
  const fakeDetailResponse = {
    idempotent_replay: false,
    request: makeRequestSummary({
      request_state: "APPROVED",
      evidence_review_state: "PENDING_REVIEW",
      version: 4,
    }),
    events: [],
    evidence_versions: [],
  };

  const mockFetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/evidence/reserve")) {
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            idempotent_replay: false,
            upload_id: "99999999-9999-4999-8999-999999999999",
            request_id: "11111111-1111-4111-8111-111111111111",
            expected_version: 3,
            mime_type: "image/jpeg",
            size_bytes: 1024,
            checksum_sha256: "a".repeat(64),
            expires_at: "2026-10-29T10:00:00.000Z",
            upload: {
              method: "PUT",
              url: "https://r2-presigned.example.test/put-object",
              expires_at: "2026-10-29T10:00:00.000Z",
              headers: { "Content-Type": "image/jpeg" },
            },
          },
        }),
        { status: 201 }
      );
    }
    if (String(url) === "https://r2-presigned.example.test/put-object") {
      return new Response(null, { status: 200 });
    }
    if (String(url).endsWith("/finalize")) {
      return new Response(
        JSON.stringify({
          ok: true,
          data: fakeDetailResponse,
        }),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const fileBlob = new Blob([new Uint8Array(1024)], { type: "image/jpeg" });
  const result = await uploadSalaryAdvanceEvidence({
    requestId: "11111111-1111-4111-8111-111111111111",
    expectedVersion: 3,
    file: fileBlob,
    captionNote: "Ảnh NLĐ ký nhận tiền mặt",
    reserveIdempotencyKey: "sa-ev-res-fixed-12345",
    finalizeIdempotencyKey: "sa-ev-fin-fixed-12345",
    fetchImpl: mockFetch,
    computeSha256Hex: async () => "a".repeat(64),
  });

  assert.equal(result.ok, true);
  assert.equal(calls.length, 3);
  assert.match(calls[0].url, /\/evidence\/reserve$/);
  assert.equal(calls[1].url, "https://r2-presigned.example.test/put-object");
  assert.match(calls[2].url, /\/evidence\/99999999-9999-4999-8999-999999999999\/finalize$/);

  // Verify preflight rejects unsupported MIME types
  const badMime = validateEvidenceFilePreflight({
    type: "application/pdf",
    size: 1024,
  });
  assert.equal(badMime.ok, false);

  // Verify conflict classification and Vietnamese error messages
  assert.equal(
    isSalaryAdvanceConflictError(409, "SALARY_ADVANCE_VERSION_CONFLICT"),
    true
  );
  assert.equal(
    isSalaryAdvanceConflictError(
      409,
      "SALARY_ADVANCE_WORKER_PORTRAIT_VERSION_CONFLICT"
    ),
    true
  );
  assert.equal(
    isSalaryAdvanceConflictError(400, "SALARY_ADVANCE_AMOUNT_INVALID"),
    false
  );
  assert.match(
    salaryAdvanceErrorMessage("SALARY_ADVANCE_PROJECT_ACCOUNTANT_UNASSIGNED"),
    /Kế toán dự án/
  );
  assert.ok(SALARY_ADVANCE_NON_ACCOUNTING_NOTICE.length > 20);
  assert.ok(newSalaryAdvanceIdempotencyKey("sa-test").length >= 8);
});

test("sortEventsChronologically and metadata helpers cover all states and events", () => {
  const events = [
    { event_seq: 3, event_id: "e3", event_type: "REQUEST_APPROVED" },
    { event_seq: 1, event_id: "e1", event_type: "REQUEST_CREATED" },
    { event_seq: 2, event_id: "e2", event_type: "MESSAGE_POSTED" },
  ];
  const sorted = sortEventsChronologically(events);
  assert.deepEqual(
    sorted.map((e) => e.event_seq),
    [1, 2, 3]
  );

  assert.equal(getRequestStateMeta("APPROVED").tone, "success");
  assert.equal(getEvidenceReviewStateMeta("RETAKE_REQUIRED").tone, "danger");
  assert.equal(
    getSalaryAdvanceEventTypeLabel("EVIDENCE_REVIEWED"),
    "Xác nhận đã đối chiếu ảnh nhận tiền"
  );
  assert.equal(getSalaryAdvanceEventTone("EVIDENCE_REVIEWED"), "success");
  assert.equal(
    getSalaryAdvanceActorRoleLabel("PROJECT_ACCOUNTANT"),
    "Kế toán dự án"
  );
});

test("out-of-order worker search responses are aborted/ignored and worker selection never auto-picks the first worker", async () => {
  const tracker = createLatestRequestTracker();

  const workerAn = {
    worker_entry_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    employee_code: "NV001",
    display_name: "Nguyễn Văn An",
  };
  const workerBinh1 = {
    worker_entry_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
    employee_code: "NV002",
    display_name: "Trần Văn Bình",
  };
  const workerBinh2 = {
    worker_entry_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2",
    employee_code: "NV003",
    display_name: "Lê Thị Bình",
  };

  let stateWorkers = [];
  let selectedWorkerEntryId = "";

  // Simulate two overlapping loadProjectWorkers calls where search #2 ("Bình") resolves BEFORE search #1 ("An")
  const req1 = tracker.begin();
  assert.equal(req1.isCurrent(), true);
  assert.equal(req1.signal.aborted, false);

  const req2 = tracker.begin();
  assert.equal(
    req1.signal.aborted,
    true,
    "Starting search #2 must abort search #1 signal immediately"
  );
  assert.equal(req1.isCurrent(), false);
  assert.equal(req2.isCurrent(), true);

  // Search #2 arrives first
  if (req2.isCurrent()) {
    const nextWorkers = [workerBinh1, workerBinh2];
    stateWorkers = nextWorkers;
    selectedWorkerEntryId = reconcileSelectedWorkerEntryId(
      selectedWorkerEntryId,
      nextWorkers
    );
  }

  assert.deepEqual(stateWorkers, [workerBinh1, workerBinh2]);
  assert.equal(
    selectedWorkerEntryId,
    "",
    "Must NOT auto-select nextWorkers[0] when user has not explicitly chosen a worker"
  );

  // User explicitly chooses workerBinh2
  selectedWorkerEntryId = workerBinh2.worker_entry_id;

  // Stale search #1 ("An") arrives late after search #2 and after user selection
  if (req1.isCurrent()) {
    const staleWorkers = [workerAn];
    stateWorkers = staleWorkers;
    selectedWorkerEntryId = reconcileSelectedWorkerEntryId(
      selectedWorkerEntryId,
      staleWorkers
    );
  }

  assert.deepEqual(
    stateWorkers,
    [workerBinh1, workerBinh2],
    "Late response from search #1 must not overwrite newer worker list"
  );
  assert.equal(
    selectedWorkerEntryId,
    workerBinh2.worker_entry_id,
    "Late response from search #1 must not overwrite user's selected worker"
  );

  // If a subsequent search #3 returns a list still containing workerBinh2, selection is preserved
  const req3 = tracker.begin();
  if (req3.isCurrent()) {
    selectedWorkerEntryId = reconcileSelectedWorkerEntryId(
      selectedWorkerEntryId,
      [workerBinh2]
    );
  }
  assert.equal(selectedWorkerEntryId, workerBinh2.worker_entry_id);

  // If a subsequent search #4 returns a list NOT containing workerBinh2, selection resets to "" (never auto-selects workerAn)
  const req4 = tracker.begin();
  if (req4.isCurrent()) {
    selectedWorkerEntryId = reconcileSelectedWorkerEntryId(
      selectedWorkerEntryId,
      [workerAn]
    );
  }
  assert.equal(
    selectedWorkerEntryId,
    "",
    "When previously selected worker is not in new search results, selection must reset to empty string instead of auto-picking first row"
  );
});

test("out-of-order request list and detail responses are ignored and switching selectedRequestId immediately hides stale detail", async () => {
  const listTracker = createLatestRequestTracker();
  const detailTracker = createLatestRequestTracker();

  const reqSummary1 = makeRequestSummary({
    request_id: "11111111-1111-4111-8111-111111111111",
    worker_display_name: "Nguyễn Văn An",
    version: 1,
    allowed_actions: makeAllowedActions({ can_approve: true }),
  });
  const reqSummary2 = makeRequestSummary({
    request_id: "22222222-2222-4222-8222-222222222222",
    worker_display_name: "Trần Văn Bình",
    version: 5,
    allowed_actions: makeAllowedActions({ can_approve: true }),
  });

  const detail1 = {
    request: reqSummary1,
    events: [],
    evidence_versions: [],
  };
  const detail2 = {
    request: reqSummary2,
    events: [],
    evidence_versions: [],
  };

  // Initial state: req-1 is selected and its detail is loaded
  let selectedRequestId = reqSummary1.request_id;
  let detailState = detail1;

  assert.equal(
    resolveActiveRequestDetail(detailState, selectedRequestId)?.request
      .request_id,
    reqSummary1.request_id
  );

  // User quickly clicks req-2 while detail1 is still in state
  selectedRequestId = reqSummary2.request_id;
  assert.equal(
    resolveActiveRequestDetail(detailState, selectedRequestId),
    null,
    "As soon as selectedRequestId changes to req-2, resolveActiveRequestDetail must return null so stale req-1 detail cannot be rendered or mutated"
  );

  // Simulate rapid selection: user selects req-1 (starts detailReq1) then immediately selects req-2 (starts detailReq2)
  selectedRequestId = reqSummary1.request_id;
  const detailReq1 = detailTracker.begin();
  selectedRequestId = reqSummary2.request_id;
  const detailReq2 = detailTracker.begin();

  assert.equal(
    detailReq1.signal.aborted,
    true,
    "Selecting req-2 must abort in-flight detail fetch for req-1"
  );
  assert.equal(detailReq1.isCurrent(), false);
  assert.equal(detailReq2.isCurrent(), true);

  // detailReq2 resolves first
  if (
    detailReq2.isCurrent() &&
    selectedRequestId === detail2.request.request_id
  ) {
    detailState = detail2;
  }
  assert.equal(
    resolveActiveRequestDetail(detailState, selectedRequestId)?.request
      .request_id,
    reqSummary2.request_id
  );

  // Stale detailReq1 resolves later (out of order)
  if (
    detailReq1.isCurrent() &&
    selectedRequestId === detail1.request.request_id
  ) {
    detailState = detail1;
  }
  assert.equal(
    detailState.request.request_id,
    reqSummary2.request_id,
    "Late detail response for req-1 must be ignored and must not overwrite req-2 detail"
  );

  // Simulate out-of-order loadRequests filter #1 vs filter #2
  const listReq1 = listTracker.begin();
  const listReq2 = listTracker.begin();
  assert.equal(listReq1.signal.aborted, true);
  assert.equal(listReq1.isCurrent(), false);
  assert.equal(listReq2.isCurrent(), true);

  let currentRows = [];
  // Filter #2 resolves first with [reqSummary2]
  if (listReq2.isCurrent()) {
    currentRows = [reqSummary2];
    selectedRequestId = reconcileSelectedRequestIdFromList(
      selectedRequestId,
      currentRows
    );
  }
  // Stale filter #1 resolves later with [reqSummary1]
  if (listReq1.isCurrent()) {
    currentRows = [reqSummary1];
    selectedRequestId = reconcileSelectedRequestIdFromList(
      selectedRequestId,
      currentRows
    );
  }

  assert.deepEqual(currentRows, [reqSummary2]);
  assert.equal(selectedRequestId, reqSummary2.request_id);
});

test("late mutation failure or 409 conflict for request A after switching selection to request B never writes error state or conflict banner onto request B", () => {
  const requestIdA = "11111111-1111-4111-8111-111111111111";
  const requestIdB = "22222222-2222-4222-8222-222222222222";

  // Case 1: User starts mutation on request A, switches to request B, then A fails with 409 VERSION_CONFLICT
  const conflictAfterSwitch = resolveScopedMutationFailureOutcome({
    targetRequestId: requestIdA,
    currentSelectedRequestId: requestIdB,
    status: 409,
    code: "SALARY_ADVANCE_VERSION_CONFLICT",
  });
  assert.equal(
    conflictAfterSwitch.shouldUpdateSelectedRequestUi,
    false,
    "Late 409 on request A must NOT update UI state of currently selected request B"
  );
  assert.equal(conflictAfterSwitch.conflictBannerMessage, null);
  assert.equal(conflictAfterSwitch.errorMessage, null);
  assert.equal(
    conflictAfterSwitch.shouldReloadSelectedDetail,
    false,
    "Must NOT reload detail of A when B is selected"
  );
  assert.equal(
    conflictAfterSwitch.shouldReloadRequestList,
    true,
    "Still refreshes queue list in background after a 409 conflict on A"
  );

  // Case 2: User starts mutation on request A, switches to request B, then A fails with 400/500 error
  const errorAfterSwitch = resolveScopedMutationFailureOutcome({
    targetRequestId: requestIdA,
    currentSelectedRequestId: requestIdB,
    status: 500,
    code: "SALARY_ADVANCE_UNAVAILABLE",
  });
  assert.equal(errorAfterSwitch.shouldUpdateSelectedRequestUi, false);
  assert.equal(errorAfterSwitch.conflictBannerMessage, null);
  assert.equal(errorAfterSwitch.errorMessage, null);
  assert.equal(errorAfterSwitch.shouldReloadSelectedDetail, false);
  assert.equal(errorAfterSwitch.shouldReloadRequestList, false);

  // Case 3: User stays on request A when 409 VERSION_CONFLICT arrives -> banner and detail reload apply to A
  const conflictSameRequest = resolveScopedMutationFailureOutcome({
    targetRequestId: requestIdA,
    currentSelectedRequestId: requestIdA,
    status: 409,
    code: "SALARY_ADVANCE_VERSION_CONFLICT",
  });
  assert.equal(conflictSameRequest.shouldUpdateSelectedRequestUi, true);
  assert.ok(conflictSameRequest.conflictBannerMessage);
  assert.equal(conflictSameRequest.errorMessage, null);
  assert.equal(conflictSameRequest.shouldReloadSelectedDetail, true);
  assert.equal(conflictSameRequest.shouldReloadRequestList, true);

  // Case 4: User stays on request A when non-conflict error arrives -> error message applies to A
  const errorSameRequest = resolveScopedMutationFailureOutcome({
    targetRequestId: requestIdA,
    currentSelectedRequestId: requestIdA,
    status: 400,
    code: "SALARY_ADVANCE_MESSAGE_REQUIRED",
  });
  assert.equal(errorSameRequest.shouldUpdateSelectedRequestUi, true);
  assert.equal(errorSameRequest.conflictBannerMessage, null);
  assert.match(errorSameRequest.errorMessage ?? "", /nội dung trao đổi/);
  assert.equal(errorSameRequest.shouldReloadSelectedDetail, false);
});

test("resolveSalaryAdvanceActorDisplayName enforces unified priority (verified current recruiter -> account display name -> login ID -> fallback without raw UUID)", () => {
  // Priority 1: verified current linked recruiter name wins over login-id display_name
  assert.equal(
    resolveSalaryAdvanceActorDisplayName({
      recruiterDisplayName: "Lê Hoàng Yến",
      verifiedCurrentRecruiterLink: true,
      displayName: "yenlh.td",
      loginId: "yenlh.td@hrpvietnam.com",
    }),
    "Lê Hoàng Yến"
  );

  // Unverified or inactive recruiter link is ignored; falls back to Priority 2 (account displayName)
  assert.equal(
    resolveSalaryAdvanceActorDisplayName({
      recruiterDisplayName: "Lê Hoàng Yến",
      verifiedCurrentRecruiterLink: false,
      displayName: "Yến Tuyển Dụng",
      loginId: "yenlh.td@hrpvietnam.com",
    }),
    "Yến Tuyển Dụng"
  );

  // Priority 3: when recruiter link is missing and displayName is blank or raw UUID, falls back to loginId
  assert.equal(
    resolveSalaryAdvanceActorDisplayName({
      recruiterDisplayName: null,
      displayName: "44444444-4444-4444-8444-444444444444",
      loginId: "YenLH.TD@hrpvietnam.com",
    }),
    "yenlh.td"
  );

  // Priority 4: when all candidates are blank or raw UUIDs, falls back to Vietnamese placeholder (never raw UUID)
  assert.equal(
    resolveSalaryAdvanceActorDisplayName({
      recruiterDisplayName: "   ",
      displayName: "44444444-4444-4444-8444-444444444444",
      loginId: "55555555-5555-4555-8555-555555555555",
    }),
    "Chưa cập nhật tên"
  );
  assert.equal(
    resolveSalaryAdvanceActorDisplayName(
      "44444444-4444-4444-8444-444444444444"
    ),
    "Chưa cập nhật tên"
  );
  assert.equal(resolveSalaryAdvanceActorDisplayName("   "), "Chưa cập nhật tên");
  assert.equal(resolveSalaryAdvanceActorDisplayName(null), "Chưa cập nhật tên");
  assert.equal(
    resolveSalaryAdvanceActorDisplayName("Lê Hoàng Yến"),
    "Lê Hoàng Yến"
  );

  // evaluateEvidenceComparisonPanel sanitizes UUID/blank uploader and reviewer display names
  const detailWithUuidNames = {
    request: makeRequestSummary({
      request_state: "APPROVED",
      evidence_review_state: "REVIEWED",
      current_evidence: {
        evidence_version: 1,
        mime_type: "image/jpeg",
        size_bytes: 120000,
        checksum_sha256: "c".repeat(64),
        uploaded_by_user_id: "44444444-4444-4444-8444-444444444444",
        uploaded_by_display_name: "44444444-4444-4444-8444-444444444444",
        uploaded_at: "2026-10-29T09:00:00.000Z",
        reviewed_by_user_id: "55555555-5555-4555-8555-555555555555",
        reviewed_by_display_name: "",
        reviewed_at: "2026-10-29T09:15:00.000Z",
        review_note: "Đã đối chiếu",
        reviewed_worker_portrait_document_id:
          "66666666-6666-4666-8666-666666666666",
        reviewed_worker_portrait_version: 2,
      },
    }),
    events: [],
    evidence_versions: [],
  };

  const panelModel = evaluateEvidenceComparisonPanel(detailWithUuidNames);
  assert.equal(
    panelModel.selectedEvidence?.uploadedByDisplayName,
    "Chưa cập nhật tên"
  );
  assert.equal(
    panelModel.selectedEvidence?.reviewedByDisplayName,
    "Chưa cập nhật tên"
  );
});

test("updateTabBadgeCountsForTab preserves object reference when badge count is unchanged so loadRequests never loops infinitely", () => {
  const actionableRow = makeRequestSummary({
    request_state: "OPEN",
    allowed_actions: makeAllowedActions({ can_approve: true }),
  });

  const initialCounts = { accountant: 1 };
  const sameCounts = updateTabBadgeCountsForTab(
    initialCounts,
    "accountant",
    [actionableRow]
  );
  assert.equal(
    sameCounts,
    initialCounts,
    "Must return the exact same object reference when badge count is unchanged"
  );

  const updatedCounts = updateTabBadgeCountsForTab(
    initialCounts,
    "accountant",
    [actionableRow, { ...actionableRow, request_id: "99999999-9999-4999-8999-999999999999" }]
  );
  assert.notEqual(updatedCounts, initialCounts);
  assert.equal(updatedCounts.accountant, 2);
});

test("fetchSalaryAdvanceRequestListPage and parseSalaryAdvanceRequestListPayload settle cleanly across success, empty, API/shape error, and stale/cancelled request branches", async () => {
  const row1 = makeRequestSummary({
    request_id: "11111111-1111-4111-8111-111111111111",
    request_state: "OPEN",
    allowed_actions: makeAllowedActions({ can_approve: true }),
  });

  // 1. Success with data
  const tracker1 = createLatestRequestTracker();
  const ticket1 = tracker1.begin();
  const successOutcome = await fetchSalaryAdvanceRequestListPage({
    queue: "ACCOUNTANT",
    projectFilter: "ALL",
    requestStateFilter: "ALL",
    evidenceStateFilter: "ALL",
    appliedSearch: "",
    ticket: ticket1,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          ok: true,
          data: {
            queue: "ACCOUNTANT",
            page_size: 25,
            has_more: false,
            next_cursor: null,
            requests: [row1],
          },
        }),
        { status: 200 }
      ),
  });
  assert.equal(successOutcome.status, "success");
  if (successOutcome.status === "success") {
    assert.equal(successOutcome.isEmpty, false);
    assert.equal(successOutcome.data.requests.length, 1);
    assert.equal(successOutcome.data.requests[0].request_id, row1.request_id);
  }

  // 2. Success with empty list
  const tracker2 = createLatestRequestTracker();
  const ticket2 = tracker2.begin();
  const emptyOutcome = await fetchSalaryAdvanceRequestListPage({
    queue: "ACCOUNTANT",
    projectFilter: "ALL",
    requestStateFilter: "APPROVED",
    evidenceStateFilter: "ALL",
    appliedSearch: "NV999",
    ticket: ticket2,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          ok: true,
          data: {
            queue: "ACCOUNTANT",
            page_size: 25,
            has_more: false,
            next_cursor: null,
            requests: [],
          },
        }),
        { status: 200 }
      ),
  });
  assert.equal(emptyOutcome.status, "success");
  if (emptyOutcome.status === "success") {
    assert.equal(emptyOutcome.isEmpty, true);
    assert.deepEqual(emptyOutcome.data.requests, []);
  }

  // 3a. API error response (HTTP 500 or ok: false) -> status: "error" (never empty list)
  const tracker3 = createLatestRequestTracker();
  const ticket3 = tracker3.begin();
  const apiErrorOutcome = await fetchSalaryAdvanceRequestListPage({
    queue: "ACCOUNTANT",
    projectFilter: "ALL",
    requestStateFilter: "ALL",
    evidenceStateFilter: "ALL",
    appliedSearch: "",
    ticket: ticket3,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          ok: false,
          code: "SALARY_ADVANCE_ACCESS_DENIED",
        }),
        { status: 403 }
      ),
  });
  assert.equal(apiErrorOutcome.status, "error");
  if (apiErrorOutcome.status === "error") {
    assert.equal(apiErrorOutcome.code, "SALARY_ADVANCE_ACCESS_DENIED");
    assert.match(apiErrorOutcome.message, /quyền/);
  }

  // 3b. Malformed payload shape (e.g. requests is null or missing has_more) -> status: "error" (never masked as empty list)
  assert.equal(
    parseSalaryAdvanceRequestListPayload({
      queue: "ACCOUNTANT",
      page_size: 25,
      has_more: false,
      next_cursor: null,
      requests: null,
    }).ok,
    false
  );
  assert.equal(
    parseSalaryAdvanceRequestListPayload({
      queue: "ACCOUNTANT",
      page_size: 25,
      requests: [],
    }).ok,
    false
  );

  const ticket3b = tracker3.begin();
  const shapeErrorOutcome = await fetchSalaryAdvanceRequestListPage({
    queue: "ACCOUNTANT",
    projectFilter: "ALL",
    requestStateFilter: "ALL",
    evidenceStateFilter: "ALL",
    appliedSearch: "",
    ticket: ticket3b,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          ok: true,
          data: {
            queue: "ACCOUNTANT",
            page_size: 25,
            has_more: false,
            next_cursor: null,
            requests: [{ invalid_item: true }],
          },
        }),
        { status: 200 }
      ),
  });
  assert.equal(shapeErrorOutcome.status, "error");
  if (shapeErrorOutcome.status === "error") {
    assert.equal(shapeErrorOutcome.code, "SALARY_ADVANCE_PAYLOAD_INVALID");
    assert.match(shapeErrorOutcome.message, /không hợp lệ/);
  }

  // 4. Stale / cancelled request when user changes filter or switches tab before response arrives
  const tracker4 = createLatestRequestTracker();
  const staleTicket = tracker4.begin();
  const newerTicket = tracker4.begin();
  assert.equal(staleTicket.isCurrent(), false);
  assert.equal(newerTicket.isCurrent(), true);

  const staleOutcome = await fetchSalaryAdvanceRequestListPage({
    queue: "PM",
    projectFilter: "ALL",
    requestStateFilter: "ALL",
    evidenceStateFilter: "ALL",
    appliedSearch: "",
    ticket: staleTicket,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          ok: true,
          data: {
            queue: "PM",
            page_size: 25,
            has_more: false,
            next_cursor: null,
            requests: [row1],
          },
        }),
        { status: 200 }
      ),
  });
  assert.deepEqual(staleOutcome, { status: "stale" });
});

test("describeWorkerEligibility, reconcileSelectedWorkerEntryId, and validateCreateSalaryAdvanceDraft block OFF/UNCONFIRMED, multi-project ON, and duplicate CCCD workers", () => {
  const eligibleWorker = {
    worker_entry_id: "33333333-3333-4333-8333-333333333333",
    employee_code: "NV001",
    display_name: "Nguyễn Văn An",
    first_work_date: "2026-01-10",
    has_portrait: true,
    employment_status: "ON",
    active_on_project_count: 1,
    has_duplicate_cccd: false,
    is_eligible: true,
    ineligible_reasons: [],
  };
  const eligView = describeWorkerEligibility(eligibleWorker);
  assert.equal(eligView.isEligible, true);
  assert.equal(eligView.blockingMessage, null);

  const offWorker = {
    ...eligibleWorker,
    worker_entry_id: "33333333-3333-4333-8333-333333333334",
    employment_status: "OFF",
    active_on_project_count: 0,
    is_eligible: false,
    ineligible_reasons: ["WORKER_STATUS_OFF"],
  };
  const offView = describeWorkerEligibility(offWorker);
  assert.equal(offView.isEligible, false);
  assert.deepEqual(offView.reasonCodes, ["WORKER_STATUS_OFF"]);
  assert.match(offView.blockingMessage ?? "", /nghỉ việc \(OFF\)/);

  const unconfirmedWorker = {
    ...eligibleWorker,
    worker_entry_id: "33333333-3333-4333-8333-333333333335",
    employment_status: "UNCONFIRMED",
    active_on_project_count: 0,
    is_eligible: false,
    ineligible_reasons: ["WORKER_STATUS_UNCONFIRMED"],
  };
  const unconfirmedView = describeWorkerEligibility(unconfirmedWorker);
  assert.equal(unconfirmedView.isEligible, false);
  assert.match(unconfirmedView.blockingMessage ?? "", /UNCONFIRMED/);

  const multiProjectAndDupWorker = {
    ...eligibleWorker,
    worker_entry_id: "33333333-3333-4333-8333-333333333336",
    employment_status: "ON",
    active_on_project_count: 2,
    has_duplicate_cccd: true,
    is_eligible: false,
    ineligible_reasons: ["WORKER_MULTI_PROJECT_ON", "WORKER_DUPLICATE_CCCD"],
  };
  const multiView = describeWorkerEligibility(multiProjectAndDupWorker);
  assert.equal(multiView.isEligible, false);
  assert.match(multiView.blockingMessage ?? "", /2 dự án/);
  assert.match(multiView.blockingMessage ?? "", /trùng CCCD/);

  // reconcileSelectedWorkerEntryId clears selection if selected worker becomes ineligible
  assert.equal(
    reconcileSelectedWorkerEntryId(offWorker.worker_entry_id, [
      eligibleWorker,
      offWorker,
    ]),
    ""
  );
  assert.equal(
    reconcileSelectedWorkerEntryId(eligibleWorker.worker_entry_id, [
      eligibleWorker,
      offWorker,
    ]),
    eligibleWorker.worker_entry_id
  );

  // validateCreateSalaryAdvanceDraft blocks ineligible workers
  const blockedDraft = validateCreateSalaryAdvanceDraft({
    projectId: "PRJ_NORTH",
    hasActiveAccountant: true,
    workerEntryId: multiProjectAndDupWorker.worker_entry_id,
    selectedWorker: multiProjectAndDupWorker,
    requestedAmountRaw: "2000000",
    paymentMethod: "CASH",
    initialContent: "Đề nghị ứng lương",
  });
  assert.equal(blockedDraft.ok, false);
  if (!blockedDraft.ok) {
    assert.ok(blockedDraft.fieldErrors.workerEntryId);
    assert.match(blockedDraft.message, /trùng CCCD/);
  }
});

test("describeWorkerBankTransferEligibility, validateCreateSalaryAdvanceDraft, and evaluateEvidenceComparisonPanel enforce CASH vs BANK_TRANSFER rules", () => {
  const selfOwnedWorker = {
    worker_entry_id: "33333333-3333-4333-8333-333333333333",
    employee_code: "NV001",
    display_name: "Đặng Thị Hồng Nhung",
    first_work_date: "2026-01-10",
    has_portrait: false,
    employment_status: "ON",
    active_on_project_count: 1,
    has_duplicate_cccd: false,
    is_eligible: true,
    bank_transfer_eligible: true,
    bank_account: {
      has_bank_account: true,
      bank_id: "VCB",
      institution_name: "Vietcombank",
      account_number: "0123456789",
      account_number_masked: "******6789",
      account_holder_name: "DANG THI HONG NHUNG",
      is_self_owned: true,
    },
  };
  const selfOwnedBankView = describeWorkerBankTransferEligibility(selfOwnedWorker);
  assert.equal(selfOwnedBankView.canUseBankTransfer, true);
  assert.equal(selfOwnedBankView.isSelfOwned, true);

  const nonSelfOwnedWorker = {
    ...selfOwnedWorker,
    bank_transfer_eligible: false,
    bank_ineligible_reason: "BANK_ACCOUNT_NOT_SELF_OWNED",
    bank_account: {
      ...selfOwnedWorker.bank_account,
      account_holder_name: "NGUYEN VAN KHAC",
      is_self_owned: false,
    },
  };
  const nonSelfOwnedBankView =
    describeWorkerBankTransferEligibility(nonSelfOwnedWorker);
  assert.equal(nonSelfOwnedBankView.canUseBankTransfer, false);
  assert.equal(
    nonSelfOwnedBankView.reasonCode,
    "BANK_ACCOUNT_NOT_SELF_OWNED"
  );
  assert.match(nonSelfOwnedBankView.blockingMessage ?? "", /không chính chủ/);

  // Draft validation rejects BANK_TRANSFER when worker's bank account is not self-owned
  const invalidBankDraft = validateCreateSalaryAdvanceDraft({
    projectId: "PRJ_NORTH",
    hasActiveAccountant: true,
    workerEntryId: nonSelfOwnedWorker.worker_entry_id,
    selectedWorker: nonSelfOwnedWorker,
    requestedAmountRaw: "3000000",
    paymentMethod: "BANK_TRANSFER",
    initialContent: "Ứng lương chuyển khoản",
  });
  assert.equal(invalidBankDraft.ok, false);
  if (!invalidBankDraft.ok) {
    assert.ok(invalidBankDraft.fieldErrors.paymentMethod);
  }

  // Draft validation accepts BANK_TRANSFER when worker's bank account is self-owned
  const validBankDraft = validateCreateSalaryAdvanceDraft({
    projectId: "PRJ_NORTH",
    hasActiveAccountant: true,
    workerEntryId: selfOwnedWorker.worker_entry_id,
    selectedWorker: selfOwnedWorker,
    requestedAmountRaw: "3000000",
    paymentMethod: "BANK_TRANSFER",
    initialContent: "Ứng lương chuyển khoản",
  });
  assert.equal(validBankDraft.ok, true);
  if (validBankDraft.ok) {
    assert.equal(validBankDraft.payload.payment_method, "BANK_TRANSFER");
  }

  // evaluateEvidenceComparisonPanel for BANK_TRANSFER does NOT lock REVIEWED when worker portrait is missing
  const bankTransferDetailNoPortrait = {
    request: makeRequestSummary({
      payment_method: "BANK_TRANSFER",
      payment_destination_snapshot: {
        bank_id: "VCB",
        institution_name: "Vietcombank",
        account_number: "0123456789",
        account_number_masked: "******6789",
        account_holder_name: "DANG THI HONG NHUNG",
      },
      request_state: "APPROVED",
      evidence_review_state: "PENDING_REVIEW",
      worker_portrait: null,
      current_evidence: {
        evidence_version: 1,
        evidence_kind: "BANK_TRANSFER_RECEIPT",
        mime_type: "image/png",
        size_bytes: 95000,
        checksum_sha256: "d".repeat(64),
        uploaded_by_user_id: "44444444-4444-4444-8444-444444444444",
        uploaded_by_display_name: "Lê Hoàng Yến",
        uploaded_at: "2026-10-29T10:00:00.000Z",
        reviewed_by_user_id: null,
        reviewed_by_display_name: null,
        reviewed_at: null,
        review_note: null,
        reviewed_worker_portrait_document_id: null,
        reviewed_worker_portrait_version: null,
      },
      allowed_actions: makeAllowedActions({ can_review_evidence: true }),
    }),
    events: [],
    evidence_versions: [],
  };

  const bankPanel = evaluateEvidenceComparisonPanel(bankTransferDetailNoPortrait);
  assert.equal(bankPanel.paymentMethod, "BANK_TRANSFER");
  assert.equal(bankPanel.evidenceKind, "BANK_TRANSFER_RECEIPT");
  assert.equal(bankPanel.requiresWorkerPortraitComparison, false);
  assert.equal(bankPanel.missingPortraitWarning, null);
  assert.equal(bankPanel.canConfirmReviewed, true);
  assert.equal(bankPanel.confirmReviewedLockReason, null);
  assert.equal(
    bankPanel.paymentDestinationSnapshot?.institution_name,
    "Vietcombank"
  );

  // validateEvidenceReviewInput allows REVIEWED for BANK_TRANSFER_RECEIPT without workerPortrait
  const bankReviewValidation = validateEvidenceReviewInput({
    expectedVersion: 3,
    evidenceVersion: 1,
    evidenceKind: "BANK_TRANSFER_RECEIPT",
    decision: "REVIEWED",
    workerPortrait: null,
    note: "Đã đối chiếu bill chuyển khoản",
  });
  assert.equal(bankReviewValidation.ok, true);
  if (bankReviewValidation.ok) {
    assert.equal(bankReviewValidation.evidenceKind, "BANK_TRANSFER_RECEIPT");
    assert.equal(
      bankReviewValidation.expectedWorkerPortraitDocumentId,
      null
    );
  }

  // Event & metadata helpers reflect evidence_kind
  assert.equal(getPaymentMethodMeta("BANK_TRANSFER").shortLabel, "Chuyển khoản");
  assert.equal(getEvidenceKindLabel("BANK_TRANSFER_RECEIPT"), "Chứng từ chuyển khoản");
  assert.equal(
    getSalaryAdvanceEventTypeLabel("EVIDENCE_UPLOADED", "BANK_TRANSFER_RECEIPT"),
    "Tải lên chứng từ chuyển khoản"
  );
  assert.equal(
    getSalaryAdvanceEventTypeLabel("EVIDENCE_REVIEWED", "BANK_TRANSFER_RECEIPT"),
    "Xác nhận đã đối chiếu chứng từ chuyển khoản"
  );
  assert.match(
    salaryAdvanceErrorMessage("SALARY_ADVANCE_WORKER_MULTI_PROJECT_ON"),
    /2 dự án/
  );
  assert.match(
    salaryAdvanceErrorMessage("SALARY_ADVANCE_BANK_ACCOUNT_NOT_SELF_OWNED"),
    /không chính chủ/
  );
  assert.match(
    salaryAdvanceErrorMessage("SALARY_ADVANCE_EXPORT_LIMIT_EXCEEDED"),
    /vượt quá giới hạn xuất Excel/
  );
  assert.match(
    salaryAdvanceErrorMessage("SALARY_ADVANCE_EXPORT_INCOMPLETE"),
    /xuất Excel/
  );
});

test("Borrowed CCCD episodes allow BANK_TRANSFER with non-self-owned bank account while keeping BANK_ACCOUNT_NOT_SELF_OWNED enforced for normal episodes", () => {
  const borrowedWorkerWithRelativeBank = {
    worker_entry_id: "33333333-3333-4333-8333-333333333399",
    employee_code: "NV-B01",
    display_name: "Trần Thị B",
    first_work_date: "2026-10-01",
    has_portrait: true,
    employment_status: "ON",
    active_on_project_count: 1,
    has_duplicate_cccd: false,
    is_eligible: true,
    is_borrowed_id: true,
    borrowed_holder_full_name: "Nguyễn Văn A",
    borrowed_holder_cccd_masked: "***1234",
    bank_transfer_eligible: true,
    bank_ineligible_reason: null,
    bank_account: {
      has_bank_account: true,
      bank_id: "VCB",
      institution_name: "Vietcombank",
      account_number: "0123456789",
      account_number_masked: "******6789",
      account_holder_name: "NGUYEN VAN A",
      is_self_owned: false,
    },
  };

  // Borrowed-ID episode allows BANK_TRANSFER even when account_holder_name != worker display_name
  const borrowedBankView = describeWorkerBankTransferEligibility(
    borrowedWorkerWithRelativeBank
  );
  assert.equal(borrowedBankView.canUseBankTransfer, true);
  assert.equal(borrowedBankView.hasBankAccount, true);
  assert.equal(borrowedBankView.isSelfOwned, false);
  assert.equal(borrowedBankView.reasonCode, null);
  assert.equal(borrowedBankView.blockingMessage, null);

  // Both BANK_TRANSFER and CASH pass draft validation for borrowed-ID episode
  for (const method of ["BANK_TRANSFER", "CASH"]) {
    const draft = validateCreateSalaryAdvanceDraft({
      projectId: "PRJ_NORTH",
      hasActiveAccountant: true,
      workerEntryId: borrowedWorkerWithRelativeBank.worker_entry_id,
      selectedWorker: borrowedWorkerWithRelativeBank,
      requestedAmountRaw: "2000000",
      paymentMethod: method,
      initialContent: "Ứng lương cho NLĐ mượn CCCD",
    });
    assert.equal(draft.ok, true, `Expected ${method} to be allowed for is_borrowed_id=true`);
  }

  // Borrowed-ID episode WITHOUT any bank account still blocks BANK_TRANSFER with BANK_ACCOUNT_MISSING
  const borrowedWorkerNoBank = {
    ...borrowedWorkerWithRelativeBank,
    bank_transfer_eligible: false,
    bank_ineligible_reason: "BANK_ACCOUNT_MISSING",
    bank_account: {
      has_bank_account: false,
      bank_id: null,
      institution_name: null,
      account_number: null,
      account_number_masked: null,
      account_holder_name: null,
      is_self_owned: false,
    },
  };
  const noBankView = describeWorkerBankTransferEligibility(borrowedWorkerNoBank);
  assert.equal(noBankView.canUseBankTransfer, false);
  assert.equal(noBankView.reasonCode, "BANK_ACCOUNT_MISSING");

  // Normal (is_borrowed_id = false) episode STILL blocks BANK_ACCOUNT_NOT_SELF_OWNED
  const normalWorkerWithRelativeBank = {
    ...borrowedWorkerWithRelativeBank,
    is_borrowed_id: false,
    borrowed_holder_full_name: null,
    borrowed_holder_cccd_masked: null,
    bank_transfer_eligible: false,
    bank_ineligible_reason: "BANK_ACCOUNT_NOT_SELF_OWNED",
  };
  const normalBankView = describeWorkerBankTransferEligibility(
    normalWorkerWithRelativeBank
  );
  assert.equal(normalBankView.canUseBankTransfer, false);
  assert.equal(normalBankView.reasonCode, "BANK_ACCOUNT_NOT_SELF_OWNED");
  const blockedNormalDraft = validateCreateSalaryAdvanceDraft({
    projectId: "PRJ_NORTH",
    hasActiveAccountant: true,
    workerEntryId: normalWorkerWithRelativeBank.worker_entry_id,
    selectedWorker: normalWorkerWithRelativeBank,
    requestedAmountRaw: "2000000",
    paymentMethod: "BANK_TRANSFER",
    initialContent: "Ứng lương CK không chính chủ",
  });
  assert.equal(blockedNormalDraft.ok, false);

  // Borrowed CCCD badge & relationship-proof reminder helpers + comparison panel projection
  assert.equal(
    formatSalaryAdvanceBorrowedIdBadge(borrowedWorkerWithRelativeBank),
    "Mượn CCCD: Nguyễn Văn A (***1234)"
  );
  assert.equal(
    formatSalaryAdvanceBorrowedIdReminder(borrowedWorkerWithRelativeBank),
    "Mượn CCCD: Nguyễn Văn A (***1234) — cho phép CK qua STK người thân/chủ CCCD; QLDA cần tải kèm ảnh chứng minh mối quan hệ (tối đa 5 ảnh)"
  );
  assert.equal(formatSalaryAdvanceBorrowedIdBadge(normalWorkerWithRelativeBank), null);
  assert.equal(formatSalaryAdvanceBorrowedIdReminder(normalWorkerWithRelativeBank), null);

  const borrowedPanel = evaluateEvidenceComparisonPanel({
    request: makeRequestSummary({
      payment_method: "BANK_TRANSFER",
      is_borrowed_id: true,
      borrowed_holder_full_name: "Nguyễn Văn A",
      borrowed_holder_cccd_masked: "***1234",
    }),
    events: [],
    evidence_versions: [],
  });
  assert.equal(borrowedPanel.isBorrowedId, true);
  assert.equal(borrowedPanel.borrowedIdBadge, "Mượn CCCD: Nguyễn Văn A (***1234)");
  assert.equal(
    borrowedPanel.borrowedIdReminder,
    "Mượn CCCD: Nguyễn Văn A (***1234) — cho phép CK qua STK người thân/chủ CCCD; QLDA cần tải kèm ảnh chứng minh mối quan hệ (tối đa 5 ảnh)"
  );
});

test("buildSalaryAdvanceExportUrl maps active accountant filters (project, request_state, evidence_review_state, search) and omits ALL/empty filters", () => {
  assert.equal(
    buildSalaryAdvanceExportUrl({
      projectFilter: "ALL",
      requestStateFilter: "ALL",
      evidenceStateFilter: "ALL",
      appliedSearch: "   ",
    }),
    "/api/salary-advance/requests/export"
  );

  assert.equal(
    buildSalaryAdvanceExportUrl({
      projectFilter: "PRJ_NORTH",
      requestStateFilter: "APPROVED",
      evidenceStateFilter: "PENDING_REVIEW",
      appliedSearch: "  NV001  ",
    }),
    "/api/salary-advance/requests/export?project_id=PRJ_NORTH&request_state=APPROVED&evidence_review_state=PENDING_REVIEW&search=NV001"
  );

  assert.equal(
    buildSalaryAdvanceExportUrl({
      queue: "SUPERVISORY",
      projectFilter: "PRJ_NORTH",
      requestStateFilter: "ALL",
      evidenceStateFilter: "ALL",
      paymentMethodFilter: "BANK_TRANSFER",
      fromDate: "2026-12-01",
      toDate: "2026-12-25",
      executedOnly: true,
      appliedSearch: "NV001",
    }),
    "/api/salary-advance/requests/export?queue=SUPERVISORY&project_id=PRJ_NORTH&payment_method=BANK_TRANSFER&from_date=2026-12-01&to_date=2026-12-25&executed_only=1&search=NV001"
  );
});

test("filterSelectableProjectWorkers hides OFF workers while retaining UNCONFIRMED and fixable-ineligible workers with their ineligibility reasons", () => {
  const onEligible = {
    worker_entry_id: "33333333-3333-4333-8333-333333333331",
    employee_code: "NV001",
    display_name: "Nguyễn Văn A",
    first_work_date: "2026-01-10",
    has_portrait: true,
    employment_status: "ON",
    active_on_project_count: 1,
    has_duplicate_cccd: false,
    is_eligible: true,
    ineligible_reasons: [],
    bank_transfer_eligible: true,
  };
  const offWorker = {
    worker_entry_id: "33333333-3333-4333-8333-333333333332",
    employee_code: "NV002",
    display_name: "Trần Văn Nghỉ",
    first_work_date: "2026-01-11",
    has_portrait: true,
    employment_status: "OFF",
    active_on_project_count: 0,
    has_duplicate_cccd: false,
    is_eligible: false,
    ineligible_reasons: ["WORKER_STATUS_OFF"],
    bank_transfer_eligible: true,
  };
  const unconfirmedWorker = {
    worker_entry_id: "33333333-3333-4333-8333-333333333333",
    employee_code: "NV003",
    display_name: "Lê Thị Chưa Xác Nhận",
    first_work_date: "2026-01-12",
    has_portrait: true,
    employment_status: "UNCONFIRMED",
    active_on_project_count: 0,
    has_duplicate_cccd: false,
    is_eligible: false,
    ineligible_reasons: ["WORKER_STATUS_UNCONFIRMED"],
    bank_transfer_eligible: true,
  };
  const dupCccdAndMultiWorker = {
    worker_entry_id: "33333333-3333-4333-8333-333333333334",
    employee_code: "NV004",
    display_name: "Phạm Văn Trùng Hồ Sơ",
    first_work_date: "2026-01-13",
    has_portrait: false,
    employment_status: "ON",
    active_on_project_count: 2,
    has_duplicate_cccd: true,
    is_eligible: false,
    ineligible_reasons: ["WORKER_MULTI_PROJECT_ON", "WORKER_DUPLICATE_CCCD"],
    bank_transfer_eligible: false,
    bank_ineligible_reason: "BANK_ACCOUNT_MISSING",
  };

  assert.equal(isProjectWorkerHiddenFromPicker(offWorker), true);
  assert.equal(isProjectWorkerHiddenFromPicker(onEligible), false);
  assert.equal(isProjectWorkerHiddenFromPicker(unconfirmedWorker), false);
  assert.equal(isProjectWorkerHiddenFromPicker(dupCccdAndMultiWorker), false);

  const filtered = filterSelectableProjectWorkers([
    onEligible,
    offWorker,
    unconfirmedWorker,
    dupCccdAndMultiWorker,
  ]);
  assert.deepEqual(
    filtered.map((w) => w.employee_code),
    ["NV001", "NV003", "NV004"],
    "OFF worker (NV002) must be hidden while ON, UNCONFIRMED (NV003), and fixable-ineligible (NV004) workers remain visible"
  );

  // UNCONFIRMED and fixable-ineligible workers still report their reasons clearly
  const unconfirmedEligibility = describeWorkerEligibility(unconfirmedWorker);
  assert.equal(unconfirmedEligibility.isEligible, false);
  assert.ok(
    unconfirmedEligibility.reasonLabels.some((r) => r.includes("UNCONFIRMED"))
  );

  const dupEligibility = describeWorkerEligibility(dupCccdAndMultiWorker);
  assert.equal(dupEligibility.isEligible, false);
  assert.ok(dupEligibility.reasonLabels.some((r) => r.includes("2 dự án")));
  assert.ok(dupEligibility.reasonLabels.some((r) => r.includes("trùng CCCD")));
});

test("updateTabBadgeCountsForTab and parseSalaryAdvanceRequestListPayload preserve full server-side badge counts across >25 open requests, pagination, and active filters", () => {
  // Simulate 32 open PM requests where page 1 only contains 25 rows (has_more = true)
  const firstPageRows = Array.from({ length: 25 }, (_, idx) =>
    makeRequestSummary({
      request_id: `11111111-1111-4111-8111-${String(idx + 1).padStart(12, "0")}`,
      request_state: idx % 2 === 0 ? "OPEN" : "NEEDS_INFO",
    })
  );

  const parsedPage = parseSalaryAdvanceRequestListPayload({
    requests: firstPageRows,
    has_more: true,
    next_cursor: "2026-10-29T10:00:00Z|11111111-1111-4111-8111-000000000025",
    badge_count: 32,
  });
  assert.equal(parsedPage.ok, true);
  if (parsedPage.ok) {
    assert.equal(parsedPage.data.requests.length, 25);
    assert.equal(parsedPage.data.has_more, true);
    assert.equal(parsedPage.data.badge_count, 32);
  }

  // 1. Even though page 1 only has 25 rows (hasMore = true), serverBadgeCount (32) sets the exact total of 32
  const initialCounts = {};
  const afterPage1 = updateTabBadgeCountsForTab(
    initialCounts,
    "pm",
    firstPageRows,
    {
      serverBadgeCount: 32,
      isUnfiltered: true,
      hasMore: true,
    }
  );
  assert.equal(
    afterPage1.pm,
    32,
    "PM badge must show all 32 open requests in scope, not just the 25 rows loaded on page 1"
  );

  // 2. When the user filters the list (e.g. requestStateFilter = APPROVED -> 0 open rows in filtered page),
  // serverBadgeCount still keeps the badge at 32; and even if serverBadgeCount were omitted, isUnfiltered=false prevents overwriting with 0
  const filteredApprovedRows = [
    makeRequestSummary({
      request_id: "99999999-9999-4999-8999-000000000001",
      request_state: "APPROVED",
    }),
  ];
  const afterFilteredWithServerBadge = updateTabBadgeCountsForTab(
    afterPage1,
    "pm",
    filteredApprovedRows,
    {
      serverBadgeCount: 32,
      isUnfiltered: false,
      hasMore: false,
    }
  );
  assert.equal(
    afterFilteredWithServerBadge,
    afterPage1,
    "Filtering the list must not change the PM badge count or create a new object reference when count is unchanged"
  );

  const afterFilteredWithoutServerBadge = updateTabBadgeCountsForTab(
    afterPage1,
    "pm",
    filteredApprovedRows,
    {
      serverBadgeCount: undefined,
      isUnfiltered: false,
      hasMore: false,
    }
  );
  assert.equal(
    afterFilteredWithoutServerBadge.pm,
    32,
    "Filtered view without serverBadgeCount must never overwrite the PM badge with the filtered subset count"
  );

  // 3. Same protection for Accountant 'Cần xử lý' badge when paginated (>25 rows) or filtered
  const acctInitial = updateTabBadgeCountsForTab(
    afterPage1,
    "accountant",
    [],
    {
      serverBadgeCount: 28,
      isUnfiltered: true,
      hasMore: true,
    }
  );
  assert.equal(acctInitial.accountant, 28);

  const acctAfterFiltered = updateTabBadgeCountsForTab(
    acctInitial,
    "accountant",
    [],
    {
      serverBadgeCount: undefined,
      isUnfiltered: false,
      hasMore: false,
    }
  );
  assert.equal(
    acctAfterFiltered.accountant,
    28,
    "Accountant 'Cần xử lý' badge must not be overwritten with 0 when user filters to an empty subset"
  );

  // 4. parseSalaryAdvanceRequestListPayload, updateTabBadgeCappedForTab, resolveVisibleSalaryAdvanceTabs, and formatTabBadgeDisplayText clearly surface capped badge counts (e.g. "1000+")
  const cappedPayload = parseSalaryAdvanceRequestListPayload({
    requests: firstPageRows,
    has_more: true,
    next_cursor: "2026-10-29T10:00:00Z|11111111-1111-4111-8111-000000000025",
    badge_count: 1000,
    badge_count_capped: true,
  });
  assert.equal(cappedPayload.ok, true);
  if (cappedPayload.ok) {
    assert.equal(cappedPayload.data.badge_count, 1000);
    assert.equal(cappedPayload.data.badge_count_capped, true);
  }

  assert.equal(formatTabBadgeDisplayText(32, false), "32");
  assert.equal(formatTabBadgeDisplayText(1000, true), "1000+");

  const initialCapped = {};
  const pmCappedState = updateTabBadgeCappedForTab(initialCapped, "pm", {
    serverBadgeCount: 1000,
    serverBadgeCapped: true,
    isUnfiltered: true,
    hasMore: true,
  });
  assert.equal(pmCappedState.pm, true);

  // Filtered or cursor-paginated loads without serverBadgeCount preserve the capped flag and object reference
  const pmCappedAfterFilter = updateTabBadgeCappedForTab(pmCappedState, "pm", {
    serverBadgeCount: undefined,
    serverBadgeCapped: undefined,
    isUnfiltered: false,
    hasMore: false,
  });
  assert.equal(
    pmCappedAfterFilter,
    pmCappedState,
    "Filtered load without serverBadgeCount must preserve capped flag and object reference"
  );

  const visibleTabsWithCap = resolveVisibleSalaryAdvanceTabs(
    {
      is_project_manager: true,
      is_project_accountant: true,
      is_supervisory_viewer: false,
      badge_counts_capped: { accountant: true },
    },
    { pm: 1000, accountant: 2000 },
    pmCappedAfterFilter
  );
  assert.equal(visibleTabsWithCap[0].id, "pm");
  assert.equal(visibleTabsWithCap[0].badgeCount, 1000);
  assert.equal(visibleTabsWithCap[0].badgeCapped, true);
  assert.equal(visibleTabsWithCap[0].badgeDisplayText, "1000+");
  assert.equal(visibleTabsWithCap[1].id, "accountant");
  assert.equal(visibleTabsWithCap[1].badgeCount, 2000);
  assert.equal(visibleTabsWithCap[1].badgeCapped, true);
  assert.equal(visibleTabsWithCap[1].badgeDisplayText, "2000+");

  // When a subsequent server badge refresh is no longer capped, capped resets to false and display text returns to exact number
  const pmUncappedState = updateTabBadgeCappedForTab(pmCappedState, "pm", {
    serverBadgeCount: 32,
    serverBadgeCapped: false,
    isUnfiltered: true,
    hasMore: true,
  });
  assert.equal(pmUncappedState.pm, false);
  const visibleTabsUncapped = resolveVisibleSalaryAdvanceTabs(
    {
      is_project_manager: true,
      is_project_accountant: false,
      is_supervisory_viewer: false,
    },
    { pm: 32 },
    pmUncappedState
  );
  assert.equal(visibleTabsUncapped[0].badgeCapped, false);
  assert.equal(visibleTabsUncapped[0].badgeDisplayText, "32");
});

test("Vendor-recruited workers are hidden from QLDA picker and blocked by describeWorkerEligibility and validateCreateSalaryAdvanceDraft", () => {
  const vendorWorkerByProvider = {
    worker_entry_id: "33333333-3333-4333-8333-333333333391",
    employee_code: "NV091",
    display_name: "Công Nhân Vendor 1",
    first_work_date: "2026-01-10",
    has_portrait: true,
    employment_status: "ON",
    provider_type: "vendor",
    active_on_project_count: 1,
    has_duplicate_cccd: false,
    is_eligible: false,
    ineligible_reasons: ["WORKER_VENDOR_RECRUITED"],
  };
  const vendorWorkerByReason = {
    worker_entry_id: "33333333-3333-4333-8333-333333333392",
    employee_code: "NV092",
    display_name: "Công Nhân Vendor 2",
    first_work_date: "2026-01-11",
    has_portrait: true,
    employment_status: "ON",
    provider_type: "hrp",
    active_on_project_count: 1,
    has_duplicate_cccd: false,
    is_eligible: false,
    ineligible_reasons: ["WORKER_VENDOR_RECRUITED"],
  };
  const hrpWorker = {
    worker_entry_id: "33333333-3333-4333-8333-333333333393",
    employee_code: "NV093",
    display_name: "Công Nhân HRP",
    first_work_date: "2026-01-12",
    has_portrait: true,
    employment_status: "ON",
    provider_type: "hrp",
    active_on_project_count: 1,
    has_duplicate_cccd: false,
    is_eligible: true,
    ineligible_reasons: [],
  };

  assert.equal(isProjectWorkerHiddenFromPicker(vendorWorkerByProvider), true);
  assert.equal(isProjectWorkerHiddenFromPicker(vendorWorkerByReason), true);
  assert.equal(isProjectWorkerHiddenFromPicker(hrpWorker), false);

  const selectable = filterSelectableProjectWorkers([
    vendorWorkerByProvider,
    vendorWorkerByReason,
    hrpWorker,
  ]);
  assert.deepEqual(
    selectable.map((w) => w.employee_code),
    ["NV093"],
    "Vendor-recruited workers must be excluded from QLDA browse picker"
  );

  // Active search mode keeps vendor workers after eligible workers so QLDA sees exact reason
  const selectableOnSearch = filterSelectableProjectWorkers(
    [vendorWorkerByProvider, hrpWorker, vendorWorkerByReason],
    { includeIneligibleOnSearch: true }
  );
  assert.deepEqual(
    selectableOnSearch.map((w) => w.employee_code),
    ["NV093", "NV091", "NV092"],
    "Active search must order eligible workers first and still show vendor workers with clear ineligibility reason"
  );

  const vendorWithRecruiterName = {
    ...vendorWorkerByProvider,
    recruiter_display_name: "VD Bình Minh (Bắc Ninh)",
  };
  const vendorNamedElig = describeWorkerEligibility(vendorWithRecruiterName);
  assert.equal(vendorNamedElig.isEligible, false);
  assert.ok(
    vendorNamedElig.reasonLabels.some((r) =>
      r.includes("VD Bình Minh (Bắc Ninh)")
    ),
    "Vendor ineligibility reason should include vendor display name when available"
  );

  const typedUnselectedDraft = validateCreateSalaryAdvanceDraft({
    projectId: "PRJ_NORTH",
    hasActiveAccountant: true,
    workerEntryId: "",
    workerSearchText: "Phạm Thị Thanh Hà",
    requestedAmountRaw: "500000",
    paymentMethod: "BANK_TRANSFER",
    initialContent: "ứng lương trả trọ",
  });
  assert.equal(typedUnselectedDraft.ok, false);
  if (!typedUnselectedDraft.ok) {
    assert.match(typedUnselectedDraft.message, /danh sách gợi ý/);
  }

  const vendorElig = describeWorkerEligibility(vendorWorkerByProvider);
  assert.equal(vendorElig.isEligible, false);
  assert.ok(vendorElig.reasonCodes.includes("WORKER_VENDOR_RECRUITED"));
  assert.match(vendorElig.blockingMessage ?? "", /Vendor/);

  const blockedVendorDraft = validateCreateSalaryAdvanceDraft({
    projectId: "PRJ_NORTH",
    hasActiveAccountant: true,
    workerEntryId: vendorWorkerByProvider.worker_entry_id,
    selectedWorker: vendorWorkerByProvider,
    requestedAmountRaw: "2000000",
    paymentMethod: "CASH",
    initialContent: "Thử tạo cho NLĐ Vendor",
  });
  assert.equal(blockedVendorDraft.ok, false);
  assert.match(
    salaryAdvanceErrorMessage("SALARY_ADVANCE_WORKER_VENDOR_RECRUITED"),
    /Vendor/
  );
});

test("formatWorkDateVi, formatWorkerRecruiterLabel, sanitizeWorker30dSummary, formatVndAmount with BigInt, and fetchSalaryAdvanceWorkerHistoryPage handle worker work info, 30d summary, and history modal", async () => {
  // 1. Work date and recruiter formatting
  assert.equal(formatWorkDateVi("2026-10-05"), "05/10/2026");
  assert.equal(formatWorkDateVi("invalid-date"), "Chưa cập nhật");
  assert.equal(formatWorkDateVi(null), "Chưa cập nhật");

  assert.equal(
    formatWorkerRecruiterLabel({
      recruiterDisplayName: "Nguyễn Tuyển Dụng",
      recruiterCode: "TD-01",
      providerType: "hrp",
    }),
    "Nguyễn Tuyển Dụng (TD-01)"
  );
  assert.equal(
    formatWorkerRecruiterLabel({
      recruiterDisplayName: "Nhà Cung Ứng Minh Phát",
      recruiterCode: "VND-09",
      providerType: "vendor",
    }),
    "Nhà Cung Ứng Minh Phát (VND-09) · Vendor"
  );
  assert.equal(
    formatWorkerRecruiterLabel({
      recruiterDisplayName: "44444444-4444-4444-8444-444444444444",
      recruiterCode: null,
      providerType: "hrp",
    }),
    "Chưa cập nhật"
  );

  // 2. Exact integer VND formatting including > Number.MAX_SAFE_INTEGER
  assert.match(
    formatVndAmount("9223372036854775807"),
    /9[.,]223[.,]372[.,]036[.,]854[.,]775[.,]807\s*₫/
  );

  // 3. 30-day summary sanitization
  const valid30d = sanitizeWorker30dSummary({
    window_days: 30,
    window_from_date: "2026-10-01",
    window_to_date: "2026-10-30",
    qualifying_rule: "APPROVED_AND_EVIDENCE_REVIEWED",
    timezone: "Asia/Ho_Chi_Minh",
    total_count: 3,
    total_amount_vnd: "7500000",
  });
  assert.ok(valid30d);
  assert.equal(valid30d?.total_count, 3);
  assert.equal(valid30d?.total_amount_vnd, "7500000");

  assert.equal(sanitizeWorker30dSummary(null), null);
  assert.equal(
    sanitizeWorker30dSummary({
      window_days: 30,
      window_from_date: "invalid",
      window_to_date: "2026-10-30",
      total_count: 1,
      total_amount_vnd: "1000000",
    }),
    null
  );

  // 4. Worker history URL builder & payload parser & page fetcher
  assert.equal(
    buildSalaryAdvanceWorkerHistoryUrl({
      requestId: "11111111-1111-4111-8111-111111111111",
      periodMode: "THIS_MONTH",
    }),
    "/api/salary-advance/requests/11111111-1111-4111-8111-111111111111/worker-history?period_mode=THIS_MONTH&page_size=20"
  );
  assert.equal(
    buildSalaryAdvanceWorkerHistoryUrl({
      requestId: "11111111-1111-4111-8111-111111111111",
      periodMode: "MONTH",
      month: "2026-10",
    }),
    "/api/salary-advance/requests/11111111-1111-4111-8111-111111111111/worker-history?period_mode=MONTH&page_size=20&month=2026-10"
  );
  assert.equal(
    buildSalaryAdvanceWorkerHistoryUrl({
      requestId: "11111111-1111-4111-8111-111111111111",
      periodMode: "CUSTOM_RANGE",
      fromDate: "2026-10-01",
      toDate: "2026-10-30",
    }),
    "/api/salary-advance/requests/11111111-1111-4111-8111-111111111111/worker-history?period_mode=CUSTOM_RANGE&page_size=20&from_date=2026-10-01&to_date=2026-10-30"
  );
  assert.equal(
    buildSalaryAdvanceWorkerHistoryUrl({
      projectId: "PRJ_NORTH",
      workerEntryId: "33333333-3333-4333-8333-333333333333",
      periodMode: "LAST_30_DAYS",
    }),
    "/api/salary-advance/projects/PRJ_NORTH/workers/33333333-3333-4333-8333-333333333333/worker-history?period_mode=LAST_30_DAYS&page_size=20"
  );

  const sampleHistoryPayload = {
    request_id: "11111111-1111-4111-8111-111111111111",
    worker_entry_id: "33333333-3333-4333-8333-333333333333",
    worker_employee_code: "NV001",
    worker_display_name: "Nguyễn Văn An",
    period_mode: "THIS_MONTH",
    month: null,
    from_date: "2026-10-01",
    to_date: "2026-10-31",
    qualifying_rule: "APPROVED_AND_EVIDENCE_REVIEWED",
    timezone: "Asia/Ho_Chi_Minh",
    total_count: 2,
    total_amount_vnd: "4500000",
    has_more: false,
    next_cursor: null,
    items: [
      {
        request_id: "11111111-1111-4111-8111-111111111111",
        project_id: "PRJ_NORTH",
        project_display_name: "Dự án Bắc",
        worker_entry_id: "33333333-3333-4333-8333-333333333333",
        worker_employee_code: "NV001",
        worker_display_name: "Nguyễn Văn An",
        effective_date: "2026-10-25",
        effective_at: "2026-10-25T10:00:00Z",
        requested_amount_vnd: "2500000",
        payment_method: "CASH",
        initial_content: "Ứng lương đợt 1",
        request_state: "APPROVED",
        evidence_review_state: "REVIEWED",
        created_by_display_name: "Trần QLDA",
        decided_by_display_name: "Lê Kế Toán",
        decided_at: "2026-10-25T09:00:00Z",
        evidence_reviewed_by_display_name: "Lê Kế Toán",
        evidence_reviewed_at: "2026-10-25T10:00:00Z",
        created_at: "2026-10-25T08:00:00Z",
      },
    ],
  };

  const parsedHistory = parseSalaryAdvanceWorkerHistoryPayload(sampleHistoryPayload);
  assert.equal(parsedHistory.ok, true);

  const parsedPreCreateHistory = parseSalaryAdvanceWorkerHistoryPayload({
    ...sampleHistoryPayload,
    request_id: null,
  });
  assert.equal(parsedPreCreateHistory.ok, true);
  if (parsedPreCreateHistory.ok) {
    assert.equal(parsedPreCreateHistory.data.request_id, null);
  }

  const tracker = createLatestRequestTracker();
  const ticket = tracker.begin();
  const fetchedHistory = await fetchSalaryAdvanceWorkerHistoryPage({
    requestId: "11111111-1111-4111-8111-111111111111",
    periodMode: "THIS_MONTH",
    ticket,
    fetchImpl: async () =>
      new Response(JSON.stringify({ ok: true, data: sampleHistoryPayload }), {
        status: 200,
      }),
  });
  assert.equal(fetchedHistory.status, "success");
  if (fetchedHistory.status === "success") {
    assert.equal(fetchedHistory.data.total_count, 2);
    assert.equal(fetchedHistory.data.total_amount_vnd, "4500000");
    assert.equal(fetchedHistory.data.items.length, 1);
  }

  const preCreateTicket = tracker.begin();
  const fetchedPreCreateHistory = await fetchSalaryAdvanceWorkerHistoryPage({
    projectId: "PRJ_NORTH",
    workerEntryId: "33333333-3333-4333-8333-333333333333",
    periodMode: "LAST_30_DAYS",
    ticket: preCreateTicket,
    fetchImpl: async (url) => {
      assert.match(
        String(url),
        /\/api\/salary-advance\/projects\/PRJ_NORTH\/workers\/33333333-3333-4333-8333-333333333333\/worker-history\?period_mode=LAST_30_DAYS/
      );
      return new Response(
        JSON.stringify({
          ok: true,
          data: { ...sampleHistoryPayload, request_id: null },
        }),
        { status: 200 }
      );
    },
  });
  assert.equal(fetchedPreCreateHistory.status, "success");
  if (fetchedPreCreateHistory.status === "success") {
    assert.equal(fetchedPreCreateHistory.data.request_id, null);
    assert.equal(fetchedPreCreateHistory.data.total_count, 2);
  }
});

test("multi-photo evidence upload enforces max 5 photos per submission cycle, resets quota after retake, and chains versions sequentially", async () => {
  assert.equal(SALARY_ADVANCE_MAX_EVIDENCE_PHOTOS, 5);

  const mkFile = (idx, type = "image/jpeg", size = 1024) =>
    Object.assign(new Blob([new Uint8Array(size)], { type }), {
      name: `photo-${idx}.jpg`,
    });

  assert.equal(validateEvidenceFilesPreflight([], 0).ok, false);
  assert.equal(
    validateEvidenceFilesPreflight([mkFile(1), mkFile(2), mkFile(3), mkFile(4), mkFile(5)], 0).ok,
    true
  );
  assert.equal(
    validateEvidenceFilesPreflight([mkFile(1), mkFile(2), mkFile(3), mkFile(4), mkFile(5), mkFile(6)], 0).ok,
    false
  );
  assert.equal(validateEvidenceFilesPreflight([mkFile(1), mkFile(2)], 4).ok, false);
  assert.equal(validateEvidenceFilesPreflight([mkFile(1)], 4).ok, true);
  assert.equal(validateEvidenceFilesPreflight([mkFile(1)], 5).ok, false);

  // countCurrentCycleEvidencePhotos resets after latest EVIDENCE_RETAKE_REQUESTED event
  const detailBeforeRetake = {
    evidence_versions: [
      { event_id: "ev-1", evidence_version: 1 },
      { event_id: "ev-2", evidence_version: 2 },
    ],
    events: [
      { event_id: "ev-1", event_seq: 2, event_type: "EVIDENCE_UPLOADED" },
      { event_id: "ev-2", event_seq: 3, event_type: "EVIDENCE_UPLOADED" },
    ],
  };
  assert.equal(countCurrentCycleEvidencePhotos(detailBeforeRetake), 2);

  const detailAfterRetake = {
    evidence_versions: [
      { event_id: "ev-1", evidence_version: 1 },
      { event_id: "ev-2", evidence_version: 2 },
      { event_id: "ev-4", evidence_version: 3 },
    ],
    events: [
      { event_id: "ev-1", event_seq: 2, event_type: "EVIDENCE_UPLOADED" },
      { event_id: "ev-2", event_seq: 3, event_type: "EVIDENCE_UPLOADED" },
      { event_id: "ev-3", event_seq: 4, event_type: "EVIDENCE_RETAKE_REQUESTED" },
      { event_id: "ev-4", event_seq: 5, event_type: "EVIDENCE_UPLOADED" },
    ],
  };
  assert.equal(countCurrentCycleEvidencePhotos(detailAfterRetake), 1);

  // uploadSalaryAdvanceEvidenceBatch chains expectedVersion 3 -> 4 -> 5 across 3 photos
  const reservedVersions = [];
  let currentServerVersion = 3;
  const progressCalls = [];
  const batchRes = await uploadSalaryAdvanceEvidenceBatch({
    requestId: "11111111-1111-4111-8111-111111111111",
    expectedVersion: 3,
    files: [mkFile(1), mkFile(2), mkFile(3)],
    captionNote: "Đã trao tiền mặt",
    computeSha256Hex: async () => "a".repeat(64),
    onProgress: (cur, tot) => progressCalls.push(`${cur}/${tot}`),
    fetchImpl: async (url, init) => {
      const urlStr = String(url);
      if (urlStr.endsWith("/evidence/reserve")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        reservedVersions.push(body.expected_version);
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              upload_id: `upl-${reservedVersions.length}`,
              expected_version: body.expected_version,
              upload: { url: "https://storage.local/put", method: "PUT", headers: {} },
            },
          }),
          { status: 200 }
        );
      }
      if (urlStr === "https://storage.local/put") {
        return new Response(null, { status: 200 });
      }
      if (urlStr.endsWith("/finalize")) {
        currentServerVersion += 1;
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              request: makeRequestSummary({ version: currentServerVersion }),
              events: [],
              evidence_versions: [],
            },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${urlStr}`);
    },
  });

  assert.equal(batchRes.ok, true);
  if (batchRes.ok) {
    assert.equal(batchRes.uploadedCount, 3);
    assert.equal(batchRes.data.request.version, 6);
  }
  assert.deepEqual(reservedVersions, [3, 4, 5]);
  assert.deepEqual(progressCalls, ["1/3", "2/3", "3/3"]);
});

test("buildSalaryAdvanceHistoryEvidencePreviewUrl builds private preview URLs for completed advances with evidence", () => {
  assert.equal(
    buildSalaryAdvanceHistoryEvidencePreviewUrl({
      request_id: "11111111-1111-4111-8111-111111111111",
      current_evidence_version: 2,
    }),
    "/api/salary-advance/requests/11111111-1111-4111-8111-111111111111/evidence/preview?version=2"
  );
  assert.equal(
    buildSalaryAdvanceHistoryEvidencePreviewUrl({
      request_id: "11111111-1111-4111-8111-111111111111",
      current_evidence_version: null,
    }),
    null
  );
  assert.equal(
    buildSalaryAdvanceHistoryEvidencePreviewUrl({
      request_id: "11111111-1111-4111-8111-111111111111",
      current_evidence_version: 0,
    }),
    null
  );
  assert.equal(buildSalaryAdvanceHistoryEvidencePreviewUrl(null), null);
  assert.equal(
    buildSalaryAdvanceWorkerBankQrPreviewUrl(
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222"
    ),
    "/api/salary-advance/requests/11111111-1111-4111-8111-111111111111/bank-qr?doc=22222222-2222-4222-8222-222222222222"
  );
  assert.equal(buildSalaryAdvanceWorkerBankQrPreviewUrl(""), null);
});

test("Printable salary advance voucher helpers format Vietnamese amount in words, voucher code, date line, URL, and accountant name", () => {
  assert.equal(formatVndAmountInWordsVi(0), "Không đồng.");
  assert.equal(formatVndAmountInWordsVi(null), "Không đồng.");
  assert.equal(formatVndAmountInWordsVi("500000"), "Năm trăm nghìn đồng chẵn.");
  assert.equal(formatVndAmountInWordsVi("1000000"), "Một triệu đồng chẵn.");
  assert.equal(
    formatVndAmountInWordsVi("1005000"),
    "Một triệu không trăm lẻ năm nghìn đồng chẵn."
  );
  assert.equal(
    formatVndAmountInWordsVi("1215000"),
    "Một triệu hai trăm mười lăm nghìn đồng chẵn."
  );
  assert.equal(
    formatVndAmountInWordsVi("1221000"),
    "Một triệu hai trăm hai mươi mốt nghìn đồng chẵn."
  );
  assert.equal(
    formatVndAmountInWordsVi("2500000"),
    "Hai triệu năm trăm nghìn đồng chẵn."
  );
  assert.equal(
    formatVndAmountInWordsVi("1000000000"),
    "Một tỷ đồng chẵn."
  );
  assert.equal(
    formatVndAmountInWordsVi("1000005000"),
    "Một tỷ không trăm lẻ năm nghìn đồng chẵn."
  );

  assert.equal(
    formatSalaryAdvanceVoucherCode("11111111-2222-4333-8444-555555555555"),
    "UL-11111111"
  );
  assert.equal(
    buildSalaryAdvancePrintVoucherUrl("11111111-2222-4333-8444-555555555555"),
    "/salary-advances/11111111-2222-4333-8444-555555555555/print"
  );
  assert.equal(
    formatVietnamDateLineVi("2026-12-25T10:15:00Z"),
    "Ngày 25 tháng 12 năm 2026"
  );
  assert.equal(
    formatVietnamDateLineVi(null),
    "Ngày …… tháng …… năm …………"
  );

  assert.equal(
    resolveSalaryAdvanceVoucherAccountantName({
      disbursed_by_display_name: "Trần Kế Toán Chi",
      decided_by_display_name: "Lê Kế Toán Duyệt",
      current_project_accountant: {
        app_user_id: "55555555-5555-4555-8555-555555555555",
        display_name: "Nguyễn Kế Toán Dự Án",
      },
    }),
    "Trần Kế Toán Chi"
  );
  assert.equal(
    resolveSalaryAdvanceVoucherAccountantName({
      disbursed_by_display_name: null,
      decided_by_display_name: null,
      current_project_accountant: {
        app_user_id: "55555555-5555-4555-8555-555555555555",
        display_name: "Nguyễn Kế Toán Dự Án",
      },
    }),
    "Nguyễn Kế Toán Dự Án"
  );
  assert.equal(
    resolveSalaryAdvanceVoucherAccountantName({
      disbursed_by_display_name: null,
      decided_by_display_name: null,
      current_project_accountant: null,
    }),
    null
  );
});

test("Salary advance queue auto-hides completed items by default, bypasses when searching/filtering terminal states, and paginates with compact page numbers", () => {
  const sample = [
    // Active items
    {
      id: "1",
      request_state: "OPEN",
      evidence_review_state: "NOT_UPLOADED",
      payment_method: "CASH",
      disbursed_at: null,
    },
    {
      id: "2",
      request_state: "APPROVED",
      evidence_review_state: "NOT_UPLOADED",
      payment_method: "CASH",
      disbursed_at: "2026-12-25T10:00:00Z", // CASH still awaiting handover photo
    },
    {
      id: "3",
      request_state: "APPROVED",
      evidence_review_state: "PENDING_REVIEW",
      payment_method: "BANK_TRANSFER",
      disbursed_at: null,
    },
    // Completed items
    {
      id: "4",
      request_state: "APPROVED",
      evidence_review_state: "REVIEWED",
      payment_method: "CASH",
      disbursed_at: "2026-12-25T10:00:00Z",
      current_evidence: {
        evidence_version: 1,
        evidence_kind: "CASH_HANDOVER_PHOTO",
        mime_type: "image/jpeg",
        size_bytes: 1024,
        checksum_sha256: "a".repeat(64),
        uploaded_by_user_id: "u1",
        uploaded_by_display_name: "PM",
        uploaded_at: "2026-12-25T10:05:00Z",
      },
    },
    {
      id: "5",
      request_state: "APPROVED",
      evidence_review_state: "REVIEWED",
      payment_method: "BANK_TRANSFER",
      disbursed_at: "2026-12-25T10:00:00Z",
      current_evidence: {
        evidence_version: 1,
        evidence_kind: "BANK_TRANSFER_RECEIPT",
        mime_type: "image/jpeg",
        size_bytes: 1024,
        checksum_sha256: "b".repeat(64),
        uploaded_by_user_id: "u2",
        uploaded_by_display_name: "KT",
        uploaded_at: "2026-12-25T10:01:00Z",
      },
    },
    {
      id: "6",
      request_state: "REJECTED",
      evidence_review_state: "NOT_UPLOADED",
      payment_method: "CASH",
      disbursed_at: null,
    },
    {
      id: "7",
      request_state: "WITHDRAWN",
      evidence_review_state: "NOT_UPLOADED",
      payment_method: "CASH",
      disbursed_at: null,
    },
  ];

  // Disbursed BANK_TRANSFER without any bill stays visible so disburser can upload forgotten bill
  assert.equal(
    isSalaryAdvanceRequestCompleted({
      request_state: "APPROVED",
      evidence_review_state: "NOT_UPLOADED",
      payment_method: "BANK_TRANSFER",
      disbursed_at: "2026-12-25T10:00:00Z",
      current_evidence: null,
      disbursement_batch: null,
    }),
    false
  );

  // Disbursed BANK_TRANSFER still PENDING_REVIEW must NOT be hidden as completed
  assert.equal(
    isSalaryAdvanceRequestCompleted({
      request_state: "APPROVED",
      evidence_review_state: "PENDING_REVIEW",
      payment_method: "BANK_TRANSFER",
      disbursed_at: "2026-12-25T10:00:00Z",
      current_evidence: {
        evidence_version: 1,
        evidence_kind: "BANK_TRANSFER_RECEIPT",
        mime_type: "image/jpeg",
        size_bytes: 1024,
        checksum_sha256: "b".repeat(64),
        uploaded_by_user_id: "u2",
        uploaded_by_display_name: "KT",
        uploaded_at: "2026-12-25T10:01:00Z",
      },
      disbursement_batch: null,
    }),
    false
  );

  assert.equal(isSalaryAdvanceRequestCompleted(sample[0]), false);
  assert.equal(isSalaryAdvanceRequestCompleted(sample[1]), false);
  assert.equal(isSalaryAdvanceRequestCompleted(sample[2]), false);
  assert.equal(isSalaryAdvanceRequestCompleted(sample[3]), true);
  assert.equal(isSalaryAdvanceRequestCompleted(sample[4]), true);
  assert.equal(isSalaryAdvanceRequestCompleted(sample[5]), true);
  assert.equal(isSalaryAdvanceRequestCompleted(sample[6]), true);

  assert.equal(
    shouldAutoHideCompletedRequests({
      hideCompleted: true,
      requestStateFilter: "ALL",
      evidenceStateFilter: "ALL",
      appliedSearch: "",
    }),
    true
  );
  assert.equal(
    shouldAutoHideCompletedRequests({
      hideCompleted: true,
      requestStateFilter: "REJECTED",
      evidenceStateFilter: "ALL",
      appliedSearch: "",
    }),
    false
  );
  assert.equal(
    shouldAutoHideCompletedRequests({
      hideCompleted: true,
      requestStateFilter: "ALL",
      evidenceStateFilter: "REVIEWED",
      appliedSearch: "",
    }),
    false
  );
  assert.equal(
    shouldAutoHideCompletedRequests({
      hideCompleted: true,
      requestStateFilter: "ALL",
      evidenceStateFilter: "ALL",
      appliedSearch: "Nguyen",
    }),
    false
  );

  // Default hides 4 completed items, leaving 3 active items across 2 pages of size 2
  const hiddenView = filterAndPaginateSalaryAdvanceRequests({
    requests: sample,
    hideCompleted: true,
    requestStateFilter: "ALL",
    evidenceStateFilter: "ALL",
    appliedSearch: "",
    page: 1,
    pageSize: 2,
  });
  assert.equal(hiddenView.completedCount, 4);
  assert.equal(hiddenView.autoHidingCompleted, true);
  assert.equal(hiddenView.totalVisible, 3);
  assert.equal(hiddenView.totalPages, 2);
  assert.deepEqual(
    hiddenView.pageItems.map((x) => x.id),
    ["1", "2"]
  );
  assert.equal(hiddenView.rangeStart, 1);
  assert.equal(hiddenView.rangeEnd, 2);

  // Showing completed exposes all 7 items
  const allView = filterAndPaginateSalaryAdvanceRequests({
    requests: sample,
    completionFilter: "ALL",
    requestStateFilter: "ALL",
    evidenceStateFilter: "ALL",
    appliedSearch: "",
    page: 99, // clamped to last page
    pageSize: 3,
  });
  assert.equal(allView.pendingCount, 3);
  assert.equal(allView.completedCount, 4);
  assert.equal(allView.totalVisible, 7);
  assert.equal(allView.totalPages, 3);
  assert.equal(allView.safePage, 3);
  assert.deepEqual(
    allView.pageItems.map((x) => x.id),
    ["7"]
  );

  // COMPLETED filter exposes only the 4 completed items
  const completedOnlyView = filterAndPaginateSalaryAdvanceRequests({
    requests: sample,
    completionFilter: "COMPLETED",
    requestStateFilter: "ALL",
    evidenceStateFilter: "ALL",
    appliedSearch: "",
    page: 1,
    pageSize: 10,
  });
  assert.equal(completedOnlyView.totalVisible, 4);
  assert.deepEqual(
    completedOnlyView.pageItems.map((x) => x.id),
    ["4", "5", "6", "7"]
  );

  // Role-scoped completion: Disbursing Accountant finishes once disbursed + bill attached,
  // while Project Accountant & PM keep seeing it until REVIEWED.
  assert.equal(
    resolveSalaryAdvanceQueueRoleMode({
      tabId: "accountant",
      isDisbursingAccountant: true,
      isProjectAccountant: false,
    }),
    "DISBURSING_ONLY"
  );
  assert.equal(
    resolveSalaryAdvanceQueueRoleMode({
      tabId: "accountant",
      isDisbursingAccountant: false,
      isProjectAccountant: true,
    }),
    "PROJECT_ACCOUNTANT"
  );
  assert.equal(
    resolveSalaryAdvanceQueueRoleMode({
      tabId: "pm",
      isDisbursingAccountant: false,
      isProjectAccountant: false,
    }),
    "PM"
  );

  const disbursedWithBillAwaitingReview = {
    request_state: "APPROVED",
    evidence_review_state: "PENDING_REVIEW",
    payment_method: "CASH",
    disbursed_at: "2026-12-29T10:00:00Z",
    current_evidence: {
      evidence_version: 1,
      evidence_kind: "CASH_HANDOVER_PHOTO",
      mime_type: "image/jpeg",
      size_bytes: 1024,
      checksum_sha256: "c".repeat(64),
      uploaded_by_user_id: "u-disburser",
      uploaded_by_display_name: "KT Chi Tiền",
      uploaded_at: "2026-12-29T10:01:00Z",
    },
    disbursement_batch: null,
  };
  assert.equal(
    isSalaryAdvanceRequestCompleted(
      disbursedWithBillAwaitingReview,
      "DISBURSING_ONLY"
    ),
    true
  );
  assert.equal(
    isSalaryAdvanceRequestCompleted(
      disbursedWithBillAwaitingReview,
      "PROJECT_ACCOUNTANT"
    ),
    false
  );
  assert.equal(
    isSalaryAdvanceRequestCompleted(disbursedWithBillAwaitingReview, "PM"),
    false
  );

  // Disbursing Accountant bill upload is optional: disbursed request without bill still moves
  // to "Đã chi xong" for DISBURSING_ONLY, while remaining pending for PM / Project Accountant until REVIEWED.
  const disbursedWithoutBill = {
    request_state: "APPROVED",
    evidence_review_state: "NOT_UPLOADED",
    payment_method: "CASH",
    disbursed_at: "2026-12-29T10:00:00Z",
    current_evidence: null,
    disbursement_batch: null,
  };
  assert.equal(
    isSalaryAdvanceRequestCompleted(disbursedWithoutBill, "DISBURSING_ONLY"),
    true
  );
  assert.equal(
    isSalaryAdvanceRequestCompleted(disbursedWithoutBill, "PROJECT_ACCOUNTANT"),
    false
  );
  assert.equal(
    isSalaryAdvanceRequestCompleted(disbursedWithoutBill, "PM"),
    false
  );
  assert.equal(
    isSalaryAdvanceRequestCompleted(
      {
        ...disbursedWithoutBill,
        evidence_review_state: "REVIEWED",
      },
      "SUPERVISORY"
    ),
    true
  );

  // Compact numbered pagination tokens
  assert.deepEqual(buildCompactPageNumbers(1, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(buildCompactPageNumbers(1, 10), [1, 2, "ellipsis", 10]);
  assert.deepEqual(buildCompactPageNumbers(5, 10), [
    1,
    "ellipsis",
    4,
    5,
    6,
    "ellipsis",
    10,
  ]);
  assert.deepEqual(buildCompactPageNumbers(10, 10), [1, "ellipsis", 9, 10]);
  assert.equal(SALARY_ADVANCE_LIST_PAGE_SIZE, 10);
});

test("buildSalaryAdvanceDecisionGuide highlights exact step and checklist for reviewer across workflow states", () => {
  const openGuide = buildSalaryAdvanceDecisionGuide(
    {
      request_state: "OPEN",
      evidence_review_state: "NOT_UPLOADED",
      payment_method: "BANK_TRANSFER",
      disbursed_at: null,
      can_confirm_disbursed: false,
    },
    {
      canApprove: true,
      canProvideInfo: false,
      canUploadEvidence: false,
      canReviewEvidence: false,
    }
  );
  assert.match(openGuide.headline, /Bước 1\/3/);
  assert.equal(openGuide.steps[0].status, "current");
  assert.equal(openGuide.steps[1].status, "pending");

  const disburseGuide = buildSalaryAdvanceDecisionGuide(
    {
      request_state: "APPROVED",
      evidence_review_state: "NOT_UPLOADED",
      payment_method: "BANK_TRANSFER",
      disbursed_at: null,
      can_confirm_disbursed: true,
    },
    {
      canApprove: false,
      canProvideInfo: false,
      canUploadEvidence: true,
      canReviewEvidence: false,
    }
  );
  assert.match(disburseGuide.headline, /Bước 2\/3/);
  assert.equal(disburseGuide.steps[0].status, "done");
  assert.equal(disburseGuide.steps[1].status, "current");
  assert.match(disburseGuide.checklist, /Xác nhận đã chi tiền/);

  const doneGuide = buildSalaryAdvanceDecisionGuide(
    {
      request_state: "APPROVED",
      evidence_review_state: "NOT_UPLOADED",
      payment_method: "BANK_TRANSFER",
      disbursed_at: "2026-12-25T10:00:00Z",
      can_confirm_disbursed: false,
    },
    {
      canApprove: false,
      canProvideInfo: false,
      canUploadEvidence: false,
      canReviewEvidence: false,
    }
  );
  assert.equal(doneGuide.tone, "success");
  assert.deepEqual(
    doneGuide.steps.map((s) => s.status),
    ["done", "done", "done"]
  );
});

test("buildSalaryAdvanceBatchPrintUrl and filterSalaryAdvanceBatchPrintRows build filter URLs, sum BigInt totals, and enforce batch cap", () => {
  const url = buildSalaryAdvanceBatchPrintUrl({
    queue: "ACCOUNTANT",
    projectFilter: "PRJ_NORTH",
    createdByFilter: "55555555-5555-4555-8555-555555555555",
    requestStateFilter: "APPROVED",
    paymentMethodFilter: "CASH",
    executedOnly: true,
    fromDate: "2026-12-01",
    toDate: "2026-12-25",
    search: "Nguyen",
    includeCover: true,
  });
  assert.match(url, /^\/salary-advances\/print-batch\?/);
  assert.match(url, /queue=ACCOUNTANT/);
  assert.match(url, /project_id=PRJ_NORTH/);
  assert.match(url, /payment_method=CASH/);
  assert.match(url, /executed_only=1/);
  assert.match(url, /from_date=2026-12-01/);
  assert.match(url, /to_date=2026-12-25/);
  assert.match(url, /include_cover=1/);

  const rows = [
    {
      request_id: "r1",
      request_state: "APPROVED",
      payment_method: "CASH",
      requested_amount_vnd: "2000000",
      created_at: "2026-12-25T05:00:00Z", // 2026-12-25 VN
    },
    {
      request_id: "r2",
      request_state: "OPEN",
      payment_method: "CASH",
      requested_amount_vnd: "1000000",
      created_at: "2026-12-25T05:00:00Z",
    },
    {
      request_id: "r3",
      request_state: "APPROVED",
      payment_method: "BANK_TRANSFER",
      requested_amount_vnd: "3500000",
      created_at: "2026-12-25T05:00:00Z",
    },
    {
      request_id: "r4",
      request_state: "APPROVED",
      payment_method: "CASH",
      requested_amount_vnd: "1500000",
      created_at: "2026-11-15T05:00:00Z", // outside Dec
    },
  ];

  const filtered = filterSalaryAdvanceBatchPrintRows(rows, {
    executedOnly: true,
    paymentMethodFilter: "CASH",
    fromDate: "2026-12-01",
    toDate: "2026-12-25",
  });
  assert.deepEqual(
    filtered.items.map((x) => x.request_id),
    ["r1"]
  );
  assert.equal(filtered.totalAmountVnd, "2000000");
  assert.equal(filtered.truncated, false);

  const allDec = filterSalaryAdvanceBatchPrintRows(rows, {
    executedOnly: true,
    paymentMethodFilter: "ALL",
    fromDate: "2026-12-01",
    toDate: "2026-12-25",
    maxRows: 1,
  });
  assert.equal(allDec.items.length, 1);
  assert.equal(allDec.totalMatched, 2);
  assert.equal(allDec.truncated, true);
  assert.equal(MAX_SALARY_ADVANCE_BATCH_PRINT_ROWS, 100);
});

test("salaryAdvanceErrorMessage distinguishes network disconnects from server unavailable errors", () => {
  const netMsg = salaryAdvanceErrorMessage("SALARY_ADVANCE_NETWORK_ERROR");
  const srvMsg = salaryAdvanceErrorMessage("SALARY_ADVANCE_UNAVAILABLE");
  assert.match(netMsg, /Không kết nối được tới máy chủ/);
  assert.match(srvMsg, /Hệ thống tạm thời chưa xử lý được yêu cầu/);
  assert.notEqual(netMsg, srvMsg);
});

test("QR-only worker (BANK_QR uploaded without text bank fields) is eligible for BANK_TRANSFER", () => {
  const qrWorker = {
    worker_entry_id: "0612c52a-ef96-4734-94b2-8db483909fe4",
    employee_code: "hrp-2026-005460",
    display_name: "Đằng Minh Chiến",
    first_work_date: "2026-12-10",
    has_portrait: false,
    employment_status: "ON",
    active_on_project_count: 1,
    has_duplicate_cccd: false,
    is_eligible: true,
    is_borrowed_id: false,
    bank_transfer_eligible: true,
    bank_ineligible_reason: null,
    bank_account: {
      has_bank_account: true,
      bank_id: null,
      institution_name: "Chuyển khoản qua mã QR",
      account_number: "Theo ảnh mã QR",
      account_number_masked: "Theo ảnh mã QR",
      account_holder_name: "Đằng Minh Chiến",
      is_self_owned: true,
      is_qr_only: true,
    },
  };

  const view = describeWorkerBankTransferEligibility(qrWorker);
  assert.equal(view.canUseBankTransfer, true);
  assert.equal(view.hasBankAccount, true);
  assert.equal(view.isSelfOwned, true);
  assert.equal(view.tone, "success");
  assert.equal(view.statusLabel, "Hợp lệ (Chuyển khoản qua ảnh mã QR)");
  assert.equal(view.blockingMessage, null);

  const draft = validateCreateSalaryAdvanceDraft({
    projectId: "SUNWAY",
    hasActiveAccountant: true,
    workerEntryId: qrWorker.worker_entry_id,
    selectedWorker: qrWorker,
    requestedAmountRaw: "1000000",
    paymentMethod: "BANK_TRANSFER",
    initialContent: "Ứng lương chuyển khoản qua QR ZaloPay",
  });
  assert.equal(draft.ok, true);
});

test("resolveTransitionDisbursementUiState gates Bill CK / Phiếu chi upload behind the 'Xác nhận đã chi tiền' checkbox on APPROVE and CONFIRM_DISBURSED", () => {
  // 1. Non-disbursement actions (REJECT / REQUEST_INFO / WITHDRAW) hide the disbursement section
  for (const action of ["REJECT", "REQUEST_INFO", "PROVIDE_INFO", "WITHDRAW", "MARK_HANDLED_EXTERNALLY"]) {
    const state = resolveTransitionDisbursementUiState({
      action,
      paymentMethod: "BANK_TRANSFER",
      confirmDisbursedChecked: false,
      selectedFileCount: 0,
      remainingEvidenceSlots: 5,
      defaultSubmitLabel: "Xác nhận",
    });
    assert.equal(state.showDisbursementSection, false);
    assert.equal(state.uploadButtonEnabled, false);
    assert.equal(state.submitBlockedByCheckbox, false);
    assert.equal(state.submitLabel, "Xác nhận");
  }

  // 1b. APPROVE for a Project Accountant who is NOT a Disbursing Accountant hides disbursement & upload completely
  const approveProjectAccountantOnly = resolveTransitionDisbursementUiState({
    action: "APPROVE",
    paymentMethod: "CASH",
    canDisburse: false,
    confirmDisbursedChecked: false,
    selectedFileCount: 0,
    remainingEvidenceSlots: 5,
    defaultSubmitLabel: "Xác nhận chấp thuận",
  });
  assert.equal(approveProjectAccountantOnly.showDisbursementSection, false);
  assert.equal(approveProjectAccountantOnly.uploadButtonEnabled, false);
  assert.equal(approveProjectAccountantOnly.submitBlockedByCheckbox, false);
  assert.equal(approveProjectAccountantOnly.submitLabel, "Xác nhận chấp thuận");

  // 2. APPROVE unchecked (dual-role Disbursing Accountant): upload disabled, submit NOT blocked
  const approveUnchecked = resolveTransitionDisbursementUiState({
    action: "APPROVE",
    paymentMethod: "BANK_TRANSFER",
    canDisburse: true,
    confirmDisbursedChecked: false,
    selectedFileCount: 0,
    remainingEvidenceSlots: 5,
    defaultSubmitLabel: "Xác nhận chấp thuận",
  });
  assert.equal(approveUnchecked.showDisbursementSection, true);
  assert.equal(approveUnchecked.requireDisbursedCheckboxToSubmit, false);
  assert.equal(approveUnchecked.uploadButtonEnabled, false);
  assert.equal(approveUnchecked.submitBlockedByCheckbox, false);
  assert.equal(approveUnchecked.submitLabel, "Xác nhận chấp thuận");

  // 3. APPROVE checked (dual-role Disbursing Accountant, no files): upload enabled, label reflects chained disburse
  const approveCheckedNoFile = resolveTransitionDisbursementUiState({
    action: "APPROVE",
    paymentMethod: "BANK_TRANSFER",
    canDisburse: true,
    confirmDisbursedChecked: true,
    selectedFileCount: 0,
    remainingEvidenceSlots: 5,
    defaultSubmitLabel: "Xác nhận chấp thuận",
  });
  assert.equal(approveCheckedNoFile.uploadButtonEnabled, true);
  assert.equal(approveCheckedNoFile.submitBlockedByCheckbox, false);
  assert.equal(approveCheckedNoFile.uploadButtonLabel, "Tải lên Bill CK / Phiếu chi");
  assert.equal(approveCheckedNoFile.submitLabel, "Chấp thuận & Xác nhận đã chi tiền");

  // 4. APPROVE checked (dual-role Disbursing Accountant, CASH + 1 file): upload enabled with CASH label & dynamic submit label
  const approveCheckedWithFile = resolveTransitionDisbursementUiState({
    action: "APPROVE",
    paymentMethod: "CASH",
    canDisburse: true,
    confirmDisbursedChecked: true,
    selectedFileCount: 1,
    remainingEvidenceSlots: 5,
    defaultSubmitLabel: "Xác nhận chấp thuận",
  });
  assert.equal(approveCheckedWithFile.uploadButtonEnabled, true);
  assert.equal(approveCheckedWithFile.uploadButtonLabel, "Chọn thêm ảnh Bill CK / Phiếu chi");
  assert.equal(approveCheckedWithFile.submitLabel, "Chấp thuận, Xác nhận chi & Tải chứng từ");

  // 5. CONFIRM_DISBURSED unchecked: both upload AND submit are blocked until checkbox ticked
  const confirmUnchecked = resolveTransitionDisbursementUiState({
    action: "CONFIRM_DISBURSED",
    paymentMethod: "CASH",
    confirmDisbursedChecked: false,
    selectedFileCount: 0,
    remainingEvidenceSlots: 5,
    defaultSubmitLabel: "Xác nhận đã chi tiền",
  });
  assert.equal(confirmUnchecked.showDisbursementSection, true);
  assert.equal(confirmUnchecked.requireDisbursedCheckboxToSubmit, true);
  assert.equal(confirmUnchecked.uploadButtonEnabled, false);
  assert.equal(confirmUnchecked.submitBlockedByCheckbox, true);
  assert.equal(confirmUnchecked.uploadButtonLabel, "Tải lên Phiếu chi / Bill CK");

  // 6. CONFIRM_DISBURSED checked (optional upload, 0 files): upload & submit both enabled
  const confirmCheckedNoFile = resolveTransitionDisbursementUiState({
    action: "CONFIRM_DISBURSED",
    paymentMethod: "BANK_TRANSFER",
    confirmDisbursedChecked: true,
    selectedFileCount: 0,
    remainingEvidenceSlots: 5,
    defaultSubmitLabel: "Xác nhận đã chi tiền",
  });
  assert.equal(confirmCheckedNoFile.uploadButtonEnabled, true);
  assert.equal(confirmCheckedNoFile.submitBlockedByCheckbox, false);
  assert.equal(confirmCheckedNoFile.submitLabel, "Xác nhận đã chi tiền");

  // 7. CONFIRM_DISBURSED checked with file attached & quota exhausted: upload disabled, submit enabled
  const confirmQuotaFull = resolveTransitionDisbursementUiState({
    action: "CONFIRM_DISBURSED",
    paymentMethod: "BANK_TRANSFER",
    confirmDisbursedChecked: true,
    selectedFileCount: 5,
    remainingEvidenceSlots: 5,
    defaultSubmitLabel: "Xác nhận đã chi tiền",
  });
  assert.equal(confirmQuotaFull.uploadButtonEnabled, false);
  assert.equal(confirmQuotaFull.submitBlockedByCheckbox, false);
  assert.equal(confirmQuotaFull.submitLabel, "Xác nhận đã chi & Tải chứng từ");
});

test("extractSingleDisbursementAccountantBills surfaces disbursing accountant single bills to all stakeholders while separating PM cash photos", () => {
  const detail = {
    request: {
      request_id: "req-single-bill-1",
      payment_method: "CASH",
    },
    events: [
      {
        event_id: "ev-1",
        event_seq: 1,
        event_type: "EVIDENCE_UPLOADED",
        actor_user_id: "u-quynh",
        actor_display_name: "Nguyễn Thị Thúy Quỳnh",
        actor_role: "PROJECT_ACCOUNTANT",
        from_request_state: "APPROVED",
        to_request_state: "APPROVED",
        from_evidence_review_state: "NOT_UPLOADED",
        to_evidence_review_state: "PENDING_REVIEW",
        message_text: "Phiếu chi tiền mặt",
        evidence_kind: "CASH_HANDOVER_PHOTO",
        evidence_version: 1,
        created_at: "2026-12-29T03:35:00Z",
      },
      {
        event_id: "ev-2",
        event_seq: 2,
        event_type: "EVIDENCE_UPLOADED",
        actor_user_id: "u-qlda",
        actor_display_name: "Đỗ Đức Thuận",
        actor_role: "PROJECT_MANAGER",
        from_request_state: "APPROVED",
        to_request_state: "APPROVED",
        from_evidence_review_state: "PENDING_REVIEW",
        to_evidence_review_state: "PENDING_REVIEW",
        message_text: "Ảnh NLĐ nhận tiền",
        evidence_kind: "CASH_HANDOVER_PHOTO",
        evidence_version: 2,
        created_at: "2026-12-29T03:40:00Z",
      },
      {
        event_id: "ev-3",
        event_seq: 3,
        event_type: "EVIDENCE_UPLOADED",
        actor_user_id: "u-quynh",
        actor_display_name: "Nguyễn Thị Thúy Quỳnh",
        actor_role: "PROJECT_ACCOUNTANT",
        from_request_state: "APPROVED",
        to_request_state: "APPROVED",
        from_evidence_review_state: "PENDING_REVIEW",
        to_evidence_review_state: "PENDING_REVIEW",
        message_text: "Bill CK bổ sung",
        evidence_kind: "CASH_HANDOVER_PHOTO",
        evidence_version: 3,
        created_at: "2026-12-29T03:45:00Z",
      },
    ],
  };

  const bills = extractSingleDisbursementAccountantBills(detail);
  assert.equal(bills.length, 2);
  assert.equal(bills[0].evidenceVersion, 3);
  assert.equal(bills[1].evidenceVersion, 1);
  assert.equal(
    bills[0].previewUrl,
    "/api/salary-advance/requests/req-single-bill-1/evidence/3/preview"
  );
  assert.equal(bills[0].uploadedByDisplayName, "Nguyễn Thị Thúy Quỳnh");

  // Also strictly separates KT (PROJECT_ACCOUNTANT) vs QLDA (PROJECT_MANAGER) on BANK_TRANSFER
  const bankDetail = {
    ...detail,
    request: {
      request_id: "req-single-bill-bank",
      payment_method: "BANK_TRANSFER",
    },
  };
  const bankAcctBills = extractSingleDisbursementAccountantBills(bankDetail);
  const bankQldaPhotos = extractQldaHandoverEvidenceItems(bankDetail);
  assert.equal(bankAcctBills.length, 2);
  assert.deepEqual(
    bankAcctBills.map((b) => b.evidenceVersion),
    [3, 1]
  );
  assert.equal(bankQldaPhotos.length, 1);
  assert.equal(bankQldaPhotos[0].evidenceVersion, 2);
  assert.equal(bankQldaPhotos[0].uploadedByDisplayName, "Đỗ Đức Thuận");
});

"use client";

import { useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { CheckCircle2, FileCheck2, ImagePlus, Layers, Printer, RotateCcw, Scale } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { CatalogFilterCombobox } from "@/components/ui/catalog-filter-combobox";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { VnDateField } from "@/components/ui/vn-date-field";
import type {
  FinancePartnerSafeAccountingPeriod,
  NormalVendorFinanceEntryType,
  VendorFinanceClassifiedContractType,
  VendorFinanceContextProjectOption,
  VendorFinanceDetailSubLedger,
  VendorFinanceEntryProjection,
  VendorFinancePartnerKind,
  VendorFinanceReconciliationProjection,
  VendorFinanceSharedAdvanceMovementProjection,
  VendorFinanceTaxType,
} from "@/lib/vendor-finance/vendor-finance-contract";
import {
  applyRecordEntryDialogDraftEdit,
  applyRecordEntryMutationOutcome,
  attemptCloseRecordEntryDialog,
  buildApplySharedAdvanceOffsetRequest,
  buildApplyVendorSharedAdvanceOffsetUrl,
  buildClassifySubLedgerRequest,
  buildClassifySubLedgerUrl,
  buildCreateReconciliationRequest,
  buildFundSharedAdvanceRequest,
  buildFundVendorSharedAdvanceUrl,
  buildRecordEntryRequest,
  buildRecordPaymentWithOffsetRequest,
  buildRecordVendorPaymentWithOffsetUrl,
  buildRecordVendorRefundRequest,
  buildRecordVendorRefundUrl,
  buildReverseEntryRequest,
  buildReverseEntryUrl,
  buildReverseSharedAdvanceMovementRequest,
  buildReverseVendorSharedAdvanceMovementUrl,
  buildUpdateEntryTaxRequest,
  buildUpdateEntryTaxUrl,
  buildVendorEntriesUrl,
  buildVendorReconciliationsUrl,
  canDismissRecordEntryDialog,
  classifyVendorFinanceError,
  computeReconciliationDifferencePreview,
  computeTaxMinorFromRateBps,
  computeTotalCostMinor,
  CONTRACT_TYPE_BADGE_TONES,
  CONTRACT_TYPE_LABELS_VI,
  createClientIdempotencyKey,
  ENTRY_TYPE_DIRECTION_HINTS_VI,
  ENTRY_TYPE_LABELS_VI,
  formatAggregatedVndMinor,
  formatFileSizeVi,
  formatPartnerKindLabelVi,
  formatSignedVndDelta,
  formatTaxPayeeLabelVi,
  formatTaxRateBpsInputString,
  formatTaxRateBpsPercent,
  formatVietnamDateLabel,
  formatVndMinor,
  isDebtIncreasingEntryType,
  isTaxEligibleEntryType,
  normalizeNonNegativeVndInput,
  normalizePositiveVndInput,
  normalizeSignedVndInput,
  parseApplySharedAdvanceOffsetEnvelope,
  parseClassifySubLedgerEnvelope,
  parseCreateReconciliationEnvelope,
  parseFundSharedAdvanceEnvelope,
  parseRecordEntryEnvelope,
  parseRecordPaymentWithOffsetEnvelope,
  parseRecordVendorRefundEnvelope,
  parseReverseEntryEnvelope,
  parseReverseSharedAdvanceMovementEnvelope,
  parseTaxRatePercentToBps,
  parseUpdateEntryTaxEnvelope,
  reloadLedgerForAmbiguousRetryVerification,
  resolveActiveProjectSubLedgerForRecord,
  SHARED_ADVANCE_MOVEMENT_TYPE_LABELS_VI,
  unlockRecordEntryDialogAfterLedgerReconciliation,
  uploadEvidenceForCommittedTarget,
  validateEvidenceFilePreflight,
  validateUiOptionalDueDate,
  VFIN_UI_CLASSIFIED_CONTRACT_TYPES,
  VFIN_UI_MAX_REASON_LENGTH,
  VFIN_UI_REDACTED_FIELD_LABEL_VI,
  type DialogRecordVendorFinanceEntryType,
  type EvidenceUploadResumeState,
  type ReconciledLedgerSnapshotForAmbiguousRetry,
  type RecordEntryDialogDraftState,
} from "@/lib/vendor-finance/ui-model";

// =============================================================================
// 1. Record Normal Entry Dialog (Project-Scoped + Server-Derived Responsible Accountant + Contract Type)
// =============================================================================
export function RecordVendorEntryDialog({
  open,
  onOpenChange,
  vendorId,
  partnerKind = "VENDOR",
  partnerTaxType = null,
  partnerDefaultTaxRateBps = 0,
  vendorDisplayName,
  vendorActive,
  recordableProjects,
  accountingPeriods = [],
  subLedgers = [],
  currentSharedAdvanceMinor = "0",
  canApplyVendorAdvance = false,
  initialProjectId,
  initialContractType,
  defaultDate,
  allowedEntryTypes,
  initialEntryType,
  onDataChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vendorId: string;
  partnerKind?: VendorFinancePartnerKind;
  partnerTaxType?: VendorFinanceTaxType | null;
  partnerDefaultTaxRateBps?: number;
  vendorDisplayName: string;
  vendorActive: boolean;
  recordableProjects: readonly VendorFinanceContextProjectOption[];
  accountingPeriods?: readonly FinancePartnerSafeAccountingPeriod[];
  subLedgers?: readonly VendorFinanceDetailSubLedger[];
  currentSharedAdvanceMinor?: string;
  canApplyVendorAdvance?: boolean;
  initialProjectId?: string | null;
  initialContractType?: VendorFinanceClassifiedContractType | null;
  defaultDate: string;
  allowedEntryTypes: readonly NormalVendorFinanceEntryType[];
  initialEntryType?: DialogRecordVendorFinanceEntryType;
  onDataChanged: () => void;
}) {
  const partnerLabel = formatPartnerKindLabelVi(partnerKind);
  const descriptionId = useId();
  const projectSelectId = useId();
  const periodSelectId = useId();
  const contractTypeSelectId = useId();
  const typeSelectId = useId();
  const amountInputId = useId();
  const offsetAmountInputId = useId();
  const dateInputId = useId();
  const dueDateInputId = useId();
  const refDocInputId = useId();
  const taxRateInputId = useId();
  const taxAmountInputId = useId();
  const reasonInputId = useId();
  const fileInputId = useId();
  const notify = useNotify();

  const resolvedDefaultProject =
    initialProjectId && recordableProjects.some((p) => p.project_id === initialProjectId)
      ? initialProjectId
      : (recordableProjects[0]?.project_id ?? "");

  const resolvedDefaultContractType: VendorFinanceClassifiedContractType =
    initialContractType && VFIN_UI_CLASSIFIED_CONTRACT_TYPES.includes(initialContractType)
      ? initialContractType
      : "SEASONAL";

  const creatorAllowedEntryTypes: readonly NormalVendorFinanceEntryType[] =
    allowedEntryTypes.filter((t) => t !== "ADVANCE_RECORDED");

  const dialogAllowedEntryTypes: readonly DialogRecordVendorFinanceEntryType[] = (() => {
    const list: DialogRecordVendorFinanceEntryType[] = [...creatorAllowedEntryTypes];
    if (
      (canApplyVendorAdvance || initialEntryType === "ADVANCE_OFFSET_RECORDED") &&
      !list.includes("ADVANCE_OFFSET_RECORDED")
    ) {
      const paymentIdx = list.indexOf("PAYMENT_RECORDED");
      if (paymentIdx >= 0) {
        list.splice(paymentIdx + 1, 0, "ADVANCE_OFFSET_RECORDED");
      } else {
        list.push("ADVANCE_OFFSET_RECORDED");
      }
    }
    return list;
  })();

  const resolvedDefaultType: DialogRecordVendorFinanceEntryType =
    initialEntryType && dialogAllowedEntryTypes.includes(initialEntryType)
      ? initialEntryType
      : (dialogAllowedEntryTypes[0] ?? "DEBT_RECORDED");

  const [projectId, setProjectId] = useState<string>(resolvedDefaultProject);
  const [periodId, setPeriodId] = useState<string>("");
  const [contractType, setContractType] =
    useState<VendorFinanceClassifiedContractType>(resolvedDefaultContractType);
  const [entryType, setEntryType] =
    useState<DialogRecordVendorFinanceEntryType>(resolvedDefaultType);
  const [amountInput, setAmountInput] = useState("");
  const [offsetAmountInput, setOffsetAmountInput] = useState("");
  const [effectiveDate, setEffectiveDate] = useState(defaultDate);
  const [dueDate, setDueDate] = useState("");
  const [referenceDocumentNo, setReferenceDocumentNo] = useState("");
  const [applyTax, setApplyTax] = useState<boolean>(
    () => partnerTaxType !== null && partnerDefaultTaxRateBps > 0,
  );
  const [taxRateInput, setTaxRateInput] = useState<string>(() =>
    formatTaxRateBpsInputString(partnerDefaultTaxRateBps),
  );
  const [taxAmountOverrideInput, setTaxAmountOverrideInput] = useState<string>("");
  const [settleTaxImmediately, setSettleTaxImmediately] = useState<boolean>(false);
  const [reason, setReason] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => createClientIdempotencyKey());
  const [ambiguousRetryLocked, setAmbiguousRetryLocked] = useState(false);
  const [reloadingLedger, setReloadingLedger] = useState(false);
  const [reconciledLedgerSnapshot, setReconciledLedgerSnapshot] =
    useState<ReconciledLedgerSnapshotForAmbiguousRetry | null>(null);

  const [evidenceFile, setEvidenceFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Locked post-commit state if entry succeeded on server, but optional evidence upload failed.
  // In this state, retrying ONLY uploads evidence to `committedEntry.entry_id` — NEVER re-POSTs the entry!
  const [committedEntry, setCommittedEntry] = useState<VendorFinanceEntryProjection | null>(null);
  const [committedOffsetEntry, setCommittedOffsetEntry] =
    useState<VendorFinanceEntryProjection | null>(null);
  const [evidenceResumeState, setEvidenceResumeState] =
    useState<EvidenceUploadResumeState | null>(null);
  const [retryingEvidence, setRetryingEvidence] = useState(false);

  const currentDraftState: RecordEntryDialogDraftState = {
    project_id: projectId,
    period_id: periodId,
    contract_type: contractType,
    entry_type: entryType,
    amount_input: amountInput,
    offset_amount_input: offsetAmountInput,
    effective_date: effectiveDate,
    reason,
    idempotency_key: idempotencyKey,
    ambiguous_retry_locked: ambiguousRetryLocked,
  };

  const syncDraftState = (nextState: RecordEntryDialogDraftState) => {
    setProjectId(nextState.project_id);
    setPeriodId(nextState.period_id ?? "");
    setContractType(nextState.contract_type);
    setEntryType(nextState.entry_type);
    setAmountInput(nextState.amount_input);
    setOffsetAmountInput(nextState.offset_amount_input);
    setEffectiveDate(nextState.effective_date);
    setReason(nextState.reason);
    setIdempotencyKey(nextState.idempotency_key);
    setAmbiguousRetryLocked(nextState.ambiguous_retry_locked);
  };

  const applyDraftEdit = (
    patch: Partial<
      Pick<
        RecordEntryDialogDraftState,
        | "project_id"
        | "period_id"
        | "contract_type"
        | "entry_type"
        | "amount_input"
        | "offset_amount_input"
        | "effective_date"
        | "reason"
      >
    >,
  ) => {
    const nextState = applyRecordEntryDialogDraftEdit(currentDraftState, patch);
    if (nextState.ambiguous_retry_locked) {
      return;
    }
    if (patch.entry_type && !isDebtIncreasingEntryType(patch.entry_type)) {
      setDueDate("");
    }
    syncDraftState(nextState);
    setErrorMsg(null);
  };

  const resetAll = () => {
    setProjectId(resolvedDefaultProject);
    setPeriodId("");
    setContractType(resolvedDefaultContractType);
    setEntryType(resolvedDefaultType);
    setAmountInput("");
    setOffsetAmountInput("");
    setEffectiveDate(defaultDate);
    setDueDate("");
    setReferenceDocumentNo("");
    setApplyTax(partnerTaxType !== null && partnerDefaultTaxRateBps > 0);
    setTaxRateInput(formatTaxRateBpsInputString(partnerDefaultTaxRateBps));
    setTaxAmountOverrideInput("");
    setSettleTaxImmediately(false);
    setReason("");
    setIdempotencyKey(createClientIdempotencyKey());
    setAmbiguousRetryLocked(false);
    setReloadingLedger(false);
    setReconciledLedgerSnapshot(null);
    setEvidenceFile(null);
    setSubmitting(false);
    setErrorMsg(null);
    setCommittedEntry(null);
    setCommittedOffsetEntry(null);
    setEvidenceResumeState(null);
    setRetryingEvidence(false);
  };

  const taxInitKey =
    open && !ambiguousRetryLocked && !committedEntry
      ? `${partnerTaxType ?? "NONE"}:${partnerDefaultTaxRateBps}`
      : "";
  const [prevTaxInitKey, setPrevTaxInitKey] = useState<string>("");
  if (taxInitKey !== "" && taxInitKey !== prevTaxInitKey) {
    setPrevTaxInitKey(taxInitKey);
    setApplyTax(partnerTaxType !== null && partnerDefaultTaxRateBps > 0);
    setTaxRateInput(formatTaxRateBpsInputString(partnerDefaultTaxRateBps));
    setTaxAmountOverrideInput("");
    setSettleTaxImmediately(false);
  } else if (!open && prevTaxInitKey !== "") {
    setPrevTaxInitKey("");
  }

  const selectedProject =
    recordableProjects.find((p) => p.project_id === projectId) ?? null;

  const handleReloadLedgerToVerify = async () => {
    if (submitting || retryingEvidence || reloadingLedger) return;
    setReloadingLedger(true);
    setErrorMsg(null);
    const res = await reloadLedgerForAmbiguousRetryVerification({
      vendor_id: vendorId,
      partner_kind: partnerKind,
      project_id: projectId,
      contract_type: contractType,
      active_accountant_ref: selectedProject?.active_accountant_ref ?? null,
    });
    setReloadingLedger(false);
    if (!res.ok) {
      setErrorMsg(res.message);
      return;
    }
    setReconciledLedgerSnapshot(res.snapshot);
    onDataChanged();
  };

  const handleUnlockAfterLedgerReconcile = () => {
    if (submitting || retryingEvidence || reloadingLedger) return;
    const unlockDecision = unlockRecordEntryDialogAfterLedgerReconciliation(
      currentDraftState,
      reconciledLedgerSnapshot,
      {
        project_id: resolvedDefaultProject,
        contract_type: resolvedDefaultContractType,
        entry_type: resolvedDefaultType,
        effective_date: defaultDate,
      },
    );
    if (!unlockDecision.unlocked) {
      return;
    }
    syncDraftState(unlockDecision.next_state);
    setDueDate("");
    setReferenceDocumentNo("");
    setReconciledLedgerSnapshot(null);
    setEvidenceFile(null);
    setErrorMsg(null);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      if (
        !canDismissRecordEntryDialog({
          submitting,
          retrying_evidence: retryingEvidence,
          reloading_ledger: reloadingLedger,
          ambiguous_retry_locked: ambiguousRetryLocked,
        })
      ) {
        return;
      }
      const closeDecision = attemptCloseRecordEntryDialog(
        currentDraftState,
        {
          project_id: resolvedDefaultProject,
          contract_type: resolvedDefaultContractType,
          entry_type: resolvedDefaultType,
          effective_date: defaultDate,
        },
        {
          submitting,
          retrying_evidence: retryingEvidence,
          reloading_ledger: reloadingLedger,
        },
      );
      if (!closeDecision.allow_close) {
        return;
      }
      resetAll();
    }
    onOpenChange(nextOpen);
  };

  const handleEvidencePick = (file: File | null) => {
    if (!committedEntry && ambiguousRetryLocked) {
      return;
    }
    setErrorMsg(null);
    setEvidenceResumeState(null);
    if (!file) {
      setEvidenceFile(null);
      return;
    }
    const check = validateEvidenceFilePreflight(file);
    if (!check.ok) {
      setEvidenceFile(null);
      setErrorMsg(check.message);
      return;
    }
    setEvidenceFile(file);
  };

  const effectiveNormalAllowedEntryTypes: readonly NormalVendorFinanceEntryType[] =
    !vendorActive || (selectedProject && !selectedProject.active)
      ? creatorAllowedEntryTypes.filter(
          (t) =>
            t === "PAYMENT_RECORDED" ||
            t === "ADJUSTMENT_INCREASE" ||
            t === "ADJUSTMENT_DECREASE",
        )
      : creatorAllowedEntryTypes;
  const effectiveAllowedEntryTypes: readonly DialogRecordVendorFinanceEntryType[] =
    !vendorActive || (selectedProject && !selectedProject.active)
      ? dialogAllowedEntryTypes.filter(
          (t) =>
            t === "PAYMENT_RECORDED" ||
            t === "ADVANCE_OFFSET_RECORDED" ||
            t === "ADJUSTMENT_INCREASE" ||
            t === "ADJUSTMENT_DECREASE",
        )
      : dialogAllowedEntryTypes;

  const isSettlementMode =
    entryType === "PAYMENT_RECORDED" || entryType === "ADVANCE_OFFSET_RECORDED";

  const {
    sub_ledger: activeSubLedger,
    current_payable_minor: currentSubLedgerPayableMinor,
  } = resolveActiveProjectSubLedgerForRecord({
    sub_ledgers: subLedgers,
    project_id: projectId,
    contract_type: contractType,
    active_accountant_ref: selectedProject?.active_accountant_ref ?? null,
  });

  const parsedAmountPreview = normalizePositiveVndInput(amountInput);
  const parsedOffsetAmountPreview = normalizePositiveVndInput(offsetAmountInput);
  const directionHint =
    entryType === "ADVANCE_OFFSET_RECORDED"
      ? {
          deltaSign: "-" as const,
          description:
            "Khấu trừ số dư ứng dùng chung cấp Vendor vào công nợ phải trả của sổ dự án (-).",
        }
      : ENTRY_TYPE_DIRECTION_HINTS_VI[entryType];

  const isOffsetOnlySettlement =
    isSettlementMode &&
    amountInput.trim().length === 0 &&
    offsetAmountInput.trim().length > 0;

  const openAccountingPeriods = accountingPeriods.filter((p) => p.status === "OPEN");
  const isPeriodOptional =
    (entryType === "ADVANCE_OFFSET_RECORDED" && amountInput.trim().length === 0) ||
    isOffsetOnlySettlement;

  const handleSubmitEntry = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (committedEntry || reloadingLedger) {
      return;
    }
    setErrorMsg(null);

    const preflightPayableMinor = ambiguousRetryLocked
      ? null
      : currentSubLedgerPayableMinor;
    const preflightSharedAdvanceMinor = ambiguousRetryLocked
      ? null
      : currentSharedAdvanceMinor;

    if (!isSettlementMode) {
      if (evidenceFile) {
        const check = validateEvidenceFilePreflight(evidenceFile);
        if (!check.ok) {
          setErrorMsg(check.message);
          return;
        }
      }

      let recordTaxOptions: {
        apply_tax?: boolean;
        tax_rate_bps?: number | null;
        tax_amount_input?: string | null;
        settle_tax_immediately?: boolean;
      } = {};
      if (partnerTaxType !== null && isTaxEligibleEntryType(entryType)) {
        if (!applyTax) {
          recordTaxOptions = {
            apply_tax: false,
            tax_rate_bps: 0,
            tax_amount_input: "0",
            settle_tax_immediately: false,
          };
        } else {
          const parsedRate = parseTaxRatePercentToBps(taxRateInput);
          if (!parsedRate.ok) {
            setErrorMsg(parsedRate.message);
            return;
          }
          recordTaxOptions = {
            apply_tax: true,
            tax_rate_bps: parsedRate.bps,
            tax_amount_input:
              taxAmountOverrideInput.trim().length > 0 ? taxAmountOverrideInput : null,
            settle_tax_immediately:
              entryType !== "ADJUSTMENT_DECREASE" ? settleTaxImmediately : false,
          };
        }
      }

      const built = buildRecordEntryRequest({
        partner_kind: partnerKind,
        project_id: projectId,
        period_id: periodId,
        contract_type: contractType,
        entry_type: entryType,
        amount_input: amountInput,
        effective_date: effectiveDate,
        due_date: isDebtIncreasingEntryType(entryType) ? dueDate : null,
        reference_document_no: referenceDocumentNo,
        reason,
        idempotency_key: idempotencyKey,
        allowed_entry_types: effectiveNormalAllowedEntryTypes,
        current_subledger_payable_minor: preflightPayableMinor,
        ...recordTaxOptions,
      });
      if (!built.ok) {
        setErrorMsg(built.message);
        return;
      }

      setSubmitting(true);
      let savedEntry: VendorFinanceEntryProjection;
      try {
        const res = await fetch(buildVendorEntriesUrl(vendorId), {
          method: "POST",
          headers: built.request.headers,
          body: JSON.stringify(built.request.body),
        });
        const json: unknown = await res.json().catch(() => null);

        if (!res.ok) {
          const classified = classifyVendorFinanceError(json, res.status);
          const nextState = applyRecordEntryMutationOutcome(currentDraftState, {
            kind: "http_error",
            http_status: res.status,
            classified,
          });
          syncDraftState(nextState);
          if (nextState.ambiguous_retry_locked) {
            setReconciledLedgerSnapshot(null);
          }
          if (classified.code === "VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE") {
            onDataChanged();
          }
          setErrorMsg(classified.message);
          setSubmitting(false);
          return;
        }

        const parsed = parseRecordEntryEnvelope(json);
        if (!parsed) {
          syncDraftState(
            applyRecordEntryMutationOutcome(currentDraftState, {
              kind: "invalid_ok_envelope",
            }),
          );
          setReconciledLedgerSnapshot(null);
          setErrorMsg(
            "Phản hồi ghi nhận bút toán từ máy chủ không hợp lệ nên chưa rõ kết quả. Dữ liệu và Idempotency-Key đã được giữ nguyên: hãy bấm Thử gửi lại yêu cầu này hoặc Tải lại sổ để đối chiếu trước khi tạo yêu cầu mới.",
          );
          setSubmitting(false);
          return;
        }
        syncDraftState(
          applyRecordEntryMutationOutcome(currentDraftState, { kind: "ok" }),
        );
        setReconciledLedgerSnapshot(null);
        savedEntry = parsed.entry;
      } catch {
        syncDraftState(
          applyRecordEntryMutationOutcome(currentDraftState, {
            kind: "network_error",
          }),
        );
        setReconciledLedgerSnapshot(null);
        setErrorMsg(
          "Mất kết nối mạng hoặc mất phản hồi khi ghi nhận bút toán. Dữ liệu và Idempotency-Key đã được giữ nguyên: hãy bấm Thử gửi lại yêu cầu này hoặc Tải lại sổ để đối chiếu trước khi tạo yêu cầu mới.",
        );
        setSubmitting(false);
        return;
      }

      onDataChanged();

      if (!evidenceFile) {
        setSubmitting(false);
        notify.success({
          title: `Đã ghi nhận ${savedEntry.document_no}`,
          description: `${savedEntry.project_display_name_snapshot ?? savedEntry.project_id} · ${CONTRACT_TYPE_LABELS_VI[savedEntry.contract_type]} · ${ENTRY_TYPE_LABELS_VI[savedEntry.entry_type]} · ${formatVndMinor(savedEntry.amount_minor)}`,
        });
        resetAll();
        onOpenChange(false);
        return;
      }

      const uploadRes = await uploadEvidenceForCommittedTarget({
        target_kind: "ENTRY",
        target_id: savedEntry.entry_id,
        file: evidenceFile,
      });

      setSubmitting(false);

      if (!uploadRes.ok) {
        setCommittedEntry(savedEntry);
        setCommittedOffsetEntry(null);
        setEvidenceResumeState(uploadRes.resumeState);
        setErrorMsg(uploadRes.message);
        return;
      }

      onDataChanged();
      notify.success({
        title: `Đã ghi nhận ${savedEntry.document_no} kèm ảnh bằng chứng`,
        description: `${savedEntry.project_display_name_snapshot ?? savedEntry.project_id} · ${CONTRACT_TYPE_LABELS_VI[savedEntry.contract_type]} · ${ENTRY_TYPE_LABELS_VI[savedEntry.entry_type]} · ${formatVndMinor(savedEntry.amount_minor)}`,
      });
      resetAll();
      onOpenChange(false);
      return;
    }

    // Settlement mode (`PAYMENT_RECORDED` or `ADVANCE_OFFSET_RECORDED`):
    // Two optional money inputs: `amountInput` (Trả tiền TM/CK) and `offsetAmountInput` (Khấu trừ ứng).
    // At least one must be non-empty.
    const hasPayment = amountInput.trim().length > 0;
    const hasOffset = offsetAmountInput.trim().length > 0;
    if (!hasPayment && !hasOffset) {
      setErrorMsg(
        "Vui lòng nhập ít nhất một khoản tiền: Trả tiền TM/CK hoặc Khấu trừ ứng (> 0 ₫).",
      );
      return;
    }

    // Case 1: Only Trả tiền TM/CK entered -> PAYMENT_RECORDED
    if (hasPayment && !hasOffset) {
      if (evidenceFile) {
        const check = validateEvidenceFilePreflight(evidenceFile);
        if (!check.ok) {
          setErrorMsg(check.message);
          return;
        }
      }

      const built = buildRecordEntryRequest({
        partner_kind: partnerKind,
        project_id: projectId,
        period_id: periodId,
        contract_type: contractType,
        entry_type: "PAYMENT_RECORDED",
        amount_input: amountInput,
        effective_date: effectiveDate,
        reference_document_no: referenceDocumentNo,
        reason,
        idempotency_key: idempotencyKey,
        allowed_entry_types: effectiveNormalAllowedEntryTypes,
        current_subledger_payable_minor: preflightPayableMinor,
      });
      if (!built.ok) {
        setErrorMsg(built.message);
        return;
      }

      setSubmitting(true);
      let savedEntry: VendorFinanceEntryProjection;
      try {
        const res = await fetch(buildVendorEntriesUrl(vendorId), {
          method: "POST",
          headers: built.request.headers,
          body: JSON.stringify(built.request.body),
        });
        const json: unknown = await res.json().catch(() => null);

        if (!res.ok) {
          const classified = classifyVendorFinanceError(json, res.status);
          const nextState = applyRecordEntryMutationOutcome(currentDraftState, {
            kind: "http_error",
            http_status: res.status,
            classified,
          });
          syncDraftState(nextState);
          if (nextState.ambiguous_retry_locked) {
            setReconciledLedgerSnapshot(null);
          }
          if (classified.code === "VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE") {
            onDataChanged();
          }
          setErrorMsg(classified.message);
          setSubmitting(false);
          return;
        }

        const parsed = parseRecordEntryEnvelope(json);
        if (!parsed) {
          syncDraftState(
            applyRecordEntryMutationOutcome(currentDraftState, {
              kind: "invalid_ok_envelope",
            }),
          );
          setReconciledLedgerSnapshot(null);
          setErrorMsg(
            "Phản hồi ghi nhận thanh toán từ máy chủ không hợp lệ nên chưa rõ kết quả. Dữ liệu và Idempotency-Key đã được giữ nguyên: hãy bấm Thử gửi lại yêu cầu này hoặc Tải lại sổ để đối chiếu trước khi tạo yêu cầu mới.",
          );
          setSubmitting(false);
          return;
        }
        syncDraftState(
          applyRecordEntryMutationOutcome(currentDraftState, { kind: "ok" }),
        );
        setReconciledLedgerSnapshot(null);
        savedEntry = parsed.entry;
      } catch {
        syncDraftState(
          applyRecordEntryMutationOutcome(currentDraftState, {
            kind: "network_error",
          }),
        );
        setReconciledLedgerSnapshot(null);
        setErrorMsg(
          "Mất kết nối mạng hoặc mất phản hồi khi ghi nhận thanh toán. Dữ liệu và Idempotency-Key đã được giữ nguyên: hãy bấm Thử gửi lại yêu cầu này hoặc Tải lại sổ để đối chiếu trước khi tạo yêu cầu mới.",
        );
        setSubmitting(false);
        return;
      }

      onDataChanged();

      if (!evidenceFile) {
        setSubmitting(false);
        notify.success({
          title: `Đã ghi nhận ${savedEntry.document_no}`,
          description: `${savedEntry.project_display_name_snapshot ?? savedEntry.project_id} · ${CONTRACT_TYPE_LABELS_VI[savedEntry.contract_type]} · ${ENTRY_TYPE_LABELS_VI[savedEntry.entry_type]} · ${formatVndMinor(savedEntry.amount_minor)}`,
        });
        resetAll();
        onOpenChange(false);
        return;
      }

      const uploadRes = await uploadEvidenceForCommittedTarget({
        target_kind: "ENTRY",
        target_id: savedEntry.entry_id,
        file: evidenceFile,
      });

      setSubmitting(false);

      if (!uploadRes.ok) {
        setCommittedEntry(savedEntry);
        setCommittedOffsetEntry(null);
        setEvidenceResumeState(uploadRes.resumeState);
        setErrorMsg(uploadRes.message);
        return;
      }

      onDataChanged();
      notify.success({
        title: `Đã ghi nhận ${savedEntry.document_no} kèm ảnh bằng chứng`,
        description: `${savedEntry.project_display_name_snapshot ?? savedEntry.project_id} · ${CONTRACT_TYPE_LABELS_VI[savedEntry.contract_type]} · ${ENTRY_TYPE_LABELS_VI[savedEntry.entry_type]} · ${formatVndMinor(savedEntry.amount_minor)}`,
      });
      resetAll();
      onOpenChange(false);
      return;
    }

    // Case 2: Only Khấu trừ ứng entered -> ADVANCE_OFFSET_RECORDED + PROJECT_OFFSET_APPLIED
    if (!hasPayment && hasOffset) {
      const built = buildApplySharedAdvanceOffsetRequest({
        partner_kind: partnerKind,
        project_id: projectId,
        period_id: periodId || null,
        contract_type: contractType,
        amount_input: offsetAmountInput,
        effective_date: effectiveDate,
        reference_document_no: referenceDocumentNo,
        reason,
        idempotency_key: idempotencyKey,
        available_shared_advance_minor: preflightSharedAdvanceMinor,
        current_subledger_payable_minor: preflightPayableMinor,
      });
      if (!built.ok) {
        setErrorMsg(built.message);
        return;
      }

      setSubmitting(true);
      try {
        const res = await fetch(buildApplyVendorSharedAdvanceOffsetUrl(vendorId), {
          method: "POST",
          headers: built.request.headers,
          body: JSON.stringify(built.request.body),
        });
        const json: unknown = await res.json().catch(() => null);

        if (!res.ok) {
          const classified = classifyVendorFinanceError(json, res.status);
          const nextState = applyRecordEntryMutationOutcome(currentDraftState, {
            kind: "http_error",
            http_status: res.status,
            classified,
          });
          syncDraftState(nextState);
          if (nextState.ambiguous_retry_locked) {
            setReconciledLedgerSnapshot(null);
          }
          if (
            classified.code === "VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE" ||
            classified.code === "VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE"
          ) {
            onDataChanged();
          }
          setErrorMsg(classified.message);
          setSubmitting(false);
          return;
        }

        const parsed = parseApplySharedAdvanceOffsetEnvelope(json);
        if (!parsed) {
          syncDraftState(
            applyRecordEntryMutationOutcome(currentDraftState, {
              kind: "invalid_ok_envelope",
            }),
          );
          setReconciledLedgerSnapshot(null);
          setErrorMsg(
            "Phản hồi khấu trừ ứng từ máy chủ không hợp lệ nên chưa rõ kết quả. Dữ liệu và Idempotency-Key đã được giữ nguyên: hãy bấm Thử gửi lại yêu cầu này hoặc Tải lại sổ để đối chiếu trước khi tạo yêu cầu mới.",
          );
          setSubmitting(false);
          return;
        }

        syncDraftState(
          applyRecordEntryMutationOutcome(currentDraftState, { kind: "ok" }),
        );
        setReconciledLedgerSnapshot(null);
        onDataChanged();
        setSubmitting(false);
        notify.success({
          title: `Đã khấu trừ ứng ${parsed.entry.document_no}`,
          description: `${parsed.entry.project_display_name_snapshot ?? parsed.entry.project_id} · ${CONTRACT_TYPE_LABELS_VI[parsed.entry.contract_type]} · -${formatVndMinor(parsed.entry.amount_minor)} · Dư ứng Vendor còn: ${formatVndMinor(parsed.shared_advance_balance_minor)}`,
        });
        resetAll();
        onOpenChange(false);
      } catch {
        syncDraftState(
          applyRecordEntryMutationOutcome(currentDraftState, {
            kind: "network_error",
          }),
        );
        setReconciledLedgerSnapshot(null);
        setErrorMsg(
          "Mất kết nối mạng hoặc mất phản hồi khi khấu trừ ứng. Dữ liệu và Idempotency-Key đã được giữ nguyên: hãy bấm Thử gửi lại yêu cầu này hoặc Tải lại sổ để đối chiếu trước khi tạo yêu cầu mới.",
        );
        setSubmitting(false);
      }
      return;
    }

    // Case 3: Both Trả tiền TM/CK and Khấu trừ ứng entered -> Combined atomic settlement (`settle-with-offset`)
    if (evidenceFile) {
      const check = validateEvidenceFilePreflight(evidenceFile);
      if (!check.ok) {
        setErrorMsg(check.message);
        return;
      }
    }

    const built = buildRecordPaymentWithOffsetRequest({
      partner_kind: partnerKind,
      project_id: projectId,
      period_id: periodId,
      contract_type: contractType,
      payment_amount_input: amountInput,
      offset_amount_input: offsetAmountInput,
      effective_date: effectiveDate,
      reference_document_no: referenceDocumentNo,
      reason,
      idempotency_key: idempotencyKey,
      available_shared_advance_minor: preflightSharedAdvanceMinor,
      current_subledger_payable_minor: preflightPayableMinor,
    });
    if (!built.ok) {
      setErrorMsg(built.message);
      return;
    }

    setSubmitting(true);
    let savedPaymentEntry: VendorFinanceEntryProjection;
    let savedOffsetEntry: VendorFinanceEntryProjection;
    let savedSharedAdvanceBalanceMinor: string;
    try {
      const res = await fetch(buildRecordVendorPaymentWithOffsetUrl(vendorId), {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);

      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        const nextState = applyRecordEntryMutationOutcome(currentDraftState, {
          kind: "http_error",
          http_status: res.status,
          classified,
        });
        syncDraftState(nextState);
        if (nextState.ambiguous_retry_locked) {
          setReconciledLedgerSnapshot(null);
        }
        if (
          classified.code === "VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE" ||
          classified.code === "VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE"
        ) {
          onDataChanged();
        }
        setErrorMsg(classified.message);
        setSubmitting(false);
        return;
      }

      const parsed = parseRecordPaymentWithOffsetEnvelope(json);
      if (!parsed) {
        syncDraftState(
          applyRecordEntryMutationOutcome(currentDraftState, {
            kind: "invalid_ok_envelope",
          }),
        );
        setReconciledLedgerSnapshot(null);
        setErrorMsg(
          "Phản hồi thanh toán kết hợp khấu trừ ứng từ máy chủ không hợp lệ nên chưa rõ kết quả. Dữ liệu và Idempotency-Key đã được giữ nguyên: hãy bấm Thử gửi lại yêu cầu này hoặc Tải lại sổ để đối chiếu trước khi tạo yêu cầu mới.",
        );
        setSubmitting(false);
        return;
      }
      syncDraftState(
        applyRecordEntryMutationOutcome(currentDraftState, { kind: "ok" }),
      );
      setReconciledLedgerSnapshot(null);
      savedPaymentEntry = parsed.payment_entry;
      savedOffsetEntry = parsed.offset_entry;
      savedSharedAdvanceBalanceMinor = parsed.shared_advance_balance_minor;
    } catch {
      syncDraftState(
        applyRecordEntryMutationOutcome(currentDraftState, {
          kind: "network_error",
        }),
      );
      setReconciledLedgerSnapshot(null);
      setErrorMsg(
        "Mất kết nối mạng hoặc mất phản hồi khi thanh toán và khấu trừ ứng. Dữ liệu và Idempotency-Key đã được giữ nguyên: hãy bấm Thử gửi lại yêu cầu này hoặc Tải lại sổ để đối chiếu trước khi tạo yêu cầu mới.",
      );
      setSubmitting(false);
      return;
    }

    // Server has authoritatively committed both ledger entries & shared advance movement atomically
    onDataChanged();

    if (!evidenceFile) {
      setSubmitting(false);
      notify.success({
        title: `Đã ghi nhận ${savedPaymentEntry.document_no} & ${savedOffsetEntry.document_no}`,
        description: `Trả tiền TM/CK: -${formatVndMinor(savedPaymentEntry.amount_minor)} · Khấu trừ ứng: -${formatVndMinor(savedOffsetEntry.amount_minor)} · Công nợ sổ sau GD: ${formatVndMinor(savedOffsetEntry.balance_after_minor)} · Dư ứng Vendor còn: ${formatVndMinor(savedSharedAdvanceBalanceMinor)}`,
      });
      resetAll();
      onOpenChange(false);
      return;
    }

    // Phase 2 (Confirmed Decision #3): Attach evidence image to the PAYMENT_RECORDED entry (`savedPaymentEntry.entry_id`).
    // If upload fails, lock into post-commit recovery so retrying ONLY uploads the image and NEVER re-submits the money mutation.
    const uploadRes = await uploadEvidenceForCommittedTarget({
      target_kind: "ENTRY",
      target_id: savedPaymentEntry.entry_id,
      file: evidenceFile,
    });

    setSubmitting(false);

    if (!uploadRes.ok) {
      setCommittedEntry(savedPaymentEntry);
      setCommittedOffsetEntry(savedOffsetEntry);
      setEvidenceResumeState(uploadRes.resumeState);
      setErrorMsg(uploadRes.message);
      return;
    }

    onDataChanged();
    notify.success({
      title: `Đã ghi nhận ${savedPaymentEntry.document_no} & ${savedOffsetEntry.document_no} kèm ảnh bằng chứng`,
      description: `Trả tiền TM/CK: -${formatVndMinor(savedPaymentEntry.amount_minor)} · Khấu trừ ứng: -${formatVndMinor(savedOffsetEntry.amount_minor)} · Công nợ sổ sau GD: ${formatVndMinor(savedOffsetEntry.balance_after_minor)}`,
    });
    resetAll();
    onOpenChange(false);
  };

  const handleRetryCommittedEvidence = async () => {
    if (!committedEntry || !evidenceFile) {
      setErrorMsg("Vui lòng chọn tệp ảnh JPEG hoặc PNG hợp lệ để tải lên.");
      return;
    }
    setRetryingEvidence(true);
    setErrorMsg(null);

    const uploadRes = await uploadEvidenceForCommittedTarget({
      target_kind: "ENTRY",
      target_id: committedEntry.entry_id,
      file: evidenceFile,
      resumeState: evidenceResumeState,
    });

    setRetryingEvidence(false);

    if (!uploadRes.ok) {
      setEvidenceResumeState(uploadRes.resumeState);
      setErrorMsg(uploadRes.message);
      return;
    }

    onDataChanged();
    notify.success({
      title: `Đã tải xong ảnh bằng chứng cho ${committedEntry.document_no}`,
    });
    resetAll();
    onOpenChange(false);
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={handleOpenChange}
      closeDisabled={submitting || retryingEvidence || reloadingLedger || ambiguousRetryLocked}
      title={
        committedEntry
          ? `Bút toán ${committedEntry.document_no}${committedOffsetEntry ? ` & ${committedOffsetEntry.document_no}` : ""} đã lưu — Hoàn tất ảnh bằng chứng`
          : `Ghi nhận khoản tiền (${partnerLabel}) — ${vendorDisplayName}`
      }
      description={
        committedEntry
          ? "Bút toán tiền đã được ghi nhận vào sổ dự án. Thao tác thử lại bên dưới chỉ tải ảnh bằng chứng, không gửi lại bút toán tiền."
          : "Khoản tiền được hạch toán riêng vào sổ Dự án × Kế toán phụ trách; số dư chỉ cập nhật sau khi máy chủ xác nhận."
      }
      descriptionId={descriptionId}
      dataTestId="vfin-record-entry-dialog"
    >
      {committedEntry ? (
        <div className="space-y-4" data-testid="vfin-record-entry-evidence-recovery">
          <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5 text-sm">
            <div className="flex items-center gap-2 font-semibold text-foreground">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden />
              <span>
                Đã ghi nhận bút toán {committedEntry.document_no}
                {committedOffsetEntry ? ` và ${committedOffsetEntry.document_no}` : ""} an toàn
              </span>
            </div>
            <p className="mt-1 text-xs text-muted">
              Dự án:{" "}
              <strong className="text-foreground">
                {committedEntry.project_display_name_snapshot ?? committedEntry.project_id}
              </strong>{" "}
              · Kế toán phụ trách sổ:{" "}
              <strong className="text-foreground">
                {committedEntry.responsible_accountant_display_name ?? "—"}
              </strong>{" "}
              · Loại HĐ:{" "}
              <strong className="text-foreground">
                {CONTRACT_TYPE_LABELS_VI[committedEntry.contract_type]}
              </strong>
            </p>
            <p className="mt-0.5 text-xs text-muted">
              {ENTRY_TYPE_LABELS_VI[committedEntry.entry_type]} · Số tiền:{" "}
              <strong className="font-mono text-foreground">
                {formatVndMinor(committedEntry.amount_minor)}
              </strong>
              {committedOffsetEntry ? (
                <>
                  {" "}
                  · Khấu trừ ứng ({committedOffsetEntry.document_no}):{" "}
                  <strong className="font-mono text-foreground">
                    {formatVndMinor(committedOffsetEntry.amount_minor)}
                  </strong>
                </>
              ) : null}{" "}
              · Số dư sổ sau GD:{" "}
              <strong className="font-mono text-foreground">
                {formatVndMinor(
                  committedOffsetEntry
                    ? committedOffsetEntry.balance_after_minor
                    : committedEntry.balance_after_minor,
                )}
              </strong>
            </p>
          </div>

          {errorMsg ? (
            <Alert tone="warning" role="alert" title="Tải ảnh bằng chứng chưa hoàn tất">
              <p>{errorMsg}</p>
            </Alert>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor={fileInputId} className="block text-sm font-medium text-foreground">
              Tệp ảnh bằng chứng cho phiếu thanh toán {committedEntry.document_no} (JPEG / PNG, tối
              đa 10 MB)
            </label>
            <input
              id={fileInputId}
              type="file"
              accept="image/jpeg,image/png"
              disabled={retryingEvidence}
              onChange={(e) => handleEvidencePick(e.target.files?.[0] ?? null)}
              className="block min-h-11 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground file:mr-3 file:rounded-md file:border-0 file:bg-primary/10 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
            {evidenceFile ? (
              <p className="text-xs text-muted">
                Đang chọn: <strong className="text-foreground">{evidenceFile.name}</strong> (
                {formatFileSizeVi(evidenceFile.size)})
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
            <Link
              href={`/finance/documents/${encodeURIComponent(committedEntry.entry_id)}`}
              className={buttonClasses({ variant: "ghost", size: "sm" })}
              onClick={() => handleOpenChange(false)}
            >
              <Printer className="h-3.5 w-3.5" aria-hidden />
              Mở chứng từ in
            </Link>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                disabled={retryingEvidence}
                onClick={() => handleOpenChange(false)}
              >
                Đóng (tải ảnh sau ở sổ cái)
              </Button>
              <Button
                variant="primary"
                loading={retryingEvidence}
                disabled={!evidenceFile || retryingEvidence}
                onClick={() => void handleRetryCommittedEvidence()}
              >
                <ImagePlus className="h-4 w-4" aria-hidden />
                Thử tải lại ảnh
              </Button>
            </div>
          </div>
        </div>
      ) : recordableProjects.length === 0 ? (
        <div className="space-y-4">
          <Alert tone="warning" title="Chưa có dự án hợp lệ để ghi nhận cho Vendor này">
            <p>
              Để ghi nhận thu/chi cho <strong>{vendorDisplayName}</strong>, dự án phải đang có{" "}
              <strong>kế toán phụ trách hiệu lực</strong> và Vendor phải được{" "}
              <strong>khai báo liên kết với dự án</strong> (Full Admin cấu hình tại mục Phân công &
              vai trò).
            </p>
          </Alert>
          <div className="flex justify-end border-t border-border pt-3">
            <Button variant="secondary" onClick={() => handleOpenChange(false)}>
              Đóng
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmitEntry(e)} className="space-y-4" noValidate>
          {!vendorActive ? (
            <Alert tone="warning" title="Vendor đang ngừng hoạt động">
              <p>
                Hệ thống chỉ cho phép ghi nhận các loại bút toán tất toán / điều chỉnh được máy chủ
                cho phép.
              </p>
            </Alert>
          ) : null}

          {ambiguousRetryLocked ? (
            <Alert
              tone="warning"
              data-testid="vfin-record-ambiguous-retry-lock"
              title="Đang khóa chỉnh sửa và đóng hộp thoại để chống ghi trùng chứng từ"
            >
              <p>
                Yêu cầu trước đó chưa nhận được phản hồi xác nhận từ máy chủ. Dữ liệu và khóa định
                danh yêu cầu (Idempotency-Key) đang được giữ nguyên — bạn không thể đóng hay sửa
                trực tiếp khi chưa xác nhận kết quả; hãy bấm{" "}
                <strong>Thử gửi lại yêu cầu này</strong> (cùng dữ liệu và cùng Idempotency-Key) hoặc
                bấm <strong>Tải lại sổ để đối chiếu</strong> và kiểm tra số dư/chứng từ mới nhất
                trước khi mở yêu cầu mới.
              </p>
            </Alert>
          ) : null}

          {ambiguousRetryLocked && reconciledLedgerSnapshot ? (
            <div
              data-testid="vfin-record-reloaded-ledger-preview"
              className="space-y-2 rounded-xl border border-primary/35 bg-primary/5 p-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-foreground">
                  Dữ liệu sổ vừa tải từ máy chủ để đối chiếu
                </strong>
                <span className="font-mono text-muted">
                  Dự án: {projectId} · {CONTRACT_TYPE_LABELS_VI[contractType]}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div>
                  <span className="text-muted">Công nợ phải trả mới nhất của sổ: </span>
                  <strong className="font-mono text-foreground">
                    {reconciledLedgerSnapshot.has_active_book
                      ? formatVndMinor(reconciledLedgerSnapshot.current_payable_minor)
                      : "0 ₫ (Chưa phát sinh)"}
                  </strong>
                </div>
                <div>
                  <span className="text-muted">Dư ứng dùng chung mới nhất (Vendor): </span>
                  <strong className="font-mono text-foreground">
                    {formatVndMinor(reconciledLedgerSnapshot.shared_advance_balance_minor)}
                  </strong>
                </div>
              </div>
              {reconciledLedgerSnapshot.latest_entries.length === 0 ? (
                <p className="text-muted">Chưa ghi nhận chứng từ nào trên sổ dự án này.</p>
              ) : (
                <div className="space-y-1 border-t border-border pt-2">
                  <p className="font-medium text-foreground">Chứng từ mới nhất trên sổ:</p>
                  {reconciledLedgerSnapshot.latest_entries.map((item) => (
                    <div
                      key={item.entry_id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5"
                    >
                      <span>
                        <strong className="font-mono text-foreground">{item.document_no}</strong> ·{" "}
                        {ENTRY_TYPE_LABELS_VI[item.entry_type]} ·{" "}
                        {formatVietnamDateLabel(item.effective_date)}
                      </span>
                      <span className="font-mono font-semibold text-foreground">
                        {formatSignedVndDelta(item.balance_delta_minor)} (Sau GD:{" "}
                        {formatVndMinor(item.balance_after_minor)})
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {errorMsg ? (
            <Alert tone="error" role="alert" title="Không thể ghi nhận bút toán">
              <p>{errorMsg}</p>
            </Alert>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor={projectSelectId} className="block text-sm font-medium text-foreground">
              Dự án hạch toán <span className="text-rose-600">*</span>
            </label>
            <CatalogFilterCombobox
              id={projectSelectId}
              dataTestId="vfin-record-project-select"
              label="Dự án hạch toán"
              hideLabel={true}
              includeAllOption={false}
              allLabel="-- Chọn dự án --"
              placeholder="Gõ tên hoặc mã dự án, tên kế toán để tìm nhanh…"
              options={recordableProjects.map((proj) => ({
                id: proj.project_id,
                label: `${proj.display_name} (${proj.project_id}) — KT: ${proj.active_accountant_display_name ?? "Chưa phân công"}`,
                keywords: `${proj.display_name} ${proj.project_id} ${proj.active_accountant_display_name ?? ""}`,
              }))}
              value={projectId}
              disabled={submitting || ambiguousRetryLocked}
              allowClear={false}
              containerClassName="relative flex min-w-0 flex-col"
              inputClassName="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-60"
              onChange={(nextProjectId) => {
                if (nextProjectId) {
                  applyDraftEdit({ project_id: nextProjectId });
                }
              }}
            />
            {selectedProject ? (
              <div className="rounded-lg border border-border bg-surface-muted/50 px-3 py-2 text-xs text-muted">
                Kế toán chịu trách nhiệm sổ dự án:{" "}
                <strong className="text-foreground">
                  {selectedProject.active_accountant_display_name ?? "Chưa phân công"}
                </strong>
                . Giao dịch do người cầm tiền hoặc người nhập hộ tạo vẫn được ghi đúng vào sổ của kế
                toán phụ trách dự án (không chuyển sang sổ cá nhân của người nhập).
              </div>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <label htmlFor={periodSelectId} className="block text-sm font-medium text-foreground">
              Kỳ công nợ{" "}
              {isPeriodOptional ? (
                <span className="text-xs font-normal text-muted">(tùy chọn)</span>
              ) : (
                <span className="text-rose-600">*</span>
              )}
            </label>
            <select
              id={periodSelectId}
              data-testid="vfin-record-period-select"
              value={periodId}
              disabled={submitting || ambiguousRetryLocked}
              onChange={(e) => {
                applyDraftEdit({ period_id: e.target.value });
              }}
              className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              <option value="">
                {isPeriodOptional ? "— Không gắn kỳ cố định —" : "— Chọn kỳ công nợ —"}
              </option>
              {openAccountingPeriods.map((period) => (
                <option key={period.period_id} value={period.period_id}>
                  {period.label} ({formatVietnamDateLabel(period.start_date)} –{" "}
                  {formatVietnamDateLabel(period.end_date)})
                </option>
              ))}
            </select>
            {!isPeriodOptional && openAccountingPeriods.length === 0 ? (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                Hiện chưa có Kỳ công nợ nào đang mở. Vui lòng nhờ Quản trị viên toàn quyền (Full
                Admin) tạo hoặc mở lại Kỳ công nợ trước khi ghi nhận.
              </p>
            ) : (
              <p className="text-xs text-muted">
                {isPeriodOptional
                  ? "Khấu trừ từ Quỹ ứng dùng chung không bắt buộc gắn kỳ cố định; có thể chọn một Kỳ đang mở nếu muốn tổng hợp riêng vào kỳ đó."
                  : "Bắt buộc chọn chủ động Kỳ công nợ đang mở sẽ ghi nhận bút toán (hệ thống không tự chọn để tránh nhầm kỳ)."}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor={contractTypeSelectId}
                className="block text-sm font-medium text-foreground"
              >
                Loại hợp đồng (Sổ riêng) <span className="text-rose-600">*</span>
              </label>
              <select
                id={contractTypeSelectId}
                data-testid="vfin-record-contract-type-select"
                value={contractType}
                disabled={submitting || ambiguousRetryLocked}
                onChange={(e) => {
                  applyDraftEdit({
                    contract_type: e.target.value as VendorFinanceClassifiedContractType,
                  });
                }}
                className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {VFIN_UI_CLASSIFIED_CONTRACT_TYPES.map((ct) => (
                  <option key={ct} value={ct}>
                    {CONTRACT_TYPE_LABELS_VI[ct]}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted">
                Sổ Thời vụ và sổ Chính thức tách biệt hoàn toàn, không bù trừ chéo.
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={typeSelectId} className="block text-sm font-medium text-foreground">
                Loại bút toán <span className="text-rose-600">*</span>
              </label>
              <select
                id={typeSelectId}
                data-testid="vfin-record-entry-type-select"
                value={entryType}
                disabled={submitting || ambiguousRetryLocked}
                onChange={(e) => {
                  applyDraftEdit({
                    entry_type: e.target.value as DialogRecordVendorFinanceEntryType,
                  });
                }}
                className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {effectiveAllowedEntryTypes.map((type) => (
                  <option key={type} value={type}>
                    {ENTRY_TYPE_LABELS_VI[type]}
                  </option>
                ))}
              </select>
              {directionHint ? (
                <p className="text-xs text-muted">
                  Quy ước sổ cái:{" "}
                  <strong className="font-mono text-foreground">({directionHint.deltaSign})</strong>{" "}
                  {directionHint.description}
                </p>
              ) : null}
              {entryType === "ADJUSTMENT_INCREASE" || entryType === "ADJUSTMENT_DECREASE" ? (
                <p
                  data-testid="vfin-adjustment-opening-note"
                  className="text-xs text-primary"
                >
                  Lưu ý: Dùng <strong>Điều chỉnh tăng / Điều chỉnh giảm</strong> để nhập hoặc hiệu
                  chỉnh số dư đầu kỳ cho sổ dự án (ghi rõ diễn giải &ldquo;Số dư đầu kỳ&rdquo; nếu cần).
                </p>
              ) : null}
            </div>
          </div>

          {isSettlementMode ? (
            <div className="space-y-3" data-testid="vfin-record-settlement-section">
              <div
                data-testid="vfin-record-settlement-summary"
                className="grid grid-cols-1 gap-2 rounded-xl border border-border bg-surface-muted/40 p-3 text-xs sm:grid-cols-2"
              >
                <div>
                  <span className="text-muted">Công nợ phải trả hiện tại của sổ: </span>
                  <strong className="font-mono text-foreground">
                    {activeSubLedger !== null
                      ? formatVndMinor(currentSubLedgerPayableMinor)
                      : "0 ₫ (Chưa phát sinh)"}
                  </strong>
                </div>
                <div>
                  <span className="text-muted">Dư ứng dùng chung khả dụng (Vendor): </span>
                  <strong className="font-mono text-foreground">
                    {formatVndMinor(currentSharedAdvanceMinor)}
                  </strong>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor={amountInputId}
                    className="block text-sm font-medium text-foreground"
                  >
                    Trả tiền TM/CK (VND)
                  </label>
                  <input
                    id={amountInputId}
                    data-testid="vfin-record-payment-amount-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="Ví dụ: 6000000 (tùy chọn)"
                    value={amountInput}
                    disabled={submitting || ambiguousRetryLocked}
                    onChange={(e) => {
                      applyDraftEdit({ amount_input: e.target.value });
                    }}
                    className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm tabular-nums text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  />
                  <p aria-live="polite" className="text-xs text-muted">
                    {amountInput.trim().length === 0 ? (
                      "Tùy chọn — Ghi bút toán Thanh toán cho Vendor (-)."
                    ) : parsedAmountPreview.ok ? (
                      <>
                        Trả TM/CK:{" "}
                        <strong className="font-mono text-foreground">
                          -{formatVndMinor(parsedAmountPreview.canonical)}
                        </strong>
                      </>
                    ) : (
                      <span className="text-rose-600 dark:text-rose-300">
                        {parsedAmountPreview.message}
                      </span>
                    )}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor={offsetAmountInputId}
                    className="block text-sm font-medium text-foreground"
                  >
                    Khấu trừ ứng (VND)
                  </label>
                  <input
                    id={offsetAmountInputId}
                    data-testid="vfin-record-offset-amount-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="Ví dụ: 4000000 (tùy chọn)"
                    value={offsetAmountInput}
                    disabled={submitting || ambiguousRetryLocked}
                    onChange={(e) => {
                      applyDraftEdit({ offset_amount_input: e.target.value });
                    }}
                    className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm tabular-nums text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  />
                  <p aria-live="polite" className="text-xs text-muted">
                    {offsetAmountInput.trim().length === 0 ? (
                      "Tùy chọn — Giảm công nợ sổ dự án & giảm dư ứng Vendor (-)."
                    ) : parsedOffsetAmountPreview.ok ? (
                      <>
                        Khấu trừ ứng:{" "}
                        <strong className="font-mono text-foreground">
                          -{formatVndMinor(parsedOffsetAmountPreview.canonical)}
                        </strong>
                      </>
                    ) : (
                      <span className="text-rose-600 dark:text-rose-300">
                        {parsedOffsetAmountPreview.message}
                      </span>
                    )}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 items-start">
                <p className="text-xs text-muted">
                  Hai ô số tiền đều tùy chọn, nhưng phải nhập ít nhất một ô (&gt; 0 ₫). Kế toán được
                  trả từng phần qua nhiều đợt; tổng tiền trả TM/CK + khấu trừ ứng không vượt quá
                  công nợ phải trả hiện tại của sổ.
                </p>
                <div className="space-y-1.5">
                  <label htmlFor={dateInputId} className="block text-sm font-medium text-foreground">
                    Ngày thực hiện giao dịch <span className="text-rose-600">*</span>
                  </label>
                  <VnDateField
                    id={dateInputId}
                    value={effectiveDate}
                    disabled={submitting || ambiguousRetryLocked}
                    onChange={(iso) => {
                      applyDraftEdit({ effective_date: iso });
                    }}
                    className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor={amountInputId} className="block text-sm font-medium text-foreground">
                  Số tiền (VND nguyên dương) <span className="text-rose-600">*</span>
                </label>
                <input
                  id={amountInputId}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="Ví dụ: 15000000"
                  value={amountInput}
                  disabled={submitting || ambiguousRetryLocked}
                  onChange={(e) => {
                    applyDraftEdit({ amount_input: e.target.value });
                  }}
                  className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm tabular-nums text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                />
                <p aria-live="polite" className="text-xs text-muted">
                  {amountInput.trim().length === 0 ? (
                    "Chỉ nhập số nguyên VND (không số thập phân)."
                  ) : parsedAmountPreview.ok ? (
                    <>
                      Hiển thị:{" "}
                      <strong className="font-mono text-foreground">
                        {formatVndMinor(parsedAmountPreview.canonical)}
                      </strong>
                    </>
                  ) : (
                    <span className="text-rose-600 dark:text-rose-300">
                      {parsedAmountPreview.message}
                    </span>
                  )}
                </p>
              </div>

              <div className="space-y-1.5">
                <label htmlFor={dateInputId} className="block text-sm font-medium text-foreground">
                  Ngày thực hiện giao dịch <span className="text-rose-600">*</span>
                </label>
                <VnDateField
                  id={dateInputId}
                  value={effectiveDate}
                  disabled={submitting || ambiguousRetryLocked}
                  onChange={(iso) => {
                    applyDraftEdit({ effective_date: iso });
                  }}
                  className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {!isSettlementMode && isDebtIncreasingEntryType(entryType) ? (
              <div className="space-y-1.5">
                <label htmlFor={dueDateInputId} className="block text-sm font-medium text-foreground">
                  Hạn phải trả (tùy chọn)
                </label>
                <VnDateField
                  id={dueDateInputId}
                  data-testid="vfin-record-due-date-input"
                  value={dueDate}
                  min={effectiveDate || undefined}
                  disabled={submitting || ambiguousRetryLocked}
                  onChange={(iso) => {
                    setDueDate(iso);
                    setErrorMsg(null);
                  }}
                  className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                />
                {(() => {
                  const dueCheck = validateUiOptionalDueDate({
                    due_date: dueDate,
                    effective_date: effectiveDate,
                    entry_type: entryType,
                  });
                  return !dueCheck.ok ? (
                    <p className="text-xs text-rose-600 dark:text-rose-300">{dueCheck.message}</p>
                  ) : (
                    <p className="text-xs text-muted">
                      Phải lớn hơn hoặc bằng Ngày thực hiện giao dịch để tính cảnh báo quá hạn.
                    </p>
                  );
                })()}
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label htmlFor={refDocInputId} className="block text-sm font-medium text-foreground">
                Số chứng từ tham chiếu (tùy chọn)
              </label>
              <input
                id={refDocInputId}
                data-testid="vfin-record-ref-doc-input"
                type="text"
                maxLength={120}
                placeholder="Ví dụ: HD-2026/105, UNC-0042"
                value={referenceDocumentNo}
                disabled={submitting || ambiguousRetryLocked}
                onChange={(e) => {
                  setReferenceDocumentNo(e.target.value);
                  setErrorMsg(null);
                }}
                className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              />
              <p className="text-xs text-muted">
                Dùng đối chiếu số hóa đơn, phiếu chi hoặc chứng từ ngân hàng liên quan.
              </p>
            </div>
          </div>

          {!isSettlementMode && isTaxEligibleEntryType(entryType) ? (
            partnerTaxType !== null ? (
              <div
                data-testid="vfin-record-tax-section"
                className="space-y-3 rounded-xl border border-primary/25 bg-primary/[0.03] p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold text-foreground select-none">
                    <input
                      type="checkbox"
                      data-testid="vfin-record-apply-tax-checkbox"
                      checked={applyTax}
                      disabled={submitting || ambiguousRetryLocked}
                      onChange={(e) => {
                        setApplyTax(e.target.checked);
                        if (!e.target.checked) {
                          setSettleTaxImmediately(false);
                        } else if (taxRateInput.trim() === "" || taxRateInput.trim() === "0") {
                          setTaxRateInput(
                            partnerDefaultTaxRateBps > 0
                              ? formatTaxRateBpsInputString(partnerDefaultTaxRateBps)
                              : partnerTaxType === "TNCN"
                                ? "10"
                                : "8",
                          );
                        }
                        if (!ambiguousRetryLocked) {
                          setIdempotencyKey(createClientIdempotencyKey());
                        }
                        setErrorMsg(null);
                      }}
                      className="h-4 w-4 rounded border-border accent-primary"
                    />
                    <span>
                      Áp dụng Thuế {partnerTaxType} ({formatTaxPayeeLabelVi(partnerTaxType)})
                    </span>
                  </label>
                  {applyTax ? (
                    <div className="flex items-center gap-1">
                      {(partnerTaxType === "VAT" ? ["8", "10", "0"] : ["10", "0"]).map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          disabled={submitting || ambiguousRetryLocked}
                          onClick={() => {
                            setTaxRateInput(preset);
                            setTaxAmountOverrideInput("");
                            if (!ambiguousRetryLocked) {
                              setIdempotencyKey(createClientIdempotencyKey());
                            }
                            setErrorMsg(null);
                          }}
                          className="rounded-md border border-border bg-surface px-2 py-0.5 font-mono text-xs font-medium text-foreground hover:border-primary/50"
                        >
                          {preset}%
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>

                {applyTax ? (
                  <>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label
                          htmlFor={taxRateInputId}
                          className="block text-xs font-semibold text-foreground"
                        >
                          Thuế suất (%)
                        </label>
                        <input
                          id={taxRateInputId}
                          data-testid="vfin-record-tax-rate-input"
                          type="text"
                          inputMode="decimal"
                          maxLength={6}
                          value={taxRateInput}
                          disabled={submitting || ambiguousRetryLocked}
                          onChange={(e) => {
                            setTaxRateInput(e.target.value);
                            if (!ambiguousRetryLocked) {
                              setIdempotencyKey(createClientIdempotencyKey());
                            }
                            setErrorMsg(null);
                          }}
                          placeholder="Ví dụ: 8 hoặc 10"
                          className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 font-mono text-sm text-foreground"
                        />
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor={taxAmountInputId}
                          className="block text-xs font-semibold text-foreground"
                        >
                          Tiền thuế (VND — để trống tự tính theo %)
                        </label>
                        <input
                          id={taxAmountInputId}
                          data-testid="vfin-record-tax-amount-input"
                          type="text"
                          inputMode="numeric"
                          value={taxAmountOverrideInput}
                          disabled={submitting || ambiguousRetryLocked}
                          onChange={(e) => {
                            setTaxAmountOverrideInput(e.target.value);
                            if (!ambiguousRetryLocked) {
                              setIdempotencyKey(createClientIdempotencyKey());
                            }
                            setErrorMsg(null);
                          }}
                          placeholder="Tự tính từ số tiền gốc × %"
                          className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 font-mono text-sm text-foreground"
                        />
                      </div>
                    </div>

                    {(() => {
                      const rateRes = parseTaxRatePercentToBps(taxRateInput);
                      const overrideTrimmed = taxAmountOverrideInput.trim();
                      const overrideRes =
                        overrideTrimmed.length > 0
                          ? normalizeNonNegativeVndInput(overrideTrimmed)
                          : null;
                      const previewTaxMinor =
                        overrideRes && overrideRes.ok
                          ? overrideRes.canonical
                          : parsedAmountPreview.ok && rateRes.ok
                            ? computeTaxMinorFromRateBps(
                                parsedAmountPreview.canonical,
                                rateRes.bps,
                              )
                            : "0";
                      const previewTotalMinor = parsedAmountPreview.ok
                        ? computeTotalCostMinor(parsedAmountPreview.canonical, previewTaxMinor, true)
                        : "0";
                      const canImmediateSettle =
                        entryType !== "ADJUSTMENT_DECREASE" &&
                        BigInt(previewTaxMinor) > BigInt(0);
                      return (
                        <div className="space-y-2 border-t border-border/70 pt-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2 font-mono tabular-nums">
                            <span className="text-muted">
                              Tiền thuế ghi nhận:{" "}
                              <strong className="text-foreground">
                                {formatAggregatedVndMinor(previewTaxMinor)}
                              </strong>
                            </span>
                            <span className="text-muted">
                              Tổng chi phí (Gốc + Thuế):{" "}
                              <strong className="text-[var(--navy)]">
                                {formatAggregatedVndMinor(previewTotalMinor)}
                              </strong>
                            </span>
                          </div>
                          {entryType !== "ADJUSTMENT_DECREASE" ? (
                            <label className="inline-flex cursor-pointer items-center gap-2 font-sans text-xs text-foreground select-none">
                              <input
                                type="checkbox"
                                data-testid="vfin-record-settle-tax-now-checkbox"
                                checked={canImmediateSettle && settleTaxImmediately}
                                disabled={
                                  submitting || ambiguousRetryLocked || !canImmediateSettle
                                }
                                onChange={(e) => {
                                  setSettleTaxImmediately(e.target.checked);
                                  if (!ambiguousRetryLocked) {
                                    setIdempotencyKey(createClientIdempotencyKey());
                                  }
                                }}
                                className="h-4 w-4 rounded border-border accent-primary"
                              />
                              <span>
                                {partnerTaxType === "VAT"
                                  ? "Đã xuất HĐ VAT & thanh toán luôn khoản thuế này"
                                  : "Đã nộp luôn khoản thuế TNCN này vào NSNN"}
                              </span>
                            </label>
                          ) : null}
                        </div>
                      );
                    })()}
                  </>
                ) : (
                  <p className="text-xs text-muted">
                    Chứng từ này sẽ được ghi nhận với 0 ₫ tiền thuế (chỉ tính chi phí gốc đối tác).
                  </p>
                )}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-border bg-surface-muted/40 px-3 py-2 text-xs text-muted">
                Đối tác chưa được phân loại thuế (VAT / TNCN) nên chứng từ ghi nhận không tính thuế.
                Bạn có thể bấm <strong>Chỉnh loại thuế</strong> cho đối tác trước hoặc bổ sung thuế
                sau khi chứng từ còn trong Kỳ công nợ đang mở.
              </div>
            )
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor={reasonInputId} className="block text-sm font-medium text-foreground">
              Lý do / Diễn giải chứng từ <span className="text-rose-600">*</span>
            </label>
            <textarea
              id={reasonInputId}
              rows={3}
              maxLength={VFIN_UI_MAX_REASON_LENGTH}
              placeholder="Ghi rõ căn cứ bảng kê, đợt thanh toán, hợp đồng hoặc lý do điều chỉnh…"
              value={reason}
              disabled={submitting || ambiguousRetryLocked}
              onChange={(e) => {
                applyDraftEdit({ reason: e.target.value });
              }}
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </div>

          <div className="space-y-1.5 rounded-xl border border-border bg-surface-muted/40 p-3">
            <label htmlFor={fileInputId} className="block text-sm font-medium text-foreground">
              Ảnh bằng chứng đính kèm (tùy chọn — JPEG / PNG, tối đa 10 MB)
            </label>
            <input
              id={fileInputId}
              type="file"
              accept="image/jpeg,image/png"
              disabled={submitting || ambiguousRetryLocked || isOffsetOnlySettlement}
              onChange={(e) => handleEvidencePick(e.target.files?.[0] ?? null)}
              className="block min-h-11 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground file:mr-3 file:rounded-md file:border-0 file:bg-primary/10 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
            />
            {isOffsetOnlySettlement ? (
              <p className="text-xs text-muted">
                Khi chỉ nhập Khấu trừ ứng (không phát sinh chi tiền TM/CK), giao dịch là bút toán
                khấu trừ nội bộ nên không đính kèm ảnh chứng từ thanh toán. Nếu có nhập Trả tiền
                TM/CK, ảnh sẽ được gắn vào bút toán Thanh toán (PAYMENT_RECORDED).
              </p>
            ) : evidenceFile ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                <span className="flex items-center gap-1.5">
                  <FileCheck2 className="h-3.5 w-3.5 text-primary" aria-hidden />
                  <strong className="text-foreground">{evidenceFile.name}</strong> (
                  {formatFileSizeVi(evidenceFile.size)})
                </span>
                <button
                  type="button"
                  disabled={submitting || ambiguousRetryLocked}
                  onClick={() => handleEvidencePick(null)}
                  className="text-xs font-medium text-rose-600 hover:underline disabled:opacity-50"
                >
                  Bỏ chọn ảnh
                </button>
              </div>
            ) : (
              <p className="text-xs text-muted">
                Bút toán tiền luôn được lưu độc lập trước; nếu tải ảnh gặp sự cố mạng, bạn có thể
                thử tải lại ảnh mà không bị mất hay tạo trùng bút toán.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
            <Button
              variant="secondary"
              disabled={submitting || reloadingLedger || ambiguousRetryLocked}
              onClick={() => handleOpenChange(false)}
            >
              Hủy
            </Button>
            {ambiguousRetryLocked ? (
              <Button
                type="button"
                variant="secondary"
                loading={reloadingLedger}
                disabled={submitting || reloadingLedger}
                data-testid="vfin-record-reload-ledger-btn"
                onClick={() => void handleReloadLedgerToVerify()}
              >
                Tải lại sổ để đối chiếu
              </Button>
            ) : null}
            {ambiguousRetryLocked && reconciledLedgerSnapshot ? (
              <Button
                type="button"
                variant="secondary"
                disabled={submitting || reloadingLedger}
                data-testid="vfin-record-unlock-after-reconcile-btn"
                onClick={handleUnlockAfterLedgerReconcile}
              >
                Đã đối chiếu sổ — Mở yêu cầu mới
              </Button>
            ) : null}
            <Button
              type="submit"
              variant="primary"
              loading={submitting}
              disabled={submitting || reloadingLedger}
            >
              {ambiguousRetryLocked ? "Thử gửi lại yêu cầu này" : "Lưu bút toán"}
            </Button>
          </div>
        </form>
      )}
    </FormDialog>
  );
}

// =============================================================================
// 2. Reverse Entry Dialog (`POST /api/vendor-finance/entries/[entryId]/reverse`)
// =============================================================================
export function ReverseVendorEntryDialog({
  open,
  onOpenChange,
  entry,
  defaultDate,
  onReversed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entry: VendorFinanceEntryProjection | null;
  defaultDate: string;
  onReversed: () => void;
}) {
  const descriptionId = useId();
  const dateInputId = useId();
  const reasonInputId = useId();
  const notify = useNotify();

  const [effectiveDate, setEffectiveDate] = useState(defaultDate);
  const [reason, setReason] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => createClientIdempotencyKey());
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const rotateKey = () => setIdempotencyKey(createClientIdempotencyKey());

  const handleClose = (nextOpen: boolean) => {
    if (submitting) return;
    if (!nextOpen) {
      setEffectiveDate(defaultDate);
      setReason("");
      setIdempotencyKey(createClientIdempotencyKey());
      setErrorMsg(null);
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!entry) return;
    setErrorMsg(null);

    const built = buildReverseEntryRequest({
      effective_date: effectiveDate.trim().length > 0 ? effectiveDate : null,
      reason,
      idempotency_key: idempotencyKey,
    });
    if (!built.ok) {
      setErrorMsg(built.message);
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(buildReverseEntryUrl(entry.entry_id), {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);

      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        if (classified.shouldRotateIdempotencyKey) {
          rotateKey();
        }
        if (classified.code === "VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE") {
          onReversed();
        }
        setErrorMsg(classified.message);
        setSubmitting(false);
        return;
      }

      const parsed = parseReverseEntryEnvelope(json);
      if (!parsed) {
        setErrorMsg("Phản hồi hoàn tác bút toán từ máy chủ không hợp lệ.");
        setSubmitting(false);
        return;
      }

      setSubmitting(false);
      notify.success({
        title: `Đã tạo bút toán hoàn tác ${parsed.reversal_entry.document_no}`,
        description: `Hoàn tác cho chứng từ ${parsed.reversed_entry.document_no}`,
      });
      onReversed();
      handleClose(false);
    } catch {
      setErrorMsg(
        "Mất kết nối mạng khi gửi yêu cầu hoàn tác. Bạn có thể bấm Xác nhận hoàn tác lại an toàn.",
      );
      setSubmitting(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={handleClose}
      closeDisabled={submitting}
      title={entry ? `Hoàn tác bút toán ${entry.document_no}` : "Hoàn tác bút toán"}
      description="Hệ thống sổ cái bất biến (append-only): thao tác này sẽ tạo một bút toán REVERSAL ngược dấu kế thừa đúng Dự án, Kế toán phụ trách và Loại hợp đồng của chứng từ gốc; không cho phép đổi loại hợp đồng khi hoàn tác."
      descriptionId={descriptionId}
      dataTestId="vfin-reverse-entry-dialog"
    >
      {!entry ? null : (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
          <div className="rounded-xl border border-border bg-surface-muted/60 p-3.5 text-xs space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono font-semibold text-foreground">{entry.document_no}</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge tone={CONTRACT_TYPE_BADGE_TONES[entry.contract_type]}>
                  {CONTRACT_TYPE_LABELS_VI[entry.contract_type]}
                </StatusBadge>
                <StatusBadge tone="neutral">{ENTRY_TYPE_LABELS_VI[entry.entry_type]}</StatusBadge>
              </div>
            </div>
            <p className="text-muted">
              Sổ hạch toán (kế thừa cố định):{" "}
              <strong className="text-foreground">
                {entry.ledger_scope === "LEGACY_UNALLOCATED"
                  ? `Sổ lịch sử VFIN-01 · ${CONTRACT_TYPE_LABELS_VI[entry.contract_type]}`
                  : `${entry.project_display_name_snapshot ?? entry.project_id} · KT: ${entry.responsible_accountant_display_name ?? "—"} · ${CONTRACT_TYPE_LABELS_VI[entry.contract_type]}`}
              </strong>
            </p>
            <p className="text-muted">
              Ngày thực hiện giao dịch gốc:{" "}
              <strong className="font-mono text-foreground">
                {formatVietnamDateLabel(entry.effective_date)}
              </strong>{" "}
              · Số tiền:{" "}
              <strong className="font-mono text-foreground">
                {formatVndMinor(entry.amount_minor)}
              </strong>{" "}
              (Tác động gốc:{" "}
              <span className="font-mono">{formatSignedVndDelta(entry.balance_delta_minor)}</span>)
            </p>
            <p className="text-muted line-clamp-2">Lý do gốc: {entry.reason}</p>
          </div>

          {errorMsg ? (
            <Alert tone="error" role="alert" title="Không thể hoàn tác bút toán">
              <p>{errorMsg}</p>
            </Alert>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor={dateInputId} className="block text-sm font-medium text-foreground">
              Ngày thực hiện giao dịch hoàn tác (để trống để lấy ngày nghiệp vụ hiện tại)
            </label>
            <VnDateField
              id={dateInputId}
              value={effectiveDate}
              disabled={submitting}
              onChange={(iso) => {
                setEffectiveDate(iso);
                setErrorMsg(null);
                rotateKey();
              }}
              className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor={reasonInputId} className="block text-sm font-medium text-foreground">
              Lý do hoàn tác <span className="text-rose-600">*</span>
            </label>
            <textarea
              id={reasonInputId}
              rows={3}
              maxLength={VFIN_UI_MAX_REASON_LENGTH}
              placeholder="Ghi rõ lý do hủy / đảo bút toán gốc…"
              value={reason}
              disabled={submitting}
              onChange={(e) => {
                setReason(e.target.value);
                setErrorMsg(null);
                rotateKey();
              }}
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
            <Button variant="secondary" disabled={submitting} onClick={() => handleClose(false)}>
              Hủy
            </Button>
            <Button type="submit" variant="danger" loading={submitting} disabled={submitting}>
              <RotateCcw className="h-4 w-4" aria-hidden />
              Xác nhận hoàn tác
            </Button>
          </div>
        </form>
      )}
    </FormDialog>
  );
}

// =============================================================================
// 3. Daily Reconciliation Dialog (Sub-Ledger Scoped + Never Auto-Adjusts Ledger)
// =============================================================================
export function CreateVendorReconciliationDialog({
  open,
  onOpenChange,
  vendorId,
  partnerKind = "VENDOR",
  vendorDisplayName,
  reconcilableSubLedgers,
  initialSubLedgerKey,
  defaultAsOfDate,
  onDataChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vendorId: string;
  partnerKind?: VendorFinancePartnerKind;
  vendorDisplayName: string;
  reconcilableSubLedgers: readonly VendorFinanceDetailSubLedger[];
  initialSubLedgerKey?: string | null;
  defaultAsOfDate: string;
  onDataChanged: () => void;
}) {
  const partnerLabel = formatPartnerKindLabelVi(partnerKind);
  const descriptionId = useId();
  const subLedgerSelectId = useId();
  const dateInputId = useId();
  const confirmedInputId = useId();
  const reasonInputId = useId();
  const fileInputId = useId();
  const notify = useNotify();

  const makeKey = (s: VendorFinanceDetailSubLedger) =>
    `${s.project_id ?? ""}:${s.accountant_ref ?? ""}:${s.contract_type}`;

  const defaultSubLedger =
    (initialSubLedgerKey
      ? reconcilableSubLedgers.find((s) => makeKey(s) === initialSubLedgerKey)
      : undefined) ??
    reconcilableSubLedgers[0] ??
    null;

  const [selectedKey, setSelectedKey] = useState<string>(
    defaultSubLedger ? makeKey(defaultSubLedger) : "",
  );
  const [asOfDate, setAsOfDate] = useState(defaultAsOfDate);
  const [confirmedInput, setConfirmedInput] = useState(
    defaultSubLedger?.current_balance_minor ?? "0",
  );
  const [reason, setReason] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => createClientIdempotencyKey());
  const [evidenceFile, setEvidenceFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [committedRec, setCommittedRec] =
    useState<VendorFinanceReconciliationProjection | null>(null);
  const [evidenceResumeState, setEvidenceResumeState] =
    useState<EvidenceUploadResumeState | null>(null);
  const [retryingEvidence, setRetryingEvidence] = useState(false);

  const rotateKey = () => setIdempotencyKey(createClientIdempotencyKey());

  const activeSubLedger =
    reconcilableSubLedgers.find((s) => makeKey(s) === selectedKey) ?? defaultSubLedger;
  const currentSystemBalanceMinor = activeSubLedger?.current_balance_minor ?? "0";

  const resetAll = () => {
    setSelectedKey(defaultSubLedger ? makeKey(defaultSubLedger) : "");
    setAsOfDate(defaultAsOfDate);
    setConfirmedInput(defaultSubLedger?.current_balance_minor ?? "0");
    setReason("");
    setIdempotencyKey(createClientIdempotencyKey());
    setEvidenceFile(null);
    setSubmitting(false);
    setErrorMsg(null);
    setCommittedRec(null);
    setEvidenceResumeState(null);
    setRetryingEvidence(false);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (submitting || retryingEvidence) return;
    if (!nextOpen) {
      resetAll();
    }
    onOpenChange(nextOpen);
  };

  const handleEvidencePick = (file: File | null) => {
    setErrorMsg(null);
    setEvidenceResumeState(null);
    if (!file) {
      setEvidenceFile(null);
      return;
    }
    const check = validateEvidenceFilePreflight(file);
    if (!check.ok) {
      setEvidenceFile(null);
      setErrorMsg(check.message);
      return;
    }
    setEvidenceFile(file);
  };

  const parsedConfirmed = normalizeSignedVndInput(confirmedInput);
  const previewDiff = parsedConfirmed.ok
    ? computeReconciliationDifferencePreview(currentSystemBalanceMinor, parsedConfirmed.canonical)
    : null;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (committedRec) return;
    setErrorMsg(null);

    if (!activeSubLedger || !activeSubLedger.project_id) {
      setErrorMsg("Vui lòng chọn sổ dự án hợp lệ để đối soát.");
      return;
    }

    if (evidenceFile) {
      const check = validateEvidenceFilePreflight(evidenceFile);
      if (!check.ok) {
        setErrorMsg(check.message);
        return;
      }
    }

    const built = buildCreateReconciliationRequest({
      partner_kind: partnerKind,
      project_id: activeSubLedger.project_id,
      accountant_ref: activeSubLedger.accountant_ref,
      contract_type: activeSubLedger.contract_type,
      as_of_date: asOfDate,
      confirmed_balance_input: confirmedInput,
      reason,
      idempotency_key: idempotencyKey,
    });
    if (!built.ok) {
      setErrorMsg(built.message);
      return;
    }

    setSubmitting(true);
    let savedRec: VendorFinanceReconciliationProjection;
    try {
      const res = await fetch(buildVendorReconciliationsUrl(vendorId), {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);

      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        if (classified.shouldRotateIdempotencyKey) {
          rotateKey();
        }
        setErrorMsg(classified.message);
        setSubmitting(false);
        return;
      }

      const parsed = parseCreateReconciliationEnvelope(json);
      if (!parsed) {
        setErrorMsg("Phản hồi ghi nhận đối soát từ máy chủ không hợp lệ.");
        setSubmitting(false);
        return;
      }
      savedRec = parsed.reconciliation;
    } catch {
      setErrorMsg(
        "Mất kết nối mạng khi lưu biên bản đối soát. Bạn có thể bấm Lưu đối soát lại an toàn.",
      );
      setSubmitting(false);
      return;
    }

    onDataChanged();

    if (!evidenceFile) {
      setSubmitting(false);
      notify.success({
        title: `Đã chốt đối soát ngày ${formatVietnamDateLabel(savedRec.as_of_date)}`,
        description: `${savedRec.project_display_name_snapshot ?? savedRec.project_id} · ${CONTRACT_TYPE_LABELS_VI[savedRec.contract_type]} · Chênh lệch: ${formatSignedVndDelta(savedRec.difference_minor)}`,
      });
      resetAll();
      onOpenChange(false);
      return;
    }

    const uploadRes = await uploadEvidenceForCommittedTarget({
      target_kind: "RECONCILIATION",
      target_id: savedRec.reconciliation_id,
      file: evidenceFile,
    });

    setSubmitting(false);

    if (!uploadRes.ok) {
      setCommittedRec(savedRec);
      setEvidenceResumeState(uploadRes.resumeState);
      setErrorMsg(uploadRes.message);
      return;
    }

    onDataChanged();
    notify.success({
      title: `Đã chốt đối soát ngày ${formatVietnamDateLabel(savedRec.as_of_date)} kèm ảnh bằng chứng`,
    });
    resetAll();
    onOpenChange(false);
  };

  const handleRetryEvidence = async () => {
    if (!committedRec || !evidenceFile) {
      setErrorMsg("Vui lòng chọn tệp ảnh JPEG hoặc PNG hợp lệ để tải lên.");
      return;
    }
    setRetryingEvidence(true);
    setErrorMsg(null);

    const uploadRes = await uploadEvidenceForCommittedTarget({
      target_kind: "RECONCILIATION",
      target_id: committedRec.reconciliation_id,
      file: evidenceFile,
      resumeState: evidenceResumeState,
    });

    setRetryingEvidence(false);

    if (!uploadRes.ok) {
      setEvidenceResumeState(uploadRes.resumeState);
      setErrorMsg(uploadRes.message);
      return;
    }

    onDataChanged();
    notify.success({
      title: `Đã đính kèm ảnh bằng chứng đối soát ngày ${formatVietnamDateLabel(committedRec.as_of_date)}`,
    });
    resetAll();
    onOpenChange(false);
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={handleOpenChange}
      closeDisabled={submitting || retryingEvidence}
      title={
        committedRec
          ? `Đối soát ngày ${formatVietnamDateLabel(committedRec.as_of_date)} đã lưu — Hoàn tất ảnh`
          : `Chốt đối soát công nợ (${partnerLabel}) — ${vendorDisplayName}`
      }
      description="Ghi nhận số dư hệ thống của sổ Dự án × Kế toán phụ trách, số dư Vendor xác nhận và chênh lệch tại ngày chốt. Đối soát KHÔNG tự động tạo bút toán điều chỉnh sổ cái."
      descriptionId={descriptionId}
      dataTestId="vfin-reconciliation-dialog"
    >
      {committedRec ? (
        <div className="space-y-4" data-testid="vfin-reconciliation-evidence-recovery">
          <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5 text-sm">
            <div className="flex items-center gap-2 font-semibold text-foreground">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden />
              <span>
                Đã lưu đối soát ngày {formatVietnamDateLabel(committedRec.as_of_date)} an toàn
              </span>
            </div>
            <p className="mt-1 text-xs text-muted">
              Sổ dự án:{" "}
              <strong className="text-foreground">
                {committedRec.project_display_name_snapshot ?? committedRec.project_id}
              </strong>{" "}
              · Kế toán phụ trách:{" "}
              <strong className="text-foreground">
                {committedRec.responsible_accountant_display_name ?? "—"}
              </strong>{" "}
              · Loại HĐ:{" "}
              <strong className="text-foreground">
                {CONTRACT_TYPE_LABELS_VI[committedRec.contract_type]}
              </strong>
            </p>
            <p className="mt-0.5 text-xs text-muted">
              Hệ thống:{" "}
              <strong className="font-mono text-foreground">
                {formatVndMinor(committedRec.system_balance_minor)}
              </strong>{" "}
              · Xác nhận:{" "}
              <strong className="font-mono text-foreground">
                {formatVndMinor(committedRec.confirmed_balance_minor)}
              </strong>{" "}
              · Chênh lệch:{" "}
              <strong className="font-mono text-foreground">
                {formatSignedVndDelta(committedRec.difference_minor)}
              </strong>
            </p>
          </div>

          {errorMsg ? (
            <Alert tone="warning" role="alert" title="Tải ảnh bằng chứng chưa hoàn tất">
              <p>{errorMsg}</p>
            </Alert>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor={fileInputId} className="block text-sm font-medium text-foreground">
              Tệp ảnh biên bản / xác nhận đối soát (JPEG / PNG, tối đa 10 MB)
            </label>
            <input
              id={fileInputId}
              type="file"
              accept="image/jpeg,image/png"
              disabled={retryingEvidence}
              onChange={(e) => handleEvidencePick(e.target.files?.[0] ?? null)}
              className="block min-h-11 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground file:mr-3 file:rounded-md file:border-0 file:bg-primary/10 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
            <Button
              variant="secondary"
              disabled={retryingEvidence}
              onClick={() => handleOpenChange(false)}
            >
              Đóng (tải ảnh sau)
            </Button>
            <Button
              variant="primary"
              loading={retryingEvidence}
              disabled={!evidenceFile || retryingEvidence}
              onClick={() => void handleRetryEvidence()}
            >
              <ImagePlus className="h-4 w-4" aria-hidden />
              Thử tải lại ảnh
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
          <Alert tone="info" title="Không tự động sinh điều chỉnh (adjustment)">
            <p>
              Máy chủ sẽ tự động tính số dư hệ thống của đúng sổ{" "}
              <strong>Dự án × Kế toán phụ trách</strong> đến hết ngày đối soát và lưu chênh lệch.
              Nếu cần điều chỉnh công nợ sau khi đối soát, Kế toán lập riêng bút toán Điều chỉnh
              tăng / giảm kèm lý do.
            </p>
          </Alert>

          {errorMsg ? (
            <Alert tone="error" role="alert" title="Không thể lưu đối soát">
              <p>{errorMsg}</p>
            </Alert>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor={subLedgerSelectId} className="block text-sm font-medium text-foreground">
              Sổ chi tiết cần đối soát (Dự án × Kế toán phụ trách × Loại hợp đồng){" "}
              <span className="text-rose-600">*</span>
            </label>
            <select
              id={subLedgerSelectId}
              data-testid="vfin-reconciliation-subledger-select"
              value={selectedKey}
              disabled={submitting}
              onChange={(e) => {
                const nextKey = e.target.value;
                setSelectedKey(nextKey);
                const nextSub = reconcilableSubLedgers.find((s) => makeKey(s) === nextKey);
                if (nextSub) {
                  setConfirmedInput(nextSub.current_balance_minor);
                }
                setErrorMsg(null);
                rotateKey();
              }}
              className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              {reconcilableSubLedgers.map((sub) => {
                const k = makeKey(sub);
                return (
                  <option key={k} value={k}>
                    {sub.project_display_name ?? sub.project_id} ({sub.project_id}) ·{" "}
                    {CONTRACT_TYPE_LABELS_VI[sub.contract_type]} · KT:{" "}
                    {sub.responsible_accountant_display_name ?? "—"} · Số dư:{" "}
                    {formatVndMinor(sub.current_balance_minor)}
                  </option>
                );
              })}
            </select>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor={dateInputId} className="block text-sm font-medium text-foreground">
                Ngày chốt đối soát <span className="text-rose-600">*</span>
              </label>
              <VnDateField
                id={dateInputId}
                value={asOfDate}
                disabled={submitting}
                onChange={(iso) => {
                  setAsOfDate(iso);
                  setErrorMsg(null);
                  rotateKey();
                }}
                className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={confirmedInputId}
                className="block text-sm font-medium text-foreground"
              >
                Số dư Vendor xác nhận trên sổ này (VND) <span className="text-rose-600">*</span>
              </label>
              <input
                id={confirmedInputId}
                type="text"
                inputMode="text"
                autoComplete="off"
                placeholder="Dương: phải trả, Âm: dư ứng, hoặc 0"
                value={confirmedInput}
                disabled={submitting}
                onChange={(e) => {
                  setConfirmedInput(e.target.value);
                  setErrorMsg(null);
                  rotateKey();
                }}
                className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm tabular-nums text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 rounded-xl border border-border bg-surface-muted/50 p-3 text-xs sm:grid-cols-3">
            <div>
              <p className="text-muted">Số dư sổ hiện tại (tham chiếu)</p>
              <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
                {formatVndMinor(currentSystemBalanceMinor)}
              </p>
            </div>
            <div>
              <p className="text-muted">Số dư Vendor xác nhận</p>
              <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
                {parsedConfirmed.ok ? formatVndMinor(parsedConfirmed.canonical) : "—"}
              </p>
            </div>
            <div>
              <p className="text-muted">Ước tính chênh lệch (so với hiện tại)</p>
              <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
                {previewDiff !== null ? formatSignedVndDelta(previewDiff) : "—"}
              </p>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor={reasonInputId} className="block text-sm font-medium text-foreground">
              Ghi chú / Kết luận đối soát <span className="text-rose-600">*</span>
            </label>
            <textarea
              id={reasonInputId}
              rows={3}
              maxLength={VFIN_UI_MAX_REASON_LENGTH}
              placeholder="Ghi rõ người xác nhận phía Vendor, biên bản đối chiếu hoặc nguyên nhân chênh lệch (nếu có)…"
              value={reason}
              disabled={submitting}
              onChange={(e) => {
                setReason(e.target.value);
                setErrorMsg(null);
                rotateKey();
              }}
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </div>

          <div className="space-y-1.5 rounded-xl border border-border bg-surface-muted/40 p-3">
            <label htmlFor={fileInputId} className="block text-sm font-medium text-foreground">
              Ảnh biên bản / tin nhắn xác nhận đối soát (tùy chọn — JPEG / PNG, tối đa 10 MB)
            </label>
            <input
              id={fileInputId}
              type="file"
              accept="image/jpeg,image/png"
              disabled={submitting}
              onChange={(e) => handleEvidencePick(e.target.files?.[0] ?? null)}
              className="block min-h-11 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground file:mr-3 file:rounded-md file:border-0 file:bg-primary/10 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
            <Button
              variant="secondary"
              disabled={submitting}
              onClick={() => handleOpenChange(false)}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" loading={submitting} disabled={submitting}>
              <Scale className="h-4 w-4" aria-hidden />
              Lưu đối soát
            </Button>
          </div>
        </form>
      )}
    </FormDialog>
  );
}

// =============================================================================
// 4. Classify Legacy / Unclassified Sub-Ledger Dialog
//    (`POST /api/vendor-finance/vendors/[vendorId]/classify-contract-type`)
// =============================================================================
export function ClassifyVendorSubLedgerDialog({
  open,
  onOpenChange,
  vendorId,
  partnerKind = "VENDOR",
  vendorDisplayName,
  subLedger,
  onClassified,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vendorId: string;
  partnerKind?: VendorFinancePartnerKind;
  vendorDisplayName: string;
  subLedger: VendorFinanceDetailSubLedger | null;
  onClassified: (targetContractType: VendorFinanceClassifiedContractType) => void;
}) {
  const partnerLabel = formatPartnerKindLabelVi(partnerKind);
  const descriptionId = useId();
  const targetSelectId = useId();
  const reasonInputId = useId();
  const notify = useNotify();

  const [targetContractType, setTargetContractType] =
    useState<VendorFinanceClassifiedContractType>("SEASONAL");
  const [reason, setReason] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => createClientIdempotencyKey());
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const rotateKey = () => setIdempotencyKey(createClientIdempotencyKey());

  const handleClose = (nextOpen: boolean) => {
    if (submitting) return;
    if (!nextOpen) {
      setTargetContractType("SEASONAL");
      setReason("");
      setIdempotencyKey(createClientIdempotencyKey());
      setErrorMsg(null);
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!subLedger || !subLedger.project_id || !subLedger.accountant_ref) {
      setErrorMsg("Vui lòng chọn sổ dự án chưa phân loại hợp lệ.");
      return;
    }
    setErrorMsg(null);

    const built = buildClassifySubLedgerRequest({
      partner_kind: partnerKind,
      project_id: subLedger.project_id,
      accountant_ref: subLedger.accountant_ref,
      target_contract_type: targetContractType,
      reason,
      idempotency_key: idempotencyKey,
    });
    if (!built.ok) {
      setErrorMsg(built.message);
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(buildClassifySubLedgerUrl(vendorId), {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);

      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        if (classified.shouldRotateIdempotencyKey) {
          rotateKey();
        }
        setErrorMsg(classified.message);
        setSubmitting(false);
        return;
      }

      const parsed = parseClassifySubLedgerEnvelope(json);
      if (!parsed) {
        setErrorMsg("Phản hồi phân loại loại hợp đồng từ máy chủ không hợp lệ.");
        setSubmitting(false);
        return;
      }

      setSubmitting(false);
      notify.success({
        title: `Đã phân loại sổ sang ${CONTRACT_TYPE_LABELS_VI[parsed.classification.target_contract_type]}`,
        description: `${parsed.classification.project_display_name_snapshot ?? parsed.classification.project_id} · Đã gắn nhãn ${parsed.classification.classified_entry_count} bút toán và ${parsed.classification.classified_reconciliation_count} đối soát (giữ nguyên số tiền và lịch sử).`,
      });
      onClassified(parsed.classification.target_contract_type);
      handleClose(false);
    } catch {
      setErrorMsg(
        "Mất kết nối mạng khi gửi yêu cầu phân loại sổ. Bạn có thể bấm Xác nhận phân loại lại an toàn (hệ thống giữ nguyên Idempotency-Key).",
      );
      setSubmitting(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={handleClose}
      closeDisabled={submitting}
      title={`Phân loại loại hợp đồng (${partnerLabel}) — ${vendorDisplayName}`}
      description="Phân loại tường minh sổ đang ở trạng thái Chưa phân loại sang Hợp đồng Thời vụ hoặc Hợp đồng Chính thức. Thao tác giữ nguyên tuyệt đối số tiền, ngày thực hiện giao dịch, số chứng từ và lịch sử bút toán, đồng thời ghi nhận đầy đủ nhật ký kiểm toán."
      descriptionId={descriptionId}
      dataTestId="vfin-classify-subledger-dialog"
    >
      {!subLedger ? null : (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
          <div className="rounded-xl border border-border bg-surface-muted/60 p-3.5 text-xs space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-foreground">
                {subLedger.project_display_name ?? subLedger.project_id} ({subLedger.project_id})
              </span>
              <StatusBadge tone="warning">Nguồn: {CONTRACT_TYPE_LABELS_VI.UNCLASSIFIED}</StatusBadge>
            </div>
            <p className="text-muted">
              Kế toán phụ trách sổ:{" "}
              <strong className="text-foreground">
                {subLedger.responsible_accountant_display_name ?? "—"}
              </strong>
            </p>
            <p className="text-muted">
              Số dư hiện tại:{" "}
              <strong className="font-mono text-foreground">
                {formatVndMinor(subLedger.current_balance_minor)}
              </strong>{" "}
              · Số bút toán giữ nguyên:{" "}
              <strong className="font-mono text-foreground">{subLedger.entry_count}</strong>
            </p>
          </div>

          <Alert tone="info" title="An toàn dữ liệu & Không đổi loại âm thầm">
            <p>
              Sau khi phân loại sang <strong>Thời vụ</strong> hoặc <strong>Chính thức</strong>, hệ
              thống khóa phân loại một chiều (không cho phép phân loại lặp hoặc đổi sang loại khác)
              và từ chối nếu sổ đích cùng loại hợp đồng đã có dữ liệu để tránh trộn hai chuỗi số dư.
            </p>
          </Alert>

          {errorMsg ? (
            <Alert tone="error" role="alert" title="Không thể phân loại sổ">
              <p>{errorMsg}</p>
            </Alert>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor={targetSelectId} className="block text-sm font-medium text-foreground">
              Loại hợp đồng đích cần gắn cho sổ này <span className="text-rose-600">*</span>
            </label>
            <select
              id={targetSelectId}
              data-testid="vfin-classify-target-contract-type-select"
              value={targetContractType}
              disabled={submitting}
              onChange={(e) => {
                setTargetContractType(e.target.value as VendorFinanceClassifiedContractType);
                setErrorMsg(null);
                rotateKey();
              }}
              className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              {VFIN_UI_CLASSIFIED_CONTRACT_TYPES.map((ct) => (
                <option key={ct} value={ct}>
                  {CONTRACT_TYPE_LABELS_VI[ct]}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor={reasonInputId} className="block text-sm font-medium text-foreground">
              Lý do / Căn cứ phân loại dữ liệu cũ <span className="text-rose-600">*</span>
            </label>
            <textarea
              id={reasonInputId}
              rows={3}
              maxLength={VFIN_UI_MAX_REASON_LENGTH}
              placeholder="Ghi rõ căn cứ hợp đồng / bảng đối chiếu xác nhận toàn bộ bút toán trên sổ này thuộc Hợp đồng Thời vụ hay Chính thức…"
              value={reason}
              disabled={submitting}
              onChange={(e) => {
                setReason(e.target.value);
                setErrorMsg(null);
                rotateKey();
              }}
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
            <Button variant="secondary" disabled={submitting} onClick={() => handleClose(false)}>
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={submitting}
              disabled={submitting}
              data-testid="vfin-classify-submit-btn"
            >
              <Layers className="h-4 w-4" aria-hidden />
              Xác nhận phân loại sổ
            </Button>
          </div>
        </form>
      )}
    </FormDialog>
  );
}

// =============================================================================
// 6. Fund Shared Vendor Advance Dialog (`POST /api/vendor-finance/vendors/[vendorId]/shared-advances/fund`)
// =============================================================================
export function FundVendorSharedAdvanceDialog({
  open,
  onOpenChange,
  vendorId,
  partnerKind = "VENDOR",
  vendorDisplayName,
  currentSharedAdvanceMinor,
  defaultDate,
  onDataChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vendorId: string;
  partnerKind?: VendorFinancePartnerKind;
  vendorDisplayName: string;
  currentSharedAdvanceMinor: string;
  defaultDate: string;
  onDataChanged: () => void;
}) {
  const partnerLabel = formatPartnerKindLabelVi(partnerKind);
  const descriptionId = useId();
  const amountInputId = useId();
  const dateInputId = useId();
  const reasonInputId = useId();
  const notify = useNotify();

  const [amountInput, setAmountInput] = useState("");
  const [effectiveDate, setEffectiveDate] = useState(defaultDate);
  const [reason, setReason] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => createClientIdempotencyKey());
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const rotateKey = () => setIdempotencyKey(createClientIdempotencyKey());

  const handleClose = (nextOpen: boolean) => {
    if (submitting) return;
    if (!nextOpen) {
      setAmountInput("");
      setEffectiveDate(defaultDate);
      setReason("");
      setIdempotencyKey(createClientIdempotencyKey());
      setErrorMsg(null);
    }
    onOpenChange(nextOpen);
  };

  const parsedAmountPreview = normalizePositiveVndInput(amountInput);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMsg(null);

    const built = buildFundSharedAdvanceRequest({
      partner_kind: partnerKind,
      amount_input: amountInput,
      effective_date: effectiveDate,
      reason,
      idempotency_key: idempotencyKey,
    });
    if (!built.ok) {
      setErrorMsg(built.message);
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(buildFundVendorSharedAdvanceUrl(vendorId), {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);

      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        if (classified.shouldRotateIdempotencyKey) {
          rotateKey();
        }
        setErrorMsg(classified.message);
        setSubmitting(false);
        return;
      }

      const parsed = parseFundSharedAdvanceEnvelope(json);
      if (!parsed) {
        setErrorMsg("Phản hồi ứng tiền dùng chung từ máy chủ không hợp lệ.");
        setSubmitting(false);
        return;
      }

      setSubmitting(false);
      notify.success({
        title: `Đã ghi nhận ứng tiền ${parsed.movement.document_no}`,
        description: `Số dư ứng dùng chung mới: ${formatVndMinor(parsed.shared_advance_balance_minor)}`,
      });
      onDataChanged();
      handleClose(false);
    } catch {
      setErrorMsg("Mất kết nối mạng khi gửi yêu cầu ứng tiền. Bạn có thể bấm Xác nhận lại an toàn.");
      setSubmitting(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={handleClose}
      closeDisabled={submitting}
      title={`Ứng tiền cho ${partnerLabel} — ${vendorDisplayName}`}
      description="Ghi nhận khoản ứng dùng chung cấp Vendor (không gắn dự án ở bước chi ứng). Số dư này được theo dõi độc lập với công nợ các sổ dự án và có thể được kế toán dự án khấu trừ dần vào sổ phải trả."
      descriptionId={descriptionId}
      dataTestId="vfin-fund-shared-advance-dialog"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
        <div className="rounded-xl border border-border bg-surface-muted/60 p-3.5 text-xs space-y-1">
          <p className="text-muted">
            Vendor: <strong className="text-foreground">{vendorDisplayName}</strong> ({vendorId})
          </p>
          <p className="text-muted">
            Số dư ứng dùng chung hiện tại:{" "}
            <strong className="font-mono text-primary">
              {formatVndMinor(currentSharedAdvanceMinor)}
            </strong>
          </p>
        </div>

        {errorMsg ? (
          <Alert tone="error" role="alert" title="Không thể ghi nhận ứng tiền">
            <p>{errorMsg}</p>
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor={amountInputId} className="block text-sm font-medium text-foreground">
              Số tiền ứng (VND nguyên dương) <span className="text-rose-600">*</span>
            </label>
            <input
              id={amountInputId}
              data-testid="vfin-fund-advance-amount-input"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder="Ví dụ: 50000000"
              value={amountInput}
              disabled={submitting}
              onChange={(e) => {
                setAmountInput(e.target.value);
                setErrorMsg(null);
                rotateKey();
              }}
              className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm tabular-nums text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
            <p aria-live="polite" className="text-xs text-muted">
              {amountInput.trim().length === 0 ? (
                "Nhập số nguyên VND dương."
              ) : parsedAmountPreview.ok ? (
                <>
                  Sẽ cộng thêm:{" "}
                  <strong className="font-mono text-foreground">
                    +{formatVndMinor(parsedAmountPreview.canonical)}
                  </strong>
                </>
              ) : (
                <span className="text-rose-600 dark:text-rose-300">
                  {parsedAmountPreview.message}
                </span>
              )}
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor={dateInputId} className="block text-sm font-medium text-foreground">
              Ngày thực hiện giao dịch <span className="text-rose-600">*</span>
            </label>
            <VnDateField
              id={dateInputId}
              data-testid="vfin-fund-advance-date-input"
              value={effectiveDate}
              disabled={submitting}
              onChange={(iso) => {
                setEffectiveDate(iso);
                setErrorMsg(null);
                rotateKey();
              }}
              className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor={reasonInputId} className="block text-sm font-medium text-foreground">
            Lý do / Diễn giải chứng từ ứng <span className="text-rose-600">*</span>
          </label>
          <textarea
            id={reasonInputId}
            data-testid="vfin-fund-advance-reason-input"
            rows={3}
            maxLength={VFIN_UI_MAX_REASON_LENGTH}
            placeholder="Ghi rõ căn cứ đề nghị tạm ứng, đợt chuyển tiền hoặc nội dung thỏa thuận với Vendor…"
            value={reason}
            disabled={submitting}
            onChange={(e) => {
              setReason(e.target.value);
              setErrorMsg(null);
              rotateKey();
            }}
            className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          />
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
          <Button variant="secondary" disabled={submitting} onClick={() => handleClose(false)}>
            Hủy
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={submitting}
            disabled={submitting}
            data-testid="vfin-fund-advance-submit-btn"
          >
            Xác nhận ứng tiền
          </Button>
        </div>
      </form>
    </FormDialog>
  );
}

// =============================================================================
// 7. Record Vendor Refund Dialog (`POST /api/vendor-finance/vendors/[vendorId]/shared-advances/refund`)
// =============================================================================
export function RecordVendorRefundDialog({
  open,
  onOpenChange,
  vendorId,
  partnerKind = "VENDOR",
  vendorDisplayName,
  currentSharedAdvanceMinor,
  defaultDate,
  onDataChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vendorId: string;
  partnerKind?: VendorFinancePartnerKind;
  vendorDisplayName: string;
  currentSharedAdvanceMinor: string;
  defaultDate: string;
  onDataChanged: () => void;
}) {
  const partnerLabel = formatPartnerKindLabelVi(partnerKind);
  const descriptionId = useId();
  const amountInputId = useId();
  const dateInputId = useId();
  const reasonInputId = useId();
  const notify = useNotify();

  const [amountInput, setAmountInput] = useState("");
  const [effectiveDate, setEffectiveDate] = useState(defaultDate);
  const [reason, setReason] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => createClientIdempotencyKey());
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const rotateKey = () => setIdempotencyKey(createClientIdempotencyKey());

  const handleClose = (nextOpen: boolean) => {
    if (submitting) return;
    if (!nextOpen) {
      setAmountInput("");
      setEffectiveDate(defaultDate);
      setReason("");
      setIdempotencyKey(createClientIdempotencyKey());
      setErrorMsg(null);
    }
    onOpenChange(nextOpen);
  };

  const parsedAmountPreview = normalizePositiveVndInput(amountInput);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMsg(null);

    const built = buildRecordVendorRefundRequest({
      partner_kind: partnerKind,
      amount_input: amountInput,
      effective_date: effectiveDate,
      reason,
      idempotency_key: idempotencyKey,
      available_shared_advance_minor: currentSharedAdvanceMinor,
    });
    if (!built.ok) {
      setErrorMsg(built.message);
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(buildRecordVendorRefundUrl(vendorId), {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);

      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        if (classified.shouldRotateIdempotencyKey) {
          rotateKey();
        }
        if (classified.code === "VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE") {
          onDataChanged();
        }
        setErrorMsg(classified.message);
        setSubmitting(false);
        return;
      }

      const parsed = parseRecordVendorRefundEnvelope(json);
      if (!parsed) {
        setErrorMsg("Phản hồi ghi nhận hoàn ứng từ máy chủ không hợp lệ.");
        setSubmitting(false);
        return;
      }

      setSubmitting(false);
      notify.success({
        title: `Đã ghi nhận Vendor hoàn ứng ${parsed.movement.document_no}`,
        description: `Số dư ứng dùng chung còn lại: ${formatVndMinor(parsed.shared_advance_balance_minor)}`,
      });
      onDataChanged();
      handleClose(false);
    } catch {
      setErrorMsg("Mất kết nối mạng khi gửi yêu cầu hoàn ứng. Bạn có thể bấm Xác nhận lại an toàn.");
      setSubmitting(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={handleClose}
      closeDisabled={submitting}
      title={`${partnerLabel} hoàn ứng — ${vendorDisplayName}`}
      description="Ghi nhận Vendor hoàn trả lại tiền ứng dùng chung cho công ty (giảm số dư ứng dùng chung của Vendor; không thay đổi số dư công nợ trên các sổ dự án)."
      descriptionId={descriptionId}
      dataTestId="vfin-record-vendor-refund-dialog"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
        <div className="rounded-xl border border-border bg-surface-muted/60 p-3.5 text-xs space-y-1">
          <p className="text-muted">
            Vendor: <strong className="text-foreground">{vendorDisplayName}</strong> ({vendorId})
          </p>
          <p className="text-muted">
            Số dư ứng dùng chung khả dụng để hoàn:{" "}
            <strong className="font-mono text-primary" data-testid="vfin-refund-available-balance">
              {formatVndMinor(currentSharedAdvanceMinor)}
            </strong>
          </p>
        </div>

        {errorMsg ? (
          <Alert tone="error" role="alert" title="Không thể ghi nhận hoàn ứng">
            <p>{errorMsg}</p>
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor={amountInputId} className="block text-sm font-medium text-foreground">
              Số tiền hoàn ứng (VND nguyên dương) <span className="text-rose-600">*</span>
            </label>
            <input
              id={amountInputId}
              data-testid="vfin-refund-amount-input"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder="Ví dụ: 10000000"
              value={amountInput}
              disabled={submitting}
              onChange={(e) => {
                setAmountInput(e.target.value);
                setErrorMsg(null);
                rotateKey();
              }}
              className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm tabular-nums text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
            <p aria-live="polite" className="text-xs text-muted">
              {amountInput.trim().length === 0 ? (
                `Tối đa: ${formatVndMinor(currentSharedAdvanceMinor)}`
              ) : parsedAmountPreview.ok ? (
                <>
                  Sẽ giảm ứng:{" "}
                  <strong className="font-mono text-foreground">
                    -{formatVndMinor(parsedAmountPreview.canonical)}
                  </strong>
                </>
              ) : (
                <span className="text-rose-600 dark:text-rose-300">
                  {parsedAmountPreview.message}
                </span>
              )}
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor={dateInputId} className="block text-sm font-medium text-foreground">
              Ngày thực hiện giao dịch <span className="text-rose-600">*</span>
            </label>
            <VnDateField
              id={dateInputId}
              data-testid="vfin-refund-date-input"
              value={effectiveDate}
              disabled={submitting}
              onChange={(iso) => {
                setEffectiveDate(iso);
                setErrorMsg(null);
                rotateKey();
              }}
              className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor={reasonInputId} className="block text-sm font-medium text-foreground">
            Lý do / Diễn giải hoàn ứng <span className="text-rose-600">*</span>
          </label>
          <textarea
            id={reasonInputId}
            data-testid="vfin-refund-reason-input"
            rows={3}
            maxLength={VFIN_UI_MAX_REASON_LENGTH}
            placeholder="Ghi rõ căn cứ phiếu thu / sao kê hoàn ứng từ Vendor…"
            value={reason}
            disabled={submitting}
            onChange={(e) => {
              setReason(e.target.value);
              setErrorMsg(null);
              rotateKey();
            }}
            className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          />
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
          <Button variant="secondary" disabled={submitting} onClick={() => handleClose(false)}>
            Hủy
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={submitting}
            disabled={submitting}
            data-testid="vfin-refund-submit-btn"
          >
            Xác nhận hoàn ứng
          </Button>
        </div>
      </form>
    </FormDialog>
  );
}

// =============================================================================
// 8. Reverse Shared Advance Movement Dialog (`POST /api/vendor-finance/shared-advances/[movementId]/reverse`)
// =============================================================================
export function ReverseVendorSharedAdvanceMovementDialog({
  open,
  onOpenChange,
  movement,
  defaultDate,
  onReversed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  movement: VendorFinanceSharedAdvanceMovementProjection | null;
  defaultDate: string;
  onReversed: () => void;
}) {
  const descriptionId = useId();
  const dateInputId = useId();
  const reasonInputId = useId();
  const notify = useNotify();

  const [effectiveDate, setEffectiveDate] = useState(defaultDate);
  const [reason, setReason] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => createClientIdempotencyKey());
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const rotateKey = () => setIdempotencyKey(createClientIdempotencyKey());

  const handleClose = (nextOpen: boolean) => {
    if (submitting) return;
    if (!nextOpen) {
      setEffectiveDate(defaultDate);
      setReason("");
      setIdempotencyKey(createClientIdempotencyKey());
      setErrorMsg(null);
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!movement) return;
    setErrorMsg(null);

    const built = buildReverseSharedAdvanceMovementRequest({
      effective_date: effectiveDate.trim().length > 0 ? effectiveDate : null,
      reason,
      idempotency_key: idempotencyKey,
    });
    if (!built.ok) {
      setErrorMsg(built.message);
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(buildReverseVendorSharedAdvanceMovementUrl(movement.movement_id), {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);

      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        if (classified.shouldRotateIdempotencyKey) {
          rotateKey();
        }
        if (classified.code === "VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE") {
          onReversed();
        }
        setErrorMsg(classified.message);
        setSubmitting(false);
        return;
      }

      const parsed = parseReverseSharedAdvanceMovementEnvelope(json);
      if (!parsed) {
        setErrorMsg("Phản hồi hoàn tác giao dịch ứng dùng chung từ máy chủ không hợp lệ.");
        setSubmitting(false);
        return;
      }

      setSubmitting(false);
      notify.success({
        title: `Đã tạo chứng từ hoàn tác ${parsed.reversal_movement.document_no}`,
        description: `Số dư ứng dùng chung sau hoàn tác: ${formatVndMinor(parsed.shared_advance_balance_minor)}`,
      });
      onReversed();
      handleClose(false);
    } catch {
      setErrorMsg(
        "Mất kết nối mạng khi gửi yêu cầu hoàn tác. Bạn có thể bấm Xác nhận hoàn tác lại an toàn.",
      );
      setSubmitting(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={handleClose}
      closeDisabled={submitting}
      title={movement ? `Hoàn tác giao dịch ứng ${movement.document_no}` : "Hoàn tác giao dịch ứng"}
      description="Hệ thống sổ cái bất biến (append-only): thao tác này tạo bút toán REVERSAL ngược dấu trên sổ ứng dùng chung. Nếu hoàn tác giao dịch Khấu trừ ứng dự án, hệ thống đồng thời hoàn tác nguyên tử cả bút toán khấu trừ trên sổ dự án tương ứng."
      descriptionId={descriptionId}
      dataTestId="vfin-reverse-shared-advance-dialog"
    >
      {!movement ? null : (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
          <div className="rounded-xl border border-border bg-surface-muted/60 p-3.5 text-xs space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono font-semibold text-foreground">{movement.document_no}</span>
              <StatusBadge tone="neutral">
                {SHARED_ADVANCE_MOVEMENT_TYPE_LABELS_VI[movement.movement_type]}
              </StatusBadge>
            </div>
            {movement.movement_type === "PROJECT_OFFSET_APPLIED" ? (
              <p className="text-muted">
                Dự án liên kết:{" "}
                <strong className="text-foreground">
                  {movement.project_display_name_snapshot ??
                    movement.project_id ??
                    VFIN_UI_REDACTED_FIELD_LABEL_VI}
                </strong>
                {movement.contract_type ? (
                  <>
                    {" · "}Loại HĐ:{" "}
                    <strong className="text-foreground">
                      {CONTRACT_TYPE_LABELS_VI[movement.contract_type]}
                    </strong>
                  </>
                ) : null}
              </p>
            ) : null}
            <p className="text-muted">
              Số tiền gốc:{" "}
              <strong className="font-mono text-foreground">
                {formatVndMinor(movement.amount_minor)}
              </strong>{" "}
              (Biến động ứng: {formatSignedVndDelta(movement.balance_delta_minor)}) · Ngày thực hiện
              giao dịch gốc:{" "}
              <strong className="font-mono">{formatVietnamDateLabel(movement.effective_date)}</strong>
            </p>
          </div>

          {errorMsg ? (
            <Alert tone="error" role="alert" title="Không thể hoàn tác giao dịch ứng">
              <p>{errorMsg}</p>
            </Alert>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor={dateInputId} className="block text-sm font-medium text-foreground">
              Ngày thực hiện giao dịch hoàn tác (để trống sẽ lấy ngày hiện tại máy chủ)
            </label>
            <VnDateField
              id={dateInputId}
              data-testid="vfin-reverse-shared-advance-date-input"
              value={effectiveDate}
              disabled={submitting}
              onChange={(iso) => {
                setEffectiveDate(iso);
                setErrorMsg(null);
                rotateKey();
              }}
              className="min-h-11 sm:min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor={reasonInputId} className="block text-sm font-medium text-foreground">
              Lý do hoàn tác <span className="text-rose-600">*</span>
            </label>
            <textarea
              id={reasonInputId}
              data-testid="vfin-reverse-shared-advance-reason-input"
              rows={3}
              maxLength={VFIN_UI_MAX_REASON_LENGTH}
              placeholder="Ghi rõ nguyên nhân hoàn tác giao dịch ứng dùng chung…"
              value={reason}
              disabled={submitting}
              onChange={(e) => {
                setReason(e.target.value);
                setErrorMsg(null);
                rotateKey();
              }}
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
            <Button variant="secondary" disabled={submitting} onClick={() => handleClose(false)}>
              Đóng
            </Button>
            <Button
              type="submit"
              variant="danger"
              loading={submitting}
              disabled={submitting}
              data-testid="vfin-reverse-shared-advance-submit-btn"
            >
              <RotateCcw className="h-4 w-4" aria-hidden />
              Xác nhận hoàn tác
            </Button>
          </div>
        </form>
      )}
    </FormDialog>
  );
}

// =============================================================================
// 8. Edit Entry Tax Dialog (Owner Decision #4: Update Tax on Open-Period Existing Entries)
// =============================================================================
export function EditEntryTaxDialog({
  open,
  onOpenChange,
  entry,
  partnerTaxType = null,
  partnerDefaultTaxRateBps = 0,
  onUpdated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entry: VendorFinanceEntryProjection | null;
  partnerTaxType?: VendorFinanceTaxType | null;
  partnerDefaultTaxRateBps?: number;
  onUpdated: () => void;
}) {
  const notify = useNotify();
  const descriptionId = useId();
  const rateInputId = useId();
  const amountInputId = useId();
  const reasonInputId = useId();

  const effectiveTaxType: VendorFinanceTaxType | null =
    entry?.tax_type ?? partnerTaxType ?? null;

  const [applyTax, setApplyTax] = useState<boolean>(true);
  const [taxRateInput, setTaxRateInput] = useState<string>("8");
  const [taxAmountOverrideInput, setTaxAmountOverrideInput] = useState<string>("");
  const [settleTaxImmediately, setSettleTaxImmediately] = useState<boolean>(false);
  const [reason, setReason] = useState<string>("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => createClientIdempotencyKey());
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const editTaxInitKey =
    open && entry ? `${entry.entry_id}:${effectiveTaxType ?? "NONE"}:${partnerDefaultTaxRateBps}` : "";
  const [prevEditTaxInitKey, setPrevEditTaxInitKey] = useState<string>("");
  if (open && entry && editTaxInitKey !== prevEditTaxInitKey) {
    setPrevEditTaxInitKey(editTaxInitKey);
    const existingTaxMinor = BigInt(entry.tax_amount_minor ?? "0");
    const hasExistingTax = existingTaxMinor > BigInt(0);
    setApplyTax(true);
    const defaultBps =
      (entry.tax_rate_bps ?? 0) > 0
        ? (entry.tax_rate_bps ?? 0)
        : partnerDefaultTaxRateBps > 0
          ? partnerDefaultTaxRateBps
          : effectiveTaxType === "TNCN"
            ? 1000
            : 800;
    setTaxRateInput(formatTaxRateBpsInputString(defaultBps));
    if (hasExistingTax) {
      const autoFromBps = computeTaxMinorFromRateBps(entry.amount_minor, defaultBps);
      setTaxAmountOverrideInput(
        autoFromBps === entry.tax_amount_minor ? "" : (entry.tax_amount_minor ?? ""),
      );
    } else {
      setTaxAmountOverrideInput("");
    }
    setSettleTaxImmediately(false);
    setReason("");
    setIdempotencyKey(createClientIdempotencyKey());
    setErrorMsg(null);
  } else if (!open && prevEditTaxInitKey !== "") {
    setPrevEditTaxInitKey("");
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!entry || submitting || !effectiveTaxType) return;
    setErrorMsg(null);

    let parsedRateBps: number | null = 0;
    if (applyTax) {
      const rateRes = parseTaxRatePercentToBps(taxRateInput);
      if (!rateRes.ok) {
        setErrorMsg(rateRes.message);
        return;
      }
      parsedRateBps = rateRes.bps;
    }

    const built = buildUpdateEntryTaxRequest({
      apply_tax: applyTax,
      tax_rate_bps: applyTax ? parsedRateBps : 0,
      tax_amount_input: applyTax
        ? taxAmountOverrideInput.trim().length > 0
          ? taxAmountOverrideInput
          : null
        : "0",
      settle_tax_immediately:
        applyTax && entry.entry_type !== "ADJUSTMENT_DECREASE" ? settleTaxImmediately : false,
      reason,
      idempotency_key: idempotencyKey,
    });
    if (!built.ok) {
      setErrorMsg(built.message);
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(buildUpdateEntryTaxUrl(entry.entry_id), {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        if (classified.shouldRotateIdempotencyKey) {
          setIdempotencyKey(createClientIdempotencyKey());
        }
        setErrorMsg(classified.message);
        setSubmitting(false);
        return;
      }
      const parsed = parseUpdateEntryTaxEnvelope(json);
      if (!parsed) {
        setErrorMsg("Phản hồi cập nhật thuế chứng từ từ máy chủ không hợp lệ.");
        setSubmitting(false);
        return;
      }
      setSubmitting(false);
      notify.success({
        title: `Đã cập nhật thuế cho ${parsed.entry.document_no}`,
        description: `Tiền thuế: ${formatVndMinor(parsed.entry.tax_amount_minor ?? "0")} (${formatTaxRateBpsPercent(parsed.entry.tax_rate_bps ?? 0)})`,
      });
      onUpdated();
      onOpenChange(false);
    } catch {
      setErrorMsg("Mất kết nối mạng khi cập nhật thuế chứng từ.");
      setSubmitting(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (submitting) return;
        onOpenChange(next);
      }}
      closeDisabled={submitting}
      title={entry ? `Nhập / sửa thuế chứng từ ${entry.document_no}` : "Nhập / sửa thuế chứng từ"}
      description="Áp dụng cho chứng từ phát sinh trong Kỳ công nợ đang mở và chưa tất toán thuế; giữ nguyên 100% số tiền công nợ gốc đối tác."
      descriptionId={descriptionId}
      dataTestId="vfin-edit-entry-tax-dialog"
    >
      {!entry ? null : !effectiveTaxType ? (
        <div className="space-y-4">
          <Alert tone="warning" title="Đối tác chưa được phân loại thuế">
            <p>
              Vui lòng cập nhật loại thuế (VAT hoặc TNCN) cho đối tác{" "}
              <strong>{entry.partner_display_name_snapshot ?? entry.vendor_display_name_snapshot}</strong>{" "}
              trước khi nhập thuế cho chứng từ cũ.
            </p>
          </Alert>
          <div className="flex justify-end">
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Đóng
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
          <div className="rounded-xl border border-border bg-surface-muted/50 p-3 text-xs space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="font-mono text-sm text-foreground">{entry.document_no}</strong>
              <StatusBadge tone="info">
                {effectiveTaxType} · {formatTaxPayeeLabelVi(effectiveTaxType)}
              </StatusBadge>
            </div>
            <p className="text-muted">
              {ENTRY_TYPE_LABELS_VI[entry.entry_type]} · Ngày thực hiện giao dịch:{" "}
              <strong className="text-foreground">{formatVietnamDateLabel(entry.effective_date)}</strong>
              {entry.period_label ? ` · ${entry.period_label}` : ""}
            </p>
            <p className="text-muted">
              Chi phí gốc đối tác (không đổi):{" "}
              <strong className="font-mono text-foreground">{formatVndMinor(entry.amount_minor)}</strong>
            </p>
          </div>

          {errorMsg ? (
            <Alert tone="error" role="alert" title="Không thể cập nhật thuế chứng từ">
              <p>{errorMsg}</p>
            </Alert>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold text-foreground select-none">
              <input
                type="checkbox"
                data-testid="vfin-edit-entry-apply-tax-checkbox"
                checked={applyTax}
                disabled={submitting}
                onChange={(e) => {
                  setApplyTax(e.target.checked);
                  if (!e.target.checked) setSettleTaxImmediately(false);
                  setIdempotencyKey(createClientIdempotencyKey());
                  setErrorMsg(null);
                }}
                className="h-4 w-4 rounded border-border accent-primary"
              />
              <span>Áp dụng Thuế {effectiveTaxType} cho chứng từ này</span>
            </label>
            {applyTax ? (
              <div className="flex items-center gap-1">
                {(effectiveTaxType === "VAT" ? ["8", "10", "0"] : ["10", "0"]).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setTaxRateInput(preset);
                      setTaxAmountOverrideInput("");
                      setIdempotencyKey(createClientIdempotencyKey());
                      setErrorMsg(null);
                    }}
                    className="rounded-md border border-border bg-surface-muted px-2 py-0.5 font-mono text-xs font-medium text-foreground hover:border-primary/50"
                  >
                    {preset}%
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {applyTax ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor={rateInputId} className="block text-xs font-semibold text-foreground">
                    Thuế suất (%)
                  </label>
                  <input
                    id={rateInputId}
                    data-testid="vfin-edit-entry-tax-rate-input"
                    type="text"
                    inputMode="decimal"
                    maxLength={6}
                    value={taxRateInput}
                    disabled={submitting}
                    onChange={(e) => {
                      setTaxRateInput(e.target.value);
                      setIdempotencyKey(createClientIdempotencyKey());
                      setErrorMsg(null);
                    }}
                    className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 font-mono text-sm text-foreground"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor={amountInputId} className="block text-xs font-semibold text-foreground">
                    Tiền thuế (VND — để trống tự tính theo %)
                  </label>
                  <input
                    id={amountInputId}
                    data-testid="vfin-edit-entry-tax-amount-input"
                    type="text"
                    inputMode="numeric"
                    value={taxAmountOverrideInput}
                    disabled={submitting}
                    onChange={(e) => {
                      setTaxAmountOverrideInput(e.target.value);
                      setIdempotencyKey(createClientIdempotencyKey());
                      setErrorMsg(null);
                    }}
                    placeholder="Tự tính từ chi phí gốc × %"
                    className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 font-mono text-sm text-foreground"
                  />
                </div>
              </div>

              {(() => {
                const rateRes = parseTaxRatePercentToBps(taxRateInput);
                const overrideTrimmed = taxAmountOverrideInput.trim();
                const overrideRes =
                  overrideTrimmed.length > 0
                    ? normalizeNonNegativeVndInput(overrideTrimmed)
                    : null;
                const previewTaxMinor =
                  overrideRes && overrideRes.ok
                    ? overrideRes.canonical
                    : rateRes.ok
                      ? computeTaxMinorFromRateBps(entry.amount_minor, rateRes.bps)
                      : "0";
                const previewTotalMinor = computeTotalCostMinor(
                  entry.amount_minor,
                  previewTaxMinor,
                  true,
                );
                const canImmediateSettle =
                  entry.entry_type !== "ADJUSTMENT_DECREASE" &&
                  BigInt(previewTaxMinor) > BigInt(0);
                return (
                  <div className="rounded-xl border border-primary/25 bg-primary/[0.03] p-3 text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono tabular-nums">
                      <span className="text-muted">
                        Tiền thuế sau lưu:{" "}
                        <strong className="text-foreground">
                          {formatAggregatedVndMinor(previewTaxMinor)}
                        </strong>
                      </span>
                      <span className="text-muted">
                        Tổng chi phí (Gốc + Thuế):{" "}
                        <strong className="text-[var(--navy)]">
                          {formatAggregatedVndMinor(previewTotalMinor)}
                        </strong>
                      </span>
                    </div>
                    {entry.entry_type !== "ADJUSTMENT_DECREASE" ? (
                      <label className="inline-flex cursor-pointer items-center gap-2 font-sans text-xs text-foreground select-none">
                        <input
                          type="checkbox"
                          data-testid="vfin-edit-entry-settle-now-checkbox"
                          checked={canImmediateSettle && settleTaxImmediately}
                          disabled={submitting || !canImmediateSettle}
                          onChange={(e) => {
                            setSettleTaxImmediately(e.target.checked);
                            setIdempotencyKey(createClientIdempotencyKey());
                          }}
                          className="h-4 w-4 rounded border-border accent-primary"
                        />
                        <span>
                          {effectiveTaxType === "VAT"
                            ? "Đã xuất HĐ VAT & thanh toán luôn khoản thuế này"
                            : "Đã nộp luôn khoản thuế TNCN này vào NSNN"}
                        </span>
                      </label>
                    ) : null}
                  </div>
                );
              })()}
            </div>
          ) : (
            <p className="text-xs text-muted">
              Bỏ chọn áp dụng thuế sẽ đặt tiền thuế của chứng từ này về 0 ₫.
            </p>
          )}

          <div className="space-y-1.5">
            <label htmlFor={reasonInputId} className="block text-sm font-medium text-foreground">
              Lý do nhập / cập nhật thuế <span className="text-rose-600">*</span>
            </label>
            <textarea
              id={reasonInputId}
              data-testid="vfin-edit-entry-tax-reason-input"
              rows={2}
              maxLength={VFIN_UI_MAX_REASON_LENGTH}
              value={reason}
              disabled={submitting}
              onChange={(e) => {
                setReason(e.target.value);
                setIdempotencyKey(createClientIdempotencyKey());
                setErrorMsg(null);
              }}
              placeholder="Ví dụ: Bổ sung thuế VAT 8% cho chứng từ trong kỳ đang mở…"
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={submitting}
              disabled={submitting}
              data-testid="vfin-edit-entry-tax-submit-btn"
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden />
              Lưu thông tin thuế
            </Button>
          </div>
        </form>
      )}
    </FormDialog>
  );
}

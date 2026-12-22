"use client";

import jsQR from "jsqr";
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  FileUp,
  Pencil,
  RefreshCw,
  Search,
  UserCheck,
  UserPlus,
  X,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type FormEvent,
} from "react";

import { useOrgBranding } from "@/lib/appearance/branding-context";
import {
  CRM_HANDOFFS_ENDPOINT,
  CRM_NOTIFICATIONS_CHANGED_EVENT,
  parseCrmPendingHandoffsResponse,
} from "@/components/direct-entry/crm-pending-handoffs-panel";
import { VnDateField } from "@/components/ui/vn-date-field";
import { FormDocumentUploadSlot } from "@/components/direct-entry/direct-entry-multi-entry-form";
import {
  BORROWED_CCCD_HELPER_NOTE,
  formatBorrowedCccdBadge,
  validateBorrowedCccdFields,
} from "./borrowed-cccd-helpers";
import {
  CatalogFilterCombobox,
  type CatalogFilterOption,
} from "@/components/ui/catalog-filter-combobox";
import { useNotify } from "@/components/ui/notify-provider";
import { buildCompanyDisplayNames } from "@/lib/display/company-display-name";
import { formatVnDate } from "@/lib/vn-date-format";
import {
  FORM_DOCUMENT_TYPES,
  getDefaultFormSaveUploadJobManager,
} from "@/lib/direct-entry/form-save-upload-job-manager";
import {
  firstActiveLaborTypeKey,
  sortedActiveLaborTypes,
} from "@/lib/direct-entry/labor-type-catalog-ui";
import type {
  WorkerAttachProjectRequest,
  WorkerAttachProjectResult,
  WorkerCreateProfileRequest,
  WorkerGender,
  WorkerIdentityEpisodeSummary,
  WorkerLoanHomeCandidate,
  WorkerLookupResult,
  WorkerProfileSummary,
  WorkerSearchItem,
} from "@/lib/direct-entry/worker-identity-contract";
import {
  DUPLICATE_CCCD_MESSAGE,
  QR_UNREADABLE_MESSAGE,
  SAVE_INDETERMINATE_MESSAGE,
  attachWorkerToProject,
  buildWorkerEpisodeLink,
  clearWorkerIntakeDraft,
  createCccdLookupController,
  createEmptyStep1Form,
  createEmptyWorkerIntakeDraft,
  createWorkerProfile,
  decodeCccdQrText,
  getWorkerProfileById,
  hasUnsavedWorkerIntakeDraft,
  loadWorkerIntakeDraft,
  normalizeCccd12,
  profileSummaryFromDetail,
  resolveStep1SearchAction,
  resolveStepIdempotencyKey,
  saveWorkerIntakeDraft,
  searchWorkerProfiles,
  updateWorkerProfileIntake,
  type CccdLookupController,
  type WorkerIntakeDraftState,
  type WorkerIntakeError,
  type WorkerIntakeStep1Form,
  type WorkerIntakeStep2Form,
} from "@/lib/direct-entry/worker-intake-client";
import type { DraftCatalog } from "@/lib/direct-entry/write-repository";
import styles from "./worker-intake-two-step.module.css";

type BarcodeDetectorLike = {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
};

type WindowWithBarcodeDetector = Window & {
  BarcodeDetector?: new (options?: { formats?: string[] }) => BarcodeDetectorLike;
};

type LookupUiState =
  | { kind: "idle" }
  | { kind: "loading"; cccd: string }
  | { kind: "existing"; cccd: string; result: WorkerLookupResult; profile: WorkerProfileSummary }
  | { kind: "not_found"; cccd: string; result: WorkerLookupResult }
  | { kind: "needs_reconciliation"; cccd: string; result: WorkerLookupResult }
  | { kind: "error"; cccd: string; error: WorkerIntakeError };

type CollisionState = {
  existingProfile: WorkerProfileSummary | null;
  typedForm: WorkerIntakeStep1Form;
  cccd: string;
};

type Step2OutcomeState =
  | { kind: "none" }
  | {
      kind: "attached";
      result: WorkerAttachProjectResult;
      projectName: string;
      loanCountsForRecruitmentKpi: boolean;
      borrowedBadgeText?: string | null;
    }
  | { kind: "existing_episode"; result: WorkerAttachProjectResult; projectName: string };

export type WorkerIntakeTwoStepProps = {
  today: string;
  catalog: DraftCatalog | null;
  capabilities: readonly string[];
  canManageReviewHolds?: boolean;
  initialProjectId?: string;
  initialWorkerId?: string;
  initialRecruiterId?: string;
  onSaved?: () => void | Promise<void>;
  onRefreshSession?: () => void | Promise<void>;
};

function genderLabel(value: string | null | undefined): string {
  if (value === "MALE") return "Nam";
  if (value === "FEMALE") return "Nữ";
  if (value === "OTHER") return "Khác";
  return "—";
}

function episodeStatusLabel(status: string): string {
  const normalized = status.trim().toUpperCase();
  if (normalized === "ON") return "Đang làm";
  if (normalized === "OFF") return "Đã nghỉ";
  if (normalized === "UNCONFIRMED" || normalized === "PENDING") return "Đang chờ việc";
  return status;
}

function episodeStatusBadgeClass(status: string): string {
  const normalized = status.trim().toUpperCase();
  if (normalized === "ON") return styles.badgeSuccess;
  if (normalized === "UNCONFIRMED" || normalized === "PENDING") return styles.badgeWarning;
  return styles.badge;
}

function normalizeGenderOption(raw: string | null | undefined): "" | WorkerGender {
  if (raw === "MALE" || raw === "FEMALE" || raw === "OTHER") return raw;
  return "";
}

function formFromProfile(profile: WorkerProfileSummary): WorkerIntakeStep1Form {
  return {
    display_name: profile.display_name,
    date_of_birth: profile.date_of_birth ?? "",
    gender: normalizeGenderOption(profile.gender),
    phone: profile.phone_masked === true ? "" : (profile.phone ?? ""),
    address: profile.address ?? "",
    national_id_issued_at: profile.national_id_issued_at ?? "",
  };
}

function buildLoginNextUrl(
  projectId?: string,
  workerId?: string,
  recruiterId?: string,
): string {
  const qs = new URLSearchParams();
  if (projectId) qs.set("project_id", projectId);
  if (workerId) qs.set("worker_id", workerId);
  if (recruiterId) qs.set("recruiter_id", recruiterId);
  const path = qs.toString() ? `/direct-entry?${qs.toString()}` : "/direct-entry";
  return `/login?next=${encodeURIComponent(path)}`;
}

async function tryDecodeCanvasWithJsQr(canvas: HTMLCanvasElement): Promise<string | null> {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: "attemptBoth",
  });
  return decoded?.data ?? null;
}

async function decodeQrRawTextFromImageFile(file: File): Promise<string | null> {
  if (typeof window === "undefined") return null;

  // 1. Native BarcodeDetector when available
  const DetectorCtor = (window as WindowWithBarcodeDetector).BarcodeDetector;
  if (DetectorCtor && typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      try {
        const detector = new DetectorCtor({ formats: ["qr_code"] });
        const matches = await detector.detect(bitmap);
        const first = matches.find((item) => typeof item.rawValue === "string" && item.rawValue.trim() !== "");
        if (first?.rawValue) return first.rawValue;
      } finally {
        bitmap.close();
      }
    } catch {
      // Fall through to canvas + jsQR
    }
  }

  // 2. Canvas + jsQR fallback (works on iOS Safari, Firefox, Zalo/Messenger WebView)
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("IMAGE_LOAD_FAILED"));
      element.src = objectUrl;
    });

    const scales = [1, 1400 / Math.max(img.naturalWidth, img.naturalHeight, 1), 900 / Math.max(img.naturalWidth, img.naturalHeight, 1)];
    const tried = new Set<string>();
    const canvas = document.createElement("canvas");
    for (const rawScale of scales) {
      const scale = Math.min(1, rawScale);
      const width = Math.max(1, Math.round(img.naturalWidth * scale));
      const height = Math.max(1, Math.round(img.naturalHeight * scale));
      const dimKey = `${width}x${height}`;
      if (tried.has(dimKey)) continue;
      tried.add(dimKey);
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) continue;
      ctx.drawImage(img, 0, 0, width, height);
      const found = await tryDecodeCanvasWithJsQr(canvas);
      if (found) return found;
    }
    return null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function resolveLoanHomeCandidates(
  profile: WorkerProfileSummary | null,
  targetProjectId: string,
): WorkerLoanHomeCandidate[] {
  if (!profile) return [];
  const base: WorkerLoanHomeCandidate[] =
    profile.loan_home_candidates ??
    profile.active_episodes
      .filter(
        (ep) => ep.employment_status === "ON" && ep.assignment_kind !== "TEMPORARY_LOAN",
      )
      .map((ep) => {
        const extra = ep as WorkerIdentityEpisodeSummary & Partial<WorkerLoanHomeCandidate>;
        return {
          entry_id: ep.entry_id,
          project_id: ep.project_id,
          project_name: ep.project_name,
          first_work_date: ep.first_work_date,
          recruiter_id: ep.recruiter_id ?? null,
          recruiter_display_name: extra.recruiter_display_name ?? null,
          provider_type: ep.provider_type ?? null,
          team_id: ep.team_id ?? null,
          collaborator_id: extra.collaborator_id ?? null,
          collaborator_display_name: extra.collaborator_display_name ?? null,
          vendor_id: extra.vendor_id ?? null,
          vendor_display_name: extra.vendor_display_name ?? null,
        };
      });
  return base.filter((ep) => !targetProjectId || ep.project_id !== targetProjectId);
}

export function applyLockedHomeRecruiterToStep2Form(
  form: WorkerIntakeStep2Form,
  homeCandidate: WorkerLoanHomeCandidate | null | undefined,
): WorkerIntakeStep2Form {
  if (!homeCandidate || !homeCandidate.recruiter_id) return form;
  const nextProvider: WorkerIntakeStep2Form["provider_type"] =
    homeCandidate.provider_type === "vendor"
      ? "vendor"
      : homeCandidate.collaborator_id
        ? "ctv"
        : "hrp";
  const nextRecruiterId = homeCandidate.recruiter_id;
  const nextCollaboratorId =
    nextProvider === "ctv" ? (homeCandidate.collaborator_id ?? "") : "";
  if (
    form.provider_type === nextProvider &&
    form.recruiter_id === nextRecruiterId &&
    form.collaborator_id === nextCollaboratorId
  ) {
    return form;
  }
  return {
    ...form,
    provider_type: nextProvider,
    recruiter_id: nextRecruiterId,
    collaborator_id: nextCollaboratorId,
  };
}

function isActiveHrpRecruiter(
  catalog: DraftCatalog | null | undefined,
  recruiterId: string,
): boolean {
  if (!recruiterId) return false;
  return (catalog?.recruiters ?? []).some(
    (r) => r.recruiter_id === recruiterId && r.provider_type === "hrp",
  );
}

function resetStep2RecruiterForKpiLoan(
  form: WorkerIntakeStep2Form,
  catalog: DraftCatalog | null | undefined,
): WorkerIntakeStep2Form {
  const keepRecruiter =
    (form.provider_type === "hrp" && (!catalog || isActiveHrpRecruiter(catalog, form.recruiter_id))) ||
    isActiveHrpRecruiter(catalog, form.recruiter_id);
  return {
    ...form,
    provider_type: "hrp",
    collaborator_id: "",
    recruiter_id: keepRecruiter ? form.recruiter_id : "",
  };
}

export function WorkerIntakeTwoStep({
  today,
  catalog,
  capabilities,
  canManageReviewHolds = false,
  initialProjectId,
  initialWorkerId,
  initialRecruiterId,
  onSaved,
  onRefreshSession,
}: WorkerIntakeTwoStepProps) {
  const notify = useNotify();
  const { shortName } = useOrgBranding();
  const uploadManager = useMemo(() => getDefaultFormSaveUploadJobManager(), []);
  const uploadSnapshot = useSyncExternalStore(
    uploadManager.subscribe,
    uploadManager.getSnapshot,
    uploadManager.getSnapshot,
  );

  const defaultLaborType = firstActiveLaborTypeKey(catalog?.labor_types);
  const [draft, setDraft] = useState<WorkerIntakeDraftState>(() =>
    createEmptyWorkerIntakeDraft(today, {
      projectId: initialProjectId,
      laborType: defaultLaborType,
    }),
  );
  const [draftHydrated, setDraftHydrated] = useState(false);

  const [lookupState, setLookupState] = useState<LookupUiState>({ kind: "idle" });
  const [collision, setCollision] = useState<CollisionState | null>(null);
  const [step1Busy, setStep1Busy] = useState(false);
  const [step1Error, setStep1Error] = useState<WorkerIntakeError | null>(null);

  // Step 1 inline personal-info edit (CCCD strictly read-only)
  const [inlineEditOpen, setInlineEditOpen] = useState(false);
  const [inlineEditForm, setInlineEditForm] = useState<WorkerIntakeStep1Form>(createEmptyStep1Form);
  const [inlineEditBusy, setInlineEditBusy] = useState(false);
  const [inlineEditError, setInlineEditError] = useState<WorkerIntakeError | null>(null);
  const [inlineEditMessage, setInlineEditMessage] = useState("");
  const inlineEditKeyRef = useRef<{ key: string | null; digest: string | null }>({
    key: null,
    digest: null,
  });

  // QR scan UI state
  const [qrMessage, setQrMessage] = useState<{ tone: "info" | "error" | "success"; text: string } | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [qrBusy, setQrBusy] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const cccdInputRef = useRef<HTMLInputElement | null>(null);

  // Unified Step-1 search box state (CCCD 12-digit auto-lookup + Vietnamese name / NLD- / hrp- / CMND search)
  const [unifiedQuery, setUnifiedQuery] = useState("");
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<WorkerSearchItem[] | null>(null);
  const [loadingWorkerId, setLoadingWorkerId] = useState<string | null>(null);

  // Deep-link initialWorkerId loading state
  const [initialWorkerLoadError, setInitialWorkerLoadError] = useState<string | null>(null);
  const [initialWorkerLoading, setInitialWorkerLoading] = useState(false);

  // CRM pending handoffs unobtrusive reminder banner above Step 1
  const [crmPendingHandoffCount, setCrmPendingHandoffCount] = useState(0);
  const [crmBannerDismissed, setCrmBannerDismissed] = useState(false);
  const [crmHandoffRefreshTick, setCrmHandoffRefreshTick] = useState(0);

  // Step 2 attach state
  const [step2Busy, setStep2Busy] = useState(false);
  const [step2Error, setStep2Error] = useState<WorkerIntakeError | null>(null);
  const [step2Outcome, setStep2Outcome] = useState<Step2OutcomeState>({ kind: "none" });
  const [step2ValidationMessage, setStep2ValidationMessage] = useState<string | null>(null);
  const [createWithoutOwnCccd, setCreateWithoutOwnCccd] = useState(false);
  const [borrowedOwnCccdInput, setBorrowedOwnCccdInput] = useState("");
  const [createdProfileWithoutOwnCccd, setCreatedProfileWithoutOwnCccd] = useState(false);
  const [isBorrowedId, setIsBorrowedId] = useState(false);
  const [borrowedHolderFullName, setBorrowedHolderFullName] = useState("");
  const [borrowedHolderCccd, setBorrowedHolderCccd] = useState("");
  const loanCountsForRecruitmentKpi = draft.step2Form.loan_counts_for_recruitment_kpi !== false;

  const [lookupController] = useState<CccdLookupController>(() => createCccdLookupController());
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef(0);
  const lookupRunSeqRef = useRef(0);
  const appliedInitialRecruiterKeyRef = useRef<string | null>(null);

  const projectOptions = useMemo(() => {
    const projects = catalog?.projects ?? [];
    const shortNames = buildCompanyDisplayNames(
      projects.map((p) => ({ key: p.project_id, fullName: p.display_name })),
    );
    return projects.map((project) => ({
      id: project.project_id,
      label: shortNames.get(project.project_id) ?? project.display_name,
      fullName: project.display_name,
    }));
  }, [catalog]);

  const activeLaborTypes = useMemo(
    () => sortedActiveLaborTypes(catalog?.labor_types),
    [catalog],
  );

  const filteredRecruiters = useMemo(() => {
    const provider = draft.step2Form.provider_type;
    if (!catalog || provider === "") return [];
    const targetProvider = provider === "ctv" ? "hrp" : provider;
    return catalog.recruiters.filter((recruiter) => recruiter.provider_type === targetProvider);
  }, [catalog, draft.step2Form.provider_type]);

  const activeCollaborators = useMemo(
    () => (catalog?.collaborators ?? []).filter((c) => c.active),
    [catalog],
  );

  const activeOtherHomeEpisodes = useMemo(
    () => resolveLoanHomeCandidates(draft.selectedProfile, draft.step2Form.project_id),
    [draft.selectedProfile, draft.step2Form.project_id],
  );
  const isTemporaryLoanSelected =
    draft.step2Form.assignment_kind === "TEMPORARY_LOAN" && activeOtherHomeEpisodes.length > 0;
  const selectedHomeCandidate = useMemo(
    () =>
      activeOtherHomeEpisodes.length === 1
        ? activeOtherHomeEpisodes[0]
        : (activeOtherHomeEpisodes.find(
            (ep) => ep.entry_id === draft.step2Form.loan_home_entry_id,
          ) ?? null),
    [activeOtherHomeEpisodes, draft.step2Form.loan_home_entry_id],
  );
  const isZeroKpiLoanRecruiterLocked =
    isTemporaryLoanSelected && !loanCountsForRecruitmentKpi;

  const projectComboboxOptions = useMemo<CatalogFilterOption[]>(
    () =>
      projectOptions.map((project) => ({
        id: project.id,
        label: project.label,
        keywords: `${project.fullName} ${project.id}`,
      })),
    [projectOptions],
  );

  const recruiterComboboxOptions = useMemo<CatalogFilterOption[]>(() => {
    const options = filteredRecruiters.map((recruiter) => ({
      id: recruiter.recruiter_id,
      label: recruiter.label,
      keywords:
        recruiter.provider_type === "vendor"
          ? `${recruiter.display_name} ${recruiter.vendor_id ?? ""}`.trim()
          : `${recruiter.display_name} ${recruiter.personnel_code ?? ""} ${recruiter.team_display_name ?? ""}`.trim(),
    }));
    const currentRecruiterId = draft.step2Form.recruiter_id;
    if (
      isZeroKpiLoanRecruiterLocked &&
      currentRecruiterId !== "" &&
      !options.some((opt) => opt.id === currentRecruiterId)
    ) {
      const matchedHome =
        selectedHomeCandidate?.recruiter_id === currentRecruiterId
          ? selectedHomeCandidate
          : null;
      const fallbackLabel =
        matchedHome?.recruiter_display_name?.trim() ||
        matchedHome?.vendor_display_name?.trim() ||
        currentRecruiterId;
      options.unshift({
        id: currentRecruiterId,
        label: fallbackLabel,
        keywords: fallbackLabel,
      });
    }
    return options;
  }, [
    draft.step2Form.recruiter_id,
    filteredRecruiters,
    isZeroKpiLoanRecruiterLocked,
    selectedHomeCandidate,
  ]);

  const collaboratorComboboxOptions = useMemo<CatalogFilterOption[]>(() => {
    const options = activeCollaborators.map((collab) => ({
      id: collab.collaborator_id,
      label: `${collab.display_name} (${collab.collaborator_id})`,
      keywords: `${collab.display_name} ${collab.collaborator_id}`,
    }));
    const currentCollabId = draft.step2Form.collaborator_id;
    if (
      isZeroKpiLoanRecruiterLocked &&
      draft.step2Form.provider_type === "ctv" &&
      currentCollabId !== "" &&
      !options.some((opt) => opt.id === currentCollabId)
    ) {
      const matchedHome =
        selectedHomeCandidate?.collaborator_id === currentCollabId
          ? selectedHomeCandidate
          : null;
      const inactiveCollab = (catalog?.collaborators ?? []).find(
        (c) => c.collaborator_id === currentCollabId,
      );
      const displayName =
        matchedHome?.collaborator_display_name?.trim() ||
        inactiveCollab?.display_name?.trim() ||
        "";
      const fallbackLabel = displayName
        ? `${displayName} (${currentCollabId})`
        : currentCollabId;
      options.unshift({
        id: currentCollabId,
        label: fallbackLabel,
        keywords: fallbackLabel,
      });
    }
    return options;
  }, [
    activeCollaborators,
    catalog?.collaborators,
    draft.step2Form.collaborator_id,
    draft.step2Form.provider_type,
    isZeroKpiLoanRecruiterLocked,
    selectedHomeCandidate,
  ]);

  const canUploadDocuments = capabilities.includes("document_upload");
  const uploadRowKey = draft.selectedProfile
    ? `intake-step2:${draft.selectedProfile.worker_id}`
    : "intake-step2:pending";
  const step2UploadSlots = uploadManager.getRowSlots(uploadRowKey);

  const cancelInFlightSearch = useCallback(() => {
    searchSeqRef.current += 1;
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    setSearchBusy(false);
    setLoadingWorkerId(null);
  }, []);

  const stopCamera = useCallback(() => {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (cameraStreamRef.current) {
      for (const track of cameraStreamRef.current.getTracks()) {
        track.stop();
      }
      cameraStreamRef.current = null;
    }
    setCameraOpen(false);
  }, []);

  useEffect(() => {
    return () => {
      lookupController.cancel();
      cancelInFlightSearch();
      stopCamera();
    };
  }, [cancelInFlightSearch, lookupController, stopCamera]);

  // Restore tab-scoped draft after mount (avoids SSR hydration mismatch).
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      const saved = loadWorkerIntakeDraft(today);
      const shouldRestore =
        saved !== null &&
        (!initialWorkerId || saved.selectedProfile?.worker_id === initialWorkerId);
      if (shouldRestore) {
        if (saved.cccdInput) {
          setUnifiedQuery(saved.cccdInput);
        }
        setDraft((current) => ({
          ...saved,
          step2Form: {
            ...saved.step2Form,
            project_id: initialProjectId || saved.step2Form.project_id || current.step2Form.project_id,
            labor_type: saved.step2Form.labor_type || defaultLaborType,
          },
        }));
        if (saved.selectedProfile) {
          setLookupState({
            kind: "existing",
            cccd: saved.selectedProfile.national_id ?? saved.cccdInput,
            result: {
              status: "EXISTING_PROFILE",
              cccd_ref: saved.selectedProfile.cccd_ref ?? "",
              national_id: saved.selectedProfile.national_id,
              national_id_masked: saved.selectedProfile.national_id_masked ?? "",
              profile: saved.selectedProfile,
              reconciliation: null,
            },
            profile: saved.selectedProfile,
          });
          if (saved.step2Indeterminate && saved.step2IdempotencyKey) {
            setStep2Error({
              kind: "SAVE_INDETERMINATE",
              status: 0,
              code: "SAVE_INDETERMINATE",
              message: SAVE_INDETERMINATE_MESSAGE,
              retryable: true,
              requiresReauth: false,
            });
          }
        } else if (
          saved.step1Indeterminate &&
          saved.step1IdempotencyKey &&
          normalizeCccd12(saved.cccdInput) !== null
        ) {
          const cccd = normalizeCccd12(saved.cccdInput)!;
          setLookupState({
            kind: "not_found",
            cccd,
            result: {
              status: "NOT_FOUND",
              cccd_ref: "",
              national_id: cccd,
              national_id_masked: `${cccd.slice(0, 3)}******${cccd.slice(-3)}`,
              profile: null,
              reconciliation: null,
            },
          });
          setStep1Error({
            kind: "SAVE_INDETERMINATE",
            status: 0,
            code: "SAVE_INDETERMINATE",
            message: SAVE_INDETERMINATE_MESSAGE,
            retryable: true,
            requiresReauth: false,
          });
        }
      }
      setDraftHydrated(true);
    });
    return () => {
      active = false;
    };
  }, [defaultLaborType, initialProjectId, initialWorkerId, today]);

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
        if (response.status !== 200) {
          setCrmPendingHandoffCount(0);
          return;
        }
        const body = (await response.json().catch(() => null)) as unknown;
        if (controller.signal.aborted) return;
        const parsed = parseCrmPendingHandoffsResponse(body);
        setCrmPendingHandoffCount(parsed.total_count);
      })
      .catch(() => {
        // Fail-open silently on network/auth errors so /direct-entry is never disrupted.
      });
    return () => {
      controller.abort();
    };
  }, [crmHandoffRefreshTick]);

  // Prefill Step 2 Nguồn tuyển + Người tuyển once from CRM handoff deep-link (?recruiter_id=...)
  // without overriding any manual choice made by QLDA.
  useEffect(() => {
    if (!initialRecruiterId || !catalog) return;
    const targetId = initialRecruiterId.trim().toLowerCase();
    const matched = catalog.recruiters.find(
      (r) => r.recruiter_id.toLowerCase() === targetId,
    );
    if (!matched) return;
    const applyKey = `${initialWorkerId ?? ""}:${targetId}`;
    if (appliedInitialRecruiterKeyRef.current === applyKey) return;
    appliedInitialRecruiterKeyRef.current = applyKey;

    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setDraft((current) => {
        if (
          current.step2Form.recruiter_id !== "" ||
          (current.step2Form.assignment_kind === "TEMPORARY_LOAN" &&
            current.step2Form.loan_counts_for_recruitment_kpi === false)
        ) {
          return current;
        }
        return {
          ...current,
          step2Form: {
            ...current.step2Form,
            provider_type: matched.provider_type === "vendor" ? "vendor" : "hrp",
            recruiter_id: matched.recruiter_id,
            collaborator_id: "",
          },
        };
      });
    });
    return () => {
      active = false;
    };
  }, [catalog, initialRecruiterId, initialWorkerId]);

  // Keep locked original home recruiter synced after mount / F5 sessionStorage restore.
  useEffect(() => {
    if (!draftHydrated || !isZeroKpiLoanRecruiterLocked || !selectedHomeCandidate) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setDraft((curr) => {
        if (
          curr.step2Form.assignment_kind !== "TEMPORARY_LOAN" ||
          curr.step2Form.loan_counts_for_recruitment_kpi !== false
        ) {
          return curr;
        }
        const nextForm = applyLockedHomeRecruiterToStep2Form(
          curr.step2Form,
          selectedHomeCandidate,
        );
        if (nextForm === curr.step2Form) return curr;
        return {
          ...curr,
          step2Form: nextForm,
        };
      });
    });
    return () => {
      active = false;
    };
  }, [draftHydrated, isZeroKpiLoanRecruiterLocked, selectedHomeCandidate]);

  // Apply default labor_type once catalog finishes loading if still empty.
  useEffect(() => {
    if (!defaultLaborType) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setDraft((current) => {
        if (current.step2Form.labor_type !== "") return current;
        return {
          ...current,
          step2Form: { ...current.step2Form, labor_type: defaultLaborType },
        };
      });
    });
    return () => {
      active = false;
    };
  }, [defaultLaborType]);

  // Persist tab-scoped draft on changes after hydration; clear once Step 2 attach succeeds.
  useEffect(() => {
    if (!draftHydrated) return;
    if (step2Outcome.kind === "attached") {
      clearWorkerIntakeDraft();
      return;
    }
    saveWorkerIntakeDraft({ ...draft, updatedAt: new Date().toISOString() });
  }, [draft, draftHydrated, step2Outcome.kind]);

  // Protect unsaved intake state & indeterminate retries against accidental tab close / refresh.
  useEffect(() => {
    if (step2Outcome.kind === "attached" || !hasUnsavedWorkerIntakeDraft(draft)) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [draft, step2Outcome.kind]);

  // Entrypoint AT-08: /direct-entry?worker_id=W loads root profile and jumps directly to Step 2.
  useEffect(() => {
    if (!initialWorkerId) return;
    let active = true;
    const abortController = new AbortController();
    void Promise.resolve().then(async () => {
      if (!active) return;
      lookupController.cancel();
      cancelInFlightSearch();
      setInitialWorkerLoading(true);
      setInitialWorkerLoadError(null);
      setCollision(null);
      setStep1Error(null);
      const res = await getWorkerProfileById({
        workerId: initialWorkerId,
        signal: abortController.signal,
      });
      if (!active) return;
      setInitialWorkerLoading(false);
      if (!res.ok) {
        if (res.error.kind === "ABORTED") return;
        setInitialWorkerLoadError(res.error.message);
        return;
      }
      const summary = profileSummaryFromDetail(res.profile);
      setUnifiedQuery(summary.national_id ?? summary.worker_code);
      setSearchResults(null);
      setSearchError(null);
      setLookupState({
        kind: "existing",
        cccd: summary.national_id ?? "",
        result: {
          status: "EXISTING_PROFILE",
          cccd_ref: summary.cccd_ref ?? "",
          national_id: summary.national_id,
          national_id_masked: summary.national_id_masked ?? "",
          profile: summary,
          reconciliation: null,
        },
        profile: summary,
      });
      setDraft((current) => {
        const sameWorker = current.selectedProfile?.worker_id === summary.worker_id;
        return {
          ...current,
          step: 2,
          cccdInput: summary.national_id ?? "",
          selectedProfile: summary,
          step1IdempotencyKey: null,
          step1PayloadDigest: null,
          step1Indeterminate: false,
          step1JustCreated: false,
          step2Form: {
            ...current.step2Form,
            project_id: initialProjectId || current.step2Form.project_id,
            labor_type: current.step2Form.labor_type || defaultLaborType,
          },
          step2IdempotencyKey: sameWorker ? current.step2IdempotencyKey : null,
          step2PayloadDigest: sameWorker ? current.step2PayloadDigest : null,
          step2Indeterminate: sameWorker ? current.step2Indeterminate : false,
          step2TargetSubmissionState: sameWorker ? current.step2TargetSubmissionState : null,
        };
      });
      setStep2Outcome({ kind: "none" });
      setStep2Error(null);
    });
    return () => {
      active = false;
      abortController.abort();
    };
  }, [cancelInFlightSearch, defaultLaborType, initialProjectId, initialWorkerId, lookupController]);

  const runCccdLookup = useCallback(async (rawCccd: string) => {
    const runSeq = ++lookupRunSeqRef.current;
    const normalized = normalizeCccd12(rawCccd);
    if (normalized === null) {
      setLookupState({
        kind: "error",
        cccd: rawCccd,
        error: {
          kind: "VALIDATION",
          status: 400,
          code: "WORKER_NATIONAL_ID_INVALID",
          message: "Số CCCD phải gồm đúng 12 chữ số hợp lệ (giữ nguyên số 0 ở đầu).",
          retryable: false,
          requiresReauth: false,
        },
      });
      return;
    }

    setStep1Error(null);
    setCollision(null);
    setInlineEditOpen(false);
    setInlineEditError(null);
    setInlineEditMessage("");
    setLookupState({ kind: "loading", cccd: normalized });

    const outcome = await lookupController.lookup(normalized);
    if (outcome.kind === "stale" || lookupRunSeqRef.current !== runSeq) return;

    if (outcome.kind === "invalid") {
      setLookupState({
        kind: "error",
        cccd: normalized,
        error: {
          kind: "VALIDATION",
          status: 400,
          code: "WORKER_NATIONAL_ID_INVALID",
          message: outcome.message,
          retryable: false,
          requiresReauth: false,
        },
      });
      return;
    }

    if (outcome.kind === "error") {
      setLookupState({ kind: "error", cccd: normalized, error: outcome.error });
      return;
    }

    const { data } = outcome;
    if (data.status === "EXISTING_PROFILE" && data.profile) {
      setLookupState({
        kind: "existing",
        cccd: normalized,
        result: data,
        profile: data.profile,
      });
      setDraft((current) => ({
        ...current,
        cccdInput: normalized,
        selectedProfile: data.profile,
        step1JustCreated: false,
        step1Indeterminate: false,
      }));
      return;
    }
    if (data.status === "NEEDS_RECONCILIATION") {
      await onRefreshSession?.();
      if (lookupRunSeqRef.current !== runSeq) return;
      setLookupState({ kind: "needs_reconciliation", cccd: normalized, result: data });
      setDraft((current) => ({
        ...current,
        cccdInput: normalized,
        selectedProfile: null,
        step1JustCreated: false,
      }));
      return;
    }
    setLookupState({ kind: "not_found", cccd: normalized, result: data });
    setDraft((current) => ({
      ...current,
      cccdInput: normalized,
      selectedProfile: null,
      step1JustCreated: false,
    }));
  }, [lookupController, onRefreshSession]);

  const handleUnifiedInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const value = event.currentTarget.value;
      cancelInFlightSearch();
      lookupController.cancel();
      lookupRunSeqRef.current += 1;

      setUnifiedQuery(value);
      setCreateWithoutOwnCccd(false);
      setCreatedProfileWithoutOwnCccd(false);
      setSearchResults(null);
      setSearchError(null);
      setCollision(null);
      setInlineEditOpen(false);
      setInlineEditError(null);
      setInlineEditMessage("");
      setStep1Error(null);
      setQrMessage(null);

      const action = resolveStep1SearchAction(value);
      if (action.kind === "cccd_lookup") {
        setDraft((current) => ({
          ...current,
          cccdInput: action.nationalId,
          selectedProfile: null,
          step1JustCreated: false,
          step1Indeterminate: false,
        }));
        void runCccdLookup(action.nationalId);
        return;
      }

      if (action.kind === "invalid_cccd") {
        setDraft((current) => ({
          ...current,
          cccdInput: action.rawText,
          selectedProfile: null,
          step1JustCreated: false,
          step1Indeterminate: false,
        }));
        setLookupState({
          kind: "error",
          cccd: action.rawText,
          error: {
            kind: "VALIDATION",
            status: 400,
            code: "WORKER_NATIONAL_ID_INVALID",
            message: action.message,
            retryable: false,
            requiresReauth: false,
          },
        });
        return;
      }

      setLookupState({ kind: "idle" });
      setDraft((current) => ({
        ...current,
        cccdInput: "",
        selectedProfile: null,
        step1JustCreated: false,
        step1Indeterminate: false,
      }));
    },
    [cancelInFlightSearch, lookupController, runCccdLookup],
  );

  const applyDecodedQrRaw = useCallback(
    (rawText: string | null) => {
      const parsed = decodeCccdQrText(rawText, { referenceDateIso: today });
      if (!parsed.ok) {
        setQrMessage({ tone: "error", text: QR_UNREADABLE_MESSAGE });
        cccdInputRef.current?.focus();
        return false;
      }
      const qr = parsed.data;
      cancelInFlightSearch();
      setUnifiedQuery(qr.national_id);
      setSearchResults(null);
      setSearchError(null);
      setQrMessage({
        tone: "success",
        text: `Đã đọc mã QR CCCD ${qr.national_id} (${qr.display_name}). Đang tra cứu hồ sơ…`,
      });
      setDraft((current) => ({
        ...current,
        cccdInput: qr.national_id,
        selectedProfile: null,
        step1JustCreated: false,
        step1Indeterminate: false,
        createForm: {
          ...current.createForm,
          display_name: qr.display_name,
          date_of_birth: qr.date_of_birth_iso,
          gender: qr.gender,
          address: qr.address,
          national_id_issued_at: qr.national_id_issued_at_iso,
        },
      }));
      void runCccdLookup(qr.national_id);
      return true;
    },
    [cancelInFlightSearch, runCccdLookup, today],
  );

  const handleQrImageSelected = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.currentTarget.files?.[0] ?? null;
      event.currentTarget.value = "";
      if (!file) return;
      setQrBusy(true);
      setQrMessage({ tone: "info", text: "Đang đọc mã QR từ ảnh…" });
      try {
        const rawText = await decodeQrRawTextFromImageFile(file);
        applyDecodedQrRaw(rawText);
      } finally {
        setQrBusy(false);
      }
    },
    [applyDecodedQrRaw],
  );

  const startCameraScan = useCallback(async () => {
    setQrMessage(null);
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      setQrMessage({
        tone: "error",
        text: "Trình duyệt không hỗ trợ mở camera trực tiếp. Hãy dùng nút “Chụp / Chọn ảnh QR” hoặc nhập số CCCD.",
      });
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      cameraStreamRef.current = stream;
      setCameraOpen(true);

      // Attach stream once video element mounts
      window.setTimeout(() => {
        const video = videoRef.current;
        if (!video || !cameraStreamRef.current) return;
        video.srcObject = cameraStreamRef.current;
        void video.play().catch(() => undefined);

        const DetectorCtor = (window as WindowWithBarcodeDetector).BarcodeDetector;
        const detector = DetectorCtor ? new DetectorCtor({ formats: ["qr_code"] }) : null;
        const canvas = document.createElement("canvas");

        scanTimerRef.current = window.setInterval(() => {
          const currentVideo = videoRef.current;
          if (!currentVideo || currentVideo.readyState < 2) return;
          void (async () => {
            let found: string | null = null;
            if (detector) {
              try {
                const results = await detector.detect(currentVideo);
                found = results.find((r) => r.rawValue)?.rawValue ?? null;
              } catch {
                found = null;
              }
            }
            if (!found && currentVideo.videoWidth > 0 && currentVideo.videoHeight > 0) {
              canvas.width = currentVideo.videoWidth;
              canvas.height = currentVideo.videoHeight;
              const ctx = canvas.getContext("2d", { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(currentVideo, 0, 0, canvas.width, canvas.height);
                found = await tryDecodeCanvasWithJsQr(canvas);
              }
            }
            if (found) {
              stopCamera();
              applyDecodedQrRaw(found);
            }
          })();
        }, 280);
      }, 60);
    } catch {
      stopCamera();
      setQrMessage({
        tone: "error",
        text: "Không mở được camera. Hãy dùng nút “Chụp / Chọn ảnh QR” hoặc nhập số CCCD.",
      });
    }
  }, [applyDecodedQrRaw, stopCamera]);

  // Step 1: Create root worker profile (enabled ONLY after 200 OK NOT_FOUND)
  const submitCreateProfile = useCallback(async () => {
    if (step1Busy || lookupState.kind !== "not_found") return;
    const cccd = lookupState.cccd;
    const displayName = draft.createForm.display_name.trim();
    if (displayName.length === 0) {
      setStep1Error({
        kind: "VALIDATION",
        status: 400,
        code: "WORKER_DISPLAY_NAME_INVALID",
        message: "Vui lòng nhập Họ và tên người lao động.",
        retryable: false,
        requiresReauth: false,
      });
      return;
    }

    const payload: WorkerCreateProfileRequest = {
      national_id: cccd,
      display_name: displayName,
      date_of_birth: draft.createForm.date_of_birth.trim() || null,
      gender: draft.createForm.gender || null,
      phone: draft.createForm.phone.trim() || null,
      address: draft.createForm.address.trim() || null,
      national_id_issued_at: draft.createForm.national_id_issued_at.trim() || null,
      national_id_issued_place: null,
    };

    const resolvedKey = resolveStepIdempotencyKey({
      prefix: "step1",
      currentKey: draft.step1IdempotencyKey,
      currentDigest: draft.step1PayloadDigest,
      nextPayload: payload,
    });

    setDraft((current) => ({
      ...current,
      step1IdempotencyKey: resolvedKey.key,
      step1PayloadDigest: resolvedKey.digest,
      step1Indeterminate: false,
    }));
    setStep1Busy(true);
    setStep1Error(null);
    setCollision(null);

    try {
      const res = await createWorkerProfile({
        payload,
        idempotencyKey: resolvedKey.key,
      });
      if (!res.ok) {
        if (res.error.kind === "SAVE_INDETERMINATE") {
          setDraft((current) => ({ ...current, step1Indeterminate: true }));
          setStep1Error(res.error);
          return;
        }
        if (res.error.kind === "DUPLICATE_CCCD") {
          // Concurrent collision (AT-11): keep user's typed fields for comparison and fetch winner profile.
          const typedSnapshot = { ...draft.createForm };
          const lookupWinner = await lookupController.lookup(cccd);
          const winnerProfile =
            lookupWinner.kind === "matched" && lookupWinner.data.status === "EXISTING_PROFILE"
              ? lookupWinner.data.profile
              : null;
          setCollision({
            existingProfile: winnerProfile,
            typedForm: typedSnapshot,
            cccd,
          });
          setStep1Error(res.error);
          return;
        }
        if (res.error.kind === "IDEMPOTENCY_CONFLICT") {
          setDraft((current) => ({
            ...current,
            step1IdempotencyKey: null,
            step1PayloadDigest: null,
            step1Indeterminate: false,
          }));
        }
        setStep1Error(res.error);
        return;
      }

      if (res.kind === "existing_profile") {
        // Concurrent create winner returned via 200 EXISTING_PROFILE (AT-11).
        setCollision({
          existingProfile: res.data.profile,
          typedForm: { ...draft.createForm },
          cccd,
        });
        setDraft((current) => ({
          ...current,
          step1IdempotencyKey: null,
          step1PayloadDigest: null,
          step1Indeterminate: false,
        }));
        return;
      }

      // Created (or replayed own create) — AT-04
      const createdProfile = res.data.profile;
      setDraft((current) => ({
        ...current,
        selectedProfile: createdProfile,
        step1JustCreated: true,
        step1IdempotencyKey: null,
        step1PayloadDigest: null,
        step1Indeterminate: false,
      }));
      setLookupState({
        kind: "existing",
        cccd,
        result: {
          status: "EXISTING_PROFILE",
          cccd_ref: createdProfile.cccd_ref ?? "",
          national_id: createdProfile.national_id,
          national_id_masked: createdProfile.national_id_masked ?? "",
          profile: createdProfile,
          reconciliation: null,
        },
        profile: createdProfile,
      });
      notify.success({
        title: `Đã tạo hồ sơ ${createdProfile.worker_code}.`,
        description: "Đã lưu hồ sơ. Chưa vào dự án.",
      });
    } finally {
      setStep1Busy(false);
    }
  }, [draft.createForm, draft.step1IdempotencyKey, draft.step1PayloadDigest, lookupController, lookupState, notify, step1Busy]);

  // Step 1: Create root worker profile WITHOUT own CCCD (worker B borrows A's CCCD per episode)
  const submitCreateProfileWithoutCccd = useCallback(async () => {
    if (step1Busy || !createWithoutOwnCccd) return;
    const displayName = draft.createForm.display_name.trim();
    if (displayName.length === 0) {
      setStep1Error({
        kind: "VALIDATION",
        status: 400,
        code: "WORKER_DISPLAY_NAME_INVALID",
        message: "Vui lòng nhập Họ và tên thật của người lao động.",
        retryable: false,
        requiresReauth: false,
      });
      return;
    }

    const rawOwnCccd = borrowedOwnCccdInput.trim();
    let normalizedOwnCccd: string | null = null;
    if (rawOwnCccd.length > 0) {
      normalizedOwnCccd = normalizeCccd12(rawOwnCccd);
      if (!normalizedOwnCccd) {
        setStep1Error({
          kind: "VALIDATION",
          status: 400,
          code: "WORKER_NATIONAL_ID_INVALID",
          message:
            "Số CCCD riêng của NLĐ phải gồm đúng 12 chữ số hợp lệ (hoặc để trống nếu chưa có CCCD riêng).",
          retryable: false,
          requiresReauth: false,
        });
        return;
      }
    }

    const payload = {
      national_id: normalizedOwnCccd,
      ...(normalizedOwnCccd === null ? { allow_without_national_id: true } : {}),
      display_name: displayName,
      date_of_birth: draft.createForm.date_of_birth.trim() || null,
      gender: draft.createForm.gender || null,
      phone: draft.createForm.phone.trim() || null,
      address: draft.createForm.address.trim() || null,
      national_id_issued_at: null,
      national_id_issued_place: null,
    } as unknown as WorkerCreateProfileRequest;

    const resolvedKey = resolveStepIdempotencyKey({
      prefix: "step1",
      currentKey: draft.step1IdempotencyKey,
      currentDigest: draft.step1PayloadDigest,
      nextPayload: payload,
    });

    setDraft((current) => ({
      ...current,
      step1IdempotencyKey: resolvedKey.key,
      step1PayloadDigest: resolvedKey.digest,
      step1Indeterminate: false,
    }));
    setStep1Busy(true);
    setStep1Error(null);
    setCollision(null);

    try {
      const res = await createWorkerProfile({
        payload,
        idempotencyKey: resolvedKey.key,
      });
      if (!res.ok) {
        if (res.error.kind === "SAVE_INDETERMINATE") {
          setDraft((current) => ({ ...current, step1Indeterminate: true }));
          setStep1Error(res.error);
          return;
        }
        if (res.error.kind === "IDEMPOTENCY_CONFLICT") {
          setDraft((current) => ({
            ...current,
            step1IdempotencyKey: null,
            step1PayloadDigest: null,
            step1Indeterminate: false,
          }));
        }
        setStep1Error(res.error);
        return;
      }

      const createdProfile = res.data.profile;
      const reusedExisting = res.kind === "existing_profile";
      setCreateWithoutOwnCccd(false);
      setBorrowedOwnCccdInput("");
      setCreatedProfileWithoutOwnCccd(true);
      setIsBorrowedId(true);
      setDraft((current) => ({
        ...current,
        selectedProfile: createdProfile,
        step1JustCreated: !reusedExisting,
        step1IdempotencyKey: null,
        step1PayloadDigest: null,
        step1Indeterminate: false,
      }));
      setLookupState({
        kind: "existing",
        cccd: normalizedOwnCccd ?? "",
        result: {
          status: "EXISTING_PROFILE",
          cccd_ref: createdProfile.cccd_ref ?? "",
          national_id: createdProfile.national_id,
          national_id_masked: createdProfile.national_id_masked ?? "",
          profile: createdProfile,
          reconciliation: null,
        },
        profile: createdProfile,
      });
      notify.success({
        title: reusedExisting
          ? `Đã dùng hồ sơ gốc ${createdProfile.worker_code}.`
          : `Đã tạo hồ sơ ${createdProfile.worker_code}.`,
        description: "Chuyển sang Bước 2 để nhập thông tin người cho mượn CCCD và gắn dự án.",
      });
    } finally {
      setStep1Busy(false);
    }
  }, [
    borrowedOwnCccdInput,
    createWithoutOwnCccd,
    draft.createForm,
    draft.step1IdempotencyKey,
    draft.step1PayloadDigest,
    notify,
    step1Busy,
  ]);

  // Step 1: Inline personal-info edit on existing profile (AT-02 — CCCD immutable)
  const openInlineEdit = useCallback((profile: WorkerProfileSummary) => {
    setInlineEditForm(formFromProfile(profile));
    setInlineEditError(null);
    setInlineEditMessage("");
    inlineEditKeyRef.current = { key: null, digest: null };
    setInlineEditOpen(true);
  }, []);

  const reloadProfileForInlineEdit = useCallback(async (workerId: string) => {
    setInlineEditBusy(true);
    setInlineEditError(null);
    try {
      const res = await getWorkerProfileById({ workerId });
      if (!res.ok) {
        setInlineEditError(res.error);
        return;
      }
      const summary = profileSummaryFromDetail(res.profile);
      setDraft((current) => ({ ...current, selectedProfile: summary }));
      setLookupState((current) =>
        current.kind === "existing" ? { ...current, profile: summary } : current,
      );
      setInlineEditForm(formFromProfile(summary));
      setInlineEditMessage("Đã tải phiên bản hồ sơ mới nhất từ máy chủ.");
    } finally {
      setInlineEditBusy(false);
    }
  }, []);

  const submitInlineEdit = useCallback(
    async (profile: WorkerProfileSummary) => {
      if (inlineEditBusy) return;
      const displayName = inlineEditForm.display_name.trim();
      if (!displayName) {
        setInlineEditError({
          kind: "VALIDATION",
          status: 400,
          code: "WORKER_DISPLAY_NAME_INVALID",
          message: "Họ và tên không được để trống.",
          retryable: false,
          requiresReauth: false,
        });
        return;
      }
      const trimmedPhone = inlineEditForm.phone.trim();
      if (trimmedPhone.includes("*")) {
        setInlineEditError({
          kind: "VALIDATION",
          status: 400,
          code: "WORKER_PHONE_INVALID",
          message: "Vui lòng nhập số điện thoại đầy đủ (không chứa ký tự *).",
          retryable: false,
          requiresReauth: false,
        });
        return;
      }
      // Strictly omit national_id in normal intake PATCH (AT-02).
      // When current phone is masked and user leaves phone blank, omit `phone` so real DB phone is preserved.
      const patch: {
        display_name: string;
        date_of_birth: string | null;
        gender: WorkerGender | null;
        phone?: string | null;
        address: string | null;
        national_id_issued_at: string | null;
      } = {
        display_name: displayName,
        date_of_birth: inlineEditForm.date_of_birth.trim() || null,
        gender: inlineEditForm.gender || null,
        address: inlineEditForm.address.trim() || null,
        national_id_issued_at: inlineEditForm.national_id_issued_at.trim() || null,
      };
      if (!(profile.phone_masked === true && trimmedPhone === "")) {
        patch.phone = trimmedPhone || null;
      }
      const resolvedKey = resolveStepIdempotencyKey({
        prefix: "intake-edit",
        currentKey: inlineEditKeyRef.current.key,
        currentDigest: inlineEditKeyRef.current.digest,
        nextPayload: { worker_id: profile.worker_id, expected_version: profile.version, patch },
      });
      inlineEditKeyRef.current = { key: resolvedKey.key, digest: resolvedKey.digest };

      setInlineEditBusy(true);
      setInlineEditError(null);
      setInlineEditMessage("");
      try {
        const res = await updateWorkerProfileIntake({
          workerId: profile.worker_id,
          expectedVersion: profile.version,
          patch,
          idempotencyKey: resolvedKey.key,
        });
        if (!res.ok) {
          if (res.error.kind !== "SAVE_INDETERMINATE") {
            inlineEditKeyRef.current = { key: null, digest: null };
          }
          setInlineEditError(res.error);
          return;
        }
        inlineEditKeyRef.current = { key: null, digest: null };
        const updatedProfile = res.data.profile;
        setDraft((current) => ({ ...current, selectedProfile: updatedProfile }));
        setLookupState((current) =>
          current.kind === "existing" ? { ...current, profile: updatedProfile } : current,
        );
        setInlineEditOpen(false);
        setInlineEditMessage("Đã cập nhật thông tin cá nhân và ghi lịch sử chỉnh sửa.");
        notify.success({ title: `Đã cập nhật hồ sơ ${updatedProfile.worker_code}.` });
      } finally {
        setInlineEditBusy(false);
      }
    },
    [inlineEditBusy, inlineEditForm, notify],
  );

  // Unified Step-1 submit: exact 12-digit CCCD -> POST /lookup; otherwise -> POST /search (fuzzy Vietnamese / NLD- / hrp- / CMND)
  const handleUnifiedSearchSubmit = useCallback(
    async (event?: FormEvent) => {
      event?.preventDefault();
      const action = resolveStep1SearchAction(unifiedQuery);
      if (action.kind === "empty") return;
      if (action.kind === "cccd_lookup") {
        cancelInFlightSearch();
        setSearchResults(null);
        setSearchError(null);
        void runCccdLookup(action.nationalId);
        return;
      }
      if (action.kind === "invalid_cccd") {
        cancelInFlightSearch();
        setSearchResults(null);
        setSearchError(null);
        setLookupState({
          kind: "error",
          cccd: action.rawText,
          error: {
            kind: "VALIDATION",
            status: 400,
            code: "WORKER_NATIONAL_ID_INVALID",
            message: action.message,
            retryable: false,
            requiresReauth: false,
          },
        });
        return;
      }
      cancelInFlightSearch();
      lookupController.cancel();
      lookupRunSeqRef.current += 1;
      const seq = searchSeqRef.current;
      const controller = new AbortController();
      searchAbortRef.current = controller;

      setLookupState({ kind: "idle" });
      setCollision(null);
      setStep1Error(null);
      setInlineEditOpen(false);
      setInlineEditError(null);
      setInlineEditMessage("");
      setSearchBusy(true);
      setSearchError(null);
      setSearchResults(null);
      try {
        const res = await searchWorkerProfiles({
          rawText: action.rawText,
          pageSize: 20,
          offset: 0,
          signal: controller.signal,
        });
        if (seq !== searchSeqRef.current || controller.signal.aborted) return;
        if (!res.ok) {
          if (res.error.kind === "ABORTED") return;
          setSearchError(res.error.message);
          return;
        }
        setSearchResults(res.data.items);
      } finally {
        if (seq === searchSeqRef.current) {
          searchAbortRef.current = null;
          setSearchBusy(false);
        }
      }
    },
    [cancelInFlightSearch, lookupController, runCccdLookup, unifiedQuery],
  );

  const selectSearchedWorker = useCallback(async (item: WorkerSearchItem) => {
    const seq = searchSeqRef.current;
    setLoadingWorkerId(item.worker_id);
    setSearchError(null);
    try {
      const res = await getWorkerProfileById({ workerId: item.worker_id });
      if (seq !== searchSeqRef.current) return;
      if (!res.ok) {
        setSearchError(res.error.message);
        return;
      }
      const summary = profileSummaryFromDetail(res.profile);
      setUnifiedQuery(summary.national_id ?? summary.worker_code);
      setSearchResults(null);
      setLookupState({
        kind: "existing",
        cccd: summary.national_id ?? "",
        result: {
          status: "EXISTING_PROFILE",
          cccd_ref: summary.cccd_ref ?? "",
          national_id: summary.national_id,
          national_id_masked: summary.national_id_masked ?? "",
          profile: summary,
          reconciliation: null,
        },
        profile: summary,
      });
      setCollision(null);
      setStep1Error(null);
      setDraft((current) => ({
        ...current,
        cccdInput: summary.national_id ?? current.cccdInput,
        selectedProfile: summary,
        step1JustCreated: false,
      }));
    } finally {
      if (seq === searchSeqRef.current) {
        setLoadingWorkerId(null);
      }
    }
  }, []);

  const proceedToStep2 = useCallback(
    (profile: WorkerProfileSummary, options?: { presetBorrowed?: boolean }) => {
      setCollision(null);
      setStep2Error(null);
      setStep2Outcome({ kind: "none" });
      setStep2ValidationMessage(null);
      const shouldPresetBorrowed = options?.presetBorrowed === true;
      setIsBorrowedId(shouldPresetBorrowed);
      if (!shouldPresetBorrowed) {
        setBorrowedHolderFullName("");
        setBorrowedHolderCccd("");
      }
      setDraft((current) => ({
        ...current,
        step: 2,
        selectedProfile: profile,
        step1JustCreated: false,
        step2Form: {
          ...current.step2Form,
          project_id: current.step2Form.project_id || initialProjectId || "",
          labor_type: current.step2Form.labor_type || defaultLaborType,
          assignment_kind: "STANDARD",
          loan_home_entry_id: "",
          loan_counts_for_recruitment_kpi: true,
        },
      }));
    },
    [defaultLaborType, initialProjectId],
  );

  const updateStep2Field = useCallback(
    <K extends keyof WorkerIntakeStep2Form>(field: K, value: WorkerIntakeStep2Form[K]) => {
      setStep2ValidationMessage(null);
      setStep2Error(null);
      setStep2Outcome({ kind: "none" });
      setDraft((current) => ({
        ...current,
        step2Indeterminate: false,
        step2Form: {
          ...current.step2Form,
          [field]: value,
        },
      }));
    },
    [],
  );

  // Step 2: Attach worker to project with SEPARATE Step-2 Idempotency-Key (AT-08/09/12..14, S3-01)
  const submitAttachProject = useCallback(
    async (submissionState: "DRAFT" | "SUBMITTED") => {
      const profile = draft.selectedProfile;
      if (step2Busy || !profile) return;

      const rawF2 = draft.step2Form;
      if (!rawF2.project_id) {
        setStep2ValidationMessage("Vui lòng chọn Dự án.");
        return;
      }
      if (!rawF2.first_work_date) {
        setStep2ValidationMessage("Vui lòng nhập Ngày bắt đầu làm việc (DD/MM/YYYY).");
        return;
      }

      const loanCandidates = resolveLoanHomeCandidates(profile, rawF2.project_id);
      const isTemporaryLoan =
        rawF2.assignment_kind === "TEMPORARY_LOAN" && loanCandidates.length > 0;
      const resolvedLoanHomeEntryId = isTemporaryLoan
        ? loanCandidates.length === 1
          ? loanCandidates[0].entry_id
          : loanCandidates.some((ep) => ep.entry_id === rawF2.loan_home_entry_id)
            ? rawF2.loan_home_entry_id
            : ""
        : "";
      if (isTemporaryLoan && !loanCountsForRecruitmentKpi && !resolvedLoanHomeEntryId) {
        setStep2ValidationMessage("Vui lòng chọn dự án chính đang giữ biên chế cho đợt tăng cường.");
        return;
      }
      const resolvedHomeCandidate = resolvedLoanHomeEntryId
        ? (loanCandidates.find((ep) => ep.entry_id === resolvedLoanHomeEntryId) ?? null)
        : null;
      const f2 =
        isTemporaryLoan && !loanCountsForRecruitmentKpi
          ? applyLockedHomeRecruiterToStep2Form(rawF2, resolvedHomeCandidate)
          : rawF2;

      if (!f2.provider_type) {
        setStep2ValidationMessage(`Vui lòng chọn Nguồn tuyển (${shortName} / Vendor / CTV).`);
        return;
      }
      if (!f2.recruiter_id) {
        setStep2ValidationMessage(
          f2.provider_type === "ctv"
            ? `Vui lòng chọn nhân viên ${shortName} phụ trách trước.`
            : "Vui lòng chọn Người tuyển / Vendor.",
        );
        return;
      }
      if (f2.provider_type === "ctv" && !f2.collaborator_id) {
        setStep2ValidationMessage("Vui lòng chọn Cộng tác viên (CTV).");
        return;
      }
      if (!f2.labor_type) {
        setStep2ValidationMessage("Vui lòng chọn Loại hình lao động.");
        return;
      }
      if (canUploadDocuments && uploadManager.hasInvalidSelectedFiles([uploadRowKey])) {
        setStep2ValidationMessage("Có tệp đính kèm không hợp lệ. Vui lòng hủy hoặc chọn lại tệp trước khi lưu.");
        return;
      }

      if (isTemporaryLoan) {
        if (loanCountsForRecruitmentKpi === true && f2.provider_type !== "hrp") {
          setStep2ValidationMessage(
            `Điều động tăng cường tạm thời chỉ áp dụng cho nguồn tuyển ${shortName} trực tiếp (không áp dụng Vendor/CTV).`,
          );
          return;
        }
        if (f2.employment_status !== "ON") {
          setStep2ValidationMessage(
            "Điều động tăng cường tạm thời yêu cầu trạng thái làm việc ban đầu là Đang làm (ON).",
          );
          return;
        }
        if (!resolvedLoanHomeEntryId) {
          setStep2ValidationMessage("Vui lòng chọn dự án chính đang giữ biên chế cho đợt tăng cường.");
          return;
        }
      }

      const borrowedValidation = validateBorrowedCccdFields({
        isBorrowedId,
        holderFullName: borrowedHolderFullName,
        holderCccd: borrowedHolderCccd,
      });
      if (!borrowedValidation.ok) {
        setStep2ValidationMessage(borrowedValidation.message);
        return;
      }

      const hasPaymentData =
        f2.account_number.trim() !== "" ||
        f2.bank_name.trim() !== "" ||
        f2.account_holder_name.trim() !== "";

      const payload = {
        project_id: f2.project_id,
        first_work_date: f2.first_work_date,
        recruiter_id: f2.recruiter_id,
        labor_type: f2.labor_type,
        provider_type: f2.provider_type,
        ...(f2.provider_type === "ctv" ? { collaborator_id: f2.collaborator_id } : {}),
        employment_status: f2.employment_status,
        ...(isTemporaryLoan
          ? {
              assignment_kind: "TEMPORARY_LOAN" as const,
              loan_home_entry_id: resolvedLoanHomeEntryId,
              loan_counts_for_recruitment_kpi: loanCountsForRecruitmentKpi,
            }
          : {}),
        ...(borrowedValidation.is_borrowed_id
          ? {
              is_borrowed_id: true,
              borrowed_holder_full_name: borrowedValidation.borrowed_holder_full_name,
              borrowed_holder_cccd: borrowedValidation.borrowed_holder_cccd,
            }
          : {}),
        ...(f2.general_note.trim() !== "" ? { general_note: f2.general_note.trim() } : {}),
        ...(hasPaymentData
          ? {
              payment: {
                state: "provided",
                account_number: f2.account_number.trim() || null,
                bank_id: f2.bank_id || null,
                bank_name: f2.bank_name.trim() || null,
                account_holder_name: f2.account_holder_name.trim() || null,
              },
            }
          : {}),
        submission_state: submissionState,
      } as WorkerAttachProjectRequest;

      const resolvedKey = resolveStepIdempotencyKey({
        prefix: "step2",
        currentKey: draft.step2IdempotencyKey,
        currentDigest: draft.step2PayloadDigest,
        nextPayload: { worker_id: profile.worker_id, payload },
      });

      setDraft((current) => ({
        ...current,
        step2IdempotencyKey: resolvedKey.key,
        step2PayloadDigest: resolvedKey.digest,
        step2TargetSubmissionState: submissionState,
        step2Indeterminate: false,
      }));
      setStep2Busy(true);
      setStep2Error(null);
      setStep2ValidationMessage(null);

      const hasQueuedFiles =
        canUploadDocuments &&
        FORM_DOCUMENT_TYPES.some((docType) => step2UploadSlots[docType].status === "selected");
      const toastId = hasQueuedFiles ? uploadManager.beginSaveProgress() : null;

      try {
        const res = await attachWorkerToProject({
          workerId: profile.worker_id,
          payload,
          idempotencyKey: resolvedKey.key,
        });
        const projectName =
          projectOptions.find((p) => p.id === f2.project_id)?.label ?? f2.project_id;

        if (!res.ok) {
          if (toastId) {
            uploadManager.failSaveProgress(
              toastId,
              res.error.message,
              res.error.kind === "SAVE_INDETERMINATE" ? "warning" : "error",
            );
          }
          if (res.error.kind === "SAVE_INDETERMINATE") {
            setDraft((current) => ({ ...current, step2Indeterminate: true }));
            setStep2Error(res.error);
            return;
          }
          if (res.error.kind === "IDEMPOTENCY_CONFLICT") {
            setDraft((current) => ({
              ...current,
              step2IdempotencyKey: null,
              step2PayloadDigest: null,
              step2Indeterminate: false,
            }));
          }
          setStep2Error(res.error);
          return;
        }

        if (res.kind === "existing_episode") {
          if (toastId) {
            uploadManager.failSaveProgress(
              toastId,
              "Người lao động đã có đợt làm việc tại dự án và ngày bắt đầu này.",
              "warning",
            );
          }
          setDraft((current) => ({
            ...current,
            step2IdempotencyKey: null,
            step2PayloadDigest: null,
            step2Indeterminate: false,
          }));
          setStep2Outcome({ kind: "existing_episode", result: res.data, projectName });
          return;
        }

        // Attached successfully (or idempotently replayed)
        if (hasQueuedFiles && res.data.entry_id) {
          uploadManager.startPostSaveUploadJob({
            toastId,
            savedEntries: [
              {
                clientRowId: uploadRowKey,
                entryId: res.data.entry_id,
                initialEntryVersion: 1,
              },
            ],
            onJobCompleted: () => {
              void onSaved?.();
            },
          });
        } else if (toastId) {
          uploadManager.completeSaveWithoutUploads(toastId, 1);
        }

        setDraft((current) => ({
          ...current,
          step2IdempotencyKey: null,
          step2PayloadDigest: null,
          step2Indeterminate: false,
          step2TargetSubmissionState: null,
        }));
        clearWorkerIntakeDraft();
        const resultBorrowed = res.data as WorkerAttachProjectResult & {
          is_borrowed_id?: boolean;
          borrowed_holder_full_name?: string | null;
          borrowed_holder_cccd_masked?: string | null;
        };
        const attachedBorrowedBadge =
          resultBorrowed.is_borrowed_id === true
            ? formatBorrowedCccdBadge(
                resultBorrowed.borrowed_holder_full_name,
                resultBorrowed.borrowed_holder_cccd_masked,
                borrowedValidation.is_borrowed_id ? borrowedValidation.borrowed_holder_cccd : null,
              )
            : borrowedValidation.is_borrowed_id
              ? formatBorrowedCccdBadge(
                  borrowedValidation.borrowed_holder_full_name,
                  null,
                  borrowedValidation.borrowed_holder_cccd,
                )
              : null;
        setStep2Outcome({
          kind: "attached",
          result: res.data,
          projectName,
          loanCountsForRecruitmentKpi: isTemporaryLoan ? loanCountsForRecruitmentKpi : true,
          borrowedBadgeText: attachedBorrowedBadge,
        });
        if (res.data.submission_state === "SUBMITTED") {
          setCrmHandoffRefreshTick((tick) => tick + 1);
          if (typeof window !== "undefined") {
            window.dispatchEvent(new Event(CRM_NOTIFICATIONS_CHANGED_EVENT));
          }
        }
        notify.success({
          title:
            res.data.submission_state === "DRAFT"
              ? `Đã lưu nháp ${res.data.worker_code}.`
              : res.data.assignment_kind === "TEMPORARY_LOAN" &&
                  res.data.intake_confirmation_status === "PENDING"
                ? `Đã gửi đề nghị tăng cường ${res.data.worker_code} — Chờ QLDA dự án chính xác nhận.`
                : res.data.intake_confirmation_status === "PENDING"
                  ? `Đã gửi ${res.data.worker_code} — Đang làm · Chờ xác nhận.`
                  : `Đã gửi chính thức ${res.data.worker_code}.`,
        });
        await onSaved?.();
      } finally {
        setStep2Busy(false);
      }
    },
    [
      canUploadDocuments,
      borrowedHolderCccd,
      borrowedHolderFullName,
      draft.selectedProfile,
      draft.step2Form,
      draft.step2IdempotencyKey,
      draft.step2PayloadDigest,
      isBorrowedId,
      loanCountsForRecruitmentKpi,
      notify,
      onSaved,
      projectOptions,
      shortName,
      step2Busy,
      step2UploadSlots,
      uploadManager,
      uploadRowKey,
    ],
  );

  const startAnotherWorker = useCallback(() => {
    uploadManager.clearRowFiles(uploadRowKey);
    clearWorkerIntakeDraft();
    lookupController.cancel();
    cancelInFlightSearch();
    setUnifiedQuery("");
    setSearchResults(null);
    setSearchError(null);
    setLookupState({ kind: "idle" });
    setCollision(null);
    setStep1Error(null);
    setStep2Error(null);
    setStep2Outcome({ kind: "none" });
    setStep2ValidationMessage(null);
    setCreateWithoutOwnCccd(false);
    setCreatedProfileWithoutOwnCccd(false);
    setIsBorrowedId(false);
    setBorrowedHolderFullName("");
    setBorrowedHolderCccd("");
    setQrMessage(null);
    setInlineEditOpen(false);
    setDraft(
      createEmptyWorkerIntakeDraft(today, {
        projectId: initialProjectId,
        laborType: defaultLaborType,
      }),
    );
  }, [cancelInFlightSearch, defaultLaborType, initialProjectId, lookupController, today, uploadManager, uploadRowKey]);

  const activeUploadJob = useMemo(() => {
    if (step2Outcome.kind !== "attached" || !step2Outcome.result.entry_id) return null;
    return (
      uploadSnapshot.jobs.find((job) =>
        job.entries.some((entry) => entry.entryId === step2Outcome.result.entry_id),
      ) ?? null
    );
  }, [step2Outcome, uploadSnapshot.jobs]);

  const reauthHref = buildLoginNextUrl(
    draft.step2Form.project_id || initialProjectId,
    draft.selectedProfile?.worker_id || initialWorkerId,
    draft.step2Form.recruiter_id || initialRecruiterId,
  );

  const activeOtherProjectEpisodes = useMemo(() => {
    if (!draft.selectedProfile) return [];
    const seen = new Set<string>();
    const combined: Array<{
      entry_id: string;
      project_id: string;
      project_name: string;
      first_work_date: string;
    }> = [];
    for (const ep of activeOtherHomeEpisodes) {
      if (seen.has(ep.entry_id)) continue;
      seen.add(ep.entry_id);
      combined.push(ep);
    }
    for (const ep of draft.selectedProfile.active_other_projects ?? []) {
      if (
        (!draft.step2Form.project_id || ep.project_id !== draft.step2Form.project_id) &&
        !seen.has(ep.entry_id)
      ) {
        seen.add(ep.entry_id);
        combined.push({
          entry_id: ep.entry_id,
          project_id: ep.project_id,
          project_name: ep.project_name,
          first_work_date: ep.first_work_date,
        });
      }
    }
    for (const ep of draft.selectedProfile.active_episodes) {
      if (
        ep.employment_status === "ON" &&
        (!draft.step2Form.project_id || ep.project_id !== draft.step2Form.project_id) &&
        !seen.has(ep.entry_id)
      ) {
        seen.add(ep.entry_id);
        combined.push({
          entry_id: ep.entry_id,
          project_id: ep.project_id,
          project_name: ep.project_name,
          first_work_date: ep.first_work_date,
        });
      }
    }
    return combined;
  }, [activeOtherHomeEpisodes, draft.selectedProfile, draft.step2Form.project_id]);

  return (
    <section
      className={styles.root}
      aria-label="Luồng tiếp nhận người lao động 2 bước"
      data-testid="worker-intake-two-step"
    >
      <nav className={styles.stepper} aria-label="Tiến trình tiếp nhận">
        <ol className={styles.stepList}>
          <li
            className={`${styles.stepItem} ${
              draft.step === 1
                ? styles.stepItemActive
                : draft.selectedProfile
                  ? styles.stepItemDone
                  : ""
            }`}
            aria-current={draft.step === 1 ? "step" : undefined}
          >
            <span className={styles.stepNumber} aria-hidden="true">
              1
            </span>
            <span>Bước 1 · Tra cứu / Tạo hồ sơ gốc</span>
          </li>
          <li
            className={`${styles.stepItem} ${draft.step === 2 ? styles.stepItemActive : ""}`}
            aria-current={draft.step === 2 ? "step" : undefined}
          >
            <span className={styles.stepNumber} aria-hidden="true">
              2
            </span>
            <span>Bước 2 · Gắn dự án</span>
          </li>
        </ol>
        {draft.selectedProfile && (
          <div className={styles.badgeRow}>
            <span className={`${styles.badge} ${styles.badgePrimary}`}>
              {draft.selectedProfile.worker_code}
            </span>
            <span className={styles.badge}>{draft.selectedProfile.display_name}</span>
          </div>
        )}
      </nav>

      {initialWorkerLoading && (
        <div className={`${styles.alertBox} ${styles.alertInfo}`} role="status">
          Đang tải hồ sơ người lao động để gắn dự án…
        </div>
      )}

      {initialWorkerLoadError && (
        <div className={`${styles.alertBox} ${styles.alertError}`} role="alert">
          <strong>Không tải được hồ sơ từ liên kết.</strong>
          <span>{initialWorkerLoadError}</span>
        </div>
      )}

      {draft.step === 1 && crmPendingHandoffCount > 0 && !crmBannerDismissed && (
        <div
          role="status"
          data-testid="intake-crm-handoff-banner"
          className={`${styles.alertBox} ${styles.alertInfo}`}
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <span>
            Có <strong>{crmPendingHandoffCount}</strong> ứng viên từ CRM đang chờ bạn tiếp nhận vào
            dự án.
          </span>
          <div className={styles.actionRow} style={{ marginTop: 0 }}>
            <Link
              href="/direct-entry/workers?tab=crm-handoff"
              data-testid="intake-crm-handoff-link"
              className={styles.secondaryBtn}
            >
              Mở danh sách chờ tiếp nhận
            </Link>
            <button
              type="button"
              data-testid="intake-crm-handoff-dismiss"
              aria-label="Ẩn thông báo chờ tiếp nhận từ CRM"
              className={styles.secondaryBtn}
              onClick={() => setCrmBannerDismissed(true)}
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* ==================== STEP 1: LOOKUP / CREATE ROOT PROFILE ==================== */}
      {draft.step === 1 && (
        <div className={styles.card} data-testid="intake-step-1">
          <div className={styles.cardHeader}>
            <div>
              <h2 className={styles.cardTitle}>Bước 1: Tra cứu hoặc tạo hồ sơ người lao động</h2>
              <p className={styles.cardSubtitle}>
                Nhập 12 số CCCD (giữ nguyên số 0 ở đầu), quét mã QR, hoặc tìm theo họ tên, mã
                NLD- / hrp-, số CMND.
              </p>
            </div>
          </div>

          <form
            className={styles.searchForm}
            data-testid="intake-unified-search-form"
            onSubmit={(event) => void handleUnifiedSearchSubmit(event)}
          >
            <label className={styles.fieldLabel} htmlFor="intake-cccd-input">
              Tìm hồ sơ NLĐ
            </label>
            <div className={styles.lookupRow}>
              <input
                ref={cccdInputRef}
                id="intake-cccd-input"
                data-testid="intake-cccd-input"
                className={`${styles.input} ${styles.lookupControl}`}
                type="text"
                autoComplete="off"
                placeholder="Nhập 12 số CCCD, họ tên, mã NLD- hoặc mã hrp-…"
                value={unifiedQuery}
                onChange={handleUnifiedInputChange}
              />
              <button
                type="submit"
                data-testid="intake-cccd-lookup-btn"
                className={`${styles.primaryBtn} ${styles.lookupControl}`}
                disabled={
                  lookupState.kind === "loading" || searchBusy || unifiedQuery.trim().length === 0
                }
              >
                <Search aria-hidden="true" className="h-4 w-4" />
                {lookupState.kind === "loading" || searchBusy ? "Đang tìm…" : "Tìm kiếm"}
              </button>
            </div>
            <span className={styles.fieldHint}>
              Nhập đủ 12 số CCCD để tự động tra cứu (mở tạo hồ sơ mới nếu chưa có) hoặc nhập họ
              tên, mã NLD- / hrp-, số CMND rồi bấm Tìm kiếm.
            </span>
          </form>

          {/* QR Scan & Image Fallback (AT-01) */}
          <div className={styles.qrToolbar}>
            <button
              type="button"
              data-testid="intake-qr-camera-btn"
              className={styles.secondaryBtn}
              disabled={qrBusy}
              onClick={() => {
                if (cameraOpen) stopCamera();
                else void startCameraScan();
              }}
            >
              <Camera aria-hidden="true" className="h-4 w-4" />
              {cameraOpen ? "Đóng camera QR" : "Quét QR CCCD"}
            </button>

            <label
              className={`${styles.secondaryBtn} ${styles.fileInputLabel}`}
              data-testid="intake-qr-file-label"
            >
              <FileUp aria-hidden="true" className="h-4 w-4" />
              <span>{qrBusy ? "Đang đọc ảnh…" : "Chụp / Chọn ảnh QR"}</span>
              <input
                type="file"
                accept="image/*"
                capture="environment"
                data-testid="intake-qr-file-input"
                className={styles.hiddenFileInput}
                disabled={qrBusy}
                onChange={(event) => void handleQrImageSelected(event)}
              />
            </label>

            <label
              className={styles.borrowedToggleLabel}
              htmlFor="intake-step1-no-own-cccd-checkbox"
            >
              <input
                id="intake-step1-no-own-cccd-checkbox"
                type="checkbox"
                data-testid="intake-step1-no-own-cccd-checkbox"
                checked={createWithoutOwnCccd}
                disabled={step1Busy}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setCreateWithoutOwnCccd(checked);
                  if (!checked) {
                    setBorrowedOwnCccdInput("");
                  }
                  setCreatedProfileWithoutOwnCccd(false);
                  setStep1Error(null);
                  setCollision(null);
                  if (checked) {
                    cancelInFlightSearch();
                    lookupController.cancel();
                    setSearchResults(null);
                    setSearchError(null);
                    setLookupState({ kind: "idle" });
                  }
                }}
              />
              <span>Mượn CCCD (NLĐ chưa có CCCD riêng)</span>
            </label>
          </div>

          {searchError && (
            <div className={`${styles.alertBox} ${styles.alertError}`} role="alert">
              {searchError}
            </div>
          )}

          {searchResults !== null &&
            (searchResults.length === 0 ? (
              <div
                className={`${styles.alertBox} ${styles.alertInfo}`}
                role="status"
                data-testid="intake-search-empty"
              >
                Không tìm thấy hồ sơ phù hợp. Nhập đủ 12 số CCCD hoặc quét QR để tra cứu và tạo hồ sơ mới.
              </div>
            ) : (
              <ul className={styles.searchResultList} data-testid="intake-person-search-results">
                {searchResults.map((item) => {
                  const hasSplitCounts =
                    typeof item.active_episode_count === "number" ||
                    typeof item.off_episode_count === "number";
                  const activeCount = item.active_episode_count ?? 0;
                  const offCount = item.off_episode_count ?? 0;
                  return (
                    <li key={item.worker_id} className={styles.searchResultItem}>
                      <div className={styles.searchResultInfo}>
                        <strong>{item.display_name}</strong>
                        <div className={styles.badgeRow}>
                          <span className={`${styles.badge} ${styles.badgePrimary}`}>
                            {item.worker_code}
                          </span>
                          <span className={`${styles.badge} ${styles.inputMono}`}>
                            {item.national_id ?? item.national_id_masked ?? "Chưa có CCCD"}
                          </span>
                          {item.episode_count === 0 ? (
                            <span className={styles.badge}>Chưa vào dự án</span>
                          ) : hasSplitCounts ? (
                            <>
                              {activeCount > 0 && (
                                <span className={`${styles.badge} ${styles.badgeSuccess}`}>
                                  {activeCount === 1 && offCount === 0
                                    ? "Đang làm"
                                    : `${activeCount} đang làm`}
                                </span>
                              )}
                              {offCount > 0 && (
                                <span className={styles.badge}>
                                  {offCount === 1 && activeCount === 0
                                    ? "Đã nghỉ"
                                    : `${offCount} đã nghỉ`}
                                </span>
                              )}
                              {activeCount === 0 && offCount === 0 && (
                                <span className={styles.badge}>
                                  {item.episode_count} đợt làm việc
                                </span>
                              )}
                            </>
                          ) : (
                            <span className={styles.badge}>{item.episode_count} đợt làm việc</span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        className={styles.secondaryBtn}
                        disabled={loadingWorkerId === item.worker_id}
                        onClick={() => void selectSearchedWorker(item)}
                      >
                        {loadingWorkerId === item.worker_id ? "Đang mở…" : "Chọn hồ sơ"}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ))}

          {cameraOpen && (
            <div className={styles.cameraBox} data-testid="intake-qr-camera-box">
              <div className={styles.cardHeader}>
                <span className={styles.fieldHint}>
                  Đưa mã QR góc trên thẻ CCCD vào khung hình…
                </span>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={stopCamera}
                  aria-label="Đóng camera"
                >
                  <X aria-hidden="true" className="h-4 w-4" />
                  Đóng
                </button>
              </div>
              <div className={styles.cameraStage} data-testid="intake-qr-camera-stage">
                <video
                  ref={videoRef}
                  className={styles.cameraVideo}
                  data-testid="intake-qr-camera-video"
                  playsInline
                  muted
                />
              </div>
            </div>
          )}

          {qrMessage && (
            <div
              role={qrMessage.tone === "error" ? "alert" : "status"}
              data-testid="intake-qr-message"
              className={`${styles.alertBox} ${
                qrMessage.tone === "error"
                  ? styles.alertError
                  : qrMessage.tone === "success"
                    ? styles.alertSuccess
                    : styles.alertInfo
              }`}
            >
              {qrMessage.text}
            </div>
          )}

          {/* Lookup Loading */}
          {lookupState.kind === "loading" && (
            <div className={`${styles.alertBox} ${styles.alertInfo}`} role="status">
              Đang kiểm tra số CCCD trên hệ thống…
            </div>
          )}

          {/* AT-07: Lookup error — NEVER shows "Chưa có hồ sơ" */}
          {lookupState.kind === "error" && (
            <div
              role="alert"
              data-testid="intake-lookup-error"
              className={`${styles.alertBox} ${styles.alertError}`}
            >
              <strong>
                {lookupState.error.kind === "VALIDATION"
                  ? "Số CCCD chưa hợp lệ"
                  : "Chưa kiểm tra được CCCD"}
              </strong>
              <span>{lookupState.error.message}</span>
              <div className={styles.actionRow}>
                {lookupState.error.retryable && (
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => void runCccdLookup(lookupState.cccd)}
                  >
                    <RefreshCw aria-hidden="true" className="h-4 w-4" />
                    Thử tra cứu lại
                  </button>
                )}
                {lookupState.error.requiresReauth && (
                  <Link href={reauthHref} className={styles.primaryBtn}>
                    Đăng nhập lại
                  </Link>
                )}
              </div>
            </div>
          )}

          {/* AT-05: NEEDS_RECONCILIATION — blocks create */}
          {lookupState.kind === "needs_reconciliation" && (
            <div
              role="alert"
              data-testid="intake-needs-reconciliation"
              className={`${styles.alertBox} ${styles.alertWarning}`}
            >
              <div className={styles.badgeRow}>
                <AlertTriangle aria-hidden="true" className="h-4 w-4" />
                <strong>Cần đối chiếu hồ sơ</strong>
              </div>
              <span>
                Số CCCD này đang có bản ghi cần đối chiếu (
                {lookupState.result.reconciliation?.unmapped_entry_count
                  ? `${lookupState.result.reconciliation.unmapped_entry_count} bản ghi cũ chưa gom`
                  : "đang có phiếu chờ đối chiếu"}
                ). Không thể tạo hồ sơ mới trước khi hoàn tất đối chiếu.
              </span>
              {!canManageReviewHolds && (
                <span data-testid="intake-reconciliation-guidance">
                  Liên hệ người có quyền đối chiếu để xử lý hồ sơ này.
                </span>
              )}
              {canManageReviewHolds && (
                <div className={styles.actionRow}>
                  <Link
                    href="/direct-entry/workers?tab=review-holds"
                    className={styles.primaryBtn}
                    data-testid="intake-reconciliation-holds-link"
                  >
                    Mở danh sách cần đối chiếu
                  </Link>
                </div>
              )}
            </div>
          )}

          {/* AT-04: Post-Create 0-episode confirmation banner */}
          {draft.step1JustCreated && draft.selectedProfile && (
            <div
              role="status"
              data-testid="intake-profile-created-banner"
              className={`${styles.alertBox} ${styles.alertSuccess}`}
            >
              <div className={styles.badgeRow}>
                <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
                <strong>Đã lưu hồ sơ. Chưa vào dự án.</strong>
                <span className={`${styles.badge} ${styles.badgeSuccess}`}>
                  {draft.selectedProfile.worker_code}
                </span>
              </div>
              <span>
                Hồ sơ gốc của <strong>{draft.selectedProfile.display_name}</strong> đã được lưu và có
                thể tìm kiếm ngay bằng tên, CCCD hoặc mã {draft.selectedProfile.worker_code}.
              </span>
              <div className={styles.actionRow}>
                <button
                  type="button"
                  data-testid="intake-continue-step2-btn"
                  className={styles.primaryBtn}
                  onClick={() =>
                    proceedToStep2(draft.selectedProfile!, {
                      presetBorrowed: createdProfileWithoutOwnCccd,
                    })
                  }
                >
                  Tiếp tục chọn dự án
                </button>
                <button
                  type="button"
                  data-testid="intake-defer-step2-btn"
                  className={styles.secondaryBtn}
                  onClick={startAnotherWorker}
                >
                  Để sau
                </button>
              </div>
            </div>
          )}

          {/* AT-02: EXISTING_PROFILE card with full 12-digit CCCD (never masked for intake roles) & inline edit */}
          {lookupState.kind === "existing" && (
            <div className={styles.card} data-testid="intake-existing-profile-card">
              <div className={styles.cardHeader}>
                <div>
                  <h3 className={styles.cardTitle}>{lookupState.profile.display_name}</h3>
                  <div className={styles.badgeRow} style={{ marginTop: 6 }}>
                    <span
                      className={`${styles.badge} ${styles.badgePrimary}`}
                      data-testid="intake-existing-worker-code"
                    >
                      {lookupState.profile.worker_code}
                    </span>
                    <span className={styles.badge}>
                      {lookupState.profile.episode_count === 0
                        ? "Chưa vào dự án"
                        : `${lookupState.profile.episode_count} đợt làm việc`}
                    </span>
                    {lookupState.profile.active_episodes.length > 0 && (
                      <span
                        className={`${styles.badge} ${
                          lookupState.profile.active_episodes.some(
                            (ep) => ep.employment_status.trim().toUpperCase() === "ON",
                          )
                            ? styles.badgeSuccess
                            : styles.badgeWarning
                        }`}
                      >
                        {lookupState.profile.active_episodes.length} đợt đang hoạt động
                      </span>
                    )}
                  </div>
                </div>
                <div className={styles.actionRow}>
                  <button
                    type="button"
                    data-testid="intake-use-existing-btn"
                    className={styles.primaryBtn}
                    onClick={() =>
                      proceedToStep2(lookupState.profile, {
                        presetBorrowed: createdProfileWithoutOwnCccd,
                      })
                    }
                  >
                    <UserCheck aria-hidden="true" className="h-4 w-4" />
                    Dùng hồ sơ này
                  </button>
                  {lookupState.profile.allowed_actions.can_intake_edit && (
                    <button
                      type="button"
                      data-testid="intake-inline-edit-btn"
                      className={styles.secondaryBtn}
                      onClick={() => openInlineEdit(lookupState.profile)}
                    >
                      <Pencil aria-hidden="true" className="h-4 w-4" />
                      Sửa thông tin cá nhân
                    </button>
                  )}
                </div>
              </div>

              {lookupState.profile.pii_redacted === true && (
                <div
                  className={`${styles.alertBox} ${styles.alertInfo}`}
                  role="status"
                  data-testid="intake-existing-pii-redacted-hint"
                >
                  Hồ sơ đã có tại dự án khác nên thông tin cá nhân đang được ẩn để bảo mật và sẽ
                  giữ nguyên từ hồ sơ gốc. Bấm <strong>Dùng hồ sơ này</strong> để gắn vào dự án
                  trước, sau đó bạn có thể xem đầy đủ và cập nhật thông tin nếu cần.
                </div>
              )}

              <dl className={styles.detailGrid}>
                <div>
                  <dt>Số CCCD</dt>
                  <dd className={styles.inputMono} data-testid="intake-existing-cccd">
                    {lookupState.profile.national_id ??
                      lookupState.profile.national_id_masked ??
                      "—"}
                  </dd>
                </div>
                <div>
                  <dt>Ngày sinh</dt>
                  <dd>
                    {lookupState.profile.date_of_birth
                      ? formatVnDate(lookupState.profile.date_of_birth)
                      : lookupState.profile.pii_redacted === true
                        ? "Đã ẩn (khác dự án)"
                        : "—"}
                  </dd>
                </div>
                <div>
                  <dt>Giới tính</dt>
                  <dd>{genderLabel(lookupState.profile.gender)}</dd>
                </div>
                <div>
                  <dt>Số điện thoại</dt>
                  <dd data-testid="intake-existing-phone">
                    {lookupState.profile.phone ||
                      (lookupState.profile.pii_redacted === true ? "Đã ẩn (khác dự án)" : "—")}
                    {lookupState.profile.phone_masked === true ? (
                      <span
                        data-testid="intake-existing-phone-masked-hint"
                        className="ml-2 text-xs text-muted"
                      >
                        (đã che)
                      </span>
                    ) : null}
                  </dd>
                </div>
                <div>
                  <dt>Ngày cấp CCCD</dt>
                  <dd>
                    {lookupState.profile.national_id_issued_at
                      ? formatVnDate(lookupState.profile.national_id_issued_at)
                      : lookupState.profile.pii_redacted === true
                        ? "Đã ẩn (khác dự án)"
                        : "—"}
                  </dd>
                </div>
                <div>
                  <dt>Địa chỉ</dt>
                  <dd>
                    {lookupState.profile.address ||
                      (lookupState.profile.pii_redacted === true ? "Đã ẩn (khác dự án)" : "—")}
                  </dd>
                </div>
              </dl>

              {lookupState.profile.active_episodes.length > 0 && (
                <div>
                  <p className={styles.fieldHint} style={{ margin: "0 0 6px" }}>
                    Các đợt làm việc đang hoạt động:
                  </p>
                  <ul className={styles.episodeList}>
                    {lookupState.profile.active_episodes.map((episode) => {
                      const borrowedEp = episode as WorkerIdentityEpisodeSummary & {
                        is_borrowed_id?: boolean;
                        borrowed_holder_full_name?: string | null;
                        borrowed_holder_cccd_masked?: string | null;
                      };
                      return (
                        <li key={episode.entry_id} className={styles.episodeItem}>
                          <span>
                            <strong>{episode.project_name}</strong> ·{" "}
                            <span className={styles.inputMono}>{episode.employee_code}</span> · Từ{" "}
                            {formatVnDate(episode.first_work_date)}
                          </span>
                          <div className={styles.badgeRow}>
                            {borrowedEp.is_borrowed_id ? (
                              <span
                                className={`${styles.badge} ${styles.badgeWarning}`}
                                data-testid="intake-existing-episode-borrowed-badge"
                              >
                                {formatBorrowedCccdBadge(
                                  borrowedEp.borrowed_holder_full_name,
                                  borrowedEp.borrowed_holder_cccd_masked,
                                )}
                              </span>
                            ) : null}
                            <span
                              className={`${styles.badge} ${episodeStatusBadgeClass(episode.employment_status)}`}
                            >
                              {episodeStatusLabel(episode.employment_status)}
                            </span>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {inlineEditMessage !== "" && (
                <div className={`${styles.alertBox} ${styles.alertSuccess}`} role="status">
                  {inlineEditMessage}
                </div>
              )}

              {/* AT-02: Inline personal-info edit form (CCCD strictly read-only) */}
              {inlineEditOpen && (
                <form
                  className={styles.card}
                  data-testid="intake-inline-edit-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void submitInlineEdit(lookupState.profile);
                  }}
                >
                  <div className={styles.cardHeader}>
                    <div>
                      <h4 className={styles.cardTitle}>Sửa thông tin cá nhân</h4>
                      <p className={styles.cardSubtitle}>
                        Áp dụng cho hồ sơ gốc {lookupState.profile.worker_code}. Số CCCD bị khóa
                        trong luồng tiếp nhận.
                      </p>
                    </div>
                  </div>

                  {inlineEditError && (
                    <div className={`${styles.alertBox} ${styles.alertError}`} role="alert">
                      <span>{inlineEditError.message}</span>
                      <div className={styles.actionRow}>
                        {inlineEditError.kind === "VERSION_CONFLICT" && (
                          <button
                            type="button"
                            className={styles.secondaryBtn}
                            disabled={inlineEditBusy}
                            onClick={() =>
                              void reloadProfileForInlineEdit(lookupState.profile.worker_id)
                            }
                          >
                            <RefreshCw aria-hidden="true" className="h-4 w-4" />
                            Tải lại hồ sơ mới nhất
                          </button>
                        )}
                        {inlineEditError.kind === "SAVE_INDETERMINATE" && (
                          <button
                            type="button"
                            className={styles.secondaryBtn}
                            disabled={inlineEditBusy}
                            onClick={() => void submitInlineEdit(lookupState.profile)}
                          >
                            Thử lại lưu cập nhật
                          </button>
                        )}
                        {inlineEditError.requiresReauth && (
                          <Link href={reauthHref} className={styles.primaryBtn}>
                            Đăng nhập lại
                          </Link>
                        )}
                      </div>
                    </div>
                  )}

                  <div className={styles.formGrid}>
                    <label className={styles.field}>
                      <span>Số CCCD (chỉ đọc)</span>
                      <input
                        type="text"
                        readOnly
                        disabled
                        data-testid="intake-inline-edit-cccd-readonly"
                        className={`${styles.input} ${styles.inputMono}`}
                        value={
                          lookupState.profile.national_id ??
                          lookupState.profile.national_id_masked ??
                          ""
                        }
                      />
                      <span className={styles.fieldHint}>
                        Không thể đổi CCCD tại đây (cần quyền Sửa thông tin NLĐ).
                      </span>
                    </label>

                    <label className={styles.field}>
                      <span>
                        Họ và tên <span className={styles.requiredMark}>*</span>
                      </span>
                      <input
                        type="text"
                        required
                        className={styles.input}
                        value={inlineEditForm.display_name}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setInlineEditForm((curr) => ({
                            ...curr,
                            display_name: value,
                          }));
                        }}
                      />
                    </label>

                    <label className={styles.field}>
                      <span>Số điện thoại</span>
                      <input
                        type="tel"
                        className={styles.input}
                        placeholder={
                          lookupState.profile.phone_masked === true
                            ? lookupState.profile.phone
                              ? `Để trống để giữ nguyên (${lookupState.profile.phone}) hoặc nhập SĐT mới`
                              : "Để trống nếu giữ nguyên hoặc nhập SĐT mới"
                            : undefined
                        }
                        value={inlineEditForm.phone}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setInlineEditForm((curr) => ({
                            ...curr,
                            phone: value,
                          }));
                        }}
                      />
                      {lookupState.profile.phone_masked === true ? (
                        <span
                          className={styles.fieldHint}
                          data-testid="intake-inline-edit-phone-masked-hint"
                        >
                          SĐT hiện tại đang được che để bảo mật. Để trống nếu không đổi; nhập SĐT mới để cập nhật.
                        </span>
                      ) : null}
                    </label>

                    <label className={styles.field}>
                      <span>Giới tính</span>
                      <select
                        className={styles.select}
                        value={inlineEditForm.gender}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setInlineEditForm((curr) => ({
                            ...curr,
                            gender: normalizeGenderOption(value),
                          }));
                        }}
                      >
                        <option value="">— Chọn —</option>
                        <option value="MALE">Nam</option>
                        <option value="FEMALE">Nữ</option>
                        <option value="OTHER">Khác</option>
                      </select>
                    </label>

                    <label className={styles.field}>
                      <span>Ngày sinh (DD/MM/YYYY)</span>
                      <VnDateField
                        ariaLabel="Ngày sinh"
                        className={`${styles.input} w-full`}
                        showCalendarButton
                        value={inlineEditForm.date_of_birth}
                        onChange={(iso) =>
                          setInlineEditForm((curr) => ({ ...curr, date_of_birth: iso }))
                        }
                      />
                    </label>

                    <label className={styles.field}>
                      <span>Ngày cấp CCCD (DD/MM/YYYY)</span>
                      <VnDateField
                        ariaLabel="Ngày cấp CCCD"
                        className={`${styles.input} w-full`}
                        showCalendarButton
                        value={inlineEditForm.national_id_issued_at}
                        onChange={(iso) =>
                          setInlineEditForm((curr) => ({ ...curr, national_id_issued_at: iso }))
                        }
                      />
                    </label>

                    <label className={`${styles.field} ${styles.fieldFull}`}>
                      <span>Địa chỉ</span>
                      <input
                        type="text"
                        className={styles.input}
                        value={inlineEditForm.address}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setInlineEditForm((curr) => ({
                            ...curr,
                            address: value,
                          }));
                        }}
                      />
                    </label>
                  </div>

                  <div className={styles.actionRow}>
                    <button
                      type="submit"
                      data-testid="intake-inline-edit-save-btn"
                      className={styles.primaryBtn}
                      disabled={inlineEditBusy}
                    >
                      {inlineEditBusy ? "Đang lưu…" : "Lưu thay đổi cá nhân"}
                    </button>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      disabled={inlineEditBusy}
                      onClick={() => setInlineEditOpen(false)}
                    >
                      Hủy
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* AT-11: Concurrent create collision comparison */}
          {collision && (
            <div
              role="alert"
              data-testid="intake-duplicate-collision"
              className={`${styles.alertBox} ${styles.alertWarning}`}
            >
              <strong>{DUPLICATE_CCCD_MESSAGE}</strong>
              <span>
                Một thao tác khác vừa tạo hồ sơ cho số CCCD {collision.cccd}. Bạn có thể đối chiếu
                dữ liệu đã nhập bên dưới và chọn dùng hồ sơ đã có.
              </span>
              <div className={styles.compareGrid}>
                <div className={styles.compareCol}>
                  <h4>Thông tin bạn vừa nhập</h4>
                  <span>Họ tên: {collision.typedForm.display_name || "—"}</span>
                  <span>Ngày sinh: {formatVnDate(collision.typedForm.date_of_birth)}</span>
                  <span>SĐT: {collision.typedForm.phone || "—"}</span>
                  <span>Địa chỉ: {collision.typedForm.address || "—"}</span>
                </div>
                <div className={styles.compareCol}>
                  <h4>
                    Hồ sơ hiện có{" "}
                    {collision.existingProfile ? `(${collision.existingProfile.worker_code})` : ""}
                  </h4>
                  {collision.existingProfile ? (
                    <>
                      <span>Họ tên: {collision.existingProfile.display_name}</span>
                      <span>Ngày sinh: {formatVnDate(collision.existingProfile.date_of_birth)}</span>
                      <span>SĐT: {collision.existingProfile.phone || "—"}</span>
                      <span>Địa chỉ: {collision.existingProfile.address || "—"}</span>
                    </>
                  ) : (
                    <span>Bấm tra cứu lại để tải thông tin hồ sơ hiện có.</span>
                  )}
                </div>
              </div>
              <div className={styles.actionRow}>
                {collision.existingProfile ? (
                  <button
                    type="button"
                    data-testid="intake-collision-use-existing-btn"
                    className={styles.primaryBtn}
                    onClick={() => {
                      const winner = collision.existingProfile!;
                      setLookupState({
                        kind: "existing",
                        cccd: collision.cccd,
                        result: {
                          status: "EXISTING_PROFILE",
                          cccd_ref: winner.cccd_ref ?? "",
                          national_id: winner.national_id,
                          national_id_masked: winner.national_id_masked ?? "",
                          profile: winner,
                          reconciliation: null,
                        },
                        profile: winner,
                      });
                      setCollision(null);
                      proceedToStep2(winner);
                    }}
                  >
                    Dùng hồ sơ này
                  </button>
                ) : (
                  <button
                    type="button"
                    className={styles.primaryBtn}
                    onClick={() => void runCccdLookup(collision.cccd)}
                  >
                    Tải hồ sơ hiện có
                  </button>
                )}
              </div>
            </div>
          )}

          {/* AT-04: NOT_FOUND -> Enable Create Root Profile ONLY after 200 OK NOT_FOUND */}
          {lookupState.kind === "not_found" && !collision && (
            <form
              className={styles.card}
              data-testid="intake-create-profile-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submitCreateProfile();
              }}
            >
              <div className={`${styles.alertBox} ${styles.alertInfo}`} role="status">
                <strong>Chưa có hồ sơ cho số CCCD {lookupState.cccd}</strong>
                <span>Điền thông tin cá nhân để tạo hồ sơ gốc (cấp mã NLD-xxxxxxx).</span>
              </div>

              {step1Error && (
                <div
                  role="alert"
                  data-testid="intake-step1-error"
                  className={`${styles.alertBox} ${
                    step1Error.kind === "SAVE_INDETERMINATE"
                      ? styles.alertWarning
                      : styles.alertError
                  }`}
                >
                  <strong>
                    {step1Error.kind === "SAVE_INDETERMINATE"
                      ? "Đang kiểm tra kết quả lưu"
                      : "Không thể tạo hồ sơ"}
                  </strong>
                  <span>{step1Error.message}</span>
                  <div className={styles.actionRow}>
                    {step1Error.kind === "SAVE_INDETERMINATE" && (
                      <button
                        type="button"
                        data-testid="intake-step1-retry-btn"
                        className={styles.primaryBtn}
                        disabled={step1Busy}
                        onClick={() => void submitCreateProfile()}
                      >
                        <RefreshCw aria-hidden="true" className="h-4 w-4" />
                        Thử lại lưu hồ sơ
                      </button>
                    )}
                    {step1Error.requiresReauth && (
                      <Link href={reauthHref} className={styles.primaryBtn}>
                        Đăng nhập lại
                      </Link>
                    )}
                  </div>
                </div>
              )}

              <div className={styles.formGrid}>
                <label className={styles.field}>
                  <span>Số CCCD đã kiểm tra</span>
                  <input
                    type="text"
                    readOnly
                    disabled
                    className={`${styles.input} ${styles.inputMono}`}
                    value={lookupState.cccd}
                  />
                </label>

                <label className={styles.field}>
                  <span>
                    Họ và tên <span className={styles.requiredMark}>*</span>
                  </span>
                  <input
                    type="text"
                    required
                    data-testid="intake-create-name-input"
                    className={styles.input}
                    placeholder="Nguyễn Văn A"
                    value={draft.createForm.display_name}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setStep1Error(null);
                      setDraft((curr) => ({
                        ...curr,
                        step1Indeterminate: false,
                        createForm: { ...curr.createForm, display_name: value },
                      }));
                    }}
                  />
                </label>

                <label className={styles.field}>
                  <span>Số điện thoại</span>
                  <input
                    type="tel"
                    className={styles.input}
                    placeholder="09xxxxxxxx"
                    value={draft.createForm.phone}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setDraft((curr) => ({
                        ...curr,
                        step1Indeterminate: false,
                        createForm: { ...curr.createForm, phone: value },
                      }));
                    }}
                  />
                </label>

                <label className={styles.field}>
                  <span>Giới tính</span>
                  <select
                    className={styles.select}
                    value={draft.createForm.gender}
                    onChange={(event) => {
                      const value = normalizeGenderOption(event.currentTarget.value);
                      setDraft((curr) => ({
                        ...curr,
                        step1Indeterminate: false,
                        createForm: { ...curr.createForm, gender: value },
                      }));
                    }}
                  >
                    <option value="">— Chọn —</option>
                    <option value="MALE">Nam</option>
                    <option value="FEMALE">Nữ</option>
                    <option value="OTHER">Khác</option>
                  </select>
                </label>

                <label className={styles.field}>
                  <span>Ngày sinh (DD/MM/YYYY)</span>
                  <VnDateField
                    ariaLabel="Ngày sinh"
                    className={`${styles.input} w-full`}
                    showCalendarButton
                    value={draft.createForm.date_of_birth}
                    onChange={(iso) =>
                      setDraft((curr) => ({
                        ...curr,
                        step1Indeterminate: false,
                        createForm: { ...curr.createForm, date_of_birth: iso },
                      }))
                    }
                  />
                </label>

                <label className={styles.field}>
                  <span>Ngày cấp CCCD (DD/MM/YYYY)</span>
                  <VnDateField
                    ariaLabel="Ngày cấp CCCD"
                    className={`${styles.input} w-full`}
                    showCalendarButton
                    value={draft.createForm.national_id_issued_at}
                    onChange={(iso) =>
                      setDraft((curr) => ({
                        ...curr,
                        step1Indeterminate: false,
                        createForm: { ...curr.createForm, national_id_issued_at: iso },
                      }))
                    }
                  />
                </label>

                <label className={`${styles.field} ${styles.fieldFull}`}>
                  <span>Địa chỉ thường trú</span>
                  <input
                    type="text"
                    className={styles.input}
                    placeholder="Số nhà, xã/phường, tỉnh/thành…"
                    value={draft.createForm.address}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setDraft((curr) => ({
                        ...curr,
                        step1Indeterminate: false,
                        createForm: { ...curr.createForm, address: value },
                      }));
                    }}
                  />
                </label>
              </div>

              <div className={styles.actionRow}>
                <button
                  type="submit"
                  data-testid="intake-create-profile-btn"
                  className={styles.primaryBtn}
                  disabled={step1Busy}
                >
                  <UserPlus aria-hidden="true" className="h-4 w-4" />
                  {step1Busy ? "Đang tạo hồ sơ…" : "Tạo hồ sơ"}
                </button>
              </div>
            </form>
          )}

          {/* Create independent root profile without own CCCD (when worker B borrows A's CCCD) */}
          {createWithoutOwnCccd && !collision && lookupState.kind !== "existing" && (
            <form
              className={styles.card}
              data-testid="intake-create-without-cccd-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submitCreateProfileWithoutCccd();
              }}
            >
              <div className={`${styles.alertBox} ${styles.alertWarning}`} role="status">
                <strong>Tạo / dùng hồ sơ riêng cho NLĐ đi mượn CCCD</strong>
                <span>{BORROWED_CCCD_HELPER_NOTE}</span>
              </div>

              {step1Error && (
                <div
                  role="alert"
                  data-testid="intake-step1-no-cccd-error"
                  className={`${styles.alertBox} ${
                    step1Error.kind === "SAVE_INDETERMINATE"
                      ? styles.alertWarning
                      : styles.alertError
                  }`}
                >
                  <strong>
                    {step1Error.kind === "SAVE_INDETERMINATE"
                      ? "Đang kiểm tra kết quả lưu"
                      : "Không thể tạo hồ sơ"}
                  </strong>
                  <span>{step1Error.message}</span>
                </div>
              )}

              <div className={styles.formGrid}>
                <label className={styles.field}>
                  <span>
                    Họ và tên thật của NLĐ <span className={styles.requiredMark}>*</span>
                  </span>
                  <input
                    type="text"
                    required
                    data-testid="intake-create-no-cccd-name-input"
                    className={styles.input}
                    placeholder="Nguyễn Văn B"
                    value={draft.createForm.display_name}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setStep1Error(null);
                      setDraft((curr) => ({
                        ...curr,
                        step1Indeterminate: false,
                        createForm: { ...curr.createForm, display_name: value },
                      }));
                    }}
                  />
                </label>

                <label className={styles.field}>
                  <span>Số CCCD riêng của NLĐ (nếu có)</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={12}
                    data-testid="intake-create-no-cccd-own-cccd-input"
                    className={`${styles.input} ${styles.inputMono}`}
                    placeholder="12 số (không bắt buộc — VD: thiếu/thừa tuổi)"
                    value={borrowedOwnCccdInput}
                    onChange={(event) => {
                      const digits = event.currentTarget.value.replace(/\D+/g, "").slice(0, 12);
                      setStep1Error(null);
                      setBorrowedOwnCccdInput(digits);
                      setDraft((curr) => ({
                        ...curr,
                        step1Indeterminate: false,
                      }));
                    }}
                  />
                </label>

                <div className={styles.formRowThree}>
                  <label className={styles.field}>
                    <span>Số điện thoại</span>
                    <input
                      type="tel"
                      className={styles.input}
                      placeholder="09xxxxxxxx"
                      value={draft.createForm.phone}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        setDraft((curr) => ({
                          ...curr,
                          step1Indeterminate: false,
                          createForm: { ...curr.createForm, phone: value },
                        }));
                      }}
                    />
                  </label>

                  <label className={styles.field}>
                    <span>Giới tính</span>
                    <select
                      className={styles.select}
                      value={draft.createForm.gender}
                      onChange={(event) => {
                        const value = normalizeGenderOption(event.currentTarget.value);
                        setDraft((curr) => ({
                          ...curr,
                          step1Indeterminate: false,
                          createForm: { ...curr.createForm, gender: value },
                        }));
                      }}
                    >
                      <option value="">— Chọn —</option>
                      <option value="MALE">Nam</option>
                      <option value="FEMALE">Nữ</option>
                      <option value="OTHER">Khác</option>
                    </select>
                  </label>

                  <label className={styles.field}>
                    <span>Ngày sinh (DD/MM/YYYY)</span>
                    <VnDateField
                      ariaLabel="Ngày sinh"
                      className={`${styles.input} w-full`}
                      data-testid="intake-create-no-cccd-dob"
                      showCalendarButton
                      value={draft.createForm.date_of_birth}
                      onChange={(iso) =>
                        setDraft((curr) => ({
                          ...curr,
                          step1Indeterminate: false,
                          createForm: { ...curr.createForm, date_of_birth: iso },
                        }))
                      }
                    />
                  </label>
                </div>

                <label className={`${styles.field} ${styles.fieldFull}`}>
                  <span>Địa chỉ thường trú</span>
                  <input
                    type="text"
                    className={styles.input}
                    placeholder="Số nhà, xã/phường, tỉnh/thành…"
                    value={draft.createForm.address}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setDraft((curr) => ({
                        ...curr,
                        step1Indeterminate: false,
                        createForm: { ...curr.createForm, address: value },
                      }));
                    }}
                  />
                </label>
              </div>

              <div className={styles.actionRow}>
                <button
                  type="submit"
                  data-testid="intake-create-no-cccd-submit-btn"
                  className={styles.primaryBtn}
                  disabled={step1Busy}
                >
                  <UserPlus aria-hidden="true" className="h-4 w-4" />
                  {step1Busy
                    ? "Đang tạo hồ sơ…"
                    : borrowedOwnCccdInput.trim().length > 0
                      ? "Tạo / dùng hồ sơ NLĐ"
                      : "Tạo hồ sơ không có CCCD riêng"}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* ==================== STEP 2: ATTACH WORKER TO PROJECT ==================== */}
      {draft.step === 2 && draft.selectedProfile && (
        <div className={styles.card} data-testid="intake-step-2">
          <div className={styles.cardHeader}>
            <div>
              <h2 className={styles.cardTitle}>Bước 2: Gắn người lao động vào dự án</h2>
              <div className={styles.badgeRow} style={{ marginTop: 6 }}>
                <span className={`${styles.badge} ${styles.badgePrimary}`}>
                  {draft.selectedProfile.worker_code}
                </span>
                <span className={styles.badge}>{draft.selectedProfile.display_name}</span>
                <span className={`${styles.badge} ${styles.inputMono}`}>
                  CCCD:{" "}
                  {draft.selectedProfile.national_id ??
                    draft.selectedProfile.national_id_masked ??
                    "—"}
                </span>
                {draft.selectedProfile.phone && (
                  <span
                    className={`${styles.badge} ${styles.inputMono}`}
                    data-testid="intake-step2-worker-phone"
                  >
                    SĐT: {draft.selectedProfile.phone}
                    {draft.selectedProfile.phone_masked === true ? " (đã che)" : ""}
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              className={styles.secondaryBtn}
              disabled={step2Busy}
              onClick={() => {
                setStep2Outcome({ kind: "none" });
                setStep2Error(null);
                setDraft((curr) => ({ ...curr, step: 1 }));
              }}
            >
              <ArrowLeft aria-hidden="true" className="h-4 w-4" />
              Đổi người lao động
            </button>
          </div>

          {activeOtherProjectEpisodes.length > 0 && step2Outcome.kind === "none" && (
            <div className={`${styles.alertBox} ${styles.alertWarning}`} role="status">
              <strong>
                {isTemporaryLoanSelected
                  ? "Điều động tăng cường tạm thời (giữ biên chế dự án chính):"
                  : "Lưu ý chuyển dự án:"}
              </strong>
              <span>
                Người lao động hiện đang làm tại{" "}
                <strong>
                  {activeOtherProjectEpisodes.map((ep) => ep.project_name).join(", ")}
                </strong>
                .{" "}
                {isTemporaryLoanSelected ? (
                  <>
                    Biên chế tại dự án chính vẫn giữ <strong>Đang làm</strong>. Khi gửi chính
                    thức, hệ thống sẽ gửi thông báo để quản lý dự án chính{" "}
                    <strong>Xác nhận tăng cường</strong>. Khi kết thúc ở dự án này, NLĐ tự động
                    tiếp tục ở dự án chính mà không cần nhập lại.
                  </>
                ) : (
                  <>
                    Khi gửi chính thức vào dự án mới, đợt mới sẽ có trạng thái{" "}
                    <strong>Đang làm · Chờ xác nhận</strong> và hệ thống tự động thông báo cho quản
                    lý dự án cũ.
                  </>
                )}
              </span>

              {activeOtherHomeEpisodes.length > 0 && (
                <fieldset
                  data-testid="intake-step2-assignment-kind-group"
                  style={{
                    border: "1px solid var(--border)",
                    borderRadius: 10,
                    padding: "10px 12px",
                    marginTop: 6,
                    background: "var(--surface)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <legend style={{ fontSize: 12, fontWeight: 600, padding: "0 4px" }}>
                    Hình thức điều động
                  </legend>
                  <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer" }}>
                    <input
                      type="radio"
                      name="intake-step2-assignment-kind"
                      data-testid="intake-step2-assignment-standard"
                      checked={!isTemporaryLoanSelected}
                      disabled={step2Busy}
                      onChange={() => {
                        setStep2ValidationMessage(null);
                        setStep2Error(null);
                        setDraft((curr) => ({
                          ...curr,
                          step2Indeterminate: false,
                          step2Form: {
                            ...curr.step2Form,
                            assignment_kind: "STANDARD",
                            loan_home_entry_id: "",
                            loan_counts_for_recruitment_kpi: true,
                          },
                        }));
                      }}
                    />
                    <span>
                      <strong>Chuyển dự án hẳn</strong> — Yêu cầu quản lý dự án cũ cho nghỉ để
                      chuyển hoàn toàn sang dự án mới.
                    </span>
                  </label>
                  <label
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 8,
                      cursor: "pointer",
                    }}
                  >
                    <input
                      type="radio"
                      name="intake-step2-assignment-kind"
                      data-testid="intake-step2-assignment-loan"
                      checked={isTemporaryLoanSelected}
                      disabled={step2Busy}
                      onChange={() => {
                        setStep2ValidationMessage(null);
                        setStep2Error(null);
                        const defaultHomeId =
                          activeOtherHomeEpisodes.length === 1
                            ? activeOtherHomeEpisodes[0].entry_id
                            : activeOtherHomeEpisodes.some(
                                  (ep) => ep.entry_id === draft.step2Form.loan_home_entry_id,
                                )
                              ? draft.step2Form.loan_home_entry_id
                              : "";
                        setDraft((curr) => ({
                          ...curr,
                          step2Indeterminate: false,
                          step2Form: {
                            ...(curr.step2Form.provider_type !== "hrp"
                              ? resetStep2RecruiterForKpiLoan(curr.step2Form, catalog)
                              : { ...curr.step2Form, collaborator_id: "" }),
                            assignment_kind: "TEMPORARY_LOAN",
                            loan_home_entry_id: defaultHomeId,
                            loan_counts_for_recruitment_kpi: true,
                            employment_status: "ON",
                          },
                        }));
                      }}
                    />
                    <span>
                      <strong>Điều động tăng cường / Lương ngày (giữ biên chế dự án cũ)</strong> —
                      Chọn <strong>+1 công</strong> áp dụng nguồn tuyển {shortName} trực tiếp (tối đa 1 lần / 30 ngày);
                      chọn <strong>0 công</strong> giữ nguyên người tuyển gốc từ dự án chính.
                    </span>
                  </label>

                  {isTemporaryLoanSelected && (
                    <div
                      role="radiogroup"
                      aria-label="Chế độ tính công tuyển dụng"
                      data-testid="intake-step2-loan-kpi-group"
                      className={styles.loanKpiGroup}
                    >
                      <span className={styles.loanKpiGroupTitle}>
                        Chế độ tính công tuyển dụng
                      </span>
                      <label className={styles.loanKpiOption}>
                        <input
                          type="radio"
                          name="intake-step2-loan-kpi"
                          data-testid="intake-step2-loan-kpi-yes"
                          checked={loanCountsForRecruitmentKpi === true}
                          disabled={step2Busy}
                          onChange={() => {
                            setStep2ValidationMessage(null);
                            setStep2Error(null);
                            setStep2Outcome({ kind: "none" });
                            setDraft((curr) => ({
                              ...curr,
                              step2Indeterminate: false,
                              step2Form: resetStep2RecruiterForKpiLoan(
                                {
                                  ...curr.step2Form,
                                  loan_counts_for_recruitment_kpi: true,
                                },
                                catalog,
                              ),
                            }));
                          }}
                        />
                        <span>
                          <strong>Tính +1 công tuyển dụng</strong> — Cộng 1 công tuyển sau khi QLDA
                          dự án chính xác nhận (tối đa 1 lần / 30 ngày cho mỗi cặp NLĐ + dự án).
                        </span>
                      </label>
                      <label className={styles.loanKpiOption}>
                        <input
                          type="radio"
                          name="intake-step2-loan-kpi"
                          data-testid="intake-step2-loan-kpi-no"
                          checked={loanCountsForRecruitmentKpi === false}
                          disabled={step2Busy}
                          onChange={() => {
                            setStep2ValidationMessage(null);
                            setStep2Error(null);
                            setStep2Outcome({ kind: "none" });
                            setDraft((curr) => {
                              const candidates = resolveLoanHomeCandidates(
                                curr.selectedProfile,
                                curr.step2Form.project_id,
                              );
                              const homeCandidate =
                                candidates.length === 1
                                  ? candidates[0]
                                  : (candidates.find(
                                      (ep) => ep.entry_id === curr.step2Form.loan_home_entry_id,
                                    ) ?? null);
                              return {
                                ...curr,
                                step2Indeterminate: false,
                                step2Form: applyLockedHomeRecruiterToStep2Form(
                                  {
                                    ...curr.step2Form,
                                    loan_counts_for_recruitment_kpi: false,
                                  },
                                  homeCandidate,
                                ),
                              };
                            });
                          }}
                        />
                        <span>
                          <strong>Không tính công tuyển dụng (0 công)</strong> — Chỉ ghi nhận điều
                          động tăng cường &amp; chấm công, giữ nguyên người tuyển gốc từ dự án chính.
                        </span>
                      </label>
                    </div>
                  )}

                  {isTemporaryLoanSelected && activeOtherHomeEpisodes.length > 1 && (
                    <label className={styles.field} style={{ marginTop: 4 }}>
                      <span>
                        Chọn dự án chính đang giữ biên chế <span className={styles.requiredMark}>*</span>
                      </span>
                      <select
                        data-testid="intake-step2-loan-home-select"
                        className={styles.select}
                        value={draft.step2Form.loan_home_entry_id}
                        disabled={step2Busy}
                        onChange={(event) => {
                          const nextHomeEntryId = event.currentTarget.value;
                          setStep2ValidationMessage(null);
                          setStep2Error(null);
                          setStep2Outcome({ kind: "none" });
                          setDraft((curr) => {
                            const candidates = resolveLoanHomeCandidates(
                              curr.selectedProfile,
                              curr.step2Form.project_id,
                            );
                            const nextHome =
                              candidates.find((ep) => ep.entry_id === nextHomeEntryId) ?? null;
                            const baseForm: WorkerIntakeStep2Form = {
                              ...curr.step2Form,
                              loan_home_entry_id: nextHomeEntryId,
                            };
                            const nextForm =
                              curr.step2Form.assignment_kind === "TEMPORARY_LOAN" &&
                              curr.step2Form.loan_counts_for_recruitment_kpi === false
                                ? applyLockedHomeRecruiterToStep2Form(baseForm, nextHome)
                                : baseForm;
                            return {
                              ...curr,
                              step2Indeterminate: false,
                              step2Form: nextForm,
                            };
                          });
                        }}
                      >
                        <option value="">Chọn dự án chính</option>
                        {activeOtherHomeEpisodes.map((ep) => (
                          <option key={ep.entry_id} value={ep.entry_id}>
                            {ep.project_name} (từ {formatVnDate(ep.first_work_date)})
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </fieldset>
              )}
            </div>
          )}

          {/* Post-save Confirmation Card (AT-08 & S3-01) */}
          {step2Outcome.kind === "attached" && (
            <div
              role="status"
              data-testid="intake-step2-success"
              className={`${styles.alertBox} ${styles.alertSuccess}`}
            >
              <div className={styles.badgeRow}>
                <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
                <strong>
                  {step2Outcome.result.submission_state === "DRAFT"
                    ? "Đã lưu nháp"
                    : step2Outcome.result.intake_confirmation_status === "PENDING"
                      ? "Đang làm · Chờ xác nhận"
                      : "Đã gửi chính thức"}
                </strong>
                <span className={`${styles.badge} ${styles.badgePrimary}`}>
                  {step2Outcome.result.worker_code}
                </span>
                {step2Outcome.result.employee_code && (
                  <span className={`${styles.badge} ${styles.inputMono}`}>
                    {step2Outcome.result.employee_code}
                  </span>
                )}
                {step2Outcome.result.assignment_kind === "TEMPORARY_LOAN" && (
                  <span
                    className={`${styles.badge} ${styles.badgePrimary}`}
                    data-testid="intake-step2-success-loan-badge"
                  >
                    Tăng cường
                  </span>
                )}
                {step2Outcome.result.intake_confirmation_status === "PENDING" && (
                  <span className={`${styles.badge} ${styles.badgeWarning}`}>
                    Đang làm · Chờ xác nhận
                  </span>
                )}
                {step2Outcome.borrowedBadgeText && (
                  <span
                    className={`${styles.badge} ${styles.badgeWarning}`}
                    data-testid="intake-step2-success-borrowed-badge"
                  >
                    {step2Outcome.borrowedBadgeText}
                  </span>
                )}
              </div>

              <span>
                Dự án: <strong>{step2Outcome.projectName}</strong> · Ngày bắt đầu:{" "}
                <strong>{formatVnDate(step2Outcome.result.first_work_date)}</strong>
              </span>

              {step2Outcome.result.intake_confirmation_status === "PENDING" && (
                <span>
                  {step2Outcome.result.assignment_kind === "TEMPORARY_LOAN"
                    ? step2Outcome.result.conflicting_episode?.project_name
                      ? `Đợt tăng cường đang chờ quản lý dự án chính (${step2Outcome.result.conflicting_episode.project_name}) xác nhận. Biên chế tại dự án chính vẫn được giữ nguyên (Đang làm).`
                      : "Đợt tăng cường đang chờ quản lý dự án chính xác nhận. Biên chế tại dự án chính vẫn được giữ nguyên."
                    : step2Outcome.result.conflicting_episode?.project_name
                      ? `NLĐ đang có đợt làm việc tại ${step2Outcome.result.conflicting_episode.project_name}. Hệ thống đã thông báo cho quản lý dự án nguồn để xác nhận cho nghỉ.`
                      : "Hệ thống đã ghi nhận trạng thái chờ xác nhận chuyển dự án từ quản lý dự án nguồn."}
                </span>
              )}

              {step2Outcome.result.assignment_kind === "TEMPORARY_LOAN" && (
                <span className={styles.fieldHint} data-testid="intake-step2-loan-kpi-status">
                  {(step2Outcome.result.loan_counts_for_recruitment_kpi ??
                    step2Outcome.loanCountsForRecruitmentKpi) === false
                    ? "Chế độ tính công tuyển dụng: Không tính công tuyển (0 công) — chỉ ghi nhận điều động tăng cường & chấm công."
                    : step2Outcome.result.intake_confirmation_status === "CONFIRMED" &&
                        step2Outcome.result.counts_for_recruitment_kpi === false
                      ? "Đợt tăng cường đã được ghi nhận; Không tính công tuyển lặp trong 30 ngày cho cùng dự án."
                      : "Chế độ tính công tuyển dụng: Có tính công tuyển (+1 sau khi xác nhận)."}
                </span>
              )}

              {step2Outcome.result.replayed && (
                <span className={styles.fieldHint}>
                  Đã xác nhận kết quả từ yêu cầu trước (không tạo bản ghi trùng).
                </span>
              )}

              {activeUploadJob && (
                <div className={styles.badgeRow}>
                  <span className={styles.badge}>
                    Tài liệu đính kèm: {activeUploadJob.uploadedFiles}/{activeUploadJob.totalFiles} tệp
                  </span>
                  {activeUploadJob.status === "error" && (
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      onClick={() => void uploadManager.retryFailedJobUploads(activeUploadJob.jobId)}
                    >
                      Thử lại tệp lỗi
                    </button>
                  )}
                </div>
              )}

              <div className={styles.actionRow}>
                <Link
                  href={buildWorkerEpisodeLink({
                    projectId: step2Outcome.result.project_id,
                    entryId: step2Outcome.result.entry_id,
                    workerId: step2Outcome.result.worker_id,
                    scope: "recruited",
                  })}
                  data-testid="intake-view-episode-link"
                  className={styles.primaryBtn}
                >
                  Xem đợt làm việc
                </Link>
                <button
                  type="button"
                  data-testid="intake-add-another-btn"
                  className={styles.secondaryBtn}
                  onClick={startAnotherWorker}
                >
                  Thêm người khác
                </button>
              </div>
            </div>
          )}

          {/* AT-09: EXISTING_EPISODE duplicate block */}
          {step2Outcome.kind === "existing_episode" && (
            <div
              role="alert"
              data-testid="intake-existing-episode"
              className={`${styles.alertBox} ${styles.alertWarning}`}
            >
              <strong>Đợt làm việc này đã tồn tại</strong>
              <span>
                Người lao động {step2Outcome.result.worker_code} đã có đợt làm việc tại{" "}
                <strong>{step2Outcome.projectName}</strong> ngày{" "}
                <strong>{formatVnDate(step2Outcome.result.first_work_date)}</strong>
                {step2Outcome.result.visible && step2Outcome.result.employee_code
                  ? ` (${step2Outcome.result.employee_code})`
                  : ""}
                . Không tạo bản ghi trùng.
              </span>
              <div className={styles.actionRow}>
                {step2Outcome.result.visible && step2Outcome.result.entry_id && (
                  <Link
                    href={buildWorkerEpisodeLink({
                      projectId: step2Outcome.result.project_id,
                      entryId: step2Outcome.result.entry_id,
                    })}
                    data-testid="intake-existing-episode-link"
                    className={styles.primaryBtn}
                  >
                    Xem đợt làm việc đã có
                  </Link>
                )}
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={() => setStep2Outcome({ kind: "none" })}
                >
                  Chọn ngày hoặc dự án khác
                </button>
              </div>
            </div>
          )}

          {/* Step 2 Errors & Indeterminate Retry (AT-12..14) */}
          {step2ValidationMessage && (
            <div className={`${styles.alertBox} ${styles.alertError}`} role="alert">
              {step2ValidationMessage}
            </div>
          )}

          {step2Error && (
            <div
              role="alert"
              data-testid="intake-step2-error"
              className={`${styles.alertBox} ${
                step2Error.kind === "SAVE_INDETERMINATE" ? styles.alertWarning : styles.alertError
              }`}
            >
              <strong>
                {step2Error.kind === "SAVE_INDETERMINATE"
                  ? "Đang kiểm tra kết quả lưu"
                  : "Không thể gắn dự án"}
              </strong>
              <span>{step2Error.message}</span>
              <div className={styles.actionRow}>
                {step2Error.kind === "SAVE_INDETERMINATE" && (
                  <button
                    type="button"
                    data-testid="intake-step2-retry-btn"
                    className={styles.primaryBtn}
                    disabled={step2Busy}
                    onClick={() =>
                      void submitAttachProject(draft.step2TargetSubmissionState ?? "SUBMITTED")
                    }
                  >
                    <RefreshCw aria-hidden="true" className="h-4 w-4" />
                    Thử lại lưu đợt làm việc
                  </button>
                )}
                {step2Error.requiresReauth && (
                  <Link href={reauthHref} className={styles.primaryBtn}>
                    Đăng nhập lại
                  </Link>
                )}
              </div>
            </div>
          )}

          {/* Step 2 Form */}
          {step2Outcome.kind !== "attached" && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void submitAttachProject("SUBMITTED");
              }}
            >
              <div className={styles.formGrid}>
                <div className={styles.field}>
                  <label htmlFor="intake-step2-project">
                    Dự án <span className={styles.requiredMark}>*</span>
                  </label>
                  <CatalogFilterCombobox
                    id="intake-step2-project"
                    dataTestId="intake-step2-project"
                    label="Dự án"
                    allLabel="Chọn dự án"
                    placeholder="Gõ tên hoặc mã dự án..."
                    options={projectComboboxOptions}
                    value={draft.step2Form.project_id}
                    disabled={step2Busy || catalog === null}
                    includeAllOption={false}
                    hideLabel={true}
                    allowClear={true}
                    clearLabel="Xóa dự án"
                    inputClassName={styles.comboboxInput}
                    onChange={(nextProjectId) => {
                      setStep2ValidationMessage(null);
                      setStep2Error(null);
                      setStep2Outcome({ kind: "none" });
                      setDraft((curr) => {
                        const nextCandidates = resolveLoanHomeCandidates(
                          curr.selectedProfile,
                          nextProjectId,
                        );
                        const stillHasLoan =
                          curr.step2Form.assignment_kind === "TEMPORARY_LOAN" &&
                          nextCandidates.length > 0;
                        const nextLoanHomeId = !stillHasLoan
                          ? ""
                          : nextCandidates.length === 1
                            ? nextCandidates[0].entry_id
                            : nextCandidates.some(
                                  (ep) => ep.entry_id === curr.step2Form.loan_home_entry_id,
                                )
                              ? curr.step2Form.loan_home_entry_id
                              : "";
                        const nextKpi = stillHasLoan
                          ? curr.step2Form.loan_counts_for_recruitment_kpi !== false
                          : true;
                        const nextHomeCandidate =
                          stillHasLoan && nextLoanHomeId
                            ? (nextCandidates.find((ep) => ep.entry_id === nextLoanHomeId) ?? null)
                            : null;
                        const baseForm: WorkerIntakeStep2Form = {
                          ...curr.step2Form,
                          project_id: nextProjectId,
                          assignment_kind: stillHasLoan ? "TEMPORARY_LOAN" : "STANDARD",
                          loan_home_entry_id: nextLoanHomeId,
                          loan_counts_for_recruitment_kpi: nextKpi,
                        };
                        return {
                          ...curr,
                          step2Indeterminate: false,
                          step2Form:
                            stillHasLoan && nextKpi === false
                              ? applyLockedHomeRecruiterToStep2Form(baseForm, nextHomeCandidate)
                              : baseForm,
                        };
                      });
                    }}
                  />
                </div>

                <label className={styles.field}>
                  <span>
                    Ngày bắt đầu làm việc (DD/MM/YYYY) <span className={styles.requiredMark}>*</span>
                  </span>
                  <VnDateField
                    ariaLabel="Ngày bắt đầu làm việc"
                    className={`${styles.input} w-full`}
                    showCalendarButton
                    required
                    value={draft.step2Form.first_work_date}
                    disabled={step2Busy}
                    onChange={(iso) => updateStep2Field("first_work_date", iso)}
                  />
                </label>

                <label className={styles.field}>
                  <span>
                    Nguồn tuyển <span className={styles.requiredMark}>*</span>
                  </span>
                  <select
                    data-testid="intake-step2-provider"
                    className={styles.select}
                    value={draft.step2Form.provider_type}
                    disabled={step2Busy || isZeroKpiLoanRecruiterLocked}
                    onChange={(event) => {
                      const raw = event.currentTarget.value;
                      const nextProvider =
                        raw === "hrp" || raw === "vendor" || raw === "ctv" ? raw : "";
                      setStep2ValidationMessage(null);
                      setStep2Error(null);
                      setStep2Outcome({ kind: "none" });
                      setDraft((curr) => {
                        const prevProvider = curr.step2Form.provider_type;
                        const nextRecruiterId =
                          nextProvider === "vendor"
                            ? prevProvider === "vendor"
                              ? curr.step2Form.recruiter_id
                              : ""
                            : nextProvider === "hrp" || nextProvider === "ctv"
                              ? prevProvider === "hrp" || prevProvider === "ctv"
                                ? curr.step2Form.recruiter_id
                                : ""
                              : "";
                        const nextCollaboratorId =
                          nextProvider === "ctv" && prevProvider === "ctv"
                            ? curr.step2Form.collaborator_id
                            : "";
                        const keepLoan =
                          curr.step2Form.assignment_kind === "TEMPORARY_LOAN" &&
                          nextProvider === "hrp";
                        return {
                          ...curr,
                          step2Indeterminate: false,
                          step2Form: {
                            ...curr.step2Form,
                            provider_type: nextProvider,
                            recruiter_id: nextRecruiterId,
                            collaborator_id: nextCollaboratorId,
                            assignment_kind: keepLoan ? "TEMPORARY_LOAN" : "STANDARD",
                            loan_home_entry_id: keepLoan ? curr.step2Form.loan_home_entry_id : "",
                            loan_counts_for_recruitment_kpi: keepLoan
                              ? curr.step2Form.loan_counts_for_recruitment_kpi !== false
                              : true,
                          },
                        };
                      });
                    }}
                  >
                    <option value="">Chọn nguồn</option>
                    <option value="hrp">{shortName} (trực tiếp)</option>
                    <option value="vendor">Vendor</option>
                    <option value="ctv">CTV</option>
                  </select>
                </label>

                <div className={styles.field}>
                  <label htmlFor="intake-step2-recruiter">
                    Người tuyển / Vendor <span className={styles.requiredMark}>*</span>
                  </label>
                  <CatalogFilterCombobox
                    id="intake-step2-recruiter"
                    dataTestId="intake-step2-recruiter"
                    label="Người tuyển / Vendor"
                    allLabel="Chọn người tuyển"
                    placeholder={
                      draft.step2Form.provider_type === "hrp"
                        ? `Gõ tên, mã hoặc login nhân viên ${shortName}...`
                        : draft.step2Form.provider_type === "vendor"
                          ? "Gõ tìm tên hoặc mã Vendor..."
                          : draft.step2Form.provider_type === "ctv"
                            ? `Gõ tìm nhân viên ${shortName} phụ trách...`
                            : "Chọn nguồn tuyển trước"
                    }
                    options={recruiterComboboxOptions}
                    value={draft.step2Form.recruiter_id}
                    disabled={
                      step2Busy ||
                      isZeroKpiLoanRecruiterLocked ||
                      draft.step2Form.provider_type === ""
                    }
                    includeAllOption={false}
                    hideLabel={true}
                    allowClear={!isZeroKpiLoanRecruiterLocked}
                    clearLabel="Xóa người tuyển"
                    searchOptionId={false}
                    inputClassName={styles.comboboxInput}
                    onChange={(value) => {
                      setStep2ValidationMessage(null);
                      setStep2Error(null);
                      setStep2Outcome({ kind: "none" });
                      setDraft((curr) => ({
                        ...curr,
                        step2Indeterminate: false,
                        step2Form: {
                          ...curr.step2Form,
                          recruiter_id: value,
                          collaborator_id: value === "" ? "" : curr.step2Form.collaborator_id,
                        },
                      }));
                    }}
                  />
                  {isZeroKpiLoanRecruiterLocked && (
                    <span
                      className={styles.fieldHint}
                      data-testid="intake-step2-loan-locked-recruiter-hint"
                    >
                      Đang giữ nguyên người tuyển gốc từ dự án chính (do chọn 0 công tuyển dụng).
                    </span>
                  )}
                </div>

                {draft.step2Form.provider_type === "ctv" && (
                  <div className={styles.field}>
                    <label htmlFor="intake-step2-collaborator">
                      Cộng tác viên (CTV) <span className={styles.requiredMark}>*</span>
                    </label>
                    <CatalogFilterCombobox
                      id="intake-step2-collaborator"
                      dataTestId="intake-step2-collaborator"
                      label="Cộng tác viên (CTV)"
                      allLabel="Chọn CTV"
                      placeholder={
                        !draft.step2Form.recruiter_id
                          ? `Chọn nhân viên ${shortName} phụ trách trước`
                          : "Gõ tên hoặc mã CTV..."
                      }
                      options={collaboratorComboboxOptions}
                      value={draft.step2Form.collaborator_id}
                      disabled={
                        step2Busy ||
                        isZeroKpiLoanRecruiterLocked ||
                        !draft.step2Form.recruiter_id
                      }
                      includeAllOption={false}
                      hideLabel={true}
                      allowClear={!isZeroKpiLoanRecruiterLocked}
                      clearLabel="Xóa CTV"
                      inputClassName={styles.comboboxInput}
                      onChange={(value) => updateStep2Field("collaborator_id", value)}
                    />
                  </div>
                )}

                <label className={styles.field}>
                  <span>
                    Loại hình lao động <span className={styles.requiredMark}>*</span>
                  </span>
                  <select
                    data-testid="intake-step2-labor-type"
                    className={styles.select}
                    value={draft.step2Form.labor_type}
                    disabled={step2Busy}
                    onChange={(event) => updateStep2Field("labor_type", event.currentTarget.value)}
                  >
                    <option value="">Chọn loại hình</option>
                    {activeLaborTypes.map((option) => (
                      <option key={option.labor_type_key} value={option.labor_type_key}>
                        {option.display_name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className={styles.field}>
                  <span>Trạng thái làm việc ban đầu</span>
                  <select
                    data-testid="intake-step2-status"
                    className={styles.select}
                    value={draft.step2Form.employment_status}
                    disabled={step2Busy}
                    onChange={(event) =>
                      updateStep2Field(
                        "employment_status",
                        event.currentTarget.value === "UNCONFIRMED" ? "UNCONFIRMED" : "ON",
                      )
                    }
                  >
                    <option value="ON">Đang làm</option>
                    <option value="UNCONFIRMED" disabled={isTemporaryLoanSelected}>
                      Đang chờ việc
                    </option>
                  </select>
                </label>
              </div>

              <div
                className={`${styles.borrowedBox} ${isBorrowedId ? styles.borrowedBoxActive : ""}`}
                data-testid="intake-step2-borrowed-section"
              >
                <label
                  className={styles.borrowedToggleLabel}
                  htmlFor="intake-step2-borrowed-checkbox"
                >
                  <input
                    id="intake-step2-borrowed-checkbox"
                    type="checkbox"
                    data-testid="intake-step2-borrowed-checkbox"
                    aria-describedby="intake-step2-borrowed-note"
                    checked={isBorrowedId}
                    disabled={step2Busy}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setStep2ValidationMessage(null);
                      setStep2Error(null);
                      setStep2Outcome({ kind: "none" });
                      setIsBorrowedId(checked);
                      if (!checked) {
                        setBorrowedHolderFullName("");
                        setBorrowedHolderCccd("");
                      }
                    }}
                  />
                  <span>Mượn CCCD</span>
                </label>

                <p
                  id="intake-step2-borrowed-note"
                  data-testid="intake-step2-borrowed-note"
                  className={styles.borrowedNote}
                >
                  {BORROWED_CCCD_HELPER_NOTE}
                </p>

                {isBorrowedId && (
                  <div className={styles.formGrid} data-testid="intake-step2-borrowed-fields">
                    <label className={styles.field} htmlFor="intake-step2-borrowed-name">
                      <span>
                        Họ tên người cho mượn <span className={styles.requiredMark}>*</span>
                      </span>
                      <input
                        id="intake-step2-borrowed-name"
                        type="text"
                        required
                        maxLength={256}
                        aria-describedby="intake-step2-borrowed-note"
                        data-testid="intake-step2-borrowed-name"
                        className={styles.input}
                        placeholder="Nhập họ tên đầy đủ của người cho mượn CCCD"
                        value={borrowedHolderFullName}
                        disabled={step2Busy}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setStep2ValidationMessage(null);
                          setStep2Error(null);
                          setBorrowedHolderFullName(value);
                        }}
                      />
                    </label>

                    <label className={styles.field} htmlFor="intake-step2-borrowed-cccd">
                      <span>
                        Số CCCD người cho mượn <span className={styles.requiredMark}>*</span>
                      </span>
                      <input
                        id="intake-step2-borrowed-cccd"
                        type="text"
                        inputMode="numeric"
                        maxLength={12}
                        required
                        aria-describedby="intake-step2-borrowed-note"
                        data-testid="intake-step2-borrowed-cccd"
                        className={`${styles.input} ${styles.inputMono}`}
                        placeholder="Nhập đủ 12 chữ số CCCD"
                        value={borrowedHolderCccd}
                        disabled={step2Busy}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setStep2ValidationMessage(null);
                          setStep2Error(null);
                          setBorrowedHolderCccd(value);
                        }}
                      />
                    </label>
                  </div>
                )}
              </div>

              <details className={styles.optionalDetails} style={{ marginTop: 14 }}>
                <summary>Thông tin ngân hàng & ghi chú (tùy chọn)</summary>
                <div className={styles.optionalBody}>
                  <div className={styles.formGrid}>
                    <label className={styles.field}>
                      <span>Ngân hàng</span>
                      <select
                        className={styles.select}
                        value={draft.step2Form.bank_id}
                        disabled={step2Busy}
                        onChange={(event) => {
                          const bankId = event.currentTarget.value;
                          const bank = catalog?.banks.find((b) => b.bank_id === bankId);
                          setDraft((curr) => ({
                            ...curr,
                            step2Indeterminate: false,
                            step2Form: {
                              ...curr.step2Form,
                              bank_id: bankId,
                              bank_name: bankId === "" ? "" : (bank?.display_name ?? ""),
                            },
                          }));
                        }}
                      >
                        <option value="">— Chọn ngân hàng —</option>
                        {(catalog?.banks ?? []).map((bank) => (
                          <option key={bank.bank_id} value={bank.bank_id}>
                            {bank.display_name}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className={styles.field}>
                      <span>Số tài khoản</span>
                      <input
                        type="text"
                        className={styles.input}
                        value={draft.step2Form.account_number}
                        disabled={step2Busy}
                        onChange={(event) =>
                          updateStep2Field("account_number", event.currentTarget.value)
                        }
                      />
                    </label>

                    <label className={styles.field}>
                      <span>Tên chủ tài khoản</span>
                      <input
                        type="text"
                        className={styles.input}
                        value={draft.step2Form.account_holder_name}
                        disabled={step2Busy}
                        onChange={(event) =>
                          updateStep2Field("account_holder_name", event.currentTarget.value)
                        }
                      />
                    </label>

                    <label className={styles.field}>
                      <span>Ghi chú</span>
                      <input
                        type="text"
                        className={styles.input}
                        value={draft.step2Form.general_note}
                        disabled={step2Busy}
                        onChange={(event) =>
                          updateStep2Field("general_note", event.currentTarget.value)
                        }
                      />
                    </label>
                  </div>
                </div>
              </details>

              {canUploadDocuments && (
                <details className={styles.optionalDetails} style={{ marginTop: 12 }}>
                  <summary>Đính kèm ảnh CCCD / chân dung / hợp đồng (tải ngầm sau khi lưu)</summary>
                  <div className={styles.optionalBody}>
                    <p className={styles.fieldHint} style={{ margin: 0 }}>
                      Ảnh CCCD và chân dung được kế thừa giữa các đợt của cùng hồ sơ gốc; Hợp đồng lao
                      động lưu riêng theo từng đợt làm việc.
                    </p>
                    <div className={styles.uploadGrid}>
                      {FORM_DOCUMENT_TYPES.map((docType) => (
                        <FormDocumentUploadSlot
                          key={docType}
                          documentType={docType}
                          testIdSuffix={`intake-${docType.toLowerCase()}`}
                          slot={step2UploadSlots[docType]}
                          busy={step2Busy}
                          onSelectFile={(file) =>
                            uploadManager.selectPreSaveFile(uploadRowKey, docType, file)
                          }
                          onCancel={() => uploadManager.cancelPreSaveFile(uploadRowKey, docType)}
                        />
                      ))}
                    </div>
                  </div>
                </details>
              )}

              {/* Sticky Bottom Action Bar (Desktop & Mobile <768px with env(safe-area-inset-bottom)) */}
              <div className={styles.stickyBar} data-testid="intake-step2-sticky-bar">
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  disabled={step2Busy}
                  onClick={() => setDraft((curr) => ({ ...curr, step: 1 }))}
                >
                  <ArrowLeft aria-hidden="true" className="h-4 w-4" />
                  Quay lại Bước 1
                </button>
                <div className={styles.stickyBarActions}>
                  <button
                    type="button"
                    data-testid="intake-step2-save-draft-btn"
                    className={styles.secondaryBtn}
                    disabled={step2Busy}
                    onClick={() => void submitAttachProject("DRAFT")}
                  >
                    {step2Busy && draft.step2TargetSubmissionState === "DRAFT"
                      ? "Đang lưu nháp…"
                      : "Lưu nháp"}
                  </button>
                  <button
                    type="submit"
                    data-testid="intake-step2-submit-btn"
                    className={styles.primaryBtn}
                    disabled={step2Busy}
                  >
                    {step2Busy && draft.step2TargetSubmissionState === "SUBMITTED"
                      ? "Đang gửi…"
                      : "Gửi chính thức"}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      )}
    </section>
  );
}

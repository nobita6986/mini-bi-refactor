import type { BadgeTone } from "@/components/ui/badge";
import {
  DEFAULT_BI_SUPPORT_HOTLINE,
  formatHotlineHref,
} from "../appearance/contract.ts";
import {
  WORKER_COMPLAINT_CREATE_CATEGORIES,
  WORKER_COMPLAINT_MAX_PHOTOS,
  WORKER_COMPLAINT_PHOTO_MAX_BYTES,
  normalizeMultilineText,
  type WorkerComplaintCategory,
  type WorkerComplaintCreateCategory,
  type WorkerComplaintQualityVerdict,
  type WorkerComplaintRoutingTier,
  type WorkerComplaintStatus,
} from "./contract.ts";

export type WorkerComplaintCategoryOption = {
  readonly value: WorkerComplaintCreateCategory;
  readonly label: string;
  readonly hint: string;
};

export const WORKER_COMPLAINT_CATEGORY_OPTIONS: readonly WorkerComplaintCategoryOption[] = [
  {
    value: "ATTENDANCE",
    label: "Chấm công",
    hint: "Sai ca làm việc, thiếu công, lỗi máy chấm công hoặc xác nhận công.",
  },
  {
    value: "PAYROLL_ADVANCE",
    label: "Lương & Ứng lương",
    hint: "Thắc mắc bảng lương, phụ cấp, thưởng chuyên cần hoặc lịch ứng lương.",
  },
  {
    value: "PROJECT_MANAGER",
    label: "Quản lý dự án",
    hint: "Phản ánh về Quản lý dự án — tự động gửi bảo mật trực tiếp tới HR & Ban Điều hành.",
  },
  {
    value: "WORKPLACE_ENVIRONMENT",
    label: "Môi trường làm việc",
    hint: "Điều kiện nhà xưởng, an toàn lao động, bảo hộ, ăn ca hoặc ký túc xá.",
  },
];

export const WORKER_COMPLAINT_CATEGORY_LABEL: Readonly<Record<WorkerComplaintCategory, string>> = {
  ATTENDANCE: "Chấm công",
  PAYROLL_ADVANCE: "Lương & Ứng lương",
  PROJECT_MANAGER: "Quản lý dự án",
  WORKPLACE_ENVIRONMENT: "Môi trường làm việc",
  OTHER: "Khác",
};

export const WORKER_COMPLAINT_STATUS_META: Readonly<
  Record<WorkerComplaintStatus, { readonly label: string; readonly tone: BadgeTone }>
> = {
  OPEN: { label: "Mới tiếp nhận", tone: "info" },
  IN_PROGRESS: { label: "Đang xử lý", tone: "warning" },
  RESOLVED: { label: "Đã giải quyết", tone: "success" },
  REJECTED: { label: "Từ chối", tone: "danger" },
};

export const WORKER_COMPLAINT_ROUTING_TIER_META: Readonly<
  Record<WorkerComplaintRoutingTier, { readonly label: string; readonly tone: BadgeTone }>
> = {
  PROJECT_AND_HR: { label: "QLDA & Nhân sự", tone: "neutral" },
  HR_BOD_ONLY: { label: "Bảo mật HR/BoD", tone: "primary" },
};

export const WORKER_COMPLAINT_QUALITY_VERDICT_META: Readonly<
  Record<WorkerComplaintQualityVerdict, { readonly label: string; readonly shortLabel: string; readonly tone: BadgeTone }>
> = {
  VALID: { label: "Phản ánh đúng", shortLabel: "Đúng", tone: "success" },
  PARTIALLY_VALID: { label: "Đúng 1 phần", shortLabel: "Đúng 1 phần", tone: "warning" },
  UNFOUNDED: { label: "Phản ánh sai", shortLabel: "Sai", tone: "danger" },
  SPAM_DUPLICATE: { label: "Spam & Lặp", shortLabel: "Spam", tone: "danger" },
};

export const WORKER_COMPLAINT_QUALITY_VERDICT_OPTIONS: ReadonlyArray<{
  readonly value: WorkerComplaintQualityVerdict;
  readonly label: string;
}> = [
  { value: "VALID", label: "Phản ánh đúng" },
  { value: "PARTIALLY_VALID", label: "Đúng 1 phần" },
  { value: "UNFOUNDED", label: "Phản ánh sai" },
  { value: "SPAM_DUPLICATE", label: "Spam & Lặp" },
];

export const OFFICIAL_BOD_HOTLINE_DISPLAY = DEFAULT_BI_SUPPORT_HOTLINE;
export const OFFICIAL_BOD_HOTLINE_TEL = formatHotlineHref(DEFAULT_BI_SUPPORT_HOTLINE).replace(/^tel:/, "");

export const WORKER_COMPLAINT_ALLOWED_PHOTO_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export function getComplaintCategoryLabel(category: string): string {
  return (
    WORKER_COMPLAINT_CATEGORY_LABEL[category as WorkerComplaintCategory] ??
    category
  );
}

export function getComplaintStatusMeta(status: string): {
  readonly label: string;
  readonly tone: BadgeTone;
} {
  return (
    WORKER_COMPLAINT_STATUS_META[status as WorkerComplaintStatus] ?? {
      label: status,
      tone: "neutral",
    }
  );
}

export function getComplaintRoutingTierMeta(tier: string): {
  readonly label: string;
  readonly tone: BadgeTone;
} {
  return (
    WORKER_COMPLAINT_ROUTING_TIER_META[tier as WorkerComplaintRoutingTier] ?? {
      label: tier,
      tone: "neutral",
    }
  );
}

export function getComplaintQualityVerdictMeta(
  verdict: string | null | undefined,
): { readonly label: string; readonly shortLabel: string; readonly tone: BadgeTone } | null {
  if (!verdict) return null;
  return (
    WORKER_COMPLAINT_QUALITY_VERDICT_META[verdict as WorkerComplaintQualityVerdict] ?? {
      label: verdict,
      shortLabel: verdict,
      tone: "neutral",
    }
  );
}

export function formatPhoneTelHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const cleaned = phone.replace(/[^\d+]/g, "");
  return cleaned.length >= 8 ? `tel:${cleaned}` : null;
}

export function validateWorkerComplaintAppealReason(rawReason: string): string | null {
  const reason = normalizeMultilineText(rawReason);
  if (reason.length < 10 || reason.length > 2000) {
    return "Vui lòng nhập lý do kháng cáo từ 10 đến 2.000 ký tự.";
  }
  return null;
}

export function computeWorkerComplaintAppealFingerprint(input: {
  readonly complaintId: string;
  readonly reason: string;
}): string {
  return JSON.stringify(["appeal", input.complaintId, normalizeMultilineText(input.reason)]);
}

export function formatResolutionHoursVi(hours: number | null | undefined): string {
  if (hours === null || hours === undefined || !Number.isFinite(hours)) return "—";
  if (hours < 24) {
    return `${hours.toFixed(1).replace(".", ",")} giờ`;
  }
  const days = hours / 24;
  return `${days.toFixed(1).replace(".", ",")} ngày`;
}

export function isComplaintClosedStatus(status: WorkerComplaintStatus | string): boolean {
  return status === "RESOLVED" || status === "REJECTED";
}

export function isConfidentialLockedByCategory(category: WorkerComplaintCategory): boolean {
  return category === "PROJECT_MANAGER";
}

export function resolveEffectiveConfidentiality(
  category: WorkerComplaintCategory,
  _requestedConfidential?: boolean,
): boolean {
  void _requestedConfidential;
  return category === "PROJECT_MANAGER";
}

export function validateComplaintPhotoCandidate(
  file: { readonly type: string; readonly size: number; readonly name?: string },
  currentCount: number,
): string | null {
  if (currentCount >= WORKER_COMPLAINT_MAX_PHOTOS) {
    return `Chỉ được đính kèm tối đa ${WORKER_COMPLAINT_MAX_PHOTOS} ảnh bằng chứng.`;
  }
  const normalizedMime = file.type.trim().toLowerCase();
  if (!WORKER_COMPLAINT_ALLOWED_PHOTO_MIMES.has(normalizedMime)) {
    return "Chỉ hỗ trợ định dạng ảnh JPG, PNG hoặc WebP.";
  }
  if (!Number.isFinite(file.size) || file.size < 1) {
    return "Tệp ảnh trống hoặc không đọc được.";
  }
  if (file.size > WORKER_COMPLAINT_PHOTO_MAX_BYTES) {
    return "Mỗi ảnh bằng chứng không được vượt quá 10 MB.";
  }
  return null;
}

export function validateWorkerComplaintDraft(input: {
  readonly description: string;
  readonly photoCount: number;
}): string | null {
  const description = normalizeMultilineText(input.description);
  if (description.length < 10 || description.length > 4000) {
    return "Nội dung khiếu nại cần từ 10 đến 4.000 ký tự.";
  }
  if (input.photoCount > WORKER_COMPLAINT_MAX_PHOTOS) {
    return `Chỉ được đính kèm tối đa ${WORKER_COMPLAINT_MAX_PHOTOS} ảnh bằng chứng.`;
  }
  return null;
}

export function computeComplaintFormFingerprint(input: {
  readonly category: WorkerComplaintCategory;
  readonly entryId: string;
  readonly description: string;
  readonly photoSignatures: readonly string[];
}): string {
  return JSON.stringify([
    input.category,
    input.entryId.trim(),
    input.category === "PROJECT_MANAGER",
    normalizeMultilineText(input.description),
    input.photoSignatures,
  ]);
}

export const COMPLAINT_PHOTO_COMPRESS_MAX_DIM = 1600;
export const COMPLAINT_PHOTO_COMPRESS_QUALITY = 0.82;

/**
 * Lightweight browser Canvas downscale + JPEG compression (max 1600px, quality 0.82)
 * so up to 10 mobile camera photos stay compact (~1.5-4 MB total, well under Caddy 25 MB).
 * Safely falls back to the original file in SSR/non-browser environments or if compression fails.
 */
export async function compressComplaintPhotoForUpload(file: File): Promise<File> {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return file;
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("image_load_failed"));
      el.src = objectUrl;
    });
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) return file;

    const scale = Math.min(1, COMPLAINT_PHOTO_COMPRESS_MAX_DIM / Math.max(width, height));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((out) => resolve(out), "image/jpeg", COMPLAINT_PHOTO_COMPRESS_QUALITY);
    });
    if (!blob || blob.size < 1) return file;

    // Keep original if already within dimensions and smaller than JPEG re-encode
    if (scale === 1 && blob.size >= file.size) {
      return file;
    }

    const baseName = file.name.replace(/\.[^.]+$/, "") || "evidence";
    return new File([blob], `${baseName}.jpg`, {
      type: "image/jpeg",
      lastModified: file.lastModified || Date.now(),
    });
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function computeBiComplaintUpdateFingerprint(input: {
  readonly complaintId: string;
  readonly expectedVersion: number;
  readonly status?: WorkerComplaintStatus | null;
  readonly resolutionSummary?: string;
  readonly hasResolutionSummary?: boolean;
  readonly claimSelf?: boolean;
  readonly hasAssignedAppUserId?: boolean;
  readonly assignedAppUserId?: string | null;
  readonly hasQualityVerdict?: boolean;
  readonly qualityVerdict?: WorkerComplaintQualityVerdict | null;
  readonly hasQualityVerdictNote?: boolean;
  readonly qualityVerdictNote?: string;
  readonly hasTargetPmAppUserId?: boolean;
  readonly targetPmAppUserId?: string | null;
}): string {
  const normalizedSummary = (input.resolutionSummary ?? "").trim();
  const normalizedNote = (input.qualityVerdictNote ?? "").trim();
  return JSON.stringify([
    "update",
    input.complaintId,
    input.expectedVersion,
    input.status ?? null,
    input.hasResolutionSummary === false
      ? "__omit__"
      : normalizedSummary === ""
        ? null
        : normalizedSummary,
    Boolean(input.claimSelf),
    input.hasAssignedAppUserId ? (input.assignedAppUserId ?? null) : "__omit__",
    input.hasQualityVerdict ? (input.qualityVerdict ?? null) : "__omit__",
    input.hasQualityVerdictNote ? (normalizedNote === "" ? null : normalizedNote) : "__omit__",
    input.hasTargetPmAppUserId ? (input.targetPmAppUserId ?? null) : "__omit__",
  ]);
}

export function computeBiComplaintEscalateFingerprint(input: {
  readonly complaintId: string;
  readonly expectedVersion: number;
}): string {
  return JSON.stringify(["escalate", input.complaintId, input.expectedVersion]);
}

export function resolveMemoizedIdempotencyKey(
  current: { readonly fingerprint: string; readonly key: string } | null,
  fingerprint: string,
  prefix: string,
): { readonly fingerprint: string; readonly key: string } {
  if (current && current.fingerprint === fingerprint) {
    return current;
  }
  return {
    fingerprint,
    key: createClientIdempotencyKey(prefix),
  };
}

export function createClientIdempotencyKey(prefix: string): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 16) || "idem";
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${safePrefix}_${crypto.randomUUID()}`;
  }
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 12);
  return `${safePrefix}_${ts}_${rand}_000000`.slice(0, 64);
}

export function formatPhotoSizeMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const DEEP_LINK_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type WorkerComplaintsDeepLink = {
  readonly compose: boolean;
  readonly category: WorkerComplaintCreateCategory | null;
  readonly entryId: string | null;
};

export function parseWorkerComplaintsDeepLink(
  params:
    | URLSearchParams
    | Record<string, string | string[] | undefined>
    | null
    | undefined,
): WorkerComplaintsDeepLink {
  const readFirst = (key: string): string | null => {
    if (!params) return null;
    if (params instanceof URLSearchParams) {
      return params.get(key);
    }
    const raw = params[key];
    if (typeof raw === "string") return raw;
    if (Array.isArray(raw) && typeof raw[0] === "string") return raw[0];
    return null;
  };

  const rawCompose = readFirst("compose")?.trim().toLowerCase() ?? "";
  const compose = rawCompose === "1" || rawCompose === "true";

  const rawCategory = readFirst("category")?.trim().toUpperCase() ?? "";
  const category = WORKER_COMPLAINT_CREATE_CATEGORIES.includes(
    rawCategory as WorkerComplaintCreateCategory,
  )
    ? (rawCategory as WorkerComplaintCreateCategory)
    : null;

  const rawEntryId = readFirst("entry_id")?.trim() ?? "";
  const entryId = DEEP_LINK_UUID_RE.test(rawEntryId)
    ? rawEntryId.toLowerCase()
    : null;

  return { compose, category, entryId };
}

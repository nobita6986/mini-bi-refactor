import type { BadgeTone } from "@/components/ui/badge";
import {
  WORKER_REFERRAL_CODE_PATTERN,
  normalizeApplicantName,
  normalizeVietnamPhone,
} from "../portal/jobs-contract.ts";
import {
  workerReferralErrorMessage,
  type WorkerReferralErrorCode,
  type WorkerReferralProgressStatus,
  type WorkerReferralSourceMode,
} from "./contract.ts";

export const WORKER_REFERRAL_PROGRESS_META: Readonly<
  Record<WorkerReferralProgressStatus, { readonly label: string; readonly tone: BadgeTone }>
> = {
  SUBMITTED: { label: "Đã tiếp nhận", tone: "info" },
  CONTACTING: { label: "Đang liên hệ", tone: "warning" },
  HIRED: { label: "Đã đi làm", tone: "success" },
  NOT_ELIGIBLE: { label: "Chưa phù hợp", tone: "neutral" },
};

export const WORKER_REFERRAL_SOURCE_META: Readonly<
  Record<WorkerReferralSourceMode, { readonly label: string; readonly tone: BadgeTone }>
> = {
  DIRECT_FORM: { label: "Gửi trực tiếp", tone: "primary" },
  REFERRAL_LINK: { label: "Qua link", tone: "info" },
};

export function getReferralProgressMeta(status: string): {
  readonly label: string;
  readonly tone: BadgeTone;
} {
  return (
    WORKER_REFERRAL_PROGRESS_META[status as WorkerReferralProgressStatus] ?? {
      label: status,
      tone: "neutral",
    }
  );
}

export function getReferralSourceMeta(mode: string): {
  readonly label: string;
  readonly tone: BadgeTone;
} {
  return (
    WORKER_REFERRAL_SOURCE_META[mode as WorkerReferralSourceMode] ?? {
      label: mode,
      tone: "neutral",
    }
  );
}

export function normalizeReferralCodeParam(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toUpperCase();
  return WORKER_REFERRAL_CODE_PATTERN.test(normalized) ? normalized : null;
}

export function buildWorkerReferralShareUrl(
  shareBaseUrl: string,
  referralCode: string,
  publicSlug?: string | null,
): string {
  const cleanBase = shareBaseUrl.trim().replace(/\/+$/, "") || "https://hrpartner.vn";
  const normalizedCode = normalizeReferralCodeParam(referralCode) ?? referralCode.trim().toUpperCase();
  const slug = typeof publicSlug === "string" ? publicSlug.trim().replace(/^\/+|\/+$/g, "") : "";
  const path = slug ? `/viec-lam/${encodeURIComponent(slug)}` : "/viec-lam";
  return `${cleanBase}${path}?ref=${encodeURIComponent(normalizedCode)}`;
}

export function validateWorkerReferralDraft(input: {
  readonly candidateName: string;
  readonly candidatePhone: string;
  readonly note: string;
}): string | null {
  if (!normalizeApplicantName(input.candidateName)) {
    return "Vui lòng nhập họ và tên bạn bè hợp lệ (2–120 ký tự).";
  }
  if (!normalizeVietnamPhone(input.candidatePhone)) {
    return "Số điện thoại chưa đúng định dạng Việt Nam (10–11 số, bắt đầu bằng 0 hoặc +84).";
  }
  if (input.note.replace(/\r\n?/g, "\n").trim().length > 1000) {
    return "Ghi chú không được vượt quá 1.000 ký tự.";
  }
  return null;
}

export function mapWorkerReferralSubmitError(
  status: number,
  code: string | null | undefined,
  fallbackMessage?: string | null,
): string {
  if (code === "WORKER_REFERRAL_SELF_FORBIDDEN" || (status === 422 && code === "WORKER_REFERRAL_SELF_FORBIDDEN")) {
    return workerReferralErrorMessage("WORKER_REFERRAL_SELF_FORBIDDEN");
  }
  if (code === "WORKER_REFERRAL_DUPLICATE_ACTIVE" || (status === 409 && !code)) {
    return workerReferralErrorMessage("WORKER_REFERRAL_DUPLICATE_ACTIVE");
  }
  if (code && isKnownReferralErrorCode(code)) {
    return workerReferralErrorMessage(code);
  }
  if (fallbackMessage && fallbackMessage.trim() !== "") {
    return fallbackMessage.trim();
  }
  if (status === 401) {
    return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  }
  if (status === 422) {
    return workerReferralErrorMessage("WORKER_REFERRAL_INVALID_INPUT");
  }
  return "Chưa gửi được lượt giới thiệu lúc này. Vui lòng thử lại.";
}

function isKnownReferralErrorCode(code: string): code is WorkerReferralErrorCode {
  return (
    code === "NOT_FOUND" ||
    code === "UNAUTHENTICATED" ||
    code === "ACTOR_DISABLED" ||
    code === "WORKER_FORBIDDEN" ||
    code === "CSRF_REJECTED" ||
    code === "CLIENT_AUTHORITY_FIELD_FORBIDDEN" ||
    code === "WORKER_REFERRAL_FORBIDDEN" ||
    code === "WORKER_REFERRAL_SELF_FORBIDDEN" ||
    code === "WORKER_REFERRAL_DUPLICATE_ACTIVE" ||
    code === "WORKER_REFERRAL_IDEMPOTENCY_INVALID" ||
    code === "WORKER_REFERRAL_IDEMPOTENCY_CONFLICT" ||
    code === "WORKER_REFERRAL_INVALID_INPUT" ||
    code === "WORKER_REFERRAL_BODY_TOO_LARGE" ||
    code === "WORKER_REFERRAL_UNAVAILABLE"
  );
}

export function computeReferralFormFingerprint(input: {
  readonly candidateName: string;
  readonly candidatePhone: string;
  readonly briefId: string;
  readonly note: string;
}): string {
  return JSON.stringify([
    input.candidateName.trim(),
    input.candidatePhone.trim(),
    input.briefId.trim(),
    input.note.replace(/\r\n?/g, "\n").trim(),
  ]);
}

export function buildInternalCrmLeadHref(item: {
  readonly crm_care_cycle_id: string | null;
  readonly candidate_name: string;
}): string {
  if (item.crm_care_cycle_id && item.crm_care_cycle_id.trim() !== "") {
    return `/crm/leads?open_cycle_id=${encodeURIComponent(item.crm_care_cycle_id.trim())}`;
  }
  const search = item.candidate_name.trim();
  return search ? `/crm/leads?search=${encodeURIComponent(search)}` : "/crm/leads";
}

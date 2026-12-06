/**
 * PRE-W2-HF-UI-LABELS - Nhan hien thi tieng Viet dung chung cho trang thai lam viec va gioi tinh.
 *
 * Lop presentation thuan: khong I/O, khong doi enum/API payload/DB. Moi be mat UI doc nhan qua
 * day de (a) khong bao gio render ma enum (ON/OFF/UNCONFIRMED/MALE/FEMALE/OTHER) nhu chu hien thi
 * va (b) khong lap lai bang nhan o nhieu noi.
 */

export type WorkStatusUiCode = "ON" | "OFF" | "UNCONFIRMED" | "PENDING";
export type GenderUiCode = "MALE" | "FEMALE" | "OTHER";

export const WORK_STATUS_UI_LABELS: Readonly<Record<WorkStatusUiCode, string>> = Object.freeze({
  ON: "Đang làm",
  OFF: "Đã nghỉ",
  UNCONFIRMED: "Đang chờ việc",
  PENDING: "Đang chờ việc",
});

/** Fallback tieng Viet cho trang thai thieu/khong hop le (khong bao gio tra ma enum). */
export const WORK_STATUS_UI_FALLBACK = "Chưa có trạng thái";

/** Nhan trang thai lam viec; null/rỗng/khong nhan dien -> fallback tieng Viet. */
export function workStatusUiLabel(status: string | null | undefined): string {
  if (status === null || status === undefined) return WORK_STATUS_UI_FALLBACK;
  const key = status.trim().toUpperCase();
  return WORK_STATUS_UI_LABELS[key as WorkStatusUiCode] ?? WORK_STATUS_UI_FALLBACK;
}

export const GENDER_UI_LABELS: Readonly<Record<GenderUiCode, string>> = Object.freeze({
  MALE: "Nam",
  FEMALE: "Nữ",
  OTHER: "Khác",
});

/** Fallback khi o gioi tinh co gia tri nhung khong nhan dien duoc (khong bao gio tra ma enum). */
export const GENDER_UI_FALLBACK = "—";

/**
 * Nhan gioi tinh. O trong (chua chon) giu nguyen chuoi rong de khong hien placeholder "—";
 * gia tri khong nhan dien duoc -> "—" (khong bao gio tra ma enum tieng Anh).
 */
export function genderUiLabel(gender: string | null | undefined): string {
  if (gender === null || gender === undefined) return "";
  const key = gender.trim().toUpperCase();
  if (key === "") return "";
  return GENDER_UI_LABELS[key as GenderUiCode] ??
    Object.values(GENDER_UI_LABELS).find((label) => label.toUpperCase() === key) ??
    GENDER_UI_FALLBACK;
}

export type IntakeConfirmationStatusUiCode = "PENDING" | "CONFIRMED";

export const INTAKE_CONFIRMATION_STATUS_UI_LABELS: Readonly<
  Record<IntakeConfirmationStatusUiCode, string>
> = Object.freeze({
  PENDING: "Chờ xác nhận",
  CONFIRMED: "Đã xác nhận",
});

/** Nhan gop khi dot lam viec dang ON nhung cho QLDA du an cu xac nhan cho nghi (S3-01). */
export const WORKER_ACTIVE_PENDING_CONFIRMATION_LABEL = "Đang làm · Chờ xác nhận";

/** Nhan cho ho so goc chua gan vao du an nao (AT-04). */
export const WORKER_NO_PROJECT_LABEL = "Chưa vào dự án";

/** Nhan nguon tai lieu dinh danh (CCCD/anh) duoc ke thua tu ho so goc vs hop dong theo dot. */
export const WORKER_INHERITED_DOCUMENT_LABEL = "Dùng từ hồ sơ gốc";
export const WORKER_EPISODE_CONTRACT_LABEL = "Theo đợt làm việc này";

export function intakeConfirmationStatusUiLabel(status: string | null | undefined): string {
  if (status === null || status === undefined) return "";
  const key = status.trim().toUpperCase();
  return INTAKE_CONFIRMATION_STATUS_UI_LABELS[key as IntakeConfirmationStatusUiCode] ?? "";
}

export function workerEpisodeWorkStatusLabel(
  employmentStatus: string | null | undefined,
  intakeConfirmationStatus?: string | null | undefined,
): string {
  if (
    employmentStatus?.trim().toUpperCase() === "ON" &&
    intakeConfirmationStatus?.trim().toUpperCase() === "PENDING"
  ) {
    return WORKER_ACTIVE_PENDING_CONFIRMATION_LABEL;
  }
  return workStatusUiLabel(employmentStatus);
}

const REVIEW_HOLD_REASON_UI_LABELS: Readonly<Record<string, string>> = Object.freeze({
  NEEDS_RECONCILIATION: "Cần đối chiếu hồ sơ",
  AMBIGUOUS_MULTI_SOURCE_TRANSFER: "Chuyển dự án từ nhiều đợt đang làm",
  SOURCE_ENTRY_VOIDED: "Đợt nguồn đã hủy — cần quyết định",
});

export function reviewHoldReasonUiLabel(reason: string | null | undefined): string {
  if (reason === null || reason === undefined) return "Cần đối chiếu hồ sơ";
  const key = reason.trim().toUpperCase();
  return REVIEW_HOLD_REASON_UI_LABELS[key] ?? "Cần đối chiếu hồ sơ";
}

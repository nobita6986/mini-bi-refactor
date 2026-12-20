"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Dialog } from "radix-ui";

import { DdmmDateInput } from "@/components/direct-entry/direct-entry-ddmm-date-input";
import { StatusBadge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import {
  genderUiLabel,
  intakeConfirmationStatusUiLabel,
  reviewHoldReasonUiLabel,
  workStatusUiLabel,
} from "@/lib/direct-entry/display-labels";
import type { WorkerGender, WorkerSearchItem } from "@/lib/direct-entry/worker-identity-contract";
import { searchWorkerProfiles } from "@/lib/direct-entry/worker-intake-client";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";

import styles from "./worker-review-holds-panel.module.css";

const REVIEW_HOLDS_ENDPOINT = "/api/direct-entry/worker-profiles/review-holds";
const DIRECT_ENTRY_API = "/api/direct-entry";
const WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT = "bi:worker-transfer-notifications-changed";
const AUTO_MERGE_ENDPOINT = `${REVIEW_HOLDS_ENDPOINT}/auto-merge`;
export const REVIEW_HOLDS_PAGE_SIZE = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type ReviewHoldStatusFilter = "OPEN" | "RESOLVED" | "ALL";
export type ReviewHoldResolution =
  | "ASSIGN_SOURCE"
  | "RECONCILE_MERGE"
  | "RESOLVED"
  | "CONFIRMED_TARGET"
  | "KEPT_PENDING"
  | "MERGED"
  | "DISMISSED";
export type ReviewHoldProfileMode = "CREATE_NEW" | "USE_EXISTING";

export type ReviewHoldFieldCandidate = {
  value: string | null;
  last_modified_at: string | null;
  selected: boolean;
};

export type ReviewHoldFieldProvenance = {
  source_kind?: string | null;
  source_entry_id?: string | null;
  source_employee_code?: string | null;
  chosen_at?: string | null;
  first_work_date?: string | null;
  entry_created_at?: string | null;
  value: string | null;
};

export type ReviewHoldSourceEntry = {
  entry_id: string;
  entry_version?: number | null;
  submission_id?: string | null;
  employee_code: string | null;
  project_id: string | null;
  project_name: string | null;
  first_work_date: string | null;
  leave_date?: string | null;
  intake_confirmation_status?: "PENDING" | "CONFIRMED" | null;
  created_by_display_name?: string | null;
  recruiter_display_name?: string | null;
  created_at?: string | null;
  latest_status: string | null;
  voided: boolean;
  would_create_cycle?: boolean;
  display_name?: string | null;
  date_of_birth?: string | null;
  gender?: string | null;
  phone?: string | null;
  address?: string | null;
  national_id_issued_at?: string | null;
  national_id_issued_place?: string | null;
  worker_id?: string | null;
  field_candidates?: Record<string, ReviewHoldFieldCandidate>;
};

export type ReviewHoldItem = {
  hold_id: string;
  hold_status: "OPEN" | "RESOLVED";
  hold_reason: string;
  national_id: string | null;
  national_id_masked: string | null;
  cccd_ref: string | null;
  worker_id: string | null;
  worker_code: string | null;
  worker_display_name: string | null;
  existing_canonical_worker_id?: string | null;
  existing_canonical_worker_code?: string | null;
  target_entry_id: string | null;
  target_submission_id?: string | null;
  target_employee_code: string | null;
  target_project_id: string | null;
  target_project_name: string | null;
  target_first_work_date?: string | null;
  target_created_by_display_name?: string | null;
  target_recruiter_display_name?: string | null;
  target_intake_confirmation_status: "PENDING" | "CONFIRMED" | null;
  target_transfer_source_entry_id?: string | null;
  other_open_holds_for_worker_count?: number;
  source_entry_ids: string[];
  source_entries: ReviewHoldSourceEntry[];
  proposed_fields?: Record<string, string | null>;
  proposed_field_provenance?: Record<string, ReviewHoldFieldProvenance>;
  active_cross_project_on_count: number;
  active_source_on_count?: number;
  off_source_count?: number;
  unconfirmed_source_count?: number;
  can_confirm_target_now: boolean;
  source_reconciliation_ids: string[];
  resolved_worker_id: string | null;
  resolved_by_user_id: string | null;
  resolved_by_display_name: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  created_at: string;
  updated_at: string;
};

export type ReviewHoldsListPage = {
  total_count: number;
  limit: number;
  offset: number;
  items: ReviewHoldItem[];
};

export type AutoMergeSkippedItem = {
  hold_id: string;
  hold_reason: string;
  cccd_masked: string | null;
  cccd_ref: string | null;
  reason: string;
  acct_reason: string | null;
};

export type AutoMergeResult = {
  ok: true;
  dry_run: boolean;
  total_open_legacy_holds: number;
  transfer_holds_untouched_count: number;
  eligible_count: number;
  needs_manual_count: number;
  merged_count: number;
  created_profiles_count: number;
  reused_profiles_count: number;
  attached_entries_count: number;
  account_links_created_count: number;
  skipped_count: number;
  remaining_open_holds_count: number;
  remaining_by_reason: Record<string, number>;
  skipped_items: AutoMergeSkippedItem[];
};

type LegacyMergeFormState = {
  display_name: string;
  date_of_birth: string;
  gender: "" | WorkerGender;
  phone: string;
  address: string;
  national_id_issued_at: string;
  national_id_issued_place: string;
};

const EMPTY_LEGACY_MERGE_FORM: LegacyMergeFormState = {
  display_name: "",
  date_of_birth: "",
  gender: "",
  phone: "",
  address: "",
  national_id_issued_at: "",
  national_id_issued_place: "",
};

export const REVIEW_HOLD_RESOLUTION_LABELS: Readonly<Record<ReviewHoldResolution, string>> =
  Object.freeze({
    ASSIGN_SOURCE: "Nhắc QLDA dự án cũ báo nghỉ",
    RECONCILE_MERGE: "Xác minh & gắn hồ sơ gốc",
    CONFIRMED_TARGET: "Xác nhận tiếp nhận tại dự án mới",
    KEPT_PENDING: "Tạm giữ chờ & lưu ghi chú theo dõi",
    RESOLVED: "Đã đối chiếu xong",
    MERGED: "Đã hợp nhất hồ sơ",
    DISMISSED: "Bỏ qua cảnh báo",
  });

const TRANSFER_HOLD_REASONS = new Set([
  "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
  "SOURCE_ENTRY_VOIDED",
]);

const LEGACY_HOLD_REASONS = new Set([
  "LEGACY_IDENTITY_CONFLICT",
  "LEGACY_MISSING_DOB",
]);

const TRANSFER_RESOLUTION_ORDER: readonly ReviewHoldResolution[] = [
  "ASSIGN_SOURCE",
  "CONFIRMED_TARGET",
  "KEPT_PENDING",
];

const LEGACY_RESOLUTION_ORDER: readonly ReviewHoldResolution[] = [
  "RECONCILE_MERGE",
  "KEPT_PENDING",
];

const GENERAL_RESOLUTION_ORDER: readonly ReviewHoldResolution[] = [
  "RESOLVED",
  "KEPT_PENDING",
  "DISMISSED",
  "CONFIRMED_TARGET",
];

export function isTransferReviewHoldReason(reason: string): boolean {
  return TRANSFER_HOLD_REASONS.has(reason);
}

export function isLegacyReviewHoldReason(reason: string): boolean {
  return LEGACY_HOLD_REASONS.has(reason);
}

function hasUnlinkedLegacySourceEntries(
  item: Pick<ReviewHoldItem, "source_entries">,
): boolean {
  return item.source_entries.some((entry) => !entry.voided && !entry.worker_id);
}

export type ReviewHoldSituationKey =
  | "READY_TO_CONFIRM"
  | "REMINDED_WAITING_OFF"
  | "SINGLE_ACTIVE_SOURCE"
  | "MULTI_ACTIVE_SOURCES"
  | "LEGACY_PROFILE_MERGE";

export type ReviewHoldSituation = {
  key: ReviewHoldSituationKey;
  filterLabel: string;
  badgeLabel: string;
  badgeTone: "success" | "warning" | "danger" | "info" | "neutral";
  guidanceTitle: string;
  guidanceText: string;
  primaryActionLabel: string;
};

const REVIEW_HOLD_SITUATION_ORDER: readonly ReviewHoldSituationKey[] = [
  "READY_TO_CONFIRM",
  "REMINDED_WAITING_OFF",
  "SINGLE_ACTIVE_SOURCE",
  "MULTI_ACTIVE_SOURCES",
  "LEGACY_PROFILE_MERGE",
];

/** Collapse duplicate OPEN transfer holds for the same canonical worker into 1 single card when the sibling's target entry is already displayed inside the primary card's active sources. */
export function dedupeOpenWorkerTransferHolds(
  items: readonly ReviewHoldItem[],
): { items: ReviewHoldItem[]; mergedSiblingCountByHoldId: Map<string, number> } {
  const seenByWorker = new Map<string, ReviewHoldItem>();
  const mergedSiblingCountByHoldId = new Map<string, number>();
  const result: ReviewHoldItem[] = [];
  for (const item of items) {
    if (
      item.hold_status === "OPEN" &&
      isTransferReviewHoldReason(item.hold_reason) &&
      typeof item.worker_id === "string" &&
      item.worker_id.trim().length > 0
    ) {
      const key = item.worker_id.trim();
      const primary = seenByWorker.get(key);
      if (
        primary &&
        item.target_entry_id !== null &&
        item.target_entry_id !== primary.target_entry_id &&
        primary.source_entries.some((s) => s.entry_id === item.target_entry_id)
      ) {
        mergedSiblingCountByHoldId.set(
          primary.hold_id,
          (mergedSiblingCountByHoldId.get(primary.hold_id) ?? 0) + 1,
        );
        continue;
      }
      if (!primary) {
        seenByWorker.set(key, item);
      }
      result.push(item);
      continue;
    }
    result.push(item);
  }
  return { items: result, mergedSiblingCountByHoldId };
}

/** Filter displayed source entries: on transfer holds, hide already-OFF projects so operators only see active/relevant items. */
export function getDisplayedReviewHoldSources(
  item: Pick<ReviewHoldItem, "hold_reason" | "source_entries">,
): ReviewHoldSourceEntry[] {
  if (!isTransferReviewHoldReason(item.hold_reason)) {
    return item.source_entries;
  }
  const activeOnly = item.source_entries.filter(
    (entry) => !entry.voided && entry.latest_status?.trim().toUpperCase() === "ON",
  );
  if (item.hold_reason === "SOURCE_ENTRY_VOIDED") {
    return item.source_entries.filter(
      (entry) => entry.voided || entry.latest_status?.trim().toUpperCase() === "ON",
    );
  }
  return activeOnly;
}

export function isPendingReviewHoldSource(
  entry: Pick<ReviewHoldSourceEntry, "voided" | "latest_status" | "intake_confirmation_status">,
): boolean {
  return (
    !entry.voided &&
    entry.latest_status?.trim().toUpperCase() === "ON" &&
    entry.intake_confirmation_status === "PENDING"
  );
}

export function isConfirmedActiveReviewHoldSource(
  entry: Pick<ReviewHoldSourceEntry, "voided" | "latest_status" | "intake_confirmation_status">,
): boolean {
  return (
    !entry.voided &&
    entry.latest_status?.trim().toUpperCase() === "ON" &&
    entry.intake_confirmation_status !== "PENDING"
  );
}

function formatProjectActorLabel(
  projectName: string | null | undefined,
  actorName: string | null | undefined,
): string {
  const proj = projectName?.trim() || "dự án liên quan";
  const actor = actorName?.trim();
  return actor ? `${proj} (nhập bởi ${actor})` : proj;
}

function todayVnIsoDate(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Compute a valid default leave date when BoD directly offboards an old project from a transfer hold. */
export function computeDefaultTransferOffboardDate(
  hold: Pick<ReviewHoldItem, "target_first_work_date" | "source_entries">,
  source: Pick<ReviewHoldSourceEntry, "entry_id" | "first_work_date">,
  todayIso: string = todayVnIsoDate(),
): string {
  const sourceStart =
    typeof source.first_work_date === "string" && ISO_DATE_RE.test(source.first_work_date)
      ? source.first_work_date
      : null;
  const upperCandidates: string[] = [todayIso];
  if (
    typeof hold.target_first_work_date === "string" &&
    ISO_DATE_RE.test(hold.target_first_work_date) &&
    (!sourceStart || hold.target_first_work_date >= sourceStart)
  ) {
    upperCandidates.push(hold.target_first_work_date);
  }
  for (const other of hold.source_entries) {
    if (
      other.entry_id !== source.entry_id &&
      isPendingReviewHoldSource(other) &&
      typeof other.first_work_date === "string" &&
      ISO_DATE_RE.test(other.first_work_date) &&
      (!sourceStart || other.first_work_date >= sourceStart)
    ) {
      upperCandidates.push(other.first_work_date);
    }
  }
  upperCandidates.sort();
  let chosen = upperCandidates[0] ?? todayIso;
  if (sourceStart && chosen < sourceStart) {
    chosen = sourceStart;
  }
  return chosen;
}

export function getRemindedActiveSource(
  item: Pick<ReviewHoldItem, "target_transfer_source_entry_id" | "source_entries">,
): ReviewHoldSourceEntry | null {
  const linkedId = item.target_transfer_source_entry_id?.trim();
  if (!linkedId) return null;
  return (
    item.source_entries.find(
      (entry) => entry.entry_id === linkedId && isConfirmedActiveReviewHoldSource(entry),
    ) ?? null
  );
}

export function isInternalReminderNote(note: string | null | undefined): boolean {
  if (typeof note !== "string") return false;
  const trimmed = note.trim();
  return (
    trimmed.startsWith("[ASSIGN_SOURCE]") ||
    trimmed.startsWith("[AUTO_ASSIGNED_SOLE_ACTIVE_SOURCE]")
  );
}

export function classifyReviewHoldSituation(
  item: Pick<
    ReviewHoldItem,
    | "hold_reason"
    | "target_project_name"
    | "target_first_work_date"
    | "target_created_by_display_name"
    | "target_transfer_source_entry_id"
    | "active_cross_project_on_count"
    | "can_confirm_target_now"
    | "other_open_holds_for_worker_count"
    | "source_entries"
  > & { updated_at?: string | null },
): ReviewHoldSituation {
  if (isLegacyReviewHoldReason(item.hold_reason)) {
    return {
      key: "LEGACY_PROFILE_MERGE",
      filterLabel: "Hồ sơ cũ",
      badgeLabel: "Cần xác minh hồ sơ cũ",
      badgeTone: "info",
      guidanceTitle: "Việc cần làm — Hợp nhất hồ sơ cũ",
      guidanceText:
        "Kiểm tra họ tên, ngày sinh và SĐT giữa các đợt cùng CCCD, rồi bấm Xác minh & hợp nhất để gắn về 1 hồ sơ gốc NLD-.",
      primaryActionLabel: "Xác minh & hợp nhất",
    };
  }

  const targetProjLabel = formatProjectActorLabel(
    item.target_project_name,
    item.target_created_by_display_name,
  );
  const confirmedActiveSources = item.source_entries.filter(isConfirmedActiveReviewHoldSource);
  const pendingOtherSources = item.source_entries.filter(isPendingReviewHoldSource);
  const activeSources = [...confirmedActiveSources, ...pendingOtherSources];
  const remindedSource = getRemindedActiveSource(item);

  if (item.can_confirm_target_now) {
    const isSourceVoided = item.hold_reason === "SOURCE_ENTRY_VOIDED";
    return {
      key: "READY_TO_CONFIRM",
      filterLabel: "Sẵn sàng xác nhận",
      badgeLabel: "Sẵn sàng xác nhận",
      badgeTone: "success",
      guidanceTitle: "Việc cần làm — Đã đủ điều kiện xác nhận",
      guidanceText: isSourceVoided
        ? `Hồ sơ ở dự án cũ đã bị hủy và không còn dự án nào khác đang làm. Nếu NLĐ đang làm thực tế tại ${targetProjLabel}, bấm Xác nhận tiếp nhận ngay.`
        : `Toàn bộ dự án cũ trước đó đã báo nghỉ. Bấm Xác nhận tiếp nhận ngay để mở khóa đợt tại ${targetProjLabel}.`,
      primaryActionLabel: "Xác nhận tiếp nhận ngay",
    };
  }

  if (remindedSource && confirmedActiveSources.length === 1 && pendingOtherSources.length === 0) {
    const srcProj = remindedSource.project_name ?? remindedSource.project_id ?? "dự án cũ";
    const tgtProj = item.target_project_name?.trim() || "dự án mới";
    const updatedHint = item.updated_at ? ` (${formatVnDateTime(item.updated_at)})` : "";
    return {
      key: "REMINDED_WAITING_OFF",
      filterLabel: "Đã nhắc QLDA — chờ nghỉ",
      badgeLabel: "Đã nhắc QLDA — chờ nghỉ",
      badgeTone: "info",
      guidanceTitle: `Chuyển từ ${srcProj} → ${tgtProj}`,
      guidanceText: `Đã nhắc QLDA ${srcProj}${updatedHint} nhưng chưa báo nghỉ. BoD có thể Cho nghỉ ngay tại ${srcProj} hoặc Hủy đợt mới ${tgtProj}.`,
      primaryActionLabel: "Xử lý chuyển dự án",
    };
  }

  if (confirmedActiveSources.length === 0 && pendingOtherSources.length > 0) {
    const pendingNames = pendingOtherSources
      .map((entry) => entry.project_name ?? entry.project_id ?? "Dự án khác")
      .slice(0, 3)
      .join(", ");
    return {
      key: "MULTI_ACTIVE_SOURCES",
      filterLabel: "Chờ hủy đợt trùng",
      badgeLabel: `Còn ${pendingOtherSources.length} đợt chờ khác`,
      badgeTone: "warning",
      guidanceTitle: "Trùng nhiều đợt chờ xác nhận",
      guidanceText: `Đang trùng với đợt chờ khác (${pendingNames}). Hủy đợt NLĐ không đi làm để hệ thống tự xác nhận ${targetProjLabel}.`,
      primaryActionLabel: "Xử lý chuyển dự án",
    };
  }

  if (confirmedActiveSources.length === 1 && pendingOtherSources.length > 0) {
    const confirmedSrc = confirmedActiveSources[0];
    const srcProj = confirmedSrc.project_name ?? confirmedSrc.project_id ?? "dự án cũ";
    const tgtProj = item.target_project_name?.trim() || "dự án mới";
    const pendingNames = pendingOtherSources
      .map((entry) => entry.project_name ?? entry.project_id ?? "Dự án khác")
      .slice(0, 3)
      .join(", ");
    return {
      key: "MULTI_ACTIVE_SOURCES",
      filterLabel: "Nhiều hồ sơ song song",
      badgeLabel: remindedSource
        ? `Đã nhắc QLDA · ${pendingOtherSources.length} đợt chờ khác`
        : `1 đang làm · ${pendingOtherSources.length} đợt chờ khác`,
      badgeTone: "warning",
      guidanceTitle: `Đang làm ${srcProj} · có đợt chờ trùng (${pendingNames}) → ${tgtProj}`,
      guidanceText: `Cho nghỉ tại ${srcProj} và Hủy đợt chờ không đi làm để tự mở khóa dự án thực tế.`,
      primaryActionLabel: "Xử lý chuyển dự án",
    };
  }

  const activeCount = Math.max(item.active_cross_project_on_count, activeSources.length);
  if (activeCount <= 1 && confirmedActiveSources.length === 1) {
    const onlySource = confirmedActiveSources[0];
    const srcProj = onlySource.project_name ?? onlySource.project_id ?? "dự án cũ";
    const tgtProj = item.target_project_name?.trim() || "dự án mới";
    return {
      key: "SINGLE_ACTIVE_SOURCE",
      filterLabel: "Còn 1 DA đang làm",
      badgeLabel: "Còn 1 dự án cũ đang làm",
      badgeTone: "warning",
      guidanceTitle: `Chuyển từ ${srcProj} → ${tgtProj}`,
      guidanceText: `${srcProj} chưa báo nghỉ. BoD có thể Cho nghỉ ngay, gửi nhắc QLDA cũ, hoặc Hủy đợt mới ${tgtProj}.`,
      primaryActionLabel: "Xử lý chuyển dự án",
    };
  }

  const activeProjectNames = confirmedActiveSources
    .map((entry) => entry.project_name ?? entry.project_id ?? "Dự án khác")
    .slice(0, 3)
    .join(", ");
  const multiHoldHint =
    (item.other_open_holds_for_worker_count ?? 0) > 0
      ? ` NLĐ này còn ${item.other_open_holds_for_worker_count} phiếu đối chiếu khác đang mở — nên xử lý từ đợt cũ nhất đến mới nhất.`
      : "";
  return {
    key: "MULTI_ACTIVE_SOURCES",
    filterLabel: "Nhiều DA đang làm",
    badgeLabel: `Còn ${activeCount} dự án khác đang làm`,
    badgeTone: "warning",
    guidanceTitle: "Việc cần làm — Xác minh nhiều dự án đang làm",
    guidanceText: `NLĐ đang có ${activeCount} dự án khác đang hoạt động (${activeProjectNames || "nhiều dự án"}). Bấm Xử lý chuyển dự án để Cho nghỉ ngay (với dự án cũ đã nghỉ) hoặc Hủy đợt chờ (với đợt chờ trùng); khi không còn dự án nào chặn, đợt mới sẽ tự xác nhận.${multiHoldHint}`,
    primaryActionLabel: "Xử lý chuyển dự án",
  };
}

export function isAutoResolvedNote(note: string | null | undefined): boolean {
  return typeof note === "string" && note.trim().startsWith("[AUTO_");
}

function formatHoldReasonLabel(reason: string): string {
  if (reason === "LEGACY_IDENTITY_CONFLICT") {
    return "Hồ sơ cũ trùng CCCD — cần xác minh";
  }
  if (reason === "LEGACY_MISSING_DOB") {
    return "Hồ sơ cũ thiếu ngày sinh — cần xác minh";
  }
  return reviewHoldReasonUiLabel(reason);
}

const AUTO_MERGE_ACCOUNT_REASON_LABELS: Readonly<Record<string, string>> = Object.freeze({
  ACCOUNT_HAS_OTHER_PROFILE_VERIFIED_LINK:
    "Xung đột tài khoản Cổng NLĐ (đã có đợt xác minh thuộc hồ sơ NLĐ khác)",
  ACCOUNT_HAS_UNLINKED_VERIFIED_HISTORY:
    "Tài khoản Cổng NLĐ còn đợt đã xác minh chưa gắn vào hồ sơ này",
  ACCOUNT_OWNED_BY_OTHER_PROFILE:
    "Xung đột tài khoản Cổng NLĐ (tài khoản đã gắn hồ sơ NLĐ khác)",
  ACCOUNT_CCCD_MISMATCH: "Xung đột tài khoản Cổng NLĐ (CCCD không khớp)",
  MULTIPLE_WORKER_ACCOUNTS: "Xung đột tài khoản Cổng NLĐ (có nhiều tài khoản trùng khớp)",
  ACCOUNT_MAPPING_REVIEW_CONFLICT:
    "Xung đột tài khoản Cổng NLĐ (đang chờ đối chiếu tài khoản)",
});

const AUTO_MERGE_SKIP_REASON_LABELS: Readonly<Record<string, string>> = Object.freeze({
  MULTIPLE_EXISTING_PROFILES: "Có nhiều hơn 1 hồ sơ gốc trùng khớp",
  MISSING_DISPLAY_NAME: "Thiếu họ tên để tạo hồ sơ NLĐ",
  ALIAS_CONFLICT: "Mã đợt trùng với hồ sơ NLĐ khác",
  ENTRY_CCCD_MISMATCH: "CCCD trên đợt làm việc không khớp phiếu",
  NO_UNLINKED_ENTRIES: "Không còn đợt làm việc chưa gắn hồ sơ",
  INVALID_HOLD_CCCD: "CCCD trên phiếu không hợp lệ (không đủ 12 số)",
  INVALID_HOLD_REASON: "Loại phiếu không thuộc phạm vi hợp nhất tự động",
  ALREADY_RESOLVED_CONCURRENTLY: "Đã được xử lý đồng thời trước đó",
  CONCURRENT_CONFLICT: "Xung đột cập nhật đồng thời — cần kiểm tra lại",
});

export function autoMergeSkipReasonUiLabel(
  reason: string,
  acctReason?: string | null,
): string {
  const normalizedReason = reason.trim().toUpperCase();
  if (normalizedReason === "ACCOUNT_LINK_CONFLICT") {
    const normalizedAcct = acctReason?.trim().toUpperCase() ?? "";
    return (
      AUTO_MERGE_ACCOUNT_REASON_LABELS[normalizedAcct] ??
      "Xung đột liên kết tài khoản Cổng NLĐ"
    );
  }
  return AUTO_MERGE_SKIP_REASON_LABELS[normalizedReason] ?? "Cần xác minh thủ công";
}

function summarizeAutoMergeSkippedReasons(
  items: readonly AutoMergeSkippedItem[],
): Array<{ label: string; count: number }> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const label = autoMergeSkipReasonUiLabel(item.reason, item.acct_reason);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Array.from(counts.entries()).map(([label, count]) => ({ label, count }));
}

export function reviewHoldSourceBadge(
  entry: Pick<ReviewHoldSourceEntry, "latest_status" | "voided" | "intake_confirmation_status">,
): {
  label: string;
  tone: "danger" | "warning" | "success" | "neutral";
} {
  if (entry.voided) {
    return { label: "Đã hủy", tone: "danger" };
  }
  const normalized = entry.latest_status?.trim().toUpperCase();
  if (normalized === "ON" && entry.intake_confirmation_status === "PENDING") {
    return { label: "Chờ xác nhận", tone: "warning" };
  }
  if (normalized === "ON") {
    return { label: "Đang làm", tone: "success" };
  }
  if (normalized === "OFF") {
    return { label: "Đã nghỉ", tone: "neutral" };
  }
  if (normalized === "UNCONFIRMED" || normalized === "PENDING") {
    return { label: workStatusUiLabel(entry.latest_status), tone: "warning" };
  }
  return { label: workStatusUiLabel(entry.latest_status), tone: "neutral" };
}

export function formatReviewHoldSourcesSummary(
  item: Pick<
    ReviewHoldItem,
    | "hold_reason"
    | "source_entries"
    | "source_entry_ids"
    | "active_cross_project_on_count"
    | "active_source_on_count"
    | "off_source_count"
    | "unconfirmed_source_count"
  >,
): string {
  if (isTransferReviewHoldReason(item.hold_reason)) {
    const confirmedCount = item.source_entries.filter(isConfirmedActiveReviewHoldSource).length;
    const pendingCount = item.source_entries.filter(isPendingReviewHoldSource).length;
    const activeBlocking = item.active_cross_project_on_count;
    const voidedTransferCount = item.source_entries.filter((entry) => entry.voided).length;
    if (confirmedCount > 0 && pendingCount > 0) {
      return `${confirmedCount} dự án cũ đang làm · ${pendingCount} đợt chờ xác nhận khác`;
    }
    if (confirmedCount === 0 && pendingCount > 0) {
      return `${pendingCount} đợt chờ xác nhận khác (cần Hủy đợt chờ không đúng)`;
    }
    if (activeBlocking > 0) {
      return `Còn ${activeBlocking} dự án cũ đang làm`;
    }
    if (voidedTransferCount > 0) {
      return "Dự án cũ đã hủy · Không còn dự án nào đang làm";
    }
    return "Không còn dự án nào đang làm";
  }

  const total =
    item.source_entries.length > 0 ? item.source_entries.length : item.source_entry_ids.length;
  if (total === 0) {
    return "Không có đợt liên quan";
  }

  let onCount = item.active_source_on_count;
  let offCount = item.off_source_count;
  let unconfirmedCount = item.unconfirmed_source_count;
  let voidedCount = 0;

  if (item.source_entries.length > 0) {
    let derivedOn = 0;
    let derivedOff = 0;
    let derivedUnconfirmed = 0;
    for (const entry of item.source_entries) {
      if (entry.voided) {
        voidedCount += 1;
        continue;
      }
      const st = entry.latest_status?.trim().toUpperCase();
      if (st === "ON") derivedOn += 1;
      else if (st === "OFF") derivedOff += 1;
      else if (st === "UNCONFIRMED" || st === "PENDING") derivedUnconfirmed += 1;
    }
    onCount ??= derivedOn;
    offCount ??= derivedOff;
    unconfirmedCount ??= derivedUnconfirmed;
  }

  const parts = [`${total} đợt liên quan`];
  if (typeof onCount === "number" && onCount > 0) parts.push(`${onCount} đang làm`);
  if (typeof offCount === "number" && offCount > 0) parts.push(`${offCount} đã nghỉ`);
  if (typeof unconfirmedCount === "number" && unconfirmedCount > 0) {
    parts.push(`${unconfirmedCount} đang chờ việc`);
  }
  if (voidedCount > 0) parts.push(`${voidedCount} đã hủy`);

  return parts.join(" · ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function normalizeGenderOption(raw: string | null | undefined): "" | WorkerGender {
  const normalized = raw?.trim().toUpperCase();
  if (normalized === "MALE" || normalized === "FEMALE" || normalized === "OTHER") {
    return normalized;
  }
  return "";
}

function isRealIsoCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function toIsoDateOrEmpty(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (ISO_DATE_RE.test(trimmed)) {
    const [y, m, d] = trimmed.split("-").map(Number);
    return isRealIsoCalendarDate(y, m, d) ? trimmed : "";
  }
  const slashIso = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(trimmed);
  if (slashIso) {
    const y = Number(slashIso[1]);
    const m = Number(slashIso[2]);
    const d = Number(slashIso[3]);
    return isRealIsoCalendarDate(y, m, d)
      ? `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
      : "";
  }
  const vnDate = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed);
  if (vnDate) {
    const d = Number(vnDate[1]);
    const m = Number(vnDate[2]);
    const y = Number(vnDate[3]);
    return isRealIsoCalendarDate(y, m, d)
      ? `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
      : "";
  }
  return "";
}

function projectFieldCandidates(
  raw: unknown,
): Record<string, ReviewHoldFieldCandidate> | undefined | null {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) return null;
  const out: Record<string, ReviewHoldFieldCandidate> = {};
  for (const [key, item] of Object.entries(raw)) {
    if (
      !isRecord(item) ||
      (item.value !== null && typeof item.value !== "string") ||
      (item.last_modified_at !== null && typeof item.last_modified_at !== "string") ||
      typeof item.selected !== "boolean"
    ) {
      return null;
    }
    out[key] = {
      value: item.value,
      last_modified_at: item.last_modified_at,
      selected: item.selected,
    };
  }
  return out;
}

function projectProposedFields(
  raw: unknown,
): Record<string, string | null> | undefined | null {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) return null;
  const out: Record<string, string | null> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (val !== null && typeof val !== "string") return null;
    out[key] = val;
  }
  return out;
}

function projectFieldProvenance(
  raw: unknown,
): Record<string, ReviewHoldFieldProvenance> | undefined | null {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) return null;
  const out: Record<string, ReviewHoldFieldProvenance> = {};
  for (const [key, item] of Object.entries(raw)) {
    if (
      !isRecord(item) ||
      (item.value !== null && typeof item.value !== "string") ||
      (item.source_kind !== undefined && item.source_kind !== null && typeof item.source_kind !== "string") ||
      (item.source_entry_id !== undefined && item.source_entry_id !== null && typeof item.source_entry_id !== "string") ||
      (item.source_employee_code !== undefined && item.source_employee_code !== null && typeof item.source_employee_code !== "string") ||
      (item.chosen_at !== undefined && item.chosen_at !== null && typeof item.chosen_at !== "string") ||
      (item.first_work_date !== undefined && item.first_work_date !== null && typeof item.first_work_date !== "string") ||
      (item.entry_created_at !== undefined && item.entry_created_at !== null && typeof item.entry_created_at !== "string")
    ) {
      return null;
    }
    out[key] = {
      value: item.value,
      ...(item.source_kind !== undefined ? { source_kind: item.source_kind } : {}),
      ...(item.source_entry_id !== undefined ? { source_entry_id: item.source_entry_id } : {}),
      ...(item.source_employee_code !== undefined
        ? { source_employee_code: item.source_employee_code }
        : {}),
      ...(item.chosen_at !== undefined ? { chosen_at: item.chosen_at } : {}),
      ...(item.first_work_date !== undefined ? { first_work_date: item.first_work_date } : {}),
      ...(item.entry_created_at !== undefined ? { entry_created_at: item.entry_created_at } : {}),
    };
  }
  return out;
}

function projectReviewHoldSourceEntries(raw: unknown): ReviewHoldSourceEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ReviewHoldSourceEntry[] = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      typeof item.entry_id !== "string" ||
      typeof item.voided !== "boolean" ||
      (item.would_create_cycle !== undefined && typeof item.would_create_cycle !== "boolean")
    ) {
      return null;
    }
    const fieldCandidates = projectFieldCandidates(item.field_candidates);
    if (fieldCandidates === null) {
      return null;
    }
    out.push({
      entry_id: item.entry_id,
      ...(item.entry_version !== undefined
        ? {
            entry_version:
              typeof item.entry_version === "number" &&
              Number.isSafeInteger(item.entry_version) &&
              item.entry_version >= 1
                ? item.entry_version
                : null,
          }
        : {}),
      ...(item.submission_id !== undefined
        ? {
            submission_id: typeof item.submission_id === "string" ? item.submission_id : null,
          }
        : {}),
      employee_code: typeof item.employee_code === "string" ? item.employee_code : null,
      project_id: typeof item.project_id === "string" ? item.project_id : null,
      project_name: typeof item.project_name === "string" ? item.project_name : null,
      first_work_date: typeof item.first_work_date === "string" ? item.first_work_date : null,
      ...(item.leave_date !== undefined
        ? { leave_date: typeof item.leave_date === "string" ? item.leave_date : null }
        : {}),
      ...(item.intake_confirmation_status !== undefined
        ? {
            intake_confirmation_status:
              item.intake_confirmation_status === "PENDING" ||
              item.intake_confirmation_status === "CONFIRMED"
                ? item.intake_confirmation_status
                : null,
          }
        : {}),
      ...(item.created_by_display_name !== undefined
        ? {
            created_by_display_name:
              typeof item.created_by_display_name === "string"
                ? item.created_by_display_name
                : null,
          }
        : {}),
      ...(item.recruiter_display_name !== undefined
        ? {
            recruiter_display_name:
              typeof item.recruiter_display_name === "string"
                ? item.recruiter_display_name
                : null,
          }
        : {}),
      ...(item.created_at !== undefined
        ? { created_at: typeof item.created_at === "string" ? item.created_at : null }
        : {}),
      latest_status: typeof item.latest_status === "string" ? item.latest_status : null,
      voided: item.voided,
      ...(item.would_create_cycle !== undefined
        ? { would_create_cycle: item.would_create_cycle }
        : {}),
      ...(item.display_name !== undefined
        ? { display_name: typeof item.display_name === "string" ? item.display_name : null }
        : {}),
      ...(item.date_of_birth !== undefined
        ? { date_of_birth: typeof item.date_of_birth === "string" ? item.date_of_birth : null }
        : {}),
      ...(item.gender !== undefined
        ? { gender: typeof item.gender === "string" ? item.gender : null }
        : {}),
      ...(item.phone !== undefined
        ? { phone: typeof item.phone === "string" ? item.phone : null }
        : {}),
      ...(item.address !== undefined
        ? { address: typeof item.address === "string" ? item.address : null }
        : {}),
      ...(item.national_id_issued_at !== undefined
        ? {
            national_id_issued_at:
              typeof item.national_id_issued_at === "string" ? item.national_id_issued_at : null,
          }
        : {}),
      ...(item.national_id_issued_place !== undefined
        ? {
            national_id_issued_place:
              typeof item.national_id_issued_place === "string"
                ? item.national_id_issued_place
                : null,
          }
        : {}),
      ...(item.worker_id !== undefined
        ? { worker_id: typeof item.worker_id === "string" ? item.worker_id : null }
        : {}),
      ...(fieldCandidates !== undefined ? { field_candidates: fieldCandidates } : {}),
    });
  }
  return out;
}

export function isReviewHoldResolutionPairValid(
  resolution: ReviewHoldResolution,
  confirmTargetEntry: boolean,
): boolean {
  if (resolution === "ASSIGN_SOURCE" || resolution === "RECONCILE_MERGE") {
    return confirmTargetEntry === false;
  }
  if (resolution === "CONFIRMED_TARGET") return confirmTargetEntry === true;
  if (resolution === "KEPT_PENDING" || resolution === "DISMISSED") {
    return confirmTargetEntry === false;
  }
  return typeof confirmTargetEntry === "boolean";
}

export function normalizeReviewHoldResolutionPair(
  resolution: ReviewHoldResolution,
  confirmTargetEntry: boolean,
  hasTargetEntry: boolean,
): { resolution: ReviewHoldResolution; confirm_target_entry: boolean } {
  if (resolution === "ASSIGN_SOURCE" || resolution === "RECONCILE_MERGE") {
    return { resolution, confirm_target_entry: false };
  }
  if (resolution === "CONFIRMED_TARGET") {
    return { resolution, confirm_target_entry: true };
  }
  if (resolution === "KEPT_PENDING" || resolution === "DISMISSED") {
    return { resolution, confirm_target_entry: false };
  }
  return {
    resolution,
    confirm_target_entry: hasTargetEntry ? Boolean(confirmTargetEntry) : false,
  };
}

export function defaultReviewHoldResolution(
  item: Pick<
    ReviewHoldItem,
    "hold_reason" | "target_entry_id" | "can_confirm_target_now" | "source_entries"
  >,
): { resolution: ReviewHoldResolution; confirmTargetEntry: boolean; sourceEntryId: string } {
  if (isLegacyReviewHoldReason(item.hold_reason)) {
    return {
      resolution: hasUnlinkedLegacySourceEntries(item) ? "RECONCILE_MERGE" : "RESOLVED",
      confirmTargetEntry: false,
      sourceEntryId: "",
    };
  }
  if (isTransferReviewHoldReason(item.hold_reason) && item.target_entry_id !== null) {
    const firstConfirmedActiveAssignable = item.source_entries.find(
      (entry) =>
        !entry.voided &&
        !entry.would_create_cycle &&
        entry.intake_confirmation_status !== "PENDING" &&
        entry.latest_status?.trim().toUpperCase() === "ON",
    );
    const hasAnyActiveOn = item.source_entries.some(
      (entry) => !entry.voided && entry.latest_status?.trim().toUpperCase() === "ON",
    );
    const firstNonPendingOffAssignable = !hasAnyActiveOn
      ? item.source_entries.find(
          (entry) =>
            !entry.voided &&
            !entry.would_create_cycle &&
            entry.intake_confirmation_status !== "PENDING",
        )
      : undefined;
    const firstAssignable = firstConfirmedActiveAssignable ?? firstNonPendingOffAssignable;
    if (item.can_confirm_target_now) {
      return {
        resolution: "CONFIRMED_TARGET",
        confirmTargetEntry: true,
        sourceEntryId: firstAssignable?.entry_id ?? "",
      };
    }
    if (firstAssignable) {
      return {
        resolution: "ASSIGN_SOURCE",
        confirmTargetEntry: false,
        sourceEntryId: firstAssignable.entry_id,
      };
    }
    return {
      resolution: "KEPT_PENDING",
      confirmTargetEntry: false,
      sourceEntryId: "",
    };
  }
  if (item.source_entries.some((entry) => !entry.voided && !entry.worker_id)) {
    return { resolution: "KEPT_PENDING", confirmTargetEntry: false, sourceEntryId: "" };
  }
  return { resolution: "RESOLVED", confirmTargetEntry: false, sourceEntryId: "" };
}

const LEGACY_MERGE_FIELDS = [
  "display_name",
  "date_of_birth",
  "gender",
  "phone",
  "address",
  "national_id_issued_at",
  "national_id_issued_place",
] as const;

type LegacyMergeFieldKey = (typeof LEGACY_MERGE_FIELDS)[number];

function normalizeLegacyMergeFieldValue(
  field: LegacyMergeFieldKey,
  raw: string | null | undefined,
): string {
  if (typeof raw !== "string") return "";
  if (field === "date_of_birth" || field === "national_id_issued_at") {
    return toIsoDateOrEmpty(raw);
  }
  if (field === "gender") {
    return normalizeGenderOption(raw);
  }
  if (field === "display_name") {
    return raw.normalize("NFC").trim().replace(/\s+/g, " ");
  }
  return raw.trim();
}

function compareTimestampDesc(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  const aMs = typeof a === "string" && a.trim() !== "" ? Date.parse(a) : Number.NaN;
  const bMs = typeof b === "string" && b.trim() !== "" ? Date.parse(b) : Number.NaN;
  const aValid = Number.isFinite(aMs);
  const bValid = Number.isFinite(bMs);
  if (aValid && bValid) return bMs - aMs;
  if (aValid) return -1;
  if (bValid) return 1;
  return 0;
}

function compareTextDesc(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  const aVal = typeof a === "string" && a.trim() !== "" ? a.trim() : null;
  const bVal = typeof b === "string" && b.trim() !== "" ? b.trim() : null;
  if (aVal !== null && bVal !== null) {
    return aVal > bVal ? -1 : aVal < bVal ? 1 : 0;
  }
  if (aVal !== null) return -1;
  if (bVal !== null) return 1;
  return 0;
}

export function computeLegacyMergeFieldProposals(
  item: Pick<
    ReviewHoldItem,
    "source_entries" | "proposed_fields" | "proposed_field_provenance"
  >,
  selectedIds: readonly string[],
): {
  fields: LegacyMergeFormState;
  provenance: Partial<Record<LegacyMergeFieldKey, ReviewHoldFieldProvenance | null>>;
} {
  const selectedSet = new Set(selectedIds);
  const activeUnlinked = item.source_entries.filter(
    (entry) => !entry.voided && !entry.worker_id,
  );
  const selectedEntries = activeUnlinked.filter((entry) =>
    selectedSet.has(entry.entry_id),
  );
  const isFullSelection =
    activeUnlinked.length > 0 &&
    selectedEntries.length === activeUnlinked.length;

  const fields: LegacyMergeFormState = { ...EMPTY_LEGACY_MERGE_FORM };
  const provenance: Partial<Record<LegacyMergeFieldKey, ReviewHoldFieldProvenance | null>> = {};

  for (const field of LEGACY_MERGE_FIELDS) {
    type Candidate = {
      entry: ReviewHoldSourceEntry;
      value: string;
      chosenAt: string | null;
    };
    const candidates: Candidate[] = [];
    for (const entry of selectedEntries) {
      const cand = entry.field_candidates?.[field];
      const rawValue = cand !== undefined ? cand.value : entry[field];
      const normalized = normalizeLegacyMergeFieldValue(field, rawValue);
      if (normalized === "") continue;
      candidates.push({
        entry,
        value: normalized,
        chosenAt: cand?.last_modified_at ?? entry.created_at ?? null,
      });
    }

    if (candidates.length > 0) {
      candidates.sort((left, right) => {
        const byChosen = compareTimestampDesc(left.chosenAt, right.chosenAt);
        if (byChosen !== 0) return byChosen;
        const byFirstWork = compareTextDesc(
          left.entry.first_work_date,
          right.entry.first_work_date,
        );
        if (byFirstWork !== 0) return byFirstWork;
        const byCreated = compareTimestampDesc(
          left.entry.created_at ?? null,
          right.entry.created_at ?? null,
        );
        if (byCreated !== 0) return byCreated;
        return compareTextDesc(left.entry.entry_id, right.entry.entry_id);
      });
      const winner = candidates[0];
      if (field === "gender") {
        fields.gender = normalizeGenderOption(winner.value);
      } else {
        fields[field] = winner.value;
      }
      provenance[field] = {
        source_entry_id: winner.entry.entry_id,
        source_employee_code: winner.entry.employee_code,
        chosen_at: winner.chosenAt,
        first_work_date: winner.entry.first_work_date,
        entry_created_at: winner.entry.created_at ?? null,
        value: winner.value,
      };
    } else if (isFullSelection && item.proposed_fields) {
      const serverNormalized = normalizeLegacyMergeFieldValue(
        field,
        item.proposed_fields[field],
      );
      if (serverNormalized !== "") {
        if (field === "gender") {
          fields.gender = normalizeGenderOption(serverNormalized);
        } else {
          fields[field] = serverNormalized;
        }
        provenance[field] = item.proposed_field_provenance?.[field] ?? null;
      } else {
        provenance[field] = null;
      }
    } else {
      provenance[field] = null;
    }
  }

  return { fields, provenance };
}

function formatProposalSourceHint(
  prov: ReviewHoldFieldProvenance | null | undefined,
): string | null {
  if (!prov) return null;
  const code =
    prov.source_employee_code?.trim() ||
    (prov.source_entry_id ? prov.source_entry_id.slice(0, 8) : "");
  const rawDate =
    prov.first_work_date ??
    (typeof prov.chosen_at === "string" ? prov.chosen_at.slice(0, 10) : null);
  const dateText = rawDate ? formatVnDate(rawDate, "") : "";
  if (!code && !dateText) return null;
  return code && dateText ? `Nguồn: ${code} · ${dateText}` : `Nguồn: ${code || dateText}`;
}

export function projectReviewHoldsListPage(payload: unknown): ReviewHoldsListPage | null {
  if (!isRecord(payload) || payload.ok !== true || !Array.isArray(payload.items)) {
    return null;
  }
  if (payload.total_count !== undefined && !isNonNegativeSafeInt(payload.total_count)) {
    return null;
  }
  if (
    payload.limit !== undefined &&
    (typeof payload.limit !== "number" || !Number.isSafeInteger(payload.limit) || payload.limit < 1)
  ) {
    return null;
  }
  if (payload.offset !== undefined && !isNonNegativeSafeInt(payload.offset)) {
    return null;
  }

  const items: ReviewHoldItem[] = [];
  for (const raw of payload.items) {
    if (!isRecord(raw)) return null;
    const sourceEntries = projectReviewHoldSourceEntries(raw.source_entries);
    const proposedFields = projectProposedFields(raw.proposed_fields);
    const proposedFieldProvenance = projectFieldProvenance(raw.proposed_field_provenance);
    if (
      typeof raw.hold_id !== "string" ||
      (raw.hold_status !== "OPEN" && raw.hold_status !== "RESOLVED") ||
      typeof raw.hold_reason !== "string" ||
      !isStringArray(raw.source_entry_ids) ||
      sourceEntries === null ||
      proposedFields === null ||
      proposedFieldProvenance === null ||
      !isNonNegativeSafeInt(raw.active_cross_project_on_count) ||
      (raw.active_source_on_count !== undefined &&
        !isNonNegativeSafeInt(raw.active_source_on_count)) ||
      (raw.off_source_count !== undefined && !isNonNegativeSafeInt(raw.off_source_count)) ||
      (raw.unconfirmed_source_count !== undefined &&
        !isNonNegativeSafeInt(raw.unconfirmed_source_count)) ||
      typeof raw.can_confirm_target_now !== "boolean" ||
      !isStringArray(raw.source_reconciliation_ids) ||
      typeof raw.created_at !== "string" ||
      typeof raw.updated_at !== "string"
    ) {
      return null;
    }
    const targetStatus =
      raw.target_intake_confirmation_status === "PENDING" ||
      raw.target_intake_confirmation_status === "CONFIRMED"
        ? raw.target_intake_confirmation_status
        : null;
    items.push({
      hold_id: raw.hold_id,
      hold_status: raw.hold_status,
      hold_reason: raw.hold_reason,
      national_id: typeof raw.national_id === "string" ? raw.national_id : null,
      national_id_masked:
        typeof raw.national_id_masked === "string" ? raw.national_id_masked : null,
      cccd_ref: typeof raw.cccd_ref === "string" ? raw.cccd_ref : null,
      worker_id: typeof raw.worker_id === "string" ? raw.worker_id : null,
      worker_code: typeof raw.worker_code === "string" ? raw.worker_code : null,
      worker_display_name:
        typeof raw.worker_display_name === "string" ? raw.worker_display_name : null,
      ...(raw.existing_canonical_worker_id !== undefined
        ? {
            existing_canonical_worker_id:
              typeof raw.existing_canonical_worker_id === "string"
                ? raw.existing_canonical_worker_id
                : null,
          }
        : {}),
      ...(raw.existing_canonical_worker_code !== undefined
        ? {
            existing_canonical_worker_code:
              typeof raw.existing_canonical_worker_code === "string"
                ? raw.existing_canonical_worker_code
                : null,
          }
        : {}),
      target_entry_id: typeof raw.target_entry_id === "string" ? raw.target_entry_id : null,
      ...(raw.target_submission_id !== undefined
        ? {
            target_submission_id:
              typeof raw.target_submission_id === "string" ? raw.target_submission_id : null,
          }
        : {}),
      target_employee_code:
        typeof raw.target_employee_code === "string" ? raw.target_employee_code : null,
      target_project_id: typeof raw.target_project_id === "string" ? raw.target_project_id : null,
      target_project_name:
        typeof raw.target_project_name === "string" ? raw.target_project_name : null,
      ...(raw.target_first_work_date !== undefined
        ? {
            target_first_work_date:
              typeof raw.target_first_work_date === "string"
                ? raw.target_first_work_date
                : null,
          }
        : {}),
      ...(raw.target_created_by_display_name !== undefined
        ? {
            target_created_by_display_name:
              typeof raw.target_created_by_display_name === "string"
                ? raw.target_created_by_display_name
                : null,
          }
        : {}),
      ...(raw.target_recruiter_display_name !== undefined
        ? {
            target_recruiter_display_name:
              typeof raw.target_recruiter_display_name === "string"
                ? raw.target_recruiter_display_name
                : null,
          }
        : {}),
      target_intake_confirmation_status: targetStatus,
      ...(raw.target_transfer_source_entry_id !== undefined
        ? {
            target_transfer_source_entry_id:
              typeof raw.target_transfer_source_entry_id === "string"
                ? raw.target_transfer_source_entry_id
                : null,
          }
        : {}),
      ...(typeof raw.other_open_holds_for_worker_count === "number" &&
      Number.isSafeInteger(raw.other_open_holds_for_worker_count) &&
      raw.other_open_holds_for_worker_count >= 0
        ? { other_open_holds_for_worker_count: raw.other_open_holds_for_worker_count }
        : {}),
      source_entry_ids: [...raw.source_entry_ids],
      source_entries: sourceEntries,
      ...(proposedFields !== undefined ? { proposed_fields: proposedFields } : {}),
      ...(proposedFieldProvenance !== undefined
        ? { proposed_field_provenance: proposedFieldProvenance }
        : {}),
      active_cross_project_on_count: raw.active_cross_project_on_count,
      ...(raw.active_source_on_count !== undefined
        ? { active_source_on_count: raw.active_source_on_count }
        : {}),
      ...(raw.off_source_count !== undefined ? { off_source_count: raw.off_source_count } : {}),
      ...(raw.unconfirmed_source_count !== undefined
        ? { unconfirmed_source_count: raw.unconfirmed_source_count }
        : {}),
      can_confirm_target_now: raw.can_confirm_target_now,
      source_reconciliation_ids: [...raw.source_reconciliation_ids],
      resolved_worker_id:
        typeof raw.resolved_worker_id === "string" ? raw.resolved_worker_id : null,
      resolved_by_user_id:
        typeof raw.resolved_by_user_id === "string" ? raw.resolved_by_user_id : null,
      resolved_by_display_name:
        typeof raw.resolved_by_display_name === "string" ? raw.resolved_by_display_name : null,
      resolved_at: typeof raw.resolved_at === "string" ? raw.resolved_at : null,
      resolution_note: typeof raw.resolution_note === "string" ? raw.resolution_note : null,
      created_at: raw.created_at,
      updated_at: raw.updated_at,
    });
  }

  return {
    total_count: payload.total_count ?? items.length,
    limit: payload.limit ?? REVIEW_HOLDS_PAGE_SIZE,
    offset: payload.offset ?? 0,
    items,
  };
}

export function projectReviewHoldsListResponse(payload: unknown): ReviewHoldItem[] | null {
  return projectReviewHoldsListPage(payload)?.items ?? null;
}

export function projectAutoMergeResponse(payload: unknown): AutoMergeResult | null {
  if (
    !isRecord(payload) ||
    payload.ok !== true ||
    typeof payload.dry_run !== "boolean" ||
    !isNonNegativeSafeInt(payload.total_open_legacy_holds) ||
    !isNonNegativeSafeInt(payload.transfer_holds_untouched_count) ||
    !isNonNegativeSafeInt(payload.eligible_count) ||
    !isNonNegativeSafeInt(payload.needs_manual_count) ||
    !isNonNegativeSafeInt(payload.merged_count) ||
    !isNonNegativeSafeInt(payload.created_profiles_count) ||
    !isNonNegativeSafeInt(payload.reused_profiles_count) ||
    !isNonNegativeSafeInt(payload.attached_entries_count) ||
    !isNonNegativeSafeInt(payload.account_links_created_count) ||
    !isNonNegativeSafeInt(payload.skipped_count) ||
    !isNonNegativeSafeInt(payload.remaining_open_holds_count) ||
    !isRecord(payload.remaining_by_reason) ||
    !Array.isArray(payload.skipped_items)
  ) {
    return null;
  }

  const remainingByReason: Record<string, number> = {};
  for (const [key, val] of Object.entries(payload.remaining_by_reason)) {
    if (!isNonNegativeSafeInt(val)) return null;
    remainingByReason[key] = val;
  }

  const skippedItems: AutoMergeSkippedItem[] = [];
  for (const item of payload.skipped_items) {
    if (
      !isRecord(item) ||
      typeof item.hold_id !== "string" ||
      typeof item.hold_reason !== "string" ||
      typeof item.reason !== "string" ||
      (item.cccd_masked !== undefined &&
        item.cccd_masked !== null &&
        typeof item.cccd_masked !== "string") ||
      (item.cccd_ref !== undefined && item.cccd_ref !== null && typeof item.cccd_ref !== "string") ||
      (item.acct_reason !== undefined &&
        item.acct_reason !== null &&
        typeof item.acct_reason !== "string")
    ) {
      return null;
    }
    skippedItems.push({
      hold_id: item.hold_id,
      hold_reason: item.hold_reason,
      cccd_masked: item.cccd_masked ?? null,
      cccd_ref: item.cccd_ref ?? null,
      reason: item.reason,
      acct_reason: item.acct_reason ?? null,
    });
  }

  return {
    ok: true,
    dry_run: payload.dry_run,
    total_open_legacy_holds: payload.total_open_legacy_holds,
    transfer_holds_untouched_count: payload.transfer_holds_untouched_count,
    eligible_count: payload.eligible_count,
    needs_manual_count: payload.needs_manual_count,
    merged_count: payload.merged_count,
    created_profiles_count: payload.created_profiles_count,
    reused_profiles_count: payload.reused_profiles_count,
    attached_entries_count: payload.attached_entries_count,
    account_links_created_count: payload.account_links_created_count,
    skipped_count: payload.skipped_count,
    remaining_open_holds_count: payload.remaining_open_holds_count,
    remaining_by_reason: remainingByReason,
    skipped_items: skippedItems,
  };
}

export function reviewHoldResolveErrorMessage(status: number, code?: string | null): string {
  if (code === "REVIEW_HOLD_ACCOUNT_CONFLICT") {
    return "Không thể đóng phiếu đối chiếu vì tài khoản Cổng NLĐ đang có đợt làm việc đã xác minh thuộc hồ sơ NLĐ khác.";
  }
  if (code === "REVIEW_HOLD_SOURCE_CYCLE") {
    return "Không thể gắn đợt nguồn này vì sẽ tạo vòng phụ thuộc giữa các đợt chuyển dự án.";
  }
  if (code === "REVIEW_HOLD_LEGACY_UNRESOLVED") {
    return "Không thể đóng phiếu khi vẫn còn đợt làm việc chưa gắn hồ sơ gốc (NLD-).";
  }
  if (code === "REVIEW_HOLD_SOURCE_STILL_ACTIVE") {
    return "Chưa thể xác nhận vì NLĐ vẫn đang làm ở dự án cũ. Hãy chọn dự án cũ để nhắc quản lý dự án cho nghỉ trước.";
  }
  if (code === "REVIEW_HOLD_TRANSFER_UNRESOLVED") {
    return "Hồ sơ tại dự án mới vẫn đang chờ xác nhận — hãy chọn dự án cũ để nhắc QLDA báo nghỉ hoặc tạm giữ lại theo dõi.";
  }
  if (code === "WORKER_IDENTITY_DUPLICATE_CCCD") {
    return "Số CCCD này đã có hồ sơ gốc trên hệ thống. Vui lòng chọn chế độ “Gắn vào hồ sơ gốc đã có”.";
  }
  if (code === "REVIEW_HOLD_ENTRY_ALREADY_LINKED") {
    return "Một hoặc nhiều đợt làm việc đã chọn đã được gắn vào hồ sơ gốc khác. Vui lòng kiểm tra lại.";
  }
  if (code === "WORKER_PROFILE_NOT_FOUND") {
    return "Không tìm thấy hồ sơ gốc đã chọn. Vui lòng kiểm tra lại mã hồ sơ.";
  }
  if (code === "WORKER_REVIEW_HOLD_LEGACY_MERGE_REQUIRED") {
    return "Hồ sơ cũ cần xử lý bằng luồng Xác minh & gắn hồ sơ gốc.";
  }
  if (code === "WORKER_REVIEW_HOLD_SOURCE_INVALID" || code === "REVIEW_HOLD_SOURCE_INVALID") {
    return "Dự án cũ đã chọn không hợp lệ hoặc đã bị hủy. Vui lòng chọn dự án khác.";
  }
  if (
    code === "REVIEW_HOLD_ALREADY_RESOLVED" ||
    code === "WORKER_REVIEW_HOLD_ALREADY_RESOLVED" ||
    status === 409
  ) {
    return "Hồ sơ đối chiếu này đã được xử lý trước đó. Đang tải lại danh sách.";
  }
  if (code === "WORKER_REVIEW_HOLD_ACCESS_DENIED" || status === 403) {
    return "Bạn không có quyền xử lý hồ sơ đối chiếu này.";
  }
  if (code === "WORKER_REVIEW_HOLD_NOT_FOUND" || status === 404) {
    return "Không tìm thấy hồ sơ đối chiếu cần xử lý.";
  }
  if (code === "WORKER_REVIEW_HOLD_PAYLOAD_INVALID" || status === 400) {
    return "Thông tin xác minh hoặc ghi chú chưa hợp lệ. Vui lòng kiểm tra lại.";
  }
  if (status === 401) {
    return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  }
  return "Không thể xử lý hồ sơ đối chiếu lúc này. Vui lòng thử lại.";
}

const inputClass =
  "min-h-10 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60";

export type WorkerReviewHoldsPanelProps = {
  defaultExpanded?: boolean;
  embeddedInTab?: boolean;
  onResolved?: () => void;
  onOpenCountChange?: (openCount: number) => void;
  onAccessDenied?: () => void;
};

export function WorkerReviewHoldsPanel({
  defaultExpanded = false,
  embeddedInTab = false,
  onResolved,
  onOpenCountChange,
  onAccessDenied,
}: WorkerReviewHoldsPanelProps) {
  const notify = useNotify();
  const statusFilterId = useId();
  const resolutionSelectId = useId();
  const sourceSelectId = useId();
  const noteId = useId();
  const autoMergeNoteId = useId();
  const existingWorkerIdInputId = useId();
  const openerRef = useRef<HTMLElement | null>(null);
  const autoMergeOpenerRef = useRef<HTMLElement | null>(null);
  const loadSeqRef = useRef(0);
  const autoMergePreviewSeqRef = useRef(0);
  const onOpenCountChangeRef = useRef(onOpenCountChange);
  const onAccessDeniedRef = useRef(onAccessDenied);
  useEffect(() => {
    onOpenCountChangeRef.current = onOpenCountChange;
    onAccessDeniedRef.current = onAccessDenied;
  });

  const [accessState, setAccessState] = useState<"checking" | "allowed" | "hidden">("checking");
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const expanded = embeddedInTab ? true : (userExpanded ?? defaultExpanded);
  const [statusFilter, setStatusFilter] = useState<ReviewHoldStatusFilter>("OPEN");
  const [situationFilter, setSituationFilter] = useState<"ALL" | ReviewHoldSituationKey>("ALL");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<ReviewHoldItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [offset, setOffset] = useState(0);
  const [pageLimit, setPageLimit] = useState(REVIEW_HOLDS_PAGE_SIZE);
  const [lastSuccessMessage, setLastSuccessMessage] = useState<string | null>(null);

  const [activeHold, setActiveHold] = useState<ReviewHoldItem | null>(null);
  const [resolution, setResolution] = useState<ReviewHoldResolution>("RESOLVED");
  const [confirmTargetEntry, setConfirmTargetEntry] = useState(false);
  const [selectedSourceEntryId, setSelectedSourceEntryId] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Direct BoD / Admin inline actions inside Transfer Hold dialog (offboard old project / cancel duplicate pending)
  const [inlineOffboardSource, setInlineOffboardSource] = useState<ReviewHoldSourceEntry | null>(
    null,
  );
  const [inlineOffboardDate, setInlineOffboardDate] = useState("");
  const [inlineOffboardReason, setInlineOffboardReason] = useState("");
  const [inlineCancelPendingSource, setInlineCancelPendingSource] =
    useState<ReviewHoldSourceEntry | null>(null);
  const [inlineCancelPendingReason, setInlineCancelPendingReason] = useState("");
  const [inlineActionBusy, setInlineActionBusy] = useState(false);
  const [inlineActionError, setInlineActionError] = useState<string | null>(null);

  // Legacy Merge (RECONCILE_MERGE) state
  const [selectedMergeEntryIds, setSelectedMergeEntryIds] = useState<string[]>([]);
  const [profileMode, setProfileMode] = useState<ReviewHoldProfileMode>("CREATE_NEW");
  const [existingWorkerId, setExistingWorkerId] = useState("");
  const [existingWorkerLabel, setExistingWorkerLabel] = useState<string | null>(null);
  const [existingSearchQuery, setExistingSearchQuery] = useState("");
  const [existingSearchBusy, setExistingSearchBusy] = useState(false);
  const [existingSearchResults, setExistingSearchResults] = useState<WorkerSearchItem[] | null>(
    null,
  );
  const [existingSearchError, setExistingSearchError] = useState<string | null>(null);
  const [mergeForm, setMergeForm] = useState<LegacyMergeFormState>(EMPTY_LEGACY_MERGE_FORM);
  const [dirtyMergeFields, setDirtyMergeFields] = useState<ReadonlySet<LegacyMergeFieldKey>>(
    () => new Set(),
  );

  // Batch Auto-Merge dialog & result state
  const [autoMergeOpen, setAutoMergeOpen] = useState(false);
  const [autoMergePreviewLoading, setAutoMergePreviewLoading] = useState(false);
  const [autoMergePreviewError, setAutoMergePreviewError] = useState<string | null>(null);
  const [autoMergePreview, setAutoMergePreview] = useState<AutoMergeResult | null>(null);
  const [autoMergeNote, setAutoMergeNote] = useState("");
  const [autoMergeSubmitting, setAutoMergeSubmitting] = useState(false);
  const [autoMergeSubmitError, setAutoMergeSubmitError] = useState<string | null>(null);
  const [autoMergeResult, setAutoMergeResult] = useState<AutoMergeResult | null>(null);

  const loadHolds = useCallback(
    async (
      filter: ReviewHoldStatusFilter,
      requestedOffset: number,
    ): Promise<ReviewHoldsListPage | null> => {
      const seq = ++loadSeqRef.current;
      let nextOffset = Math.max(0, requestedOffset);
      setLoading(true);
      setError(null);
      try {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const response = await fetch(
            `${REVIEW_HOLDS_ENDPOINT}?status=${encodeURIComponent(filter)}&limit=${REVIEW_HOLDS_PAGE_SIZE}&offset=${nextOffset}`,
            {
              cache: "no-store",
              credentials: "same-origin",
              headers: { accept: "application/json" },
            },
          );
          if (seq !== loadSeqRef.current) return null;
          if (response.status === 401 || response.status === 403 || response.status === 404) {
            setAccessState("hidden");
            setItems([]);
            setTotalCount(0);
            setOffset(0);
            onAccessDeniedRef.current?.();
            return null;
          }
          const payload = (await response.json().catch(() => null)) as unknown;
          if (seq !== loadSeqRef.current) return null;
          if (response.status !== 200) {
            setAccessState("allowed");
            setError("Không tải được danh sách hồ sơ cần đối chiếu.");
            return null;
          }
          const projected = projectReviewHoldsListPage(payload);
          if (!projected) {
            setAccessState("allowed");
            setError("Dữ liệu đối chiếu trả về không đúng định dạng.");
            return null;
          }
          if (
            attempt === 0 &&
            projected.items.length === 0 &&
            projected.total_count > 0 &&
            nextOffset > 0
          ) {
            const clampedOffset = Math.max(
              0,
              Math.floor((projected.total_count - 1) / projected.limit) * projected.limit,
            );
            if (clampedOffset !== nextOffset) {
              nextOffset = clampedOffset;
              continue;
            }
          }
          setAccessState("allowed");
          setItems(projected.items);
          setTotalCount(projected.total_count);
          setPageLimit(projected.limit);
          setOffset(projected.offset);
          if (filter === "OPEN") {
            const deduped = dedupeOpenWorkerTransferHolds(projected.items);
            const effectiveOpenCount =
              projected.total_count <= projected.items.length
                ? deduped.items.length
                : projected.total_count;
            onOpenCountChangeRef.current?.(effectiveOpenCount);
          }
          return projected;
        }
        return null;
      } catch {
        if (seq !== loadSeqRef.current) return null;
        setAccessState((current) => (current === "hidden" ? "hidden" : "allowed"));
        setError("Mất kết nối khi tải danh sách hồ sơ cần đối chiếu.");
        return null;
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadHolds(statusFilter, 0);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [loadHolds, statusFilter]);

  if (accessState === "hidden") {
    return null;
  }

  const secondaryBtn = buttonClasses({ variant: "secondary", size: "sm" });
  const primaryBtn = buttonClasses({ variant: "primary", size: "sm" });

  async function loadAutoMergePreview(): Promise<void> {
    const seq = ++autoMergePreviewSeqRef.current;
    setAutoMergePreviewLoading(true);
    setAutoMergePreviewError(null);
    setAutoMergePreview(null);
    try {
      const response = await fetch(AUTO_MERGE_ENDPOINT, {
        cache: "no-store",
        credentials: "same-origin",
        headers: { accept: "application/json" },
      });
      if (seq !== autoMergePreviewSeqRef.current) return;
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        setAutoMergeOpen(false);
        setAccessState("hidden");
        onAccessDeniedRef.current?.();
        return;
      }
      const payload = (await response.json().catch(() => null)) as unknown;
      if (seq !== autoMergePreviewSeqRef.current) return;
      if (response.status !== 200) {
        setAutoMergePreviewError("Không tải được bản xem trước hợp nhất tự động.");
        return;
      }
      const projected = projectAutoMergeResponse(payload);
      if (!projected || !projected.dry_run) {
        setAutoMergePreviewError("Dữ liệu xem trước hợp nhất tự động không đúng định dạng.");
        return;
      }
      setAutoMergePreview(projected);
    } catch {
      if (seq !== autoMergePreviewSeqRef.current) return;
      setAutoMergePreviewError("Mất kết nối khi tải bản xem trước hợp nhất tự động.");
    } finally {
      if (seq === autoMergePreviewSeqRef.current) {
        setAutoMergePreviewLoading(false);
      }
    }
  }

  function openAutoMergeDialog(trigger: HTMLElement | null): void {
    autoMergeOpenerRef.current = trigger;
    setAutoMergeOpen(true);
    setAutoMergeNote("");
    setAutoMergeSubmitError(null);
    void loadAutoMergePreview();
  }

  async function submitAutoMerge(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (
      autoMergePreviewLoading ||
      autoMergeSubmitting ||
      !autoMergePreview ||
      autoMergePreview.eligible_count === 0
    ) {
      return;
    }
    const trimmedNote = autoMergeNote.trim();
    if (trimmedNote.length > 1000) {
      setAutoMergeSubmitError("Ghi chú xử lý không được vượt quá 1.000 ký tự.");
      return;
    }
    setAutoMergeSubmitting(true);
    setAutoMergeSubmitError(null);
    try {
      const response = await fetch(AUTO_MERGE_ENDPOINT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        credentials: "same-origin",
        body: JSON.stringify(trimmedNote ? { note: trimmedNote } : {}),
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: unknown;
        code?: unknown;
        message?: unknown;
      } | null;
      if (response.status !== 200 || payload?.ok !== true) {
        const code = typeof payload?.code === "string" ? payload.code : null;
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          setAutoMergeOpen(false);
          setAccessState("hidden");
          onAccessDeniedRef.current?.();
          return;
        }
        const serverMessage =
          typeof payload?.message === "string" && payload.message.trim().length > 0
            ? payload.message.trim()
            : null;
        setAutoMergeSubmitError(
          serverMessage ?? reviewHoldResolveErrorMessage(response.status, code),
        );
        return;
      }
      const projected = projectAutoMergeResponse(payload);
      if (!projected || projected.dry_run !== false) {
        setAutoMergeSubmitError("Kết quả hợp nhất tự động trả về không đúng định dạng.");
        return;
      }
      setAutoMergeOpen(false);
      setAutoMergeResult(projected);
      notify.success({
        title: `Đã hợp nhất tự động ${projected.merged_count} cụm hồ sơ cũ (gắn ${projected.attached_entries_count} đợt, còn ${projected.remaining_open_holds_count} phiếu mở).`,
        dedupeKey: "worker-review-holds-auto-merge",
      });
      await loadHolds(statusFilter, 0);
      onOpenCountChangeRef.current?.(projected.remaining_open_holds_count);
      onResolved?.();
    } catch {
      setAutoMergeSubmitError("Mất kết nối khi chạy hợp nhất tự động. Vui lòng thử lại.");
    } finally {
      setAutoMergeSubmitting(false);
    }
  }

  function openResolveDialog(item: ReviewHoldItem, trigger: HTMLElement | null): void {
    openerRef.current = trigger;
    const defaults = defaultReviewHoldResolution(item);
    setActiveHold(item);
    setResolution(defaults.resolution);
    setConfirmTargetEntry(defaults.confirmTargetEntry);
    setSelectedSourceEntryId(defaults.sourceEntryId);
    setNote("");
    setSubmitError(null);
    setInlineOffboardSource(null);
    setInlineOffboardDate("");
    setInlineOffboardReason("");
    setInlineCancelPendingSource(null);
    setInlineCancelPendingReason("");
    setInlineActionError(null);

    if (isLegacyReviewHoldReason(item.hold_reason)) {
      const selectableIds = item.source_entries
        .filter((entry) => !entry.voided && !entry.worker_id)
        .map((entry) => entry.entry_id);
      const existingCanonicalId =
        item.hold_status === "OPEN" &&
        typeof item.existing_canonical_worker_id === "string" &&
        UUID_RE.test(item.existing_canonical_worker_id.trim())
          ? item.existing_canonical_worker_id.trim()
          : "";
      const existingCanonicalCode = item.existing_canonical_worker_code?.trim() ?? "";
      setSelectedMergeEntryIds(selectableIds);
      setDirtyMergeFields(new Set());
      if (existingCanonicalId) {
        setProfileMode("USE_EXISTING");
        setExistingWorkerId(existingCanonicalId);
        setExistingWorkerLabel(
          existingCanonicalCode
            ? item.worker_display_name
              ? `${existingCanonicalCode} · ${item.worker_display_name}`
              : existingCanonicalCode
            : null,
        );
        setMergeForm(EMPTY_LEGACY_MERGE_FORM);
      } else {
        setProfileMode("CREATE_NEW");
        setExistingWorkerId("");
        setExistingWorkerLabel(null);
        setMergeForm(computeLegacyMergeFieldProposals(item, selectableIds).fields);
      }
      setExistingSearchQuery(item.national_id ?? "");
      setExistingSearchResults(null);
      setExistingSearchError(null);
    }
  }

  function applyEpisodeToMergeForm(source: ReviewHoldSourceEntry): void {
    setMergeForm({
      display_name: normalizeLegacyMergeFieldValue("display_name", source.display_name),
      date_of_birth: normalizeLegacyMergeFieldValue("date_of_birth", source.date_of_birth),
      gender: normalizeGenderOption(source.gender),
      phone: normalizeLegacyMergeFieldValue("phone", source.phone),
      address: normalizeLegacyMergeFieldValue("address", source.address),
      national_id_issued_at: normalizeLegacyMergeFieldValue(
        "national_id_issued_at",
        source.national_id_issued_at,
      ),
      national_id_issued_place: normalizeLegacyMergeFieldValue(
        "national_id_issued_place",
        source.national_id_issued_place,
      ),
    });
    setDirtyMergeFields(new Set(LEGACY_MERGE_FIELDS));
    setSubmitError(null);
  }

  function editMergeField<K extends LegacyMergeFieldKey>(
    field: K,
    value: LegacyMergeFormState[K],
  ): void {
    setMergeForm((curr) => ({ ...curr, [field]: value }));
    setDirtyMergeFields((curr) => {
      if (curr.has(field)) return curr;
      const next = new Set(curr);
      next.add(field);
      return next;
    });
  }

  function toggleMergeEntryId(entryId: string, checked: boolean): void {
    const nextSelectedIds = checked
      ? selectedMergeEntryIds.includes(entryId)
        ? selectedMergeEntryIds
        : [...selectedMergeEntryIds, entryId]
      : selectedMergeEntryIds.filter((id) => id !== entryId);
    setSelectedMergeEntryIds(nextSelectedIds);
    if (activeHold && profileMode === "CREATE_NEW") {
      const nextProposals = computeLegacyMergeFieldProposals(activeHold, nextSelectedIds);
      setMergeForm((curr) => {
        const updated: LegacyMergeFormState = { ...curr };
        for (const field of LEGACY_MERGE_FIELDS) {
          if (dirtyMergeFields.has(field)) continue;
          if (field === "gender") {
            updated.gender = nextProposals.fields.gender;
          } else {
            updated[field] = nextProposals.fields[field];
          }
        }
        return updated;
      });
    }
    setSubmitError(null);
  }

  async function searchExistingProfilesForMerge(): Promise<void> {
    const trimmed = existingSearchQuery.trim();
    if (!trimmed || existingSearchBusy) return;
    setExistingSearchBusy(true);
    setExistingSearchError(null);
    try {
      const res = await searchWorkerProfiles({ rawText: trimmed, pageSize: 10, offset: 0 });
      if (!res.ok) {
        setExistingSearchError(res.error.message);
        return;
      }
      setExistingSearchResults(res.data.items);
    } finally {
      setExistingSearchBusy(false);
    }
  }

  function handleResolutionChange(nextResolution: ReviewHoldResolution): void {
    const normalized = normalizeReviewHoldResolutionPair(
      nextResolution,
      confirmTargetEntry,
      activeHold?.target_entry_id !== null,
    );
    setResolution(normalized.resolution);
    setConfirmTargetEntry(normalized.confirm_target_entry);
    if (normalized.resolution === "ASSIGN_SOURCE" && selectedSourceEntryId === "" && activeHold) {
      const firstAssignable = assignableSources.find((entry) => !entry.would_create_cycle);
      setSelectedSourceEntryId(firstAssignable?.entry_id ?? "");
    }
    setSubmitError(null);
  }

  function openInlineOffboard(source: ReviewHoldSourceEntry): void {
    if (!activeHold || submitting || inlineActionBusy) return;
    setInlineCancelPendingSource(null);
    setInlineCancelPendingReason("");
    setInlineOffboardSource(source);
    setInlineOffboardDate(computeDefaultTransferOffboardDate(activeHold, source));
    const targetName = activeHold.target_project_name?.trim();
    setInlineOffboardReason(
      targetName ? `Chuyển sang dự án ${targetName}` : "Chuyển sang dự án mới",
    );
    setInlineActionError(null);
    setSubmitError(null);
  }

  function openInlineCancelPending(source: ReviewHoldSourceEntry): void {
    if (!activeHold || submitting || inlineActionBusy) return;
    setInlineOffboardSource(null);
    setInlineOffboardDate("");
    setInlineOffboardReason("");
    setInlineCancelPendingSource(source);
    setInlineCancelPendingReason("NLĐ không vào làm / trùng đợt chờ");
    setInlineActionError(null);
    setSubmitError(null);
  }

  async function refreshAfterInlineTransferMutation(
    holdId: string,
    workerId: string | null,
  ): Promise<boolean> {
    const page = await loadHolds(statusFilter, offset);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT));
    }
    if (statusFilter !== "OPEN" && onOpenCountChangeRef.current) {
      try {
        const countRes = await fetch(
          `${REVIEW_HOLDS_ENDPOINT}?status=OPEN&limit=1&offset=0`,
          {
            cache: "no-store",
            credentials: "same-origin",
            headers: { accept: "application/json" },
          },
        );
        if (countRes.status === 200) {
          const countPayload = (await countRes.json().catch(() => null)) as unknown;
          const projectedCount = projectReviewHoldsListPage(countPayload);
          if (projectedCount) {
            onOpenCountChangeRef.current(projectedCount.total_count);
          }
        }
      } catch {
        // Best-effort badge refresh.
      }
    }
    const updatedHold =
      page?.items.find((h) => h.hold_id === holdId && h.hold_status === "OPEN") ??
      (workerId
        ? page?.items.find(
            (h) =>
              h.worker_id === workerId &&
              h.hold_status === "OPEN" &&
              isTransferReviewHoldReason(h.hold_reason),
          )
        : undefined);
    if (updatedHold) {
      const defaults = defaultReviewHoldResolution(updatedHold);
      setActiveHold(updatedHold);
      setResolution(defaults.resolution);
      setConfirmTargetEntry(defaults.confirmTargetEntry);
      setSelectedSourceEntryId(defaults.sourceEntryId);
      setInlineOffboardSource(null);
      setInlineCancelPendingSource(null);
      setInlineActionError(null);
      onResolved?.();
      return false;
    }
    setActiveHold(null);
    setInlineOffboardSource(null);
    setInlineCancelPendingSource(null);
    setInlineActionError(null);
    onResolved?.();
    return true;
  }

  async function submitInlineOffboardSource(): Promise<void> {
    if (!activeHold || !inlineOffboardSource || inlineActionBusy || submitting) return;
    const version = inlineOffboardSource.entry_version;
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
      setInlineActionError("Thiếu phiên bản hồ sơ để cho nghỉ trực tiếp. Vui lòng tải lại danh sách.");
      return;
    }
    const trimmedDate = inlineOffboardDate.trim();
    const trimmedReason = inlineOffboardReason.trim();
    if (!ISO_DATE_RE.test(trimmedDate)) {
      setInlineActionError("Vui lòng nhập ngày nghỉ hợp lệ (dd/mm/yyyy).");
      return;
    }
    if (!trimmedReason) {
      setInlineActionError("Vui lòng nhập lý do nghỉ.");
      return;
    }
    const sourceProjName =
      inlineOffboardSource.project_name ?? inlineOffboardSource.project_id ?? "dự án cũ";
    const holdId = activeHold.hold_id;
    const holdWorkerId = activeHold.worker_id;
    setInlineActionBusy(true);
    setInlineActionError(null);
    try {
      const idemKey =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `offboard-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const response = await fetch(
        `${DIRECT_ENTRY_API}/entries/${encodeURIComponent(inlineOffboardSource.entry_id)}/privileged-edit`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "idempotency-key": idemKey,
          },
          body: JSON.stringify({
            expected_entry_version: version,
            patch: {
              employment_status: {
                status: "OFF",
                effective_date: trimmedDate,
                leave_reason: trimmedReason,
              },
            },
            reason: trimmedReason,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as {
        ok?: unknown;
        code?: unknown;
        message?: unknown;
      } | null;
      if (response.status !== 200 || body?.ok !== true) {
        const code = typeof body?.code === "string" ? body.code : null;
        if (code === "WORKER_CLOSED_EPISODE_OVERLAP") {
          setInlineActionError(
            "Ngày nghỉ không thể sau ngày vào làm của đợt chờ xác nhận tiếp theo. Hãy chọn ngày nghỉ sớm hơn hoặc hủy đợt chờ trùng trước.",
          );
        } else if (code === "VERSION_CONFLICT") {
          setInlineActionError("Hồ sơ dự án cũ vừa được cập nhật. Đang tải lại danh sách…");
          await loadHolds(statusFilter, offset);
        } else if (response.status === 403) {
          setInlineActionError("Tài khoản của bạn không có quyền cho nghỉ trực tiếp tại dự án cũ.");
        } else if (code === "INTAKE_PENDING_CANNOT_OFFBOARD") {
          setInlineActionError("Đợt chờ xác nhận không thể báo nghỉ — vui lòng bấm Hủy đợt chờ.");
        } else {
          setInlineActionError("Không thể cập nhật trạng thái Nghỉ cho dự án cũ. Vui lòng thử lại.");
        }
        return;
      }
      const closed = await refreshAfterInlineTransferMutation(holdId, holdWorkerId);
      notify.success({
        title: closed
          ? `Đã cho NLĐ nghỉ tại ${sourceProjName}. Đợt mới đã tự xác nhận và đóng phiếu đối chiếu.`
          : `Đã cho NLĐ nghỉ tại ${sourceProjName}. Còn đợt chờ trùng khác cần xử lý tiếp.`,
        dedupeKey: "worker-review-hold-inline-offboard",
      });
    } catch {
      setInlineActionError("Mất kết nối khi cho nghỉ dự án cũ. Vui lòng thử lại.");
    } finally {
      setInlineActionBusy(false);
    }
  }

  async function submitInlineCancelPendingSource(): Promise<void> {
    if (!activeHold || !inlineCancelPendingSource || inlineActionBusy || submitting) return;
    const submissionId = inlineCancelPendingSource.submission_id?.trim() ?? "";
    if (!UUID_RE.test(submissionId)) {
      setInlineActionError("Không xác định được lô nhập của đợt chờ. Vui lòng dùng nút Mở đợt chờ.");
      return;
    }
    const trimmedReason = inlineCancelPendingReason.trim();
    if (!trimmedReason) {
      setInlineActionError("Vui lòng nhập lý do hủy đợt chờ.");
      return;
    }
    const sourceProjName =
      inlineCancelPendingSource.project_name ?? inlineCancelPendingSource.project_id ?? "đợt chờ";
    const holdId = activeHold.hold_id;
    const holdWorkerId = activeHold.worker_id;
    setInlineActionBusy(true);
    setInlineActionError(null);
    try {
      const idemKey =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `cancel-pending-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const response = await fetch(
        `${DIRECT_ENTRY_API}/intake-batches/${encodeURIComponent(submissionId)}/cancel-pending`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "idempotency-key": idemKey,
          },
          body: JSON.stringify({
            entry_id: inlineCancelPendingSource.entry_id,
            reason: trimmedReason,
            idempotency_key: idemKey,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as {
        ok?: unknown;
        code?: unknown;
      } | null;
      if (response.status !== 200 || body?.ok !== true) {
        if (response.status === 403) {
          setInlineActionError("Tài khoản của bạn không có quyền hủy đợt chờ này.");
        } else {
          setInlineActionError("Không thể hủy đợt chờ xác nhận. Vui lòng thử lại.");
        }
        return;
      }
      const closed = await refreshAfterInlineTransferMutation(holdId, holdWorkerId);
      notify.success({
        title: closed
          ? `Đã hủy đợt chờ tại ${sourceProjName}. Đợt mới đã tự xác nhận và đóng phiếu đối chiếu.`
          : `Đã hủy đợt chờ tại ${sourceProjName}.`,
        dedupeKey: "worker-review-hold-inline-cancel-pending",
      });
    } catch {
      setInlineActionError("Mất kết nối khi hủy đợt chờ. Vui lòng thử lại.");
    } finally {
      setInlineActionBusy(false);
    }
  }

  async function submitResolve(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!activeHold || submitting) return;
    const isTransferHold = isTransferReviewHoldReason(activeHold.hold_reason);
    const normalized = normalizeReviewHoldResolutionPair(
      resolution,
      confirmTargetEntry,
      activeHold.target_entry_id !== null,
    );
    const trimmedNote = note.trim();
    if (trimmedNote.length > 1000) {
      setSubmitError("Ghi chú xử lý không được vượt quá 1.000 ký tự.");
      return;
    }

    let requestBody: Record<string, unknown>;

    if (normalized.resolution === "RECONCILE_MERGE") {
      if (selectedMergeEntryIds.length === 0) {
        setSubmitError("Vui lòng chọn ít nhất 1 đợt làm việc đã xác minh để gắn hồ sơ gốc.");
        return;
      }
      const trimmedName = mergeForm.display_name.trim();
      const trimmedWorkerId = existingWorkerId.trim();
      if (profileMode === "CREATE_NEW" && trimmedName.length === 0) {
        setSubmitError("Vui lòng nhập Họ và tên đã xác minh để tạo hồ sơ gốc mới.");
        return;
      }
      if (profileMode === "USE_EXISTING" && !UUID_RE.test(trimmedWorkerId)) {
        setSubmitError("Vui lòng chọn hoặc nhập đúng mã UUID hồ sơ gốc đã có.");
        return;
      }
      requestBody = {
        resolution: "RECONCILE_MERGE",
        entry_ids: selectedMergeEntryIds,
        profile_mode: profileMode,
        ...(profileMode === "USE_EXISTING" ? { existing_worker_id: trimmedWorkerId } : {}),
        ...(trimmedName ? { display_name: trimmedName } : {}),
        ...(mergeForm.date_of_birth ? { date_of_birth: mergeForm.date_of_birth } : {}),
        ...(mergeForm.gender ? { gender: mergeForm.gender } : {}),
        ...(mergeForm.phone.trim() ? { phone: mergeForm.phone.trim() } : {}),
        ...(mergeForm.address.trim() ? { address: mergeForm.address.trim() } : {}),
        ...(mergeForm.national_id_issued_at
          ? { national_id_issued_at: mergeForm.national_id_issued_at }
          : {}),
        ...(mergeForm.national_id_issued_place.trim()
          ? { national_id_issued_place: mergeForm.national_id_issued_place.trim() }
          : {}),
        ...(trimmedNote ? { note: trimmedNote } : {}),
      };
    } else {
      if (
        (normalized.resolution === "RESOLVED" || normalized.resolution === "DISMISSED") &&
        !isTransferHold &&
        hasUnlinkedLegacySourceEntries(activeHold)
      ) {
        setSubmitError(reviewHoldResolveErrorMessage(409, "REVIEW_HOLD_LEGACY_UNRESOLVED"));
        return;
      }
      if (
        normalized.resolution === "CONFIRMED_TARGET" &&
        isTransferHold &&
        !activeHold.can_confirm_target_now
      ) {
        setSubmitError(
          "Chưa thể xác nhận vì NLĐ vẫn đang làm ở dự án cũ. Hãy chọn dự án cũ để nhắc quản lý dự án cho nghỉ trước.",
        );
        return;
      }
      if (normalized.resolution === "ASSIGN_SOURCE") {
        const chosenSource = activeHold.source_entries.find(
          (entry) => !entry.voided && entry.entry_id === selectedSourceEntryId.trim(),
        );
        if (!chosenSource) {
          setSubmitError("Vui lòng chọn dự án cũ cần nhắc QLDA báo nghỉ trước khi xác nhận.");
          return;
        }
        if (chosenSource.would_create_cycle === true) {
          setSubmitError(reviewHoldResolveErrorMessage(409, "REVIEW_HOLD_SOURCE_CYCLE"));
          return;
        }
      }
      if (!isReviewHoldResolutionPairValid(normalized.resolution, normalized.confirm_target_entry)) {
        setSubmitError("Cặp lựa chọn xử lý và xác nhận đợt tiếp nhận không hợp lệ.");
        return;
      }
      requestBody =
        normalized.resolution === "ASSIGN_SOURCE"
          ? {
              resolution: "ASSIGN_SOURCE",
              source_entry_id: selectedSourceEntryId.trim(),
              ...(trimmedNote ? { note: trimmedNote } : {}),
            }
          : {
              resolution: normalized.resolution,
              confirm_target_entry: normalized.confirm_target_entry,
              ...(trimmedNote ? { note: trimmedNote } : {}),
            };
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const response = await fetch(
        `${REVIEW_HOLDS_ENDPOINT}/${encodeURIComponent(activeHold.hold_id)}/resolve`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          credentials: "same-origin",
          body: JSON.stringify(requestBody),
        },
      );
      const payload = (await response.json().catch(() => null)) as {
        ok?: unknown;
        code?: unknown;
        message?: unknown;
        hold_status?: unknown;
        resolution?: unknown;
        target_entry_confirmed?: unknown;
        source_current_status?: unknown;
        worker_code?: unknown;
        created_profile?: unknown;
        attached_count?: unknown;
        remaining_count?: unknown;
        account_links_created_count?: unknown;
      } | null;
      if (response.status !== 200 || payload?.ok !== true) {
        const code = typeof payload?.code === "string" ? payload.code : null;
        const serverMessage =
          (code === "REVIEW_HOLD_SOURCE_CYCLE" ||
            code === "REVIEW_HOLD_LEGACY_UNRESOLVED" ||
            code === "REVIEW_HOLD_ACCOUNT_CONFLICT") &&
          typeof payload?.message === "string" &&
          payload.message.trim().length > 0
            ? payload.message.trim()
            : null;
        const message = serverMessage ?? reviewHoldResolveErrorMessage(response.status, code);
        setSubmitError(message);
        if (
          code === "REVIEW_HOLD_ALREADY_RESOLVED" ||
          code === "WORKER_REVIEW_HOLD_ALREADY_RESOLVED" ||
          code === "WORKER_REVIEW_HOLD_NOT_FOUND"
        ) {
          void loadHolds(statusFilter, offset);
        }
        return;
      }
      setActiveHold(null);
      let successTitle = "Đã xử lý hồ sơ đối chiếu.";
      if (normalized.resolution === "RECONCILE_MERGE") {
        const workerCode = typeof payload.worker_code === "string" ? payload.worker_code : "";
        const attachedCount =
          typeof payload.attached_count === "number"
            ? payload.attached_count
            : selectedMergeEntryIds.length;
        const remainingCount =
          typeof payload.remaining_count === "number" && Number.isSafeInteger(payload.remaining_count)
            ? payload.remaining_count
            : 0;
        const accountLinksCreatedCount =
          typeof payload.account_links_created_count === "number" &&
          Number.isSafeInteger(payload.account_links_created_count)
            ? payload.account_links_created_count
            : 0;
        successTitle =
          payload.hold_status === "OPEN" || remainingCount > 0
            ? `Đã gắn ${attachedCount} đợt vào ${workerCode}. Còn ${remainingCount} đợt chưa xác minh vẫn giữ mở trong hàng đợi.`
            : `Đã hợp nhất vào ${workerCode} (gắn ${attachedCount} đợt, liên kết ${accountLinksCreatedCount} tài khoản NLĐ).`;
        setLastSuccessMessage(successTitle);
      } else if (normalized.resolution === "ASSIGN_SOURCE") {
        successTitle =
          payload.target_entry_confirmed === true
            ? "Đã đối chiếu dự án cũ (đã nghỉ) và xác nhận tiếp nhận ngay cho dự án mới."
            : "Đã gửi thông báo nhắc QLDA dự án cũ bấm Cho nghỉ. Phiếu vẫn giữ trong Chờ xử lý cho đến khi dự án cũ báo nghỉ hoặc BoD cho nghỉ trực tiếp.";
      } else if (normalized.resolution === "KEPT_PENDING" || payload.hold_status === "OPEN") {
        successTitle = "Đã lưu ghi chú theo dõi và tạm giữ hồ sơ trong mục Chờ xử lý.";
      } else if (payload.target_entry_confirmed === true) {
        successTitle = "Đã xác nhận tiếp nhận tại dự án mới.";
      }
      notify.success({
        title: successTitle,
        dedupeKey: "worker-review-hold-resolved",
      });
      await loadHolds(statusFilter, offset);
      if (statusFilter !== "OPEN" && onOpenCountChangeRef.current) {
        try {
          const countRes = await fetch(
            `${REVIEW_HOLDS_ENDPOINT}?status=OPEN&limit=1&offset=0`,
            {
              cache: "no-store",
              credentials: "same-origin",
              headers: { accept: "application/json" },
            },
          );
          if (countRes.status === 200) {
            const countPayload = (await countRes.json().catch(() => null)) as unknown;
            const projectedCount = projectReviewHoldsListPage(countPayload);
            if (projectedCount) {
              onOpenCountChangeRef.current(projectedCount.total_count);
            }
          }
        } catch {
          // Best-effort badge sync when resolving from non-OPEN filter.
        }
      }
      if (payload.hold_status !== "OPEN") {
        onResolved?.();
      }
    } catch {
      setSubmitError("Mất kết nối khi lưu kết quả đối chiếu. Vui lòng thử lại.");
    } finally {
      setSubmitting(false);
    }
  }

  const activeIsTransferHold =
    activeHold !== null && isTransferReviewHoldReason(activeHold.hold_reason);
  const activeIsLegacyHold =
    activeHold !== null && isLegacyReviewHoldReason(activeHold.hold_reason);
  const activeLegacyProposals =
    activeHold !== null && activeIsLegacyHold
      ? computeLegacyMergeFieldProposals(activeHold, selectedMergeEntryIds)
      : null;
  const activeHasUnlinkedLegacyEntries =
    activeHold !== null && hasUnlinkedLegacySourceEntries(activeHold);
  const allNonVoidedSources = activeHold
    ? activeHold.source_entries.filter((entry) => !entry.voided)
    : [];
  const confirmedActiveOnSources = allNonVoidedSources.filter(isConfirmedActiveReviewHoldSource);
  const pendingOtherDialogSources = allNonVoidedSources.filter(isPendingReviewHoldSource);
  const activeOnSources = [...confirmedActiveOnSources, ...pendingOtherDialogSources];
  const assignableSources = activeIsTransferHold
    ? confirmedActiveOnSources.length > 0
      ? confirmedActiveOnSources
      : activeOnSources.length === 0
        ? allNonVoidedSources.filter((entry) => entry.intake_confirmation_status !== "PENDING")
        : []
    : allNonVoidedSources;
  const activeDialogSources = activeHold ? getDisplayedReviewHoldSources(activeHold) : [];
  const selectedSourceEntry =
    assignableSources.find(
      (entry) => entry.entry_id === selectedSourceEntryId && !entry.would_create_cycle,
    ) ?? null;
  const availableResolutions: readonly ReviewHoldResolution[] = activeHold
    ? activeIsLegacyHold
      ? activeHasUnlinkedLegacyEntries
        ? LEGACY_RESOLUTION_ORDER
        : (["RESOLVED", "DISMISSED", "KEPT_PENDING"] as const)
      : activeIsTransferHold
        ? [
            ...TRANSFER_RESOLUTION_ORDER,
            ...(activeHold.target_entry_id === null ||
            activeHold.target_intake_confirmation_status !== "PENDING"
              ? (["DISMISSED"] as const)
              : []),
          ]
        : GENERAL_RESOLUTION_ORDER.filter(
            (option) =>
              (option !== "CONFIRMED_TARGET" ||
                (activeHold.target_entry_id !== null && activeHold.can_confirm_target_now)) &&
              (!activeHasUnlinkedLegacyEntries ||
                (option !== "RESOLVED" && option !== "DISMISSED")),
          )
    : [];

  const confirmCheckboxDisabled =
    submitting ||
    activeHold?.target_entry_id === null ||
    resolution === "ASSIGN_SOURCE" ||
    resolution === "RECONCILE_MERGE" ||
    resolution === "CONFIRMED_TARGET" ||
    resolution === "KEPT_PENDING" ||
    resolution === "DISMISSED";

  const submitBlocked =
    submitting ||
    (resolution === "ASSIGN_SOURCE" && selectedSourceEntry === null) ||
    (resolution === "RECONCILE_MERGE" && selectedMergeEntryIds.length === 0) ||
    (activeIsTransferHold && resolution === "CONFIRMED_TARGET" && !activeHold?.can_confirm_target_now);

  const selectedSourceIsOff = selectedSourceEntry?.latest_status?.trim().toUpperCase() === "OFF";
  const selectedSourceAlreadyReminded =
    selectedSourceEntry !== null &&
    activeHold?.target_transfer_source_entry_id === selectedSourceEntry.entry_id;
  const transferHasNoActionableSubmit =
    activeIsTransferHold &&
    !activeHold?.can_confirm_target_now &&
    (resolution !== "ASSIGN_SOURCE" || selectedSourceEntry === null);

  const submitButtonLabel = submitting
    ? "Đang lưu…"
    : resolution === "RECONCILE_MERGE"
      ? "Xác minh & gắn hồ sơ gốc"
      : resolution === "ASSIGN_SOURCE"
        ? selectedSourceIsOff
          ? "Xác nhận đợt mới hợp lệ"
          : selectedSourceAlreadyReminded
            ? "Gửi nhắc lại QLDA"
            : "Gửi nhắc QLDA báo nghỉ"
        : resolution === "CONFIRMED_TARGET"
          ? "Xác nhận đợt mới hợp lệ"
          : resolution === "KEPT_PENDING"
            ? "Lưu ghi chú & tạm giữ"
            : "Xác nhận xử lý";

  const dedupedOpen =
    statusFilter === "OPEN"
      ? dedupeOpenWorkerTransferHolds(items)
      : { items, mergedSiblingCountByHoldId: new Map<string, number>() };
  const displayItems = dedupedOpen.items;
  const displayTotalCount =
    statusFilter === "OPEN" && totalCount <= items.length ? displayItems.length : totalCount;
  const rangeStart = displayItems.length > 0 ? offset + 1 : 0;
  const rangeEnd = offset + displayItems.length;
  const hasPrevPage = offset > 0;
  const hasNextPage = offset + pageLimit < totalCount;
  const situationCounts = new Map<ReviewHoldSituationKey, { label: string; count: number }>();
  if (statusFilter === "OPEN") {
    for (const item of displayItems) {
      const sit = classifyReviewHoldSituation(item);
      const existing = situationCounts.get(sit.key);
      if (existing) {
        existing.count += 1;
      } else {
        situationCounts.set(sit.key, { label: sit.filterLabel, count: 1 });
      }
    }
  }
  const activeSituationFilter: "ALL" | ReviewHoldSituationKey =
    statusFilter === "OPEN" &&
    situationFilter !== "ALL" &&
    situationCounts.has(situationFilter)
      ? situationFilter
      : "ALL";
  const visibleItems =
    activeSituationFilter === "ALL"
      ? displayItems
      : displayItems.filter((item) => classifyReviewHoldSituation(item).key === activeSituationFilter);
  const autoMergePreviewSkippedSummary = autoMergePreview
    ? summarizeAutoMergeSkippedReasons(autoMergePreview.skipped_items)
    : [];
  const autoMergeResultSkippedSummary = autoMergeResult
    ? summarizeAutoMergeSkippedReasons(autoMergeResult.skipped_items)
    : [];
  const autoMergeConfirmDisabled =
    autoMergePreviewLoading ||
    autoMergeSubmitting ||
    !autoMergePreview ||
    autoMergePreview.eligible_count === 0;

  return (
    <section
      aria-labelledby="worker-review-holds-heading"
      data-testid="worker-review-holds-panel"
      className={styles.panel}
    >
      <div className={styles.header}>
        {embeddedInTab ? (
          <div className="flex flex-wrap items-center gap-2">
            <h2
              id="worker-review-holds-heading"
              className="text-base font-semibold text-navy"
            >
              Hàng đợi đối chiếu hồ sơ & chuyển dự án
            </h2>
            {accessState === "allowed" ? (
              <StatusBadge tone={displayTotalCount > 0 && statusFilter === "OPEN" ? "warning" : "neutral"}>
                {statusFilter === "OPEN" ? `${displayTotalCount} chờ xử lý` : `${displayTotalCount} mục`}
              </StatusBadge>
            ) : null}
          </div>
        ) : (
          <button
            type="button"
            id="worker-review-holds-heading"
            data-testid="worker-review-holds-toggle"
            aria-expanded={expanded}
            className={styles.toggleButton}
            onClick={() => setUserExpanded(!expanded)}
          >
            <span>Hàng đợi đối chiếu hồ sơ & chuyển dự án</span>
            {accessState === "allowed" ? (
              <StatusBadge tone={displayTotalCount > 0 && statusFilter === "OPEN" ? "warning" : "neutral"}>
                {statusFilter === "OPEN" ? `${displayTotalCount} chờ xử lý` : `${displayTotalCount} mục`}
              </StatusBadge>
            ) : null}
            <span className="text-xs font-normal text-muted">
              {expanded ? "Thu gọn" : "Mở rộng"}
            </span>
          </button>
        )}
      </div>

      {expanded ? (
        <div className={styles.body}>
          <div className={styles.toolbar}>
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={statusFilterId} className="text-xs font-medium text-muted">
                Trạng thái hàng đợi
              </label>
              <select
                id={statusFilterId}
                data-testid="worker-review-holds-status-filter"
                className="min-h-9 rounded-lg border border-border bg-surface px-2.5 text-sm text-foreground"
                value={statusFilter}
                disabled={loading}
                onChange={(event) => {
                  const nextFilter = event.target.value as ReviewHoldStatusFilter;
                  setOffset(0);
                  setSituationFilter("ALL");
                  setStatusFilter(nextFilter);
                }}
              >
                <option value="OPEN">Chờ xử lý</option>
                <option value="RESOLVED">Đã xử lý</option>
                <option value="ALL">Tất cả</option>
              </select>
              {accessState === "allowed" ? (
                <button
                  type="button"
                  data-testid="worker-review-holds-auto-merge-btn"
                  className={secondaryBtn}
                  disabled={loading}
                  onClick={(event) => openAutoMergeDialog(event.currentTarget)}
                >
                  Hợp nhất tự động
                </button>
              ) : null}
            </div>
            <button
              type="button"
              className={secondaryBtn}
              disabled={loading}
              onClick={() => void loadHolds(statusFilter, offset)}
            >
              Tải lại
            </button>
          </div>

          <details
            className={styles.guideDetails}
            data-testid="worker-review-holds-quick-guide"
          >
            <summary className={styles.guideSummary}>
              Hướng dẫn nhanh cách xử lý đối chiếu & chuyển dự án
            </summary>
            <div className={styles.guideContent}>
              <ul className={styles.guideList}>
                <li>
                  <strong>Tự động xử lý:</strong> Khi toàn bộ dự án khác đã chuyển sang{" "}
                  <strong>Đã nghỉ</strong> (hoặc bị hủy), hệ thống sẽ{" "}
                  <strong>tự động xác nhận dự án mới và đóng phiếu</strong>. Nếu chỉ còn đúng{" "}
                  <strong>1 dự án cũ đang làm</strong> (ngày vào làm cũ hơn hoặc cùng ngày), hệ
                  thống cũng <strong>tự động gửi nhắc QLDA dự án cũ báo nghỉ</strong> mà không cần
                  thao tác tay.
                </li>
                <li>
                  <strong>Quy tắc ngày nghỉ khi chuyển dự án:</strong> NLĐ được phép vào làm dự án
                  mới ngay tại ngày nghỉ của dự án cũ; khi QLDA dự án cũ báo nghỉ, ngày nghỉ không
                  được vượt quá ngày vào làm của đợt mới.
                </li>
                <li>
                  <strong>Còn từ 2 dự án khác đang làm:</strong> Chỉ hiển thị các dự án đang làm
                  thực sự chặn việc xác nhận (ẩn các dự án đã nghỉ). Xác nhận với các QLDA liên quan
                  để cho nghỉ hoặc hủy đợt không còn làm.
                </li>
                <li>
                  <strong>Hồ sơ cũ thiếu/trùng CCCD:</strong> Dùng <strong>Hợp nhất tự động</strong>{" "}
                  (xử lý hàng loạt) hoặc <strong>Xác minh & hợp nhất</strong> trên từng phiếu.
                </li>
              </ul>
            </div>
          </details>

          {statusFilter === "OPEN" && situationCounts.size >= 2 ? (
            <div
              className={styles.situationFilterRow}
              role="group"
              aria-label="Lọc nhanh theo tình huống xử lý"
              data-testid="worker-review-holds-situation-filters"
            >
              <button
                type="button"
                aria-pressed={activeSituationFilter === "ALL"}
                className={`${styles.situationChip}${
                  activeSituationFilter === "ALL" ? ` ${styles.situationChipActive}` : ""
                }`}
                onClick={() => setSituationFilter("ALL")}
              >
                Tất cả ({displayItems.length})
              </button>
              {REVIEW_HOLD_SITUATION_ORDER.filter((key) => situationCounts.has(key)).map((key) => {
                const entry = situationCounts.get(key)!;
                const isActive = activeSituationFilter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    data-testid={`worker-review-holds-situation-chip-${key}`}
                    aria-pressed={isActive}
                    className={`${styles.situationChip}${
                      isActive ? ` ${styles.situationChipActive}` : ""
                    }`}
                    onClick={() => setSituationFilter(key)}
                  >
                    {entry.label} ({entry.count})
                  </button>
                );
              })}
            </div>
          ) : null}

          {autoMergeResult ? (
            <div
              role="status"
              data-testid="worker-review-holds-auto-merge-result"
              className="rounded-lg border border-emerald-500/40 bg-emerald-50 p-3 text-sm text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100"
            >
              <p className="font-semibold">
                Đã hợp nhất tự động {autoMergeResult.merged_count} cụm hồ sơ cũ (tạo mới{" "}
                {autoMergeResult.created_profiles_count}, dùng lại{" "}
                {autoMergeResult.reused_profiles_count} hồ sơ gốc, gắn{" "}
                {autoMergeResult.attached_entries_count} đợt làm việc, liên kết{" "}
                {autoMergeResult.account_links_created_count} tài khoản NLĐ).
              </p>
              <p className="mt-1 text-xs">
                Còn {autoMergeResult.remaining_open_holds_count} phiếu đang chờ xử lý
                {autoMergeResult.needs_manual_count > 0
                  ? ` (trong đó ${autoMergeResult.needs_manual_count} cụm hồ sơ cũ cần xác minh thủ công)`
                  : ""}
                {autoMergeResult.transfer_holds_untouched_count > 0
                  ? ` · ${autoMergeResult.transfer_holds_untouched_count} phiếu chuyển dự án giữ nguyên luồng xác nhận`
                  : ""}
                .
              </p>
              {autoMergeResultSkippedSummary.length > 0 ? (
                <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-xs">
                  {autoMergeResultSkippedSummary.map((item) => (
                    <li key={item.label}>
                      {item.label}: {item.count} cụm
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {lastSuccessMessage ? (
            <p
              role="status"
              data-testid="worker-review-hold-last-success"
              className="rounded-lg border border-emerald-500/40 bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
            >
              {lastSuccessMessage}
            </p>
          ) : null}

          {loading ? (
            <p role="status" className="text-sm text-muted">
              Đang tải danh sách hồ sơ cần đối chiếu…
            </p>
          ) : error ? (
            <p
              role="alert"
              className="rounded-lg border border-red-500/40 bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300"
            >
              {error}
            </p>
          ) : items.length === 0 ? (
            <p role="status" className="text-sm text-muted">
              Không có hồ sơ chờ đối chiếu trong trạng thái đã chọn.
            </p>
          ) : (
            <>
              <div className={styles.paginationBar}>
                <span data-testid="worker-review-holds-range">
                  Đang hiển thị {rangeStart}–{rangeEnd} / {displayTotalCount}
                </span>
                {totalCount > pageLimit ? (
                  <div className={styles.paginationActions}>
                    <button
                      type="button"
                      data-testid="worker-review-holds-prev-btn"
                      className={secondaryBtn}
                      disabled={loading || !hasPrevPage}
                      onClick={() => void loadHolds(statusFilter, Math.max(0, offset - pageLimit))}
                    >
                      Trang trước
                    </button>
                    <button
                      type="button"
                      data-testid="worker-review-holds-next-btn"
                      className={secondaryBtn}
                      disabled={loading || !hasNextPage}
                      onClick={() => void loadHolds(statusFilter, offset + pageLimit)}
                    >
                      Trang sau
                    </button>
                  </div>
                ) : null}
              </div>

              <ul className={styles.holdList}>
                {visibleItems.map((item) => {
                  const cccdDisplay = item.national_id ?? item.national_id_masked ?? "—";
                  const targetStatusLabel = intakeConfirmationStatusUiLabel(
                    item.target_intake_confirmation_status,
                  );
                  const isLegacy = isLegacyReviewHoldReason(item.hold_reason);
                  const situation = classifyReviewHoldSituation(item);
                  const guidanceToneClass =
                    situation.badgeTone === "success"
                      ? styles.guidanceSuccess
                      : situation.badgeTone === "danger"
                        ? styles.guidanceDanger
                        : situation.badgeTone === "info"
                          ? styles.guidanceInfo
                          : styles.guidanceWarning;
                  const resolvedActorLabel =
                    item.resolved_by_display_name ??
                    (isAutoResolvedNote(item.resolution_note)
                      ? "Hệ thống tự động xử lý"
                      : "Không xác định");
                  const displayedSources = getDisplayedReviewHoldSources(item);
                  return (
                    <li
                      key={item.hold_id}
                      data-testid={`worker-review-hold-item-${item.hold_id}`}
                      className={styles.holdCard}
                    >
                      <div className={styles.holdTop}>
                        <div className={styles.badgeRow}>
                          <StatusBadge
                            tone={item.hold_status === "OPEN" ? situation.badgeTone : "neutral"}
                          >
                            {item.hold_status === "OPEN" && !isLegacy
                              ? situation.badgeLabel
                              : formatHoldReasonLabel(item.hold_reason)}
                          </StatusBadge>
                          {item.hold_status === "OPEN" &&
                          item.hold_reason === "SOURCE_ENTRY_VOIDED" ? (
                            <StatusBadge tone="neutral">
                              {formatHoldReasonLabel(item.hold_reason)}
                            </StatusBadge>
                          ) : null}
                          {item.hold_status === "OPEN" &&
                          !isLegacy &&
                          Math.max(
                            0,
                            (item.other_open_holds_for_worker_count ?? 0) -
                              (dedupedOpen.mergedSiblingCountByHoldId.get(item.hold_id) ?? 0),
                          ) > 0 ? (
                            <StatusBadge
                              tone="info"
                              dataTestId={`worker-review-hold-multi-hold-badge-${item.hold_id}`}
                            >
                              +
                              {Math.max(
                                0,
                                (item.other_open_holds_for_worker_count ?? 0) -
                                  (dedupedOpen.mergedSiblingCountByHoldId.get(item.hold_id) ?? 0),
                              )}{" "}
                              phiếu khác cùng NLĐ
                            </StatusBadge>
                          ) : null}
                          {item.hold_status === "OPEN" &&
                          isLegacy &&
                          item.existing_canonical_worker_id ? (
                            <StatusBadge
                              tone="info"
                              dataTestId={`worker-review-hold-existing-canonical-badge-${item.hold_id}`}
                            >
                              {item.existing_canonical_worker_code
                                ? `Đã có hồ sơ gốc ${item.existing_canonical_worker_code}`
                                : "Đã có hồ sơ gốc"}
                            </StatusBadge>
                          ) : null}
                          {item.worker_code ? (
                            <span className="inline-flex items-center rounded-md border border-border/80 bg-surface px-2 py-0.5 font-mono text-xs font-medium text-[var(--navy)]">
                              {item.worker_code}
                            </span>
                          ) : null}
                          {item.worker_display_name ? (
                            <strong className="text-sm text-foreground">
                              {item.worker_display_name}
                            </strong>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {item.target_entry_id ? (
                            <Link
                              href={`/direct-entry/workers?scope=all&entry_id=${encodeURIComponent(item.target_entry_id)}`}
                              className={secondaryBtn}
                            >
                              Xem đợt mới
                            </Link>
                          ) : null}
                          {item.hold_status === "OPEN" ? (
                            <button
                              type="button"
                              data-testid={`worker-review-hold-resolve-btn-${item.hold_id}`}
                              className={primaryBtn}
                              onClick={(event) => openResolveDialog(item, event.currentTarget)}
                            >
                              {situation.primaryActionLabel}
                            </button>
                          ) : (
                            <StatusBadge tone="success">Đã xử lý</StatusBadge>
                          )}
                        </div>
                      </div>

                      {item.hold_status === "OPEN" && !isLegacy ? (
                        <div
                          className={`${styles.guidanceCallout} ${guidanceToneClass}`}
                          data-testid={`worker-review-hold-guidance-${item.hold_id}`}
                        >
                          <span className={styles.guidanceTitle}>{situation.guidanceTitle}</span>
                          <p className={styles.guidanceBody}>{situation.guidanceText}</p>
                        </div>
                      ) : null}

                      {isLegacy ? (
                        <dl className={styles.metaGrid}>
                          <div>
                            <dt>CCCD</dt>
                            <dd className="font-mono">{cccdDisplay}</dd>
                          </div>
                          <div>
                            <dt>Các đợt liên quan</dt>
                            <dd data-testid={`worker-review-hold-summary-${item.hold_id}`}>
                              {formatReviewHoldSourcesSummary(item)}
                            </dd>
                          </div>
                          <div>
                            <dt>Thời điểm ghi nhận</dt>
                            <dd className="font-mono text-xs">
                              {formatVnDateTime(item.created_at)}
                            </dd>
                          </div>
                        </dl>
                      ) : (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                          <span>
                            CCCD: <strong className="font-mono text-foreground">{cccdDisplay}</strong>
                          </span>
                          <span data-testid={`worker-review-hold-summary-${item.hold_id}`}>
                            {formatReviewHoldSourcesSummary(item)}
                          </span>
                          <span className="font-mono">
                            Ghi nhận: {formatVnDateTime(item.created_at)}
                          </span>
                        </div>
                      )}

                      {displayedSources.length > 0 || (!isLegacy && item.target_entry_id !== null) ? (
                        <ul
                          className={styles.sourceList}
                          data-testid={`worker-review-hold-sources-${item.hold_id}`}
                        >
                          {displayedSources.map((source) => {
                            const badge = reviewHoldSourceBadge(source);
                            const isPendingSrc = !isLegacy && isPendingReviewHoldSource(source);
                            const isConfirmedOldSrc =
                              !isLegacy && isConfirmedActiveReviewHoldSource(source);
                            const hasPersonalDetails =
                              isLegacy &&
                              (Boolean(source.display_name) ||
                                Boolean(source.date_of_birth) ||
                                Boolean(source.gender) ||
                                Boolean(source.phone) ||
                                Boolean(source.address));
                            const showRecruiterSeparately =
                              Boolean(source.recruiter_display_name) &&
                              source.recruiter_display_name !== source.created_by_display_name;
                            return (
                              <li key={source.entry_id} className={styles.sourceRow}>
                                <div className={styles.sourceMeta}>
                                  {isConfirmedOldSrc ? (
                                    <span className={`${styles.roleTag} ${styles.roleTagOld}`}>
                                      Dự án cũ
                                    </span>
                                  ) : isPendingSrc ? (
                                    <span className={`${styles.roleTag} ${styles.roleTagPending}`}>
                                      Đợt chờ khác
                                    </span>
                                  ) : null}
                                  <strong className="text-foreground">
                                    {source.project_name ?? source.project_id ?? "Không rõ dự án"}
                                  </strong>
                                  {source.employee_code ? (
                                    <span className="font-mono text-xs text-muted">
                                      Mã đợt: {source.employee_code}
                                    </span>
                                  ) : null}
                                  {source.first_work_date ? (
                                    <span className="font-mono text-xs text-muted">
                                      Vào làm: {formatVnDate(source.first_work_date)}
                                    </span>
                                  ) : null}
                                  {!isLegacy && source.leave_date ? (
                                    <span className="font-mono text-xs text-muted">
                                      Đã nghỉ: {formatVnDate(source.leave_date)}
                                    </span>
                                  ) : null}
                                  {!isLegacy && source.created_by_display_name ? (
                                    <span className="text-xs text-muted">
                                      Người nhập: {source.created_by_display_name}
                                    </span>
                                  ) : null}
                                  {!isLegacy && showRecruiterSeparately ? (
                                    <span className="text-xs text-muted">
                                      Tuyển bởi: {source.recruiter_display_name}
                                    </span>
                                  ) : null}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                                </div>
                                {hasPersonalDetails ? (
                                  <div className={styles.sourceDetails}>
                                    {source.display_name ? (
                                      <span>Họ tên: {source.display_name}</span>
                                    ) : null}
                                    <span>Ngày sinh: {formatVnDate(source.date_of_birth)}</span>
                                    <span>Giới tính: {genderUiLabel(source.gender) || "—"}</span>
                                    <span>SĐT: {source.phone || "—"}</span>
                                    {source.address ? <span>Địa chỉ: {source.address}</span> : null}
                                  </div>
                                ) : null}
                              </li>
                            );
                          })}
                          {!isLegacy && item.target_entry_id !== null ? (
                            <li
                              key={`target-${item.target_entry_id}`}
                              data-testid={`worker-review-hold-target-row-${item.hold_id}`}
                              className={`${styles.sourceRow} ${styles.sourceRowTarget}`}
                            >
                              <div className={styles.sourceMeta}>
                                <span className={`${styles.roleTag} ${styles.roleTagNew}`}>
                                  Dự án mới
                                </span>
                                <strong className="text-foreground">
                                  {item.target_project_name ?? item.target_project_id ?? "Dự án mới"}
                                </strong>
                                {item.target_employee_code ? (
                                  <span className="font-mono text-xs text-muted">
                                    Mã đợt: {item.target_employee_code}
                                  </span>
                                ) : null}
                                {item.target_first_work_date ? (
                                  <span className="font-mono text-xs text-muted">
                                    Vào làm: {formatVnDate(item.target_first_work_date)}
                                  </span>
                                ) : null}
                                {item.target_created_by_display_name ? (
                                  <span className="text-xs text-muted">
                                    Người nhập: {item.target_created_by_display_name}
                                  </span>
                                ) : null}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <StatusBadge
                                  tone={
                                    item.target_intake_confirmation_status === "CONFIRMED"
                                      ? "success"
                                      : "warning"
                                  }
                                >
                                  {targetStatusLabel || "Chờ xác nhận"}
                                </StatusBadge>
                              </div>
                            </li>
                          ) : null}
                        </ul>
                      ) : null}

                      {item.hold_status === "OPEN" &&
                      item.resolution_note &&
                      !isInternalReminderNote(item.resolution_note) ? (
                        <p
                          data-testid={`worker-review-hold-open-note-${item.hold_id}`}
                          className="text-xs text-muted"
                        >
                          Ghi chú giữ chờ: {item.resolution_note}
                        </p>
                      ) : null}

                      {item.hold_status === "RESOLVED" ? (
                        <p className="text-xs text-muted">
                          Người xử lý: {resolvedActorLabel}
                          {item.resolved_at ? ` · ${formatVnDateTime(item.resolved_at)}` : ""}
                          {item.resolution_note ? ` · Ghi chú: ${item.resolution_note}` : ""}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      ) : null}

      <Dialog.Root
        open={activeHold !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !submitting) {
            setActiveHold(null);
            setSubmitError(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay
            className="fixed inset-0 z-40 bg-[var(--backdrop)] backdrop-blur-[7px]"
            data-ui-overlay-motion="true"
          />
          <Dialog.Content
            data-testid="worker-review-hold-resolve-dialog"
            data-ui-dialog-motion="true"
            onCloseAutoFocus={(event) => {
              const opener = openerRef.current;
              if (opener && opener.isConnected) {
                event.preventDefault();
                opener.focus();
              }
            }}
            className={`fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] ${
              activeIsLegacyHold ? "max-w-2xl" : "max-w-lg"
            } -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-border border-t-2 border-t-primary bg-surface text-foreground shadow-[var(--shadow-dialog)] outline-none`}
          >
            {activeHold ? (
              <form
                className="flex min-h-0 w-full flex-col"
                onSubmit={(event) => void submitResolve(event)}
              >
                <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border bg-surface px-4 py-4">
                  <div>
                    <Dialog.Title className="text-lg font-semibold text-navy">
                      {activeIsLegacyHold
                        ? "Xác minh & gắn hồ sơ gốc (Hồ sơ cũ)"
                        : activeIsTransferHold
                          ? "Xử lý chuyển dự án"
                          : "Xử lý đối chiếu hồ sơ"}
                    </Dialog.Title>
                    <Dialog.Description className="mt-1 text-xs text-muted">
                      {formatHoldReasonLabel(activeHold.hold_reason)}
                      {activeHold.national_id
                        ? ` · CCCD ${activeHold.national_id}`
                        : activeHold.national_id_masked
                          ? ` · CCCD ${activeHold.national_id_masked}`
                          : ""}
                      {activeHold.worker_code ? ` · ${activeHold.worker_code}` : ""}
                      {activeHold.worker_display_name ? ` · ${activeHold.worker_display_name}` : ""}
                    </Dialog.Description>
                  </div>
                  <button
                    type="button"
                    aria-label="Đóng hộp thoại xử lý đối chiếu"
                    disabled={submitting}
                    className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-lg text-muted hover:bg-muted/10"
                    onClick={() => setActiveHold(null)}
                  >
                    ×
                  </button>
                </header>

                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-surface-muted px-4 py-4">
                  {activeIsTransferHold && activeHold.target_entry_id !== null ? (() => {
                    const targetEntryId = activeHold.target_entry_id;
                    const canCancelTarget =
                      activeHold.target_intake_confirmation_status === "PENDING" &&
                      typeof activeHold.target_submission_id === "string" &&
                      UUID_RE.test(activeHold.target_submission_id);
                    const isCancelTargetOpen =
                      inlineCancelPendingSource?.entry_id === targetEntryId;
                    const targetAsSource: ReviewHoldSourceEntry = {
                      entry_id: targetEntryId,
                      submission_id: activeHold.target_submission_id ?? null,
                      employee_code: activeHold.target_employee_code,
                      project_id: activeHold.target_project_id,
                      project_name: activeHold.target_project_name,
                      first_work_date: activeHold.target_first_work_date ?? null,
                      intake_confirmation_status: activeHold.target_intake_confirmation_status,
                      latest_status: "ON",
                      voided: false,
                    };
                    return (
                      <div
                        className="space-y-2 rounded-xl border border-primary/30 bg-surface p-3 text-xs"
                        data-testid="worker-review-hold-dialog-target"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <span className="font-semibold uppercase tracking-wide text-[11px] text-primary">
                              Dự án mới đang chờ xác nhận tiếp nhận
                            </span>
                            <p className="mt-1 text-sm font-semibold text-foreground">
                              {activeHold.target_project_name ?? "Dự án mới"}
                            </p>
                            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-muted">
                              {activeHold.target_employee_code ? (
                                <span className="font-mono">
                                  Mã đợt: {activeHold.target_employee_code}
                                </span>
                              ) : null}
                              {activeHold.target_first_work_date ? (
                                <span className="font-mono">
                                  Vào làm: {formatVnDate(activeHold.target_first_work_date)}
                                </span>
                              ) : null}
                              {activeHold.target_created_by_display_name ? (
                                <span>Người nhập: {activeHold.target_created_by_display_name}</span>
                              ) : null}
                            </div>
                          </div>
                          {canCancelTarget ? (
                            <button
                              type="button"
                              data-testid="worker-review-hold-cancel-target-btn"
                              className={buttonClasses({ variant: "secondary", size: "sm" })}
                              disabled={submitting || inlineActionBusy}
                              onClick={() =>
                                isCancelTargetOpen
                                  ? setInlineCancelPendingSource(null)
                                  : openInlineCancelPending(targetAsSource)
                              }
                            >
                              {isCancelTargetOpen ? "Đóng" : "Hủy đợt mới này"}
                            </button>
                          ) : null}
                        </div>
                        {isCancelTargetOpen ? (
                          <div
                            data-testid="worker-review-hold-inline-cancel-target-form"
                            className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-50/70 p-2.5 dark:bg-amber-950/30"
                          >
                            <label className="flex flex-col gap-1 text-xs font-medium text-navy">
                              Lý do hủy đợt mới (nếu NLĐ ở lại dự án cũ / không vào làm)
                              <input
                                type="text"
                                data-testid="worker-review-hold-inline-cancel-reason"
                                className={inputClass}
                                maxLength={500}
                                disabled={inlineActionBusy}
                                value={inlineCancelPendingReason}
                                onChange={(event) => {
                                  setInlineCancelPendingReason(event.target.value);
                                  setInlineActionError(null);
                                }}
                              />
                            </label>
                            {inlineActionError ? (
                              <p
                                role="alert"
                                data-testid="worker-review-hold-inline-error"
                                className="rounded-md border border-red-500/40 bg-red-50 px-2.5 py-1.5 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300"
                              >
                                {inlineActionError}
                              </p>
                            ) : null}
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                className={secondaryBtn}
                                disabled={inlineActionBusy}
                                onClick={() => {
                                  setInlineCancelPendingSource(null);
                                  setInlineActionError(null);
                                }}
                              >
                                Quay lại
                              </button>
                              <button
                                type="button"
                                data-testid="worker-review-hold-cancel-pending-confirm-btn"
                                className={primaryBtn}
                                disabled={inlineActionBusy}
                                onClick={() => void submitInlineCancelPendingSource()}
                              >
                                {inlineActionBusy
                                  ? "Đang hủy đợt mới…"
                                  : "Xác nhận hủy đợt mới"}
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })() : null}

                  {!activeIsLegacyHold && activeDialogSources.length > 0 ? (
                    <div className="space-y-3" data-testid="worker-review-hold-dialog-sources">
                      {confirmedActiveOnSources.length > 0 ? (
                        <div className="flex flex-col gap-1.5">
                          <span className="text-xs font-medium text-muted">
                            Dự án cũ đang làm chính thức — BoD có thể Cho nghỉ ngay hoặc gửi nhắc
                            QLDA ({confirmedActiveOnSources.length})
                          </span>
                          <ul className={styles.sourceList}>
                            {confirmedActiveOnSources.map((source) => {
                              const badge = reviewHoldSourceBadge(source);
                              const isReminded =
                                activeHold.target_transfer_source_entry_id === source.entry_id;
                              const isOffboardOpen =
                                inlineOffboardSource?.entry_id === source.entry_id;
                              const canDirectOffboard =
                                typeof source.entry_version === "number" &&
                                Number.isSafeInteger(source.entry_version) &&
                                source.entry_version >= 1;
                              return (
                                <li
                                  key={source.entry_id}
                                  className="flex flex-col gap-2 rounded-lg border border-border/80 bg-surface px-3 py-2"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className={styles.sourceMeta}>
                                      <strong className="text-foreground">
                                        {source.project_name ?? source.project_id ?? "Không rõ dự án"}
                                      </strong>
                                      {source.employee_code ? (
                                        <span className="font-mono text-xs text-muted">
                                          Mã đợt: {source.employee_code}
                                        </span>
                                      ) : null}
                                      {source.first_work_date ? (
                                        <span className="font-mono text-xs text-muted">
                                          Vào làm: {formatVnDate(source.first_work_date)}
                                        </span>
                                      ) : null}
                                      {source.created_by_display_name ? (
                                        <span className="text-xs text-muted">
                                          Người nhập: {source.created_by_display_name}
                                        </span>
                                      ) : null}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                                      {isReminded ? (
                                        <StatusBadge tone="info">Đã nhắc QLDA</StatusBadge>
                                      ) : null}
                                      {activeIsTransferHold && canDirectOffboard ? (
                                        <button
                                          type="button"
                                          data-testid={`worker-review-hold-offboard-source-${source.entry_id}`}
                                          className={buttonClasses({
                                            variant: isOffboardOpen ? "secondary" : "primary",
                                            size: "sm",
                                          })}
                                          disabled={submitting || inlineActionBusy}
                                          onClick={() =>
                                            isOffboardOpen
                                              ? setInlineOffboardSource(null)
                                              : openInlineOffboard(source)
                                          }
                                        >
                                          {isOffboardOpen ? "Đóng form" : "Cho nghỉ ngay"}
                                        </button>
                                      ) : null}
                                    </div>
                                  </div>
                                  {isOffboardOpen ? (
                                    <div
                                      data-testid="worker-review-hold-inline-offboard-form"
                                      className="mt-1 space-y-2.5 rounded-lg border border-primary/30 bg-surface-muted p-3"
                                    >
                                      <div className="grid gap-2.5 sm:grid-cols-2">
                                        <label className="flex flex-col gap-1 text-xs font-medium text-navy">
                                          Ngày nghỉ tại dự án cũ
                                          <DdmmDateInput
                                            ariaLabel="Ngày nghỉ tại dự án cũ"
                                            className={inputClass}
                                            value={inlineOffboardDate}
                                            disabled={inlineActionBusy}
                                            onCommit={(iso) => {
                                              setInlineOffboardDate(iso);
                                              setInlineActionError(null);
                                            }}
                                          />
                                        </label>
                                        <label className="flex flex-col gap-1 text-xs font-medium text-navy">
                                          Lý do nghỉ
                                          <input
                                            type="text"
                                            data-testid="worker-review-hold-inline-offboard-reason"
                                            className={inputClass}
                                            maxLength={500}
                                            disabled={inlineActionBusy}
                                            value={inlineOffboardReason}
                                            onChange={(event) => {
                                              setInlineOffboardReason(event.target.value);
                                              setInlineActionError(null);
                                            }}
                                          />
                                        </label>
                                      </div>
                                      <p className="text-[11px] text-muted">
                                        Ngày nghỉ phải nhỏ hơn hoặc bằng ngày vào dự án mới để không
                                        trùng thời gian làm việc.
                                      </p>
                                      {inlineActionError ? (
                                        <p
                                          role="alert"
                                          data-testid="worker-review-hold-inline-error"
                                          className="rounded-md border border-red-500/40 bg-red-50 px-2.5 py-1.5 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300"
                                        >
                                          {inlineActionError}
                                        </p>
                                      ) : null}
                                      <div className="flex justify-end gap-2">
                                        <button
                                          type="button"
                                          className={secondaryBtn}
                                          disabled={inlineActionBusy}
                                          onClick={() => {
                                            setInlineOffboardSource(null);
                                            setInlineActionError(null);
                                          }}
                                        >
                                          Hủy
                                        </button>
                                        <button
                                          type="button"
                                          data-testid="worker-review-hold-offboard-confirm-btn"
                                          className={primaryBtn}
                                          disabled={inlineActionBusy}
                                          onClick={() => void submitInlineOffboardSource()}
                                        >
                                          {inlineActionBusy
                                            ? "Đang cho nghỉ…"
                                            : "Xác nhận cho nghỉ"}
                                        </button>
                                      </div>
                                    </div>
                                  ) : null}
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      ) : null}

                      {pendingOtherDialogSources.length > 0 ? (
                        <div className="flex flex-col gap-1.5">
                          <span className="text-xs font-medium text-amber-800 dark:text-amber-200">
                            Đợt chờ xác nhận khác — không báo nghỉ, bấm Hủy đợt chờ nếu NLĐ không đi
                            làm ({pendingOtherDialogSources.length})
                          </span>
                          <ul className={styles.sourceList}>
                            {pendingOtherDialogSources.map((source) => {
                              const badge = reviewHoldSourceBadge(source);
                              const isCancelOpen =
                                inlineCancelPendingSource?.entry_id === source.entry_id;
                              const canDirectCancel =
                                typeof source.submission_id === "string" &&
                                UUID_RE.test(source.submission_id);
                              return (
                                <li
                                  key={source.entry_id}
                                  className="flex flex-col gap-2 rounded-lg border border-border/80 bg-surface px-3 py-2"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className={styles.sourceMeta}>
                                      <strong className="text-foreground">
                                        {source.project_name ?? source.project_id ?? "Không rõ dự án"}
                                      </strong>
                                      {source.employee_code ? (
                                        <span className="font-mono text-xs text-muted">
                                          Mã đợt: {source.employee_code}
                                        </span>
                                      ) : null}
                                      {source.first_work_date ? (
                                        <span className="font-mono text-xs text-muted">
                                          Vào làm: {formatVnDate(source.first_work_date)}
                                        </span>
                                      ) : null}
                                      {source.created_by_display_name ? (
                                        <span className="text-xs text-muted">
                                          Người nhập: {source.created_by_display_name}
                                        </span>
                                      ) : null}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                                      {activeIsTransferHold && canDirectCancel ? (
                                        <button
                                          type="button"
                                          data-testid={`worker-review-hold-cancel-pending-${source.entry_id}`}
                                          className={buttonClasses({
                                            variant: "secondary",
                                            size: "sm",
                                          })}
                                          disabled={submitting || inlineActionBusy}
                                          onClick={() =>
                                            isCancelOpen
                                              ? setInlineCancelPendingSource(null)
                                              : openInlineCancelPending(source)
                                          }
                                        >
                                          {isCancelOpen ? "Đóng" : "Hủy đợt chờ"}
                                        </button>
                                      ) : source.employee_code ? (
                                        <Link
                                          href={`/direct-entry/workers?scope=all&search=${encodeURIComponent(source.employee_code)}`}
                                          className={secondaryBtn}
                                          onClick={() => setActiveHold(null)}
                                        >
                                          Mở đợt chờ
                                        </Link>
                                      ) : null}
                                    </div>
                                  </div>
                                  {isCancelOpen ? (
                                    <div
                                      data-testid="worker-review-hold-inline-cancel-form"
                                      className="mt-1 space-y-2.5 rounded-lg border border-amber-500/40 bg-amber-50/70 p-3 dark:bg-amber-950/30"
                                    >
                                      <label className="flex flex-col gap-1 text-xs font-medium text-navy">
                                        Lý do hủy đợt chờ
                                        <input
                                          type="text"
                                          data-testid="worker-review-hold-inline-cancel-reason"
                                          className={inputClass}
                                          maxLength={500}
                                          disabled={inlineActionBusy}
                                          value={inlineCancelPendingReason}
                                          onChange={(event) => {
                                            setInlineCancelPendingReason(event.target.value);
                                            setInlineActionError(null);
                                          }}
                                        />
                                      </label>
                                      {inlineActionError ? (
                                        <p
                                          role="alert"
                                          data-testid="worker-review-hold-inline-error"
                                          className="rounded-md border border-red-500/40 bg-red-50 px-2.5 py-1.5 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300"
                                        >
                                          {inlineActionError}
                                        </p>
                                      ) : null}
                                      <div className="flex justify-end gap-2">
                                        <button
                                          type="button"
                                          className={secondaryBtn}
                                          disabled={inlineActionBusy}
                                          onClick={() => {
                                            setInlineCancelPendingSource(null);
                                            setInlineActionError(null);
                                          }}
                                        >
                                          Quay lại
                                        </button>
                                        <button
                                          type="button"
                                          data-testid="worker-review-hold-cancel-pending-confirm-btn"
                                          className={primaryBtn}
                                          disabled={inlineActionBusy}
                                          onClick={() => void submitInlineCancelPendingSource()}
                                        >
                                          {inlineActionBusy
                                            ? "Đang hủy đợt chờ…"
                                            : "Xác nhận hủy đợt chờ"}
                                        </button>
                                      </div>
                                    </div>
                                  ) : null}
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      ) : null}

                      {confirmedActiveOnSources.length === 0 &&
                      pendingOtherDialogSources.length === 0 ? (
                        <div className="flex flex-col gap-1.5">
                          <span className="text-xs font-medium text-muted">
                            Dự án liên quan ({activeDialogSources.length})
                          </span>
                          <ul className={styles.sourceList}>
                            {activeDialogSources.map((source) => {
                              const badge = reviewHoldSourceBadge(source);
                              return (
                                <li key={source.entry_id} className={styles.sourceRow}>
                                  <div className={styles.sourceMeta}>
                                    <strong className="text-foreground">
                                      {source.project_name ?? source.project_id ?? "Không rõ dự án"}
                                    </strong>
                                    {source.employee_code ? (
                                      <span className="font-mono text-xs text-muted">
                                        Mã đợt: {source.employee_code}
                                      </span>
                                    ) : null}
                                    {source.first_work_date ? (
                                      <span className="font-mono text-xs text-muted">
                                        Vào làm: {formatVnDate(source.first_work_date)}
                                      </span>
                                    ) : null}
                                  </div>
                                  <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {!activeIsTransferHold ? (
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor={resolutionSelectId} className="text-sm font-medium text-navy">
                        Cách xử lý
                      </label>
                      <select
                        id={resolutionSelectId}
                        data-testid="worker-review-hold-resolution-select"
                        className={inputClass}
                        value={resolution}
                        disabled={submitting}
                        onChange={(event) =>
                          handleResolutionChange(event.target.value as ReviewHoldResolution)
                        }
                      >
                        {availableResolutions.map((option) => {
                          const optionDisabled =
                            option === "ASSIGN_SOURCE" && assignableSources.length === 0;
                          return (
                            <option key={option} value={option} disabled={optionDisabled}>
                              {REVIEW_HOLD_RESOLUTION_LABELS[option]}
                            </option>
                          );
                        })}
                      </select>
                    </div>
                  ) : null}

                  {resolution === "RECONCILE_MERGE" ? (
                    <div
                      className="space-y-4"
                      data-testid="worker-review-hold-legacy-merge-section"
                    >
                      <div className="flex flex-col gap-1.5">
                        <span className="text-sm font-medium text-navy">
                          1. Chọn các đợt đã xác minh thuộc cùng NLĐ ({selectedMergeEntryIds.length}
                          /{activeHold.source_entries.length})
                        </span>
                        <ul className={styles.sourceList}>
                          {activeHold.source_entries.map((source) => {
                            const badge = reviewHoldSourceBadge(source);
                            const alreadyLinked = Boolean(source.worker_id);
                            const disabledEntry = submitting || source.voided || alreadyLinked;
                            const isChecked = selectedMergeEntryIds.includes(source.entry_id);
                            return (
                              <li key={source.entry_id} className={styles.mergeEntryRow}>
                                <div className={styles.mergeEntryTop}>
                                  <label className="flex min-w-0 flex-1 items-start gap-2 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      data-testid={`worker-review-hold-merge-entry-${source.entry_id}`}
                                      className="mt-0.5 size-4 shrink-0 accent-primary"
                                      checked={isChecked}
                                      disabled={disabledEntry}
                                      onChange={(event) => {
                                        const checked = event.target.checked;
                                        toggleMergeEntryId(source.entry_id, checked);
                                      }}
                                    />
                                    <span className="min-w-0">
                                      <strong className="text-foreground">
                                        {source.display_name || "Chưa rõ họ tên"}
                                      </strong>{" "}
                                      <span className="text-xs text-muted">
                                        ·{" "}
                                        {source.project_name ??
                                          source.project_id ??
                                          "Không rõ dự án"}
                                      </span>
                                      {source.employee_code ? (
                                        <span className="ml-1 font-mono text-xs text-muted">
                                          (Mã đợt: {source.employee_code})
                                        </span>
                                      ) : null}
                                    </span>
                                  </label>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                                    {alreadyLinked ? (
                                      <StatusBadge tone="neutral">Đã gắn hồ sơ</StatusBadge>
                                    ) : null}
                                    {!source.voided ? (
                                      <button
                                        type="button"
                                        data-testid={`worker-review-hold-copy-entry-${source.entry_id}`}
                                        className={secondaryBtn}
                                        disabled={submitting}
                                        onClick={() => applyEpisodeToMergeForm(source)}
                                      >
                                        Lấy thông tin từ đợt này
                                      </button>
                                    ) : null}
                                  </div>
                                </div>
                                <div className={styles.sourceDetails}>
                                  <span>Ngày sinh: {formatVnDate(source.date_of_birth)}</span>
                                  <span>Giới tính: {genderUiLabel(source.gender) || "—"}</span>
                                  <span>SĐT: {source.phone || "—"}</span>
                                  <span>Vào làm: {formatVnDate(source.first_work_date)}</span>
                                  {source.address ? <span>Địa chỉ: {source.address}</span> : null}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <span className="text-sm font-medium text-navy">
                          2. Chế độ gắn hồ sơ gốc
                        </span>
                        {activeHold.hold_status === "OPEN" &&
                        activeHold.existing_canonical_worker_id ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusBadge
                              tone="info"
                              dataTestId="worker-review-hold-dialog-existing-canonical-badge"
                            >
                              {activeHold.existing_canonical_worker_code
                                ? `Đã có hồ sơ gốc ${activeHold.existing_canonical_worker_code}`
                                : "Đã có hồ sơ gốc"}
                            </StatusBadge>
                            <span className="text-xs text-muted">
                              Đã chọn sẵn hồ sơ gốc khớp CCCD để gắn ngay các đợt còn lại.
                            </span>
                          </div>
                        ) : null}
                        <div className={styles.modeToggle}>
                          <label className={styles.modeOption}>
                            <input
                              type="radio"
                              name="legacy-merge-profile-mode"
                              data-testid="worker-review-hold-mode-create-new"
                              checked={profileMode === "CREATE_NEW"}
                              disabled={submitting}
                              onChange={() => {
                                setProfileMode("CREATE_NEW");
                                if (activeHold && dirtyMergeFields.size === 0) {
                                  setMergeForm(
                                    computeLegacyMergeFieldProposals(
                                      activeHold,
                                      selectedMergeEntryIds,
                                    ).fields,
                                  );
                                }
                                setSubmitError(null);
                              }}
                            />
                            <span>Tạo hồ sơ gốc mới (NLD-)</span>
                          </label>
                          <label className={styles.modeOption}>
                            <input
                              type="radio"
                              name="legacy-merge-profile-mode"
                              data-testid="worker-review-hold-mode-use-existing"
                              checked={profileMode === "USE_EXISTING"}
                              disabled={submitting}
                              onChange={() => {
                                setProfileMode("USE_EXISTING");
                                if (dirtyMergeFields.size === 0) {
                                  setMergeForm(EMPTY_LEGACY_MERGE_FORM);
                                }
                                setSubmitError(null);
                              }}
                            />
                            <span>Gắn vào hồ sơ gốc đã có</span>
                          </label>
                        </div>
                      </div>

                      {profileMode === "USE_EXISTING" ? (
                        <div className="space-y-2 rounded-lg border border-border bg-surface p-3">
                          <div className="flex flex-wrap items-end gap-2">
                            <div className="min-w-0 flex-1">
                              <label className="text-xs font-medium text-muted">
                                Tìm hồ sơ gốc (Tên / CCCD / NLD-)
                              </label>
                              <input
                                type="text"
                                data-testid="worker-review-hold-existing-search-input"
                                className={inputClass}
                                value={existingSearchQuery}
                                disabled={submitting || existingSearchBusy}
                                placeholder="Nhập tên, CCCD hoặc mã NLD-…"
                                onChange={(event) => setExistingSearchQuery(event.target.value)}
                              />
                            </div>
                            <button
                              type="button"
                              data-testid="worker-review-hold-existing-search-btn"
                              className={secondaryBtn}
                              disabled={
                                submitting || existingSearchBusy || !existingSearchQuery.trim()
                              }
                              onClick={() => void searchExistingProfilesForMerge()}
                            >
                              {existingSearchBusy ? "Đang tìm…" : "Tìm hồ sơ"}
                            </button>
                          </div>

                          {existingSearchError ? (
                            <p className="text-xs text-red-700 dark:text-red-300">
                              {existingSearchError}
                            </p>
                          ) : null}

                          {existingSearchResults !== null ? (
                            existingSearchResults.length === 0 ? (
                              <p className="text-xs text-muted">
                                Không tìm thấy hồ sơ gốc phù hợp.
                              </p>
                            ) : (
                              <ul className={styles.sourceList}>
                                {existingSearchResults.map((worker) => (
                                  <li key={worker.worker_id} className={styles.sourceRow}>
                                    <div className={styles.sourceMeta}>
                                      <strong className="text-foreground">
                                        {worker.display_name}
                                      </strong>
                                      <span className="font-mono text-xs text-muted">
                                        {worker.worker_code}
                                      </span>
                                      <span className="font-mono text-xs text-muted">
                                        {worker.national_id ?? worker.national_id_masked ?? "—"}
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      data-testid={`worker-review-hold-pick-existing-${worker.worker_id}`}
                                      className={secondaryBtn}
                                      onClick={() => {
                                        setExistingWorkerId(worker.worker_id);
                                        setExistingWorkerLabel(
                                          `${worker.worker_code} · ${worker.display_name}`,
                                        );
                                        setSubmitError(null);
                                      }}
                                    >
                                      Chọn
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            )
                          ) : null}

                          <div className="flex flex-col gap-1">
                            <label
                              htmlFor={existingWorkerIdInputId}
                              className="text-xs font-medium text-muted"
                            >
                              Mã UUID hồ sơ gốc đã chọn
                              {existingWorkerLabel ? ` (${existingWorkerLabel})` : ""}
                            </label>
                            <input
                              id={existingWorkerIdInputId}
                              type="text"
                              data-testid="worker-review-hold-existing-worker-id"
                              className={`${inputClass} font-mono text-xs`}
                              value={existingWorkerId}
                              disabled={submitting}
                              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                              onChange={(event) => {
                                setExistingWorkerId(event.target.value);
                                setExistingWorkerLabel(null);
                                setSubmitError(null);
                              }}
                            />
                          </div>
                        </div>
                      ) : null}

                      <div className="flex flex-col gap-2">
                        <span className="text-sm font-medium text-navy">
                          3. Thông tin hồ sơ gốc đã xác minh
                        </span>
                        <div className={styles.mergeFormGrid}>
                          {(
                            [
                              ["display_name", "Họ và tên" + (profileMode === "CREATE_NEW" ? " *" : " (tùy chọn)")],
                              ["date_of_birth", "Ngày sinh (DD/MM/YYYY)"],
                              ["gender", "Giới tính"],
                              ["phone", "Số điện thoại"],
                              ["national_id_issued_at", "Ngày cấp CCCD (DD/MM/YYYY)"],
                              ["national_id_issued_place", "Nơi cấp CCCD"],
                              ["address", "Địa chỉ"],
                            ] as const
                          ).map(([fieldKey, labelText]) => {
                            const hint =
                              profileMode === "CREATE_NEW" && !dirtyMergeFields.has(fieldKey)
                                ? formatProposalSourceHint(activeLegacyProposals?.provenance[fieldKey])
                                : null;
                            const fullSpan = fieldKey === "address" ? ` ${styles.mergeFormFull}` : "";
                            return (
                              <label
                                key={fieldKey}
                                className={`flex flex-col gap-1 text-xs font-medium text-muted${fullSpan}`}
                              >
                                <span>{labelText}</span>
                                {fieldKey === "display_name" ? (
                                  <input
                                    type="text"
                                    data-testid="worker-review-hold-merge-display-name"
                                    className={inputClass}
                                    value={mergeForm.display_name}
                                    disabled={submitting}
                                    placeholder="Nguyễn Văn A"
                                    onChange={(event) =>
                                      editMergeField("display_name", event.target.value)
                                    }
                                  />
                                ) : fieldKey === "date_of_birth" ? (
                                  <DdmmDateInput
                                    ariaLabel="Ngày sinh"
                                    className={inputClass}
                                    value={mergeForm.date_of_birth}
                                    disabled={submitting}
                                    onCommit={(iso) => editMergeField("date_of_birth", iso)}
                                  />
                                ) : fieldKey === "gender" ? (
                                  <select
                                    data-testid="worker-review-hold-merge-gender"
                                    className={inputClass}
                                    value={mergeForm.gender}
                                    disabled={submitting}
                                    onChange={(event) =>
                                      editMergeField(
                                        "gender",
                                        normalizeGenderOption(event.target.value),
                                      )
                                    }
                                  >
                                    <option value="">— Chọn —</option>
                                    <option value="MALE">Nam</option>
                                    <option value="FEMALE">Nữ</option>
                                    <option value="OTHER">Khác</option>
                                  </select>
                                ) : fieldKey === "phone" ? (
                                  <input
                                    type="tel"
                                    data-testid="worker-review-hold-merge-phone"
                                    className={inputClass}
                                    value={mergeForm.phone}
                                    disabled={submitting}
                                    placeholder="09xxxxxxxx"
                                    onChange={(event) =>
                                      editMergeField("phone", event.target.value)
                                    }
                                  />
                                ) : fieldKey === "national_id_issued_at" ? (
                                  <DdmmDateInput
                                    ariaLabel="Ngày cấp CCCD"
                                    className={inputClass}
                                    value={mergeForm.national_id_issued_at}
                                    disabled={submitting}
                                    onCommit={(iso) =>
                                      editMergeField("national_id_issued_at", iso)
                                    }
                                  />
                                ) : fieldKey === "national_id_issued_place" ? (
                                  <input
                                    type="text"
                                    data-testid="worker-review-hold-merge-issued-place"
                                    className={inputClass}
                                    value={mergeForm.national_id_issued_place}
                                    disabled={submitting}
                                    placeholder="Cục Cảnh sát QLHC về TTXH"
                                    onChange={(event) =>
                                      editMergeField(
                                        "national_id_issued_place",
                                        event.target.value,
                                      )
                                    }
                                  />
                                ) : (
                                  <input
                                    type="text"
                                    data-testid="worker-review-hold-merge-address"
                                    className={inputClass}
                                    value={mergeForm.address}
                                    disabled={submitting}
                                    placeholder="Số nhà, xã/phường, tỉnh/thành…"
                                    onChange={(event) =>
                                      editMergeField("address", event.target.value)
                                    }
                                  />
                                )}
                                {hint ? (
                                  <span
                                    data-testid={`worker-review-hold-merge-source-${fieldKey}`}
                                    className="text-[11px] font-normal text-muted"
                                  >
                                    {hint}
                                  </span>
                                ) : null}
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  ) : resolution === "ASSIGN_SOURCE" ? (
                    <div className="flex flex-col gap-1.5">
                      {assignableSources.length > 1 ? (
                        <>
                          <label htmlFor={sourceSelectId} className="text-sm font-medium text-navy">
                            Chọn dự án cũ đang làm để nhắc QLDA báo nghỉ
                          </label>
                          <select
                            id={sourceSelectId}
                            data-testid="worker-review-hold-source-select"
                            className={inputClass}
                            value={selectedSourceEntryId}
                            disabled={submitting}
                            onChange={(event) => {
                              setSelectedSourceEntryId(event.target.value);
                              setSubmitError(null);
                            }}
                          >
                            {assignableSources.map((source) => {
                              const badge = reviewHoldSourceBadge(source);
                              const labelParts = [
                                source.project_name ?? source.project_id ?? "Không rõ dự án",
                                source.employee_code ?? source.entry_id.slice(0, 8),
                                formatVnDate(source.first_work_date),
                                badge.label,
                              ];
                              const wouldCreateCycle = source.would_create_cycle === true;
                              return (
                                <option
                                  key={source.entry_id}
                                  value={source.entry_id}
                                  disabled={wouldCreateCycle}
                                >
                                  {`${labelParts.join(" · ")}${wouldCreateCycle ? " (tạo vòng phụ thuộc)" : ""}`}
                                </option>
                              );
                            })}
                          </select>
                        </>
                      ) : null}
                      {selectedSourceEntry ? (
                        <p
                          data-testid="worker-review-hold-transfer-action-hint"
                          className="rounded-lg border border-border bg-surface p-3 text-xs leading-relaxed text-muted"
                        >
                          {selectedSourceEntry.latest_status?.toUpperCase() === "OFF" ? (
                            <>
                              Dự án cũ đã báo nghỉ. Bấm nút bên dưới để xác nhận đợt làm việc tại{" "}
                              <strong>{activeHold.target_project_name ?? "dự án mới"}</strong>.
                            </>
                          ) : (
                            <>
                              Bấm <strong>Cho nghỉ ngay</strong> ở dự án cũ phía trên để chủ động
                              chốt nghỉ luôn tại đây, hoặc bấm{" "}
                              <strong>
                                {selectedSourceAlreadyReminded
                                  ? "Gửi nhắc lại QLDA"
                                  : "Gửi nhắc QLDA báo nghỉ"}
                              </strong>{" "}
                              cho QLDA{" "}
                              <strong>
                                {selectedSourceEntry.project_name ??
                                  selectedSourceEntry.project_id ??
                                  "dự án cũ"}
                              </strong>
                              . Phiếu vẫn giữ trong <strong>Chờ xử lý</strong> cho đến khi dự án cũ
                              báo nghỉ xong.
                            </>
                          )}
                        </p>
                      ) : assignableSources.length > 0 ? (
                        <p className="text-xs text-muted">
                          Các dự án cũ hiện có đều tạo vòng phụ thuộc nên không thể gửi nhắc.
                        </p>
                      ) : null}
                    </div>
                  ) : resolution === "KEPT_PENDING" && activeIsTransferHold ? (
                    <p
                      data-testid="worker-review-hold-confirm-disabled-hint"
                      className="rounded-lg border border-amber-500/40 bg-amber-50 p-3 text-xs leading-relaxed text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
                    >
                      Không còn dự án cũ đang làm chính thức để gửi nhắc báo nghỉ. Hãy mở{" "}
                      <strong>đợt chờ xác nhận</strong> không đúng ở trên để bấm{" "}
                      <strong>Hủy đợt chờ</strong> — sau khi hủy, hệ thống tự xác nhận dự án còn
                      lại.
                    </p>
                  ) : resolution === "KEPT_PENDING" ? (
                    <p
                      data-testid="worker-review-hold-kept-pending-hint"
                      className="rounded-lg border border-border bg-surface p-3 text-xs leading-relaxed text-muted"
                    >
                      Hồ sơ chưa bị đóng và vẫn giữ trong danh sách <strong>Chờ xử lý</strong> kèm
                      ghi chú bạn nhập bên dưới.
                    </p>
                  ) : resolution === "CONFIRMED_TARGET" && activeHold.target_entry_id !== null ? (
                    <div
                      data-testid="worker-review-hold-confirm-target-summary"
                      className="rounded-lg border border-emerald-500/40 bg-emerald-50 p-3 text-xs leading-relaxed text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
                    >
                      <p className="font-semibold">
                        Xác nhận đợt mới hợp lệ tại {activeHold.target_project_name ?? "dự án mới"}
                      </p>
                      <p className="mt-0.5">
                        Không còn dự án cũ nào đang làm. Bấm xác nhận để mở khóa đợt làm việc mới và
                        đóng mục chờ này.
                      </p>
                    </div>
                  ) : resolution === "RESOLVED" && activeHold.target_entry_id !== null ? (
                    <label className="flex items-start gap-2 rounded-lg border border-border bg-surface p-3 text-sm">
                      <input
                        type="checkbox"
                        data-testid="worker-review-hold-confirm-target-checkbox"
                        className="mt-0.5 size-4 shrink-0 accent-primary"
                        checked={confirmTargetEntry}
                        disabled={confirmCheckboxDisabled}
                        onChange={(event) => setConfirmTargetEntry(event.target.checked)}
                      />
                      <span>
                        <span className="font-medium text-foreground">
                          Xác nhận tiếp nhận tại {activeHold.target_project_name ?? "dự án mới"}
                        </span>
                        <span className="mt-0.5 block text-xs text-muted">
                          Tùy chọn xác nhận đợt tiếp nhận sau khi đối chiếu xong.
                        </span>
                      </span>
                    </label>
                  ) : null}

                  {!activeIsTransferHold ? (
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor={noteId} className="text-sm font-medium text-navy">
                        Ghi chú xử lý (không bắt buộc)
                      </label>
                      <textarea
                        id={noteId}
                        data-testid="worker-review-hold-note"
                        maxLength={1000}
                        disabled={submitting}
                        placeholder="Nhập lý do hoặc kết quả kiểm tra đối chiếu…"
                        className="min-h-24 w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60"
                        value={note}
                        onChange={(event) => setNote(event.target.value)}
                      />
                    </div>
                  ) : null}

                  {submitError ? (
                    <p
                      role="alert"
                      data-testid="worker-review-hold-error"
                      className="rounded-lg border border-red-500/40 bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300"
                    >
                      {submitError}
                    </p>
                  ) : null}
                </div>

                <footer className={styles.dialogFooter}>
                  <button
                    type="button"
                    className={secondaryBtn}
                    disabled={submitting}
                    onClick={() => setActiveHold(null)}
                  >
                    {activeIsTransferHold ? "Đóng" : "Hủy"}
                  </button>
                  {!transferHasNoActionableSubmit ? (
                    <button
                      type="submit"
                      data-testid="worker-review-hold-submit"
                      className={primaryBtn}
                      disabled={submitBlocked}
                      aria-busy={submitting}
                    >
                      {submitButtonLabel}
                    </button>
                  ) : null}
                </footer>
              </form>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={autoMergeOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !autoMergeSubmitting) {
            setAutoMergeOpen(false);
            setAutoMergeSubmitError(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay
            className="fixed inset-0 z-40 bg-[var(--backdrop)] backdrop-blur-[7px]"
            data-ui-overlay-motion="true"
          />
          <Dialog.Content
            data-testid="worker-review-holds-auto-merge-dialog"
            data-ui-dialog-motion="true"
            onCloseAutoFocus={(event) => {
              const opener = autoMergeOpenerRef.current;
              if (opener && opener.isConnected) {
                event.preventDefault();
                opener.focus();
              }
            }}
            className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-border border-t-2 border-t-primary bg-surface text-foreground shadow-[var(--shadow-dialog)] outline-none"
          >
            <form
              className="flex min-h-0 w-full flex-col"
              onSubmit={(event) => void submitAutoMerge(event)}
            >
              <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border bg-surface px-4 py-4">
                <div>
                  <Dialog.Title className="text-lg font-semibold text-navy">
                    Hợp nhất tự động hồ sơ cũ
                  </Dialog.Title>
                  <Dialog.Description className="mt-1 text-xs text-muted">
                    Quét toàn bộ hàng đợi để hợp nhất các đợt cùng CCCD hợp lệ. Mỗi trường lấy giá trị hợp lệ
                    từ lần nhập gần nhất. Hồ sơ thiếu ngày sinh để trống. Các trường đã chỉnh trực tiếp trên
                    hồ sơ được giữ nguyên.
                  </Dialog.Description>
                </div>
                <button
                  type="button"
                  aria-label="Đóng hộp thoại hợp nhất tự động"
                  disabled={autoMergeSubmitting}
                  className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-lg text-muted hover:bg-muted/10"
                  onClick={() => setAutoMergeOpen(false)}
                >
                  ×
                </button>
              </header>

              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-surface-muted px-4 py-4">
                {autoMergePreviewLoading ? (
                  <p role="status" className="text-sm text-muted">
                    Đang kiểm tra toàn bộ hàng đợi hồ sơ cũ…
                  </p>
                ) : autoMergePreviewError ? (
                  <div className="space-y-2 rounded-lg border border-red-500/40 bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
                    <p role="alert">{autoMergePreviewError}</p>
                    <button
                      type="button"
                      className={secondaryBtn}
                      onClick={() => void loadAutoMergePreview()}
                    >
                      Thử lại
                    </button>
                  </div>
                ) : autoMergePreview ? (
                  <div className="space-y-3" data-testid="worker-review-holds-auto-merge-preview">
                    <div className="rounded-lg border border-border bg-surface p-3 text-sm">
                      <p className="font-medium text-foreground">
                        Tổng {autoMergePreview.total_open_legacy_holds} cụm hồ sơ cũ đang mở trên toàn
                        hàng đợi:
                      </p>
                      <ul className="mt-2 space-y-1 text-sm">
                        <li className="text-emerald-700 dark:text-emerald-300">
                          <strong>{autoMergePreview.eligible_count}</strong> cụm đủ điều kiện tự động
                          hợp nhất
                        </li>
                        <li className="text-amber-700 dark:text-amber-300">
                          <strong>{autoMergePreview.needs_manual_count}</strong> cụm còn cần xác minh
                          thủ công
                        </li>
                      </ul>

                      {autoMergePreviewSkippedSummary.length > 0 ? (
                        <div className="mt-2.5 border-t border-border pt-2">
                          <p className="text-xs font-medium text-muted">
                            Lý do các cụm cần xác minh thủ công:
                          </p>
                          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-muted">
                            {autoMergePreviewSkippedSummary.map((item) => (
                              <li key={item.label}>
                                {item.label}: {item.count} cụm
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    </div>

                    <p className="rounded-lg border border-border bg-surface p-2.5 text-xs text-muted">
                      Lưu ý: <strong>{autoMergePreview.transfer_holds_untouched_count}</strong>{" "}
                      phiếu chuyển dự án vẫn giữ nguyên luồng xác nhận hiện hành và không bị ảnh
                      hưởng.
                    </p>
                  </div>
                ) : null}

                <div className="flex flex-col gap-1.5">
                  <label htmlFor={autoMergeNoteId} className="text-sm font-medium text-navy">
                    Ghi chú hợp nhất tự động (không bắt buộc)
                  </label>
                  <textarea
                    id={autoMergeNoteId}
                    data-testid="worker-review-holds-auto-merge-note"
                    maxLength={1000}
                    disabled={autoMergePreviewLoading || autoMergeSubmitting}
                    placeholder="Nhập ghi chú kiểm tra hàng loạt nếu cần…"
                    className="min-h-20 w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60"
                    value={autoMergeNote}
                    onChange={(event) => setAutoMergeNote(event.target.value)}
                  />
                </div>

                {autoMergeSubmitError ? (
                  <p
                    role="alert"
                    data-testid="worker-review-holds-auto-merge-error"
                    className="rounded-lg border border-red-500/40 bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300"
                  >
                    {autoMergeSubmitError}
                  </p>
                ) : null}
              </div>

              <footer className={styles.dialogFooter}>
                <button
                  type="button"
                  className={secondaryBtn}
                  disabled={autoMergeSubmitting}
                  onClick={() => setAutoMergeOpen(false)}
                >
                  Đóng
                </button>
                <button
                  type="submit"
                  data-testid="worker-review-holds-auto-merge-confirm"
                  className={primaryBtn}
                  disabled={autoMergeConfirmDisabled}
                  aria-busy={autoMergeSubmitting}
                >
                  {autoMergeSubmitting ? "Đang hợp nhất…" : "Chạy hợp nhất tự động"}
                </button>
              </footer>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}

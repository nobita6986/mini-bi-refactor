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

export type ReviewHoldSourceEntry = {
  entry_id: string;
  employee_code: string | null;
  project_id: string | null;
  project_name: string | null;
  first_work_date: string | null;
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
  target_employee_code: string | null;
  target_project_id: string | null;
  target_project_name: string | null;
  target_intake_confirmation_status: "PENDING" | "CONFIRMED" | null;
  source_entry_ids: string[];
  source_entries: ReviewHoldSourceEntry[];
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
    ASSIGN_SOURCE: "Gắn đợt nguồn",
    RECONCILE_MERGE: "Xác minh & gắn hồ sơ gốc",
    CONFIRMED_TARGET: "Xác nhận tiếp nhận",
    KEPT_PENDING: "Giữ chờ xác nhận",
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

function formatHoldReasonLabel(reason: string): string {
  if (reason === "LEGACY_IDENTITY_CONFLICT") {
    return "Hồ sơ cũ trùng CCCD — cần xác minh";
  }
  if (reason === "LEGACY_MISSING_DOB") {
    return "Hồ sơ cũ thiếu ngày sinh — cần xác minh";
  }
  return reviewHoldReasonUiLabel(reason);
}

export function reviewHoldSourceBadge(
  entry: Pick<ReviewHoldSourceEntry, "latest_status" | "voided">,
): {
  label: string;
  tone: "danger" | "warning" | "success" | "neutral";
} {
  if (entry.voided) {
    return { label: "Đã hủy", tone: "danger" };
  }
  const normalized = entry.latest_status?.trim().toUpperCase();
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

  if (isTransferReviewHoldReason(item.hold_reason) && item.active_cross_project_on_count > 0) {
    parts.push(`Còn ${item.active_cross_project_on_count} đợt đang làm ở dự án khác`);
  }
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

function toIsoDateOrEmpty(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  return ISO_DATE_RE.test(trimmed) ? trimmed : "";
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
    out.push({
      entry_id: item.entry_id,
      employee_code: typeof item.employee_code === "string" ? item.employee_code : null,
      project_id: typeof item.project_id === "string" ? item.project_id : null,
      project_name: typeof item.project_name === "string" ? item.project_name : null,
      first_work_date: typeof item.first_work_date === "string" ? item.first_work_date : null,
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
    const firstAssignable = item.source_entries.find(
      (entry) => !entry.voided && !entry.would_create_cycle,
    );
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

function unanimousValue(values: Array<string | null | undefined>): string {
  const nonEmpty = values
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .filter((v) => v.length > 0);
  if (nonEmpty.length === 0) return "";
  const firstLower = nonEmpty[0].toLowerCase();
  return nonEmpty.every((v) => v.toLowerCase() === firstLower) ? nonEmpty[0] : "";
}

function buildInitialLegacyMergeForm(item: ReviewHoldItem): LegacyMergeFormState {
  const selectable = item.source_entries.filter((entry) => !entry.voided && !entry.worker_id);
  const agreedName = unanimousValue(selectable.map((entry) => entry.display_name));
  return {
    display_name: agreedName || item.worker_display_name || "",
    date_of_birth: toIsoDateOrEmpty(unanimousValue(selectable.map((entry) => entry.date_of_birth))),
    gender: normalizeGenderOption(unanimousValue(selectable.map((entry) => entry.gender))),
    phone: unanimousValue(selectable.map((entry) => entry.phone)),
    address: unanimousValue(selectable.map((entry) => entry.address)),
    national_id_issued_at: toIsoDateOrEmpty(
      unanimousValue(selectable.map((entry) => entry.national_id_issued_at)),
    ),
    national_id_issued_place: unanimousValue(
      selectable.map((entry) => entry.national_id_issued_place),
    ),
  };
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
    if (
      typeof raw.hold_id !== "string" ||
      (raw.hold_status !== "OPEN" && raw.hold_status !== "RESOLVED") ||
      typeof raw.hold_reason !== "string" ||
      !isStringArray(raw.source_entry_ids) ||
      sourceEntries === null ||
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
      target_employee_code:
        typeof raw.target_employee_code === "string" ? raw.target_employee_code : null,
      target_project_id: typeof raw.target_project_id === "string" ? raw.target_project_id : null,
      target_project_name:
        typeof raw.target_project_name === "string" ? raw.target_project_name : null,
      target_intake_confirmation_status: targetStatus,
      source_entry_ids: [...raw.source_entry_ids],
      source_entries: sourceEntries,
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

export function reviewHoldResolveErrorMessage(status: number, code?: string | null): string {
  if (code === "REVIEW_HOLD_SOURCE_CYCLE") {
    return "Không thể gắn đợt nguồn này vì sẽ tạo vòng phụ thuộc giữa các đợt chuyển dự án.";
  }
  if (code === "REVIEW_HOLD_LEGACY_UNRESOLVED") {
    return "Không thể đóng phiếu khi vẫn còn đợt làm việc chưa gắn hồ sơ gốc (NLD-).";
  }
  if (code === "REVIEW_HOLD_SOURCE_STILL_ACTIVE") {
    return "Còn đợt nguồn đang làm — hãy chọn đợt nguồn để gửi quản lý dự án cho nghỉ trước.";
  }
  if (code === "REVIEW_HOLD_TRANSFER_UNRESOLVED") {
    return "Đợt tiếp nhận mới vẫn đang chờ xác nhận và chưa có đợt nguồn — hãy gắn đợt nguồn hoặc giữ chờ xác nhận.";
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
    return "Đợt nguồn đã chọn không hợp lệ hoặc đã bị hủy. Vui lòng chọn đợt nguồn khác.";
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
  const existingWorkerIdInputId = useId();
  const openerRef = useRef<HTMLElement | null>(null);
  const loadSeqRef = useRef(0);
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

  const loadHolds = useCallback(
    async (filter: ReviewHoldStatusFilter, requestedOffset: number) => {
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
          if (seq !== loadSeqRef.current) return;
          if (response.status === 401 || response.status === 403 || response.status === 404) {
            setAccessState("hidden");
            setItems([]);
            setTotalCount(0);
            setOffset(0);
            onAccessDeniedRef.current?.();
            return;
          }
          const payload = (await response.json().catch(() => null)) as unknown;
          if (seq !== loadSeqRef.current) return;
          if (response.status !== 200) {
            setAccessState("allowed");
            setError("Không tải được danh sách hồ sơ cần đối chiếu.");
            return;
          }
          const projected = projectReviewHoldsListPage(payload);
          if (!projected) {
            setAccessState("allowed");
            setError("Dữ liệu đối chiếu trả về không đúng định dạng.");
            return;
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
            onOpenCountChangeRef.current?.(projected.total_count);
          }
          return;
        }
      } catch {
        if (seq !== loadSeqRef.current) return;
        setAccessState((current) => (current === "hidden" ? "hidden" : "allowed"));
        setError("Mất kết nối khi tải danh sách hồ sơ cần đối chiếu.");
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

  function openResolveDialog(item: ReviewHoldItem, trigger: HTMLElement | null): void {
    openerRef.current = trigger;
    const defaults = defaultReviewHoldResolution(item);
    setActiveHold(item);
    setResolution(defaults.resolution);
    setConfirmTargetEntry(defaults.confirmTargetEntry);
    setSelectedSourceEntryId(defaults.sourceEntryId);
    setNote("");
    setSubmitError(null);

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
        setMergeForm(buildInitialLegacyMergeForm(item));
      }
      setExistingSearchQuery(item.national_id ?? "");
      setExistingSearchResults(null);
      setExistingSearchError(null);
    }
  }

  function applyEpisodeToMergeForm(source: ReviewHoldSourceEntry): void {
    setMergeForm({
      display_name: source.display_name?.trim() ?? "",
      date_of_birth: toIsoDateOrEmpty(source.date_of_birth),
      gender: normalizeGenderOption(source.gender),
      phone: source.phone?.trim() ?? "",
      address: source.address?.trim() ?? "",
      national_id_issued_at: toIsoDateOrEmpty(source.national_id_issued_at),
      national_id_issued_place: source.national_id_issued_place?.trim() ?? "",
    });
    setSubmitError(null);
  }

  function toggleMergeEntryId(entryId: string, checked: boolean): void {
    setSelectedMergeEntryIds((curr) => {
      if (checked) {
        return curr.includes(entryId) ? curr : [...curr, entryId];
      }
      return curr.filter((id) => id !== entryId);
    });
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
      const firstAssignable = activeHold.source_entries.find(
        (entry) => !entry.voided && !entry.would_create_cycle,
      );
      setSelectedSourceEntryId(firstAssignable?.entry_id ?? "");
    }
    setSubmitError(null);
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
          "Còn đợt nguồn đang làm — hãy chọn đợt nguồn để gửi quản lý dự án cho nghỉ trước.",
        );
        return;
      }
      if (normalized.resolution === "ASSIGN_SOURCE") {
        const chosenSource = activeHold.source_entries.find(
          (entry) => !entry.voided && entry.entry_id === selectedSourceEntryId.trim(),
        );
        if (!chosenSource) {
          setSubmitError("Vui lòng chọn đợt nguồn cần gắn trước khi xác nhận.");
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
          (code === "REVIEW_HOLD_SOURCE_CYCLE" || code === "REVIEW_HOLD_LEGACY_UNRESOLVED") &&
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
            ? "Đã gắn đợt nguồn (đã nghỉ) và xác nhận tiếp nhận ngay cho đợt mới."
            : "Đã gắn đợt nguồn và gửi thông báo cho QLDA đợt nguồn cho nghỉ. Đợt mới tiếp tục ở trạng thái Chờ xác nhận.";
      } else if (normalized.resolution === "KEPT_PENDING" || payload.hold_status === "OPEN") {
        successTitle = "Đã lưu ghi chú và giữ hồ sơ ở trạng thái Chờ xác nhận.";
      } else if (payload.target_entry_confirmed === true) {
        successTitle = "Đã xử lý đối chiếu và xác nhận đợt tiếp nhận.";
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
  const activeHasUnlinkedLegacyEntries =
    activeHold !== null && hasUnlinkedLegacySourceEntries(activeHold);
  const assignableSources = activeHold
    ? activeHold.source_entries.filter((entry) => !entry.voided)
    : [];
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

  const submitButtonLabel = submitting
    ? "Đang lưu…"
    : resolution === "RECONCILE_MERGE"
      ? "Xác minh & gắn hồ sơ gốc"
      : resolution === "ASSIGN_SOURCE"
        ? "Gắn đợt nguồn"
        : resolution === "CONFIRMED_TARGET"
          ? "Xác nhận tiếp nhận"
          : resolution === "KEPT_PENDING"
            ? "Giữ chờ xác nhận"
            : "Xác nhận xử lý";

  const rangeStart = items.length > 0 ? offset + 1 : 0;
  const rangeEnd = offset + items.length;
  const hasPrevPage = offset > 0;
  const hasNextPage = offset + pageLimit < totalCount;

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
              <StatusBadge tone={totalCount > 0 && statusFilter === "OPEN" ? "warning" : "neutral"}>
                {statusFilter === "OPEN" ? `${totalCount} chờ xử lý` : `${totalCount} mục`}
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
              <StatusBadge tone={totalCount > 0 && statusFilter === "OPEN" ? "warning" : "neutral"}>
                {statusFilter === "OPEN" ? `${totalCount} chờ xử lý` : `${totalCount} mục`}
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
                  setStatusFilter(nextFilter);
                }}
              >
                <option value="OPEN">Chờ xử lý</option>
                <option value="RESOLVED">Đã xử lý</option>
                <option value="ALL">Tất cả</option>
              </select>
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
                  Đang hiển thị {rangeStart}–{rangeEnd} / {totalCount}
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
                {items.map((item) => {
                  const cccdDisplay = item.national_id ?? item.national_id_masked ?? "—";
                  const targetStatusLabel = intakeConfirmationStatusUiLabel(
                    item.target_intake_confirmation_status,
                  );
                  const isLegacy = isLegacyReviewHoldReason(item.hold_reason);
                  return (
                    <li
                      key={item.hold_id}
                      data-testid={`worker-review-hold-item-${item.hold_id}`}
                      className={styles.holdCard}
                    >
                      <div className={styles.holdTop}>
                        <div className={styles.badgeRow}>
                          <StatusBadge tone={item.hold_status === "OPEN" ? "warning" : "neutral"}>
                            {formatHoldReasonLabel(item.hold_reason)}
                          </StatusBadge>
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
                              {isLegacy ? "Xác minh & hợp nhất" : "Xử lý đối chiếu"}
                            </button>
                          ) : (
                            <StatusBadge tone="success">Đã xử lý</StatusBadge>
                          )}
                        </div>
                      </div>

                      <dl className={styles.metaGrid}>
                        <div>
                          <dt>CCCD</dt>
                          <dd className="font-mono">{cccdDisplay}</dd>
                        </div>
                        {!isLegacy ? (
                          <div>
                            <dt>Dự án tiếp nhận</dt>
                            <dd>
                              {item.target_project_name ?? "—"}
                              {item.target_employee_code ? ` · ${item.target_employee_code}` : ""}
                              {targetStatusLabel ? ` (${targetStatusLabel})` : ""}
                            </dd>
                          </div>
                        ) : null}
                        <div>
                          <dt>{isLegacy ? "Các đợt liên quan" : "Đợt nguồn liên quan"}</dt>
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

                      {item.source_entries.length > 0 ? (
                        <ul
                          className={styles.sourceList}
                          data-testid={`worker-review-hold-sources-${item.hold_id}`}
                        >
                          {item.source_entries.map((source) => {
                            const badge = reviewHoldSourceBadge(source);
                            const hasPersonalDetails =
                              Boolean(source.display_name) ||
                              Boolean(source.date_of_birth) ||
                              Boolean(source.gender) ||
                              Boolean(source.phone) ||
                              Boolean(source.address);
                            return (
                              <li key={source.entry_id} className={styles.sourceRow}>
                                <div className={styles.sourceMeta}>
                                  <strong className="text-foreground">
                                    {source.project_name ?? source.project_id ?? "Không rõ dự án"}
                                  </strong>
                                  {source.employee_code ? (
                                    <span className="font-mono text-xs text-muted">
                                      {source.employee_code}
                                    </span>
                                  ) : null}
                                  {source.first_work_date ? (
                                    <span className="font-mono text-xs text-muted">
                                      Vào làm: {formatVnDate(source.first_work_date)}
                                    </span>
                                  ) : null}
                                </div>
                                <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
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
                        </ul>
                      ) : null}

                      {item.hold_status === "OPEN" && item.resolution_note ? (
                        <p
                          data-testid={`worker-review-hold-open-note-${item.hold_id}`}
                          className="text-xs text-muted"
                        >
                          Ghi chú giữ chờ: {item.resolution_note}
                        </p>
                      ) : null}

                      {item.hold_status === "RESOLVED" ? (
                        <p className="text-xs text-muted">
                          Người xử lý: {item.resolved_by_display_name ?? "Không xác định"}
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
                  {!activeIsLegacyHold && activeHold.source_entries.length > 0 ? (
                    <div className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-muted">
                        Danh sách đợt nguồn ({activeHold.source_entries.length})
                      </span>
                      <ul
                        className={styles.sourceList}
                        data-testid="worker-review-hold-dialog-sources"
                      >
                        {activeHold.source_entries.map((source) => {
                          const badge = reviewHoldSourceBadge(source);
                          return (
                            <li key={source.entry_id} className={styles.sourceRow}>
                              <div className={styles.sourceMeta}>
                                <strong className="text-foreground">
                                  {source.project_name ?? source.project_id ?? "Không rõ dự án"}
                                </strong>
                                {source.employee_code ? (
                                  <span className="font-mono text-xs text-muted">
                                    {source.employee_code}
                                  </span>
                                ) : null}
                                {source.first_work_date ? (
                                  <span className="font-mono text-xs text-muted">
                                    {formatVnDate(source.first_work_date)}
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

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor={resolutionSelectId} className="text-sm font-medium text-navy">
                      Hành động xử lý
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
                          (option === "CONFIRMED_TARGET" &&
                            activeIsTransferHold &&
                            !activeHold.can_confirm_target_now) ||
                          (option === "ASSIGN_SOURCE" && assignableSources.length === 0);
                        return (
                          <option key={option} value={option} disabled={optionDisabled}>
                            {REVIEW_HOLD_RESOLUTION_LABELS[option]}
                          </option>
                        );
                      })}
                    </select>
                    {activeIsTransferHold && !activeHold.can_confirm_target_now ? (
                      <p
                        role="status"
                        data-testid="worker-review-hold-confirm-disabled-hint"
                        className="rounded-lg border border-amber-500/40 bg-amber-50 p-2.5 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
                      >
                        Còn đợt nguồn đang làm — hãy chọn đợt nguồn để gửi quản lý dự án cho nghỉ
                        trước.
                      </p>
                    ) : null}
                  </div>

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
                                          ({source.employee_code})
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
                          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                            <span>
                              Họ và tên{profileMode === "CREATE_NEW" ? " *" : " (tùy chọn)"}
                            </span>
                            <input
                              type="text"
                              data-testid="worker-review-hold-merge-display-name"
                              className={inputClass}
                              value={mergeForm.display_name}
                              disabled={submitting}
                              placeholder="Nguyễn Văn A"
                              onChange={(event) => {
                                const value = event.target.value;
                                setMergeForm((curr) => ({ ...curr, display_name: value }));
                              }}
                            />
                          </label>

                          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                            <span>Ngày sinh (DD/MM/YYYY)</span>
                            <DdmmDateInput
                              ariaLabel="Ngày sinh"
                              className={inputClass}
                              value={mergeForm.date_of_birth}
                              disabled={submitting}
                              onCommit={(iso) =>
                                setMergeForm((curr) => ({ ...curr, date_of_birth: iso }))
                              }
                            />
                          </label>

                          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                            <span>Giới tính</span>
                            <select
                              data-testid="worker-review-hold-merge-gender"
                              className={inputClass}
                              value={mergeForm.gender}
                              disabled={submitting}
                              onChange={(event) => {
                                const value = normalizeGenderOption(event.target.value);
                                setMergeForm((curr) => ({ ...curr, gender: value }));
                              }}
                            >
                              <option value="">— Chọn —</option>
                              <option value="MALE">Nam</option>
                              <option value="FEMALE">Nữ</option>
                              <option value="OTHER">Khác</option>
                            </select>
                          </label>

                          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                            <span>Số điện thoại</span>
                            <input
                              type="tel"
                              data-testid="worker-review-hold-merge-phone"
                              className={inputClass}
                              value={mergeForm.phone}
                              disabled={submitting}
                              placeholder="09xxxxxxxx"
                              onChange={(event) => {
                                const value = event.target.value;
                                setMergeForm((curr) => ({ ...curr, phone: value }));
                              }}
                            />
                          </label>

                          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                            <span>Ngày cấp CCCD (DD/MM/YYYY)</span>
                            <DdmmDateInput
                              ariaLabel="Ngày cấp CCCD"
                              className={inputClass}
                              value={mergeForm.national_id_issued_at}
                              disabled={submitting}
                              onCommit={(iso) =>
                                setMergeForm((curr) => ({ ...curr, national_id_issued_at: iso }))
                              }
                            />
                          </label>

                          <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                            <span>Nơi cấp CCCD</span>
                            <input
                              type="text"
                              data-testid="worker-review-hold-merge-issued-place"
                              className={inputClass}
                              value={mergeForm.national_id_issued_place}
                              disabled={submitting}
                              placeholder="Cục Cảnh sát QLHC về TTXH"
                              onChange={(event) => {
                                const value = event.target.value;
                                setMergeForm((curr) => ({
                                  ...curr,
                                  national_id_issued_place: value,
                                }));
                              }}
                            />
                          </label>

                          <label
                            className={`flex flex-col gap-1 text-xs font-medium text-muted ${styles.mergeFormFull}`}
                          >
                            <span>Địa chỉ</span>
                            <input
                              type="text"
                              data-testid="worker-review-hold-merge-address"
                              className={inputClass}
                              value={mergeForm.address}
                              disabled={submitting}
                              placeholder="Số nhà, xã/phường, tỉnh/thành…"
                              onChange={(event) => {
                                const value = event.target.value;
                                setMergeForm((curr) => ({ ...curr, address: value }));
                              }}
                            />
                          </label>
                        </div>
                      </div>
                    </div>
                  ) : resolution === "ASSIGN_SOURCE" ? (
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor={sourceSelectId} className="text-sm font-medium text-navy">
                        Chọn đợt nguồn
                      </label>
                      {assignableSources.length > 0 ? (
                        <>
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
                          {selectedSourceEntry ? (
                            <p className="text-xs text-muted">
                              {selectedSourceEntry.latest_status?.toUpperCase() === "OFF"
                                ? "Đợt nguồn đã nghỉ: hệ thống sẽ gắn đợt nguồn và xác nhận tiếp nhận ngay cho đợt mới."
                                : "Đợt nguồn đang làm: hệ thống sẽ gắn đợt nguồn, gửi thông báo cho QLDA đợt nguồn cho nghỉ và giữ đợt mới ở trạng thái Chờ xác nhận."}
                            </p>
                          ) : assignableSources.length > 0 ? (
                            <p className="text-xs text-muted">
                              Các đợt nguồn hiện có đều tạo vòng phụ thuộc nên không thể gắn.
                            </p>
                          ) : null}
                        </>
                      ) : (
                        <p className="text-xs text-muted">
                          Không có đợt nguồn hợp lệ (chưa hủy) để gắn.
                        </p>
                      )}
                    </div>
                  ) : activeHold.target_entry_id !== null ? (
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
                          {resolution === "CONFIRMED_TARGET"
                            ? "Chỉ khả dụng khi không còn đợt nguồn khác đang làm."
                            : resolution === "KEPT_PENDING"
                              ? "Giữ hồ sơ hiển thị trong hàng đợi Chờ xử lý và lưu ghi chú theo dõi."
                              : resolution === "DISMISSED"
                                ? "Tự động tắt để giữ nguyên trạng thái chờ xác nhận."
                                : "Tùy chọn xác nhận đợt tiếp nhận sau khi đối chiếu xong."}
                        </span>
                      </span>
                    </label>
                  ) : null}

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
                    Hủy
                  </button>
                  <button
                    type="submit"
                    data-testid="worker-review-hold-submit"
                    className={primaryBtn}
                    disabled={submitBlocked}
                    aria-busy={submitting}
                  >
                    {submitButtonLabel}
                  </button>
                </footer>
              </form>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}

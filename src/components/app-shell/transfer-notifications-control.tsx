"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BellRing } from "lucide-react";
import { DropdownMenu } from "radix-ui";

import {
  projectApprovalNotificationsResult,
  type ApprovalNotificationItem,
  type ApprovalNotificationsResult,
} from "@/lib/approvals/contract";
import {
  ASSET_NOTIFICATIONS_CHANGED_EVENT,
  projectAssetNotificationsResult,
  type AssetNotificationItem,
  type AssetNotificationsResult,
} from "@/lib/assets/asset-contract";
import { formatHcmDateTime } from "@/lib/direct-entry/submission-lifecycle";

import { useAppShellChromePlacement } from "@/components/app-shell/chrome-placement-context";
import styles from "./transfer-notifications-control.module.css";

export const WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT =
  "bi:worker-transfer-notifications-changed";
export const CRM_NOTIFICATIONS_CHANGED_EVENT = "bi:crm-notifications-changed";
export const APPROVAL_NOTIFICATIONS_CHANGED_EVENT = "bi:approval-notifications-changed";
export { ASSET_NOTIFICATIONS_CHANGED_EVENT };

const NOTIFICATIONS_ENDPOINT = "/api/direct-entry/worker-profiles/notifications";
const CRM_NOTIFICATIONS_ENDPOINT = "/api/crm/notifications";
const CRM_NOTIFICATIONS_LIST_ENDPOINT = `${CRM_NOTIFICATIONS_ENDPOINT}?limit=30`;
const APPROVAL_NOTIFICATIONS_ENDPOINT = "/api/approvals/notifications";
const APPROVAL_NOTIFICATIONS_LIST_ENDPOINT = `${APPROVAL_NOTIFICATIONS_ENDPOINT}?limit=30`;
const ASSET_NOTIFICATIONS_ENDPOINT = "/api/assets/notifications";
const ASSET_NOTIFICATIONS_LIST_ENDPOINT = `${ASSET_NOTIFICATIONS_ENDPOINT}?limit=30`;
const FALLBACK_DEEP_LINK = "/direct-entry/workers?scope=managed";
const CRM_FALLBACK_DEEP_LINK = "/crm";
const APPROVAL_FALLBACK_DEEP_LINK = "/approvals";
const ASSET_FALLBACK_DEEP_LINK = "/assets?tab=my-holdings";

export type TransferNotificationKind = "PERMANENT_TRANSFER" | "TEMPORARY_LOAN";

export type TransferNotificationItem = {
  notification_id: string;
  event_key: string;
  notification_kind?: TransferNotificationKind;
  worker_id: string;
  worker_display_name: string;
  source_entry_id: string;
  source_project_id: string;
  source_project_name: string;
  target_entry_id: string;
  target_project_id: string;
  target_project_name?: string | null;
  action_summary: string;
  deep_link_path: string;
  channel_state: string;
  read_at: string | null;
  resolved_at: string | null;
  resolution_reason: string | null;
  created_at: string;
};

export type TransferNotificationsPayload = {
  unread_count: number;
  items: TransferNotificationItem[];
};

export type CrmNotificationKind =
  | "PROJECT_APPOINTMENT"
  | "PROJECT_HANDOFF"
  | "PROJECT_HANDOFF_REJECTED"
  | "INTAKE_MISMATCH_ALERT"
  | "ATTRIBUTION_DISPUTE_OPENED"
  | "ATTRIBUTION_DISPUTE_RESOLVED"
  | "WORKER_RETURNED_TO_WORK";

export type CrmNotificationItem = {
  notification_id: string;
  kind: CrmNotificationKind;
  care_cycle_id: string | null;
  appointment_id: string | null;
  dispute_id: string | null;
  project_id: string | null;
  title: string;
  body: string;
  deep_link_path: string;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
};

export type CrmNotificationsPayload = {
  unread_count: number;
  items: CrmNotificationItem[];
};

export type UnifiedNotificationItem =
  | ({ source: "transfer"; is_read: boolean } & TransferNotificationItem)
  | ({ source: "crm" } & CrmNotificationItem)
  | ({ source: "approval" } & ApprovalNotificationItem)
  | ({ source: "asset" } & AssetNotificationItem);

const CRM_NOTIFICATION_KINDS = new Set<string>([
  "PROJECT_APPOINTMENT",
  "PROJECT_HANDOFF",
  "PROJECT_HANDOFF_REJECTED",
  "INTAKE_MISMATCH_ALERT",
  "ATTRIBUTION_DISPUTE_OPENED",
  "ATTRIBUTION_DISPUTE_RESOLVED",
  "WORKER_RETURNED_TO_WORK",
]);

const EMPTY_TRANSFER_PAYLOAD: TransferNotificationsPayload = { unread_count: 0, items: [] };
const EMPTY_CRM_PAYLOAD: CrmNotificationsPayload = { unread_count: 0, items: [] };
const EMPTY_APPROVAL_PAYLOAD: ApprovalNotificationsResult = { unread_count: 0, items: [] };
const EMPTY_ASSET_PAYLOAD: AssetNotificationsResult = { unread_count: 0, items: [] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function sanitizeInternalDeepLink(raw: string | null | undefined, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}

export function sanitizeTransferDeepLink(raw: string | null | undefined): string {
  return sanitizeInternalDeepLink(raw, FALLBACK_DEEP_LINK);
}

export function sanitizeCrmDeepLink(raw: string | null | undefined): string {
  return sanitizeInternalDeepLink(raw, CRM_FALLBACK_DEEP_LINK);
}

const LEGACY_APPROVAL_PATH_PATTERN =
  /^\/approvals\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/?$/i;

export function sanitizeApprovalDeepLink(raw: string | null | undefined): string {
  const safe = sanitizeInternalDeepLink(raw, APPROVAL_FALLBACK_DEEP_LINK);
  const legacyMatch = LEGACY_APPROVAL_PATH_PATTERN.exec(safe);
  if (legacyMatch) {
    return `/approvals?requestId=${encodeURIComponent(legacyMatch[1].toLowerCase())}`;
  }
  return safe;
}

export function sanitizeAssetDeepLink(raw: string | null | undefined): string {
  return sanitizeInternalDeepLink(raw, ASSET_FALLBACK_DEEP_LINK);
}

export function formatApprovalNotificationText(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/^Yeu cau duyet moi:\s*/i, "Yêu cầu duyệt mới: ")
    .replace(/^Den luot duyet cua ban:\s*/i, "Đến lượt duyệt của bạn: ")
    .replace(/^Hoan tat phe duyet:\s*/i, "Hoàn tất phê duyệt: ")
    .replace(/^Tu choi de xuat:\s*/i, "Từ chối đề xuất: ")
    .replace(/^Yeu cau bo sung:\s*/i, "Yêu cầu bổ sung: ")
    .replace(/^Da giai ngan:\s*/i, "Đã giải ngân: ")
    .replace(/^Binh luan moi tren\s+/i, "Bình luận mới trên ")
    .replace(/^Qua han xu ly SLA:\s*/i, "Quá hạn xử lý: ")
    .replace(/\s*-\s*Buoc:\s*/g, " — Bước: ")
    .replace(/^So tien:\s*/i, "Số tiền: ");
}

export function projectTransferNotificationsPayload(
  payload: unknown,
): TransferNotificationsPayload | null {
  if (!isRecord(payload) || payload.ok !== true) return null;
  if (
    typeof payload.unread_count !== "number" ||
    !Number.isSafeInteger(payload.unread_count) ||
    payload.unread_count < 0 ||
    !Array.isArray(payload.items)
  ) {
    return null;
  }
  const items: TransferNotificationItem[] = [];
  for (const raw of payload.items) {
    if (!isRecord(raw)) return null;
    if (
      typeof raw.notification_id !== "string" ||
      typeof raw.event_key !== "string" ||
      typeof raw.worker_id !== "string" ||
      typeof raw.worker_display_name !== "string" ||
      typeof raw.source_entry_id !== "string" ||
      typeof raw.source_project_id !== "string" ||
      typeof raw.source_project_name !== "string" ||
      typeof raw.target_entry_id !== "string" ||
      typeof raw.target_project_id !== "string" ||
      typeof raw.action_summary !== "string" ||
      typeof raw.deep_link_path !== "string" ||
      typeof raw.channel_state !== "string" ||
      !isNullableString(raw.read_at) ||
      !isNullableString(raw.resolved_at) ||
      !isNullableString(raw.resolution_reason) ||
      typeof raw.created_at !== "string"
    ) {
      return null;
    }
    const notificationKind: TransferNotificationKind | undefined =
      raw.notification_kind === undefined
        ? undefined
        : raw.notification_kind === "PERMANENT_TRANSFER" ||
            raw.notification_kind === "TEMPORARY_LOAN"
          ? raw.notification_kind
          : null!;
    if (raw.notification_kind !== undefined && !notificationKind) {
      return null;
    }
    if (
      raw.target_project_name !== undefined &&
      !isNullableString(raw.target_project_name)
    ) {
      return null;
    }
    items.push({
      notification_id: raw.notification_id,
      event_key: raw.event_key,
      ...(notificationKind !== undefined ? { notification_kind: notificationKind } : {}),
      worker_id: raw.worker_id,
      worker_display_name: raw.worker_display_name,
      source_entry_id: raw.source_entry_id,
      source_project_id: raw.source_project_id,
      source_project_name: raw.source_project_name,
      target_entry_id: raw.target_entry_id,
      target_project_id: raw.target_project_id,
      ...(raw.target_project_name !== undefined
        ? { target_project_name: raw.target_project_name }
        : {}),
      action_summary: raw.action_summary,
      deep_link_path: sanitizeTransferDeepLink(raw.deep_link_path),
      channel_state: raw.channel_state,
      read_at: raw.read_at,
      resolved_at: raw.resolved_at,
      resolution_reason: raw.resolution_reason,
      created_at: raw.created_at,
    });
  }
  return { unread_count: payload.unread_count, items };
}

export function projectCrmNotificationsPayload(
  payload: unknown,
): CrmNotificationsPayload | null {
  if (!isRecord(payload) || payload.ok !== true || !isRecord(payload.data)) return null;
  const { unread_count, items: rawItems } = payload.data;
  if (
    typeof unread_count !== "number" ||
    !Number.isSafeInteger(unread_count) ||
    unread_count < 0 ||
    !Array.isArray(rawItems)
  ) {
    return null;
  }
  const items: CrmNotificationItem[] = [];
  for (const raw of rawItems) {
    if (!isRecord(raw)) return null;
    if (
      typeof raw.notification_id !== "string" ||
      typeof raw.kind !== "string" ||
      !CRM_NOTIFICATION_KINDS.has(raw.kind) ||
      !isNullableString(raw.care_cycle_id) ||
      !isNullableString(raw.appointment_id) ||
      !isNullableString(raw.dispute_id) ||
      !isNullableString(raw.project_id) ||
      typeof raw.title !== "string" ||
      typeof raw.body !== "string" ||
      typeof raw.deep_link_path !== "string" ||
      typeof raw.is_read !== "boolean" ||
      !isNullableString(raw.read_at) ||
      typeof raw.created_at !== "string"
    ) {
      return null;
    }
    items.push({
      notification_id: raw.notification_id,
      kind: raw.kind as CrmNotificationKind,
      care_cycle_id: raw.care_cycle_id,
      appointment_id: raw.appointment_id,
      dispute_id: raw.dispute_id,
      project_id: raw.project_id,
      title: raw.title,
      body: raw.body,
      deep_link_path: sanitizeCrmDeepLink(raw.deep_link_path),
      is_read: raw.is_read || raw.read_at !== null,
      read_at: raw.read_at,
      created_at: raw.created_at,
    });
  }
  return { unread_count, items };
}

export function projectApprovalNotificationsPayload(
  payload: unknown,
): ApprovalNotificationsResult | null {
  if (!isRecord(payload) || payload.ok !== true) return null;
  const projected = projectApprovalNotificationsResult(payload.data);
  if (!projected) return null;
  return {
    unread_count: projected.unread_count,
    items: projected.items.map((item) => ({
      ...item,
      deep_link_path: sanitizeApprovalDeepLink(
        item.deep_link_path ??
          (item.request_id
            ? `/approvals?requestId=${encodeURIComponent(item.request_id)}`
            : APPROVAL_FALLBACK_DEEP_LINK),
      ),
    })),
  };
}

export function projectAssetNotificationsPayload(
  payload: unknown,
): AssetNotificationsResult | null {
  if (!isRecord(payload) || payload.ok !== true) return null;
  const projected = projectAssetNotificationsResult(payload.data);
  if (!projected) return null;
  return {
    unread_count: projected.unread_count,
    items: projected.items.map((item) => ({
      ...item,
      deep_link_path: sanitizeAssetDeepLink(item.deep_link_path),
    })),
  };
}

export function getNotificationKindLabel(
  item:
    | { source: "transfer"; notification_kind?: TransferNotificationKind }
    | { source: "crm"; kind: CrmNotificationKind }
    | { source: "approval"; notification_type: string }
    | { source: "asset"; notification_type: string },
): string {
  if (item.source === "asset") {
    switch (item.notification_type) {
      case "ASSET_HANDOVER_PENDING":
        return "Bàn giao tài sản";
      case "ASSET_HANDOVER_ACKNOWLEDGED":
        return "Đã ký nhận tài sản";
      case "ASSET_RETURNED":
        return "Thu hồi tài sản";
      default:
        return "Kho & Tài sản";
    }
  }
  if (item.source === "transfer") {
    return item.notification_kind === "TEMPORARY_LOAN" ? "Tăng cường" : "Điều chuyển";
  }
  if (item.source === "approval") {
    switch (item.notification_type) {
      case "APPROVAL_TASK_ASSIGNED":
      case "TASK_ASSIGNED":
        return "Cần bạn duyệt";
      case "APPROVAL_COMMENT":
      case "COMMENT_ADDED":
        return "Bình luận phiếu";
      case "APPROVAL_REJECTED":
      case "APPROVAL_RETURNED":
      case "REQUEST_REJECTED":
      case "REQUEST_RETURNED":
      case "REJECTED":
        return "Từ chối";
      case "CHANGES_REQUESTED":
        return "Yêu cầu bổ sung";
      case "COMPLETED":
        return "Hoàn tất phê duyệt";
      case "SLA_OVERDUE":
        return "Quá hạn xử lý";
      case "APPROVAL_DISBURSED":
      case "DISBURSED":
        return "Đã giải ngân";
      case "APPROVAL_EVIDENCE_SUBMITTED":
      case "EVIDENCE_SUBMITTED":
        return "Chứng từ quyết toán";
      default:
        return "Phê duyệt";
    }
  }
  if (item.kind === "PROJECT_APPOINTMENT") return "Lịch hẹn dự án";
  if (item.kind === "PROJECT_HANDOFF") return "Bàn giao nhận việc";
  if (item.kind === "PROJECT_HANDOFF_REJECTED") return "Từ chối tiếp nhận";
  if (item.kind === "INTAKE_MISMATCH_ALERT") return "Lệch tiếp nhận dự án";
  if (item.kind === "WORKER_RETURNED_TO_WORK") return "NLĐ đã đi làm lại";
  return "Khiếu nại ghi công";
}

function compareCreatedAtDesc(a: UnifiedNotificationItem, b: UnifiedNotificationItem): number {
  const aMs = Date.parse(a.created_at);
  const bMs = Date.parse(b.created_at);
  const aValid = Number.isFinite(aMs);
  const bValid = Number.isFinite(bMs);
  if (aValid && bValid && aMs !== bMs) return bMs - aMs;
  if (aValid !== bValid) return aValid ? -1 : 1;
  if (a.created_at !== b.created_at) return b.created_at.localeCompare(a.created_at);
  return a.notification_id.localeCompare(b.notification_id);
}

export function mergeUnifiedNotifications(
  transferPayload: TransferNotificationsPayload | null,
  crmPayload: CrmNotificationsPayload | null,
  approvalPayload: ApprovalNotificationsResult | null = null,
  assetPayload: AssetNotificationsResult | null = null,
): { unread_count: number; items: UnifiedNotificationItem[] } {
  const safeTransfer = transferPayload ?? EMPTY_TRANSFER_PAYLOAD;
  const safeCrm = crmPayload ?? EMPTY_CRM_PAYLOAD;
  const safeApproval = approvalPayload ?? EMPTY_APPROVAL_PAYLOAD;
  const safeAsset = assetPayload ?? EMPTY_ASSET_PAYLOAD;
  const items: UnifiedNotificationItem[] = [
    ...safeTransfer.items.map((item) => ({
      ...item,
      source: "transfer" as const,
      is_read: item.read_at !== null,
    })),
    ...safeCrm.items.map((item) => ({
      ...item,
      source: "crm" as const,
    })),
    ...safeApproval.items.map((item) => ({
      ...item,
      source: "approval" as const,
    })),
    ...safeAsset.items.map((item) => ({
      ...item,
      source: "asset" as const,
    })),
  ];
  items.sort(compareCreatedAtDesc);
  return {
    unread_count:
      safeTransfer.unread_count +
      safeCrm.unread_count +
      safeApproval.unread_count +
      safeAsset.unread_count,
    items,
  };
}

export function formatTransferNotificationTime(isoTimestamp: string, nowMs = Date.now()): string {
  const timestamp = Date.parse(isoTimestamp);
  if (!Number.isFinite(timestamp)) {
    return formatHcmDateTime(isoTimestamp);
  }
  const diffMinutes = Math.floor((nowMs - timestamp) / 60_000);
  if (diffMinutes < 1) return "Vừa xong";
  if (diffMinutes < 60) return `${diffMinutes} phút trước`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours} giờ trước`;
  return formatHcmDateTime(isoTimestamp);
}

async function fetchTransferSource(): Promise<TransferNotificationsPayload | null> {
  try {
    const response = await fetch(NOTIFICATIONS_ENDPOINT, {
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;
    const payload = (await response.json().catch(() => null)) as unknown;
    return projectTransferNotificationsPayload(payload);
  } catch {
    return null;
  }
}

async function fetchCrmSource(): Promise<CrmNotificationsPayload | null> {
  try {
    const response = await fetch(CRM_NOTIFICATIONS_LIST_ENDPOINT, {
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;
    const payload = (await response.json().catch(() => null)) as unknown;
    return projectCrmNotificationsPayload(payload);
  } catch {
    return null;
  }
}

async function fetchApprovalSource(): Promise<ApprovalNotificationsResult | null> {
  try {
    const response = await fetch(APPROVAL_NOTIFICATIONS_LIST_ENDPOINT, {
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;
    const payload = (await response.json().catch(() => null)) as unknown;
    return projectApprovalNotificationsPayload(payload);
  } catch {
    return null;
  }
}

async function fetchAssetSource(): Promise<AssetNotificationsResult | null> {
  try {
    const response = await fetch(ASSET_NOTIFICATIONS_LIST_ENDPOINT, {
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;
    const payload = (await response.json().catch(() => null)) as unknown;
    return projectAssetNotificationsPayload(payload);
  } catch {
    return null;
  }
}

async function postMarkAll(endpoint: string): Promise<boolean> {
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ mark_all: true }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function TransferNotificationsControl() {
  const router = useRouter();
  const isSidebarFooter = useAppShellChromePlacement() === "sidebar-footer";
  const requestSeqRef = useRef(0);
  const markingKeysRef = useRef<Set<string>>(new Set());
  const markingAllRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [transferUnreadCount, setTransferUnreadCount] = useState(0);
  const [crmUnreadCount, setCrmUnreadCount] = useState(0);
  const [approvalUnreadCount, setApprovalUnreadCount] = useState(0);
  const [assetUnreadCount, setAssetUnreadCount] = useState(0);
  const [transferAvailable, setTransferAvailable] = useState(true);
  const [crmAvailable, setCrmAvailable] = useState(false);
  const [approvalAvailable, setApprovalAvailable] = useState(false);
  const [assetAvailable, setAssetAvailable] = useState(false);
  const [items, setItems] = useState<UnifiedNotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [decisionFeedback, setDecisionFeedback] = useState<{
    tone: "info" | "error";
    text: string;
  } | null>(null);

  const unreadCount =
    transferUnreadCount + crmUnreadCount + approvalUnreadCount + assetUnreadCount;

  const loadNotifications = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    try {
      const [transferResult, crmResult, approvalResult, assetResult] = await Promise.all([
        fetchTransferSource(),
        fetchCrmSource(),
        fetchApprovalSource(),
        fetchAssetSource(),
      ]);
      if (seq !== requestSeqRef.current) return;
      if (
        transferResult === null &&
        crmResult === null &&
        approvalResult === null &&
        assetResult === null
      ) {
        setUnavailable(true);
        return;
      }
      const merged = mergeUnifiedNotifications(
        transferResult,
        crmResult,
        approvalResult,
        assetResult,
      );
      setUnavailable(false);
      setTransferAvailable(transferResult !== null);
      setCrmAvailable(crmResult !== null);
      setApprovalAvailable(approvalResult !== null);
      setAssetAvailable(assetResult !== null);
      setTransferUnreadCount(transferResult?.unread_count ?? 0);
      setCrmUnreadCount(crmResult?.unread_count ?? 0);
      setApprovalUnreadCount(approvalResult?.unread_count ?? 0);
      setAssetUnreadCount(assetResult?.unread_count ?? 0);
      setItems(merged.items);
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadNotifications();
      }
    });

    const handleRefresh = () => {
      void loadNotifications();
    };
    window.addEventListener("focus", handleRefresh);
    window.addEventListener(WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT, handleRefresh);
    window.addEventListener(CRM_NOTIFICATIONS_CHANGED_EVENT, handleRefresh);
    window.addEventListener(APPROVAL_NOTIFICATIONS_CHANGED_EVENT, handleRefresh);
    window.addEventListener(ASSET_NOTIFICATIONS_CHANGED_EVENT, handleRefresh);
    return () => {
      cancelled = true;
      requestSeqRef.current += 1;
      window.removeEventListener("focus", handleRefresh);
      window.removeEventListener(WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT, handleRefresh);
      window.removeEventListener(CRM_NOTIFICATIONS_CHANGED_EVENT, handleRefresh);
      window.removeEventListener(APPROVAL_NOTIFICATIONS_CHANGED_EVENT, handleRefresh);
      window.removeEventListener(ASSET_NOTIFICATIONS_CHANGED_EVENT, handleRefresh);
    };
  }, [loadNotifications]);

  async function markReadAndNavigate(item: UnifiedNotificationItem): Promise<void> {
    const destination =
      item.source === "crm"
        ? sanitizeCrmDeepLink(item.deep_link_path)
        : item.source === "approval"
          ? sanitizeApprovalDeepLink(
              item.deep_link_path ??
                (item.request_id
                  ? `/approvals?requestId=${encodeURIComponent(item.request_id)}`
                  : APPROVAL_FALLBACK_DEEP_LINK),
            )
          : item.source === "asset"
            ? sanitizeAssetDeepLink(item.deep_link_path)
            : sanitizeTransferDeepLink(item.deep_link_path);
    const itemKey = `${item.source}:${item.notification_id}`;
    setOpen(false);
    if (!item.is_read) {
      if (markingKeysRef.current.has(itemKey)) return;
      markingKeysRef.current.add(itemKey);
      requestSeqRef.current += 1;
      const nowIso = new Date().toISOString();
      setItems((current) =>
        current.map((entry) =>
          entry.source === item.source && entry.notification_id === item.notification_id
            ? entry.source === "approval"
              ? { ...entry, is_read: true }
              : { ...entry, is_read: true, read_at: nowIso }
            : entry,
        ),
      );
      if (item.source === "crm") {
        setCrmUnreadCount((count) => Math.max(0, count - 1));
      } else if (item.source === "approval") {
        setApprovalUnreadCount((count) => Math.max(0, count - 1));
      } else if (item.source === "asset") {
        setAssetUnreadCount((count) => Math.max(0, count - 1));
      } else {
        setTransferUnreadCount((count) => Math.max(0, count - 1));
      }
      try {
        const endpoint =
          item.source === "crm"
            ? CRM_NOTIFICATIONS_ENDPOINT
            : item.source === "approval"
              ? APPROVAL_NOTIFICATIONS_ENDPOINT
              : item.source === "asset"
                ? ASSET_NOTIFICATIONS_ENDPOINT
                : NOTIFICATIONS_ENDPOINT;
        const body =
          item.source === "crm"
            ? { notification_ids: [item.notification_id] }
            : { notification_id: item.notification_id };
        await fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          keepalive: true,
          body: JSON.stringify(body),
        });
      } catch {
        // Best-effort mark-read; deep-link navigation still proceeds cleanly.
      } finally {
        markingKeysRef.current.delete(itemKey);
      }
    }
    router.push(destination);
  }

  async function handleTemporaryLoanDecision(
    item: TransferNotificationItem,
    decision: "APPROVE" | "REJECT",
  ): Promise<void> {
    if (decidingId !== null) return;
    setDecidingId(item.notification_id);
    setDecisionFeedback(null);
    try {
      const response = await fetch(
        `/api/direct-entry/entries/${encodeURIComponent(item.target_entry_id)}/temporary-loan/decision`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "idempotency-key": `loan-decision-${item.notification_id}-${decision.toLowerCase()}`,
          },
          credentials: "same-origin",
          body: JSON.stringify({ decision }),
        },
      );
      const body = (await response.json().catch(() => null)) as unknown;
      if (!response.ok) {
        const code =
          isRecord(body) && typeof body.code === "string" ? body.code : "";
        const errorText =
          response.status === 403
            ? "Bạn không có quyền xác nhận tăng cường cho dự án chính này."
            : code === "LOAN_ALREADY_CONFIRMED" || code === "LOAN_ALREADY_REJECTED"
              ? "Đề nghị tăng cường này đã được xử lý trước đó."
              : "Không thể xử lý yêu cầu tăng cường lúc này. Vui lòng thử lại.";
        setDecisionFeedback({ tone: "error", text: errorText });
        return;
      }
      const suppressed = isRecord(body) && body.duplicate_kpi_suppressed === true;
      setDecisionFeedback({
        tone: "info",
        text:
          decision === "APPROVE"
            ? `Đã xác nhận tăng cường cho ${item.worker_display_name} (giữ nguyên Đang làm tại ${item.source_project_name}).${
                suppressed ? " Không cộng công tuyển lặp trong 30 ngày cho cùng dự án." : ""
              }`
            : `Đã từ chối đề nghị tăng cường cho ${item.worker_display_name}.`,
      });
      window.dispatchEvent(new Event(WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT));
      await loadNotifications();
    } catch {
      setDecisionFeedback({
        tone: "error",
        text: "Mất kết nối khi xử lý tăng cường. Vui lòng thử lại.",
      });
    } finally {
      setDecidingId(null);
    }
  }

  async function markAllRead(): Promise<void> {
    if (markingAllRef.current || markingAll || unreadCount === 0) return;
    markingAllRef.current = true;
    setMarkingAll(true);
    requestSeqRef.current += 1;
    const shouldMarkTransfer =
      transferUnreadCount > 0 ||
      items.some((item) => item.source === "transfer" && !item.is_read);
    const shouldMarkCrm =
      crmUnreadCount > 0 ||
      items.some((item) => item.source === "crm" && !item.is_read);
    const shouldMarkApproval =
      approvalUnreadCount > 0 ||
      items.some((item) => item.source === "approval" && !item.is_read);
    const shouldMarkAsset =
      assetUnreadCount > 0 ||
      items.some((item) => item.source === "asset" && !item.is_read);
    try {
      const [transferMarked, crmMarked, approvalMarked, assetMarked] = await Promise.all([
        shouldMarkTransfer ? postMarkAll(NOTIFICATIONS_ENDPOINT) : Promise.resolve(false),
        shouldMarkCrm ? postMarkAll(CRM_NOTIFICATIONS_ENDPOINT) : Promise.resolve(false),
        shouldMarkApproval
          ? postMarkAll(APPROVAL_NOTIFICATIONS_ENDPOINT)
          : Promise.resolve(false),
        shouldMarkAsset ? postMarkAll(ASSET_NOTIFICATIONS_ENDPOINT) : Promise.resolve(false),
      ]);
      if (transferMarked || crmMarked || approvalMarked || assetMarked) {
        requestSeqRef.current += 1;
        const nowIso = new Date().toISOString();
        if (transferMarked) {
          setTransferUnreadCount(0);
        }
        if (crmMarked) {
          setCrmUnreadCount(0);
        }
        if (approvalMarked) {
          setApprovalUnreadCount(0);
        }
        if (assetMarked) {
          setAssetUnreadCount(0);
        }
        setItems((current) =>
          current.map((item) => {
            if (item.source === "transfer" && transferMarked && !item.is_read) {
              return { ...item, is_read: true, read_at: nowIso };
            }
            if (item.source === "crm" && crmMarked && !item.is_read) {
              return { ...item, is_read: true, read_at: nowIso };
            }
            if (item.source === "approval" && approvalMarked && !item.is_read) {
              return { ...item, is_read: true };
            }
            if (item.source === "asset" && assetMarked && !item.is_read) {
              return { ...item, is_read: true, read_at: nowIso };
            }
            return item;
          }),
        );
      }
    } finally {
      markingAllRef.current = false;
      setMarkingAll(false);
    }
  }

  const badgeText = unreadCount > 99 ? "99+" : String(unreadCount);
  const triggerLabel =
    unreadCount > 0 ? `Thông báo (${unreadCount} chưa đọc)` : "Thông báo";

  return (
    <DropdownMenu.Root
      modal={false}
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) {
          setDecisionFeedback(null);
          void loadNotifications();
        }
      }}
    >
      <DropdownMenu.Trigger
        aria-label={triggerLabel}
        title={triggerLabel}
        data-testid="transfer-notifications-trigger"
        className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border/80 bg-surface text-foreground shadow-[var(--shadow-card)] transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 lg:h-9 lg:w-9 xl:h-10 xl:w-10"
      >
        <BellRing className="h-4 w-4" aria-hidden="true" />
        {unreadCount > 0 ? (
          <span
            data-testid="transfer-notifications-badge"
            className="absolute -right-1 -top-1 inline-flex min-h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-bold leading-none text-on-primary shadow-xs font-mono tabular-nums"
          >
            {badgeText}
          </span>
        ) : null}
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          data-bi-overlay="true"
          side={isSidebarFooter ? "top" : "bottom"}
          align={isSidebarFooter ? "start" : "end"}
          sideOffset={8}
          collisionPadding={12}
          data-testid="transfer-notifications-menu"
          className="z-[100] w-80 max-w-[calc(100vw-2rem)] rounded-[18px] border border-border/80 bg-surface p-2 shadow-[var(--shadow-card-hover)]"
        >
          <div className={styles.menuHeader}>
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--navy)]">
              Thông báo
            </span>
            {unreadCount > 0 ? (
              <div className={styles.headerMeta}>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary font-mono tabular-nums">
                  {unreadCount} chưa đọc
                </span>
                <button
                  type="button"
                  data-testid="transfer-notifications-mark-all"
                  className={styles.markAllBtn}
                  disabled={markingAll}
                  onClick={() => void markAllRead()}
                >
                  Đánh dấu tất cả đã đọc
                </button>
              </div>
            ) : null}
          </div>

          {decisionFeedback ? (
            <div
              role={decisionFeedback.tone === "error" ? "alert" : "status"}
              data-testid="transfer-loan-decision-feedback"
              className={
                decisionFeedback.tone === "error"
                  ? `${styles.decisionBanner} ${styles.decisionBannerError}`
                  : styles.decisionBanner
              }
            >
              {decisionFeedback.text}
            </div>
          ) : null}

          <div className="max-h-80 overflow-y-auto py-1">
            {loading ? (
              <p className="px-3 py-4 text-center text-xs text-muted">
                Đang tải thông báo…
              </p>
            ) : unavailable ? (
              <p className="px-3 py-4 text-center text-xs text-muted">
                Chưa thể tải thông báo lúc này.
              </p>
            ) : items.length === 0 ? (
              <p className="px-3 py-4 text-center text-xs text-muted">
                Không có thông báo mới.
              </p>
            ) : (
              items.map((item) => {
                const isUnread = !item.is_read;
                const kindLabel = getNotificationKindLabel(item);
                const kindBadgeClass =
                  item.source === "transfer"
                    ? item.notification_kind === "TEMPORARY_LOAN"
                      ? "inline-flex items-center whitespace-nowrap rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300"
                      : "inline-flex items-center whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary"
                    : item.source === "asset"
                      ? item.notification_type === "ASSET_HANDOVER_PENDING"
                        ? "inline-flex items-center whitespace-nowrap rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300"
                        : "inline-flex items-center whitespace-nowrap rounded-full bg-[color-mix(in_srgb,var(--semantic-running)_14%,var(--surface))] px-2 py-0.5 text-[10px] font-semibold text-[var(--semantic-running)]"
                      : item.source === "approval"
                      ? item.notification_type === "APPROVAL_REJECTED" ||
                        item.notification_type === "APPROVAL_RETURNED" ||
                        item.notification_type === "REQUEST_REJECTED" ||
                        item.notification_type === "REQUEST_RETURNED"
                        ? "inline-flex items-center whitespace-nowrap rounded-full bg-[color-mix(in_srgb,var(--semantic-error)_14%,var(--surface))] px-2 py-0.5 text-[10px] font-semibold text-[var(--semantic-error)]"
                        : "inline-flex items-center whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary"
                      : item.kind === "PROJECT_APPOINTMENT" || item.kind === "PROJECT_HANDOFF"
                        ? "inline-flex items-center whitespace-nowrap rounded-full bg-[color-mix(in_srgb,var(--semantic-running)_14%,var(--surface))] px-2 py-0.5 text-[10px] font-semibold text-[var(--semantic-running)]"
                        : "inline-flex items-center whitespace-nowrap rounded-full bg-[color-mix(in_srgb,var(--semantic-error)_14%,var(--surface))] px-2 py-0.5 text-[10px] font-semibold text-[var(--semantic-error)]";

                if (item.source === "transfer") {
                  const isResolved = item.resolved_at !== null;
                  const isTemporaryLoan = item.notification_kind === "TEMPORARY_LOAN";
                  const isDecidingThis = decidingId === item.notification_id;
                  const itemButton = (
                    <DropdownMenu.Item
                      key={isTemporaryLoan && !isResolved ? undefined : `transfer:${item.notification_id}`}
                      asChild
                      onSelect={(event) => {
                        event.preventDefault();
                        void markReadAndNavigate(item);
                      }}
                    >
                      <button
                        type="button"
                        data-testid={`transfer-notification-item-${item.notification_id}`}
                        className={styles.itemButton}
                      >
                        <span
                          aria-hidden="true"
                          className={
                            isUnread
                              ? "mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary"
                              : "mt-1.5 h-2 w-2 shrink-0 rounded-full bg-transparent"
                          }
                        />
                        <span className={styles.itemBody}>
                          <span className={styles.itemTopRow}>
                            <span
                              data-testid={`notification-kind-badge-transfer-${item.notification_id}`}
                              className={kindBadgeClass}
                            >
                              {kindLabel}
                            </span>
                            <span
                              className={
                                isResolved ? styles.statusPillResolved : styles.statusPillPending
                              }
                            >
                              {isResolved ? "Đã xử lý" : "Chờ xử lý"}
                            </span>
                          </span>
                          <span className="truncate text-xs font-semibold text-[var(--navy)]">
                            {item.worker_display_name}
                          </span>
                          <span className="block truncate text-xs font-medium text-foreground">
                            {isTemporaryLoan ? "Dự án chính" : "Dự án cũ"}: {item.source_project_name}
                          </span>
                          {isTemporaryLoan && item.target_project_name ? (
                            <span className="block truncate text-[11px] text-muted">
                              Tăng cường tới: {item.target_project_name}
                            </span>
                          ) : null}
                          <span className={styles.summaryText}>{item.action_summary}</span>
                          <span className="text-[11px] text-muted font-mono tabular-nums">
                            {formatTransferNotificationTime(item.created_at)}
                          </span>
                        </span>
                      </button>
                    </DropdownMenu.Item>
                  );
                  if (isTemporaryLoan && !isResolved) {
                    return (
                      <div
                        key={`transfer:${item.notification_id}`}
                        className={styles.loanCard}
                      >
                        {itemButton}
                        <div className={styles.loanActions}>
                          <button
                            type="button"
                            data-testid={`transfer-loan-approve-${item.notification_id}`}
                            className={styles.loanApproveBtn}
                            disabled={decidingId !== null}
                            onClick={() => void handleTemporaryLoanDecision(item, "APPROVE")}
                          >
                            {isDecidingThis ? "Đang xử lý…" : "Xác nhận tăng cường"}
                          </button>
                          <button
                            type="button"
                            data-testid={`transfer-loan-reject-${item.notification_id}`}
                            className={styles.loanRejectBtn}
                            disabled={decidingId !== null}
                            onClick={() => void handleTemporaryLoanDecision(item, "REJECT")}
                          >
                            Từ chối
                          </button>
                        </div>
                      </div>
                    );
                  }
                  return itemButton;
                }

                if (item.source === "approval") {
                  return (
                    <DropdownMenu.Item
                      key={`approval:${item.notification_id}`}
                      asChild
                      onSelect={(event) => {
                        event.preventDefault();
                        void markReadAndNavigate(item);
                      }}
                    >
                      <button
                        type="button"
                        data-testid={`approval-notification-item-${item.notification_id}`}
                        className={styles.itemButton}
                      >
                        <span
                          aria-hidden="true"
                          className={
                            isUnread
                              ? "mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary"
                              : "mt-1.5 h-2 w-2 shrink-0 rounded-full bg-transparent"
                          }
                        />
                        <span className={styles.itemBody}>
                          <span className={styles.itemTopRow}>
                            <span
                              data-testid={`notification-kind-badge-approval-${item.notification_id}`}
                              className={kindBadgeClass}
                            >
                              {kindLabel}
                            </span>
                            {item.request_code ? (
                              <span className="text-[10px] font-mono font-semibold text-muted">
                                {item.request_code}
                              </span>
                            ) : null}
                          </span>
                          <span className="truncate text-xs font-semibold text-[var(--navy)]">
                            {formatApprovalNotificationText(item.title)}
                          </span>
                          {item.body ? (
                            <span className={styles.summaryText}>
                              {formatApprovalNotificationText(item.body)}
                            </span>
                          ) : null}
                          <span className="text-[11px] text-muted font-mono tabular-nums">
                            {formatTransferNotificationTime(item.created_at)}
                          </span>
                        </span>
                      </button>
                    </DropdownMenu.Item>
                  );
                }

                if (item.source === "asset") {
                  return (
                    <DropdownMenu.Item
                      key={`asset:${item.notification_id}`}
                      asChild
                      onSelect={(event) => {
                        event.preventDefault();
                        void markReadAndNavigate(item);
                      }}
                    >
                      <button
                        type="button"
                        data-testid={`asset-notification-item-${item.notification_id}`}
                        className={styles.itemButton}
                      >
                        <span
                          aria-hidden="true"
                          className={
                            isUnread
                              ? "mt-1.5 h-2 w-2 shrink-0 rounded-full bg-amber-500"
                              : "mt-1.5 h-2 w-2 shrink-0 rounded-full bg-transparent"
                          }
                        />
                        <span className={styles.itemBody}>
                          <span className={styles.itemTopRow}>
                            <span
                              data-testid={`notification-kind-badge-asset-${item.notification_id}`}
                              className={kindBadgeClass}
                            >
                              {kindLabel}
                            </span>
                          </span>
                          <span className="truncate text-xs font-semibold text-[var(--navy)]">
                            {item.title}
                          </span>
                          {item.body ? (
                            <span className={styles.summaryText}>{item.body}</span>
                          ) : null}
                          <span className="text-[11px] text-muted font-mono tabular-nums">
                            {formatTransferNotificationTime(item.created_at)}
                          </span>
                        </span>
                      </button>
                    </DropdownMenu.Item>
                  );
                }

                return (
                  <DropdownMenu.Item
                    key={`crm:${item.notification_id}`}
                    asChild
                    onSelect={(event) => {
                      event.preventDefault();
                      void markReadAndNavigate(item);
                    }}
                  >
                    <button
                      type="button"
                      data-testid={`crm-notification-item-${item.notification_id}`}
                      className={styles.itemButton}
                    >
                      <span
                        aria-hidden="true"
                        className={
                          isUnread
                            ? "mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary"
                            : "mt-1.5 h-2 w-2 shrink-0 rounded-full bg-transparent"
                        }
                      />
                      <span className={styles.itemBody}>
                        <span className={styles.itemTopRow}>
                          <span
                            data-testid={`notification-kind-badge-crm-${item.notification_id}`}
                            className={kindBadgeClass}
                          >
                            {kindLabel}
                          </span>
                        </span>
                        <span className="truncate text-xs font-semibold text-[var(--navy)]">
                          {item.title}
                        </span>
                        <span className={styles.summaryText}>{item.body}</span>
                        <span className="text-[11px] text-muted font-mono tabular-nums">
                          {formatTransferNotificationTime(item.created_at)}
                        </span>
                      </span>
                    </button>
                  </DropdownMenu.Item>
                );
              })
            )}
          </div>

          {transferAvailable || crmAvailable || approvalAvailable || assetAvailable ? (
            <div className="border-t border-border/75 pt-1.5">
              <DropdownMenu.Item asChild>
                <Link
                  href={
                    transferAvailable
                      ? FALLBACK_DEEP_LINK
                      : crmAvailable
                        ? CRM_FALLBACK_DEEP_LINK
                        : approvalAvailable
                          ? APPROVAL_FALLBACK_DEEP_LINK
                          : ASSET_FALLBACK_DEEP_LINK
                  }
                  onClick={() => setOpen(false)}
                  className="flex h-10 items-center justify-center rounded-xl px-3 text-xs font-semibold text-primary outline-none data-[highlighted]:bg-[var(--selected-bg)]"
                >
                  {transferAvailable
                    ? "Mở Dự án tôi quản lý"
                    : crmAvailable
                      ? "Mở CRM hôm nay"
                      : approvalAvailable
                        ? "Mở Trung tâm phê duyệt"
                        : "Mở Tài sản cá nhân"}
                </Link>
              </DropdownMenu.Item>
            </div>
          ) : null}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

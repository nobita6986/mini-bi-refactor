"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import {
  DATA_TABLE_CLASS,
  DATA_TABLE_HEAD_CLASS,
  DATA_TABLE_ROW_CLASS,
  DATA_TABLE_TD_CLASS,
  DATA_TABLE_TH_CLASS,
  DataTableContainer,
} from "@/components/ui/data-table";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import { VnDateField } from "@/components/ui/vn-date-field";
import {
  projectHrpProfilePatchResponse,
  projectHrpProfileResponse,
  type HrpProfileDateSyncStatus,
  type HrpProfilePatchResult,
  type HrpProfilePayload,
} from "@/lib/hrp-profile/hrp-profile-contract";
import {
  formatHalfDayUnits,
  leaveEmploymentStatusBadge,
  leaveRequestStatusBadge,
  leaveRouteKindLabel,
  leaveTypeShortLabel,
} from "@/lib/leave/leave-ui-model";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";

import styles from "./hrp-profile-unified-view.module.css";

export type HrpProfileSectionTab =
  | "all"
  | "personal"
  | "org"
  | "kpi"
  | "work"
  | "history";

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; profile: HrpProfilePayload }
  | { kind: "error"; status: number; code: string | null; message: string; unauthenticated: boolean };

type EditDraft = {
  jobTitle: string;
  phone: string;
  contactEmail: string;
  address: string;
  reason: string;
};

const PHONE_REGEX = /^[0-9+() .-]+$/;
const EMAIL_REGEX = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const STRICT_CTRL_REGEX = /[\x00-\x1F\x7F]/;
const REASON_CTRL_REGEX = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const TAB_DEFINITIONS: ReadonlyArray<{ id: HrpProfileSectionTab; label: string }> = [
  { id: "all", label: "Tất cả (5 mục)" },
  { id: "personal", label: "1. Cá nhân & Công tác" },
  { id: "org", label: "2. Tổ chức & Quyền" },
  { id: "kpi", label: "3. Tuyển dụng" },
  { id: "work", label: "4. Công, Phép & Báo cáo" },
  { id: "history", label: "5. Lịch sử" },
];

export function formatMissingText(value: string | null | undefined): string {
  if (typeof value !== "string") return "Chưa cập nhật";
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : "Chưa cập nhật";
}

export function dateSyncBadgeMeta(status: HrpProfileDateSyncStatus): {
  label: string;
  tone: BadgeTone;
} {
  switch (status) {
    case "MATCH":
      return { label: "Khớp ngày", tone: "success" };
    case "ONLY_LEAVE_DATE":
      return { label: "Chỉ có ở Nghỉ phép", tone: "info" };
    case "ONLY_ORG_DATE":
      return { label: "Chỉ có ở Tổ chức", tone: "info" };
    case "MISMATCH":
      return { label: "Lệch ngày — cần đối chiếu", tone: "warning" };
    case "BOTH_MISSING":
    default:
      return { label: "Chưa có ngày vào làm", tone: "neutral" };
  }
}

export function missingFieldLabel(field: string): string {
  switch (field) {
    case "phone":
      return "Số điện thoại";
    case "contact_email":
      return "Email liên hệ";
    case "address":
      return "Địa chỉ";
    case "job_title":
      return "Chức danh";
    case "joined_on":
      return "Ngày vào làm (Hồ sơ tổ chức)";
    case "leave_work_start_date":
      return "Ngày bắt đầu làm việc (Hồ sơ nghỉ phép)";
    case "leave_official_effective_date":
      return "Ngày chính thức (Hồ sơ nghỉ phép)";
    default:
      return field;
  }
}

export function businessRoleLabel(code: string): string {
  switch (code) {
    case "DEPARTMENT_HEAD":
      return "Trưởng phòng ban";
    case "TEAM_LEADER":
      return "Trưởng nhóm tuyển dụng";
    case "PROJECT_MANAGER":
      return "Quản lý dự án (PM)";
    case "PROJECT_ACCOUNTANT":
      return "Kế toán dự án";
    default:
      return code;
  }
}

export function pmDriftReasonLabel(reason: string | null): string | null {
  if (!reason) return null;
  switch (reason) {
    case "NO_ACTIVE_ACCOUNT_LINK":
      return "Chưa liên kết tài khoản đăng nhập";
    case "ACCOUNT_DISABLED":
      return "Tài khoản đăng nhập đang bị khóa";
    case "RECRUITER_INACTIVE":
      return "Hồ sơ tính công đã ngừng hoạt động";
    case "RECRUITER_LINK_INACTIVE_OR_UNVERIFIED":
      return "Liên kết tài khoản – tính công chưa xác minh hoặc không còn hiệu lực";
    case "OUTSIDE_EFFECTIVE_DATE":
      return "Ngoài ngày hiệu lực phân công";
    case "ASSIGNMENT_NOT_CURRENT":
      return "Phân công không còn hiệu lực hiện hành";
    case "RECRUITER_LINK_CONFLICT":
      return "Xung đột liên kết hồ sơ tính công";
    case "PROJECT_INACTIVE":
      return "Dự án đã ngừng hoạt động";
    default:
      return reason;
  }
}

export function leavePayTreatmentLabel(payTreatment: string): string {
  switch (payTreatment) {
    case "PAID":
      return "Hưởng lương";
    case "UNPAID":
      return "Không lương";
    case "MIXED":
      return "Kết hợp";
    default:
      return payTreatment;
  }
}

export function auditActionLabel(action: string): string {
  switch (action) {
    case "HRP_PROFILE_FIELDS_UPDATED":
      return "Cập nhật thông tin liên hệ & chức danh";
    case "PERSON_CREATED":
      return "Tạo hồ sơ nhân sự";
    case "PERSON_UPDATED":
      return "Cập nhật hồ sơ nhân sự";
    case "PERSON_DEPARTMENT_ASSIGNED":
      return "Gán phòng ban";
    case "PERSON_DEPARTMENT_TRANSFERRED":
      return "Chuyển phòng ban";
    case "PERSON_DEPARTMENT_ENDED":
      return "Kết thúc phòng ban";
    case "ACCOUNT_LINKED":
      return "Liên kết tài khoản đăng nhập";
    case "ACCOUNT_UNLINKED":
      return "Gỡ liên kết tài khoản đăng nhập";
    case "DEPARTMENT_HEAD_ASSIGNED":
      return "Bổ nhiệm Trưởng phòng";
    case "DEPARTMENT_HEAD_ENDED":
      return "Kết thúc chức danh Trưởng phòng";
    case "CREATE":
      return "Tạo tài khoản";
    case "ENABLE":
      return "Mở lại đăng nhập";
    case "DISABLE":
      return "Khóa đăng nhập";
    case "RENAME":
      return "Đổi tên hiển thị tài khoản";
    case "RESET_PASSWORD":
      return "Đặt lại mật khẩu";
    default:
      return action;
  }
}

export function sanitizeInternalHref(
  href: string | null | undefined,
  fallback: string,
): string {
  if (typeof href !== "string") return fallback;
  const trimmed = href.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return fallback;
  }
  return trimmed;
}

export function computeCurrentMonthRange(todayIso: string): { from: string; to: string } {
  const match = ISO_DATE_RE.exec(todayIso.trim());
  if (!match) {
    return { from: todayIso, to: todayIso };
  }
  const [, year, month] = match;
  return {
    from: `${year}-${month}-01`,
    to: todayIso.trim(),
  };
}

export function computeCurrentQuarterRange(todayIso: string): { from: string; to: string } {
  const match = ISO_DATE_RE.exec(todayIso.trim());
  if (!match) {
    return { from: todayIso, to: todayIso };
  }
  const year = match[1];
  const monthNum = Number(match[2]);
  const quarterStartMonth = Math.floor((monthNum - 1) / 3) * 3 + 1;
  return {
    from: `${year}-${String(quarterStartMonth).padStart(2, "0")}-01`,
    to: todayIso.trim(),
  };
}

export function formatRoutingSummary(routing: Record<string, unknown> | null): string {
  if (!routing) return "Chưa xác định luồng duyệt";
  const routeKind = typeof routing.route_kind === "string" ? routing.route_kind : "";
  const teamName = typeof routing.team_name === "string" ? routing.team_name : null;
  const unitKind = typeof routing.unit_kind === "string" ? routing.unit_kind : null;
  const fallbackReason =
    typeof routing.fallback_reason === "string" && routing.fallback_reason.trim().length > 0
      ? routing.fallback_reason.trim()
      : null;

  if (!routeKind) return "Chưa xác định luồng duyệt";
  const base = leaveRouteKindLabel(routeKind, teamName, unitKind);
  return fallbackReason ? `${base} (${fallbackReason})` : base;
}

export function summarizeAuditSnapshots(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): string | null {
  const keys = new Set<string>();
  if (before) {
    for (const k of Object.keys(before)) keys.add(k);
  }
  if (after) {
    for (const k of Object.keys(after)) keys.add(k);
  }
  const fieldNames: Record<string, string> = {
    job_title: "Chức danh",
    phone: "SĐT",
    contact_email: "Email liên hệ",
    address: "Địa chỉ",
    employee_code: "Mã NV",
    full_name: "Họ tên",
    status: "Trạng thái",
    joined_on: "Ngày vào làm",
    enabled: "Đăng nhập",
    display_name: "Tên hiển thị",
  };
  const changes: string[] = [];
  for (const key of keys) {
    if (!Object.hasOwn(fieldNames, key)) continue;
    const prevVal = before?.[key] ?? null;
    const nextVal = after?.[key] ?? null;
    if (prevVal === nextVal) continue;
    const fmt = (v: unknown) => {
      if (v === null || v === undefined || v === "") return "Trống";
      if (typeof v === "boolean") return v ? "Mở" : "Khóa";
      if (key === "joined_on" && typeof v === "string") return formatVnDate(v);
      return String(v);
    };
    changes.push(`${fieldNames[key]}: ${fmt(prevVal)} → ${fmt(nextVal)}`);
  }
  return changes.length > 0 ? changes.join(" · ") : null;
}

export function validateProfileEditDraft(draft: EditDraft): {
  ok: true;
  normalized: {
    job_title: string | null;
    phone: string | null;
    contact_email: string | null;
    address: string | null;
    reason: string;
  };
} | { ok: false; message: string } {
  const norm = (val: string) => {
    const trimmed = val.trim();
    return trimmed === "" ? null : trimmed;
  };
  const jobTitle = norm(draft.jobTitle);
  const phone = norm(draft.phone);
  const contactEmail = norm(draft.contactEmail);
  const address = norm(draft.address);
  const reason = draft.reason.trim();

  if (jobTitle !== null && (jobTitle.length > 120 || STRICT_CTRL_REGEX.test(jobTitle))) {
    return { ok: false, message: "Chức danh tối đa 120 ký tự và không chứa ký tự điều khiển." };
  }
  if (
    phone !== null &&
    (phone.length < 8 || phone.length > 32 || !PHONE_REGEX.test(phone) || STRICT_CTRL_REGEX.test(phone))
  ) {
    return {
      ok: false,
      message: "Số điện thoại phải từ 8–32 ký tự và chỉ gồm số, +, (), dấu chấm, gạch ngang.",
    };
  }
  if (
    contactEmail !== null &&
    (contactEmail.length < 3 ||
      contactEmail.length > 254 ||
      !EMAIL_REGEX.test(contactEmail) ||
      STRICT_CTRL_REGEX.test(contactEmail))
  ) {
    return { ok: false, message: "Email liên hệ không đúng định dạng hợp lệ." };
  }
  if (address !== null && (address.length > 400 || STRICT_CTRL_REGEX.test(address))) {
    return { ok: false, message: "Địa chỉ tối đa 400 ký tự và không chứa ký tự điều khiển." };
  }
  if (reason.length < 1 || reason.length > 500 || REASON_CTRL_REGEX.test(reason)) {
    return { ok: false, message: "Vui lòng nhập lý do cập nhật (1–500 ký tự)." };
  }

  return {
    ok: true,
    normalized: {
      job_title: jobTitle,
      phone,
      contact_email: contactEmail,
      address,
      reason,
    },
  };
}

export function classifyHrpProfileApiError(
  status: number,
  payload: unknown,
): { code: string | null; message: string; unauthenticated: boolean } {
  const code =
    payload &&
    typeof payload === "object" &&
    "code" in payload &&
    typeof (payload as { code?: unknown }).code === "string"
      ? (payload as { code: string }).code
      : null;

  if (status === 401 || code === "UNAUTHENTICATED") {
    return {
      code: code ?? "UNAUTHENTICATED",
      message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại để tiếp tục.",
      unauthenticated: true,
    };
  }
  if (code === "EXTERNAL_ACCOUNT_FORBIDDEN") {
    return {
      code,
      message: "Hồ sơ nhân sự nội bộ HRP không khả dụng cho tài khoản đối tác hoặc người lao động.",
      unauthenticated: false,
    };
  }
  if (status === 403 || code === "FORBIDDEN" || code === "ACTOR_NOT_AVAILABLE") {
    return {
      code,
      message: "Bạn không có quyền xem hoặc cập nhật hồ sơ nhân sự này.",
      unauthenticated: false,
    };
  }
  if (status === 404 || code === "PERSON_NOT_FOUND" || code === "NOT_FOUND") {
    return {
      code,
      message: "Không tìm thấy hồ sơ nhân sự yêu cầu.",
      unauthenticated: false,
    };
  }
  if (status === 409 && code === "VERSION_CONFLICT") {
    return {
      code,
      message:
        "Hồ sơ vừa được người khác cập nhật (phiên bản không còn khớp). Vui lòng tải lại hồ sơ để lấy dữ liệu mới nhất trước khi lưu lại.",
      unauthenticated: false,
    };
  }
  if (status === 409 && code === "IDEMPOTENCY_CONFLICT") {
    return {
      code,
      message: "Yêu cầu gửi trùng mã giao dịch với nội dung khác. Vui lòng tải lại hồ sơ và thử lại.",
      unauthenticated: false,
    };
  }
  if (status === 400 || code === "HRP_PROFILE_VALIDATION_ERROR" || code === "ORG_VALIDATION_ERROR") {
    return {
      code,
      message: "Dữ liệu gửi lên không hợp lệ. Vui lòng kiểm tra lại định dạng các trường nhập.",
      unauthenticated: false,
    };
  }
  if (code === "CSRF_REJECTED") {
    return {
      code,
      message: "Yêu cầu bị từ chối kiểm tra nguồn gốc. Vui lòng tải lại trang và thử lại.",
      unauthenticated: false,
    };
  }
  return {
    code,
    message: "Không thể tải hoặc cập nhật hồ sơ nhân sự lúc này. Vui lòng thử lại sau.",
    unauthenticated: false,
  };
}

function generateIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `hrp-profile-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export function HrpProfileUnifiedView({
  mode,
  personId,
  reloadToken = 0,
  onFieldsUpdated,
}: {
  mode: "self" | "admin";
  personId?: string;
  reloadToken?: number;
  onFieldsUpdated?: (result: HrpProfilePatchResult) => void;
}) {
  const notify = useNotify();

  const [loadState, setLoadState] = useState<LoadState>({ kind: "loading" });
  const [activeTab, setActiveTab] = useState<HrpProfileSectionTab>("all");
  const [internalReloadTick, setInternalReloadTick] = useState(0);

  // Period filter (applied vs draft inputs)
  const [appliedRange, setAppliedRange] = useState<{ from: string; to: string } | null>(null);
  const [draftFrom, setDraftFrom] = useState("");
  const [draftTo, setDraftTo] = useState("");
  const [periodError, setPeriodError] = useState<string | null>(null);

  // Inline Admin Phase 1 fields edit state
  const [editOpen, setEditOpen] = useState(false);
  const [editBaselineVersion, setEditBaselineVersion] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft>({
    jobTitle: "",
    phone: "",
    contactEmail: "",
    address: "",
    reason: "",
  });
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [versionConflictMsg, setVersionConflictMsg] = useState<string | null>(null);
  const pendingIdemKeyRef = useRef<string | null>(null);
  const reqSeqRef = useRef(0);

  const buildFetchUrl = useCallback(
    (range: { from: string; to: string } | null): string | null => {
      const base =
        mode === "self"
          ? "/api/hrp-profiles/me"
          : personId
            ? `/api/hrp-profiles/${encodeURIComponent(personId)}`
            : null;
      if (!base) return null;
      if (!range) return base;
      const params = new URLSearchParams();
      if (range.from) params.set("from", range.from);
      if (range.to) params.set("to", range.to);
      const qs = params.toString();
      return qs ? `${base}?${qs}` : base;
    },
    [mode, personId],
  );

  useEffect(() => {
    const url = buildFetchUrl(appliedRange);
    const reqSeq = ++reqSeqRef.current;
    const controller = new AbortController();

    void (async () => {
      if (!url) {
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;
        setLoadState({
          kind: "error",
          status: 400,
          code: "HRP_PROFILE_VALIDATION_ERROR",
          message: "Thiếu mã hồ sơ nhân sự để tải dữ liệu.",
          unauthenticated: false,
        });
        return;
      }

      setLoadState((prev) => (prev.kind === "ready" ? prev : { kind: "loading" }));

      try {
        const res = await fetch(url, {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;

        const payload: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;

        if (res.status !== 200) {
          const failure = classifyHrpProfileApiError(res.status, payload);
          setLoadState({
            kind: "error",
            status: res.status,
            code: failure.code,
            message: failure.message,
            unauthenticated: failure.unauthenticated,
          });
          return;
        }

        const rawProfile =
          payload && typeof payload === "object" && "profile" in payload
            ? (payload as { profile?: unknown }).profile
            : null;
        const projected = projectHrpProfileResponse(rawProfile);
        if (!projected) {
          setLoadState({
            kind: "error",
            status: 500,
            code: "HRP_PROFILE_UNAVAILABLE",
            message: "Phản hồi hồ sơ nhân sự không đúng định dạng chuẩn.",
            unauthenticated: false,
          });
          return;
        }

        setDraftFrom(projected.period.from_date);
        setDraftTo(projected.period.to_date);
        setLoadState({ kind: "ready", profile: projected });
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;
        setLoadState({
          kind: "error",
          status: 0,
          code: null,
          message: "Không thể kết nối máy chủ để tải hồ sơ nhân sự.",
          unauthenticated: false,
        });
      }
    })();

    return () => {
      controller.abort();
    };
  }, [appliedRange, buildFetchUrl, internalReloadTick, reloadToken]);

  const data = loadState.kind === "ready" ? loadState.profile : null;

  const isSystemAdmin = useMemo(
    () =>
      Boolean(
        data?.organization_and_projects.app_authz_groups.some((group) => group.is_system_admin),
      ),
    [data],
  );
  const showAdminLinks = mode === "admin" || isSystemAdmin;

  const triggerReload = useCallback(() => {
    setEditOpen(false);
    setEditBaselineVersion(null);
    setEditError(null);
    setVersionConflictMsg(null);
    pendingIdemKeyRef.current = null;
    setInternalReloadTick((v) => v + 1);
  }, []);

  const openEditForm = useCallback(() => {
    if (!data?.person || mode !== "admin" || !data.can_edit_fields) return;
    setEditBaselineVersion(data.person.version);
    setEditDraft({
      jobTitle: data.person.job_title ?? "",
      phone: data.person.phone ?? "",
      contactEmail: data.person.contact_email ?? "",
      address: data.person.address ?? "",
      reason: "",
    });
    setEditError(null);
    setVersionConflictMsg(null);
    pendingIdemKeyRef.current = null;
    setEditOpen(true);
  }, [data, mode]);

  const cancelEditForm = useCallback(() => {
    if (editBusy) return;
    setEditOpen(false);
    setEditBaselineVersion(null);
    setEditError(null);
    setVersionConflictMsg(null);
    pendingIdemKeyRef.current = null;
  }, [editBusy]);

  const updateEditField = useCallback((field: keyof EditDraft, value: string) => {
    pendingIdemKeyRef.current = null;
    setEditDraft((prev) => ({ ...prev, [field]: value }));
  }, []);

  const handleEditSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (
      editBusy ||
      mode !== "admin" ||
      !personId ||
      !data?.person ||
      !data.can_edit_fields ||
      versionConflictMsg !== null
    ) {
      return;
    }

    const validated = validateProfileEditDraft(editDraft);
    if (!validated.ok) {
      setEditError(validated.message);
      return;
    }

    const expectedVersion = editBaselineVersion ?? data.person.version;
    const idempotencyKey = pendingIdemKeyRef.current ?? generateIdempotencyKey();
    pendingIdemKeyRef.current = idempotencyKey;

    setEditBusy(true);
    setEditError(null);
    setVersionConflictMsg(null);

    try {
      const response = await fetch(`/api/hrp-profiles/${encodeURIComponent(personId)}`, {
        method: "PATCH",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          expected_version: expectedVersion,
          job_title: validated.normalized.job_title,
          phone: validated.normalized.phone,
          contact_email: validated.normalized.contact_email,
          address: validated.normalized.address,
          reason: validated.normalized.reason,
          idempotency_key: idempotencyKey,
        }),
      });

      const payload: unknown = await response.json().catch(() => null);
      if (response.status === 200) {
        const projected = projectHrpProfilePatchResponse(payload);
        if (!projected) {
          setEditError("Máy chủ phản hồi không đúng định dạng chuẩn sau khi lưu.");
          return;
        }
        pendingIdemKeyRef.current = null;
        setEditOpen(false);
        setEditBaselineVersion(null);
        setEditError(null);
        setVersionConflictMsg(null);
        notify.success({
          title: "Đã cập nhật thông tin liên hệ và chức danh nhân sự.",
          dedupeKey: `hrp-profile-patch:${personId}:${projected.version}`,
        });
        setInternalReloadTick((v) => v + 1);
        onFieldsUpdated?.(projected);
        return;
      }

      const failure = classifyHrpProfileApiError(response.status, payload);
      if (response.status === 409 && failure.code === "VERSION_CONFLICT") {
        pendingIdemKeyRef.current = null;
        setVersionConflictMsg(failure.message);
        return;
      }
      if (response.status < 500) {
        pendingIdemKeyRef.current = null;
      }
      setEditError(failure.message);
    } catch {
      setEditError("Mất kết nối máy chủ khi lưu thay đổi. Bạn có thể bấm Lưu lại để thử tiếp.");
    } finally {
      setEditBusy(false);
    }
  };

  const handleApplyPeriod = (event: FormEvent) => {
    event.preventDefault();
    if (!draftFrom || !draftTo) {
      setPeriodError("Vui lòng chọn đầy đủ ngày bắt đầu và ngày kết thúc (dd/mm/yyyy).");
      return;
    }
    if (draftFrom > draftTo) {
      setPeriodError("Ngày bắt đầu không được lớn hơn ngày kết thúc.");
      return;
    }
    setPeriodError(null);
    setAppliedRange({ from: draftFrom, to: draftTo });
  };

  const applyQuickPeriod = (kind: "month" | "quarter") => {
    const anchorDate = data?.period.as_of_date ?? new Date().toISOString().slice(0, 10);
    const nextRange =
      kind === "month"
        ? computeCurrentMonthRange(anchorDate)
        : computeCurrentQuarterRange(anchorDate);
    setPeriodError(null);
    setDraftFrom(nextRange.from);
    setDraftTo(nextRange.to);
    setAppliedRange(nextRange);
  };

  if (loadState.kind === "loading") {
    return (
      <div className={styles.root} data-testid="hrp-profile-unified-view">
        <Card>
          <p role="status" className="py-10 text-center text-sm text-muted">
            Đang tải hồ sơ nhân sự tổng hợp…
          </p>
        </Card>
      </div>
    );
  }

  if (loadState.kind === "error") {
    const loginNext =
      mode === "self"
        ? "/profile"
        : personId
          ? `/admin/organization/persons/${encodeURIComponent(personId)}`
          : "/admin/organization/persons";
    return (
      <div className={styles.root} data-testid="hrp-profile-unified-view">
        <Alert
          tone="error"
          role="alert"
          title={
            loadState.unauthenticated
              ? "Phiên đăng nhập đã hết hạn"
              : "Không tải được hồ sơ nhân sự"
          }
        >
          <p>{loadState.message}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {loadState.unauthenticated ? (
              <Link
                href={`/login?next=${encodeURIComponent(loginNext)}`}
                className={buttonClasses({ variant: "primary", size: "sm" })}
              >
                Đăng nhập lại
              </Link>
            ) : (
              <Button variant="secondary" size="sm" onClick={triggerReload}>
                Thử tải lại
              </Button>
            )}
          </div>
        </Alert>
      </div>
    );
  }

  if (!data) return null;

  const showSection = (tab: Exclude<HrpProfileSectionTab, "all">) =>
    activeTab === "all" || activeTab === tab;

  const dateSyncMeta = dateSyncBadgeMeta(data.employment_dates.date_sync_status);
  const leaveStatusMeta = leaveEmploymentStatusBadge(data.attendance_leave_work.leave.employment_status);
  const canEdit = mode === "admin" && data.can_edit_fields && data.person !== null;
  const org = data.organization_and_projects;
  const kpi = data.recruitment_kpi;
  const work = data.attendance_leave_work;

  return (
    <div className={styles.root} data-testid="hrp-profile-unified-view">
      {/* Header */}
      <header className={styles.hero}>
        <div className={styles.heroInfo}>
          <p className={styles.eyebrow}>
            {mode === "self"
              ? "Hồ sơ nhân sự nội bộ HRP"
              : "Hồ sơ tổng hợp 360° (Tổ chức · KPI · Công & Phép · Lịch sử)"}
          </p>
          <div className={styles.titleRow}>
            {mode === "self" ? (
              <h1 className={styles.title}>
                {data.person?.full_name ?? data.account?.display_name ?? "Hồ sơ của tôi"}
              </h1>
            ) : (
              <h2 className={styles.title}>Hồ sơ chi tiết nhân sự</h2>
            )}
            {data.profile_state === "LINKED" ? (
              <StatusBadge tone="success" dot dataTestId="hrp-profile-state-badge">
                Đã liên kết tài khoản
              </StatusBadge>
            ) : data.profile_state === "PERSON_ONLY" ? (
              <StatusBadge tone="warning" dot dataTestId="hrp-profile-state-badge">
                Chưa có tài khoản đăng nhập
              </StatusBadge>
            ) : (
              <StatusBadge tone="warning" dot dataTestId="hrp-profile-state-badge">
                Chưa liên kết hồ sơ nhân sự
              </StatusBadge>
            )}
            {data.person ? (
              <StatusBadge
                tone={data.person.status === "ACTIVE" ? "success" : "neutral"}
                dot
              >
                {data.person.status === "ACTIVE" ? "Đang làm việc" : "Ngừng làm việc"}
              </StatusBadge>
            ) : null}
          </div>
          <p className={styles.subtitle}>
            {data.person ? (
              <>
                Mã NV: <span className={styles.mono}>{data.person.employee_code}</span> ·{" "}
              </>
            ) : null}
            Kỳ thống kê: {formatVnDate(data.period.from_date)} – {formatVnDate(data.period.to_date)}{" "}
            (tính đến {formatVnDate(data.period.as_of_date)})
          </p>
        </div>

        <div className={styles.heroActions}>
          {mode === "self" ? (
            <Link
              href="/dashboard/account/password"
              className={buttonClasses({ variant: "secondary", size: "sm" })}
            >
              Đổi mật khẩu
            </Link>
          ) : null}
          <Button variant="secondary" size="sm" onClick={triggerReload}>
            Tải lại hồ sơ
          </Button>
        </div>
      </header>

      {/* Profile State Banners (UNLINKED_ACCOUNT / PERSON_ONLY) */}
      {data.profile_state === "UNLINKED_ACCOUNT" ? (
        <StatusBanner
          tone="warning"
          title="Tài khoản chưa được liên kết với hồ sơ nhân sự"
          dataTestId="hrp-profile-state-banner"
        >
          <p>
            {data.guidance ??
              "Tài khoản HRP này chưa được liên kết với hồ sơ nhân sự trong hệ thống tổ chức. Vui lòng liên hệ Quản trị viên để thực hiện liên kết hồ sơ."}
          </p>
          <p className="mt-1 text-xs">
            Thông tin chấm công, nghỉ phép, báo cáo công việc và thành tích gắn với tài khoản (nếu
            có) vẫn được hiển thị ở các mục bên dưới.
          </p>
        </StatusBanner>
      ) : null}

      {data.profile_state === "PERSON_ONLY" ? (
        <StatusBanner
          tone="info"
          title="Hồ sơ nhân sự chưa có tài khoản đăng nhập hoạt động"
          dataTestId="hrp-profile-state-banner"
        >
          <p>
            Nhân sự này hiện chưa liên kết tài khoản đăng nhập đang mở. Thông tin cá nhân, lịch sử
            tổ chức, lịch sử tài khoản trước đây, KPI tuyển dụng (nếu có hồ sơ tính công) và lịch
            sử thay đổi vẫn được hiển thị đầy đủ.
          </p>
        </StatusBanner>
      ) : null}

      {/* Section Filter Tabs */}
      <nav aria-label="Điều hướng mục hồ sơ nhân sự" className={styles.tabBar}>
        {TAB_DEFINITIONS.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={isActive}
              data-testid={`hrp-profile-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`${styles.tabButton} ${isActive ? styles.tabButtonActive : ""}`}
            >
              {tab.label}
            </button>
          );
        })}
      </nav>

      <div className={styles.sectionStack}>
        {/* SECTION 1: Thông tin cá nhân & Quá trình công tác */}
        {showSection("personal") ? (
          <div data-testid="hrp-profile-section-personal">
            <Card>
              <CardHeader
                title="1. Thông tin cá nhân & Quá trình công tác"
                description={
                  mode === "self"
                    ? "Thông tin nhân sự ở chế độ chỉ đọc. Liên hệ Quản trị viên khi cần điều chỉnh thông tin cá nhân."
                    : "Thông tin liên hệ, chức danh và đối chiếu ngày vào làm giữa Hồ sơ tổ chức và Hồ sơ nghỉ phép."
                }
                action={
                  canEdit && !editOpen ? (
                    <Button
                      variant="primary"
                      size="sm"
                      data-testid="hrp-profile-edit-btn"
                      onClick={openEditForm}
                    >
                      Cập nhật liên hệ &amp; chức danh
                    </Button>
                  ) : mode === "self" ? (
                    <Link
                      href="/dashboard/account/password"
                      className={buttonClasses({ variant: "soft", size: "sm" })}
                    >
                      Đổi mật khẩu
                    </Link>
                  ) : null
                }
              />

              <div className="space-y-4">
                {data.profile_state === "UNLINKED_ACCOUNT" ? (
                  <div className={styles.subSection}>
                    <p className={styles.subSectionHint}>
                      Thông tin tài khoản đăng nhập hiện tại (chưa có bản ghi hồ sơ nhân sự để hiển
                      thị mã nhân viên, chức danh hoặc thông tin liên hệ):
                    </p>
                    <dl className={styles.fieldGrid}>
                      <div className={styles.fieldItem}>
                        <dt className={styles.fieldLabel}>Tên hiển thị tài khoản</dt>
                        <dd className={styles.fieldValue}>
                          {formatMissingText(data.account?.display_name)}
                        </dd>
                      </div>
                      <div className={styles.fieldItem}>
                        <dt className={styles.fieldLabel}>Tên đăng nhập</dt>
                        <dd className={`${styles.fieldValue} ${styles.mono}`}>
                          {formatMissingText(data.account?.login_id)}
                        </dd>
                      </div>
                      <div className={styles.fieldItem}>
                        <dt className={styles.fieldLabel}>Trạng thái đăng nhập</dt>
                        <dd className="mt-1">
                          <StatusBadge tone={data.account?.enabled ? "success" : "warning"} dot>
                            {data.account?.enabled ? "Đang mở đăng nhập" : "Đã khóa đăng nhập"}
                          </StatusBadge>
                        </dd>
                      </div>
                      <div className={styles.fieldItem}>
                        <dt className={styles.fieldLabel}>Ngày tạo tài khoản</dt>
                        <dd className={`${styles.fieldValue} ${styles.mono}`}>
                          {data.account?.account_created_at
                            ? formatVnDateTime(data.account.account_created_at)
                            : "Chưa cập nhật"}
                        </dd>
                      </div>
                    </dl>
                  </div>
                ) : data.person ? (
                  <>
                    <dl className={styles.fieldGrid}>
                      <div className={styles.fieldItem}>
                        <dt className={styles.fieldLabel}>Mã nhân viên</dt>
                        <dd className={`${styles.fieldValue} ${styles.mono}`}>
                          {data.person.employee_code}
                        </dd>
                      </div>
                      <div className={styles.fieldItem}>
                        <dt className={styles.fieldLabel}>Họ và tên</dt>
                        <dd className={styles.fieldValue}>{data.person.full_name}</dd>
                      </div>
                      <div className={styles.fieldItem}>
                        <dt className={styles.fieldLabel}>Trạng thái nhân sự</dt>
                        <dd className="mt-1">
                          <StatusBadge
                            tone={data.person.status === "ACTIVE" ? "success" : "neutral"}
                            dot
                          >
                            {data.person.status === "ACTIVE" ? "Đang làm việc" : "Ngừng làm việc"}
                          </StatusBadge>
                        </dd>
                      </div>
                      <div className={styles.fieldItem}>
                        <dt className={styles.fieldLabel}>Chức danh</dt>
                        <dd
                          className={
                            data.person.job_title ? styles.fieldValue : styles.fieldMissing
                          }
                        >
                          {formatMissingText(data.person.job_title)}
                        </dd>
                      </div>
                      <div className={styles.fieldItem}>
                        <dt className={styles.fieldLabel}>Số điện thoại</dt>
                        <dd
                          className={
                            data.person.phone
                              ? `${styles.fieldValue} ${styles.mono}`
                              : styles.fieldMissing
                          }
                        >
                          {formatMissingText(data.person.phone)}
                        </dd>
                      </div>
                      <div className={styles.fieldItem}>
                        <dt className={styles.fieldLabel}>Email liên hệ</dt>
                        <dd
                          className={
                            data.person.contact_email ? styles.fieldValue : styles.fieldMissing
                          }
                        >
                          {formatMissingText(data.person.contact_email)}
                        </dd>
                      </div>
                      <div className={styles.fieldItem}>
                        <dt className={styles.fieldLabel}>Địa chỉ</dt>
                        <dd
                          className={data.person.address ? styles.fieldValue : styles.fieldMissing}
                        >
                          {formatMissingText(data.person.address)}
                        </dd>
                      </div>
                      {data.person.deactivated_at ? (
                        <div className={styles.fieldItem}>
                          <dt className={styles.fieldLabel}>Thời điểm ngừng làm việc</dt>
                          <dd className={`${styles.fieldValue} ${styles.mono}`}>
                            {formatVnDateTime(data.person.deactivated_at)}
                            {data.person.deactivate_reason
                              ? ` (${data.person.deactivate_reason})`
                              : ""}
                          </dd>
                        </div>
                      ) : null}
                    </dl>

                    {data.person.missing_fields.length > 0 ? (
                      <div
                        className="flex flex-wrap items-center gap-1.5 text-xs text-muted"
                        data-testid="hrp-profile-missing-fields"
                      >
                        <span className="font-medium text-foreground">Thông tin chưa cập nhật:</span>
                        {data.person.missing_fields.map((field) => (
                          <StatusBadge key={field} tone="neutral">
                            {missingFieldLabel(field)}
                          </StatusBadge>
                        ))}
                      </div>
                    ) : null}

                    {/* Inline Admin Edit Form */}
                    {canEdit && editOpen ? (
                      <form
                        onSubmit={handleEditSubmit}
                        className={styles.editForm}
                        data-testid="hrp-profile-edit-form"
                      >
                        <div className={styles.subSectionTitleRow}>
                          <h3 className={styles.subSectionTitle}>
                            Chỉnh sửa thông tin liên hệ &amp; chức danh
                          </h3>
                          <span className="font-mono text-xs text-muted">
                            Phiên bản v{editBaselineVersion ?? data.person.version}
                          </span>
                        </div>

                        {versionConflictMsg ? (
                          <Alert
                            tone="warning"
                            role="alert"
                            title="Xung đột phiên bản hồ sơ (409)"
                          >
                            <p>{versionConflictMsg}</p>
                            <div className="mt-2">
                              <Button
                                variant="secondary"
                                size="sm"
                                data-testid="hrp-profile-reload-btn"
                                onClick={triggerReload}
                              >
                                Tải lại hồ sơ
                              </Button>
                            </div>
                          </Alert>
                        ) : null}

                        <div className={styles.editGrid}>
                          <div className={styles.inputGroup}>
                            <label htmlFor="hrp-edit-job-title" className={styles.inputLabel}>
                              Chức danh
                            </label>
                            <input
                              id="hrp-edit-job-title"
                              data-testid="hrp-profile-input-job-title"
                              type="text"
                              maxLength={120}
                              disabled={editBusy || versionConflictMsg !== null}
                              value={editDraft.jobTitle}
                              onChange={(e) => updateEditField("jobTitle", e.target.value)}
                              placeholder="Ví dụ: Chuyên viên Tuyển dụng"
                              className={styles.inputControl}
                            />
                          </div>
                          <div className={styles.inputGroup}>
                            <label htmlFor="hrp-edit-phone" className={styles.inputLabel}>
                              Số điện thoại
                            </label>
                            <input
                              id="hrp-edit-phone"
                              data-testid="hrp-profile-input-phone"
                              type="tel"
                              maxLength={32}
                              disabled={editBusy || versionConflictMsg !== null}
                              value={editDraft.phone}
                              onChange={(e) => updateEditField("phone", e.target.value)}
                              placeholder="Ví dụ: 0901234567"
                              className={`${styles.inputControl} ${styles.mono}`}
                            />
                          </div>
                          <div className={styles.inputGroup}>
                            <label htmlFor="hrp-edit-contact-email" className={styles.inputLabel}>
                              Email liên hệ
                            </label>
                            <input
                              id="hrp-edit-contact-email"
                              data-testid="hrp-profile-input-contact-email"
                              type="email"
                              maxLength={254}
                              disabled={editBusy || versionConflictMsg !== null}
                              value={editDraft.contactEmail}
                              onChange={(e) => updateEditField("contactEmail", e.target.value)}
                              placeholder="ten@congty.vn"
                              className={styles.inputControl}
                            />
                          </div>
                          <div className={styles.inputGroup}>
                            <label htmlFor="hrp-edit-address" className={styles.inputLabel}>
                              Địa chỉ
                            </label>
                            <input
                              id="hrp-edit-address"
                              data-testid="hrp-profile-input-address"
                              type="text"
                              maxLength={400}
                              disabled={editBusy || versionConflictMsg !== null}
                              value={editDraft.address}
                              onChange={(e) => updateEditField("address", e.target.value)}
                              placeholder="Số nhà, đường, quận/huyện, tỉnh/thành"
                              className={styles.inputControl}
                            />
                          </div>
                        </div>

                        <div className={styles.inputGroup}>
                          <label htmlFor="hrp-edit-reason" className={styles.inputLabel}>
                            Lý do cập nhật <span className="text-rose-600">*</span>
                          </label>
                          <textarea
                            id="hrp-edit-reason"
                            data-testid="hrp-profile-input-reason"
                            required
                            rows={2}
                            maxLength={500}
                            disabled={editBusy || versionConflictMsg !== null}
                            value={editDraft.reason}
                            onChange={(e) => updateEditField("reason", e.target.value)}
                            placeholder="Nhập lý do cập nhật hồ sơ (bắt buộc, 1–500 ký tự)…"
                            className={styles.textareaControl}
                          />
                        </div>

                        {editError ? (
                          <p
                            role="alert"
                            data-testid="hrp-profile-edit-error"
                            className="text-sm font-medium text-rose-700 dark:text-rose-300"
                          >
                            {editError}
                          </p>
                        ) : null}

                        <div className="flex flex-wrap justify-end gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={editBusy}
                            onClick={cancelEditForm}
                          >
                            Hủy
                          </Button>
                          <Button
                            type="submit"
                            variant="primary"
                            size="sm"
                            loading={editBusy}
                            disabled={editBusy || versionConflictMsg !== null}
                            data-testid="hrp-profile-save-btn"
                          >
                            {editBusy ? "Đang lưu…" : "Lưu thay đổi"}
                          </Button>
                        </div>
                      </form>
                    ) : null}
                  </>
                ) : null}

                {/* Employment Dates & Sync Status */}
                <div className={styles.subSection}>
                  <div className={styles.subSectionTitleRow}>
                    <h3 className={styles.subSectionTitle}>Quá trình công tác &amp; mốc ngày</h3>
                    <StatusBadge
                      tone={dateSyncMeta.tone}
                      dot
                      dataTestId="hrp-profile-date-sync-badge"
                    >
                      {dateSyncMeta.label}
                    </StatusBadge>
                  </div>

                  <div className={styles.dateCardsGrid}>
                    <div className={styles.dateCard}>
                      <div className={styles.dateCardHeader}>
                        <span className={styles.fieldLabel}>Ngày vào làm</span>
                        <StatusBadge tone="neutral">Hồ sơ tổ chức</StatusBadge>
                      </div>
                      <p className={styles.dateCardValue}>
                        {data.employment_dates.org_joined_on
                          ? formatVnDate(data.employment_dates.org_joined_on)
                          : "Chưa cập nhật"}
                      </p>
                    </div>

                    <div className={styles.dateCard}>
                      <div className={styles.dateCardHeader}>
                        <span className={styles.fieldLabel}>Ngày bắt đầu làm việc</span>
                        <StatusBadge tone="info">Hồ sơ nghỉ phép</StatusBadge>
                      </div>
                      <p className={styles.dateCardValue}>
                        {data.employment_dates.leave_work_start_date
                          ? formatVnDate(data.employment_dates.leave_work_start_date)
                          : "Chưa cập nhật"}
                      </p>
                    </div>

                    <div className={styles.dateCard}>
                      <div className={styles.dateCardHeader}>
                        <span className={styles.fieldLabel}>Ngày chính thức</span>
                        <StatusBadge tone="info">Hồ sơ nghỉ phép</StatusBadge>
                      </div>
                      <p className={styles.dateCardValue}>
                        {data.employment_dates.leave_official_effective_date
                          ? formatVnDate(data.employment_dates.leave_official_effective_date)
                          : "Chưa cập nhật"}
                      </p>
                      <div className="mt-0.5">
                        <StatusBadge tone={leaveStatusMeta.tone}>
                          {leaveStatusMeta.label}
                        </StatusBadge>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </Card>
          </div>
        ) : null}

        {/* SECTION 2: Tổ chức, Dự án & Quyền ứng dụng */}
        {showSection("org") ? (
          <div data-testid="hrp-profile-section-org">
            <Card>
              <CardHeader
                title="2. Tổ chức, Dự án & Quyền ứng dụng"
                description="Phòng ban, hồ sơ tính công tuyển dụng, phân công dự án và tách bạch rõ giữa vai trò công việc với nhóm quyền ứng dụng."
              />

              <div className="space-y-5">
                {/* Active Department & Recruiter Summary */}
                <div className={styles.splitGrid}>
                  <div className={styles.roleBox}>
                    <div className={styles.subSectionTitleRow}>
                      <h3 className={styles.subSectionTitle}>Phòng ban hiện tại</h3>
                      {org.active_department ? (
                        <StatusBadge tone="success" dot>
                          Đang hiệu lực
                        </StatusBadge>
                      ) : (
                        <StatusBadge tone="neutral">Chưa gán phòng ban</StatusBadge>
                      )}
                    </div>
                    {org.active_department ? (
                      <div className="space-y-1 text-sm">
                        <p className="font-semibold text-[var(--navy)]">
                          {org.active_department.name}{" "}
                          <span className={`${styles.mono} text-xs text-muted`}>
                            ({org.active_department.code})
                          </span>
                        </p>
                        <p className="text-xs text-muted">
                          Bắt đầu: {formatVnDate(org.active_department.started_at)}
                        </p>
                      </div>
                    ) : (
                      <p className="text-sm text-muted">Nhân sự hiện chưa thuộc phòng ban nào.</p>
                    )}
                  </div>

                  <div className={styles.roleBox}>
                    <div className={styles.subSectionTitleRow}>
                      <h3 className={styles.subSectionTitle}>Hồ sơ tính công tuyển dụng</h3>
                      {org.recruiter ? (
                        <StatusBadge tone={org.recruiter.active ? "success" : "neutral"} dot>
                          {org.recruiter.active ? "Đang hoạt động" : "Ngừng hoạt động"}
                        </StatusBadge>
                      ) : (
                        <StatusBadge tone="neutral">Chưa kích hoạt</StatusBadge>
                      )}
                    </div>
                    {org.recruiter ? (
                      <div className="space-y-1.5 text-sm">
                        <p className="font-semibold text-[var(--navy)]">
                          {org.recruiter.display_name}{" "}
                          <span className={`${styles.mono} text-xs text-muted`}>
                            ({org.recruiter.personnel_code ?? "Chưa có mã"})
                          </span>
                        </p>
                        <div className={styles.badgeWrap}>
                          <StatusBadge tone="info">
                            {org.recruiter.personnel_position === "TEAM_LEADER"
                              ? "Trưởng nhóm (TEAM_LEADER)"
                              : "Nhân viên (STAFF)"}
                          </StatusBadge>
                          {org.recruiter.link_suspended_by_disable ? (
                            <StatusBadge tone="warning">Tạm treo do khóa tài khoản</StatusBadge>
                          ) : !org.recruiter.link_verified || !org.recruiter.link_is_current ? (
                            <StatusBadge tone="warning">Liên kết tài khoản chưa hiệu lực</StatusBadge>
                          ) : null}
                        </div>
                        <div className={styles.badgeWrap}>
                          {org.recruiter.current_teams.length > 0 ? (
                            org.recruiter.current_teams.map((team) => (
                              <StatusBadge key={team.membership_id} tone="primary">
                                Tổ: {team.team_name} ({team.team_code})
                              </StatusBadge>
                            ))
                          ) : (
                            <span className="text-xs text-muted">Chưa thuộc tổ đội hiện hành.</span>
                          )}
                        </div>
                      </div>
                    ) : (
                      <p className="text-sm text-muted">
                        Nhân sự chưa có hồ sơ tính công tuyển dụng.
                      </p>
                    )}
                  </div>
                </div>

                {/* Explicit Separation: Vai trò công việc vs Nhóm quyền ứng dụng */}
                <div className={styles.splitGrid}>
                  <div className={styles.roleBox} data-testid="hrp-profile-business-roles">
                    <h3 className={styles.subSectionTitle}>Vai trò công việc (nghiệp vụ)</h3>
                    <p className={styles.subSectionHint}>
                      Phát sinh trực tiếp từ phân công Trưởng phòng, Trưởng nhóm, QLDA hoặc Kế toán
                      dự án đang có hiệu lực thực tế.
                    </p>
                    <div className={styles.badgeWrap}>
                      {org.business_roles.length > 0 ? (
                        org.business_roles.map((role) => (
                          <StatusBadge key={role} tone="primary" dot>
                            {businessRoleLabel(role)}
                          </StatusBadge>
                        ))
                      ) : (
                        <span className="text-xs text-muted">
                          Không giữ vai trò quản lý / phụ trách đặc thù nào.
                        </span>
                      )}
                    </div>
                  </div>

                  <div className={styles.roleBox} data-testid="hrp-profile-authz-groups">
                    <h3 className={styles.subSectionTitle}>
                      Nhóm quyền ứng dụng (authz_user_groups)
                    </h3>
                    <p className={styles.subSectionHint}>
                      Quyền truy cập chức năng trên ứng dụng BI, độc lập với vai trò nghiệp vụ.
                    </p>
                    {org.app_authz_groups.length > 0 ? (
                      <ul className={styles.dutyList}>
                        {org.app_authz_groups.map((group) => (
                          <li key={group.membership_id} className={styles.dutyItem}>
                            <div className={styles.dutyMeta}>
                              <p className={styles.dutyTitle}>
                                {group.group_name}{" "}
                                <span className={`${styles.mono} text-xs text-muted`}>
                                  ({group.group_code})
                                </span>
                              </p>
                              <p className={styles.dutyScope}>
                                Phòng ban nhóm: {group.department_name}
                                {group.team_name ? ` · Tổ: ${group.team_name}` : ""} · Từ{" "}
                                {formatVnDate(group.started_at)}
                              </p>
                            </div>
                            <div className={styles.badgeWrap}>
                              {group.is_system_admin ? (
                                <StatusBadge tone="primary">Admin hệ thống</StatusBadge>
                              ) : null}
                              {group.is_protected ? (
                                <StatusBadge tone="info">Được bảo vệ</StatusBadge>
                              ) : null}
                              {group.cross_department_drift ? (
                                <StatusBadge tone="warning" dot>
                                  Lệch phòng ban hiện tại
                                </StatusBadge>
                              ) : null}
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-xs text-muted">Chưa được gán nhóm quyền ứng dụng nào.</p>
                    )}
                  </div>
                </div>

                {/* Project Manager Assignments */}
                <div className={styles.subSection}>
                  <h3 className={styles.subSectionTitle}>
                    Phân công Quản lý dự án — PM ({org.project_manager_assignments.length})
                  </h3>
                  {org.project_manager_assignments.length === 0 ? (
                    <p className="text-xs text-muted">Chưa có phân công Quản lý dự án.</p>
                  ) : (
                    <DataTableContainer>
                      <table className={DATA_TABLE_CLASS}>
                        <thead className={DATA_TABLE_HEAD_CLASS}>
                          <tr>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Dự án</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Hiệu lực</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Trạng thái thực thi</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Cảnh báo lệch</th>
                          </tr>
                        </thead>
                        <tbody>
                          {org.project_manager_assignments.map((pm) => {
                            const driftText = pmDriftReasonLabel(pm.drift_reason);
                            return (
                              <tr key={pm.assignment_id} className={DATA_TABLE_ROW_CLASS}>
                                <td data-card-header="true" data-label="Dự án" className={DATA_TABLE_TD_CLASS}>
                                  <span className="font-semibold text-[var(--navy)]">
                                    {pm.project_name}
                                  </span>
                                  {!pm.project_active ? (
                                    <span className="ml-1.5 text-xs text-muted">(Ngừng hoạt động)</span>
                                  ) : null}
                                </td>
                                <td data-label="Hiệu lực" className={`${DATA_TABLE_TD_CLASS} ${styles.mono} text-xs`}>
                                  {formatVnDate(pm.valid_from)} –{" "}
                                  {pm.valid_to ? formatVnDate(pm.valid_to) : "Hiện tại"}
                                </td>
                                <td data-label="Trạng thái thực thi" className={DATA_TABLE_TD_CLASS}>
                                  <StatusBadge
                                    tone={
                                      pm.runtime_effective
                                        ? "success"
                                        : pm.is_current
                                          ? "warning"
                                          : "neutral"
                                    }
                                    dot
                                  >
                                    {pm.runtime_effective
                                      ? "Đang có hiệu lực thực thi"
                                      : pm.revoked_at
                                        ? "Đã thu hồi"
                                        : pm.is_current
                                          ? "Chưa đủ điều kiện thực thi"
                                          : "Đã kết thúc"}
                                  </StatusBadge>
                                </td>
                                <td data-label="Cảnh báo lệch" className={DATA_TABLE_TD_CLASS}>
                                  {driftText ? (
                                    <StatusBadge tone="warning">{driftText}</StatusBadge>
                                  ) : (
                                    <span className="text-xs text-muted">—</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </DataTableContainer>
                  )}
                </div>

                {/* Project Accountant Assignments */}
                <div className={styles.subSection}>
                  <h3 className={styles.subSectionTitle}>
                    Phân công Kế toán dự án ({org.project_accountant_assignments.length})
                  </h3>
                  {org.project_accountant_assignments.length === 0 ? (
                    <p className="text-xs text-muted">Chưa có phân công Kế toán dự án.</p>
                  ) : (
                    <DataTableContainer>
                      <table className={DATA_TABLE_CLASS}>
                        <thead className={DATA_TABLE_HEAD_CLASS}>
                          <tr>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Dự án</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Hiệu lực</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Trạng thái thực thi</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Điều kiện Phòng Kế toán</th>
                          </tr>
                        </thead>
                        <tbody>
                          {org.project_accountant_assignments.map((pa) => (
                            <tr key={pa.assignment_id} className={DATA_TABLE_ROW_CLASS}>
                              <td data-card-header="true" data-label="Dự án" className={DATA_TABLE_TD_CLASS}>
                                <span className="font-semibold text-[var(--navy)]">
                                  {pa.project_name}
                                </span>
                              </td>
                              <td data-label="Hiệu lực" className={`${DATA_TABLE_TD_CLASS} ${styles.mono} text-xs`}>
                                {formatVnDate(pa.valid_from)} –{" "}
                                {pa.valid_to ? formatVnDate(pa.valid_to) : "Hiện tại"}
                              </td>
                              <td data-label="Trạng thái thực thi" className={DATA_TABLE_TD_CLASS}>
                                <StatusBadge
                                  tone={
                                    pa.runtime_effective
                                      ? "success"
                                      : pa.is_current
                                        ? "warning"
                                        : "neutral"
                                  }
                                  dot
                                >
                                  {pa.runtime_effective
                                    ? "Đang có hiệu lực thực thi"
                                    : pa.is_current
                                      ? "Tạm không hiệu lực"
                                      : "Đã kết thúc"}
                                </StatusBadge>
                              </td>
                              <td data-label="Điều kiện Phòng Kế toán" className={DATA_TABLE_TD_CLASS}>
                                {pa.in_accounting_dept ? (
                                  <StatusBadge tone="success">Thuộc Phòng Kế toán</StatusBadge>
                                ) : (
                                  <StatusBadge tone="warning" dot>
                                    Ngoài Phòng Kế toán — không có hiệu lực duyệt
                                  </StatusBadge>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </DataTableContainer>
                  )}
                </div>

                {/* Team Leader Assignments */}
                {org.team_leader_assignments.length > 0 ? (
                  <div className={styles.subSection}>
                    <h3 className={styles.subSectionTitle}>
                      Phân công Trưởng nhóm tuyển dụng ({org.team_leader_assignments.length})
                    </h3>
                    <DataTableContainer>
                      <table className={DATA_TABLE_CLASS}>
                        <thead className={DATA_TABLE_HEAD_CLASS}>
                          <tr>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Tổ đội</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Hiệu lực</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Trạng thái</th>
                          </tr>
                        </thead>
                        <tbody>
                          {org.team_leader_assignments.map((tl) => (
                            <tr key={tl.assignment_id} className={DATA_TABLE_ROW_CLASS}>
                              <td data-card-header="true" data-label="Tổ đội" className={DATA_TABLE_TD_CLASS}>
                                <span className="font-semibold text-[var(--navy)]">
                                  {tl.team_name}
                                </span>{" "}
                                <span className={`${styles.mono} text-xs text-muted`}>
                                  ({tl.team_code})
                                </span>
                              </td>
                              <td data-label="Hiệu lực" className={`${DATA_TABLE_TD_CLASS} ${styles.mono} text-xs`}>
                                {formatVnDate(tl.valid_from)} –{" "}
                                {tl.valid_to ? formatVnDate(tl.valid_to) : "Hiện tại"}
                              </td>
                              <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                                <div className={styles.badgeWrap}>
                                  <StatusBadge
                                    tone={
                                      tl.runtime_effective
                                        ? "success"
                                        : tl.is_current
                                          ? "warning"
                                          : "neutral"
                                    }
                                  >
                                    {tl.runtime_effective
                                      ? "Đang hiệu lực thực thi"
                                      : tl.is_current
                                        ? "Không hiệu lực thực thi"
                                        : "Đã kết thúc"}
                                  </StatusBadge>
                                  {tl.suspended_by_account_disable ? (
                                    <StatusBadge tone="warning">Tạm treo do khóa TK</StatusBadge>
                                  ) : null}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </DataTableContainer>
                  </div>
                ) : null}

                {/* Department History, Department Head Assignments & Team History */}
                <div className="space-y-3">
                  <div className={styles.subSection}>
                    <h3 className={styles.subSectionTitle}>
                      Lịch sử phòng ban ({org.department_history.length})
                    </h3>
                    {org.department_history.length === 0 ? (
                      <p className="text-xs text-muted">Chưa có lịch sử tham gia phòng ban.</p>
                    ) : (
                      <DataTableContainer>
                        <table className={DATA_TABLE_CLASS}>
                          <thead className={DATA_TABLE_HEAD_CLASS}>
                            <tr>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Phòng ban</th>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Trạng thái</th>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Bắt đầu</th>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Kết thúc</th>
                            </tr>
                          </thead>
                          <tbody>
                            {org.department_history.map((item) => (
                              <tr key={item.membership_id} className={DATA_TABLE_ROW_CLASS}>
                                <td data-card-header="true" data-label="Phòng ban" className={DATA_TABLE_TD_CLASS}>
                                  <span className="font-semibold text-[var(--navy)]">
                                    {item.name}
                                  </span>{" "}
                                  <span className={`${styles.mono} text-xs text-muted`}>
                                    ({item.code})
                                  </span>
                                </td>
                                <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                                  <StatusBadge tone={item.is_active ? "success" : "neutral"}>
                                    {item.is_active ? "Đang hiệu lực" : "Đã kết thúc"}
                                  </StatusBadge>
                                </td>
                                <td data-label="Bắt đầu" className={`${DATA_TABLE_TD_CLASS} ${styles.mono} text-xs`}>
                                  {formatVnDate(item.started_at)}
                                </td>
                                <td data-label="Kết thúc" className={`${DATA_TABLE_TD_CLASS} ${styles.mono} text-xs`}>
                                  {item.ended_at ? formatVnDate(item.ended_at) : "—"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </DataTableContainer>
                    )}
                  </div>

                  {org.department_head_assignments.length > 0 ? (
                    <div className={styles.subSection}>
                      <h3 className={styles.subSectionTitle}>
                        Lịch sử chức danh Trưởng phòng ({org.department_head_assignments.length})
                      </h3>
                      <DataTableContainer>
                        <table className={DATA_TABLE_CLASS}>
                          <thead className={DATA_TABLE_HEAD_CLASS}>
                            <tr>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Phòng ban phụ trách</th>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Trạng thái</th>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Bắt đầu</th>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Kết thúc</th>
                            </tr>
                          </thead>
                          <tbody>
                            {org.department_head_assignments.map((head) => (
                              <tr key={head.head_assignment_id} className={DATA_TABLE_ROW_CLASS}>
                                <td data-card-header="true" data-label="Phòng ban phụ trách" className={DATA_TABLE_TD_CLASS}>
                                  <span className="font-semibold text-[var(--navy)]">
                                    {head.name}
                                  </span>{" "}
                                  <span className={`${styles.mono} text-xs text-muted`}>
                                    ({head.code})
                                  </span>
                                </td>
                                <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                                  <StatusBadge tone={head.is_active ? "primary" : "neutral"}>
                                    {head.is_active ? "Đang giữ chức danh" : "Đã kết thúc"}
                                  </StatusBadge>
                                </td>
                                <td data-label="Bắt đầu" className={`${DATA_TABLE_TD_CLASS} ${styles.mono} text-xs`}>
                                  {formatVnDate(head.started_at)}
                                </td>
                                <td data-label="Kết thúc" className={`${DATA_TABLE_TD_CLASS} ${styles.mono} text-xs`}>
                                  {head.ended_at ? formatVnDate(head.ended_at) : "—"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </DataTableContainer>
                    </div>
                  ) : null}

                  {org.recruiter && org.recruiter.team_history.length > 0 ? (
                    <div className={styles.subSection}>
                      <h3 className={styles.subSectionTitle}>
                        Lịch sử Tổ đội tuyển dụng ({org.recruiter.team_history.length})
                      </h3>
                      <DataTableContainer>
                        <table className={DATA_TABLE_CLASS}>
                          <thead className={DATA_TABLE_HEAD_CLASS}>
                            <tr>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Tổ đội</th>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Trạng thái</th>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Hiệu lực</th>
                            </tr>
                          </thead>
                          <tbody>
                            {org.recruiter.team_history.map((tm) => (
                              <tr key={tm.membership_id} className={DATA_TABLE_ROW_CLASS}>
                                <td data-card-header="true" data-label="Tổ đội" className={DATA_TABLE_TD_CLASS}>
                                  <span className="font-semibold text-[var(--navy)]">
                                    {tm.team_name}
                                  </span>{" "}
                                  <span className={`${styles.mono} text-xs text-muted`}>
                                    ({tm.team_code})
                                  </span>
                                </td>
                                <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                                  <StatusBadge tone={tm.is_current ? "success" : "neutral"}>
                                    {tm.is_current ? "Đang tham gia" : "Đã kết thúc"}
                                  </StatusBadge>
                                </td>
                                <td data-label="Hiệu lực" className={`${DATA_TABLE_TD_CLASS} ${styles.mono} text-xs`}>
                                  {formatVnDate(tm.valid_from)} –{" "}
                                  {tm.valid_to ? formatVnDate(tm.valid_to) : "Hiện tại"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </DataTableContainer>
                    </div>
                  ) : null}
                </div>

                {/* Deep-links */}
                {showAdminLinks ? (
                  <div className={styles.linkCluster}>
                    <Link
                      href="/admin/departments"
                      className={buttonClasses({ variant: "secondary", size: "sm" })}
                    >
                      Quản lý Phòng ban
                    </Link>
                    <Link
                      href="/admin/catalog/personnel"
                      className={buttonClasses({ variant: "secondary", size: "sm" })}
                    >
                      Hồ sơ tính công
                    </Link>
                    <Link
                      href="/admin/catalog/teams"
                      className={buttonClasses({ variant: "secondary", size: "sm" })}
                    >
                      Tổ đội tuyển dụng
                    </Link>
                    <Link
                      href="/direct-entry/projects"
                      className={buttonClasses({ variant: "secondary", size: "sm" })}
                    >
                      Dự án &amp; PM
                    </Link>
                    <Link
                      href="/finance/project-assignments"
                      className={buttonClasses({ variant: "secondary", size: "sm" })}
                    >
                      Phân công Kế toán dự án
                    </Link>
                    <Link
                      href="/admin/access/groups"
                      className={buttonClasses({ variant: "secondary", size: "sm" })}
                    >
                      Nhóm quyền ứng dụng
                    </Link>
                  </div>
                ) : (
                  <div className={styles.linkCluster}>
                    <Link
                      href="/direct-entry/projects"
                      className={buttonClasses({ variant: "secondary", size: "sm" })}
                    >
                      Danh sách Dự án
                    </Link>
                    {org.project_accountant_assignments.length > 0 ? (
                      <Link
                        href="/finance/project-assignments"
                        className={buttonClasses({ variant: "secondary", size: "sm" })}
                      >
                        Phân công Kế toán dự án
                      </Link>
                    ) : null}
                  </div>
                )}
              </div>
            </Card>
          </div>
        ) : null}

        {/* SECTION 3: Thành tích tuyển dụng */}
        {showSection("kpi") ? (
          <div data-testid="hrp-profile-section-kpi">
            <Card>
              <CardHeader
                title="3. Thành tích tuyển dụng"
                description={`Tổng hợp theo hồ sơ tính công tuyển dụng từ ${formatVnDate(data.period.from_date)} đến ${formatVnDate(data.period.to_date)} (khớp 100% logic Dashboard).`}
              />

              <div className="space-y-4">
                {/* Period Filter */}
                <form onSubmit={handleApplyPeriod} className={styles.periodBar}>
                  <div className={styles.periodField}>
                    <label htmlFor="hrp-kpi-from" className={styles.fieldLabel}>
                      Từ ngày
                    </label>
                    <VnDateField
                      id="hrp-kpi-from"
                      data-testid="hrp-profile-period-from"
                      value={draftFrom}
                      onChange={setDraftFrom}
                      className={`${styles.inputControl} ${styles.mono}`}
                    />
                  </div>
                  <div className={styles.periodField}>
                    <label htmlFor="hrp-kpi-to" className={styles.fieldLabel}>
                      Đến ngày
                    </label>
                    <VnDateField
                      id="hrp-kpi-to"
                      data-testid="hrp-profile-period-to"
                      value={draftTo}
                      onChange={setDraftTo}
                      className={`${styles.inputControl} ${styles.mono}`}
                    />
                  </div>
                  <div className={styles.periodActions}>
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      data-testid="hrp-profile-period-apply"
                    >
                      Áp dụng kỳ
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-testid="hrp-profile-period-month"
                      onClick={() => applyQuickPeriod("month")}
                    >
                      Tháng này
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-testid="hrp-profile-period-quarter"
                      onClick={() => applyQuickPeriod("quarter")}
                    >
                      Quý này
                    </Button>
                  </div>
                </form>

                {periodError ? (
                  <p role="alert" className="text-xs font-medium text-rose-700 dark:text-rose-300">
                    {periodError}
                  </p>
                ) : null}

                {!kpi.has_recruiter_profile ? (
                  <Alert tone="info" title="Chưa có hồ sơ tính công tuyển dụng">
                    Nhân sự này chưa gắn hồ sơ tính công tuyển dụng (recruiter). Các số liệu nhập hộ
                    người khác (nếu có) vẫn được thống kê bên dưới.
                  </Alert>
                ) : null}

                {/* KPI Metric Cards */}
                <div className={styles.kpiGrid}>
                  <div className={`${styles.kpiCard} ${styles.kpiCardHighlight}`}>
                    <p className={styles.kpiLabel}>Tuyển mới đã xác nhận</p>
                    <p className={styles.kpiValue} data-testid="hrp-kpi-hired-confirmed">
                      {kpi.hired_confirmed_count}
                    </p>
                    <p className={styles.kpiNote}>Đã xác nhận (CONFIRMED)</p>
                  </div>

                  <div className={styles.kpiCard}>
                    <p className={styles.kpiLabel}>Tuyển trực tiếp (HRP)</p>
                    <p className={styles.kpiValue} data-testid="hrp-kpi-hired-direct">
                      {kpi.hired_direct_count}
                    </p>
                    <p className={styles.kpiNote}>Nguồn HRP trực tiếp</p>
                  </div>

                  <div className={styles.kpiCard}>
                    <p className={styles.kpiLabel}>Qua CTV</p>
                    <p className={styles.kpiValue} data-testid="hrp-kpi-hired-ctv">
                      {kpi.hired_ctv_count}
                    </p>
                    <p className={styles.kpiNote}>Nguồn HRP qua Cộng tác viên</p>
                  </div>

                  <div className={`${styles.kpiCard} ${kpi.pending_transfer_count > 0 ? styles.kpiCardWarning : ""}`}>
                    <p className={styles.kpiLabel}>Chờ xác nhận</p>
                    <p className={styles.kpiValue} data-testid="hrp-kpi-pending-transfer">
                      {kpi.pending_transfer_count}
                    </p>
                    <p className={styles.kpiNote}>Chưa cộng vào tuyển mới</p>
                  </div>

                  <div className={styles.kpiCard}>
                    <p className={styles.kpiLabel}>Được nhập hộ</p>
                    <p className={styles.kpiValue} data-testid="hrp-kpi-proxy-by-others">
                      {kpi.proxy_entered_by_others_count}
                    </p>
                    <p className={styles.kpiNote}>Tính công cho nhân sự này</p>
                  </div>

                  <div className={styles.kpiCard}>
                    <p className={styles.kpiLabel}>Đã nhập hộ người khác</p>
                    <p className={styles.kpiValue} data-testid="hrp-kpi-entered-for-others">
                      {kpi.entered_for_others_count}
                    </p>
                    <p className={styles.kpiNote}>Do tài khoản này tạo giúp</p>
                  </div>
                </div>

                {/* Breakdown tables: by_project & by_team_snapshot */}
                <div className={styles.splitGrid}>
                  <div className={styles.subSection}>
                    <h3 className={styles.subSectionTitle}>
                      Phân bổ theo Dự án ({kpi.by_project.length})
                    </h3>
                    {kpi.by_project.length === 0 ? (
                      <p className="text-xs text-muted">
                        Không có hồ sơ tuyển mới xác nhận trong kỳ này.
                      </p>
                    ) : (
                      <DataTableContainer>
                        <table className={DATA_TABLE_CLASS}>
                          <thead className={DATA_TABLE_HEAD_CLASS}>
                            <tr>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Dự án</th>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Xác nhận</th>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Trực tiếp</th>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Qua CTV</th>
                            </tr>
                          </thead>
                          <tbody>
                            {kpi.by_project.map((row) => (
                              <tr key={row.project_id} className={DATA_TABLE_ROW_CLASS}>
                                <td data-card-header="true" data-label="Dự án" className={DATA_TABLE_TD_CLASS}>
                                  <span className="font-semibold text-[var(--navy)]">
                                    {row.project_name}
                                  </span>
                                </td>
                                <td data-label="Xác nhận" className={`${DATA_TABLE_TD_CLASS} font-semibold`}>
                                  {row.hired_confirmed_count}
                                </td>
                                <td data-label="Trực tiếp" className={DATA_TABLE_TD_CLASS}>
                                  {row.hired_direct_count}
                                </td>
                                <td data-label="Qua CTV" className={DATA_TABLE_TD_CLASS}>
                                  {row.hired_ctv_count}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </DataTableContainer>
                    )}
                  </div>

                  <div className={styles.subSection}>
                    <h3 className={styles.subSectionTitle}>
                      Phân bổ theo Tổ đội tại thời điểm ghi nhận ({kpi.by_team_snapshot.length})
                    </h3>
                    {kpi.by_team_snapshot.length === 0 ? (
                      <p className="text-xs text-muted">
                        Chưa có dữ liệu phân bổ theo tổ đội trong kỳ này.
                      </p>
                    ) : (
                      <DataTableContainer>
                        <table className={DATA_TABLE_CLASS}>
                          <thead className={DATA_TABLE_HEAD_CLASS}>
                            <tr>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Tổ đội</th>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Xác nhận</th>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Trực tiếp</th>
                              <th scope="col" className={DATA_TABLE_TH_CLASS}>Qua CTV</th>
                            </tr>
                          </thead>
                          <tbody>
                            {kpi.by_team_snapshot.map((row, idx) => (
                              <tr
                                key={row.team_id ?? `no-team-${idx}`}
                                className={DATA_TABLE_ROW_CLASS}
                              >
                                <td data-card-header="true" data-label="Tổ đội" className={DATA_TABLE_TD_CLASS}>
                                  <span className="font-semibold text-[var(--navy)]">
                                    {row.team_name ?? "Không thuộc tổ đội"}
                                  </span>
                                  {row.team_code ? (
                                    <span className={`ml-1 ${styles.mono} text-xs text-muted`}>
                                      ({row.team_code})
                                    </span>
                                  ) : null}
                                </td>
                                <td data-label="Xác nhận" className={`${DATA_TABLE_TD_CLASS} font-semibold`}>
                                  {row.hired_confirmed_count}
                                </td>
                                <td data-label="Trực tiếp" className={DATA_TABLE_TD_CLASS}>
                                  {row.hired_direct_count}
                                </td>
                                <td data-label="Qua CTV" className={DATA_TABLE_TD_CLASS}>
                                  {row.hired_ctv_count}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </DataTableContainer>
                    )}
                  </div>
                </div>

                {/* Historical recruiter links */}
                {kpi.historical_account_recruiter_links.length > 0 ? (
                  <div className={styles.subSection}>
                    <h3 className={styles.subSectionTitle}>
                      Hồ sơ tính công lịch sử gắn tài khoản ({kpi.historical_account_recruiter_links.length})
                    </h3>
                    <DataTableContainer>
                      <table className={DATA_TABLE_CLASS}>
                        <thead className={DATA_TABLE_HEAD_CLASS}>
                          <tr>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Hồ sơ tính công</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Hiệu lực</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Tuyển mới trong kỳ</th>
                          </tr>
                        </thead>
                        <tbody>
                          {kpi.historical_account_recruiter_links.map((item) => (
                            <tr
                              key={`${item.app_user_id}:${item.recruiter_id}`}
                              className={DATA_TABLE_ROW_CLASS}
                            >
                              <td data-card-header="true" data-label="Hồ sơ tính công" className={DATA_TABLE_TD_CLASS}>
                                <span className="font-semibold text-[var(--navy)]">
                                  {item.display_name}
                                </span>
                                {item.personnel_code ? (
                                  <span className={`ml-1 ${styles.mono} text-xs text-muted`}>
                                    ({item.personnel_code})
                                  </span>
                                ) : null}
                              </td>
                              <td data-label="Hiệu lực" className={`${DATA_TABLE_TD_CLASS} ${styles.mono} text-xs`}>
                                {formatVnDate(item.valid_from)} –{" "}
                                {item.valid_to ? formatVnDate(item.valid_to) : "Hiện tại"}
                              </td>
                              <td data-label="Tuyển mới trong kỳ" className={`${DATA_TABLE_TD_CLASS} font-semibold`}>
                                {item.hired_confirmed_count_in_period}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </DataTableContainer>
                  </div>
                ) : null}

                {/* Deep-links */}
                <div className={styles.linkCluster}>
                  <Link
                    href="/dashboard"
                    className={buttonClasses({ variant: "soft", size: "sm" })}
                  >
                    Mở Dashboard tuyển dụng
                  </Link>
                  <Link
                    href="/direct-entry/workers"
                    className={buttonClasses({ variant: "secondary", size: "sm" })}
                  >
                    Mở danh sách NLĐ
                  </Link>
                </div>
              </div>
            </Card>
          </div>
        ) : null}

        {/* SECTION 4: Chấm công, Nghỉ phép & Báo cáo công việc */}
        {showSection("work") ? (
          <div data-testid="hrp-profile-section-work">
            <Card>
              <CardHeader
                title="4. Chấm công, Nghỉ phép & Báo cáo công việc"
                description="Số dư phép năm (tính read-only), thông tin chấm công, nghĩa vụ báo cáo và quyền phê duyệt đang đảm nhiệm."
              />

              <div className="space-y-5">
                {/* Leave summary */}
                <div className={styles.subSection}>
                  <div className={styles.subSectionTitleRow}>
                    <h3 className={styles.subSectionTitle}>
                      Nghỉ phép năm {work.leave.balance.year}
                    </h3>
                    <div className={styles.badgeWrap}>
                      <StatusBadge tone={leaveStatusMeta.tone} dot>
                        {leaveStatusMeta.label}
                      </StatusBadge>
                      <StatusBadge tone="neutral">
                        Luồng duyệt: {formatRoutingSummary(work.leave.routing_summary)}
                      </StatusBadge>
                    </div>
                  </div>

                  <div className={styles.kpiGrid}>
                    <div className={styles.kpiCard}>
                      <p className={styles.kpiLabel}>Tổng cấp</p>
                      <p className={styles.kpiValue}>
                        {formatHalfDayUnits(work.leave.balance.total_granted_units)}
                      </p>
                    </div>
                    <div className={styles.kpiCard}>
                      <p className={styles.kpiLabel}>Chuyển năm</p>
                      <p className={styles.kpiValue}>
                        {formatHalfDayUnits(work.leave.balance.carry_over_units)}
                      </p>
                    </div>
                    <div className={styles.kpiCard}>
                      <p className={styles.kpiLabel}>Đang giữ chỗ</p>
                      <p className={styles.kpiValue}>
                        {formatHalfDayUnits(work.leave.balance.reserved_units)}
                      </p>
                    </div>
                    <div className={styles.kpiCard}>
                      <p className={styles.kpiLabel}>Đã dùng</p>
                      <p className={styles.kpiValue}>
                        {formatHalfDayUnits(work.leave.balance.consumed_units)}
                      </p>
                    </div>
                    <div className={`${styles.kpiCard} ${styles.kpiCardHighlight}`}>
                      <p className={styles.kpiLabel}>Khả dụng còn lại</p>
                      <p className={styles.kpiValue}>
                        {formatHalfDayUnits(work.leave.balance.available_units)}
                      </p>
                    </div>
                  </div>

                  {work.leave.recent_requests.length > 0 ? (
                    <DataTableContainer>
                      <table className={DATA_TABLE_CLASS}>
                        <thead className={DATA_TABLE_HEAD_CLASS}>
                          <tr>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Khoảng ngày nghỉ</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Loại phép</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Số ngày</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Hưởng lương</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Trạng thái</th>
                          </tr>
                        </thead>
                        <tbody>
                          {work.leave.recent_requests.map((req) => {
                            const reqBadge = leaveRequestStatusBadge(req.status);
                            return (
                              <tr key={req.request_id} className={DATA_TABLE_ROW_CLASS}>
                                <td
                                  data-card-header="true"
                                  data-label="Khoảng ngày nghỉ"
                                  className={`${DATA_TABLE_TD_CLASS} ${styles.mono} text-xs`}
                                >
                                  {req.start_date ? formatVnDate(req.start_date) : "—"}
                                  {req.end_date && req.end_date !== req.start_date
                                    ? ` – ${formatVnDate(req.end_date)}`
                                    : ""}
                                </td>
                                <td data-label="Loại phép" className={DATA_TABLE_TD_CLASS}>
                                  {req.leave_types.length > 0
                                    ? req.leave_types.map(leaveTypeShortLabel).join(", ")
                                    : "—"}
                                </td>
                                <td data-label="Số ngày" className={`${DATA_TABLE_TD_CLASS} font-medium`}>
                                  {formatHalfDayUnits(req.requested_units)}
                                </td>
                                <td data-label="Hưởng lương" className={DATA_TABLE_TD_CLASS}>
                                  {leavePayTreatmentLabel(req.pay_treatment)}
                                </td>
                                <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                                  <StatusBadge tone={reqBadge.tone}>{reqBadge.label}</StatusBadge>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </DataTableContainer>
                  ) : (
                    <p className="text-xs text-muted">Chưa có đơn nghỉ phép gần đây.</p>
                  )}

                  <div className="flex flex-wrap gap-2">
                    <Link
                      href={sanitizeInternalHref(work.leave.deep_link, "/leave")}
                      className={buttonClasses({ variant: "soft", size: "sm" })}
                    >
                      Mở Nghỉ phép
                    </Link>
                    {showAdminLinks ? (
                      <Link
                        href={sanitizeInternalHref(work.leave.admin_deep_link, "/leave/admin")}
                        className={buttonClasses({ variant: "secondary", size: "sm" })}
                      >
                        Quản trị Nghỉ phép
                      </Link>
                    ) : null}
                  </div>
                </div>

                {/* Attendance & Work Reports side by side */}
                <div className={styles.splitGrid}>
                  <div className={styles.roleBox}>
                    <h3 className={styles.subSectionTitle}>Chấm công</h3>
                    <dl className="grid grid-cols-1 gap-2.5 text-sm sm:grid-cols-2">
                      <div>
                        <dt className={styles.fieldLabel}>Chi nhánh / Điểm chấm công</dt>
                        <dd className={styles.fieldValue}>{work.attendance.branch_name}</dd>
                      </div>
                      <div>
                        <dt className={styles.fieldLabel}>Chính sách ca / khung giờ</dt>
                        <dd className={styles.fieldValue}>{work.attendance.slot_policy_name}</dd>
                      </div>
                      <div>
                        <dt className={styles.fieldLabel}>Số ngày chấm công trong kỳ</dt>
                        <dd className={styles.fieldValue}>
                          {work.attendance.period_checkin_days_count} ngày
                        </dd>
                      </div>
                      <div>
                        <dt className={styles.fieldLabel}>Giải trình chấm công</dt>
                        <dd className={styles.fieldValue}>
                          {work.attendance.pending_explanations_count} chờ duyệt ·{" "}
                          {work.attendance.approved_explanations_count} đã duyệt
                        </dd>
                      </div>
                    </dl>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <Link
                        href="/leave?tab=explanations"
                        className={buttonClasses({ variant: "secondary", size: "sm" })}
                      >
                        Giải trình chấm công
                      </Link>
                      {showAdminLinks ? (
                        <Link
                          href="/admin/attendance"
                          className={buttonClasses({ variant: "secondary", size: "sm" })}
                        >
                          Quản trị Chấm công
                        </Link>
                      ) : null}
                    </div>
                  </div>

                  <div className={styles.roleBox}>
                    <h3 className={styles.subSectionTitle}>Báo cáo công việc</h3>
                    <dl className="grid grid-cols-2 gap-2.5 text-sm">
                      <div>
                        <dt className={styles.fieldLabel}>Nghĩa vụ trong kỳ</dt>
                        <dd className={styles.fieldValue}>
                          {work.work_reports.active_obligations_count}
                        </dd>
                      </div>
                      <div>
                        <dt className={styles.fieldLabel}>Quá hạn chưa nộp</dt>
                        <dd className="mt-1">
                          <StatusBadge
                            tone={
                              work.work_reports.overdue_obligations_count > 0 ? "danger" : "success"
                            }
                          >
                            {work.work_reports.overdue_obligations_count}
                          </StatusBadge>
                        </dd>
                      </div>
                      <div>
                        <dt className={styles.fieldLabel}>Đã nộp trong kỳ</dt>
                        <dd className={styles.fieldValue}>
                          {work.work_reports.submitted_in_period_count}
                        </dd>
                      </div>
                      <div>
                        <dt className={styles.fieldLabel}>Ủy quyền đang hiệu lực</dt>
                        <dd className={styles.fieldValue}>
                          {work.work_reports.active_delegations_count}
                        </dd>
                      </div>
                    </dl>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <Link
                        href={sanitizeInternalHref(
                          work.work_reports.deep_link,
                          "/work-reports/my-reports",
                        )}
                        className={buttonClasses({ variant: "secondary", size: "sm" })}
                      >
                        Báo cáo của tôi
                      </Link>
                    </div>
                  </div>
                </div>

                {/* Approval Responsibilities */}
                <div className={styles.subSection}>
                  <h3 className={styles.subSectionTitle}>
                    Nghĩa vụ phê duyệt đang đảm nhiệm ({work.approval_responsibilities.length})
                  </h3>
                  {work.approval_responsibilities.length === 0 ? (
                    <p className="text-xs text-muted">
                      Không có nghĩa vụ phê duyệt đang kích hoạt.
                    </p>
                  ) : (
                    <ul className={styles.dutyList}>
                      {work.approval_responsibilities.map((duty) => (
                        <li key={duty.code} className={styles.dutyItem}>
                          <div className={styles.dutyMeta}>
                            <p className={styles.dutyTitle}>{duty.label}</p>
                            <p className={styles.dutyScope}>Phạm vi: {duty.scope_summary}</p>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            <Link
                              href={sanitizeInternalHref(duty.deep_link, "/dashboard")}
                              className={buttonClasses({ variant: "soft", size: "sm" })}
                            >
                              Mở màn hình duyệt
                            </Link>
                            {duty.code === "WORKER_REVIEW_HOLD_REVIEWER" ? (
                              <Link
                                href="/dashboard?tab=cccd-review"
                                className={buttonClasses({ variant: "secondary", size: "sm" })}
                              >
                                Đối chiếu CCCD
                              </Link>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </Card>
          </div>
        ) : null}

        {/* SECTION 5: Lịch sử thay đổi & Tài khoản */}
        {showSection("history") ? (
          <div data-testid="hrp-profile-section-history">
            <Card>
              <CardHeader
                title="5. Lịch sử thay đổi & Tài khoản"
                description="Lịch sử liên kết tài khoản đăng nhập (hỗ trợ đổi tài khoản / tái tuyển) và nhật ký kiểm toán bất biến."
              />

              <div className="space-y-5">
                {/* Account Link History */}
                <div className={styles.subSection}>
                  <h3 className={styles.subSectionTitle}>
                    Lịch sử liên kết tài khoản ({data.account_link_history.length})
                  </h3>
                  {data.account_link_history.length === 0 ? (
                    <p className="text-xs text-muted">Chưa có lịch sử liên kết tài khoản.</p>
                  ) : (
                    <DataTableContainer>
                      <table className={DATA_TABLE_CLASS}>
                        <thead className={DATA_TABLE_HEAD_CLASS}>
                          <tr>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Tài khoản</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Trạng thái</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Bắt đầu</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Kết thúc</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Lý do</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.account_link_history.map((item) => (
                            <tr key={item.link_id} className={DATA_TABLE_ROW_CLASS}>
                              <td data-card-header="true" data-label="Tài khoản" className={DATA_TABLE_TD_CLASS}>
                                <span className={`${styles.mono} font-semibold text-[var(--navy)]`}>
                                  {item.login_id ?? "Chưa có tên đăng nhập"}
                                </span>
                                {item.display_name ? (
                                  <p className="text-xs text-muted">{item.display_name}</p>
                                ) : null}
                              </td>
                              <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                                <div className={styles.badgeWrap}>
                                  <StatusBadge tone={item.is_active ? "success" : "neutral"}>
                                    {item.is_active ? "Đang liên kết" : "Đã kết thúc"}
                                  </StatusBadge>
                                  <StatusBadge tone={item.enabled ? "info" : "warning"}>
                                    {item.enabled ? "TK đang mở" : "TK đang khóa"}
                                  </StatusBadge>
                                </div>
                              </td>
                              <td data-label="Bắt đầu" className={`${DATA_TABLE_TD_CLASS} ${styles.mono} text-xs`}>
                                {formatVnDate(item.started_at)}
                              </td>
                              <td data-label="Kết thúc" className={`${DATA_TABLE_TD_CLASS} ${styles.mono} text-xs`}>
                                {item.ended_at ? formatVnDate(item.ended_at) : "—"}
                              </td>
                              <td data-label="Lý do" className={`${DATA_TABLE_TD_CLASS} text-xs`}>
                                {item.reason}
                                {item.ended_reason ? ` · Kết thúc: ${item.ended_reason}` : ""}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </DataTableContainer>
                  )}
                </div>

                {/* Immutable Audit History */}
                <div className={styles.subSection}>
                  <h3 className={styles.subSectionTitle}>
                    Nhật ký thay đổi hồ sơ &amp; tài khoản ({data.audit_history.length})
                  </h3>
                  {data.audit_history.length === 0 ? (
                    <p className="text-xs text-muted">Chưa có bản ghi nhật ký thay đổi.</p>
                  ) : (
                    <DataTableContainer>
                      <table className={DATA_TABLE_CLASS}>
                        <thead className={DATA_TABLE_HEAD_CLASS}>
                          <tr>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Thời gian</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Nguồn</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Thao tác</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Người thực hiện</th>
                            <th scope="col" className={DATA_TABLE_TH_CLASS}>Chi tiết / Lý do</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.audit_history.map((item) => {
                            const diffSummary = summarizeAuditSnapshots(
                              item.before_snapshot,
                              item.after_snapshot,
                            );
                            return (
                              <tr
                                key={`${item.source}:${item.event_id}`}
                                className={DATA_TABLE_ROW_CLASS}
                              >
                                <td
                                  data-card-header="true"
                                  data-label="Thời gian"
                                  className={`${DATA_TABLE_TD_CLASS} ${styles.mono} text-xs whitespace-nowrap`}
                                >
                                  {formatVnDateTime(item.created_at)}
                                </td>
                                <td data-label="Nguồn" className={DATA_TABLE_TD_CLASS}>
                                  <StatusBadge
                                    tone={item.source === "ORG_AUDIT" ? "primary" : "info"}
                                  >
                                    {item.source === "ORG_AUDIT" ? "Hồ sơ tổ chức" : "Tài khoản"}
                                  </StatusBadge>
                                </td>
                                <td data-label="Thao tác" className={`${DATA_TABLE_TD_CLASS} font-medium`}>
                                  {auditActionLabel(item.action)}
                                </td>
                                <td data-label="Người thực hiện" className={DATA_TABLE_TD_CLASS}>
                                  {item.actor_display_name ?? "Hệ thống"}
                                </td>
                                <td data-label="Chi tiết / Lý do" className={`${DATA_TABLE_TD_CLASS} text-xs`}>
                                  {item.reason ? <p className="text-foreground">{item.reason}</p> : null}
                                  {diffSummary ? (
                                    <p className={styles.snapshotText}>{diffSummary}</p>
                                  ) : !item.reason ? (
                                    <span className="text-muted">—</span>
                                  ) : null}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </DataTableContainer>
                  )}
                </div>
              </div>
            </Card>
          </div>
        ) : null}
      </div>
    </div>
  );
}

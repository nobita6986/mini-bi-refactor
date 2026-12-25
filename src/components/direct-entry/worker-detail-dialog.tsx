"use client";

/**
 * W2S1 + Phase 5.3 - Hop thoai chi tiet NLĐ dung chung, mo tu danh sach NLĐ.
 *
 * - MOT Radix Dialog duy nhat cho moi danh sach (recruited/managed/team/all); khong tao
 *   route/page chi tiet thu hai. Mobile: `styles.documentsDialog` chuyen toan chieu rong
 *   kem sticky footer + `env(safe-area-inset-bottom)`.
 * - Hien thi ma ho so goc (`NLD-xxxxxxx`) cung ma dot (`employee_code`), trang thai
 *   xac nhan tiep nhan (`Đang làm · Chờ xác nhận` / `Đã xác nhận`), nhan nguon tai lieu
 *   dinh danh ke thua (`Dùng từ hồ sơ gốc`) va hop dong theo tung dot (`Theo đợt làm việc này`).
 * - Ho tro sua thong tin ca nhan tren ho so goc (`PATCH /api/direct-entry/worker-profiles/[workerId]`,
 *   CCCD chi doc) va sua thong tin dac quyen (`POST .../privileged-edit`, ho tro doi CCCD khi
 *   du quyen va chua bi khoa `cccd_locked`).
 */

import { useEffect, useId, useRef, useState } from "react";
import { Dialog } from "radix-ui";

import {
  ImageLightboxDialog,
  type ImageLightboxTarget,
} from "@/components/ui/image-lightbox-dialog";

import type { WorkerDirectoryRow } from "@/lib/direct-entry/worker-directory-contract";
import {
  fetchWorkerDetail,
  workerCccdPreviewUrl,
  workerCccdPreviewable,
  workerDocumentReady,
  workerDocumentStatusLabel,
  type WorkerDetailDocument,
  type WorkerDetailDocumentType,
  type WorkerDetailProjection,
} from "@/lib/direct-entry/worker-detail-projection";
import {
  DOCUMENT_TYPE_LABELS,
  PAYMENT_STATE_LABELS,
} from "@/lib/direct-entry/change-request-read-projection";
import {
  WORKER_EPISODE_CONTRACT_LABEL,
  WORKER_INHERITED_DOCUMENT_LABEL,
  genderUiLabel,
  intakeConfirmationStatusUiLabel,
  workerEpisodeWorkStatusLabel,
} from "@/lib/direct-entry/display-labels";
import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { useNotify } from "@/components/ui/notify-provider";
import { VnDateField } from "@/components/ui/vn-date-field";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";
import {
  bankAccountSummary,
  lastDecisionLabel,
  pendingRequestLabel,
} from "@/lib/direct-entry/worker-operations-model";
import {
  WORKER_LOCKED_NATIONAL_ID_HINT,
  WorkerAccountProvisionControl,
} from "./worker-account-provision-control";
import { WorkerPortraitPanel } from "./worker-portrait-panel";
import {
  BORROWED_CCCD_HELPER_NOTE,
  formatBorrowedCccdBadge,
  validateBorrowedCccdFields,
} from "./borrowed-cccd-helpers";
import styles from "./direct-entry-shell.module.css";

const DOCUMENT_ORDER: readonly WorkerDetailDocumentType[] = [
  "CCCD_FRONT", "CCCD_BACK", "EMPLOYMENT_CONTRACT", "BANK_QR",
];
const DETAIL_DOCUMENT_LABELS: Readonly<Record<WorkerDetailDocumentType, string>> = Object.freeze({
  ...DOCUMENT_TYPE_LABELS,
  BANK_QR: "Ảnh mã QR nhận tiền (Bank / ZaloPay / MoMo)",
});

export const WORKER_DETAIL_PREVIEW_PENDING_NOTE =
  "Ảnh CCCD chỉ xem được khi máy chủ xác nhận hồ sơ đã sẵn sàng và bạn có quyền xem. " +
  "Hợp đồng lao động được mở/tải qua luồng tài liệu được bảo vệ hiện có.";

export const WORKER_DETAIL_LOAD_FAILED_MESSAGE = "Không tải được chi tiết người lao động.";

const PAYMENT_STATE_FALLBACK = "Không xác định";
const CCCD_12_RE = /^[0-9]{12}$/;

export type RootProfileEditSnapshot = {
  worker_id: string;
  worker_code: string;
  version: number;
  display_name: string;
  gender: "MALE" | "FEMALE" | "OTHER" | null;
  date_of_birth: string | null;
  national_id: string | null;
  national_id_masked: string | null;
  national_id_issued_at: string | null;
  national_id_issued_place: string | null;
  address: string | null;
  phone: string | null;
  phone_masked?: boolean;
  cccd_locked: boolean;
  created_at?: string | null;
  created_by_display_name?: string | null;
  allowed_actions: {
    can_intake_edit: boolean;
    can_privileged_edit: boolean;
    can_privileged_edit_cccd: boolean;
    can_attach_project: boolean;
  };
};

export type RootProfileFormState = {
  display_name: string;
  gender: string;
  date_of_birth: string;
  national_id: string;
  national_id_issued_at: string;
  national_id_issued_place: string;
  address: string;
  phone: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function projectRootProfileForEdit(payload: unknown): RootProfileEditSnapshot | null {
  if (!isRecord(payload) || payload.ok !== true || !isRecord(payload.profile)) return null;
  const p = payload.profile;
  if (
    typeof p.worker_id !== "string" ||
    typeof p.worker_code !== "string" ||
    typeof p.version !== "number" ||
    !Number.isSafeInteger(p.version) ||
    p.version < 1 ||
    typeof p.display_name !== "string" ||
    !isRecord(p.allowed_actions)
  ) {
    return null;
  }
  const actions = p.allowed_actions;
  const gender =
    p.gender === "MALE" || p.gender === "FEMALE" || p.gender === "OTHER" ? p.gender : null;
  return {
    worker_id: p.worker_id,
    worker_code: p.worker_code,
    version: p.version,
    display_name: p.display_name,
    gender,
    date_of_birth: nullableString(p.date_of_birth),
    national_id: nullableString(p.national_id),
    national_id_masked: nullableString(p.national_id_masked),
    national_id_issued_at: nullableString(p.national_id_issued_at),
    national_id_issued_place: nullableString(p.national_id_issued_place),
    address: nullableString(p.address),
    phone: nullableString(p.phone),
    phone_masked: p.phone_masked === true,
    cccd_locked: p.cccd_locked === true,
    created_at: nullableString(p.created_at),
    created_by_display_name: nullableString(p.created_by_display_name),
    allowed_actions: {
      can_intake_edit: actions.can_intake_edit === true,
      can_privileged_edit: actions.can_privileged_edit === true,
      can_privileged_edit_cccd: actions.can_privileged_edit_cccd === true,
      can_attach_project: actions.can_attach_project === true,
    },
  };
}

export function rootProfileFormFromSnapshot(
  snapshot: RootProfileEditSnapshot,
): RootProfileFormState {
  return {
    display_name: snapshot.display_name,
    gender: snapshot.gender ?? "",
    date_of_birth: snapshot.date_of_birth ?? "",
    national_id: snapshot.national_id ?? "",
    national_id_issued_at: snapshot.national_id_issued_at ?? "",
    national_id_issued_place: snapshot.national_id_issued_place ?? "",
    address: snapshot.address ?? "",
    phone: snapshot.phone_masked ? "" : (snapshot.phone ?? ""),
  };
}

export function buildRootProfilePatch(
  baseline: RootProfileEditSnapshot,
  form: RootProfileFormState,
  allowCccd: boolean,
): { ok: true; patch: Record<string, string | null> } | { ok: false; message: string } {
  const patch: Record<string, string | null> = {};
  const nextName = form.display_name.normalize("NFC").trim().replace(/\s+/g, " ");
  if (nextName.length < 1 || nextName.length > 256) {
    return { ok: false, message: "Họ tên người lao động không được để trống." };
  }
  if (nextName !== baseline.display_name) {
    patch.display_name = nextName;
  }

  const nextGender = form.gender.trim() === "" ? null : form.gender.trim();
  if (nextGender !== null && nextGender !== "MALE" && nextGender !== "FEMALE" && nextGender !== "OTHER") {
    return { ok: false, message: "Giới tính không hợp lệ." };
  }
  if (nextGender !== baseline.gender) {
    patch.gender = nextGender;
  }

  const optionalPairs: Array<[keyof RootProfileFormState, string | null]> = [
    ["date_of_birth", baseline.date_of_birth],
    ["national_id_issued_at", baseline.national_id_issued_at],
    ["national_id_issued_place", baseline.national_id_issued_place],
    ["address", baseline.address],
  ];
  for (const [key, baseVal] of optionalPairs) {
    const trimmed = form[key].trim();
    const nextVal = trimmed === "" ? null : trimmed;
    if (nextVal !== (baseVal ?? null)) {
      patch[key] = nextVal;
    }
  }

  const trimmedPhone = form.phone.trim();
  if (baseline.phone_masked) {
    if (trimmedPhone !== "") {
      if (trimmedPhone.includes("*")) {
        return {
          ok: false,
          message: "Vui lòng nhập đầy đủ số điện thoại mới (không chứa ký tự *).",
        };
      }
      patch.phone = trimmedPhone;
    }
  } else {
    const nextPhone = trimmedPhone === "" ? null : trimmedPhone;
    if (nextPhone !== (baseline.phone ?? null)) {
      patch.phone = nextPhone;
    }
  }

  if (allowCccd) {
    const cleanedCccd = form.national_id.replace(/[\s.-]+/g, "");
    const baseCccd = baseline.national_id ?? "";
    if (cleanedCccd !== baseCccd) {
      if (!CCCD_12_RE.test(cleanedCccd) || cleanedCccd === "000000000000") {
        return {
          ok: false,
          message: "Số CCCD phải gồm đúng 12 chữ số (giữ nguyên số 0 ở đầu nếu có).",
        };
      }
      patch.national_id = cleanedCccd;
    }
  }

  if (Object.keys(patch).length === 0) {
    return { ok: false, message: "Chưa có thay đổi nào so với hồ sơ gốc hiện tại." };
  }
  return { ok: true, patch };
}

export function resolveRootEditSubmissionPlan(params: {
  snapshot: RootProfileEditSnapshot;
  form: RootProfileFormState;
  changingCccd: boolean;
  cccdLocked: boolean;
}): {
  canEditCccd: boolean;
  isCccdChanging: boolean;
  isPrivileged: boolean;
  showReason: boolean;
} {
  const canEditCccd =
    params.snapshot.allowed_actions.can_privileged_edit_cccd && !params.cccdLocked;
  const cleanedCccd = params.form.national_id.replace(/[\s.-]+/g, "");
  const baseCccd = params.snapshot.national_id ?? "";
  const isCccdChanging = canEditCccd && params.changingCccd && cleanedCccd !== baseCccd;
  const lacksIntakeEdit = !params.snapshot.allowed_actions.can_intake_edit;
  return {
    canEditCccd,
    isCccdChanging,
    isPrivileged: isCccdChanging || lacksIntakeEdit,
    showReason: (canEditCccd && params.changingCccd) || lacksIntakeEdit,
  };
}

export function rootProfileEditErrorMessage(status: number, code?: string | null): string {
  if (code === "WORKER_IDENTITY_DUPLICATE_CCCD") {
    return "Số CCCD mới đã thuộc về một hồ sơ NLĐ khác. Không thể lưu trùng CCCD.";
  }
  if (code === "WORKER_CCCD_LOCKED_BY_ACCOUNT") {
    return "Số CCCD đã bị khóa vì hồ sơ đang gắn tài khoản Cổng NLĐ.";
  }
  if (code === "WORKER_CCCD_IMMUTABLE_IN_INTAKE") {
    return "Không thể đổi số CCCD ở chế độ cập nhật thông tin cá nhân.";
  }
  if (code === "VERSION_CONFLICT" || status === 409) {
    return "Hồ sơ gốc vừa thay đổi ở nơi khác. Vui lòng tải lại trước khi lưu.";
  }
  if (code === "WORKER_EDIT_REASON_REQUIRED") {
    return "Vui lòng nhập lý do chỉnh sửa thông tin NLĐ.";
  }
  if (code === "WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED") {
    return "Hồ sơ đang có nhiều đợt làm việc ở nhiều dự án; cần quyền quản trị cao hơn để chỉnh sửa.";
  }
  if (
    code === "WORKER_PRIVILEGED_EDIT_DENIED" ||
    code === "WORKER_IDENTITY_INTAKE_DENIED" ||
    status === 403
  ) {
    return "Bạn không có quyền chỉnh sửa hồ sơ gốc này.";
  }
  if (status === 401) {
    return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  }
  if (code === "WORKER_NATIONAL_ID_INVALID") {
    return "Số CCCD phải gồm đúng 12 chữ số.";
  }
  return "Không lưu được thay đổi hồ sơ gốc. Vui lòng kiểm tra lại dữ liệu và thử lại.";
}

export function borrowedCccdEditErrorMessage(status: number, code?: string | null): string {
  if (code === "BORROWED_HOLDER_NAME_REQUIRED") {
    return "Vui lòng nhập Họ tên người cho mượn CCCD.";
  }
  if (code === "BORROWED_HOLDER_CCCD_INVALID") {
    return "Số CCCD người cho mượn phải gồm đúng 12 chữ số hợp lệ (giữ nguyên số 0 ở đầu).";
  }
  if (code === "VERSION_CONFLICT" || status === 409) {
    return "Đợt làm việc vừa thay đổi ở nơi khác. Vui lòng tải lại trước khi lưu.";
  }
  if (status === 403) {
    return "Bạn không có quyền chỉnh sửa thông tin mượn CCCD của đợt làm việc này.";
  }
  if (status === 401) {
    return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  }
  return "Không lưu được thông tin mượn CCCD. Vui lòng kiểm tra lại và thử lại.";
}

function makeEditIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `profile-edit-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function paymentStateLabel(state: string): string {
  return (PAYMENT_STATE_LABELS as Readonly<Record<string, string>>)[state] ?? PAYMENT_STATE_FALLBACK;
}

function fieldValue(value: string | null): string {
  return value === null || value.trim() === "" ? "Chưa khai báo" : value;
}

function workerDetailStatusTone(
  status: string,
  confirmationStatus?: string | null,
): BadgeTone {
  if (status === "OFF") return "neutral";
  if (status === "UNCONFIRMED" || (status === "ON" && confirmationStatus === "PENDING")) {
    return "warning";
  }
  if (status === "ON") return "success";
  return "neutral";
}

function latestByType(
  documents: readonly WorkerDetailDocument[],
  type: WorkerDetailDocumentType,
): WorkerDetailDocument | null {
  let latest: WorkerDetailDocument | null = null;
  for (const document of documents) {
    if (document.document_type !== type) continue;
    if (latest === null || document.version > latest.version) latest = document;
  }
  return latest;
}

/**
 * W2S1: xem anh CCCD qua route RIENG `cccd-preview`. Endpoint van la authority cuoi cung:
 * tai lieu khong san sang / ngoai scope / sai MIME deu tra loi va UI chi hien "khong xem duoc".
 * KHONG dung portrait preview cho CCCD.
 */
function CccdPreview({
  entryId,
  documentId,
  label,
}: {
  entryId: string;
  documentId: string;
  label: string;
}) {
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [retry, setRetry] = useState(0);
  const [lightbox, setLightbox] = useState<ImageLightboxTarget | null>(null);
  const previewSrc = workerCccdPreviewUrl(entryId, documentId);
  return (
    <figure className={styles.portraitFigure} data-testid={`cccd-preview-${documentId}`}>
      <button
        type="button"
        onClick={() => {
          if (state === "error") return;
          setLightbox({
            src: previewSrc,
            alt: "Ảnh " + label + " của người lao động",
            title: "Ảnh " + label,
          });
        }}
        title="Bấm để phóng to xem rõ"
        className="group relative inline-block cursor-zoom-in rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- route preview CCCD riêng tư cần session cookie; next/image optimizer chạy server-side nên không có cookie của phiên */}
        <img
          key={`${documentId}:${retry}`}
          src={previewSrc}
          alt={"Ảnh " + label + " của người lao động"}
          className={styles.portraitImage}
          onLoad={() => setState("ready")}
          onError={() => setState("error")}
        />
        {state === "ready" ? (
          <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-85 group-hover:opacity-100">
            Phóng to
          </span>
        ) : null}
      </button>
      <figcaption className={styles.documentStatus}>
        {state === "loading" ? "Đang tải ảnh " + label + "…" : null}
        {state === "ready" ? "Ảnh " + label + " hiện hành (bấm ảnh để phóng to)." : null}
        {state === "error"
          ? "Không xem được ảnh (có thể ngoài phạm vi được phép hoặc hồ sơ chưa sẵn sàng)."
          : null}
      </figcaption>
      {state === "error" ? (
        <button
          type="button"
          className={styles.secondaryButton}
          onClick={() => {
            setState("loading");
            setRetry((value) => value + 1);
          }}
        >
          Thử tải lại ảnh
        </button>
      ) : null}
      <ImageLightboxDialog target={lightbox} onClose={() => setLightbox(null)} />
    </figure>
  );
}

export type WorkerDetailDialogProps = {
  row: WorkerDirectoryRow | null;
  onOpenChange(open: boolean): void;
  /** Tra focus ve nut da mo dialog khi dong (Radix khong tu lam khi khong dung Trigger). */
  openerRef?: { current: HTMLElement | null };
  workerPortalEnabled?: boolean;
  onAccountProvisioned?: (entryId: string, workerId?: string | null) => void;
  onProfileUpdated?: () => void;
  onAdminDeleteEpisode?: (row: WorkerDirectoryRow) => void;
};

export function WorkerDetailDialog({
  row,
  onOpenChange,
  openerRef,
  workerPortalEnabled = false,
  onAccountProvisioned,
  onProfileUpdated,
  onAdminDeleteEpisode,
}: WorkerDetailDialogProps) {
  const open = row !== null;
  const headerBorrowedRow = row as (WorkerDirectoryRow & {
    is_borrowed_id?: boolean;
    borrowed_holder_full_name?: string | null;
    borrowed_holder_cccd_masked?: string | null;
  }) | null;
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.drawerOverlay} data-ui-overlay-motion="true" />
        {open && row ? (
          <Dialog.Content
            className={styles.documentsDialog}
            data-testid="worker-detail-dialog"
            data-ui-drawer-motion="right"
            aria-describedby="worker-detail-description"
            onCloseAutoFocus={(event) => {
              if (openerRef?.current) {
                event.preventDefault();
                openerRef.current.focus();
              }
            }}>
            <header className="shrink-0 border-b border-border bg-surface px-5 pt-4 pb-3 sm:px-6 sm:pt-5">
              <div className="flex items-start justify-between gap-3">
                <Dialog.Title className={styles.drawerTitle}>
                  Chi tiết người lao động — {row.display_name}
                </Dialog.Title>
                <Dialog.Close asChild>
                  <button type="button" className={styles.secondaryButton}>Đóng</button>
                </Dialog.Close>
              </div>
              <Dialog.Description id="worker-detail-description" className={`${styles.drawerDescription} mt-1 mb-0`}>
                {row.worker_code ? (
                  <>
                    Mã NLĐ: <strong data-testid="worker-detail-worker-code">{row.worker_code}</strong>
                    {" · "}Mã đợt: <strong>{row.employee_code}</strong>
                  </>
                ) : (
                  <>
                    Mã đợt: <strong>{row.employee_code}</strong>
                  </>
                )}
              </Dialog.Description>
              {headerBorrowedRow?.is_borrowed_id === true ? (
                <div className="mt-2">
                  <StatusBadge
                    tone="warning"
                    className="!h-auto max-w-full !whitespace-normal text-left leading-snug"
                    data-testid="worker-detail-header-borrowed-badge"
                  >
                    {formatBorrowedCccdBadge(
                      headerBorrowedRow.borrowed_holder_full_name,
                      headerBorrowedRow.borrowed_holder_cccd_masked,
                    )}
                  </StatusBadge>
                </div>
              ) : null}
            </header>
            <div
              data-testid="worker-detail-scroll-body"
              className="min-h-0 flex-1 overflow-y-auto px-5 py-4 pb-6 sm:px-6"
            >
              <WorkerDetailBody
                key={row.entry_id}
                row={row}
                workerPortalEnabled={workerPortalEnabled}
                onAccountProvisioned={onAccountProvisioned}
                onProfileUpdated={onProfileUpdated}
                onAdminDeleteEpisode={onAdminDeleteEpisode}
              />
            </div>
            <footer
              data-testid="worker-detail-sticky-footer"
              className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-surface px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6"
            >
              <Dialog.Close asChild>
                <button type="button" className={styles.secondaryButton}>Đóng</button>
              </Dialog.Close>
            </footer>
          </Dialog.Content>
        ) : null}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function WorkerDetailBody({
  row,
  workerPortalEnabled = false,
  onAccountProvisioned,
  onProfileUpdated,
  onAdminDeleteEpisode,
}: {
  row: WorkerDirectoryRow;
  workerPortalEnabled?: boolean;
  onAccountProvisioned?: (entryId: string, workerId?: string | null) => void;
  onProfileUpdated?: () => void;
  onAdminDeleteEpisode?: (row: WorkerDirectoryRow) => void;
}) {
  const notify = useNotify();
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [detail, setDetail] = useState<WorkerDetailProjection | null>(null);
  const [rootProfile, setRootProfile] = useState<RootProfileEditSnapshot | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [editing, setEditing] = useState(false);
  const [changingCccd, setChangingCccd] = useState(false);
  const [editForm, setEditForm] = useState<RootProfileFormState | null>(null);
  const [editReason, setEditReason] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editNeedsReload, setEditNeedsReload] = useState(false);
  const editKeyRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const reasonFieldId = useId();

  // Per-episode Borrowed CCCD edit state
  const [editingBorrowed, setEditingBorrowed] = useState(false);
  const [borrowedChecked, setBorrowedChecked] = useState(false);
  const [borrowedNameInput, setBorrowedNameInput] = useState("");
  const [borrowedCccdInput, setBorrowedCccdInput] = useState("");
  const [borrowedBusy, setBorrowedBusy] = useState(false);
  const [borrowedError, setBorrowedError] = useState<string | null>(null);
  const [borrowedNeedsReload, setBorrowedNeedsReload] = useState(false);
  const borrowedKeyRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const borrowedCheckboxId = useId();
  const borrowedNameId = useId();
  const borrowedCccdId = useId();
  const borrowedNoteId = useId();

  useEffect(() => {
    let cancelled = false;
    void fetchWorkerDetail(row.entry_id, fetch).then(async (projection) => {
      if (cancelled) return;
      if (projection === null) {
        setState("error");
        return;
      }
      setDetail(projection);
      const targetWorkerId = projection.workerId ?? row.worker_id ?? null;
      if (targetWorkerId) {
        try {
          const profileRes = await fetch(
            `/api/direct-entry/worker-profiles/${encodeURIComponent(targetWorkerId)}`,
            {
              cache: "no-store",
              credentials: "same-origin",
              headers: { accept: "application/json" },
            },
          );
          if (!cancelled && profileRes.ok) {
            const rawProfile = (await profileRes.json().catch(() => null)) as unknown;
            const projectedProfile = projectRootProfileForEdit(rawProfile);
            if (!cancelled) {
              setRootProfile(projectedProfile);
            }
          }
        } catch {
          // Root profile metadata is additive; keep entry detail usable.
        }
      }
      if (!cancelled) {
        setState("ready");
      }
    });
    return () => { cancelled = true; };
  }, [row.entry_id, row.worker_id, reloadKey]);

  function startRootEdit(): void {
    if (!rootProfile) return;
    setEditing(true);
    setChangingCccd(false);
    setEditForm(rootProfileFormFromSnapshot(rootProfile));
    setEditReason("");
    setEditError(null);
    setEditNeedsReload(false);
    editKeyRef.current = null;
  }

  async function submitRootEdit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!rootProfile || !editForm || !editing || editBusy) return;
    const cccdLockedNow = rootProfile.cccd_locked || detail?.cccdLocked === true;
    const plan = resolveRootEditSubmissionPlan({
      snapshot: rootProfile,
      form: editForm,
      changingCccd,
      cccdLocked: cccdLockedNow,
    });

    const built = buildRootProfilePatch(
      rootProfile,
      editForm,
      plan.canEditCccd && changingCccd,
    );
    if (!built.ok) {
      setEditError(built.message);
      return;
    }

    const trimmedReason = editReason.trim();
    if (plan.isPrivileged && trimmedReason.length === 0) {
      setEditError("Vui lòng nhập lý do chỉnh sửa thông tin NLĐ.");
      return;
    }

    const endpoint = plan.isPrivileged
      ? `/api/direct-entry/worker-profiles/${encodeURIComponent(rootProfile.worker_id)}/privileged-edit`
      : `/api/direct-entry/worker-profiles/${encodeURIComponent(rootProfile.worker_id)}`;
    const method = plan.isPrivileged ? "POST" : "PATCH";
    const requestPayload = plan.isPrivileged
      ? {
          expected_version: rootProfile.version,
          patch: built.patch,
          reason: trimmedReason,
        }
      : {
          expected_version: rootProfile.version,
          patch: built.patch,
        };
    const fingerprint = `${method}:${rootProfile.worker_id}:${rootProfile.version}:${JSON.stringify(requestPayload)}`;
    if (editKeyRef.current?.fingerprint !== fingerprint) {
      editKeyRef.current = { fingerprint, key: makeEditIdempotencyKey() };
    }

    setEditBusy(true);
    setEditError(null);
    setEditNeedsReload(false);
    try {
      const response = await fetch(endpoint, {
        method,
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "idempotency-key": editKeyRef.current.key,
        },
        credentials: "same-origin",
        body: JSON.stringify(requestPayload),
      });
      const body = (await response.json().catch(() => null)) as {
        ok?: unknown;
        code?: unknown;
        profile?: unknown;
      } | null;
      setEditBusy(false);
      if (response.status !== 200 || body?.ok !== true) {
        const code = typeof body?.code === "string" ? body.code : null;
        if (response.status === 409 && code === "VERSION_CONFLICT") {
          setEditNeedsReload(true);
        }
        setEditError(rootProfileEditErrorMessage(response.status, code));
        return;
      }
      const refreshed = projectRootProfileForEdit({ ok: true, profile: body.profile });
      if (refreshed) {
        setRootProfile(refreshed);
      }
      setEditing(false);
      setChangingCccd(false);
      setEditForm(null);
      setEditReason("");
      notify.success({
        title: plan.isPrivileged
          ? "Đã cập nhật hồ sơ gốc NLĐ (giữ nguyên mã NLD) và đồng bộ sang các đợt làm việc."
          : "Đã cập nhật thông tin cá nhân trên hồ sơ gốc NLĐ.",
      });
      setState("loading");
      setReloadKey((value) => value + 1);
      onProfileUpdated?.();
    } catch {
      setEditBusy(false);
      setEditError("Mất kết nối khi lưu hồ sơ gốc. Bạn có thể bấm Lưu lại an toàn.");
    }
  }

  function startBorrowedEdit(initial: {
    isBorrowed: boolean;
    holderName: string | null;
    holderCccd: string | null;
  }): void {
    setEditingBorrowed(true);
    setBorrowedChecked(initial.isBorrowed);
    setBorrowedNameInput(initial.isBorrowed ? (initial.holderName ?? "") : "");
    setBorrowedCccdInput(initial.isBorrowed ? (initial.holderCccd ?? "") : "");
    setBorrowedError(null);
    setBorrowedNeedsReload(false);
    borrowedKeyRef.current = null;
  }

  async function submitBorrowedEdit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!detail || !editingBorrowed || borrowedBusy) return;
    const validated = validateBorrowedCccdFields({
      isBorrowedId: borrowedChecked,
      holderFullName: borrowedNameInput,
      holderCccd: borrowedCccdInput,
    });
    if (!validated.ok) {
      setBorrowedError(validated.message);
      return;
    }

    const requestPayload = {
      expected_entry_version: detail.entryVersion,
      patch: {
        is_borrowed_id: validated.is_borrowed_id,
        borrowed_holder_full_name: validated.borrowed_holder_full_name,
        borrowed_holder_cccd: validated.borrowed_holder_cccd,
      },
      reason: null,
    };
    const fingerprint = `${detail.entryId}:${detail.entryVersion}:${JSON.stringify(requestPayload)}`;
    if (borrowedKeyRef.current?.fingerprint !== fingerprint) {
      borrowedKeyRef.current = { fingerprint, key: makeEditIdempotencyKey() };
    }

    setBorrowedBusy(true);
    setBorrowedError(null);
    setBorrowedNeedsReload(false);
    try {
      const response = await fetch(
        `/api/direct-entry/entries/${encodeURIComponent(detail.entryId)}/privileged-edit`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "idempotency-key": borrowedKeyRef.current.key,
          },
          credentials: "same-origin",
          body: JSON.stringify(requestPayload),
        },
      );
      const body = (await response.json().catch(() => null)) as {
        ok?: unknown;
        code?: unknown;
      } | null;
      setBorrowedBusy(false);
      if (response.status !== 200 || body?.ok !== true) {
        const code = typeof body?.code === "string" ? body.code : null;
        if (response.status === 409 && (code === null || code === "VERSION_CONFLICT")) {
          setBorrowedNeedsReload(true);
        }
        setBorrowedError(borrowedCccdEditErrorMessage(response.status, code));
        return;
      }
      setEditingBorrowed(false);
      notify.success({
        title: validated.is_borrowed_id
          ? "Đã cập nhật thông tin mượn CCCD cho đợt làm việc này."
          : "Đã tắt đánh dấu mượn CCCD cho đợt làm việc này.",
      });
      setState("loading");
      setReloadKey((value) => value + 1);
      onProfileUpdated?.();
    } catch {
      setBorrowedBusy(false);
      setBorrowedError("Mất kết nối khi lưu thông tin mượn CCCD. Vui lòng thử lại.");
    }
  }

  if (state === "loading" && detail === null) {
    return <p role="status" className={styles.documentStatus}>Đang tải chi tiết người lao động…</p>;
  }
  if ((state === "error" && detail === null) || detail === null) {
    return (
      <div role="alert" className={styles.documentError}>
        <p>{WORKER_DETAIL_LOAD_FAILED_MESSAGE}</p>
        <button type="button" className={styles.secondaryButton}
          onClick={() => { setState("loading"); setReloadKey((value) => value + 1); }}>
          Thử lại
        </button>
      </div>
    );
  }

  const bank = bankAccountSummary(row.payment);
  const displayWorkerCode = detail.workerCode ?? rootProfile?.worker_code ?? row.worker_code ?? null;
  const displayName = rootProfile?.display_name ?? detail.worker.display_name;
  const displayGender = rootProfile ? rootProfile.gender : detail.worker.gender;
  const displayDob = rootProfile ? rootProfile.date_of_birth : detail.worker.date_of_birth;
  const displayIssuedAt = rootProfile
    ? rootProfile.national_id_issued_at
    : detail.worker.national_id_issued_at;
  const displayIssuedPlace = rootProfile
    ? rootProfile.national_id_issued_place
    : detail.worker.national_id_issued_place;
  const displayAddress = rootProfile ? rootProfile.address : detail.worker.address;
  const displayPhone = rootProfile ? rootProfile.phone : detail.worker.phone;
  const displayCccd =
    rootProfile?.national_id ?? detail.worker.national_id ?? rootProfile?.national_id_masked ?? null;
  const isCccdLocked = rootProfile?.cccd_locked === true || detail.cccdLocked === true;
  const canOpenRootEdit = Boolean(
    rootProfile &&
      (rootProfile.allowed_actions.can_intake_edit ||
        rootProfile.allowed_actions.can_privileged_edit),
  );
  const editPlan =
    rootProfile && editForm
      ? resolveRootEditSubmissionPlan({
          snapshot: rootProfile,
          form: editForm,
          changingCccd,
          cccdLocked: isCccdLocked,
        })
      : null;
  const confirmationLabel = intakeConfirmationStatusUiLabel(
    detail.intakeConfirmationStatus ?? row.intake_confirmation_status,
  );
  const workStatusDisplay = workerEpisodeWorkStatusLabel(
    detail.employment.status,
    detail.intakeConfirmationStatus ?? row.intake_confirmation_status,
  );
  const workStatusTone = workerDetailStatusTone(
    detail.employment.status,
    detail.intakeConfirmationStatus ?? row.intake_confirmation_status,
  );
  const detailWithBorrowed = detail as WorkerDetailProjection & {
    isBorrowedId?: boolean;
    borrowedHolderFullName?: string | null;
    borrowedHolderCccdMasked?: string | null;
    borrowedHolderCccd?: string | null;
  };
  const rowWithBorrowed = row as WorkerDirectoryRow & {
    is_borrowed_id?: boolean;
    borrowed_holder_full_name?: string | null;
    borrowed_holder_cccd_masked?: string | null;
  };
  const effectiveIsBorrowed =
    detailWithBorrowed.isBorrowedId ?? rowWithBorrowed.is_borrowed_id === true;
  const effectiveBorrowedHolderName =
    detailWithBorrowed.borrowedHolderFullName ?? rowWithBorrowed.borrowed_holder_full_name ?? null;
  const effectiveBorrowedHolderCccdMasked =
    detailWithBorrowed.borrowedHolderCccdMasked ?? rowWithBorrowed.borrowed_holder_cccd_masked ?? null;
  const effectiveBorrowedHolderCccd = detailWithBorrowed.borrowedHolderCccd ?? null;
  const canEditEpisodeBorrowed = row.allowed_actions.direct_edit === true;

  return (
    <div className={styles.workerDetailGrid}>
      <div className={styles.workerDetailSidebar}>
        <WorkerPortraitPanel
          entryId={detail.entryId}
          entryVersion={detail.entryVersion}
          portrait={detail.portrait}
          canUpload={false}
          onEntryVersionChange={() => undefined}
          onPortraitChanged={() => undefined}
        />

        <section className={styles.documentSection} aria-labelledby="worker-detail-person">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className={styles.documentTitle} id="worker-detail-person">Thông tin người lao động</h3>
            {canOpenRootEdit && !editing ? (
              <button
                type="button"
                data-testid="worker-detail-edit-btn"
                className={styles.secondaryButton}
                onClick={() => startRootEdit()}
              >
                Sửa thông tin NLĐ
              </button>
            ) : null}
          </div>

          {isCccdLocked ? (
            <p
              role="status"
              data-testid="worker-detail-cccd-locked-banner"
              className="mt-2 rounded-lg border border-sky-500/40 bg-sky-50 p-2.5 text-xs text-sky-800 dark:bg-sky-950/40 dark:text-sky-200"
            >
              {WORKER_LOCKED_NATIONAL_ID_HINT}
            </p>
          ) : null}

          {editing && rootProfile && editForm && editPlan ? (
            <form
              data-testid="worker-detail-edit-form"
              className="mt-3 space-y-3"
              onSubmit={(event) => void submitRootEdit(event)}
            >
              <p className="text-xs text-muted">
                {`Chỉnh sửa hồ sơ gốc ${rootProfile.worker_code}. ${
                  changingCccd
                    ? "Đổi số CCCD cần nhập lý do và sẽ đồng bộ sang các đợt liên kết."
                    : "Số CCCD mặc định chỉ đọc."
                }`}
              </p>

              <div className={styles.field}>
                <label htmlFor="root-edit-display-name">Họ tên</label>
                <input
                  id="root-edit-display-name"
                  data-testid="root-edit-display-name"
                  value={editForm.display_name}
                  disabled={editBusy}
                  onChange={(event) => {
                    const value = event.target.value;
                    setEditForm((curr) => (curr ? { ...curr, display_name: value } : curr));
                  }}
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="root-edit-national-id">CCCD</label>
                {changingCccd && editPlan.canEditCccd ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      id="root-edit-national-id"
                      data-testid="root-edit-national-id"
                      inputMode="numeric"
                      className="min-w-0 flex-1"
                      value={editForm.national_id}
                      disabled={editBusy}
                      onChange={(event) => {
                        const value = event.target.value;
                        setEditForm((curr) => (curr ? { ...curr, national_id: value } : curr));
                      }}
                    />
                    <button
                      type="button"
                      data-testid="root-edit-cancel-cccd-btn"
                      className={styles.secondaryButton}
                      disabled={editBusy}
                      onClick={() => {
                        setChangingCccd(false);
                        setEditForm((curr) =>
                          curr ? { ...curr, national_id: rootProfile.national_id ?? "" } : curr,
                        );
                        setEditError(null);
                      }}
                    >
                      Hủy đổi CCCD
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-muted/60 px-3 py-2">
                    <span
                      id="root-edit-national-id"
                      data-testid="root-edit-national-id-readonly"
                      className="font-mono text-sm text-foreground"
                    >
                      {rootProfile.national_id ?? rootProfile.national_id_masked ?? "Chưa khai báo"}
                    </span>
                    {editPlan.canEditCccd ? (
                      <button
                        type="button"
                        data-testid="root-edit-change-cccd-btn"
                        className={styles.secondaryButton}
                        disabled={editBusy}
                        onClick={() => {
                          setChangingCccd(true);
                          setEditError(null);
                        }}
                      >
                        Đổi số CCCD
                      </button>
                    ) : null}
                  </div>
                )}
              </div>

              <div className={styles.field}>
                <label htmlFor="root-edit-gender">Giới tính</label>
                <select
                  id="root-edit-gender"
                  data-testid="root-edit-gender"
                  value={editForm.gender}
                  disabled={editBusy}
                  onChange={(event) => {
                    const value = event.target.value;
                    setEditForm((curr) => (curr ? { ...curr, gender: value } : curr));
                  }}
                >
                  <option value="">Chưa chọn</option>
                  <option value="FEMALE">Nữ</option>
                  <option value="MALE">Nam</option>
                  <option value="OTHER">Khác</option>
                </select>
              </div>

              <div className={styles.field}>
                <label htmlFor="root-edit-dob">Ngày sinh</label>
                <VnDateField
                  id="root-edit-dob"
                  value={editForm.date_of_birth}
                  disabled={editBusy}
                  onChange={(iso) =>
                    setEditForm((curr) => (curr ? { ...curr, date_of_birth: iso } : curr))
                  }
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="root-edit-phone">Số điện thoại</label>
                <input
                  id="root-edit-phone"
                  data-testid="root-edit-phone"
                  inputMode="numeric"
                  placeholder={
                    rootProfile.phone_masked && rootProfile.phone
                      ? `Đang ẩn (${rootProfile.phone}) — để trống nếu giữ nguyên`
                      : undefined
                  }
                  value={editForm.phone}
                  disabled={editBusy}
                  onChange={(event) => {
                    const value = event.target.value;
                    setEditForm((curr) => (curr ? { ...curr, phone: value } : curr));
                  }}
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="root-edit-address">Địa chỉ</label>
                <input
                  id="root-edit-address"
                  data-testid="root-edit-address"
                  value={editForm.address}
                  disabled={editBusy}
                  onChange={(event) => {
                    const value = event.target.value;
                    setEditForm((curr) => (curr ? { ...curr, address: value } : curr));
                  }}
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="root-edit-issued-at">Ngày cấp</label>
                <VnDateField
                  id="root-edit-issued-at"
                  value={editForm.national_id_issued_at}
                  disabled={editBusy}
                  onChange={(iso) =>
                    setEditForm((curr) => (curr ? { ...curr, national_id_issued_at: iso } : curr))
                  }
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="root-edit-issued-place">Nơi cấp</label>
                <input
                  id="root-edit-issued-place"
                  data-testid="root-edit-issued-place"
                  value={editForm.national_id_issued_place}
                  disabled={editBusy}
                  onChange={(event) => {
                    const value = event.target.value;
                    setEditForm((curr) =>
                      curr ? { ...curr, national_id_issued_place: value } : curr,
                    );
                  }}
                />
              </div>

              {editPlan.showReason ? (
                <div className={styles.field}>
                  <label htmlFor={reasonFieldId}>Lý do chỉnh sửa</label>
                  <textarea
                    id={reasonFieldId}
                    data-testid="root-edit-reason"
                    maxLength={1000}
                    required={editPlan.isPrivileged}
                    disabled={editBusy}
                    placeholder="Nhập lý do chỉnh sửa thông tin NLĐ…"
                    value={editReason}
                    onChange={(event) => setEditReason(event.target.value)}
                  />
                </div>
              ) : null}

              {editError ? (
                <div role="alert" data-testid="worker-detail-edit-error" className={styles.documentError}>
                  <p>{editError}</p>
                  {editNeedsReload ? (
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={() => {
                        setEditing(false);
                        setChangingCccd(false);
                        setState("loading");
                        setReloadKey((value) => value + 1);
                      }}
                    >
                      Tải lại hồ sơ
                    </button>
                  ) : null}
                </div>
              ) : null}

              <div className="flex flex-wrap justify-end gap-2 pt-1">
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={editBusy}
                  onClick={() => {
                    setEditing(false);
                    setChangingCccd(false);
                    setEditForm(null);
                    setEditError(null);
                  }}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  data-testid="root-edit-submit"
                  className={styles.primaryButton}
                  disabled={editBusy}
                >
                  {editBusy ? "Đang lưu…" : "Lưu thay đổi"}
                </button>
              </div>
            </form>
          ) : (
            <dl className={styles.profileFieldList}>
              {displayWorkerCode ? (
                <>
                  <dt>Mã NLĐ</dt>
                  <dd className="font-mono font-semibold">{displayWorkerCode}</dd>
                </>
              ) : null}
              <dt>Mã đợt</dt>
              <dd className="font-mono">{row.employee_code}</dd>
              <dt>Họ tên</dt>
              <dd>{displayName}</dd>
              <dt>Giới tính</dt>
              <dd>{genderUiLabel(displayGender) || "Chưa khai báo"}</dd>
              <dt>Ngày sinh</dt>
              <dd>{formatVnDate(displayDob, "Chưa khai báo")}</dd>
              <dt>CCCD</dt>
              <dd>{fieldValue(displayCccd)}</dd>
              <dt>Ngày cấp</dt>
              <dd>{formatVnDate(displayIssuedAt, "Chưa khai báo")}</dd>
              <dt>Nơi cấp</dt>
              <dd>{fieldValue(displayIssuedPlace)}</dd>
              <dt>Địa chỉ</dt>
              <dd>{fieldValue(displayAddress)}</dd>
              <dt>Số điện thoại</dt>
              <dd>{fieldValue(displayPhone)}</dd>
            </dl>
          )}
        </section>
      </div>

      <div className={styles.workerDetailMain}>
        {workerPortalEnabled ? (
          <WorkerAccountProvisionControl
            entryId={detail.entryId}
            entryVersion={detail.entryVersion}
            workerId={rootProfile?.worker_id ?? detail.workerId ?? row.worker_id ?? null}
            profileVersion={rootProfile?.version ?? null}
            onProvisioned={onAccountProvisioned}
            onReloadProfile={() => { setState("loading"); setReloadKey((v) => v + 1); }}
          />
        ) : null}

        <section className={styles.documentSection} aria-labelledby="worker-detail-job">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className={styles.documentTitle} id="worker-detail-job">Công việc và dự án</h3>
            {(detail.canAdminDeleteEpisode === true || row.can_admin_delete_episode === true) &&
            onAdminDeleteEpisode ? (
              <button
                type="button"
                data-testid="worker-detail-admin-delete-episode-btn"
                onClick={() => onAdminDeleteEpisode(row)}
                className="inline-flex min-h-8 items-center justify-center rounded-full border border-red-500/40 bg-red-50 px-3 py-1 text-xs font-medium text-red-700 transition-colors hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/40 dark:bg-red-950/40 dark:text-red-300"
              >
                Xóa đợt làm việc
              </button>
            ) : null}
          </div>
          <dl className={styles.profileFieldList}>
            <dt>Dự án</dt>
            <dd>{row.project_display}</dd>
            {(detail.assignmentKind ?? row.assignment_kind) === "TEMPORARY_LOAN" ? (
              <>
                <dt>Hình thức điều động</dt>
                <dd
                  data-testid="worker-detail-assignment-kind"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  <StatusBadge tone="info">Điều động tăng cường tạm thời</StatusBadge>
                  {(detail.loanHomeProjectName ?? row.loan_home_project_name) ? (
                    <span className="text-xs text-muted">
                      Biên chế gốc: {detail.loanHomeProjectName ?? row.loan_home_project_name}
                    </span>
                  ) : null}
                  {(detail.intakeConfirmationStatus ?? row.intake_confirmation_status) ===
                    "CONFIRMED" &&
                  (detail.countsForRecruitmentKpi ?? row.counts_for_recruitment_kpi) === false ? (
                    <span className="text-xs text-muted">(Không tính công lặp 30 ngày)</span>
                  ) : null}
                </dd>
              </>
            ) : (detail.activeLoanOutProjectName ?? row.active_loan_out_project_name) ? (
              <>
                <dt>Trạng thái tăng cường</dt>
                <dd data-testid="worker-detail-active-loan-out">
                  <StatusBadge tone="info">
                    Đang tăng cường tại{" "}
                    {detail.activeLoanOutProjectName ?? row.active_loan_out_project_name}
                  </StatusBadge>
                </dd>
              </>
            ) : null}
            <dt>Ngày bắt đầu làm việc</dt>
            <dd>{formatVnDate(row.first_work_date)}</dd>
            <dt>Loại hình lao động</dt>
            <dd>{row.labor_type_display}</dd>
            <dt>Người tuyển / nhà cung cấp</dt>
            <dd>{row.recruiter_display + " · " + detail.providerLabel}</dd>
            {detail.collaboratorId && (
              <>
                <dt>Cộng tác viên (CTV)</dt>
                <dd>
                  {detail.collaboratorDisplayName
                    ? `${detail.collaboratorDisplayName} (${detail.collaboratorId})`
                    : detail.collaboratorId}
                </dd>
              </>
            )}
            <dt>Trạng thái làm việc</dt>
            <dd data-testid="worker-detail-work-status" className="flex flex-wrap items-center gap-1.5">
              <StatusBadge tone={workStatusTone} dot>
                {workStatusDisplay}
              </StatusBadge>
              {detail.employment.status !== "OFF" ? (
                <span className="text-xs text-muted">
                  (từ {formatVnDate(detail.employment.effective_date)})
                </span>
              ) : null}
            </dd>
            {detail.employment.status === "OFF" ? (
              <>
                <dt>Ngày nghỉ việc</dt>
                <dd data-testid="worker-detail-leave-date" className="font-medium text-foreground">
                  {formatVnDate(detail.employment.leave_date ?? detail.employment.effective_date)}
                </dd>
                {detail.employment.leave_reason && detail.employment.leave_reason.trim().length > 0 ? (
                  <>
                    <dt>Lý do nghỉ việc</dt>
                    <dd data-testid="worker-detail-leave-reason">
                      {detail.employment.leave_reason}
                    </dd>
                  </>
                ) : null}
              </>
            ) : null}
            {confirmationLabel ? (
              <>
                <dt>Xác nhận tiếp nhận</dt>
                <dd data-testid="worker-detail-confirmation-status">{confirmationLabel}</dd>
              </>
            ) : null}
            <dt>Thời gian nhập liệu</dt>
            <dd>{formatVnDateTime(detail.createdAt)}</dd>
            <dt>Người nhập liệu</dt>
            <dd>{detail.createdBy.displayName ?? detail.createdBy.loginId ?? "Không xác định"}
              {detail.createdBy.displayName && detail.createdBy.loginId &&
                detail.createdBy.displayName !== detail.createdBy.loginId
                ? ` · ${detail.createdBy.loginId}`
                : ""}
            </dd>
          </dl>
        </section>

        {(effectiveIsBorrowed || canEditEpisodeBorrowed) ? (
          <section
            className={styles.documentSection}
            aria-labelledby="worker-detail-borrowed-cccd"
            data-testid="worker-detail-borrowed-section"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className={styles.documentTitle} id="worker-detail-borrowed-cccd">
                Mượn CCCD (theo đợt làm việc)
              </h3>
              {canEditEpisodeBorrowed && !editingBorrowed ? (
                <button
                  type="button"
                  data-testid="worker-detail-borrowed-edit-btn"
                  className={styles.secondaryButton}
                  onClick={() =>
                    startBorrowedEdit({
                      isBorrowed: effectiveIsBorrowed,
                      holderName: effectiveBorrowedHolderName,
                      holderCccd: effectiveBorrowedHolderCccd,
                    })
                  }
                >
                  {effectiveIsBorrowed ? "Sửa mượn CCCD" : "Đánh dấu mượn CCCD"}
                </button>
              ) : null}
            </div>

            {editingBorrowed && canEditEpisodeBorrowed ? (
              <form
                data-testid="worker-detail-borrowed-form"
                className="mt-3 space-y-3"
                onSubmit={(event) => void submitBorrowedEdit(event)}
              >
                <label
                  htmlFor={borrowedCheckboxId}
                  className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold text-foreground"
                >
                  <input
                    id={borrowedCheckboxId}
                    type="checkbox"
                    data-testid="worker-detail-borrowed-checkbox"
                    aria-describedby={borrowedNoteId}
                    className="size-4 shrink-0 accent-primary"
                    checked={borrowedChecked}
                    disabled={borrowedBusy}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setBorrowedChecked(checked);
                      setBorrowedError(null);
                      if (!checked) {
                        setBorrowedNameInput("");
                        setBorrowedCccdInput("");
                      }
                    }}
                  />
                  <span>Mượn CCCD</span>
                </label>

                <p
                  id={borrowedNoteId}
                  data-testid="worker-detail-borrowed-note"
                  className="text-xs text-muted"
                >
                  {BORROWED_CCCD_HELPER_NOTE}
                </p>

                {borrowedChecked ? (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className={styles.field}>
                      <label htmlFor={borrowedNameId}>Họ tên người cho mượn *</label>
                      <input
                        id={borrowedNameId}
                        type="text"
                        required
                        maxLength={256}
                        aria-describedby={borrowedNoteId}
                        data-testid="worker-detail-borrowed-name-input"
                        placeholder="Nhập họ tên người cho mượn CCCD"
                        value={borrowedNameInput}
                        disabled={borrowedBusy}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setBorrowedNameInput(value);
                          setBorrowedError(null);
                        }}
                      />
                    </div>
                    <div className={styles.field}>
                      <label htmlFor={borrowedCccdId}>Số CCCD người cho mượn *</label>
                      <input
                        id={borrowedCccdId}
                        type="text"
                        inputMode="numeric"
                        maxLength={12}
                        required
                        aria-describedby={borrowedNoteId}
                        data-testid="worker-detail-borrowed-cccd-input"
                        placeholder="Nhập đủ 12 chữ số CCCD"
                        className="font-mono"
                        value={borrowedCccdInput}
                        disabled={borrowedBusy}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setBorrowedCccdInput(value);
                          setBorrowedError(null);
                        }}
                      />
                    </div>
                  </div>
                ) : null}

                {borrowedError ? (
                  <div
                    role="alert"
                    data-testid="worker-detail-borrowed-error"
                    className={styles.documentError}
                  >
                    <p>{borrowedError}</p>
                    {borrowedNeedsReload ? (
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() => {
                          setEditingBorrowed(false);
                          setState("loading");
                          setReloadKey((value) => value + 1);
                        }}
                      >
                        Tải lại hồ sơ
                      </button>
                    ) : null}
                  </div>
                ) : null}

                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    disabled={borrowedBusy}
                    onClick={() => {
                      setEditingBorrowed(false);
                      setBorrowedError(null);
                    }}
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    data-testid="worker-detail-borrowed-submit"
                    className={styles.primaryButton}
                    disabled={borrowedBusy}
                  >
                    {borrowedBusy ? "Đang lưu…" : "Lưu mượn CCCD"}
                  </button>
                </div>
              </form>
            ) : effectiveIsBorrowed ? (
              <div className="mt-2 space-y-2">
                <StatusBadge
                  tone="warning"
                  className="!h-auto max-w-full !whitespace-normal text-left leading-snug"
                  data-testid="worker-detail-borrowed-badge"
                >
                  {formatBorrowedCccdBadge(
                    effectiveBorrowedHolderName,
                    effectiveBorrowedHolderCccdMasked,
                    effectiveBorrowedHolderCccd,
                  )}
                </StatusBadge>
                <dl className={styles.profileFieldList}>
                  <dt>Họ tên người cho mượn</dt>
                  <dd data-testid="worker-detail-borrowed-holder-name">
                    {fieldValue(effectiveBorrowedHolderName)}
                  </dd>
                  <dt>Số CCCD người cho mượn</dt>
                  <dd className="font-mono" data-testid="worker-detail-borrowed-holder-cccd">
                    {fieldValue(effectiveBorrowedHolderCccd ?? effectiveBorrowedHolderCccdMasked)}
                  </dd>
                </dl>
              </div>
            ) : (
              <p className={styles.documentStatus} role="status">
                Đợt làm việc này không sử dụng CCCD mượn.
              </p>
            )}
          </section>
        ) : null}

        <section className={styles.documentSection} aria-labelledby="worker-detail-payment">
          <h3 className={styles.documentTitle} id="worker-detail-payment">Thanh toán</h3>
          {bank === null ? (
            <p className={styles.documentStatus} role="status">
              Không có thông tin thanh toán trong phạm vi được xem.
            </p>
          ) : (
            <dl className={styles.profileFieldList}>
              <dt>Trạng thái</dt>
              <dd>{paymentStateLabel(bank.state)}</dd>
              <dt>Số tài khoản</dt>
              <dd>{fieldValue(bank.accountNumber)}</dd>
              <dt>Ngân hàng</dt>
              <dd>{fieldValue(detail.paymentBankName ?? bank.bankId)}</dd>
              <dt>Chủ tài khoản</dt>
              <dd>{fieldValue(bank.accountHolder)}</dd>
            </dl>
          )}
        </section>

        <section className={styles.documentSection} aria-labelledby="worker-detail-changes">
          <h3 className={styles.documentTitle} id="worker-detail-changes">Thay đổi gần nhất</h3>
          {pendingRequestLabel(row) === null && lastDecisionLabel(row) === null ? (
            <p className={styles.documentStatus} role="status">
              Không có yêu cầu thay đổi đang chờ và chưa có quyết định nào.
            </p>
          ) : (
            <dl className={styles.profileFieldList}>
              <dt>Yêu cầu đang chờ</dt>
              <dd>{pendingRequestLabel(row) ?? "Không có"}</dd>
              <dt>Quyết định gần nhất</dt>
              <dd>{lastDecisionLabel(row) ?? "Chưa có"}</dd>
            </dl>
          )}
        </section>

        <section className={styles.documentSection} aria-labelledby="worker-detail-documents">
          <h3 className={styles.documentTitle} id="worker-detail-documents">
            Tình trạng từng loại hồ sơ
          </h3>
          <ul className={styles.profileRowList} data-testid="worker-detail-documents">
            {DOCUMENT_ORDER.map((type) => {
              const document = latestByType(detail.documents, type);
              const isInheritedIdentity =
                type !== "EMPLOYMENT_CONTRACT" &&
                document !== null &&
                typeof document.inherited_from_entry_id === "string" &&
                document.inherited_from_entry_id.length > 0;
              return (
                <li key={type} className={styles.profileSection}>
                  <p className={styles.documentStatus}>
                    <strong>{DETAIL_DOCUMENT_LABELS[type]}</strong>
                    {" · "}
                    {document === null
                      ? "Chưa có hồ sơ"
                      : (workerDocumentReady(document) ? "Đã có · " : "Chưa sẵn sàng · ") +
                        workerDocumentStatusLabel(document.upload_status) +
                        " · v" + document.version}
                    {isInheritedIdentity ? (
                      <span
                        data-testid={`worker-detail-doc-inherited-${type}`}
                        className="ml-2 inline-flex rounded-full border border-sky-500/40 bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-800 dark:bg-sky-950/40 dark:text-sky-200"
                      >
                        {WORKER_INHERITED_DOCUMENT_LABEL}
                      </span>
                    ) : null}
                    {type === "EMPLOYMENT_CONTRACT" ? (
                      <span
                        data-testid="worker-detail-doc-per-episode-contract"
                        className="ml-2 inline-flex rounded-full border border-border bg-surface-muted px-2 py-0.5 text-xs text-muted"
                      >
                        {WORKER_EPISODE_CONTRACT_LABEL}
                      </span>
                    ) : null}
                  </p>
                  {document !== null && type !== "EMPLOYMENT_CONTRACT" &&
                   workerCccdPreviewable(document) ? (
                    <CccdPreview
                      entryId={detail.entryId}
                      documentId={document.document_id}
                      label={DETAIL_DOCUMENT_LABELS[type]}
                    />
                  ) : null}
                  {document !== null && type === "EMPLOYMENT_CONTRACT" &&
                   workerDocumentReady(document) ? (
                    <a
                      className={styles.secondaryButton}
                      data-testid={"worker-detail-document-download-" + document.document_id}
                      href={`/api/direct-entry/entries/${encodeURIComponent(detail.entryId)}` +
                        `/documents/${encodeURIComponent(document.document_id)}/download`}
                    >
                      Mở/tải hợp đồng lao động
                    </a>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <p className={styles.profileNote}>{WORKER_DETAIL_PREVIEW_PENDING_NOTE}</p>
        </section>
      </div>
    </div>
  );
}

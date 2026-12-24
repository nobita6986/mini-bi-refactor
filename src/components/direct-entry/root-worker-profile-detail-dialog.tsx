"use client";

/**
 * In-place root profile detail dialog for workers on the `Hồ sơ NLĐ` tab who
 * have not yet joined a project (`episode_count === 0`) or whose episodes lie
 * outside the caller's directory scope.
 *
 * Reuses the existing root-profile edit helpers from `worker-detail-dialog.tsx`,
 * `WorkerPortraitPanel` (read-only), and `WorkerAccountProvisionControl` in
 * root-profile mode so there is zero duplicated validation or authz logic.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Dialog } from "radix-ui";

import { StatusBadge } from "@/components/ui/badge";
import { useNotify } from "@/components/ui/notify-provider";
import { VnDateField } from "@/components/ui/vn-date-field";
import { genderUiLabel } from "@/lib/direct-entry/display-labels";
import {
  fetchWorkerDetail,
  type WorkerPortraitProjection,
} from "@/lib/direct-entry/worker-detail-projection";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";
import {
  WORKER_LOCKED_NATIONAL_ID_HINT,
  WorkerAccountProvisionControl,
} from "./worker-account-provision-control";
import {
  buildRootProfilePatch,
  projectRootProfileForEdit,
  resolveRootEditSubmissionPlan,
  rootProfileEditErrorMessage,
  rootProfileFormFromSnapshot,
  type RootProfileEditSnapshot,
  type RootProfileFormState,
} from "./worker-detail-dialog";
import { WorkerPortraitPanel } from "./worker-portrait-panel";
import styles from "./direct-entry-shell.module.css";

const EMPTY_ROOT_PORTRAIT: WorkerPortraitProjection = Object.freeze({
  origin: null,
  added_at: null,
  status: "MISSING",
  current: null,
});

export type RootWorkerProfileDetailTarget = {
  worker_id: string;
  worker_code: string;
  display_name: string;
  national_id: string | null;
  national_id_masked: string | null;
  episode_count: number;
  in_my_scope?: boolean;
};

type RootProfilePortraitState = {
  entryId: string;
  entryVersion: number;
  portrait: WorkerPortraitProjection | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fieldValue(value: string | null): string {
  return value === null || value.trim() === "" ? "Chưa khai báo" : value;
}

function makeEditIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `root-profile-edit-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function extractRootProfileDetailMeta(
  payload: unknown,
  fallbackEpisodeCount: number,
): { episodeCount: number; latestEpisodeEntryId: string | null } {
  if (!isRecord(payload) || payload.ok !== true || !isRecord(payload.profile)) {
    return { episodeCount: fallbackEpisodeCount, latestEpisodeEntryId: null };
  }
  const profile = payload.profile;
  const episodeCount =
    typeof profile.episode_count === "number" &&
    Number.isSafeInteger(profile.episode_count) &&
    profile.episode_count >= 0
      ? profile.episode_count
      : fallbackEpisodeCount;
  let latestEpisodeEntryId: string | null = null;
  if (Array.isArray(profile.episodes)) {
    for (const ep of profile.episodes) {
      if (isRecord(ep) && typeof ep.entry_id === "string" && ep.entry_id.trim() !== "") {
        latestEpisodeEntryId = ep.entry_id.trim();
        break;
      }
    }
  }
  return { episodeCount, latestEpisodeEntryId };
}

function loadErrorMessage(status: number): string {
  if (status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (status === 403) return "Bạn không có quyền xem chi tiết hồ sơ gốc này.";
  if (status === 404) return "Không tìm thấy hồ sơ người lao động.";
  return "Không tải được chi tiết hồ sơ người lao động.";
}

export type RootWorkerProfileDetailDialogProps = {
  item: RootWorkerProfileDetailTarget | null;
  onOpenChange: (open: boolean) => void;
  openerRef?: { current: HTMLElement | null };
  workerPortalEnabled?: boolean;
  onAccountProvisioned?: (entryId: string, workerId?: string | null) => void;
  onProfileUpdated?: (updated: RootProfileEditSnapshot) => void;
};

export function RootWorkerProfileDetailDialog({
  item,
  onOpenChange,
  openerRef,
  workerPortalEnabled = false,
  onAccountProvisioned,
  onProfileUpdated,
}: RootWorkerProfileDetailDialogProps) {
  const open = item !== null;
  const [loadedProfile, setLoadedProfile] = useState<RootProfileEditSnapshot | null>(null);
  const [loadedEpisodeCount, setLoadedEpisodeCount] = useState<number | null>(null);

  const handleLoaded = useCallback(
    (snapshot: RootProfileEditSnapshot, nextEpisodeCount: number) => {
      setLoadedProfile(snapshot);
      setLoadedEpisodeCount(nextEpisodeCount);
    },
    [],
  );

  const displayName =
    loadedProfile && item && loadedProfile.worker_id === item.worker_id
      ? loadedProfile.display_name
      : (item?.display_name ?? "");
  const displayWorkerCode =
    loadedProfile && item && loadedProfile.worker_id === item.worker_id
      ? loadedProfile.worker_code
      : (item?.worker_code ?? "");
  const activeProfile =
    loadedProfile && item && loadedProfile.worker_id === item.worker_id ? loadedProfile : null;
  const episodeCount =
    loadedEpisodeCount !== null && activeProfile
      ? loadedEpisodeCount
      : (item?.episode_count ?? 0);
  const canAttachProject =
    activeProfile !== null && activeProfile.allowed_actions.can_attach_project;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.drawerOverlay} data-ui-overlay-motion="true" />
        {open && item ? (
          <Dialog.Content
            className={`${styles.documentsDialog} flex-col !overflow-hidden !p-0`}
            data-testid="root-worker-profile-detail-dialog"
            data-ui-drawer-motion="right"
            aria-describedby="root-worker-detail-description"
            onCloseAutoFocus={(event) => {
              if (openerRef?.current && openerRef.current.isConnected) {
                event.preventDefault();
                openerRef.current.focus();
              }
            }}
          >
            <header className="shrink-0 border-b border-border bg-surface px-5 pt-4 pb-3 sm:px-6 sm:pt-5">
              <div className="flex items-start justify-between gap-3">
                <Dialog.Title className={styles.drawerTitle}>
                  Chi tiết hồ sơ người lao động — {displayName}
                </Dialog.Title>
                <Dialog.Close asChild>
                  <button type="button" className={styles.secondaryButton}>
                    Đóng
                  </button>
                </Dialog.Close>
              </div>
              <Dialog.Description
                id="root-worker-detail-description"
                className={`${styles.drawerDescription} mt-1 mb-0`}
              >
                Mã NLĐ:{" "}
                <strong data-testid="root-worker-detail-worker-code">{displayWorkerCode}</strong>
                {" · "}
                {episodeCount === 0 ? "Chưa vào dự án" : `${episodeCount} đợt làm việc`}
              </Dialog.Description>
            </header>

            <div
              data-testid="root-worker-detail-scroll-body"
              className="min-h-0 flex-1 overflow-y-auto px-5 py-4 pb-6 sm:px-6"
            >
              <RootWorkerProfileDetailBody
                key={item.worker_id}
                item={item}
                workerPortalEnabled={workerPortalEnabled}
                onLoaded={handleLoaded}
                onAccountProvisioned={onAccountProvisioned}
                onProfileUpdated={(updated) => {
                  setLoadedProfile(updated);
                  onProfileUpdated?.(updated);
                }}
              />
            </div>

            <footer
              data-testid="root-worker-detail-sticky-footer"
              className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-surface px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6"
            >
              {canAttachProject ? (
                <Link
                  href={`/direct-entry?worker_id=${encodeURIComponent(item.worker_id)}`}
                  data-testid="root-worker-detail-attach-btn"
                  className={styles.primaryButton}
                >
                  + Thêm vào dự án
                </Link>
              ) : null}
              <Dialog.Close asChild>
                <button type="button" className={styles.secondaryButton}>
                  Đóng
                </button>
              </Dialog.Close>
            </footer>
          </Dialog.Content>
        ) : null}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function RootWorkerProfileDetailBody({
  item,
  workerPortalEnabled = false,
  onLoaded,
  onAccountProvisioned,
  onProfileUpdated,
}: {
  item: RootWorkerProfileDetailTarget;
  workerPortalEnabled?: boolean;
  onLoaded: (snapshot: RootProfileEditSnapshot, episodeCount: number) => void;
  onAccountProvisioned?: (entryId: string, workerId?: string | null) => void;
  onProfileUpdated?: (updated: RootProfileEditSnapshot) => void;
}) {
  const notify = useNotify();
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [errorText, setErrorText] = useState("");
  const [rootProfile, setRootProfile] = useState<RootProfileEditSnapshot | null>(null);
  const [episodeCount, setEpisodeCount] = useState(item.episode_count);
  const [portraitState, setPortraitState] = useState<RootProfilePortraitState>({
    entryId: item.worker_id,
    entryVersion: 1,
    portrait: EMPTY_ROOT_PORTRAIT,
  });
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

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(
          `/api/direct-entry/worker-profiles/${encodeURIComponent(item.worker_id)}`,
          {
            cache: "no-store",
            credentials: "same-origin",
            headers: { accept: "application/json" },
          },
        );
        if (cancelled) return;
        const raw = (await response.json().catch(() => null)) as unknown;
        if (cancelled) return;
        if (response.status !== 200) {
          setErrorText(loadErrorMessage(response.status));
          setState("error");
          return;
        }
        const projected = projectRootProfileForEdit(raw);
        if (projected === null) {
          setErrorText("Không tải được chi tiết hồ sơ người lao động.");
          setState("error");
          return;
        }
        const meta = extractRootProfileDetailMeta(raw, item.episode_count);
        setRootProfile(projected);
        setEpisodeCount(meta.episodeCount);
        onLoaded(projected, meta.episodeCount);

        if (meta.latestEpisodeEntryId) {
          const entryDetail = await fetchWorkerDetail(meta.latestEpisodeEntryId, fetch);
          if (cancelled) return;
          if (entryDetail) {
            setPortraitState({
              entryId: entryDetail.entryId,
              entryVersion: entryDetail.entryVersion,
              portrait: entryDetail.portrait,
            });
          } else {
            // Episodes exist outside the caller's entry/document scope: fail-closed portrait state.
            setPortraitState({
              entryId: projected.worker_id,
              entryVersion: projected.version,
              portrait: null,
            });
          }
        } else {
          setPortraitState({
            entryId: projected.worker_id,
            entryVersion: projected.version,
            portrait: EMPTY_ROOT_PORTRAIT,
          });
        }
        if (!cancelled) {
          setState("ready");
        }
      } catch {
        if (cancelled) return;
        setErrorText("Không tải được chi tiết hồ sơ người lao động.");
        setState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [item.worker_id, item.episode_count, onLoaded, reloadKey]);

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
    const plan = resolveRootEditSubmissionPlan({
      snapshot: rootProfile,
      form: editForm,
      changingCccd,
      cccdLocked: rootProfile.cccd_locked,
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
        onProfileUpdated?.(refreshed);
      }
      setEditing(false);
      setChangingCccd(false);
      setEditForm(null);
      setEditReason("");
      notify.success({
        title: plan.isPrivileged
          ? "Đã cập nhật hồ sơ gốc NLĐ (giữ nguyên mã NLD)."
          : "Đã cập nhật thông tin cá nhân trên hồ sơ gốc NLĐ.",
      });
    } catch {
      setEditBusy(false);
      setEditError("Mất kết nối khi lưu hồ sơ gốc. Bạn có thể bấm Lưu lại an toàn.");
    }
  }

  if (state === "loading" && rootProfile === null) {
    return (
      <p role="status" className={styles.documentStatus}>
        Đang tải chi tiết hồ sơ người lao động…
      </p>
    );
  }
  if ((state === "error" && rootProfile === null) || rootProfile === null) {
    return (
      <div role="alert" className={styles.documentError}>
        <p>{errorText || "Không tải được chi tiết hồ sơ người lao động."}</p>
        <button
          type="button"
          className={styles.secondaryButton}
          onClick={() => {
            setState("loading");
            setReloadKey((value) => value + 1);
          }}
        >
          Thử lại
        </button>
      </div>
    );
  }

  const displayCccd = rootProfile.national_id ?? rootProfile.national_id_masked ?? null;
  const canOpenRootEdit =
    rootProfile.allowed_actions.can_intake_edit ||
    rootProfile.allowed_actions.can_privileged_edit;
  const editPlan = editForm
    ? resolveRootEditSubmissionPlan({
        snapshot: rootProfile,
        form: editForm,
        changingCccd,
        cccdLocked: rootProfile.cccd_locked,
      })
    : null;

  return (
    <div className={styles.workerDetailGrid}>
      <div className={styles.workerDetailSidebar}>
        <WorkerPortraitPanel
          entryId={portraitState.entryId}
          entryVersion={portraitState.entryVersion}
          portrait={portraitState.portrait}
          canUpload={false}
          onEntryVersionChange={() => undefined}
          onPortraitChanged={() => undefined}
        />

        <section className={styles.documentSection} aria-labelledby="root-worker-detail-person">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className={styles.documentTitle} id="root-worker-detail-person">
              Thông tin người lao động
            </h3>
            {canOpenRootEdit && !editing ? (
              <button
                type="button"
                data-testid="root-worker-detail-edit-btn"
                className={styles.secondaryButton}
                onClick={() => startRootEdit()}
              >
                Sửa thông tin NLĐ
              </button>
            ) : null}
          </div>

          {rootProfile.cccd_locked ? (
            <p
              role="status"
              data-testid="root-worker-detail-cccd-locked-banner"
              className="mt-2 rounded-lg border border-sky-500/40 bg-sky-50 p-2.5 text-xs text-sky-800 dark:bg-sky-950/40 dark:text-sky-200"
            >
              {WORKER_LOCKED_NATIONAL_ID_HINT}
            </p>
          ) : null}

          {editing && editForm && editPlan ? (
            <form
              data-testid="root-worker-detail-edit-form"
              className="mt-3 space-y-3"
              onSubmit={(event) => void submitRootEdit(event)}
            >
              <p className="text-xs text-muted">
                {`Chỉnh sửa hồ sơ gốc ${rootProfile.worker_code}. ${
                  changingCccd
                    ? "Đổi số CCCD cần nhập lý do."
                    : "Số CCCD mặc định chỉ đọc."
                }`}
              </p>

              <div className={styles.field}>
                <label htmlFor="root-detail-edit-display-name">Họ tên</label>
                <input
                  id="root-detail-edit-display-name"
                  data-testid="root-detail-edit-display-name"
                  value={editForm.display_name}
                  disabled={editBusy}
                  onChange={(event) => {
                    const value = event.target.value;
                    setEditForm((curr) => (curr ? { ...curr, display_name: value } : curr));
                  }}
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="root-detail-edit-national-id">CCCD</label>
                {changingCccd && editPlan.canEditCccd ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      id="root-detail-edit-national-id"
                      data-testid="root-detail-edit-national-id"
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
                      data-testid="root-detail-cancel-cccd-btn"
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
                      id="root-detail-edit-national-id"
                      data-testid="root-detail-edit-national-id-readonly"
                      className="font-mono text-sm text-foreground"
                    >
                      {rootProfile.national_id ?? rootProfile.national_id_masked ?? "Chưa khai báo"}
                    </span>
                    {editPlan.canEditCccd ? (
                      <button
                        type="button"
                        data-testid="root-detail-change-cccd-btn"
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
                <label htmlFor="root-detail-edit-gender">Giới tính</label>
                <select
                  id="root-detail-edit-gender"
                  data-testid="root-detail-edit-gender"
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
                <label htmlFor="root-detail-edit-dob">Ngày sinh</label>
                <VnDateField
                  id="root-detail-edit-dob"
                  value={editForm.date_of_birth}
                  disabled={editBusy}
                  onChange={(iso) =>
                    setEditForm((curr) => (curr ? { ...curr, date_of_birth: iso } : curr))
                  }
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="root-detail-edit-phone">Số điện thoại</label>
                <input
                  id="root-detail-edit-phone"
                  data-testid="root-detail-edit-phone"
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
                <label htmlFor="root-detail-edit-address">Địa chỉ</label>
                <input
                  id="root-detail-edit-address"
                  data-testid="root-detail-edit-address"
                  value={editForm.address}
                  disabled={editBusy}
                  onChange={(event) => {
                    const value = event.target.value;
                    setEditForm((curr) => (curr ? { ...curr, address: value } : curr));
                  }}
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="root-detail-edit-issued-at">Ngày cấp</label>
                <VnDateField
                  id="root-detail-edit-issued-at"
                  value={editForm.national_id_issued_at}
                  disabled={editBusy}
                  onChange={(iso) =>
                    setEditForm((curr) => (curr ? { ...curr, national_id_issued_at: iso } : curr))
                  }
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="root-detail-edit-issued-place">Nơi cấp</label>
                <input
                  id="root-detail-edit-issued-place"
                  data-testid="root-detail-edit-issued-place"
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
                    data-testid="root-detail-edit-reason"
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
                <div
                  role="alert"
                  data-testid="root-worker-detail-edit-error"
                  className={styles.documentError}
                >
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
                  data-testid="root-detail-edit-submit"
                  className={styles.primaryButton}
                  disabled={editBusy}
                >
                  {editBusy ? "Đang lưu…" : "Lưu thay đổi"}
                </button>
              </div>
            </form>
          ) : (
            <dl className={styles.profileFieldList}>
              <dt>Mã NLĐ</dt>
              <dd className="font-mono font-semibold">{rootProfile.worker_code}</dd>
              <dt>Họ tên</dt>
              <dd>{rootProfile.display_name}</dd>
              <dt>Giới tính</dt>
              <dd>{genderUiLabel(rootProfile.gender) || "Chưa khai báo"}</dd>
              <dt>Ngày sinh</dt>
              <dd>{formatVnDate(rootProfile.date_of_birth, "Chưa khai báo")}</dd>
              <dt>CCCD</dt>
              <dd className="font-mono">{fieldValue(displayCccd)}</dd>
              <dt>Ngày cấp</dt>
              <dd>{formatVnDate(rootProfile.national_id_issued_at, "Chưa khai báo")}</dd>
              <dt>Nơi cấp</dt>
              <dd>{fieldValue(rootProfile.national_id_issued_place)}</dd>
              <dt>Địa chỉ</dt>
              <dd>{fieldValue(rootProfile.address)}</dd>
              <dt>Số điện thoại</dt>
              <dd>{fieldValue(rootProfile.phone)}</dd>
              {rootProfile.created_by_display_name ? (
                <>
                  <dt>Người tạo hồ sơ</dt>
                  <dd data-testid="root-worker-detail-created-by">
                    {rootProfile.created_by_display_name}
                  </dd>
                </>
              ) : null}
              {rootProfile.created_at ? (
                <>
                  <dt>Thời điểm tạo</dt>
                  <dd data-testid="root-worker-detail-created-at">
                    {formatVnDateTime(rootProfile.created_at)}
                  </dd>
                </>
              ) : null}
            </dl>
          )}
        </section>
      </div>

      <div className={styles.workerDetailMain}>
        {workerPortalEnabled && item.in_my_scope !== false ? (
          <WorkerAccountProvisionControl
            workerId={rootProfile.worker_id}
            profileVersion={rootProfile.version}
            onProvisioned={onAccountProvisioned}
            onReloadProfile={() => {
              setState("loading");
              setReloadKey((value) => value + 1);
            }}
          />
        ) : null}

        <section className={styles.documentSection} aria-labelledby="root-worker-detail-project">
          <h3 className={styles.documentTitle} id="root-worker-detail-project">
            Tình trạng vào dự án
          </h3>
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {episodeCount === 0 ? (
                <StatusBadge tone="warning" dot dataTestId="root-worker-detail-unassigned-badge">
                  Chưa vào dự án
                </StatusBadge>
              ) : (
                <StatusBadge tone="info" dot dataTestId="root-worker-detail-episodes-badge">
                  {episodeCount} đợt làm việc
                </StatusBadge>
              )}
            </div>
            <p className={styles.documentStatus} role="status">
              {episodeCount === 0
                ? "Hồ sơ gốc đã có mã NLĐ nhưng chưa gắn đợt làm việc nào. Dùng nút + Thêm vào dự án bên dưới để tạo đợt làm việc cho người lao động này."
                : "Hồ sơ đã có đợt làm việc nhưng chưa nằm trong phạm vi danh sách đợt làm việc hiện tại của tài khoản này."}
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}

"use client";

import {
  ArrowLeft,
  LocateFixed,
  Mail,
  Pencil,
  Phone,
  RefreshCw,
  UsersRound,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { ErrorState } from "@/components/reporting/error-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import {
  CatalogFilterCombobox,
  type CatalogFilterOption,
} from "@/components/ui/catalog-filter-combobox";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import { VnDateField } from "@/components/ui/vn-date-field";
import {
  BRANCH_LIFECYCLE_STATUSES,
  type BranchDetailResult,
  type BranchLifecycleStatus,
} from "@/lib/branches/branch-contract";
import { cn } from "@/lib/utils";

import styles from "./branch-360.module.css";
import type { BranchFinanceDetailView } from "@/components/branch-finance/branch-finance-ui-model";
import type { ApprovalInboxItem } from "@/lib/approvals/contract";
import {
  BranchApprovalsTab,
  BranchCompactDirectoryView,
  BranchDocsAndHistoryTab,
  BranchFinanceTab,
  BranchOrganizationTab,
  BranchOverviewTab,
  BranchProjectsTab,
  BranchStaffTab,
  BranchWarehousesTab,
  type BranchAssetsSlotContext,
} from "./branch-detail-tabs";
import {
  branchKindBadgeMeta,
  branchLifecycleBadgeMeta,
  buildPatchBranchMasterPayload,
  buildPatchLeasePayload,
  classifyBranchApiFailure,
  createBranchIdempotencyKey,
  extractBranchEnvelopeData,
  leaseToEditDraft,
  profileToEditMasterDraft,
  resolveBranchDetailTab,
  type BranchDetailTabId,
  type EditBranchMasterDraft,
  type EditLeaseFormDraft,
} from "./branch-ui-model";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 " +
  "disabled:cursor-not-allowed disabled:opacity-60";

const TEXTAREA_CLASS =
  "w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 " +
  "disabled:cursor-not-allowed disabled:opacity-60";

function useOptionalRouter() {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

function useOptionalSearchParams() {
  try {
    return useSearchParams();
  } catch {
    return null;
  }
}

export type BranchDetailInitialTestState = {
  readonly detail?: BranchDetailResult | null;
  readonly initialTab?: string | null;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly accessLoss?: "unauthenticated" | "forbidden" | "not_found" | "account_unavailable" | null;
  readonly conflictMessage?: string | null;
  readonly editMasterOpen?: boolean;
  readonly editNotesOpen?: boolean;
  readonly editLeaseOpen?: boolean;
  readonly todayIsoForTest?: string;
  readonly initialFinanceDataForTest?: BranchFinanceDetailView | null;
  readonly initialApprovalItemsForTest?: readonly ApprovalInboxItem[];
};

type BranchDetailFetchOutcome =
  | { kind: "ok"; data: BranchDetailResult }
  | {
      kind: "access_loss";
      loss: "unauthenticated" | "forbidden" | "not_found" | "account_unavailable";
    }
  | { kind: "error"; message: string };

async function requestBranchDetailOutcome(
  branchId: string,
  signal?: AbortSignal,
): Promise<BranchDetailFetchOutcome> {
  try {
    const res = await fetch(`/api/branches/${encodeURIComponent(branchId)}`, {
      method: "GET",
      cache: "no-store",
      signal,
      headers: { Accept: "application/json" },
    });
    const payload: unknown = await res.json().catch(() => null);

    if (!res.ok) {
      const failure = classifyBranchApiFailure(res.status, payload);
      if (failure.kind === "unauthenticated") {
        return { kind: "access_loss", loss: "unauthenticated" };
      }
      if (failure.kind === "not_found") {
        return { kind: "access_loss", loss: "not_found" };
      }
      if (failure.kind === "forbidden") {
        return {
          kind: "access_loss",
          loss: failure.code === "ACTOR_NOT_AVAILABLE" ? "account_unavailable" : "forbidden",
        };
      }
      return { kind: "error", message: failure.message };
    }

    const parsed = extractBranchEnvelopeData<BranchDetailResult>(payload);
    if (!parsed || !parsed.profile || !parsed.permissions) {
      return {
        kind: "error",
        message: "Dữ liệu hồ sơ chi nhánh 360° không đúng định dạng quy định.",
      };
    }
    return { kind: "ok", data: parsed };
  } catch {
    return {
      kind: "error",
      message: "Không thể kết nối máy chủ để tải hồ sơ chi nhánh.",
    };
  }
}

export function BranchDetailWorkspace({
  branchId,
  initialTab: initialTabProp = null,
  initialTestState,
  renderAssetsSlot,
}: {
  branchId: string;
  initialTab?: string | null;
  initialTestState?: BranchDetailInitialTestState;
  renderAssetsSlot?: (ctx: BranchAssetsSlotContext) => ReactNode;
}) {
  const notify = useNotify();
  const router = useOptionalRouter();
  const searchParams = useOptionalSearchParams();

  const [detail, setDetail] = useState<BranchDetailResult | null>(
    initialTestState?.detail ?? null,
  );
  const [loading, setLoading] = useState(
    initialTestState?.loading ?? (initialTestState?.detail ? false : true),
  );
  const [error, setError] = useState<string | null>(initialTestState?.error ?? null);
  const [accessLoss, setAccessLoss] = useState<
    "unauthenticated" | "forbidden" | "not_found" | "account_unavailable" | null
  >(initialTestState?.accessLoss ?? null);
  const [conflictMessage, setConflictMessage] = useState<string | null>(
    initialTestState?.conflictMessage ?? null,
  );
  const [reloadBusy, setReloadBusy] = useState(false);

  const rawUrlTab = searchParams?.get("tab") ?? null;
  const [localTab, setLocalTab] = useState<string | null>(
    initialTestState?.initialTab ?? initialTabProp ?? null,
  );
  const effectiveRawTab = rawUrlTab ?? localTab;

  // Edit Master & GPS dialog
  const [editMasterOpen, setEditMasterOpen] = useState(
    initialTestState?.editMasterOpen ?? false,
  );
  const [masterDraft, setMasterDraft] = useState<EditBranchMasterDraft | null>(() =>
    initialTestState?.editMasterOpen && initialTestState?.detail
      ? profileToEditMasterDraft(initialTestState.detail.profile)
      : null,
  );
  const [masterBusy, setMasterBusy] = useState(false);
  const [geoLocating, setGeoLocating] = useState(false);
  const [masterError, setMasterError] = useState<string | null>(null);
  const [masterKey, setMasterKey] = useState(() => createBranchIdempotencyKey());

  // Edit Operational Notes dialog
  const [editNotesOpen, setEditNotesOpen] = useState(
    initialTestState?.editNotesOpen ?? false,
  );
  const [notesDraft, setNotesDraft] = useState(
    initialTestState?.detail?.profile.operational_notes ?? "",
  );
  const [notesBusy, setNotesBusy] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [notesKey, setNotesKey] = useState(() => createBranchIdempotencyKey());

  // Edit Lease Contract dialog
  const [editLeaseOpen, setEditLeaseOpen] = useState(
    initialTestState?.editLeaseOpen ?? false,
  );
  const [leaseDraft, setLeaseDraft] = useState<EditLeaseFormDraft>(() =>
    leaseToEditDraft(initialTestState?.detail?.profile.lease ?? null),
  );
  const [leaseBusy, setLeaseBusy] = useState(false);
  const [leaseError, setLeaseError] = useState<string | null>(null);
  const [leaseKey, setLeaseKey] = useState(() => createBranchIdempotencyKey());

  const tabButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const requestSeqRef = useRef(0);

  const applyFetchOutcome = useCallback((outcome: BranchDetailFetchOutcome) => {
    if (outcome.kind === "access_loss") {
      setAccessLoss(outcome.loss);
    } else if (outcome.kind === "error") {
      setError(outcome.message);
    } else {
      setDetail(outcome.data);
      setError(null);
      setAccessLoss(null);
    }
    setLoading(false);
  }, []);

  const fetchDetail = useCallback(
    async (signal?: AbortSignal) => {
      const reqSeq = ++requestSeqRef.current;
      const outcome = await requestBranchDetailOutcome(branchId, signal);
      if (signal?.aborted || reqSeq !== requestSeqRef.current) return;
      applyFetchOutcome(outcome);
    },
    [applyFetchOutcome, branchId],
  );

  useEffect(() => {
    if (initialTestState?.detail !== undefined) return;
    const controller = new AbortController();
    const reqSeq = ++requestSeqRef.current;
    void requestBranchDetailOutcome(branchId, controller.signal).then((outcome) => {
      if (controller.signal.aborted || reqSeq !== requestSeqRef.current) return;
      applyFetchOutcome(outcome);
    });
    return () => controller.abort();
  }, [applyFetchOutcome, branchId, initialTestState?.detail]);

  const reloadDetail = useCallback(async () => {
    setReloadBusy(true);
    await fetchDetail();
    setConflictMessage(null);
    setReloadBusy(false);
  }, [fetchDetail]);

  const canViewFullTabs = detail?.permissions.can_view_full_tabs === true;

  const { tab: activeTab, visibleTabs } = useMemo(
    () => resolveBranchDetailTab(effectiveRawTab, canViewFullTabs),
    [canViewFullTabs, effectiveRawTab],
  );

  const selectTab = (nextTab: BranchDetailTabId) => {
    setLocalTab(nextTab);
    const nextUrl = `/branches/${encodeURIComponent(branchId)}?tab=${nextTab}`;
    if (router) {
      router.replace(nextUrl, { scroll: false });
    }
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (visibleTabs.length === 0) return;
    let nextIdx = -1;
    if (event.key === "ArrowRight") nextIdx = (index + 1) % visibleTabs.length;
    else if (event.key === "ArrowLeft") {
      nextIdx = (index - 1 + visibleTabs.length) % visibleTabs.length;
    } else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = visibleTabs.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      selectTab(visibleTabs[nextIdx]!.id);
      tabButtonRefs.current[nextIdx]?.focus();
    }
  };

  const provinceOptions = useMemo<CatalogFilterOption[]>(
    () =>
      (detail?.provinces ?? []).map((p) => ({
        id: p.province_id,
        label: p.name,
        keywords: p.code,
      })),
    [detail?.provinces],
  );

  const openEditMasterDialog = () => {
    if (!detail) return;
    setMasterDraft(profileToEditMasterDraft(detail.profile));
    setMasterError(null);
    setMasterKey(createBranchIdempotencyKey());
    setEditMasterOpen(true);
  };

  const openEditNotesDialog = () => {
    if (!detail) return;
    setNotesDraft(detail.profile.operational_notes);
    setNotesError(null);
    setNotesKey(createBranchIdempotencyKey());
    setEditNotesOpen(true);
  };

  const openEditLeaseDialog = () => {
    if (!detail || !detail.permissions.can_view_lease || !detail.permissions.can_edit_lease) {
      return;
    }
    setLeaseDraft(leaseToEditDraft(detail.profile.lease));
    setLeaseError(null);
    setLeaseKey(createBranchIdempotencyKey());
    setEditLeaseOpen(true);
  };

  const handleUseCurrentGeolocation = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setMasterError("Trình duyệt không hỗ trợ định vị GPS.");
      return;
    }
    setGeoLocating(true);
    setMasterError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGeoLocating(false);
        setMasterDraft((prev) =>
          prev
            ? {
                ...prev,
                latitude: pos.coords.latitude.toFixed(6),
                longitude: pos.coords.longitude.toFixed(6),
              }
            : prev,
        );
      },
      (geoErr) => {
        setGeoLocating(false);
        setMasterError(
          geoErr.code === 1
            ? "Trình duyệt đã từ chối quyền truy cập vị trí. Vui lòng nhập tọa độ thủ công."
            : "Không lấy được vị trí GPS hiện tại. Vui lòng nhập tọa độ thủ công.",
        );
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  };

  const handleMasterSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!detail || !masterDraft || masterBusy) return;
    setMasterError(null);

    const built = buildPatchBranchMasterPayload(masterDraft, detail.profile.version, {
      branchKind: detail.profile.branch_kind,
      hadExistingCoordinates:
        detail.profile.latitude !== null && detail.profile.longitude !== null,
    });
    if (!built.ok) {
      setMasterError(built.message);
      return;
    }

    setMasterBusy(true);
    try {
      const res = await fetch(`/api/branches/${encodeURIComponent(branchId)}`, {
        method: "PATCH",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": masterKey,
        },
        body: JSON.stringify(built.body),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyBranchApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setMasterKey(createBranchIdempotencyKey());
        if (failure.isVersionConflict) setConflictMessage(failure.message);
        setMasterError(failure.message);
        setMasterBusy(false);
        return;
      }
      setMasterBusy(false);
      setEditMasterOpen(false);
      notify.success({ title: "Đã cập nhật hồ sơ & tọa độ GPS đơn vị" });
      await reloadDetail();
    } catch {
      setMasterBusy(false);
      setMasterError("Mất kết nối mạng khi cập nhật hồ sơ. Bạn có thể bấm Lưu lại an toàn.");
    }
  };

  const handleNotesSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!detail || notesBusy) return;
    setNotesError(null);

    setNotesBusy(true);
    try {
      const res = await fetch(`/api/branches/${encodeURIComponent(branchId)}/notes`, {
        method: "PATCH",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": notesKey,
        },
        body: JSON.stringify({
          operational_notes: notesDraft.trim(),
          expected_version: detail.profile.version,
        }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyBranchApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setNotesKey(createBranchIdempotencyKey());
        if (failure.isVersionConflict) setConflictMessage(failure.message);
        setNotesError(failure.message);
        setNotesBusy(false);
        return;
      }
      setNotesBusy(false);
      setEditNotesOpen(false);
      notify.success({ title: "Đã cập nhật ghi chú vận hành đơn vị" });
      await reloadDetail();
    } catch {
      setNotesBusy(false);
      setNotesError("Mất kết nối mạng khi cập nhật ghi chú. Vui lòng thử lại.");
    }
  };

  const handleLeaseSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!detail || leaseBusy) return;
    setLeaseError(null);

    const built = buildPatchLeasePayload(leaseDraft, detail.profile.version);
    if (!built.ok) {
      setLeaseError(built.message);
      return;
    }

    setLeaseBusy(true);
    try {
      const res = await fetch(`/api/branches/${encodeURIComponent(branchId)}/lease`, {
        method: "PATCH",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": leaseKey,
        },
        body: JSON.stringify(built.body),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyBranchApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setLeaseKey(createBranchIdempotencyKey());
        if (failure.isVersionConflict) setConflictMessage(failure.message);
        setLeaseError(failure.message);
        setLeaseBusy(false);
        return;
      }
      setLeaseBusy(false);
      setEditLeaseOpen(false);
      notify.success({ title: "Đã cập nhật hợp đồng thuê mặt bằng" });
      await reloadDetail();
    } catch {
      setLeaseBusy(false);
      setLeaseError("Mất kết nối mạng khi cập nhật hợp đồng thuê. Vui lòng thử lại.");
    }
  };

  if (accessLoss === "unauthenticated") {
    return (
      <PageShell>
        <StatusBanner tone="warning" title="Phiên đăng nhập đã hết hạn">
          Vui lòng{" "}
          <Link
            href={`/login?next=${encodeURIComponent(`/branches/${branchId}`)}`}
            className="font-semibold underline"
          >
            đăng nhập lại
          </Link>{" "}
          để xem hồ sơ chi nhánh.
        </StatusBanner>
      </PageShell>
    );
  }
  if (accessLoss === "account_unavailable") return <AccountUnavailable />;
  if (accessLoss === "forbidden") return <AccessDenied />;
  if (accessLoss === "not_found") {
    return (
      <PageShell>
        <ErrorState
          title="Không tìm thấy chi nhánh"
          detail="Chi nhánh yêu cầu không tồn tại hoặc đã bị gỡ khỏi hệ thống."
        />
        <div>
          <Link href="/branches" className={buttonClasses({ variant: "secondary" })}>
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Quay lại danh sách chi nhánh
          </Link>
        </div>
      </PageShell>
    );
  }

  if (loading && !detail) {
    return (
      <PageShell dataTestId="branch-360-detail-page">
        <div
          className={cn(styles.surfacePanel, "p-8 text-center text-sm text-muted")}
          role="status"
        >
          Đang tải hồ sơ chi nhánh 360°…
        </div>
      </PageShell>
    );
  }

  if (error && !detail) {
    return (
      <PageShell dataTestId="branch-360-detail-page">
        <ErrorState title="Không tải được hồ sơ chi nhánh" detail={error} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" onClick={() => void fetchDetail()}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Thử lại
          </Button>
          <Link href="/branches" className={buttonClasses({ variant: "outline" })}>
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Quay lại danh sách
          </Link>
        </div>
      </PageShell>
    );
  }

  if (!detail) return null;

  const { profile, permissions } = detail;
  const kindMeta = branchKindBadgeMeta(profile.branch_kind);
  const statusMeta = branchLifecycleBadgeMeta(profile.lifecycle_status);
  const actionsDisabled = conflictMessage !== null || reloadBusy;

  return (
    <PageShell dataTestId="branch-360-detail-page">
      {/* Header Card */}
      <header
        className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
        data-bi-panel="card"
        data-testid="branch-detail-header"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            href="/branches"
            className="inline-flex items-center gap-1.5 rounded text-xs font-medium text-muted hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 sm:text-sm"
            data-testid="branch-detail-back-link"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Danh sách chi nhánh &amp; HO
          </Link>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={reloadBusy}
              onClick={() => void reloadDetail()}
              data-testid="branch-detail-refresh-btn"
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", reloadBusy && "animate-spin")}
                aria-hidden="true"
              />
              Làm mới
            </Button>
            {permissions.can_view_full_tabs && permissions.can_edit_branch_master ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={actionsDisabled}
                onClick={openEditMasterDialog}
                data-testid="branch-header-edit-master-btn"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                Sửa hồ sơ &amp; GPS
              </Button>
            ) : null}
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h1
              data-bi-page-title="true"
              className="text-xl font-bold tracking-tight text-[var(--navy)] sm:text-2xl"
            >
              {profile.display_name}
            </h1>
            <StatusBadge tone={kindMeta.tone} dataTestId="branch-header-kind-badge">
              {kindMeta.label}
            </StatusBadge>
            <StatusBadge tone="neutral" className="font-mono" dataTestId="branch-header-code-badge">
              {profile.branch_code}
            </StatusBadge>
            <StatusBadge tone={statusMeta.tone} dot dataTestId="branch-header-status-badge">
              {statusMeta.label}
            </StatusBadge>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted sm:text-sm">
            <span>{profile.province_name || "Chưa gán tỉnh/thành"}</span>
            {profile.address ? <span>· {profile.address}</span> : null}
            {profile.phone ? (
              <a
                href={`tel:${profile.phone}`}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                {profile.phone}
              </a>
            ) : null}
            {profile.email ? (
              <a
                href={`mailto:${profile.email}`}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                {profile.email}
              </a>
            ) : null}
            {profile.current_manager ? (
              <span className="inline-flex items-center gap-1 text-foreground">
                <UsersRound className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                Trưởng CN: <strong>{profile.current_manager.display_name}</strong>
              </span>
            ) : null}
          </div>
        </div>
      </header>

      {/* OCC Conflict Banner */}
      {conflictMessage ? (
        <StatusBanner
          tone="warning"
          role="alert"
          title="Xung đột phiên bản dữ liệu (OCC)"
          dataTestId="branch-occ-banner"
        >
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span>{conflictMessage}</span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={reloadBusy}
              onClick={() => void reloadDetail()}
              data-testid="branch-occ-reload-btn"
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", reloadBusy && "animate-spin")}
                aria-hidden="true"
              />
              {reloadBusy ? "Đang tải lại…" : "Tải lại dữ liệu"}
            </Button>
          </div>
        </StatusBanner>
      ) : null}

      {/* Tier Gate: Compact Directory Mode vs Full 8-Tab Hub */}
      {!permissions.can_view_full_tabs ? (
        <BranchCompactDirectoryView profile={profile} />
      ) : (
        <>
          {/* 8-Tab Bar */}
          <nav
            aria-label="Các phân hệ hồ sơ chi nhánh 360°"
            role="tablist"
            data-bi-report-tabs="true"
            className={styles.tabBar}
            data-testid="branch-detail-tab-bar"
          >
            {visibleTabs.map((tab, idx) => {
              const isSelected = tab.id === activeTab;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabButtonRefs.current[idx] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`branch-tab-btn-${tab.id}`}
                  aria-selected={isSelected}
                  aria-controls={`branch-tab-panel-${tab.id}`}
                  tabIndex={isSelected ? 0 : -1}
                  data-testid={`branch-tab-${tab.id}`}
                  className={styles.tabButton}
                  onClick={() => selectTab(tab.id)}
                  onKeyDown={(e) => onTabKeyDown(e, idx)}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          {/* Active Tab Panel */}
          <div
            role="tabpanel"
            id={`branch-tab-panel-${activeTab}`}
            aria-labelledby={`branch-tab-btn-${activeTab}`}
            data-ui-panel-motion="true"
          >
            {activeTab === "overview" ? (
              <BranchOverviewTab
                profile={profile}
                permissions={permissions}
                actionsDisabled={actionsDisabled}
                todayIsoForTest={initialTestState?.todayIsoForTest}
                onOpenEditMaster={openEditMasterDialog}
                onOpenEditNotes={openEditNotesDialog}
                onOpenEditLease={openEditLeaseDialog}
              />
            ) : null}

            {activeTab === "organization" ? (
              <BranchOrganizationTab
                branchId={branchId}
                detail={detail}
                actionsDisabled={actionsDisabled}
                onMutated={reloadDetail}
                onVersionConflict={setConflictMessage}
              />
            ) : null}

            {activeTab === "staff" ? (
              <BranchStaffTab
                branchId={branchId}
                detail={detail}
                actionsDisabled={actionsDisabled}
                onMutated={reloadDetail}
                onVersionConflict={setConflictMessage}
              />
            ) : null}

            {activeTab === "projects" ? (
              <BranchProjectsTab
                branchId={branchId}
                detail={detail}
                actionsDisabled={actionsDisabled}
                onMutated={reloadDetail}
              />
            ) : null}

            {activeTab === "warehouses" ? (
              <BranchWarehousesTab
                branchId={branchId}
                detail={detail}
                actionsDisabled={actionsDisabled}
                onMutated={reloadDetail}
                onVersionConflict={setConflictMessage}
                renderAssetsSlot={renderAssetsSlot}
              />
            ) : null}

            {activeTab === "finance" ? (
              <BranchFinanceTab
                branchId={branchId}
                profile={profile}
                permissions={permissions}
                initialFinanceDataForTest={initialTestState?.initialFinanceDataForTest}
              />
            ) : null}

            {activeTab === "approvals" ? (
              <BranchApprovalsTab
                branchId={branchId}
                branchName={profile.display_name}
                initialItemsForTest={initialTestState?.initialApprovalItemsForTest}
              />
            ) : null}

            {activeTab === "docs" ? (
              <BranchDocsAndHistoryTab
                branchId={branchId}
                detail={detail}
                actionsDisabled={actionsDisabled}
                onMutated={reloadDetail}
              />
            ) : null}
          </div>

          {/* Edit Master & GPS Dialog */}
          {permissions.can_edit_branch_master ? (
            <FormDialog
              open={editMasterOpen && masterDraft !== null}
              onOpenChange={(next) => {
                if (!masterBusy) setEditMasterOpen(next);
              }}
              closeDisabled={masterBusy}
              title={`Cập nhật hồ sơ & GPS — ${profile.display_name}`}
              description="Cập nhật thông tin định danh, liên hệ, trạng thái hoạt động và tọa độ GPS chấm công."
              contentClassName="sm:w-[min(46rem,calc(100vw-2rem))]"
              dataTestId="branch-edit-master-dialog"
            >
              {masterDraft ? (
                <form onSubmit={handleMasterSubmit} className="space-y-4">
                  {masterError ? (
                    <StatusBanner tone="error" title="Không thể lưu hồ sơ">
                      {masterError}
                    </StatusBanner>
                  ) : null}

                  {profile.branch_kind === "HO" ? (
                    <div className={styles.hoCallout}>
                      <p className="text-xs font-medium text-[var(--navy)]">
                        Tọa độ GPS đồng bộ 2 chiều với Cấu hình chấm công Trụ sở chính.
                      </p>
                    </div>
                  ) : null}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor="edit-branch-code"
                        className="text-sm font-medium text-foreground"
                      >
                        Mã đơn vị <span className="text-rose-600">*</span>
                      </label>
                      <input
                        id="edit-branch-code"
                        className={cn(INPUT_CLASS, "font-mono uppercase")}
                        required
                        maxLength={64}
                        value={masterDraft.branchCode}
                        disabled={masterBusy || profile.branch_kind === "HO"}
                        onChange={(e) =>
                          setMasterDraft((prev) =>
                            prev
                              ? { ...prev, branchCode: e.target.value.toUpperCase() }
                              : prev,
                          )
                        }
                      />
                    </div>

                    <div className="flex flex-col gap-1 sm:col-span-2">
                      <label
                        htmlFor="edit-branch-name"
                        className="text-sm font-medium text-foreground"
                      >
                        Tên đơn vị <span className="text-rose-600">*</span>
                      </label>
                      <input
                        id="edit-branch-name"
                        className={INPUT_CLASS}
                        required
                        maxLength={256}
                        value={masterDraft.displayName}
                        disabled={masterBusy}
                        onChange={(e) =>
                          setMasterDraft((prev) =>
                            prev ? { ...prev, displayName: e.target.value } : prev,
                          )
                        }
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor="edit-branch-status"
                        className="text-sm font-medium text-foreground"
                      >
                        Trạng thái vòng đời
                      </label>
                      <select
                        id="edit-branch-status"
                        className={INPUT_CLASS}
                        value={
                          profile.branch_kind === "HO" ? "ACTIVE" : masterDraft.lifecycleStatus
                        }
                        disabled={masterBusy || profile.branch_kind === "HO"}
                        onChange={(e) =>
                          setMasterDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  lifecycleStatus: e.target.value as BranchLifecycleStatus,
                                }
                              : prev,
                          )
                        }
                      >
                        {BRANCH_LIFECYCLE_STATUSES.map((st) => (
                          <option key={st} value={st}>
                            {branchLifecycleBadgeMeta(st).label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <CatalogFilterCombobox
                      id="edit-branch-province"
                      label="Tỉnh / Thành phố"
                      allLabel="— Chưa chọn tỉnh/thành —"
                      placeholder="Gõ tìm tỉnh/thành…"
                      allowClear
                      options={provinceOptions}
                      value={masterDraft.provinceId}
                      disabled={masterBusy}
                      onChange={(nextProvinceId) =>
                        setMasterDraft((prev) =>
                          prev ? { ...prev, provinceId: nextProvinceId } : prev,
                        )
                      }
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor="edit-branch-address"
                      className="text-sm font-medium text-foreground"
                    >
                      Địa chỉ chi tiết
                    </label>
                    <input
                      id="edit-branch-address"
                      className={INPUT_CLASS}
                      maxLength={500}
                      value={masterDraft.address}
                      disabled={masterBusy}
                      onChange={(e) =>
                        setMasterDraft((prev) =>
                          prev ? { ...prev, address: e.target.value } : prev,
                        )
                      }
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor="edit-branch-phone"
                        className="text-sm font-medium text-foreground"
                      >
                        Điện thoại
                      </label>
                      <input
                        id="edit-branch-phone"
                        type="tel"
                        className={INPUT_CLASS}
                        maxLength={32}
                        value={masterDraft.phone}
                        disabled={masterBusy}
                        onChange={(e) =>
                          setMasterDraft((prev) =>
                            prev ? { ...prev, phone: e.target.value } : prev,
                          )
                        }
                      />
                    </div>

                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor="edit-branch-email"
                        className="text-sm font-medium text-foreground"
                      >
                        Email
                      </label>
                      <input
                        id="edit-branch-email"
                        type="email"
                        className={INPUT_CLASS}
                        maxLength={160}
                        value={masterDraft.email}
                        disabled={masterBusy}
                        onChange={(e) =>
                          setMasterDraft((prev) =>
                            prev ? { ...prev, email: e.target.value } : prev,
                          )
                        }
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor="edit-branch-opened"
                        className="text-sm font-medium text-foreground"
                      >
                        Ngày mở cửa
                      </label>
                      <VnDateField
                        id="edit-branch-opened"
                        value={masterDraft.openedOn}
                        disabled={masterBusy}
                        showCalendarButton
                        onChange={(iso) =>
                          setMasterDraft((prev) => (prev ? { ...prev, openedOn: iso } : prev))
                        }
                        className={INPUT_CLASS}
                      />
                    </div>

                    <div className="flex flex-col gap-1">
                      <label
                        htmlFor="edit-branch-closed"
                        className="text-sm font-medium text-foreground"
                      >
                        Ngày đóng cửa (nếu có)
                      </label>
                      <VnDateField
                        id="edit-branch-closed"
                        value={masterDraft.closedOn}
                        disabled={masterBusy}
                        showCalendarButton
                        onChange={(iso) =>
                          setMasterDraft((prev) => (prev ? { ...prev, closedOn: iso } : prev))
                        }
                        className={INPUT_CLASS}
                      />
                    </div>
                  </div>

                  <div className="space-y-2 rounded-xl border border-border bg-surface-muted/60 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold uppercase tracking-wide text-[var(--navy)]">
                        Tọa độ GPS &amp; Bán kính chấm công
                      </span>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={masterBusy || geoLocating}
                        onClick={handleUseCurrentGeolocation}
                      >
                        <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
                        {geoLocating ? "Đang định vị…" : "Lấy vị trí hiện tại"}
                      </Button>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="flex flex-col gap-1">
                        <label htmlFor="edit-branch-lat" className="text-xs font-medium text-muted">
                          Vĩ độ (Latitude)
                        </label>
                        <input
                          id="edit-branch-lat"
                          type="text"
                          inputMode="decimal"
                          className={cn(INPUT_CLASS, "font-mono")}
                          placeholder="VD: 21.028511"
                          value={masterDraft.latitude}
                          disabled={masterBusy}
                          onChange={(e) =>
                            setMasterDraft((prev) =>
                              prev ? { ...prev, latitude: e.target.value } : prev,
                            )
                          }
                        />
                      </div>

                      <div className="flex flex-col gap-1">
                        <label htmlFor="edit-branch-lng" className="text-xs font-medium text-muted">
                          Kinh độ (Longitude)
                        </label>
                        <input
                          id="edit-branch-lng"
                          type="text"
                          inputMode="decimal"
                          className={cn(INPUT_CLASS, "font-mono")}
                          placeholder="VD: 105.804817"
                          value={masterDraft.longitude}
                          disabled={masterBusy}
                          onChange={(e) =>
                            setMasterDraft((prev) =>
                              prev ? { ...prev, longitude: e.target.value } : prev,
                            )
                          }
                        />
                      </div>

                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor="edit-branch-radius"
                          className="text-xs font-medium text-muted"
                        >
                          Bán kính (mét)
                        </label>
                        <input
                          id="edit-branch-radius"
                          type="number"
                          min={50}
                          max={2000}
                          step={10}
                          className={cn(INPUT_CLASS, "font-mono")}
                          value={masterDraft.geofenceRadiusMeters}
                          disabled={masterBusy}
                          onChange={(e) =>
                            setMasterDraft((prev) =>
                              prev
                                ? { ...prev, geofenceRadiusMeters: e.target.value }
                                : prev,
                            )
                          }
                        />
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor="edit-branch-notes"
                      className="text-sm font-medium text-foreground"
                    >
                      Ghi chú vận hành
                    </label>
                    <textarea
                      id="edit-branch-notes"
                      rows={3}
                      maxLength={4000}
                      className={TEXTAREA_CLASS}
                      value={masterDraft.operationalNotes}
                      disabled={masterBusy}
                      onChange={(e) =>
                        setMasterDraft((prev) =>
                          prev ? { ...prev, operationalNotes: e.target.value } : prev,
                        )
                      }
                    />
                  </div>

                  <div className="flex justify-end gap-2 border-t border-border pt-3">
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={masterBusy}
                      onClick={() => setEditMasterOpen(false)}
                    >
                      Hủy
                    </Button>
                    <Button type="submit" variant="primary" loading={masterBusy}>
                      {masterBusy ? "Đang lưu…" : "Lưu thay đổi"}
                    </Button>
                  </div>
                </form>
              ) : null}
            </FormDialog>
          ) : null}

          {/* Edit Operational Notes Dialog */}
          {permissions.can_edit_operational_notes ? (
            <FormDialog
              open={editNotesOpen}
              onOpenChange={(next) => {
                if (!notesBusy) setEditNotesOpen(next);
              }}
              closeDisabled={notesBusy}
              title="Cập nhật Ghi chú vận hành"
              description="Cập nhật hướng dẫn vận hành tại chỗ, giờ làm việc tòa nhà, gửi xe hoặc lưu ý nội bộ."
              dataTestId="branch-edit-notes-dialog"
            >
              <form onSubmit={handleNotesSubmit} className="space-y-4">
                {notesError ? (
                  <StatusBanner tone="error" title="Không thể lưu ghi chú">
                    {notesError}
                  </StatusBanner>
                ) : null}

                <div className="flex flex-col gap-1">
                  <label htmlFor="branch-notes-textarea" className="text-sm font-medium text-foreground">
                    Nội dung ghi chú vận hành
                  </label>
                  <textarea
                    id="branch-notes-textarea"
                    rows={4}
                    maxLength={4000}
                    className={TEXTAREA_CLASS}
                    placeholder="Nhập ghi chú vận hành cho đơn vị…"
                    value={notesDraft}
                    disabled={notesBusy}
                    onChange={(e) => setNotesDraft(e.target.value)}
                  />
                </div>

                <div className="flex justify-end gap-2 border-t border-border pt-3">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={notesBusy}
                    onClick={() => setEditNotesOpen(false)}
                  >
                    Hủy
                  </Button>
                  <Button type="submit" variant="primary" loading={notesBusy}>
                    {notesBusy ? "Đang lưu…" : "Lưu ghi chú"}
                  </Button>
                </div>
              </form>
            </FormDialog>
          ) : null}

          {/* Edit Lease Contract Dialog — STRICTLY ONLY MOUNTED when can_view_lease && can_edit_lease */}
          {permissions.can_view_lease && permissions.can_edit_lease ? (
            <FormDialog
              open={editLeaseOpen}
              onOpenChange={(next) => {
                if (!leaseBusy) setEditLeaseOpen(next);
              }}
              closeDisabled={leaseBusy}
              title={`Hợp đồng thuê mặt bằng — ${profile.display_name}`}
              description="Thông tin thương mại bảo mật — chỉ Ban Giám đốc, Quản trị hệ thống và Tài chính Kế toán được xem."
              contentClassName="sm:w-[min(44rem,calc(100vw-2rem))]"
              dataTestId="branch-edit-lease-dialog"
            >
              <form onSubmit={handleLeaseSubmit} className="space-y-4">
                {leaseError ? (
                  <StatusBanner tone="error" title="Không thể lưu hợp đồng thuê">
                    {leaseError}
                  </StatusBanner>
                ) : null}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="lease-landlord-name" className="text-sm font-medium text-foreground">
                      Chủ nhà / Bên cho thuê
                    </label>
                    <input
                      id="lease-landlord-name"
                      className={INPUT_CLASS}
                      maxLength={256}
                      value={leaseDraft.landlordName}
                      disabled={leaseBusy}
                      onChange={(e) =>
                        setLeaseDraft((prev) => ({ ...prev, landlordName: e.target.value }))
                      }
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor="lease-landlord-phone"
                      className="text-sm font-medium text-foreground"
                    >
                      SĐT bên cho thuê
                    </label>
                    <input
                      id="lease-landlord-phone"
                      type="tel"
                      className={INPUT_CLASS}
                      maxLength={32}
                      value={leaseDraft.landlordPhone}
                      disabled={leaseBusy}
                      onChange={(e) =>
                        setLeaseDraft((prev) => ({ ...prev, landlordPhone: e.target.value }))
                      }
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="lease-area-sqm" className="text-sm font-medium text-foreground">
                      Diện tích (m²)
                    </label>
                    <input
                      id="lease-area-sqm"
                      type="text"
                      inputMode="decimal"
                      className={cn(INPUT_CLASS, "font-mono")}
                      placeholder="VD: 120"
                      value={leaseDraft.areaSqm}
                      disabled={leaseBusy}
                      onChange={(e) =>
                        setLeaseDraft((prev) => ({ ...prev, areaSqm: e.target.value }))
                      }
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor="lease-monthly-rent" className="text-sm font-medium text-foreground">
                      Giá thuê / tháng (VNĐ)
                    </label>
                    <input
                      id="lease-monthly-rent"
                      type="text"
                      inputMode="numeric"
                      className={cn(INPUT_CLASS, "font-mono")}
                      placeholder="VD: 25000000"
                      value={leaseDraft.monthlyRentVnd}
                      disabled={leaseBusy}
                      onChange={(e) =>
                        setLeaseDraft((prev) => ({ ...prev, monthlyRentVnd: e.target.value }))
                      }
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor="lease-deposit" className="text-sm font-medium text-foreground">
                      Tiền đặt cọc (VNĐ)
                    </label>
                    <input
                      id="lease-deposit"
                      type="text"
                      inputMode="numeric"
                      className={cn(INPUT_CLASS, "font-mono")}
                      placeholder="VD: 50000000"
                      value={leaseDraft.depositVnd}
                      disabled={leaseBusy}
                      onChange={(e) =>
                        setLeaseDraft((prev) => ({ ...prev, depositVnd: e.target.value }))
                      }
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="lease-start-date" className="text-sm font-medium text-foreground">
                      Ngày bắt đầu HĐ
                    </label>
                    <VnDateField
                      id="lease-start-date"
                      value={leaseDraft.startDate}
                      disabled={leaseBusy}
                      showCalendarButton
                      onChange={(iso) =>
                        setLeaseDraft((prev) => ({ ...prev, startDate: iso }))
                      }
                      className={INPUT_CLASS}
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor="lease-end-date" className="text-sm font-medium text-foreground">
                      Ngày hết hạn HĐ
                    </label>
                    <VnDateField
                      id="lease-end-date"
                      value={leaseDraft.endDate}
                      disabled={leaseBusy}
                      showCalendarButton
                      onChange={(iso) =>
                        setLeaseDraft((prev) => ({ ...prev, endDate: iso }))
                      }
                      className={INPUT_CLASS}
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor="lease-payment-day" className="text-sm font-medium text-foreground">
                      Ngày thanh toán (1-31)
                    </label>
                    <input
                      id="lease-payment-day"
                      type="number"
                      min={1}
                      max={31}
                      step={1}
                      className={cn(INPUT_CLASS, "font-mono")}
                      placeholder="VD: 5"
                      value={leaseDraft.paymentDay}
                      disabled={leaseBusy}
                      onChange={(e) =>
                        setLeaseDraft((prev) => ({ ...prev, paymentDay: e.target.value }))
                      }
                    />
                  </div>
                </div>

                <div className="flex justify-end gap-2 border-t border-border pt-3">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={leaseBusy}
                    onClick={() => setEditLeaseOpen(false)}
                  >
                    Hủy
                  </Button>
                  <Button type="submit" variant="primary" loading={leaseBusy}>
                    {leaseBusy ? "Đang lưu…" : "Lưu hợp đồng thuê"}
                  </Button>
                </div>
              </form>
            </FormDialog>
          ) : null}
        </>
      )}
    </PageShell>
  );
}

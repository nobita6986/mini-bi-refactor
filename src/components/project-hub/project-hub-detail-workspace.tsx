"use client";

import {
  ArrowLeft,
  Briefcase,
  LocateFixed,
  Pencil,
  RefreshCw,
  Trash2,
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
import {
  PROJECT_HUB_ADDRESS_MAX_LENGTH,
  PROJECT_HUB_DEFAULT_RADIUS_METERS,
  PROJECT_HUB_LIFECYCLE_STATUSES,
  PROJECT_HUB_MAX_RADIUS_METERS,
  PROJECT_HUB_MIN_RADIUS_METERS,
  PROJECT_HUB_NOTES_MAX_LENGTH,
  PROJECT_HUB_PRIORITY_LEVELS,
  PROJECT_HUB_REASON_MAX_LENGTH,
  PROJECT_HUB_REHIRE_POLICIES,
  PROJECT_HUB_TEXT_MAX_LENGTH,
  projectProjectHubDetail,
  projectProjectHubFilterCatalogs,
  type ProjectHubDetail,
  type ProjectHubFilterCatalogs,
  type ProjectHubLifecycleStatus,
  type ProjectHubPriorityLevel,
  type ProjectHubRehirePolicy,
  type ProjectHubTimelineResult,
} from "@/lib/project-hub/project-hub-contract";
import type { ProjectHubMediaOverview } from "@/lib/project-hub/project-hub-media-contract";
import { cn } from "@/lib/utils";

import styles from "./project-hub.module.css";
import {
  ProjectHubFinanceTab,
  ProjectHubHistoryTab,
  ProjectHubOverviewTab,
  ProjectHubRecruitmentTab,
  ProjectHubWorkforceTab,
} from "./project-hub-detail-tabs";
import { ProjectHubMediaTab } from "./project-hub-media-tab";
import { ProjectHubOrganizationTab } from "./project-hub-organization-tab";
import {
  buildUpdateLocationPayload,
  buildUpdatePayrollSchedulePayload,
  buildUpdateProfilePayload,
  classifyProjectHubApiFailure,
  createClientIdempotencyKey,
  extractProjectHubEnvelopeData,
  filterIndustrialParksByProvince,
  lifecycleStatusBadgeMeta,
  priorityLevelBadgeMeta,
  profileToEditDraft,
  profileToPayrollScheduleDraft,
  rehirePolicyBadgeMeta,
  resolveProjectHubDetailTab,
  type EditProfileFormDraft,
  type LocationFormDraft,
  type PayrollScheduleFormDraft,
  type ProjectHubDetailTabId,
} from "./project-hub-ui-model";

const SCHEDULE_DAY_OPTIONS = Array.from({ length: 31 }, (_, i) => i + 1);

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

export type ProjectHubDetailInitialTestState = {
  readonly detail?: ProjectHubDetail | null;
  readonly catalogs?: ProjectHubFilterCatalogs | null;
  readonly initialTab?: string | null;
  readonly initialTimeline?: ProjectHubTimelineResult | null;
  readonly initialMedia?: ProjectHubMediaOverview | null;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly accessLoss?: "unauthenticated" | "forbidden" | "not_found" | "account_unavailable" | null;
  readonly conflictMessage?: string | null;
  readonly editDialogOpen?: boolean;
  readonly gpsDialogOpen?: boolean;
  readonly payrollScheduleDialogOpen?: boolean;
};

export function ProjectHubDetailWorkspace({
  projectId,
  initialTab: initialTabProp = null,
  initialTestState,
}: {
  projectId: string;
  initialTab?: string | null;
  initialTestState?: ProjectHubDetailInitialTestState;
}) {
  const notify = useNotify();
  const router = useOptionalRouter();
  const searchParams = useOptionalSearchParams();

  const [detail, setDetail] = useState<ProjectHubDetail | null>(
    initialTestState?.detail ?? null,
  );
  const [catalogs, setCatalogs] = useState<ProjectHubFilterCatalogs | null>(
    initialTestState?.catalogs ?? null,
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
  const [cachedMediaState, setCachedMediaState] = useState<{
    projectId: string;
    data: ProjectHubMediaOverview | null;
  } | null>(() =>
    initialTestState?.initialMedia !== undefined
      ? { projectId, data: initialTestState.initialMedia }
      : null,
  );

  const rawUrlTab = searchParams?.get("tab") ?? null;
  const [localTab, setLocalTab] = useState<string | null>(
    initialTestState?.initialTab ?? initialTabProp ?? null,
  );
  const effectiveRawTab = rawUrlTab ?? localTab;

  // Edit profile dialog
  const [editOpen, setEditOpen] = useState(initialTestState?.editDialogOpen ?? false);
  const [editDraft, setEditDraft] = useState<EditProfileFormDraft | null>(() =>
    initialTestState?.editDialogOpen && initialTestState?.detail
      ? profileToEditDraft(initialTestState.detail.profile)
      : null,
  );
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editIdempotencyKey, setEditIdempotencyKey] = useState(() =>
    createClientIdempotencyKey(),
  );

  // GPS dialog
  const [gpsOpen, setGpsOpen] = useState(initialTestState?.gpsDialogOpen ?? false);
  const [gpsDraft, setGpsDraft] = useState<LocationFormDraft>(() => ({
    address: initialTestState?.detail?.profile.location?.address ?? "",
    latitude:
      initialTestState?.detail?.profile.location !== undefined &&
      initialTestState?.detail?.profile.location !== null
        ? String(initialTestState.detail.profile.location.latitude)
        : "",
    longitude:
      initialTestState?.detail?.profile.location !== undefined &&
      initialTestState?.detail?.profile.location !== null
        ? String(initialTestState.detail.profile.location.longitude)
        : "",
    radiusMeters: String(
      initialTestState?.detail?.profile.location?.radius_meters ??
        PROJECT_HUB_DEFAULT_RADIUS_METERS,
    ),
    reason: "",
  }));
  const [gpsBusy, setGpsBusy] = useState(false);
  const [geoLocating, setGeoLocating] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [gpsIdempotencyKey, setGpsIdempotencyKey] = useState(() =>
    createClientIdempotencyKey(),
  );

  // Payroll Schedule dialog
  const [scheduleOpen, setScheduleOpen] = useState(
    initialTestState?.payrollScheduleDialogOpen ?? false,
  );
  const [scheduleDraft, setScheduleDraft] = useState<PayrollScheduleFormDraft>(() =>
    profileToPayrollScheduleDraft(initialTestState?.detail?.profile ?? {}),
  );
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [scheduleIdempotencyKey, setScheduleIdempotencyKey] = useState(() =>
    createClientIdempotencyKey(),
  );

  const tabButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const fetchDetail = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
          method: "GET",
          cache: "no-store",
          signal,
          headers: { Accept: "application/json" },
        });
        const payload: unknown = await res.json().catch(() => null);
        if (signal?.aborted) return;

        if (!res.ok) {
          const failure = classifyProjectHubApiFailure(res.status, payload);
          if (failure.kind === "unauthenticated") setAccessLoss("unauthenticated");
          else if (failure.kind === "not_found") setAccessLoss("not_found");
          else if (failure.kind === "forbidden") {
            setAccessLoss(
              failure.code === "ACTOR_NOT_AVAILABLE" ? "account_unavailable" : "forbidden",
            );
          } else {
            setError(failure.message);
          }
          setLoading(false);
          return;
        }

        const parsed = extractProjectHubEnvelopeData(payload, projectProjectHubDetail);
        if (!parsed) {
          setError("Dữ liệu hồ sơ dự án 360° không đúng định dạng quy định.");
          setLoading(false);
          return;
        }
        setDetail(parsed);
        setError(null);
        setAccessLoss(null);
        setLoading(false);
      } catch {
        if (signal?.aborted) return;
        setError("Không thể kết nối máy chủ để tải hồ sơ dự án.");
        setLoading(false);
      }
    },
    [projectId],
  );

  useEffect(() => {
    if (initialTestState?.detail !== undefined) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        const payload: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted) return;

        if (!res.ok) {
          const failure = classifyProjectHubApiFailure(res.status, payload);
          if (failure.kind === "unauthenticated") setAccessLoss("unauthenticated");
          else if (failure.kind === "not_found") setAccessLoss("not_found");
          else if (failure.kind === "forbidden") {
            setAccessLoss(
              failure.code === "ACTOR_NOT_AVAILABLE" ? "account_unavailable" : "forbidden",
            );
          } else {
            setError(failure.message);
          }
          setLoading(false);
          return;
        }

        const parsed = extractProjectHubEnvelopeData(payload, projectProjectHubDetail);
        if (!parsed) {
          setError("Dữ liệu hồ sơ dự án 360° không đúng định dạng quy định.");
          setLoading(false);
          return;
        }
        setDetail(parsed);
        setError(null);
        setAccessLoss(null);
        setLoading(false);
      } catch {
        if (controller.signal.aborted) return;
        setError("Không thể kết nối máy chủ để tải hồ sơ dự án.");
        setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [initialTestState?.detail, projectId]);

  useEffect(() => {
    if (initialTestState?.catalogs !== undefined) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch("/api/projects/catalogs", {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        const payload: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted || !res.ok) return;
        const parsed = extractProjectHubEnvelopeData(payload, projectProjectHubFilterCatalogs);
        if (parsed) setCatalogs(parsed);
      } catch {
        // Non-blocking catalog load
      }
    })();
    return () => controller.abort();
  }, [initialTestState?.catalogs]);

  const reloadAfterConflictOrMutation = useCallback(async () => {
    setReloadBusy(true);
    await fetchDetail();
    setConflictMessage(null);
    setReloadBusy(false);
  }, [fetchDetail]);

  const handleMediaUpdated = useCallback(
    (next: ProjectHubMediaOverview) => {
      setCachedMediaState({ projectId: next.project_id, data: next });
    },
    [],
  );

  const canViewFinance =
    detail?.permissions.can_view_finance_summary === true &&
    detail.finance_summary !== null;

  const {
    tab: activeTab,
    visibleTabs,
    redirectedFromFinance,
  } = useMemo(
    () => resolveProjectHubDetailTab(effectiveRawTab, canViewFinance),
    [canViewFinance, effectiveRawTab],
  );

  // If URL had ?tab=finance while permission is false, replace URL cleanly to ?tab=overview
  useEffect(() => {
    if (!detail || !redirectedFromFinance || !router) return;
    router.replace(`/projects/${encodeURIComponent(projectId)}?tab=overview`, {
      scroll: false,
    });
  }, [detail, projectId, redirectedFromFinance, router]);

  const selectTab = (nextTab: ProjectHubDetailTabId) => {
    setLocalTab(nextTab);
    const nextUrl = `/projects/${encodeURIComponent(projectId)}?tab=${nextTab}`;
    if (router) {
      router.replace(nextUrl, { scroll: false });
    }
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIdx = -1;
    if (event.key === "ArrowRight") nextIdx = (index + 1) % visibleTabs.length;
    else if (event.key === "ArrowLeft")
      nextIdx = (index - 1 + visibleTabs.length) % visibleTabs.length;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = visibleTabs.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      selectTab(visibleTabs[nextIdx].id);
      tabButtonRefs.current[nextIdx]?.focus();
    }
  };

  const openEditDialog = () => {
    if (!detail) return;
    setEditDraft(profileToEditDraft(detail.profile));
    setEditError(null);
    setEditIdempotencyKey(createClientIdempotencyKey());
    setEditOpen(true);
  };

  const openGpsDialog = () => {
    if (!detail) return;
    const loc = detail.profile.location;
    setGpsDraft({
      address: loc?.address ?? "",
      latitude: loc ? String(loc.latitude) : "",
      longitude: loc ? String(loc.longitude) : "",
      radiusMeters: String(loc?.radius_meters ?? PROJECT_HUB_DEFAULT_RADIUS_METERS),
      reason: "",
    });
    setGpsError(null);
    setGpsIdempotencyKey(createClientIdempotencyKey());
    setGpsOpen(true);
  };

  const openPayrollScheduleDialog = () => {
    if (!detail) return;
    setScheduleDraft(profileToPayrollScheduleDraft(detail.profile));
    setScheduleError(null);
    setScheduleIdempotencyKey(createClientIdempotencyKey());
    setScheduleOpen(true);
  };

  const handleEditSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!detail || !editDraft || editBusy) return;
    setEditError(null);

    const built = buildUpdateProfilePayload(detail.profile, editDraft, editIdempotencyKey);
    if (!built.ok) {
      setEditError(built.message);
      return;
    }

    setEditBusy(true);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: "PATCH",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": editIdempotencyKey,
        },
        body: JSON.stringify(built.body),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyProjectHubApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) {
          setEditIdempotencyKey(createClientIdempotencyKey());
        }
        if (failure.isVersionConflict) {
          setConflictMessage(failure.message);
        }
        setEditError(failure.message);
        setEditBusy(false);
        return;
      }

      setEditBusy(false);
      setEditOpen(false);
      notify.success({ title: "Đã cập nhật hồ sơ dự án" });
      await reloadAfterConflictOrMutation();
    } catch {
      setEditBusy(false);
      setEditError("Mất kết nối mạng khi cập nhật hồ sơ. Bạn có thể bấm lưu lại an toàn.");
    }
  };

  const handleGpsSubmit = async (clear: boolean) => {
    if (!detail || gpsBusy) return;
    setGpsError(null);

    const built = buildUpdateLocationPayload({
      expectedVersion: detail.profile.version,
      draft: gpsDraft,
      clear,
      idempotencyKey: gpsIdempotencyKey,
    });
    if (!built.ok) {
      setGpsError(built.message);
      return;
    }

    setGpsBusy(true);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/location`, {
        method: "PATCH",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": gpsIdempotencyKey,
        },
        body: JSON.stringify(built.body),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyProjectHubApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) {
          setGpsIdempotencyKey(createClientIdempotencyKey());
        }
        if (failure.isVersionConflict) {
          setConflictMessage(failure.message);
        }
        setGpsError(failure.message);
        setGpsBusy(false);
        return;
      }

      setGpsBusy(false);
      setGpsOpen(false);
      notify.success({
        title: clear ? "Đã xóa tọa độ GPS dự án" : "Đã cập nhật tọa độ GPS dự án",
      });
      await reloadAfterConflictOrMutation();
    } catch {
      setGpsBusy(false);
      setGpsError("Mất kết nối mạng khi lưu tọa độ GPS. Bạn có thể bấm lưu lại an toàn.");
    }
  };

  const handlePayrollScheduleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!detail || scheduleBusy) return;
    setScheduleError(null);

    const built = buildUpdatePayrollSchedulePayload({
      profile: detail.profile,
      draft: scheduleDraft,
      idempotencyKey: scheduleIdempotencyKey,
    });
    if (!built.ok) {
      setScheduleError(built.message);
      return;
    }

    setScheduleBusy(true);
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/payroll-schedule`,
        {
          method: "PATCH",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "Idempotency-Key": scheduleIdempotencyKey,
          },
          body: JSON.stringify(built.body),
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyProjectHubApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) {
          setScheduleIdempotencyKey(createClientIdempotencyKey());
        }
        if (failure.isVersionConflict) {
          setConflictMessage(failure.message);
        }
        setScheduleError(failure.message);
        setScheduleBusy(false);
        return;
      }

      setScheduleBusy(false);
      setScheduleOpen(false);
      notify.success({ title: "Đã cập nhật lịch chốt công & thanh toán lương" });
      await reloadAfterConflictOrMutation();
    } catch {
      setScheduleBusy(false);
      setScheduleError(
        "Mất kết nối mạng khi lưu lịch công–lương. Bạn có thể bấm lưu lại an toàn.",
      );
    }
  };

  const handleUseCurrentGeolocation = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGpsError("Trình duyệt không hỗ trợ định vị GPS.");
      return;
    }
    setGeoLocating(true);
    setGpsError(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setGeoLocating(false);
        setGpsDraft((prev) => ({
          ...prev,
          latitude: position.coords.latitude.toFixed(6),
          longitude: position.coords.longitude.toFixed(6),
        }));
      },
      (geoErr) => {
        setGeoLocating(false);
        setGpsError(
          geoErr.code === 1
            ? "Trình duyệt đã từ chối quyền truy cập vị trí. Vui lòng nhập tọa độ thủ công."
            : "Không lấy được vị trí GPS hiện tại. Vui lòng nhập tọa độ thủ công.",
        );
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  };

  const editProvinceOptions = useMemo<CatalogFilterOption[]>(
    () =>
      (catalogs?.provinces ?? [])
        .filter(
          (p) => p.active || p.province_id === editDraft?.defaultProvinceId,
        )
        .map((p) => ({
          id: p.province_id,
          label: p.display_name,
          keywords: p.province_code,
        })),
    [catalogs?.provinces, editDraft?.defaultProvinceId],
  );

  const editParkOptions = useMemo<CatalogFilterOption[]>(
    () =>
      filterIndustrialParksByProvince(
        catalogs?.industrial_parks ?? [],
        editDraft?.defaultProvinceId ?? "",
      )
        .filter(
          (k) => k.active || k.industrial_park_id === editDraft?.defaultIndustrialParkId,
        )
        .map((k) => ({
          id: k.industrial_park_id,
          label: k.display_name,
          keywords: k.industrial_park_code,
        })),
    [
      catalogs?.industrial_parks,
      editDraft?.defaultIndustrialParkId,
      editDraft?.defaultProvinceId,
    ],
  );

  if (accessLoss === "unauthenticated") {
    return (
      <PageShell>
        <StatusBanner tone="warning" title="Phiên đăng nhập đã hết hạn">
          Vui lòng{" "}
          <Link
            href={`/login?next=${encodeURIComponent(`/projects/${projectId}`)}`}
            className="font-semibold underline"
          >
            đăng nhập lại
          </Link>{" "}
          để xem hồ sơ dự án.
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
          title="Không tìm thấy dự án"
          detail={`Mã dự án "${projectId}" không tồn tại hoặc đã bị xóa.`}
        />
        <div>
          <Link href="/projects" className={buttonClasses({ variant: "secondary" })}>
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Quay lại danh sách dự án
          </Link>
        </div>
      </PageShell>
    );
  }

  if (loading && !detail) {
    return (
      <PageShell dataTestId="project-hub-detail-page">
        <div className={cn(styles.surfacePanel, "p-8 text-center text-sm text-muted")} role="status">
          Đang tải hồ sơ dự án 360°…
        </div>
      </PageShell>
    );
  }

  if (error && !detail) {
    return (
      <PageShell dataTestId="project-hub-detail-page">
        <ErrorState title="Không tải được hồ sơ dự án" detail={error} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" onClick={() => void fetchDetail()}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Thử lại
          </Button>
          <Link href="/projects" className={buttonClasses({ variant: "outline" })}>
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Quay lại danh sách
          </Link>
        </div>
      </PageShell>
    );
  }

  if (!detail) return null;

  const { profile, permissions } = detail;
  const lifecycleMeta = lifecycleStatusBadgeMeta(profile.lifecycle_status);
  const priorityMeta = priorityLevelBadgeMeta(profile.priority_level);
  const rehireMeta = rehirePolicyBadgeMeta(
    profile.rehire_policy,
    profile.rehire_cooldown_days,
  );
  const locationSummary = [
    profile.default_province_name,
    profile.default_industrial_park_name,
  ]
    .filter(Boolean)
    .join(" · ");
  const actionsDisabled = conflictMessage !== null || reloadBusy;

  return (
    <PageShell dataTestId="project-hub-detail-page">
      {/* Compact Header Card */}
      <header
        className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
        data-bi-panel="card"
        data-testid="project-hub-detail-header"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            href="/projects"
            className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium text-muted hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 rounded"
            data-testid="project-hub-back-link"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Danh sách dự án
          </Link>

          <div className="flex flex-wrap items-center gap-2">
            {permissions.can_edit_master ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={actionsDisabled}
                onClick={openEditDialog}
                data-testid="project-hub-edit-profile-btn"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                Sửa hồ sơ
              </Button>
            ) : null}
            {permissions.can_create_recruitment_brief ? (
              <Link
                href={`/recruitment-posts/new?project_id=${encodeURIComponent(profile.project_id)}`}
                className={buttonClasses({ variant: "primary", size: "sm" })}
                data-testid="project-hub-create-brief-link"
              >
                <Briefcase className="h-3.5 w-3.5" aria-hidden="true" />
                + Đăng tin tuyển dụng
              </Link>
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
            <StatusBadge tone="neutral" className="font-mono" dataTestId="header-project-id-badge">
              {profile.project_id}
            </StatusBadge>
            <StatusBadge tone={lifecycleMeta.tone} dot dataTestId="header-lifecycle-badge">
              {lifecycleMeta.label}
            </StatusBadge>
            <StatusBadge tone={priorityMeta.tone} dataTestId="header-priority-badge">
              {priorityMeta.label}
            </StatusBadge>
            <StatusBadge tone={rehireMeta.tone} dataTestId="header-rehire-badge">
              {rehireMeta.label}
            </StatusBadge>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:text-sm text-muted">
            <span>{locationSummary || "Chưa gán Tỉnh · Khu công nghiệp"}</span>
            {profile.customer_name ? <span>· Khách hàng: {profile.customer_name}</span> : null}
            {profile.manufacturing_industry ? (
              <span>· Ngành: {profile.manufacturing_industry}</span>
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
          dataTestId="project-hub-occ-banner"
        >
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span>{conflictMessage}</span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={reloadBusy}
              onClick={() => void reloadAfterConflictOrMutation()}
              data-testid="project-hub-occ-reload-btn"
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

      {/* Clean 7-Tab Bar */}
      <nav
        aria-label="Các phân hệ hồ sơ dự án"
        role="tablist"
        data-bi-report-tabs="true"
        className={styles.tabBar}
        data-testid="project-hub-tab-bar"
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
              id={`project-hub-tab-btn-${tab.id}`}
              aria-selected={isSelected}
              aria-controls={`project-hub-panel-${tab.id}`}
              tabIndex={isSelected ? 0 : -1}
              data-testid={`project-hub-tab-${tab.id}`}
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
        id={`project-hub-panel-${activeTab}`}
        aria-labelledby={`project-hub-tab-btn-${activeTab}`}
        data-ui-panel-motion="true"
      >
        {activeTab === "overview" ? (
          <ProjectHubOverviewTab
            profile={profile}
            permissions={permissions}
            actionsDisabled={actionsDisabled}
            onOpenGpsDialog={openGpsDialog}
            onOpenPayrollScheduleDialog={openPayrollScheduleDialog}
          />
        ) : null}

        {activeTab === "media" ? (
          <ProjectHubMediaTab
            key={profile.project_id}
            projectId={profile.project_id}
            projectName={profile.display_name}
            canManageMedia={permissions.can_manage_media}
            initialMedia={
              initialTestState?.initialMedia !== undefined
                ? initialTestState.initialMedia
                : cachedMediaState?.projectId === profile.project_id
                  ? cachedMediaState.data
                  : undefined
            }
            onMediaUpdated={handleMediaUpdated}
          />
        ) : null}

        {activeTab === "organization" ? (
          <ProjectHubOrganizationTab
            profile={profile}
            permissions={permissions}
            organization={detail.organization}
            catalogs={catalogs}
            conflictMessage={conflictMessage}
            onVersionConflict={(msg) => setConflictMessage(msg)}
            onReloadDetail={reloadAfterConflictOrMutation}
          />
        ) : null}

        {activeTab === "workforce" ? (
          <ProjectHubWorkforceTab
            projectId={profile.project_id}
            workforceSummary={detail.workforce_summary}
          />
        ) : null}

        {activeTab === "recruitment" ? (
          <ProjectHubRecruitmentTab
            projectId={profile.project_id}
            permissions={permissions}
            summary={detail.recruitment_crm_summary}
          />
        ) : null}

        {activeTab === "finance" && canViewFinance && detail.finance_summary ? (
          <ProjectHubFinanceTab
            projectId={profile.project_id}
            financeSummary={detail.finance_summary}
            profile={profile}
            permissions={permissions}
            actionsDisabled={actionsDisabled}
            onOpenPayrollScheduleDialog={openPayrollScheduleDialog}
          />
        ) : null}

        {activeTab === "history" ? (
          <ProjectHubHistoryTab
            projectId={profile.project_id}
            initialTimeline={initialTestState?.initialTimeline}
          />
        ) : null}
      </div>

      {/* Edit Master Profile Dialog */}
      <FormDialog
        open={editOpen && editDraft !== null}
        onOpenChange={(nextOpen) => {
          if (!editBusy) setEditOpen(nextOpen);
        }}
        closeDisabled={editBusy}
        dataTestId="project-hub-edit-dialog"
        title={`Sửa hồ sơ — ${profile.display_name}`}
        description={`Mã dự án: ${profile.project_id} · Phiên bản hiện tại: v${profile.version}`}
        contentClassName="sm:w-[min(44rem,calc(100vw-2rem))]"
      >
        {editDraft ? (
          <form onSubmit={handleEditSubmit} className="space-y-4">
            {editError ? (
              <StatusBanner tone="error" title="Không thể cập nhật hồ sơ" dataTestId="project-hub-edit-error">
                {editError}
              </StatusBanner>
            ) : null}

            <div className="flex flex-col gap-1">
              <label htmlFor="edit-display-name" className="text-sm font-medium text-foreground">
                Tên dự án <span className="text-rose-600">*</span>
              </label>
              <input
                id="edit-display-name"
                className={INPUT_CLASS}
                required
                maxLength={PROJECT_HUB_TEXT_MAX_LENGTH}
                value={editDraft.displayName}
                disabled={editBusy}
                onChange={(e) =>
                  setEditDraft((prev) => (prev ? { ...prev, displayName: e.target.value } : prev))
                }
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="edit-lifecycle" className="text-sm font-medium text-foreground">
                  Trạng thái vòng đời
                </label>
                <select
                  id="edit-lifecycle"
                  className={INPUT_CLASS}
                  value={editDraft.lifecycleStatus}
                  disabled={editBusy}
                  onChange={(e) =>
                    setEditDraft((prev) =>
                      prev
                        ? { ...prev, lifecycleStatus: e.target.value as ProjectHubLifecycleStatus }
                        : prev,
                    )
                  }
                >
                  {PROJECT_HUB_LIFECYCLE_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {lifecycleStatusBadgeMeta(st).label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="edit-priority" className="text-sm font-medium text-foreground">
                  Độ ưu tiên
                </label>
                <select
                  id="edit-priority"
                  className={INPUT_CLASS}
                  value={editDraft.priorityLevel}
                  disabled={editBusy}
                  onChange={(e) =>
                    setEditDraft((prev) =>
                      prev
                        ? { ...prev, priorityLevel: e.target.value as ProjectHubPriorityLevel }
                        : prev,
                    )
                  }
                >
                  {PROJECT_HUB_PRIORITY_LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {priorityLevelBadgeMeta(lvl).label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="edit-customer-name" className="text-sm font-medium text-foreground">
                  Tên khách hàng / Nhà máy
                </label>
                <input
                  id="edit-customer-name"
                  className={INPUT_CLASS}
                  maxLength={PROJECT_HUB_TEXT_MAX_LENGTH}
                  value={editDraft.customerName}
                  disabled={editBusy}
                  onChange={(e) =>
                    setEditDraft((prev) => (prev ? { ...prev, customerName: e.target.value } : prev))
                  }
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="edit-industry" className="text-sm font-medium text-foreground">
                  Ngành sản xuất
                </label>
                <input
                  id="edit-industry"
                  className={INPUT_CLASS}
                  maxLength={PROJECT_HUB_TEXT_MAX_LENGTH}
                  value={editDraft.manufacturingIndustry}
                  disabled={editBusy}
                  onChange={(e) =>
                    setEditDraft((prev) =>
                      prev ? { ...prev, manufacturingIndustry: e.target.value } : prev,
                    )
                  }
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <CatalogFilterCombobox
                id="edit-province-id"
                dataTestId="edit-province-combobox"
                label="Tỉnh / Thành mặc định"
                allLabel="— Chưa chọn tỉnh/thành —"
                placeholder="Chọn tỉnh/thành…"
                allowClear
                options={editProvinceOptions}
                value={editDraft.defaultProvinceId}
                disabled={editBusy}
                onChange={(nextProvinceId) =>
                  setEditDraft((prev) =>
                    prev
                      ? {
                          ...prev,
                          defaultProvinceId: nextProvinceId,
                          defaultIndustrialParkId: "",
                        }
                      : prev,
                  )
                }
              />

              <CatalogFilterCombobox
                id="edit-park-id"
                dataTestId="edit-park-combobox"
                label="Khu công nghiệp mặc định"
                allLabel="— Chưa chọn KCN —"
                placeholder="Chọn khu công nghiệp…"
                allowClear
                options={editParkOptions}
                value={editDraft.defaultIndustrialParkId}
                disabled={editBusy}
                onChange={(nextParkId) => {
                  const park = catalogs?.industrial_parks.find(
                    (p) => p.industrial_park_id === nextParkId,
                  );
                  setEditDraft((prev) =>
                    prev
                      ? {
                          ...prev,
                          defaultIndustrialParkId: nextParkId,
                          defaultProvinceId: park ? park.province_id : prev.defaultProvinceId,
                        }
                      : prev,
                  );
                }}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="edit-rehire-policy" className="text-sm font-medium text-foreground">
                  Chính sách tuyển lại
                </label>
                <select
                  id="edit-rehire-policy"
                  className={INPUT_CLASS}
                  value={editDraft.rehirePolicy}
                  disabled={editBusy}
                  onChange={(e) => {
                    const nextPolicy = e.target.value as ProjectHubRehirePolicy;
                    setEditDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            rehirePolicy: nextPolicy,
                            rehireCooldownDays:
                              nextPolicy === "AFTER_COOLDOWN"
                                ? prev.rehireCooldownDays || "30"
                                : "",
                          }
                        : prev,
                    );
                  }}
                >
                  {PROJECT_HUB_REHIRE_POLICIES.map((pol) => (
                    <option key={pol} value={pol}>
                      {rehirePolicyBadgeMeta(pol, null).label}
                    </option>
                  ))}
                </select>
              </div>

              {editDraft.rehirePolicy === "AFTER_COOLDOWN" ? (
                <div className="flex flex-col gap-1">
                  <label htmlFor="edit-rehire-days" className="text-sm font-medium text-foreground">
                    Số ngày chờ tuyển lại <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="edit-rehire-days"
                    type="number"
                    min={1}
                    max={3650}
                    step={1}
                    required
                    className={INPUT_CLASS}
                    value={editDraft.rehireCooldownDays}
                    disabled={editBusy}
                    onChange={(e) =>
                      setEditDraft((prev) =>
                        prev ? { ...prev, rehireCooldownDays: e.target.value } : prev,
                      )
                    }
                  />
                </div>
              ) : null}
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="edit-operational-notes" className="text-sm font-medium text-foreground">
                Ghi chú vận hành
              </label>
              <textarea
                id="edit-operational-notes"
                rows={3}
                maxLength={PROJECT_HUB_NOTES_MAX_LENGTH}
                className={TEXTAREA_CLASS}
                value={editDraft.operationalNotes}
                disabled={editBusy}
                onChange={(e) =>
                  setEditDraft((prev) =>
                    prev ? { ...prev, operationalNotes: e.target.value } : prev,
                  )
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="edit-reason" className="text-sm font-medium text-foreground">
                Lý do chỉnh sửa <span className="text-rose-600">*</span>
              </label>
              <textarea
                id="edit-reason"
                required
                rows={2}
                maxLength={PROJECT_HUB_REASON_MAX_LENGTH}
                className={TEXTAREA_CLASS}
                placeholder="Nhập lý do cập nhật hồ sơ dự án..."
                value={editDraft.reason}
                disabled={editBusy}
                onChange={(e) =>
                  setEditDraft((prev) => (prev ? { ...prev, reason: e.target.value } : prev))
                }
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
              <Button
                type="button"
                variant="secondary"
                disabled={editBusy}
                onClick={() => setEditOpen(false)}
              >
                Hủy
              </Button>
              <Button
                type="submit"
                variant="primary"
                loading={editBusy}
                data-testid="edit-profile-submit-btn"
              >
                {editBusy ? "Đang lưu…" : "Lưu thay đổi"}
              </Button>
            </div>
          </form>
        ) : null}
      </FormDialog>

      {/* GPS Location Dialog */}
      <FormDialog
        open={gpsOpen}
        onOpenChange={(nextOpen) => {
          if (!gpsBusy) setGpsOpen(nextOpen);
        }}
        closeDisabled={gpsBusy}
        dataTestId="project-hub-gps-dialog"
        title="Tọa độ GPS chấm công"
        description={`Bán kính hợp lệ từ ${PROJECT_HUB_MIN_RADIUS_METERS} đến ${PROJECT_HUB_MAX_RADIUS_METERS} m (mặc định ${PROJECT_HUB_DEFAULT_RADIUS_METERS} m).`}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleGpsSubmit(false);
          }}
          className="space-y-4"
        >
          {gpsError ? (
            <StatusBanner tone="error" title="Không thể lưu tọa độ GPS" dataTestId="project-hub-gps-error">
              {gpsError}
            </StatusBanner>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              variant="soft"
              size="sm"
              disabled={gpsBusy || geoLocating}
              onClick={handleUseCurrentGeolocation}
              data-testid="gps-geolocate-btn"
            >
              <LocateFixed className="h-4 w-4" aria-hidden="true" />
              {geoLocating ? "Đang lấy vị trí…" : "Lấy vị trí hiện tại"}
            </Button>
            {profile.location ? (
              <Button
                type="button"
                variant="danger-outline"
                size="sm"
                disabled={gpsBusy || geoLocating}
                onClick={() => void handleGpsSubmit(true)}
                data-testid="gps-clear-btn"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                Xóa tọa độ GPS
              </Button>
            ) : null}
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="gps-address" className="text-sm font-medium text-foreground">
              Địa chỉ thực tế
            </label>
            <input
              id="gps-address"
              className={INPUT_CLASS}
              maxLength={PROJECT_HUB_ADDRESS_MAX_LENGTH}
              placeholder="Số nhà, đường, KCN, tỉnh/thành…"
              value={gpsDraft.address}
              disabled={gpsBusy}
              onChange={(e) =>
                setGpsDraft((prev) => ({ ...prev, address: e.target.value }))
              }
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="gps-lat" className="text-sm font-medium text-foreground">
                Vĩ độ (Lat) <span className="text-rose-600">*</span>
              </label>
              <input
                id="gps-lat"
                className={cn(INPUT_CLASS, "font-mono")}
                inputMode="decimal"
                placeholder="21.186080"
                value={gpsDraft.latitude}
                disabled={gpsBusy}
                onChange={(e) =>
                  setGpsDraft((prev) => ({ ...prev, latitude: e.target.value }))
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="gps-lng" className="text-sm font-medium text-foreground">
                Kinh độ (Lng) <span className="text-rose-600">*</span>
              </label>
              <input
                id="gps-lng"
                className={cn(INPUT_CLASS, "font-mono")}
                inputMode="decimal"
                placeholder="106.076310"
                value={gpsDraft.longitude}
                disabled={gpsBusy}
                onChange={(e) =>
                  setGpsDraft((prev) => ({ ...prev, longitude: e.target.value }))
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="gps-radius" className="text-sm font-medium text-foreground">
                Bán kính (m) <span className="text-rose-600">*</span>
              </label>
              <input
                id="gps-radius"
                type="number"
                min={PROJECT_HUB_MIN_RADIUS_METERS}
                max={PROJECT_HUB_MAX_RADIUS_METERS}
                step={1}
                className={cn(INPUT_CLASS, "font-mono")}
                value={gpsDraft.radiusMeters}
                disabled={gpsBusy}
                onChange={(e) =>
                  setGpsDraft((prev) => ({ ...prev, radiusMeters: e.target.value }))
                }
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="gps-reason" className="text-sm font-medium text-foreground">
              Lý do cập nhật GPS <span className="text-rose-600">*</span>
            </label>
            <textarea
              id="gps-reason"
              required
              rows={2}
              maxLength={PROJECT_HUB_REASON_MAX_LENGTH}
              className={TEXTAREA_CLASS}
              placeholder="VD: Ghim tọa độ cổng nhà máy theo khảo sát QLDA..."
              value={gpsDraft.reason}
              disabled={gpsBusy}
              onChange={(e) =>
                setGpsDraft((prev) => ({ ...prev, reason: e.target.value }))
              }
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={gpsBusy}
              onClick={() => setGpsOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={gpsBusy}
              data-testid="gps-submit-btn"
            >
              {gpsBusy ? "Đang lưu…" : "Lưu tọa độ"}
            </Button>
          </div>
        </form>
      </FormDialog>

      {/* Payroll Schedule Dialog */}
      <FormDialog
        open={scheduleOpen}
        onOpenChange={(nextOpen) => {
          if (!scheduleBusy) setScheduleOpen(nextOpen);
        }}
        closeDisabled={scheduleBusy}
        dataTestId="project-hub-payroll-schedule-dialog"
        title={`Lịch Chốt công & Thanh toán lương — ${profile.display_name}`}
        description={`Mã dự án: ${profile.project_id} · Phiên bản OCC: v${profile.version}. Chọn 31 để áp dụng ngày cuối tháng lịch.`}
        contentClassName="sm:w-[min(42rem,calc(100vw-2rem))]"
      >
        <form onSubmit={handlePayrollScheduleSubmit} className="space-y-4">
          {scheduleError ? (
            <StatusBanner
              tone="error"
              title="Không thể cập nhật lịch công–lương"
              dataTestId="project-hub-payroll-schedule-error"
            >
              {scheduleError}
            </StatusBanner>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="schedule-cutoff-day" className="text-sm font-medium text-foreground">
                1. Ngày chốt công (Tháng T)
              </label>
              <select
                id="schedule-cutoff-day"
                className={INPUT_CLASS}
                value={scheduleDraft.workdayCutoffDay}
                disabled={scheduleBusy}
                onChange={(e) =>
                  setScheduleDraft((prev) => ({ ...prev, workdayCutoffDay: e.target.value }))
                }
              >
                <option value="">— Chưa thiết lập —</option>
                {SCHEDULE_DAY_OPTIONS.map((d) => (
                  <option key={d} value={String(d)}>
                    {d === 31 ? "Ngày 31 / Cuối tháng (T)" : `Ngày ${String(d).padStart(2, "0")} (T)`}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="schedule-check-window-days"
                className="text-sm font-medium text-foreground"
              >
                2. Thời gian check công (ngày)
              </label>
              <input
                id="schedule-check-window-days"
                type="number"
                min={1}
                max={15}
                step={1}
                placeholder="Gợi ý: 3"
                className={cn(INPUT_CLASS, "font-mono")}
                value={scheduleDraft.workdayCheckWindowDays}
                disabled={scheduleBusy}
                onChange={(e) =>
                  setScheduleDraft((prev) => ({
                    ...prev,
                    workdayCheckWindowDays: e.target.value,
                  }))
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="schedule-publish-day" className="text-sm font-medium text-foreground">
                3. Ngày có bảng lương
              </label>
              <select
                id="schedule-publish-day"
                className={INPUT_CLASS}
                value={scheduleDraft.payrollPublishDay}
                disabled={scheduleBusy}
                onChange={(e) =>
                  setScheduleDraft((prev) => ({ ...prev, payrollPublishDay: e.target.value }))
                }
              >
                <option value="">— Chưa thiết lập —</option>
                {SCHEDULE_DAY_OPTIONS.map((d) => (
                  <option key={d} value={String(d)}>
                    {d === 31 ? "Ngày 31 / Cuối tháng" : `Ngày ${String(d).padStart(2, "0")}`}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="schedule-publish-offset"
                className="text-sm font-medium text-foreground"
              >
                Tháng có bảng lương
              </label>
              <select
                id="schedule-publish-offset"
                className={INPUT_CLASS}
                value={String(scheduleDraft.payrollPublishMonthOffset)}
                disabled={scheduleBusy}
                onChange={(e) =>
                  setScheduleDraft((prev) => ({
                    ...prev,
                    payrollPublishMonthOffset: e.target.value === "0" ? 0 : 1,
                  }))
                }
              >
                <option value="0">Cùng tháng (T)</option>
                <option value="1">Tháng sau (T+1)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="schedule-payout-day" className="text-sm font-medium text-foreground">
                4. Ngày thanh toán lương
              </label>
              <select
                id="schedule-payout-day"
                className={INPUT_CLASS}
                value={scheduleDraft.payrollPayoutDay}
                disabled={scheduleBusy}
                onChange={(e) =>
                  setScheduleDraft((prev) => ({ ...prev, payrollPayoutDay: e.target.value }))
                }
              >
                <option value="">— Chưa thiết lập —</option>
                {SCHEDULE_DAY_OPTIONS.map((d) => (
                  <option key={d} value={String(d)}>
                    {d === 31 ? "Ngày 31 / Cuối tháng" : `Ngày ${String(d).padStart(2, "0")}`}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="schedule-payout-offset"
                className="text-sm font-medium text-foreground"
              >
                Tháng thanh toán lương
              </label>
              <select
                id="schedule-payout-offset"
                className={INPUT_CLASS}
                value={String(scheduleDraft.payrollPayoutMonthOffset)}
                disabled={scheduleBusy}
                onChange={(e) =>
                  setScheduleDraft((prev) => ({
                    ...prev,
                    payrollPayoutMonthOffset: e.target.value === "0" ? 0 : 1,
                  }))
                }
              >
                <option value="0">Cùng tháng (T)</option>
                <option value="1">Tháng sau (T+1)</option>
              </select>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="schedule-reason" className="text-sm font-medium text-foreground">
              Lý do cập nhật lịch <span className="text-rose-600">*</span>
            </label>
            <textarea
              id="schedule-reason"
              required
              rows={2}
              maxLength={PROJECT_HUB_REASON_MAX_LENGTH}
              className={TEXTAREA_CLASS}
              placeholder="VD: Chốt lịch công–lương theo phụ lục hợp đồng mới với khách hàng..."
              value={scheduleDraft.reason}
              disabled={scheduleBusy}
              onChange={(e) =>
                setScheduleDraft((prev) => ({ ...prev, reason: e.target.value }))
              }
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={scheduleBusy}
              onClick={() => setScheduleOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={scheduleBusy}
              data-testid="payroll-schedule-submit-btn"
            >
              {scheduleBusy ? "Đang lưu…" : "Lưu lịch công–lương"}
            </Button>
          </div>
        </form>
      </FormDialog>
    </PageShell>
  );
}

"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import {
  DEFAULT_PORTAL_BRANDING,
  DEFAULT_PORTAL_LOGO_SRC,
  type PublicPortalBranding,
} from "@/lib/portal/portal-branding-contract";
import {
  formatPublicJobContactLabel,
  toSafeTelHref,
} from "@/lib/portal/contact-phone";
import type {
  JobsQuery,
  PublicJob,
  SafeWorkerApplicant,
  SpatialMapSummary,
} from "@/lib/portal/jobs-contract";
import {
  PublicWorkerMenu,
  type PublicPortalMenuPartner,
  type PublicWorkerMenuUser,
} from "@/components/worker-portal/public-worker-nav";
import {
  ENVIRONMENT_TYPE_LABELS,
  LABOR_TYPE_LABELS,
  SHIFT_PATTERN_LABELS,
  buildBiSpatialHierarchy,
  formatVnd,
  type SpatialCompany,
  type SpatialHierarchy,
  type SpatialPark,
} from "@/lib/portal/spatial/spatial-adapter";
import {
  formatRecruitmentPostIncomeRange,
} from "@/lib/recruitment-posts/recruitment-post-ui-model";
import { useTheme } from "@/lib/theme/theme-provider";
import { THEMES } from "@/lib/theme/theme-registry";
import {
  captureReferralCodeFromSearch,
  persistReferralCode,
} from "@/lib/portal/referral-session";
import type { WorkerReferralShareContext } from "@/lib/portal/worker-nav";
import { JobDetailModal, type JobDetailModalMode } from "./job-detail-modal";
import { PortalBrandLogo } from "./portal-brand-logo";
import {
  PortalNoelControlButton,
  PortalNoelFooterSnowOverlay,
  PortalNoelLogoBadge,
} from "./portal-noel-decor";
import {
  PORTAL_DATA_DELETION_PATH,
  PORTAL_PRIVACY_PATH,
} from "@/lib/portal/legal-policy";
import { QuickApplyModal } from "./quick-apply-modal";
import type {
  SpatialHoverNode,
  SpatialSceneHandle,
  SpatialSceneProps,
  TileConfig,
} from "./spatial-scene";

export type PortalPagination = {
  page: number;
  page_size: number;
  total_count: number;
  total_pages: number;
};

export type PortalFacets = {
  total_published_count: number;
  provinces: Array<{
    province_code: string;
    display_name: string;
    job_count: number;
  }>;
  industrial_parks: Array<{
    industrial_park_code: string;
    province_code: string;
    display_name: string;
    job_count: number;
  }>;
  labor_types: Array<{
    labor_type_key: string;
    display_name: string;
    job_count: number;
  }>;
};

export type SpatialExplorerProps = {
  jobs: PublicJob[];
  pagination: PortalPagination;
  facets: PortalFacets;
  mapSummary: SpatialMapSummary;
  initialFilters: JobsQuery;
  tileConfig: TileConfig;
  loginEnabled?: boolean;
  workerLoginEnabled?: boolean;
  attendanceEnabled?: boolean;
  worker?: PublicWorkerMenuUser | null;
  partner?: PublicPortalMenuPartner | null;
  workerApplicant?: SafeWorkerApplicant | null;
  workerReferralContext?: WorkerReferralShareContext | null;
  initialRefCode?: string | null;
  portalBranding?: PublicPortalBranding;
};

const COMPASS_DIRS = ["B", "ĐB", "Đ", "ĐN", "N", "TN", "T", "TB"] as const;
const ORBIT_SIDES = [
  { key: "south", label: "Góc nhìn 1 · Nam" },
  { key: "east", label: "Góc nhìn 2 · Đông" },
  { key: "north", label: "Góc nhìn 3 · Bắc" },
  { key: "west", label: "Góc nhìn 4 · Tây" },
] as const;

const SHIFT_FILTER_CHIPS = [
  { key: "ALL", label: "Tất cả" },
  { key: "TWO_SHIFTS", label: "2 ca (Ngày/Đêm)" },
  { key: "DAY_ONLY", label: "Chuyên ngày" },
  { key: "THREE_SHIFTS", label: "3 ca" },
] as const;

type FilterState = {
  q: string;
  province_code: string;
  industrial_park_code: string;
  labor_type_key: string;
  shift_pattern: string;
  salary_advance_available: boolean;
  sort: "updated_desc" | "published_desc";
  page: number;
  page_size: number;
};

function filtersToSearchParams(f: FilterState): URLSearchParams {
  const params = new URLSearchParams();
  const qTrim = f.q.trim();
  if (qTrim) params.set("q", qTrim);
  if (f.province_code && f.province_code !== "ALL") {
    params.set("province_code", f.province_code);
  }
  if (f.industrial_park_code) {
    params.set("industrial_park_code", f.industrial_park_code);
  }
  if (f.labor_type_key && f.labor_type_key !== "ALL") {
    params.set("labor_type_key", f.labor_type_key);
  }
  if (f.shift_pattern && f.shift_pattern !== "ALL") {
    params.set("shift_pattern", f.shift_pattern);
  }
  if (f.salary_advance_available) {
    params.set("salary_advance_available", "true");
  }
  if (f.sort !== "updated_desc") {
    params.set("sort", f.sort);
  }
  if (f.page > 1) {
    params.set("page", String(f.page));
  }
  if (f.page_size !== 12) {
    params.set("page_size", String(f.page_size));
  }
  return params;
}

function formatFdiOrigin(origin: string | null | undefined): string {
  if (!origin || !origin.trim()) return "Doanh nghiệp FDI / Nội địa";
  const trimmed = origin.trim();
  if (trimmed.toLowerCase().startsWith("fdi")) return trimmed;
  return `FDI ${trimmed}`;
}

function formatPlotBadge(plotIndex: number): string {
  const idx = Number.isFinite(plotIndex) ? plotIndex + 1 : 1;
  return `Lô #${String(idx).padStart(2, "0")}`;
}

function JobListCard({
  job,
  showLocationTags,
  companyKey,
  onHover,
  onQuickPreview,
  onQuickApply,
  openPreviewOnBodyClick = false,
  className = "",
}: {
  job: PublicJob;
  showLocationTags: boolean;
  companyKey?: string;
  onHover?: (node: SpatialHoverNode) => void;
  onQuickPreview: (job: PublicJob) => void;
  onQuickApply: (job: PublicJob) => void;
  openPreviewOnBodyClick?: boolean;
  className?: string;
}) {
  const gen = job.general;
  const loc = job.location;
  const cand = job.candidate;
  const comp = job.compensation;

  const salaryLabel = formatRecruitmentPostIncomeRange(
    comp.average_income_min_vnd,
    comp.average_income_max_vnd,
  );
  const shiftLabel =
    SHIFT_PATTERN_LABELS[gen.shift_pattern] || gen.shift_pattern || "Hai ca";
  const envLabel =
    gen.environment_types.length > 0
      ? gen.environment_types
          .map((e) => ENVIRONMENT_TYPE_LABELS[e] || e)
          .join(" · ")
      : "Nhà máy tiêu chuẩn";
  const ageLabel =
    cand.age_min || cand.age_max
      ? `${cand.age_min ?? 18}–${cand.age_max ?? 45} tuổi`
      : "18–45 tuổi";
  const contactPhone = job.contact_phone?.trim() ?? "";
  const contactTelHref = toSafeTelHref(contactPhone);

  return (
    <article
      className={`hud-list-card job-list-card ${className}`}
      data-job-id={job.brief_id}
      onMouseEnter={() => {
        if (onHover && companyKey) {
          onHover({ type: "company", key: companyKey });
        }
      }}
      onMouseLeave={() => onHover?.(null)}
    >
      <div className="card-tag-group job-card-tags">
        {showLocationTags && (
          <span className="tag-pill tag-province">
            {loc.industrial_park_name}
          </span>
        )}
        {gen.labor_types.map((lt) => (
          <span key={lt.labor_type_key} className="tag-pill">
            {lt.display_name ||
              LABOR_TYPE_LABELS[lt.labor_type_key] ||
              lt.labor_type_key}
          </span>
        ))}
        <span className="tag-pill">{envLabel}</span>
        {comp.salary_advance_available && (
          <span className="tag-pill tag-advance">⚡ Có ứng lương</span>
        )}
      </div>

      {openPreviewOnBodyClick ? (
        <button
          type="button"
          data-job={job.public_slug}
          className="job-card-body job-card-body-btn"
          onClick={() => onQuickPreview(job)}
        >
          <h3 className="card-main-title">{gen.customer_name}</h3>
          <p className="card-sub-desc">
            {gen.job_description || gen.manufacturing_industry || ""}
          </p>
        </button>
      ) : (
        <Link
          href={`/viec-lam/${job.public_slug}`}
          prefetch={false}
          data-job={job.public_slug}
          className="job-card-body"
        >
          <h3 className="card-main-title">{gen.customer_name}</h3>
          <p className="card-sub-desc">
            {gen.job_description || gen.manufacturing_industry || ""}
          </p>
        </Link>
      )}

      <div className="job-card-salary-row">
        <span className="job-card-salary-label">Thu nhập TB</span>
        <span className="card-salary-badge">{salaryLabel}</span>
      </div>

      <div className="card-metrics job-card-metrics-row">
        <span>🕒 {shiftLabel}</span>
        <span>
          👤 {cand.gender_label || "Nam/Nữ"} ({ageLabel})
        </span>
        {gen.expected_headcount != null && (
          <span>🎯 {gen.expected_headcount} người</span>
        )}
      </div>

      {contactPhone && (
        <div className="job-card-contact-row" data-testid="job-card-contact">
          {contactTelHref ? (
            <a
              href={contactTelHref}
              className="job-card-contact-phone"
              onClick={(e) => e.stopPropagation()}
            >
              📞 {contactPhone}
            </a>
          ) : (
            <span className="job-card-contact-phone">📞 {contactPhone}</span>
          )}
          <span className="job-card-contact-label">
            {formatPublicJobContactLabel(job.contact_name, job.contact_role)}
          </span>
        </div>
      )}

      <div className="card-bottom-row job-card-footer">
        <div className="card-actions-primary">
          <button
            type="button"
            className="card-apply-btn"
            onClick={() => onQuickApply(job)}
          >
            Ứng tuyển
          </button>
          <button
            type="button"
            className="card-quick-btn"
            onClick={() => onQuickPreview(job)}
          >
            Xem nhanh
          </button>
        </div>
        <Link
          href={`/viec-lam/${job.public_slug}`}
          prefetch={false}
          className="card-action-hint"
        >
          Bảng lương &amp; Hồ sơ ›
        </Link>
      </div>
    </article>
  );
}

export function SpatialExplorer({
  jobs: initialJobs,
  pagination: initialPagination,
  facets: initialFacets,
  mapSummary: initialMapSummary,
  initialFilters,
  tileConfig,
  loginEnabled,
  workerLoginEnabled = false,
  attendanceEnabled = false,
  worker = null,
  partner = null,
  workerApplicant = null,
  workerReferralContext = null,
  initialRefCode = null,
  portalBranding = DEFAULT_PORTAL_BRANDING,
}: SpatialExplorerProps) {
  const { themeId, setTheme } = useTheme();

  useEffect(() => {
    if (initialRefCode) {
      persistReferralCode(initialRefCode);
      return;
    }
    if (typeof window !== "undefined") {
      captureReferralCodeFromSearch(window.location.search);
    }
  }, [initialRefCode]);
  const [Scene, setScene] = useState<ComponentType<SpatialSceneProps> | null>(
    null,
  );
  const [wide, setWide] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  const [jobs, setJobs] = useState<PublicJob[]>(initialJobs);
  const [pagination, setPagination] =
    useState<PortalPagination>(initialPagination);
  const [facets, setFacets] = useState<PortalFacets>(initialFacets);
  const [mapSummary, setMapSummary] =
    useState<SpatialMapSummary>(initialMapSummary);
  const [kcnDetailJobs, setKcnDetailJobs] = useState<
    Record<string, PublicJob[]>
  >({});
  const [isKcnDetailLoading, setIsKcnDetailLoading] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [filters, setFilters] = useState<FilterState>(() => ({
    q: initialFilters.q ?? "",
    province_code: initialFilters.province_code ?? "ALL",
    industrial_park_code: initialFilters.industrial_park_code ?? "",
    labor_type_key: initialFilters.labor_type_key ?? "ALL",
    shift_pattern: initialFilters.shift_pattern ?? "ALL",
    salary_advance_available:
      initialFilters.salary_advance_available === "true",
    sort: initialFilters.sort,
    page: initialFilters.page,
    page_size: initialFilters.page_size,
  }));
  const [keywordDraft, setKeywordDraft] = useState(initialFilters.q ?? "");

  const [isNight, setIsNight] = useState(false);
  const [isSkinMenuOpen, setIsSkinMenuOpen] = useState(false);
  const [isDrawerCollapsed, setIsDrawerCollapsed] = useState(true);
  const [isFilterAccordionOpen, setIsFilterAccordionOpen] = useState(true);
  const [isMobileFiltersOpen, setIsMobileFiltersOpen] = useState(false);

  const [level, setLevel] = useState<1 | 2 | 3>(1);
  const [selectedKcnCode, setSelectedKcnCode] = useState<string | null>(null);
  const [selectedCompanyKey, setSelectedCompanyKey] = useState<string | null>(
    null,
  );
  const [orbitSide, setOrbitSide] = useState<
    "south" | "east" | "north" | "west"
  >("south");
  const [hoveredNode, setHoveredNode] = useState<SpatialHoverNode>(null);
  const [compassDeg, setCompassDeg] = useState(0);
  const [detailModal, setDetailModal] = useState<{
    job: PublicJob;
    mode: JobDetailModalMode;
  } | null>(null);
  const [quickApplyJob, setQuickApplyJob] = useState<PublicJob | null>(null);
  const openQuickPreview = useCallback((job: PublicJob) => {
    setDetailModal({ job, mode: "quick" });
  }, []);

  const sceneRef = useRef<SpatialSceneHandle | null>(null);
  const skinMenuWrapRef = useRef<HTMLDivElement>(null);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const kcnAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const mq = matchMedia("(min-width: 900px)");
    const update = () => setWide(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!wide || !enabled || !jobs.length || unavailable) return;
    let active = true;
    import("./spatial-scene")
      .then((mod) => {
        if (active) setScene(() => mod.SpatialScene);
      })
      .catch(() => {
        if (active) setUnavailable(true);
      });
    return () => {
      active = false;
    };
  }, [wide, enabled, jobs.length, unavailable]);

  useEffect(() => {
    if (!isSkinMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (
        skinMenuWrapRef.current &&
        !skinMenuWrapRef.current.contains(e.target as Node)
      ) {
        setIsSkinMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsSkinMenuOpen(false);
    };
    document.addEventListener("click", onDocClick);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("click", onDocClick);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isSkinMenuOpen]);

  const mergedSpatialJobs = useMemo(() => {
    const bySlug = new Map<string, PublicJob>();
    for (const j of jobs) bySlug.set(j.public_slug, j);
    for (const group of Object.values(kcnDetailJobs)) {
      for (const j of group) {
        if (!bySlug.has(j.public_slug)) bySlug.set(j.public_slug, j);
      }
    }
    return Array.from(bySlug.values());
  }, [jobs, kcnDetailJobs]);

  const hierarchy: SpatialHierarchy = useMemo(
    () => buildBiSpatialHierarchy(mergedSpatialJobs, mapSummary),
    [mergedSpatialJobs, mapSummary],
  );

  const fetchJobsFromApi = useCallback(
    async (
      nextFilters: FilterState,
      options: { includeMapSummary?: boolean } = {},
    ) => {
      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;

      const params = filtersToSearchParams(nextFilters);
      const qs = params.toString();

      if (typeof window !== "undefined") {
        const base = window.location.pathname === "/" ? "/" : "/viec-lam";
        window.history.replaceState(null, "", qs ? `${base}?${qs}` : base);
      }

      const shouldIncludeSummary = Boolean(wide && options.includeMapSummary);
      const apiParams = new URLSearchParams(params);
      apiParams.set("include_contact", "true");
      if (shouldIncludeSummary) {
        apiParams.set("include_map_summary", "true");
      }
      const apiQs = apiParams.toString();

      setIsLoading(true);
      setLoadError(null);
      try {
        const res = await fetch(
          `/api/public/jobs${apiQs ? `?${apiQs}` : ""}`,
          {
            headers: { Accept: "application/json" },
            cache: "no-store",
            signal: controller.signal,
          },
        );
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const payload = (await res.json()) as {
          data?: {
            items: PublicJob[];
            pagination: PortalPagination;
            facets: PortalFacets;
          };
          map_summary?: SpatialMapSummary;
        };
        if (!payload?.data) {
          throw new Error("Invalid response");
        }
        setJobs(payload.data.items);
        setPagination(payload.data.pagination);
        setFacets(payload.data.facets);
        if (shouldIncludeSummary) {
          kcnAbortRef.current?.abort();
          setKcnDetailJobs({});
          setIsKcnDetailLoading(false);
          if (payload.map_summary) {
            setMapSummary(payload.map_summary);
          }
        }
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setLoadError("Không tải được dữ liệu mới. Vui lòng thử lại.");
        }
      } finally {
        if (fetchAbortRef.current === controller) {
          setIsLoading(false);
        }
      }
    },
    [wide],
  );

  const applyFilterPatch = useCallback(
    (patch: Partial<FilterState>) => {
      const isPageOnly =
        Object.keys(patch).length === 1 && patch.page !== undefined;
      setFilters((prev) => {
        const next: FilterState = {
          ...prev,
          ...patch,
          page: patch.page ?? 1,
        };
        void fetchJobsFromApi(next, { includeMapSummary: !isPageOnly });
        return next;
      });
    },
    [fetchJobsFromApi],
  );

  useEffect(() => {
    if (keywordDraft === filters.q) return;
    const timer = setTimeout(() => {
      applyFilterPatch({ q: keywordDraft });
    }, 240);
    return () => clearTimeout(timer);
  }, [keywordDraft, filters.q, applyFilterPatch]);

  const selectLevel1 = useCallback(
    (provinceCodeOverride?: string) => {
      setLevel(1);
      setSelectedKcnCode(null);
      setSelectedCompanyKey(null);
      if (provinceCodeOverride !== undefined) {
        applyFilterPatch({
          province_code: provinceCodeOverride,
          industrial_park_code: "",
        });
        sceneRef.current?.flyToLevel1(
          provinceCodeOverride === "ALL" ? null : provinceCodeOverride,
        );
      } else {
        const targetProv =
          filters.province_code !== "ALL" ? filters.province_code : null;
        sceneRef.current?.flyToLevel1(targetProv);
      }
    },
    [applyFilterPatch, filters.province_code],
  );

  const fetchKcnDrilldownJobs = useCallback(
    async (kcnCode: string, activeFilters: FilterState) => {
      kcnAbortRef.current?.abort();
      const controller = new AbortController();
      kcnAbortRef.current = controller;
      setIsKcnDetailLoading(true);
      try {
        const buildQs = (pageNum: number) => {
          const p = filtersToSearchParams({
            ...activeFilters,
            industrial_park_code: kcnCode,
            page: pageNum,
            page_size: 50,
          });
          p.set("include_contact", "true");
          return p.toString();
        };
        const firstRes = await fetch(`/api/public/jobs?${buildQs(1)}`, {
          headers: { Accept: "application/json" },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!firstRes.ok) return;
        const firstPayload = (await firstRes.json()) as {
          data?: {
            items: PublicJob[];
            pagination: PortalPagination;
          };
        };
        if (!firstPayload?.data) return;
        const allKcnItems = [...firstPayload.data.items];
        const totalPages = Math.min(
          firstPayload.data.pagination.total_pages,
          5,
        );
        if (totalPages > 1) {
          const rest = await Promise.all(
            Array.from({ length: totalPages - 1 }, (_, i) =>
              fetch(`/api/public/jobs?${buildQs(i + 2)}`, {
                headers: { Accept: "application/json" },
                cache: "no-store",
                signal: controller.signal,
              }).then((r) => (r.ok ? r.json() : null)),
            ),
          );
          for (const r of rest) {
            if (r?.data?.items) allKcnItems.push(...r.data.items);
          }
        }
        setKcnDetailJobs((prev) => ({ ...prev, [kcnCode]: allKcnItems }));
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          // Leave existing jobs intact if drilldown request fails.
        }
      } finally {
        if (kcnAbortRef.current === controller) {
          setIsKcnDetailLoading(false);
        }
      }
    },
    [],
  );

  const selectKcn = useCallback(
    (kcnCode: string) => {
      const kcn = hierarchy.industrial_parks.find(
        (k) => k.industrial_park_code === kcnCode,
      );
      if (!kcn?.location_verified || !enabled) {
        setEnabled(false);
        applyFilterPatch({ industrial_park_code: kcnCode });
        return;
      }

      setLevel(2);
      setSelectedKcnCode(kcnCode);
      setSelectedCompanyKey(null);
      sceneRef.current?.flyToLevel2(kcnCode);

      const loadedCount = mergedSpatialJobs.filter(
        (j) => j.location.industrial_park_code === kcnCode,
      ).length;
      if (loadedCount < kcn.job_count && !kcnDetailJobs[kcnCode]) {
        void fetchKcnDrilldownJobs(kcnCode, filters);
      }
    },
    [
      applyFilterPatch,
      enabled,
      fetchKcnDrilldownJobs,
      filters,
      hierarchy.industrial_parks,
      kcnDetailJobs,
      mergedSpatialJobs,
    ],
  );

  const selectCompany = useCallback(
    (companyKey: string, side: "south" | "east" | "north" | "west" = "south") => {
      if (level === 3 && selectedCompanyKey === companyKey) {
        const compJobs = hierarchy.jobs.filter(
          (j) => j.company_key === companyKey,
        );
        if (compJobs.length === 1) {
          setDetailModal({ job: compJobs[0], mode: "full" });
        } else {
          setIsDrawerCollapsed(false);
          if (typeof document !== "undefined") {
            const listEl = document.getElementById("drawer-list-container");
            if (listEl) listEl.scrollTop = 0;
          }
        }
        return;
      }

      const comp = hierarchy.companies.find((c) => c.company_key === companyKey);
      setLevel(3);
      if (comp) setSelectedKcnCode(comp.industrial_park_code);
      setSelectedCompanyKey(companyKey);
      setOrbitSide(side);
      sceneRef.current?.flyToLevel3(companyKey, side);
    },
    [hierarchy.companies, hierarchy.jobs, level, selectedCompanyKey],
  );

  const orbitView = useCallback(
    (side: "south" | "east" | "north" | "west") => {
      setOrbitSide(side);
      sceneRef.current?.orbitCompanySide(side);
    },
    [],
  );

  const handleHoverNode = useCallback((node: SpatialHoverNode) => {
    setHoveredNode(node);
    sceneRef.current?.highlightNode(node);
  }, []);

  const resetFilters = useCallback(() => {
    setKeywordDraft("");
    const resetState: FilterState = {
      q: "",
      province_code: "ALL",
      industrial_park_code: "",
      labor_type_key: "ALL",
      shift_pattern: "ALL",
      salary_advance_available: false,
      sort: "updated_desc",
      page: 1,
      page_size: filters.page_size,
    };
    setFilters(resetState);
    void fetchJobsFromApi(resetState, { includeMapSummary: true });
    if (level === 1) {
      sceneRef.current?.flyToLevel1(null);
    }
  }, [fetchJobsFromApi, filters.page_size, level]);

  const activeFilterCount =
    (filters.q.trim() ? 1 : 0) +
    (filters.province_code !== "ALL" ? 1 : 0) +
    (filters.industrial_park_code ? 1 : 0) +
    (filters.labor_type_key !== "ALL" ? 1 : 0) +
    (filters.shift_pattern !== "ALL" ? 1 : 0) +
    (filters.salary_advance_available ? 1 : 0);

  const laborChipOptions = useMemo(() => {
    if (facets.labor_types.length > 0) {
      return [
        { key: "ALL", label: "Tất cả" },
        ...facets.labor_types.map((lt) => ({
          key: lt.labor_type_key,
          label: lt.display_name,
        })),
      ];
    }
    return [
      { key: "ALL", label: "Tất cả" },
      { key: "TEMPORARY", label: "Thời vụ" },
      { key: "PERMANENT", label: "Chính thức" },
    ];
  }, [facets.labor_types]);

  const visibleScene =
    wide && enabled && !unavailable && Scene && jobs.length > 0;
  const viewMode = visibleScene ? "3d" : "2d";

  const selectedProvinceObj =
    filters.province_code !== "ALL"
      ? hierarchy.provinces.find(
          (p) => p.province_code === filters.province_code,
        ) ?? null
      : null;

  const selectedKcnObj: SpatialPark | null = selectedKcnCode
    ? hierarchy.industrial_parks.find(
        (k) => k.industrial_park_code === selectedKcnCode,
      ) ?? null
    : null;

  const selectedCompanyObj: SpatialCompany | null = selectedCompanyKey
    ? hierarchy.companies.find((c) => c.company_key === selectedCompanyKey) ??
      null
    : null;

  const matchingCount = pagination.total_count;
  const totalPublished = facets.total_published_count;
  const isFilteredCount =
    matchingCount !== totalPublished && totalPublished > 0;
  const telemetryCountText = isFilteredCount
    ? `${hierarchy.meta.total_active_kcns}/${hierarchy.meta.total_kcns} KCN · ${hierarchy.meta.total_companies} công ty · ${matchingCount}/${totalPublished} tin tuyển`
    : `${hierarchy.meta.total_active_kcns}/${hierarchy.meta.total_kcns} KCN · ${hierarchy.meta.total_companies} công ty · ${matchingCount} tin tuyển`;

  const visibleKcnsInDrawer = useMemo(() => {
    return hierarchy.industrial_parks
      .filter(
        (k) =>
          filters.province_code === "ALL" ||
          k.province_code === filters.province_code,
      )
      .sort((a, b) => (b.job_count || 0) - (a.job_count || 0));
  }, [hierarchy.industrial_parks, filters.province_code]);

  const companiesInSelectedKcn = useMemo(() => {
    if (!selectedKcnCode) return [];
    return hierarchy.companies.filter(
      (c) => c.industrial_park_code === selectedKcnCode,
    );
  }, [hierarchy.companies, selectedKcnCode]);

  const jobsInSelectedCompany = useMemo(() => {
    if (!selectedCompanyKey) return [];
    return hierarchy.jobs.filter((j) => j.company_key === selectedCompanyKey);
  }, [hierarchy.jobs, selectedCompanyKey]);

  const normCompassDeg = ((Math.round(compassDeg) % 360) + 360) % 360;
  const compassDir = COMPASS_DIRS[Math.round(normCompassDeg / 45) % 8];

  const renderFilterControls = (isMobilePanel = false) => (
    <section
      className={isMobilePanel ? "mobile-filter-panel" : "drawer-filter-section"}
      aria-label="Bộ lọc tìm kiếm việc làm"
    >
      <div className="search-input-wrap">
        <span className="search-icon" aria-hidden="true">
          ⌕
        </span>
        <input
          type="search"
          id={isMobilePanel ? "mobile-filter-keyword-input" : "filter-keyword-input"}
          className="search-input"
          value={keywordDraft}
          onChange={(e) => setKeywordDraft(e.target.value)}
          placeholder="Tìm công ty, KCN, mô tả..."
          autoComplete="off"
        />
        {keywordDraft.trim() !== "" && (
          <button
            type="button"
            id={isMobilePanel ? undefined : "clear-keyword-btn"}
            className="clear-search-btn"
            title="Xóa từ khóa"
            onClick={() => {
              setKeywordDraft("");
              applyFilterPatch({ q: "" });
            }}
          >
            ✕
          </button>
        )}
      </div>

      <div className="filter-bar-row">
        <select
          id={isMobilePanel ? "mobile-filter-province-select" : "filter-province-select"}
          className="filter-select"
          aria-label="Chọn Tỉnh / Thành phố"
          value={filters.province_code}
          onChange={(e) => {
            selectLevel1(e.target.value || "ALL");
          }}
        >
          <option value="ALL">
            Tất cả Tỉnh / Thành phố ({facets.provinces.length || hierarchy.provinces.length} tỉnh)
          </option>
          {(facets.provinces.length > 0
            ? facets.provinces.map((p) => ({
                code: p.province_code,
                label: `${p.display_name} (${p.job_count} việc làm)`,
              }))
            : hierarchy.provinces.map((p) => ({
                code: p.province_code,
                label: `${p.province_name} (${p.kcn_count} KCN · ${p.job_count} việc làm)`,
              }))
          ).map((opt) => (
            <option key={opt.code} value={opt.code}>
              {opt.label}
            </option>
          ))}
        </select>

        {!isMobilePanel && (
          <button
            type="button"
            id="toggle-filter-accordion-btn"
            className="filter-accordion-btn"
            aria-expanded={isFilterAccordionOpen}
            aria-controls="filter-accordion-body"
            onClick={() => setIsFilterAccordionOpen((v) => !v)}
          >
            <span>Bộ lọc</span>
            {activeFilterCount > 0 && (
              <span id="active-filter-count" className="filter-count-badge">
                {activeFilterCount}
              </span>
            )}
            <span className="accordion-arrow">
              {isFilterAccordionOpen ? "▾" : "▸"}
            </span>
          </button>
        )}
      </div>

      {(isMobilePanel || isFilterAccordionOpen) && (
        <div
          id={isMobilePanel ? undefined : "filter-accordion-body"}
          className="filter-accordion-body"
        >
          <div className="filter-chip-group">
            <span className="filter-group-label">Loại hình:</span>
            <div
              className="chip-row"
              id={isMobilePanel ? undefined : "filter-labor-chips"}
              role="group"
              aria-label="Lọc theo loại hình lao động"
            >
              {laborChipOptions.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  className={`filter-chip ${filters.labor_type_key === chip.key ? "is-selected" : ""}`}
                  onClick={() => applyFilterPatch({ labor_type_key: chip.key })}
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </div>

          <div className="filter-chip-group">
            <span className="filter-group-label">Ca làm:</span>
            <div
              className="chip-row"
              id={isMobilePanel ? undefined : "filter-shift-chips"}
              role="group"
              aria-label="Lọc theo ca làm việc"
            >
              {SHIFT_FILTER_CHIPS.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  className={`filter-chip ${filters.shift_pattern === chip.key ? "is-selected" : ""}`}
                  onClick={() => applyFilterPatch({ shift_pattern: chip.key })}
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </div>

          <div className="filter-toggles-row">
            <label className="advance-toggle-label">
              <input
                type="checkbox"
                id={isMobilePanel ? undefined : "filter-advance-checkbox"}
                className="advance-checkbox"
                checked={filters.salary_advance_available}
                onChange={(e) =>
                  applyFilterPatch({
                    salary_advance_available: Boolean(e.target.checked),
                  })
                }
              />
              <span className="advance-toggle-text">Có ứng lương</span>
            </label>

            {activeFilterCount > 0 && (
              <button
                type="button"
                id={isMobilePanel ? undefined : "reset-filters-btn"}
                className="reset-filters-btn"
                onClick={resetFilters}
              >
                Xóa bộ lọc
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );

  return (
    <div
      className="spatial-shell"
      data-level={String(level)}
      data-view-mode={viewMode}
      data-lighting={isNight ? "night" : "day"}
      data-skin={themeId}
      data-map-style="street"
    >
      {/* 1. DESKTOP 3D VIEWPORT + FLOATING ANCHORS (strictly gated on wide && enabled && !unavailable) */}
      {wide && Scene && enabled && !unavailable && jobs.length > 0 && (
        <Scene
          hierarchy={hierarchy}
          themeId={themeId}
          isNight={isNight}
          is2D={viewMode === "2d"}
          level={level}
          selectedKcnCode={selectedKcnCode}
          selectedCompanyKey={selectedCompanyKey}
          selectedProvinceCode={filters.province_code}
          isDrawerCollapsed={isDrawerCollapsed}
          hoveredNode={hoveredNode}
          tileConfig={tileConfig}
          sceneRef={sceneRef}
          onSelectKcn={selectKcn}
          onSelectCompany={(key) => selectCompany(key, "south")}
          onOpenJobDetail={(job) => setDetailModal({ job, mode: "full" })}
          onHoverNode={handleHoverNode}
          onCompassUpdate={setCompassDeg}
          onFailure={() => setUnavailable(true)}
        />
      )}

      {/* 2. TOP FLOATING NAVIGATION PILL BAR (#spatial-topbar) */}
      <header id="spatial-topbar" className="spatial-topbar" role="banner">
        <div className="topbar-left">
          <button
            type="button"
            id="brand-home-btn"
            className="brand-identity"
            title="Về toàn cảnh Miền Bắc"
            onClick={() => selectLevel1("ALL")}
          >
            <PortalNoelLogoBadge
              isCustomLogo={portalBranding.logoUrl !== DEFAULT_PORTAL_LOGO_SRC}
            >
              <PortalBrandLogo
                src={portalBranding.logoUrl}
                alt={portalBranding.brandName}
                className="brand-portal-logo"
              />
            </PortalNoelLogoBadge>
            <span className="brand-text-wrap">
              <span className="brand-title">{portalBranding.brandName}</span>
              <span className="brand-subtitle">{portalBranding.slogan}</span>
            </span>
          </button>

          <div className="topbar-divider" aria-hidden="true" />

          {wide && (
            <nav
              id="spatial-breadcrumb"
              className="spatial-breadcrumb"
              aria-label="Điều hướng không gian 3D"
            >
              <button
                type="button"
                id="bc-level1-btn"
                className={`bc-pill ${level === 1 ? "bc-active" : ""}`}
                onClick={() => selectLevel1()}
              >
                <span id="bc-level1-label" className="bc-label">
                  {selectedProvinceObj
                    ? `Tỉnh ${selectedProvinceObj.province_name}`
                    : "Toàn miền Bắc"}
                </span>
              </button>

              {level >= 2 && selectedKcnObj && (
                <>
                  <span id="bc-sep-2" className="bc-sep" aria-hidden="true">
                    ›
                  </span>
                  <button
                    type="button"
                    id="bc-level2-btn"
                    className={`bc-pill ${level === 2 ? "bc-active" : ""}`}
                    onClick={() => selectKcn(selectedKcnObj.industrial_park_code)}
                  >
                    <span id="bc-level2-label" className="bc-label">
                      {selectedKcnObj.industrial_park_name}
                    </span>
                  </button>
                </>
              )}

              {level === 3 && selectedCompanyObj && (
                <>
                  <span id="bc-sep-3" className="bc-sep" aria-hidden="true">
                    ›
                  </span>
                  <button
                    type="button"
                    id="bc-level3-btn"
                    className="bc-pill bc-active"
                    onClick={() =>
                      selectCompany(selectedCompanyObj.company_key, orbitSide)
                    }
                  >
                    <span id="bc-level3-label" className="bc-label">
                      {selectedCompanyObj.customer_name}
                    </span>
                  </button>
                </>
              )}
            </nav>
          )}
        </div>

        <div className="topbar-controls">
          <nav className="topbar-nav-links" aria-label="Thông tin cổng tuyển dụng">
            <Link prefetch={false} href="/gioi-thieu" className="topbar-nav-link">
              Giới thiệu
            </Link>
            <Link prefetch={false} href="/lien-he" className="topbar-nav-link">
              Liên hệ
            </Link>
          </nav>
          <PublicWorkerMenu
            worker={worker}
            partner={partner}
            loginEnabled={loginEnabled ?? workerLoginEnabled}
            workerLoginEnabled={workerLoginEnabled}
            attendanceEnabled={attendanceEnabled}
            showWorkMenu
          />

          {/* BI 6-Skin Single-Dot Picker */}
          <div className="skin-picker-wrap" ref={skinMenuWrapRef}>
            <button
              type="button"
              id="skin-picker-btn"
              className="skin-picker-btn"
              aria-haspopup="listbox"
              aria-expanded={isSkinMenuOpen}
              aria-controls="skin-picker-menu"
              aria-label="Chọn giao diện màu (Skin)"
              title="Chọn giao diện màu (Skin)"
              onClick={(e) => {
                e.stopPropagation();
                setIsSkinMenuOpen((v) => !v);
              }}
            >
              <span
                id="skin-btn-dot"
                className="skin-trigger-dot"
                style={{ backgroundColor: "var(--hud-primary)" }}
                aria-hidden="true"
              />
            </button>

            <div
              id="skin-picker-menu"
              className="skin-picker-menu"
              role="listbox"
              aria-label="Chọn giao diện màu sắc BI"
              hidden={!isSkinMenuOpen}
            >
              {THEMES.map((t) => {
                const isAct = themeId === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    className={`skin-option-row ${isAct ? "is-active" : ""}`}
                    role="option"
                    aria-selected={isAct}
                    data-skin-id={t.id}
                    onClick={() => {
                      setTheme(t.id);
                      setIsSkinMenuOpen(false);
                    }}
                  >
                    <span className="skin-swatch-dots" aria-hidden="true">
                      <span
                        className="skin-dot"
                        style={{ backgroundColor: t.light.primary }}
                      />
                      <span
                        className="skin-dot"
                        style={{ backgroundColor: t.light.secondary }}
                      />
                      <span
                        className="skin-dot"
                        style={{ backgroundColor: t.light.accent }}
                      />
                    </span>
                    <span className="skin-option-name">{t.name}</span>
                    {isAct && (
                      <span className="skin-option-check" aria-hidden="true">
                        ✓
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Day / Night Lighting Toggle (Icon-only) */}
          <button
            type="button"
            id="lighting-toggle-btn"
            className="action-pill lighting-pill"
            aria-pressed={isNight}
            aria-label={isNight ? "Chuyển sang chế độ Ban ngày" : "Chuyển sang chế độ Ban đêm"}
            title={isNight ? "Ban đêm — nhấn để chuyển Ban ngày" : "Ban ngày — nhấn để chuyển Ban đêm"}
            onClick={() => setIsNight((v) => !v)}
          >
            <span aria-hidden="true">{isNight ? "🌙" : "☀️"}</span>
          </button>

          {/* Noel Effects Control Popover Trigger (Hat + Falling Snow + Snow Caps) */}
          <PortalNoelControlButton variant="spatial" />

          {/* 3D <-> 2D Switcher (Desktop only; mobile omits 3D toggles) */}
          {wide && !unavailable && jobs.length > 0 && (
            <div
              className="control-group view-mode-switcher"
              role="group"
              aria-label="Chuyển đổi giao diện 3D / 2D"
            >
              <button
                type="button"
                id="view-3d-btn"
                className={`mode-pill ${enabled ? "is-active" : ""}`}
                title="Mở bản đồ 3D"
                aria-label="Mở bản đồ 3D"
                onClick={() => setEnabled(true)}
              >
                <span aria-hidden="true">🧊</span>
                <span>3D</span>
              </button>
              <button
                type="button"
                id="view-2d-btn"
                className={`mode-pill ${!enabled ? "is-active" : ""}`}
                title="Danh sách 2D"
                aria-label="Danh sách 2D"
                onClick={() => setEnabled(false)}
              >
                <span aria-hidden="true">📋</span>
                <span>2D</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* 3. COLLAPSIBLE LEFT GLASSMORPHIC DRAWER (Desktop >= 900px) */}
      {wide && (
        <aside
          id="spatial-left-drawer"
          className={`spatial-left-drawer ${isDrawerCollapsed ? "is-collapsed" : ""}`}
          aria-label="Bảng tìm kiếm và danh sách KCN / Công ty / Việc làm"
        >
          <button
            type="button"
            id="drawer-collapse-btn"
            className="drawer-collapse-btn"
            aria-expanded={!isDrawerCollapsed}
            aria-controls="drawer-inner-wrap"
            title="Thu gọn / Mở rộng bảng điều khiển"
            onClick={() => setIsDrawerCollapsed((v) => !v)}
          >
            <span className="drawer-collapse-chevron">&lt;</span>
          </button>

          <div id="drawer-inner-wrap" className="drawer-inner-wrap">
            <div className="drawer-telemetry-bar">
              <div className="telemetry-source">
                <span className="telemetry-badge" id="telemetry-mode-badge">
                  TRỰC TUYẾN
                </span>
                <span className="telemetry-meta" id="telemetry-stats-text">
                  {isLoading ? "Đang đồng bộ dữ liệu..." : telemetryCountText}
                </span>
              </div>
              <button
                type="button"
                id="refresh-feed-btn"
                className="telemetry-refresh-btn"
                title="Làm mới dữ liệu tuyển dụng"
                onClick={() =>
                  void fetchJobsFromApi(filters, { includeMapSummary: true })
                }
              >
                ↻ Làm mới
              </button>
            </div>

            {renderFilterControls(false)}

            <div id="drawer-context-header" className="drawer-context-header">
              {level === 1 && (
                <>
                  <div className="context-title-row">
                    <h1 className="context-title">
                      {selectedProvinceObj
                        ? `Khu công nghiệp tại ${selectedProvinceObj.province_name}`
                        : `${visibleKcnsInDrawer.length} Khu công nghiệp Miền Bắc`}
                    </h1>
                    <span className="context-count-pill">
                      {visibleKcnsInDrawer.filter((k) => k.job_count > 0).length}
                      /{visibleKcnsInDrawer.length} KCN đang tuyển
                    </span>
                  </div>
                  <p className="context-subtitle">
                    Tọa độ GPS thực tế · Rê chuột để chiếu sáng KCN 3D · Nhấn vào
                    KCN để xem sơ đồ nhà máy
                  </p>
                </>
              )}

              {level === 2 && selectedKcnObj && (
                <>
                  <button
                    type="button"
                    className="context-back-btn"
                    onClick={() => selectLevel1()}
                  >
                    ← Về Toàn miền Bắc
                  </button>
                  <div className="context-title-row">
                    <h2 className="context-title">
                      {selectedKcnObj.industrial_park_name}
                    </h2>
                    <span className="context-count-pill">
                      {companiesInSelectedKcn.length} nhà máy ·{" "}
                      {selectedKcnObj.job_count} việc làm
                    </span>
                  </div>
                  <p className="context-subtitle">
                    Tỉnh {selectedKcnObj.province_name} · Thu nhập:{" "}
                    {selectedKcnObj.income_range_display}
                  </p>
                  {selectedKcnObj.location_verified &&
                    selectedKcnObj.gpsDisplay &&
                    selectedKcnObj.googleMapsUrl && (
                      <div className="gps-coord-row">
                        <span className="gps-coord-badge">
                          📍 Tâm KCN: {selectedKcnObj.gpsDisplay}
                        </span>
                        <a
                          className="gps-map-link"
                          href={selectedKcnObj.googleMapsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          🗺️ Mở Google Maps ↗
                        </a>
                      </div>
                    )}
                </>
              )}

              {level === 3 && selectedCompanyObj && (
                <>
                  <button
                    type="button"
                    className="context-back-btn"
                    onClick={() =>
                      selectKcn(selectedCompanyObj.industrial_park_code)
                    }
                  >
                    ← Về {selectedCompanyObj.industrial_park_name}
                  </button>
                  <div className="context-title-row">
                    <h2 className="context-title">
                      {selectedCompanyObj.customer_name}
                    </h2>
                    <span className="context-count-pill">
                      {formatPlotBadge(selectedCompanyObj.plotIndex)}
                    </span>
                  </div>
                  <p className="context-subtitle">
                    {selectedCompanyObj.industrial_park_name} · Tỉnh{" "}
                    {selectedCompanyObj.province_name}
                  </p>
                  <div className="company-meta-pills">
                    <span className="meta-pill is-emerald">
                      💰 {selectedCompanyObj.income_range_display}
                    </span>
                    <span className="meta-pill">
                      🌐 {formatFdiOrigin(selectedCompanyObj.investment_origin)}
                    </span>
                    <span className="meta-pill">
                      ⚙️ {selectedCompanyObj.manufacturing_industry}
                    </span>
                  </div>
                </>
              )}

              {((level === 2 && !selectedKcnObj) ||
                (level === 3 && !selectedCompanyObj)) && (
                <>
                  <button
                    type="button"
                    className="context-back-btn"
                    onClick={() => selectLevel1()}
                  >
                    ← Về Toàn miền Bắc
                  </button>
                  <div className="context-title-row">
                    <h2 className="context-title">
                      Không có dữ liệu khớp bộ lọc
                    </h2>
                  </div>
                  <p className="context-subtitle">
                    Khu vực hoặc công ty đang chọn hiện không còn tin khớp bộ
                    lọc. Hãy xóa bộ lọc hoặc quay lại Toàn miền Bắc.
                  </p>
                </>
              )}
            </div>

            <div
              id="drawer-list-container"
              className="drawer-list-container"
              role="region"
              aria-live="polite"
            >
              {loadError && (
                <div className="empty-state-box">
                  <div className="empty-state-title">{loadError}</div>
                </div>
              )}

              {level === 1 && (
                <>
                  <div className="list-section-heading">
                    <span>
                      DANH SÁCH KHU CÔNG NGHIỆP ({visibleKcnsInDrawer.length})
                    </span>
                    <span>Thu nhập tối đa</span>
                  </div>
                  {visibleKcnsInDrawer.map((kcn) => {
                    const isEmpty = !kcn.job_count || kcn.job_count === 0;
                    const isUnverified = !kcn.location_verified;
                    const isHighlighted =
                      !isUnverified &&
                      hoveredNode?.type === "kcn" &&
                      hoveredNode.key === kcn.industrial_park_code;
                    return (
                      <article
                        key={kcn.industrial_park_code}
                        className={`hud-list-card kcn-list-card ${isEmpty ? "is-muted-card" : ""} ${isHighlighted ? "is-highlighted" : ""}`}
                        data-node-type="kcn"
                        data-node-key={kcn.industrial_park_code}
                        tabIndex={0}
                        role="button"
                        onMouseEnter={
                          isUnverified
                            ? undefined
                            : () =>
                                handleHoverNode({
                                  type: "kcn",
                                  key: kcn.industrial_park_code,
                                })
                        }
                        onMouseLeave={
                          isUnverified ? undefined : () => handleHoverNode(null)
                        }
                        onClick={() => selectKcn(kcn.industrial_park_code)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            selectKcn(kcn.industrial_park_code);
                          }
                        }}
                      >
                        <div className="card-top-row">
                          <div className="card-tag-group">
                            <span className="tag-pill tag-province">
                              {kcn.province_name}
                            </span>
                            <span className="tag-pill">
                              {kcn.industrial_park_code}
                            </span>
                            {isUnverified && kcn.job_count > 0 && (
                              <span className="tag-pill tag-advance">
                                Chưa xác minh tọa độ bản đồ
                              </span>
                            )}
                          </div>
                          <span className="card-salary-badge">
                            {kcn.max_income_vnd
                              ? `Tới ${formatVnd(kcn.max_income_vnd)}`
                              : "Chưa có tin"}
                          </span>
                        </div>
                        <h3 className="card-main-title">
                          {kcn.industrial_park_name}
                        </h3>
                        {kcn.location_verified &&
                          kcn.gpsDisplay &&
                          kcn.googleMapsUrl && (
                            <div className="gps-coord-row">
                              <span className="gps-coord-badge">
                                📍 GPS: {kcn.gpsDisplay}
                              </span>
                              <a
                                className="gps-map-link"
                                href={kcn.googleMapsUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                              >
                                📍 Mở Google Maps ↗
                              </a>
                            </div>
                          )}
                        <div className="card-bottom-row">
                          <div className="card-metrics">
                            <span>🏭 {kcn.company_count} nhà máy</span>
                            <span>📋 {kcn.job_count} tin tuyển</span>
                            {kcn.total_headcount > 0 && (
                              <span>
                                👥{" "}
                                {kcn.total_headcount.toLocaleString("vi-VN")}{" "}
                                chỉ tiêu
                              </span>
                            )}
                          </div>
                          <span className="card-action-hint">
                            {isUnverified
                              ? "Xem trong danh sách 2D ›"
                              : "Bay vào KCN ›"}
                          </span>
                        </div>
                      </article>
                    );
                  })}

                  {jobs.length > 0 ? (
                    <>
                      <div className="list-section-heading">
                        <span>
                          VIỆC LÀM PHÙ HỢP ({pagination.total_count})
                        </span>
                        <span>Chi tiết tin</span>
                      </div>
                      {jobs.map((job) => {
                        const spatialMeta = hierarchy.jobs.find(
                          (item) => item.public_slug === job.public_slug,
                        );
                        return (
                          <JobListCard
                            key={job.public_slug}
                            job={job}
                            showLocationTags
                            companyKey={
                              spatialMeta?.location_verified
                                ? spatialMeta.company_key
                                : undefined
                            }
                            onHover={handleHoverNode}
                            onQuickPreview={openQuickPreview}
                            onQuickApply={setQuickApplyJob}
                          />
                        );
                      })}
                      {pagination.total_pages > 1 && (
                        <nav
                          className="fast-2d-pagination"
                          aria-label="Phân trang danh sách việc làm"
                        >
                          <button
                            type="button"
                            className="pagination-btn"
                            disabled={pagination.page <= 1}
                            onClick={() =>
                              applyFilterPatch({
                                page: Math.max(1, pagination.page - 1),
                              })
                            }
                          >
                            ← Trang trước
                          </button>
                          <span className="pagination-status">
                            Trang {pagination.page} / {pagination.total_pages}
                          </span>
                          <button
                            type="button"
                            className="pagination-btn"
                            disabled={pagination.page >= pagination.total_pages}
                            onClick={() =>
                              applyFilterPatch({
                                page: Math.min(
                                  pagination.total_pages,
                                  pagination.page + 1,
                                ),
                              })
                            }
                          >
                            Trang sau →
                          </button>
                        </nav>
                      )}
                    </>
                  ) : (
                    <div className="empty-state-box">
                      <div className="empty-state-title">
                        Không có tin tuyển dụng khớp bộ lọc
                      </div>
                      <p>
                        Hãy thử xóa từ khóa hoặc chuyển đổi bộ lọc Tỉnh / Loại
                        hình lao động.
                      </p>
                    </div>
                  )}
                </>
              )}

              {level === 2 &&
                (companiesInSelectedKcn.length > 0 ? (
                  <>
                    <div className="list-section-heading">
                      <span>
                        LÔ NHÀ MÁY / CÔNG TY TRONG KCN (
                        {companiesInSelectedKcn.length})
                      </span>
                      <span>Thu nhập</span>
                    </div>
                    {companiesInSelectedKcn.map((comp) => {
                      const isHighlighted =
                        hoveredNode?.type === "company" &&
                        hoveredNode.key === comp.company_key;
                      return (
                        <article
                          key={comp.company_key}
                          className={`hud-list-card company-list-card ${isHighlighted ? "is-highlighted" : ""}`}
                          data-node-type="company"
                          data-node-key={comp.company_key}
                          tabIndex={0}
                          role="button"
                          onMouseEnter={() =>
                            handleHoverNode({
                              type: "company",
                              key: comp.company_key,
                            })
                          }
                          onMouseLeave={() => handleHoverNode(null)}
                          onClick={() => selectCompany(comp.company_key, "south")}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              selectCompany(comp.company_key, "south");
                            }
                          }}
                        >
                          <div className="card-top-row">
                            <div className="card-tag-group">
                              <span className="tag-pill tag-plot">
                                {formatPlotBadge(comp.plotIndex)}
                              </span>
                              <span className="tag-pill tag-province">
                                {formatFdiOrigin(comp.investment_origin)}
                              </span>
                              <span className="tag-pill">
                                {ENVIRONMENT_TYPE_LABELS[
                                  comp.primary_environment_type
                                ] || "Nhà máy sản xuất"}
                              </span>
                            </div>
                            <span className="card-salary-badge">
                              {comp.income_range_display}
                            </span>
                          </div>
                          <h3 className="card-main-title">
                            {comp.customer_name}
                          </h3>
                          <p className="card-sub-desc">
                            Ngành nghề: {comp.manufacturing_industry}
                          </p>
                          <div className="card-bottom-row">
                            <div className="card-metrics">
                              <span>📋 {comp.job_count} vị trí tuyển</span>
                              {comp.total_expected_headcount > 0 && (
                                <span>
                                  👥{" "}
                                  {comp.total_expected_headcount.toLocaleString(
                                    "vi-VN",
                                  )}{" "}
                                  chỉ tiêu
                                </span>
                              )}
                            </div>
                            <span className="card-action-hint">
                              Vào nhà máy 3D ›
                            </span>
                          </div>
                        </article>
                      );
                    })}
                  </>
                ) : isKcnDetailLoading ? (
                  <div className="empty-state-box">
                    <div className="empty-state-title">
                      Đang tải danh sách nhà máy...
                    </div>
                    <p>Đang đồng bộ tin tuyển dụng thuộc KCN này.</p>
                  </div>
                ) : (
                  <div className="empty-state-box">
                    <div className="empty-state-title">
                      KCN này hiện chưa có nhà máy đăng tuyển
                    </div>
                    <p>
                      Nhấn &quot;Về Toàn miền Bắc&quot; hoặc chọn KCN khác ở
                      thanh trượt bên dưới.
                    </p>
                  </div>
                ))}

              {level === 3 &&
                (jobsInSelectedCompany.length > 0 ? (
                  <>
                    <div className="list-section-heading">
                      <span>
                        TIN TUYỂN DỤNG CỦA NHÀ MÁY ({jobsInSelectedCompany.length})
                      </span>
                      <span>Hồ sơ &amp; bảng lương</span>
                    </div>
                    {jobsInSelectedCompany.map((job) => (
                      <JobListCard
                        key={job.public_slug}
                        job={job}
                        showLocationTags={false}
                        companyKey={job.company_key}
                        openPreviewOnBodyClick
                        onHover={handleHoverNode}
                        onQuickPreview={openQuickPreview}
                        onQuickApply={setQuickApplyJob}
                      />
                    ))}
                  </>
                ) : (
                  <div className="empty-state-box">
                    <div className="empty-state-title">
                      Không có tin tuyển dụng khớp bộ lọc tại nhà máy này
                    </div>
                    <p>
                      Nhấn &quot;Về Toàn miền Bắc&quot; hoặc xóa bộ lọc để xem
                      tất cả vị trí đang tuyển.
                    </p>
                  </div>
                ))}

              <nav
                aria-label="Thông tin pháp lý"
                className="spatial-legal-footer"
              >
                <Link prefetch={false} href={PORTAL_PRIVACY_PATH}>
                  Chính sách bảo mật
                </Link>
                <span aria-hidden="true">·</span>
                <Link prefetch={false} href={PORTAL_DATA_DELETION_PATH}>
                  Xóa dữ liệu
                </Link>
                <span aria-hidden="true">·</span>
                <Link prefetch={false} href="/lien-he">
                  Liên hệ
                </Link>
              </nav>
            </div>
          </div>
        </aside>
      )}

      {/* 4. FAST 2D LIST VIEW (#fast-2d-view) — Desktop 2D / WebGL Fallback / Default Mobile */}
      {viewMode === "2d" && (
        <main
          id="fast-2d-view"
          className="fast-2d-view"
          aria-label="Danh sách việc làm 2D tốc độ cao"
        >
          <div className="fast-2d-container">
            {wide && unavailable && (
              <p role="status" className="fast-2d-fallback-banner">
                Bản đồ 3D chưa khả dụng trên thiết bị này. Bạn có thể xem toàn
                bộ tin tuyển dụng trong danh sách 2D bên dưới.
              </p>
            )}

            <div id="fast-2d-header" className="fast-2d-header">
              <div>
                <h1 className="context-title">
                  Danh sách việc làm ({matchingCount}
                  {isFilteredCount ? `/${totalPublished}` : ""} tin tuyển dụng)
                </h1>
                <p className="context-subtitle">
                  {telemetryCountText}
                </p>
                {filters.industrial_park_code && (
                  <div className="card-tag-group" style={{ marginTop: "8px" }}>
                    <button
                      type="button"
                      className="filter-chip is-active"
                      onClick={() =>
                        applyFilterPatch({ industrial_park_code: "" })
                      }
                    >
                      ✕ Bỏ lọc KCN: {filters.industrial_park_code}
                    </button>
                  </div>
                )}
              </div>

              <div className="fast-2d-header-actions">
                {wide ? (
                  <button
                    type="button"
                    id="desktop-toggle-sidebar-btn"
                    className="filter-accordion-btn"
                    aria-expanded={!isDrawerCollapsed}
                    aria-controls="spatial-left-drawer"
                    onClick={() => setIsDrawerCollapsed((v) => !v)}
                  >
                    <span>{isDrawerCollapsed ? "Bộ lọc / Tìm việc" : "Ẩn bộ lọc"}</span>
                    {activeFilterCount > 0 && (
                      <span className="filter-count-badge">
                        {activeFilterCount}
                      </span>
                    )}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="filter-accordion-btn"
                    aria-expanded={isMobileFiltersOpen}
                    onClick={() => setIsMobileFiltersOpen((v) => !v)}
                  >
                    <span>Bộ lọc</span>
                    {activeFilterCount > 0 && (
                      <span className="filter-count-badge">
                        {activeFilterCount}
                      </span>
                    )}
                    <span>{isMobileFiltersOpen ? "▾" : "▸"}</span>
                  </button>
                )}

                <select
                  aria-label="Sắp xếp tin tuyển dụng"
                  className="fast-2d-sort-select"
                  value={filters.sort}
                  onChange={(e) =>
                    applyFilterPatch({
                      sort:
                        e.target.value === "published_desc"
                          ? "published_desc"
                          : "updated_desc",
                    })
                  }
                >
                  <option value="updated_desc">Mới cập nhật</option>
                  <option value="published_desc">Mới đăng</option>
                </select>

                {wide && !unavailable && jobs.length > 0 && (
                  <button
                    type="button"
                    id="return-3d-from-2d-btn"
                    className="modal-action-btn"
                    onClick={() => setEnabled(true)}
                  >
                    🧊 Mở bản đồ 3D
                  </button>
                )}
              </div>
            </div>

            {!wide && isMobileFiltersOpen && renderFilterControls(true)}

            <div id="fast-2d-grid" className="fast-2d-grid">
              {jobs.length === 0 ? (
                <div
                  className="empty-state-box"
                  style={{ gridColumn: "1 / -1" }}
                >
                  <div className="empty-state-title">
                    Không tìm thấy tin tuyển dụng phù hợp
                  </div>
                  <p>Hãy thử điều chỉnh bộ lọc hoặc từ khóa tìm kiếm.</p>
                </div>
              ) : (
                jobs.map((job) => (
                  <JobListCard
                    key={job.public_slug}
                    job={job}
                    showLocationTags
                    className="fast-2d-card"
                    onQuickPreview={openQuickPreview}
                    onQuickApply={setQuickApplyJob}
                  />
                ))
              )}
            </div>

            {pagination.total_pages > 1 && (
              <nav className="fast-2d-pagination" aria-label="Phân trang">
                <button
                  type="button"
                  className="pagination-btn"
                  disabled={pagination.page <= 1}
                  onClick={() =>
                    applyFilterPatch({ page: Math.max(1, pagination.page - 1) })
                  }
                >
                  ← Trang trước
                </button>
                <span className="pagination-status">
                  Trang {pagination.page} / {pagination.total_pages}
                </span>
                <button
                  type="button"
                  className="pagination-btn"
                  disabled={pagination.page >= pagination.total_pages}
                  onClick={() =>
                    applyFilterPatch({
                      page: Math.min(
                        pagination.total_pages,
                        pagination.page + 1,
                      ),
                    })
                  }
                >
                  Trang sau →
                </button>
              </nav>
            )}

            <nav
              aria-label="Thông tin pháp lý"
              className="spatial-legal-footer spatial-legal-footer-2d"
            >
              <Link prefetch={false} href={PORTAL_PRIVACY_PATH}>
                Chính sách bảo mật
              </Link>
              <span aria-hidden="true">·</span>
              <Link prefetch={false} href={PORTAL_DATA_DELETION_PATH}>
                Xóa dữ liệu
              </Link>
              <span aria-hidden="true">·</span>
              <Link prefetch={false} href="/lien-he">
                Liên hệ
              </Link>
            </nav>
          </div>
        </main>
      )}

      {/* 5. BOTTOM QUICK-JUMP CAROUSEL & 3D COMPASS (Desktop >= 900px) */}
      {wide && (
        <footer
          id="spatial-bottom-bar"
          className="spatial-bottom-bar"
          aria-label="Thanh chuyển nhanh Khu công nghiệp, Lô nhà máy và Góc nhìn Camera 3D"
        >
          <div className="bottom-carousel-shell">
            <PortalNoelFooterSnowOverlay />
            <div id="bottom-carousel-track" className="bottom-carousel-track">
            {level === 1 && (
              <>
                <button
                  type="button"
                  className={`carousel-pill ${filters.province_code === "ALL" ? "is-active" : ""}`}
                  onClick={() => selectLevel1("ALL")}
                >
                  <span>🌏 Tất cả Tỉnh</span>
                  <span className="carousel-pill-count">
                    {pagination.total_count}
                  </span>
                </button>
                {hierarchy.provinces.map((p) => (
                  <button
                    key={p.province_code}
                    type="button"
                    className={`carousel-pill ${filters.province_code === p.province_code ? "is-active" : ""}`}
                    onClick={() => selectLevel1(p.province_code)}
                  >
                    <span>📍 {p.province_name}</span>
                    <span className="carousel-pill-count">{p.job_count}</span>
                  </button>
                ))}
                {hierarchy.industrial_parks
                  .filter((k) => k.location_verified && k.job_count > 0)
                  .map((kcn) => (
                    <button
                      key={kcn.industrial_park_code}
                      type="button"
                      className={`carousel-pill ${filters.industrial_park_code === kcn.industrial_park_code ? "is-active" : ""}`}
                      onMouseEnter={() =>
                        handleHoverNode({
                          type: "kcn",
                          key: kcn.industrial_park_code,
                        })
                      }
                      onMouseLeave={() => handleHoverNode(null)}
                      onClick={() => selectKcn(kcn.industrial_park_code)}
                    >
                      <span>🏭 {kcn.industrial_park_name}</span>
                      <span className="carousel-pill-count">
                        {kcn.job_count}
                      </span>
                    </button>
                  ))}
              </>
            )}

            {level === 2 && (
              <>
                <button
                  type="button"
                  className="orbit-back-kcn-btn"
                  onClick={() => selectLevel1()}
                >
                  ⬅ Toàn miền Bắc
                </button>
                {companiesInSelectedKcn.map((comp) => (
                  <button
                    key={comp.company_key}
                    type="button"
                    className="carousel-pill"
                    onMouseEnter={() =>
                      handleHoverNode({
                        type: "company",
                        key: comp.company_key,
                      })
                    }
                    onMouseLeave={() => handleHoverNode(null)}
                    onClick={() => selectCompany(comp.company_key, "south")}
                  >
                    <span className="tag-pill tag-plot">
                      {formatPlotBadge(comp.plotIndex)}
                    </span>
                    <span>{comp.customer_name}</span>
                    <span className="carousel-pill-count">
                      {comp.job_count} tin
                    </span>
                  </button>
                ))}
              </>
            )}

            {level === 3 && (
              <div className="orbit-bar-group">
                <button
                  type="button"
                  className="orbit-back-kcn-btn"
                  onClick={() => {
                    if (selectedKcnCode) selectKcn(selectedKcnCode);
                    else selectLevel1();
                  }}
                >
                  ⬅ Toàn cảnh KCN
                </button>
                {ORBIT_SIDES.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    className={`orbit-side-btn ${orbitSide === s.key ? "is-active" : ""}`}
                    data-orbit-side={s.key}
                    onClick={() => orbitView(s.key)}
                  >
                    <span>🎥 {s.label}</span>
                  </button>
                ))}
                {companiesInSelectedKcn.map((comp) => (
                  <button
                    key={comp.company_key}
                    type="button"
                    className={`carousel-pill ${comp.company_key === selectedCompanyKey ? "is-active" : ""}`}
                    onClick={() => selectCompany(comp.company_key, "south")}
                  >
                    <span>
                      {formatPlotBadge(comp.plotIndex)} · {comp.customer_name}
                    </span>
                  </button>
                ))}
              </div>
            )}
            </div>
          </div>

          <div className="compass-widget-wrap">
            <button
              type="button"
              id="spatial-compass-btn"
              className="spatial-compass"
              title="La bàn 3D — Nhấn để đặt lại hướng Bắc"
              aria-label="La bàn 3D hướng camera"
              onClick={() => {
                if (level === 3) orbitView("north");
                else if (level === 2 && selectedKcnCode)
                  selectKcn(selectedKcnCode);
                else selectLevel1();
              }}
            >
              <div
                id="compass-dial"
                className="compass-dial"
                style={{ transform: `rotate(${-normCompassDeg}deg)` }}
              >
                <span className="compass-n">B</span>
                <span className="compass-e">Đ</span>
                <span className="compass-s">N</span>
                <span className="compass-w">T</span>
                <div className="compass-needle">
                  <span className="needle-north" />
                  <span className="needle-south" />
                </div>
              </div>
              <span id="compass-deg-label" className="compass-deg-label">
                {normCompassDeg}° {compassDir}
              </span>
            </button>
          </div>
        </footer>
      )}

      {/* 6. LEVEL 3B QUICK-PREVIEW & IN-PLACE FULL-DETAIL MODAL */}
      {detailModal && (
        <JobDetailModal
          job={detailModal.job}
          mode={detailModal.mode}
          onShowFull={() =>
            setDetailModal((prev) =>
              prev ? { ...prev, mode: "full" } : null,
            )
          }
          onClose={() => setDetailModal(null)}
          onApply={setQuickApplyJob}
          disableEscape={Boolean(quickApplyJob)}
          workerReferralContext={workerReferralContext}
        />
      )}

      <QuickApplyModal
        job={quickApplyJob}
        onClose={() => setQuickApplyJob(null)}
        workerApplicant={workerApplicant}
        refCode={initialRefCode}
      />
    </div>
  );
}

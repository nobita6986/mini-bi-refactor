"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import {
  BiSpatial3DEngine,
  type Anchor,
  type TileUrlTemplates,
} from "@/lib/portal/spatial/spatial-3d-engine";
import type { PublicJob } from "@/lib/portal/jobs-contract";
import {
  ENVIRONMENT_TYPE_LABELS,
  SHIFT_PATTERN_LABELS,
  formatIncomeRange,
  formatVnd,
  type SpatialHierarchy,
} from "@/lib/portal/spatial/spatial-adapter";

export type TileConfig = {
  origin: string;
  credit: string;
  streetUrlTemplate?: string;
  satelliteUrlTemplate?: string;
} | null;

export type SpatialHoverNode = {
  type: "kcn" | "company";
  key: string;
} | null;

export type SpatialSceneHandle = {
  flyToLevel1: (provinceCode?: string | null) => void;
  flyToLevel2: (kcnCode: string) => void;
  flyToLevel3: (companyKey: string, side?: string) => void;
  orbitCompanySide: (side: string) => void;
  highlightNode: (node: SpatialHoverNode) => void;
  resize: () => void;
};

export type SpatialSceneProps = {
  hierarchy: SpatialHierarchy;
  themeId: string;
  mapStyle: "street" | "satellite";
  isNight: boolean;
  is2D: boolean;
  level: 1 | 2 | 3;
  selectedKcnCode: string | null;
  selectedCompanyKey: string | null;
  selectedProvinceCode: string;
  isDrawerCollapsed: boolean;
  hoveredNode: SpatialHoverNode;
  tileConfig: TileConfig;
  sceneRef: MutableRefObject<SpatialSceneHandle | null>;
  onSelectKcn: (kcnCode: string) => void;
  onSelectCompany: (companyKey: string) => void;
  onOpenJobDetail: (job: PublicJob) => void;
  onHoverNode: (node: SpatialHoverNode) => void;
  onCompassUpdate: (deg: number) => void;
  onFailure: () => void;
};

function formatFdiOrigin(origin: string | null | undefined): string {
  if (!origin || !origin.trim()) return "Doanh nghiệp FDI / Nội địa";
  const trimmed = origin.trim();
  if (trimmed.toLowerCase().startsWith("fdi")) return trimmed;
  return `FDI ${trimmed}`;
}

export function SpatialScene({
  hierarchy,
  themeId,
  mapStyle,
  isNight,
  is2D,
  level,
  selectedKcnCode,
  selectedCompanyKey,
  selectedProvinceCode,
  isDrawerCollapsed,
  hoveredNode,
  tileConfig,
  sceneRef,
  onSelectKcn,
  onSelectCompany,
  onOpenJobDetail,
  onHoverNode,
  onCompassUpdate,
  onFailure,
}: SpatialSceneProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<BiSpatial3DEngine | null>(null);
  const pinElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const lastAnchorsRef = useRef<Anchor[]>([]);
  const [flightLabel, setFlightLabel] = useState<string | null>(null);

  const liveStateRef = useRef({
    level,
    selectedKcnCode,
    selectedCompanyKey,
    isDrawerCollapsed,
    hoveredNode,
    hierarchy,
    onSelectKcn,
    onSelectCompany,
    onHoverNode,
    onCompassUpdate,
    onFailure,
  });

  useLayoutEffect(() => {
    liveStateRef.current = {
      level,
      selectedKcnCode,
      selectedCompanyKey,
      isDrawerCollapsed,
      hoveredNode,
      hierarchy,
      onSelectKcn,
      onSelectCompany,
      onHoverNode,
      onCompassUpdate,
      onFailure,
    };
    if (lastAnchorsRef.current.length > 0) {
      applyScreenAnchors(lastAnchorsRef.current);
    }
  });

  function applyScreenAnchors(anchors: Anchor[]) {
    if (!Array.isArray(anchors)) return;
    lastAnchorsRef.current = anchors;

    const s = liveStateRef.current;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const minX = !s.isDrawerCollapsed && vw >= 1024 ? 535 : 110;
    const maxX = vw - 110;
    const minY = 92;
    const maxY = vh - 86;

    const kcnMap = new Map(
      s.hierarchy.industrial_parks.map((k) => [k.industrial_park_code, k]),
    );
    const compMap = new Map(
      s.hierarchy.companies.map((c) => [c.company_key, c]),
    );

    type Candidate = {
      el: HTMLDivElement;
      mapKey: string;
      x: number;
      y: number;
      distance: number;
      isHovered: boolean;
      isSelected: boolean;
      jobCount: number;
    };

    const candidates: Candidate[] = [];
    for (const a of anchors) {
      const type = a.type || (s.level === 1 ? "kcn" : "company");
      const rawKey = a.key || a.industrial_park_code || a.company_key;
      if (!rawKey) continue;
      const mapKey = `${type}:${rawKey}`;
      const el = pinElsRef.current.get(mapKey);
      if (!el) continue;

      const isHovered =
        Boolean(a.hovered) ||
        Boolean(
          s.hoveredNode &&
            s.hoveredNode.type === type &&
            s.hoveredNode.key === rawKey,
        );
      const isSelected =
        Boolean(a.selected) ||
        (type === "company" && s.selectedCompanyKey === rawKey) ||
        (type === "kcn" && s.selectedKcnCode === rawKey);

      if (s.level === 3 && type === "company" && !isSelected && !isHovered) {
        el.hidden = true;
        continue;
      }

      const inBounds =
        a.visible !== false &&
        Number.isFinite(a.x) &&
        Number.isFinite(a.y) &&
        a.x >= minX &&
        a.x <= maxX &&
        a.y >= minY &&
        a.y <= maxY;

      if (!inBounds) {
        el.hidden = true;
        continue;
      }

      const jobCount =
        type === "kcn"
          ? kcnMap.get(rawKey)?.job_count ?? 0
          : compMap.get(rawKey)?.job_count ?? 0;

      candidates.push({
        el,
        mapKey,
        x: Math.round(a.x),
        y: Math.round(a.y),
        distance: Number.isFinite(a.distance) ? a.distance : 500,
        isHovered,
        isSelected,
        jobCount,
      });
    }

    candidates.sort((c1, c2) => {
      if (c1.isHovered !== c2.isHovered) return c1.isHovered ? -1 : 1;
      if (c1.isSelected !== c2.isSelected) return c1.isSelected ? -1 : 1;
      if (c1.jobCount !== c2.jobCount) return c2.jobCount - c1.jobCount;
      return c1.distance - c2.distance;
    });

    const placedBoxes: Array<{ x: number; y: number }> = [];
    const visibleKeys = new Set<string>();
    const collideHalfW = s.level === 1 ? 178 : 196;
    const collideHalfH = s.level === 1 ? 82 : 86;

    for (const item of candidates) {
      let collides = false;
      if (!item.isHovered && !item.isSelected) {
        for (const box of placedBoxes) {
          if (
            Math.abs(item.x - box.x) < collideHalfW &&
            Math.abs(item.y - box.y) < collideHalfH
          ) {
            collides = true;
            break;
          }
        }
      }

      if (collides) {
        item.el.hidden = true;
        continue;
      }

      placedBoxes.push({ x: item.x, y: item.y });
      visibleKeys.add(item.mapKey);
      item.el.hidden = false;
      let renderY = item.y;
      if (item.isSelected) {
        const shellEl = item.el.firstElementChild as HTMLElement | null;
        const shellH = shellEl?.offsetHeight ?? 0;
        if (shellH > 0) {
          renderY = Math.max(item.y, 80 + shellH);
        }
      }
      item.el.style.transform = `translate3d(${item.x}px, ${renderY}px, 0)`;
      const zBase = item.isHovered
        ? 98
        : item.isSelected
          ? 95
          : Math.max(1, Math.min(90, Math.round(1000 / Math.max(10, item.distance))));
      item.el.style.zIndex = String(zBase);
    }

    for (const [k, el] of pinElsRef.current.entries()) {
      if (!visibleKeys.has(k)) {
        el.hidden = true;
      }
    }
  }

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    let engine: BiSpatial3DEngine | undefined;
    let observer: ResizeObserver | undefined;
    const fail = () => liveStateRef.current.onFailure();
    const pause = (event: Event) => {
      if (engine) {
        engine.renderPaused = Boolean(
          (event as ContentVisibilityAutoStateChangeEvent).skipped,
        );
      }
    };

    const tileUrlTemplates: TileUrlTemplates | null =
      tileConfig?.streetUrlTemplate || tileConfig?.satelliteUrlTemplate
        ? {
            street: tileConfig.streetUrlTemplate,
            satellite: tileConfig.satelliteUrlTemplate,
          }
        : null;

    try {
      engine = new BiSpatial3DEngine({
        canvas: el,
        skinId: themeId,
        mapStyle,
        tileOrigin: tileConfig?.origin ?? null,
        tileUrlTemplates,
        onHoverNode: (node) => {
          if (!node) {
            liveStateRef.current.onHoverNode(null);
            return;
          }
          const key = node.key || node.kcnCode || node.companyKey;
          const type =
            node.type === "kcn" || node.type === "company"
              ? node.type
              : liveStateRef.current.level === 1
                ? "kcn"
                : "company";
          liveStateRef.current.onHoverNode(key ? { type, key } : null);
        },
        onSelectKcn: (key) => {
          if (key) liveStateRef.current.onSelectKcn(key);
        },
        onSelectCompany: (key) => {
          if (key) liveStateRef.current.onSelectCompany(key);
        },
        onScreenAnchorsUpdate: (anchors) => {
          applyScreenAnchors(anchors);
        },
        onCompassUpdate: (deg) => {
          liveStateRef.current.onCompassUpdate(deg);
        },
        onTransitionStateChange: (transitionState) => {
          if (!transitionState?.isTransitioning) {
            setFlightLabel(null);
            return;
          }
          const lv = transitionState.level;
          setFlightLabel(
            lv === 1
              ? "Đang bay về toàn cảnh Miền Bắc..."
              : lv === 2
                ? "Đang bay vào sơ đồ Khu công nghiệp..."
                : "Đang tiếp cận nhà máy 3D...",
          );
        },
      });

      engineRef.current = engine;
      engine.setHierarchyData(liveStateRef.current.hierarchy, {
        preserveView: false,
      });
      engine.setDayNightMode(isNight);
      engine.renderPaused = is2D;

      sceneRef.current = {
        flyToLevel1: (provinceCode = null) =>
          engine?.flyToLevel1({ provinceCode }),
        flyToLevel2: (kcnCode) => {
          engine?.flyToLevel2(kcnCode);
        },
        flyToLevel3: (companyKey, side = "south") => {
          engine?.flyToLevel3(companyKey, side);
        },
        orbitCompanySide: (side) => {
          engine?.orbitCompanySide(side);
        },
        highlightNode: (node) => {
          engine?.highlightNode(node);
        },
        resize: () => {
          engine?.resize();
        },
      };

      observer = new ResizeObserver(() => engine?.resize());
      observer.observe(el);
      el.addEventListener("webglcontextlost", fail);
      el.addEventListener("contentvisibilityautostatechange", pause);
    } catch {
      fail();
    }

    return () => {
      sceneRef.current = null;
      engineRef.current = null;
      observer?.disconnect();
      engine?.dispose();
      el.removeEventListener("webglcontextlost", fail);
      el.removeEventListener("contentvisibilityautostatechange", pause);
    };
    // Only recreate the WebGL context if tileConfig changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tileConfig]);

  useEffect(() => {
    engineRef.current?.setHierarchyData(hierarchy, { preserveView: true });
  }, [hierarchy]);

  useEffect(() => {
    engineRef.current?.setSkinTheme(themeId);
  }, [themeId]);

  useEffect(() => {
    engineRef.current?.setDayNightMode(isNight);
  }, [isNight]);

  useEffect(() => {
    engineRef.current?.setMapStyle(mapStyle);
  }, [mapStyle]);

  useEffect(() => {
    if (!engineRef.current) return;
    engineRef.current.renderPaused = is2D;
    engineRef.current.setViewMode(is2D ? "2d" : "3d");
    if (!is2D) {
      engineRef.current.resize();
    }
  }, [is2D]);

  useEffect(() => {
    const id = requestAnimationFrame(() => engineRef.current?.resize());
    return () => cancelAnimationFrame(id);
  }, [isDrawerCollapsed]);

  const visibleKcns = hierarchy.industrial_parks.filter(
    (k) =>
      k.location_verified &&
      (selectedProvinceCode === "ALL" ||
        k.province_code === selectedProvinceCode),
  );
  const visibleCompanies = selectedKcnCode
    ? hierarchy.companies.filter(
        (c) =>
          c.location_verified && c.industrial_park_code === selectedKcnCode,
      )
    : [];

  return (
    <>
      <div
        id="spatial-viewport"
        className="spatial-viewport"
        aria-label="Bản đồ 3D Khu công nghiệp Miền Bắc"
      >
        <canvas ref={canvasRef} id="spatial-canvas" className="spatial-canvas" />
        <div className="spatial-vignette" aria-hidden="true" />
        <div
          id="camera-flight-pill"
          className="camera-flight-pill"
          hidden={!flightLabel}
          aria-live="polite"
        >
          <span className="flight-pulse-dot" />
          <span id="camera-flight-text">
            {flightLabel ?? "Đang bay tới khu vực..."}
          </span>
        </div>
        {!is2D && (
          <div className="map-attribution-pill">
            {tileConfig?.credit ?? "Sơ đồ định hướng"}
          </div>
        )}
      </div>

      <div
        id="floating-anchors-layer"
        className="floating-anchors-layer"
        hidden={is2D}
        aria-live="off"
      >
        {level === 1
          ? visibleKcns.map((kcn) => {
              const mapKey = `kcn:${kcn.industrial_park_code}`;
              const isEmpty = !kcn.job_count || kcn.job_count === 0;
              const isHighlighted =
                hoveredNode?.type === "kcn" &&
                hoveredNode.key === kcn.industrial_park_code;
              const maxSalaryText = kcn.max_income_vnd
                ? `Tới ${formatVnd(kcn.max_income_vnd)}`
                : "Đang cập nhật";

              return (
                <div
                  key={mapKey}
                  ref={(node) => {
                    if (node) pinElsRef.current.set(mapKey, node);
                    else pinElsRef.current.delete(mapKey);
                  }}
                  className="spatial-anchor-pin"
                  hidden
                >
                  <div className="anchor-card-shell">
                    <button
                      type="button"
                      className={`kcn-pin-card ${isEmpty ? "is-empty-kcn" : ""} ${isHighlighted ? "is-highlighted" : ""}`}
                      data-node-type="kcn"
                      data-node-key={kcn.industrial_park_code}
                      onMouseEnter={() => {
                        const node = {
                          type: "kcn" as const,
                          key: kcn.industrial_park_code,
                        };
                        onHoverNode(node);
                        engineRef.current?.highlightNode(node);
                      }}
                      onMouseLeave={() => {
                        onHoverNode(null);
                        engineRef.current?.highlightNode(null);
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectKcn(kcn.industrial_park_code);
                        engineRef.current?.flyToLevel2(kcn.industrial_park_code);
                      }}
                    >
                      <div className="kcn-pin-top">
                        <span className="kcn-pin-province">
                          {kcn.province_name}
                        </span>
                        {!isEmpty ? (
                          <span className="kcn-pin-live-badge">
                            <span className="kcn-pin-beacon-dot" />
                            ĐANG TUYỂN
                          </span>
                        ) : (
                          <span className="kcn-pin-beacon-dot" />
                        )}
                      </div>
                      <div className="kcn-pin-title">
                        {kcn.industrial_park_name}
                      </div>
                      {kcn.location_verified && kcn.gpsDisplay && (
                        <div className="kcn-pin-gps">📍 {kcn.gpsDisplay}</div>
                      )}
                      <div className="kcn-pin-meta">
                        <span className="kcn-pin-counts">
                          {kcn.company_count} công ty · {kcn.job_count} việc làm
                        </span>
                        {!isEmpty && (
                          <span className="kcn-pin-salary">
                            {maxSalaryText}
                          </span>
                        )}
                      </div>
                    </button>
                    <div className="anchor-stem" />
                    <div className="anchor-dot" />
                  </div>
                </div>
              );
            })
          : visibleCompanies.map((comp) => {
              const mapKey = `company:${comp.company_key}`;
              const isSelected =
                level === 3 && selectedCompanyKey === comp.company_key;
              const isHighlighted =
                hoveredNode?.type === "company" &&
                hoveredNode.key === comp.company_key;
              const envLabel =
                ENVIRONMENT_TYPE_LABELS[comp.primary_environment_type] ||
                ENVIRONMENT_TYPE_LABELS[comp.buildingArchetype] ||
                "Nhà máy";
              const headcountText = comp.total_expected_headcount
                ? `${comp.job_count} vị trí · ${comp.total_expected_headcount} chỉ tiêu`
                : `${comp.job_count} vị trí đang tuyển`;
              const salaryText = formatIncomeRange({
                average_income_min_vnd: String(comp.min_income_vnd || ""),
                average_income_max_vnd: String(comp.max_income_vnd || ""),
              });
              const compJobs = isSelected
                ? hierarchy.jobs.filter(
                    (j) => j.company_key === comp.company_key,
                  )
                : [];
              const showSplitJobCards = isSelected && compJobs.length > 1;

              return (
                <div
                  key={mapKey}
                  ref={(node) => {
                    if (node) pinElsRef.current.set(mapKey, node);
                    else pinElsRef.current.delete(mapKey);
                  }}
                  className="spatial-anchor-pin"
                  hidden
                >
                  <div className="anchor-card-shell">
                    {showSplitJobCards ? (
                      <div
                        className="roof-card-group"
                        data-node-type="company-job-group"
                        data-node-key={comp.company_key}
                      >
                        {compJobs.map((job, idx) => {
                          const g = job.general;
                          const jobEnvLabel =
                            ENVIRONMENT_TYPE_LABELS[
                              g.environment_types?.[0] ?? ""
                            ] || envLabel;
                          const laborLabel =
                            g.labor_types?.[0]?.display_name ||
                            formatFdiOrigin(g.investment_origin);
                          const shiftLabel = g.shift_pattern
                            ? SHIFT_PATTERN_LABELS[g.shift_pattern] || ""
                            : "";
                          const countParts = [
                            g.expected_headcount
                              ? `${g.expected_headcount} chỉ tiêu`
                              : null,
                            shiftLabel || null,
                          ].filter(Boolean);
                          const jobMetaText =
                            countParts.length > 0
                              ? countParts.join(" · ")
                              : "Đang tuyển";
                          const jobSalaryText = formatIncomeRange(
                            job.compensation,
                          );

                          return (
                            <button
                              key={job.public_slug}
                              type="button"
                              className={`company-roof-card is-selected ${isHighlighted ? "is-highlighted" : ""}`}
                              data-node-type="company-job"
                              data-node-key={comp.company_key}
                              data-job-slug={job.public_slug}
                              title="Bấm để xem chi tiết tin"
                              onMouseEnter={() => {
                                const node = {
                                  type: "company" as const,
                                  key: comp.company_key,
                                };
                                onHoverNode(node);
                                engineRef.current?.highlightNode(node);
                              }}
                              onMouseLeave={() => {
                                onHoverNode(null);
                                engineRef.current?.highlightNode(null);
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenJobDetail(job);
                              }}
                            >
                              <div className="roof-card-tags">
                                <span className="roof-plot-tag">
                                  {comp.plotCode} · Tin {idx + 1}/{compJobs.length}
                                </span>
                                <span className="roof-fdi-tag">
                                  {laborLabel}
                                </span>
                                <span className="roof-env-tag">
                                  {jobEnvLabel}
                                </span>
                              </div>
                              <div className="roof-company-name">
                                {g.customer_name}
                              </div>
                              {g.job_description && (
                                <div className="roof-job-desc">
                                  {g.job_description}
                                </div>
                              )}
                              <div className="roof-card-bottom">
                                <span className="roof-job-count">
                                  {jobMetaText}
                                </span>
                                <span className="roof-salary-range">
                                  {jobSalaryText}
                                </span>
                              </div>
                              <div className="roof-card-cta">
                                Xem chi tiết tin ›
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <button
                        type="button"
                        className={`company-roof-card ${isSelected ? "is-selected" : ""} ${isHighlighted ? "is-highlighted" : ""}`}
                        data-node-type="company"
                        data-node-key={comp.company_key}
                        title={
                          isSelected
                            ? comp.job_count === 1
                              ? "Bấm để xem chi tiết tin"
                              : "Chọn tin tuyển dụng trong danh sách bên trái"
                            : undefined
                        }
                        onMouseEnter={() => {
                          const node = {
                            type: "company" as const,
                            key: comp.company_key,
                          };
                          onHoverNode(node);
                          engineRef.current?.highlightNode(node);
                        }}
                        onMouseLeave={() => {
                          onHoverNode(null);
                          engineRef.current?.highlightNode(null);
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectCompany(comp.company_key);
                        }}
                      >
                        <div className="roof-card-tags">
                          <span className="roof-plot-tag">{comp.plotCode}</span>
                          <span className="roof-fdi-tag">
                            {formatFdiOrigin(comp.investment_origin)}
                          </span>
                          <span className="roof-env-tag">{envLabel}</span>
                        </div>
                        <div className="roof-company-name">
                          {comp.customer_name}
                        </div>
                        {comp.location_verified && comp.gpsDisplay && (
                          <div className="roof-company-gps">
                            📍 {comp.gpsDisplay}
                          </div>
                        )}
                        <div className="roof-card-bottom">
                          <span className="roof-job-count">{headcountText}</span>
                          <span className="roof-salary-range">{salaryText}</span>
                        </div>
                        {isSelected && comp.job_count === 1 && (
                          <div className="roof-card-cta">
                            Xem chi tiết tin ›
                          </div>
                        )}
                      </button>
                    )}
                    <div className="anchor-stem" />
                    <div className="anchor-dot" />
                  </div>
                </div>
              );
            })}
      </div>
    </>
  );
}

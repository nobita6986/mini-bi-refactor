import { parseJobsQuery } from "@/lib/portal/jobs-contract";
import { listPublicJobsWithMapSummary } from "@/lib/portal/jobs-reader";
import { DEFAULT_PORTAL_BRANDING } from "@/lib/portal/portal-branding-contract";
import { getPublicPortalBranding } from "@/lib/portal/server-portal-branding";
import {
  getPublicWorkerNavContext,
  resolveSafeWorkerApplicant,
  resolveWorkerReferralShareContext,
} from "@/lib/portal/worker-nav";
import { normalizeReferralCodeParam } from "@/lib/worker-referrals/ui-model";
import { SpatialExplorer } from "@/components/portal/spatial-explorer";
import type { TileConfig } from "@/components/portal/spatial-scene";

export const dynamic = "force-dynamic";
export const metadata = { alternates: { canonical: "/viec-lam" } };

export default async function JobsPage({
  searchParams,
}: PageProps<"/portal/viec-lam">) {
  const entries = await searchParams;
  const params = new URLSearchParams();
  let rawRefCode: string | null = null;
  for (const [k, v] of Object.entries(entries)) {
    if (k === "ref") {
      const first = Array.isArray(v) ? v[0] : v;
      if (typeof first === "string" && first.trim() !== "") {
        rawRefCode = first;
      }
      continue;
    }
    for (const s of Array.isArray(v) ? v : v === undefined ? [] : [v]) {
      if (s !== "") params.append(k, s);
    }
  }
  const initialRefCode = normalizeReferralCodeParam(rawRefCode);

  const filters = parseJobsQuery(params);
  if (!filters) {
    return (
      <main className="jobs-info">
        <h1>Bộ lọc chưa hợp lệ</h1>
        <a href="/viec-lam">Đặt lại bộ lọc</a>
      </main>
    );
  }

  const [result, workerNav, portalBranding] = await Promise.all([
    listPublicJobsWithMapSummary({ ...filters, include_contact: "true" }).catch(() => null),
    getPublicWorkerNavContext(),
    getPublicPortalBranding().catch(() => DEFAULT_PORTAL_BRANDING),
  ]);
  if (!result) {
    return (
      <main className="jobs-info">
        <h1>Chưa tải được việc làm</h1>
        <p>Vui lòng thử tải lại sau ít phút.</p>
        <a href={"/viec-lam?" + params}>Thử lại</a>
      </main>
    );
  }

  const [workerApplicant, workerReferralContext] = workerNav.worker
    ? await Promise.all([
        resolveSafeWorkerApplicant(),
        resolveWorkerReferralShareContext(),
      ])
    : [null, null];

  return (
    <SpatialExplorer
      jobs={result.list.items}
      pagination={result.list.pagination}
      facets={result.list.facets}
      mapSummary={result.mapSummary}
      initialFilters={filters}
      tileConfig={tileSettings()}
      loginEnabled={workerNav.loginEnabled}
      workerLoginEnabled={workerNav.workerLoginEnabled}
      attendanceEnabled={workerNav.attendanceEnabled}
      worker={workerNav.worker}
      partner={workerNav.partner}
      workerApplicant={workerApplicant}
      workerReferralContext={workerReferralContext}
      initialRefCode={initialRefCode}
      portalBranding={portalBranding}
    />
  );
}

function tileSettings(): TileConfig {
  const rawOrigin = process.env.PUBLIC_JOBS_TILE_ORIGIN?.trim();
  const rawCredit = process.env.PUBLIC_JOBS_TILE_ATTRIBUTION?.trim();

  if (rawOrigin !== undefined) {
    const normalized = rawOrigin.toLowerCase();
    if (!rawOrigin || normalized === "off" || normalized === "none" || normalized === "disabled") {
      return null;
    }
    if (!rawCredit) return null;
    try {
      const u = new URL(rawOrigin);
      return u.protocol === "https:" && u.origin === rawOrigin
        ? { origin: u.origin, credit: rawCredit }
        : null;
    } catch {
      return null;
    }
  }

  return {
    origin: "https://server.arcgisonline.com",
    streetUrlTemplate:
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
    credit: rawCredit || "© Esri, HERE, Garmin, OpenStreetMap",
  };
}

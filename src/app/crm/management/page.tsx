import { Suspense } from "react";
import { connection } from "next/server";

import { AccessDenied } from "@/components/auth/access-denied";
import {
  CrmManagementWorkspace,
  type CrmManagementTab,
  type ManagementPoolView,
} from "@/components/crm/crm-management-workspace";
import { resolveCrmAccessForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Quản lý CRM",
};

const ALLOWED_MANAGEMENT_TABS = new Set<CrmManagementTab>([
  "queue",
  "reconcile",
  "analytics",
  "settings",
  "weights",
]);

function parseManagementTab(raw: string | string[] | undefined): CrmManagementTab | null {
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  if (!candidate) return null;
  const trimmed = candidate.trim().toLowerCase();
  return ALLOWED_MANAGEMENT_TABS.has(trimmed as CrmManagementTab)
    ? (trimmed as CrmManagementTab)
    : null;
}

function parseManagementPoolView(
  rawPoolView: string | string[] | undefined,
  rawPoolBucket: string | string[] | undefined,
): ManagementPoolView {
  const pv = (Array.isArray(rawPoolView) ? rawPoolView[0] : rawPoolView)
    ?.trim()
    .toUpperCase();
  if (
    pv === "COMMON_POOL" ||
    pv === "VENDOR_POOL" ||
    pv === "ASSIGNED" ||
    pv === "STOP_CARE"
  ) {
    return pv;
  }
  const pb = (Array.isArray(rawPoolBucket) ? rawPoolBucket[0] : rawPoolBucket)
    ?.trim()
    .toUpperCase();
  if (pb === "VENDOR_OFFBOARDING") {
    return "VENDOR_POOL";
  }
  return "COMMON_POOL";
}

export default async function CrmManagementPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const [resolvedSearchParams, access] = await Promise.all([
    searchParams,
    resolveCrmAccessForRequest(),
  ]);

  const canResolveDisputes = Boolean(
    access.canResolveDisputes ?? access.canManageCrm,
  );

  if (
    !access.canAccess ||
    (!access.canManageCrm && !canResolveDisputes && !access.canViewBodAnalytics)
  ) {
    return <AccessDenied />;
  }

  const requestedTab = parseManagementTab(resolvedSearchParams?.tab);
  let initialTab: CrmManagementTab = "queue";
  let focusWeights = false;
  if (!access.canManageCrm && canResolveDisputes) {
    if (
      access.canViewBodAnalytics &&
      (requestedTab === "weights" || requestedTab === "analytics")
    ) {
      initialTab = requestedTab;
    } else {
      initialTab = "reconcile";
    }
  } else if (!access.canManageCrm) {
    initialTab = requestedTab === "weights" ? "weights" : "analytics";
  } else if (requestedTab === "weights") {
    initialTab = "settings";
    focusWeights = true;
  } else if (requestedTab) {
    initialTab =
      requestedTab === "analytics" && !access.canViewBodAnalytics
        ? "queue"
        : requestedTab;
  }

  const initialPoolView = parseManagementPoolView(
    resolvedSearchParams?.pool_view,
    resolvedSearchParams?.pool_bucket,
  );

  return (
    <Suspense fallback={null}>
      <CrmManagementWorkspace
        access={access}
        initialTab={initialTab}
        initialPoolView={initialPoolView}
        focusWeights={focusWeights}
      />
    </Suspense>
  );
}

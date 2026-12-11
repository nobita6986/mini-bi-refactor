import { Suspense } from "react";
import { connection } from "next/server";

import { AccessDenied } from "@/components/auth/access-denied";
import {
  CrmManagementWorkspace,
  type CrmManagementTab,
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

  return (
    <Suspense fallback={null}>
      <CrmManagementWorkspace
        access={access}
        initialTab={initialTab}
        focusWeights={focusWeights}
      />
    </Suspense>
  );
}

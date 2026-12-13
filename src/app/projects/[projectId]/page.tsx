import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { ProjectHubDetailWorkspace } from "@/components/project-hub/project-hub-detail-workspace";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";
import { PROJECT_HUB_PROJECT_ID_PATTERN } from "@/lib/project-hub/project-hub-contract";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Hồ sơ Dự án 360",
};

function decodeProjectIdParam(raw: string): string {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

export default async function ProjectDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const [{ projectId: rawProjectId }, resolvedSearchParams] = await Promise.all([
    params,
    searchParams ? searchParams : Promise.resolve(undefined),
  ]);
  const projectId = decodeProjectIdParam(rawProjectId);
  if (!PROJECT_HUB_PROJECT_ID_PATTERN.test(projectId)) {
    notFound();
  }

  const rawTab = resolvedSearchParams?.tab;
  const initialTab = Array.isArray(rawTab) ? rawTab[0] ?? null : (rawTab ?? null);
  const nextPath = `/projects/${encodeURIComponent(projectId)}${initialTab ? `?tab=${encodeURIComponent(initialTab)}` : ""}`;

  const actor = await resolveActorForRequest().catch(() => null);
  if (!actor) {
    return <TemporaryUnavailable />;
  }
  if (!actor.ok) {
    if (actor.reason === "UNAUTHENTICATED") {
      redirect(`/login?next=${encodeURIComponent(nextPath)}`);
    }
    if (
      actor.reason === "ACTOR_MAPPING_MISSING" ||
      actor.reason === "ACTOR_DISABLED"
    ) {
      return <AccountUnavailable />;
    }
    return <TemporaryUnavailable />;
  }

  const partnerBlock = resolveInternalBiPartnerBlock(actor);
  if (partnerBlock === "REDIRECT_CHANGE_PASSWORD") {
    redirect("/partner/change-password");
  }
  if (
    partnerBlock === "ACCESS_DENIED" ||
    actor.actor.partner_account ||
    actor.actor.worker_account
  ) {
    return <AccessDenied />;
  }

  return <ProjectHubDetailWorkspace projectId={projectId} initialTab={initialTab} />;
}

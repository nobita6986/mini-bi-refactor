import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { BranchDetailWorkspace } from "@/components/branches/branch-detail-workspace";
import { BRANCH_UUID_PATTERN } from "@/lib/branches/branch-contract";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Hồ sơ Chi nhánh 360°",
};

function decodeBranchIdParam(raw: string): string {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

export default async function BranchDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ branchId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const [{ branchId: rawBranchId }, resolvedSearchParams] = await Promise.all([
    params,
    searchParams ? searchParams : Promise.resolve(undefined),
  ]);
  const branchId = decodeBranchIdParam(rawBranchId);
  if (!BRANCH_UUID_PATTERN.test(branchId)) {
    notFound();
  }

  const rawTab = resolvedSearchParams?.tab;
  const initialTab = Array.isArray(rawTab) ? rawTab[0] ?? null : (rawTab ?? null);
  const nextPath = `/branches/${encodeURIComponent(branchId)}${initialTab ? `?tab=${encodeURIComponent(initialTab)}` : ""}`;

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

  return <BranchDetailWorkspace branchId={branchId} initialTab={initialTab} />;
}

import { redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { AssetListWorkspace } from "@/components/assets/asset-list-workspace";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Kho, Tài sản & CCDC",
};

export default async function AssetsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const resolvedParams = searchParams ? await searchParams : undefined;
  const pickFirst = (v: string | string[] | undefined) =>
    Array.isArray(v) ? v[0] ?? null : (v ?? null);

  const initialTab = pickFirst(resolvedParams?.tab);
  const initialBranchId = pickFirst(resolvedParams?.branch_id);
  const initialQuery = pickFirst(resolvedParams?.q);

  const actor = await resolveActorForRequest().catch(() => null);
  if (!actor) {
    return <TemporaryUnavailable />;
  }
  if (!actor.ok) {
    if (actor.reason === "UNAUTHENTICATED") {
      redirect("/login?next=%2Fassets");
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

  return (
    <AssetListWorkspace
      initialTab={initialTab}
      initialBranchId={initialBranchId}
      initialQuery={initialQuery}
    />
  );
}

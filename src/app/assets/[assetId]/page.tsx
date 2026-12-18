import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { AssetDetailWorkspace } from "@/components/assets/asset-detail-workspace";
import { ASSET_ID_OR_CODE_PATTERN } from "@/components/assets/assets-ui-model";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Hồ sơ Tài sản & Kiểm kê QR",
};

function decodeAssetParam(raw: string): string {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

export default async function AssetDetailPage({
  params,
}: {
  params: Promise<{ assetId: string }>;
}) {
  await connection();
  const { assetId: rawAssetId } = await params;
  const assetRef = decodeAssetParam(rawAssetId);
  if (!ASSET_ID_OR_CODE_PATTERN.test(assetRef)) {
    notFound();
  }

  const nextPath = `/assets/${encodeURIComponent(assetRef)}`;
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

  return <AssetDetailWorkspace assetRef={assetRef} />;
}

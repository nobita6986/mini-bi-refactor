import { redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { ProjectHubListWorkspace } from "@/components/project-hub/project-hub-list-workspace";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Trung tâm Dự án 360",
};

export default async function ProjectsPage() {
  await connection();
  const actor = await resolveActorForRequest().catch(() => null);
  if (!actor) {
    return <TemporaryUnavailable />;
  }
  if (!actor.ok) {
    if (actor.reason === "UNAUTHENTICATED") {
      redirect("/login?next=%2Fprojects");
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

  return <ProjectHubListWorkspace />;
}

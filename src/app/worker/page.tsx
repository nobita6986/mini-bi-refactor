import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";
import { isWorkerPortalEnabled } from "@/lib/worker-portal/feature-flags";
import { decideWorkerPortalPageAccess } from "@/lib/worker-portal/portal-access";

export const dynamic = "force-dynamic";

export default async function WorkerPortalHomePage() {
  await connection();
  const actor = await resolveActorForRequest().catch(() => null);
  const decision = decideWorkerPortalPageAccess({
    workerPortalEnabled: isWorkerPortalEnabled(process.env.WORKER_PORTAL_ENABLED),
    actor,
  });

  switch (decision) {
    case "NOT_FOUND":
      notFound();
    case "REDIRECT_LOGIN":
      redirect("/login?next=/worker/profile");
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable />;
    case "WORKER_FORBIDDEN":
      return <AccessDenied />;
    case "ALLOW":
      redirect("/worker/profile");
  }
}

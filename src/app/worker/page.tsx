import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";
import { isPublicJobHost } from "@/lib/portal/host";
import { resolvePortalAccessDeniedProps } from "@/lib/portal/worker-nav";
import { isWorkerPortalEnabled } from "@/lib/worker-portal/feature-flags";
import { decideWorkerPortalPageAccess } from "@/lib/worker-portal/portal-access";

export const dynamic = "force-dynamic";

export default async function WorkerPortalHomePage() {
  await connection();
  const publicPortalHost = isPublicJobHost(
    (await headers()).get("host"),
    process.env.PUBLIC_JOBS_PREVIEW_HOST,
  );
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
      return <TemporaryUnavailable backHref="/worker/profile" backLabel="Về Cổng NLĐ" />;
    case "WORKER_FORBIDDEN":
      return <AccessDenied {...resolvePortalAccessDeniedProps({ publicPortalHost, actor })} />;
    case "ALLOW":
      redirect("/worker/profile");
  }
}

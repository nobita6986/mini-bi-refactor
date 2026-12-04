import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";
import { decidePartnerPortalPageAccess } from "@/lib/partner/portal-access";
import { isPublicJobHost } from "@/lib/portal/host";
import { resolvePortalAccessDeniedProps } from "@/lib/portal/worker-nav";

export const dynamic = "force-dynamic";

export default async function PartnerPortalHomePage() {
  await connection();
  const publicPortalHost = isPublicJobHost(
    (await headers()).get("host"),
    process.env.PUBLIC_JOBS_PREVIEW_HOST,
  );
  const actor = await resolveActorForRequest().catch(() => null);
  const decision = decidePartnerPortalPageAccess({
    enabledFlag: process.env.DIRECT_ENTRY_API_ENABLED,
    actor,
    allowMustChangePassword: true,
  });

  switch (decision) {
    case "NOT_FOUND":
      notFound();
    case "REDIRECT_LOGIN":
      redirect("/login?next=/partner");
    case "ACCOUNT_PENDING_ACTIVATION":
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable backHref="/partner" backLabel="Về Cổng Đối tác" />;
    case "PARTNER_FORBIDDEN":
      if (publicPortalHost) {
        if (actor?.ok && actor.actor.worker_account) {
          redirect("/worker/profile");
        }
        return <AccessDenied {...resolvePortalAccessDeniedProps({ publicPortalHost, actor })} />;
      }
      redirect("/dashboard");
    case "ALLOW": {
      const partner = actor?.ok ? actor.actor.partner_account : undefined;
      if (!partner) {
        if (publicPortalHost) {
          if (actor?.ok && actor.actor.worker_account) {
            redirect("/worker/profile");
          }
          return <AccessDenied {...resolvePortalAccessDeniedProps({ publicPortalHost, actor })} />;
        }
        redirect("/dashboard");
      }
      if (partner.partner_kind === "VENDOR") {
        redirect("/partner/recruitment");
      }
      redirect("/partner/profile");
    }
  }
}

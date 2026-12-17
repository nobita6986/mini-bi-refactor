import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { VendorWorkersView } from "@/components/partner/vendor-workers-view";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";
import { decidePartnerPortalPageAccess } from "@/lib/partner/portal-access";
import { isPublicJobHost } from "@/lib/portal/host";
import { resolvePortalAccessDeniedProps } from "@/lib/portal/worker-nav";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Danh sách NLĐ — Cổng Đối tác",
};

export default async function PartnerWorkersPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
} = {}) {
  await connection();
  const publicPortalHost = isPublicJobHost(
    (await headers()).get("host"),
    process.env.PUBLIC_JOBS_PREVIEW_HOST,
  );
  const resolved = searchParams ? await searchParams : undefined;
  const rawProjectId = resolved?.project_id;
  const initialProjectId = typeof rawProjectId === "string" ? rawProjectId : "";

  const actor = await resolveActorForRequest().catch(() => null);
  const decision = decidePartnerPortalPageAccess({
    enabledFlag: process.env.DIRECT_ENTRY_API_ENABLED,
    actor,
    requireVendor: true,
  });

  switch (decision) {
    case "NOT_FOUND":
      notFound();
    case "REDIRECT_LOGIN":
      redirect("/login?next=/partner/workers");
    case "ACCOUNT_PENDING_ACTIVATION":
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable backHref="/partner" backLabel="Về Cổng Đối tác" />;
    case "PASSWORD_CHANGE_REQUIRED":
    case "ALLOW":
      return <VendorWorkersView initialProjectId={initialProjectId} />;
    case "PARTNER_FORBIDDEN":
      return <AccessDenied {...resolvePortalAccessDeniedProps({ publicPortalHost, actor })} />;
  }
}

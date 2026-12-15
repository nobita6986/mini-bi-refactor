import { Suspense, type ReactNode } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { redirect } from "next/navigation";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { AdminBreadcrumb } from "@/components/admin/admin-breadcrumb";
import { AppShell } from "@/components/app-shell/app-shell";
import { resolveSafeAdminLoginNext } from "@/lib/auth/auth-ui";
import { decideAdminAreaAccess } from "@/lib/auth/direct-entry-page-access";
import { isDirectEntryUiEnabled } from "@/lib/direct-entry/ui-model";
import {
  resolveActorForRequest,
  resolveNavActorForAppShell,
} from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  await connection();
  const actor = await resolveActorForRequest().catch(() => null);
  const decision = decideAdminAreaAccess({ actor });
  if (decision === "REDIRECT_LOGIN") {
    const headerStore = await headers();
    const nextPath = resolveSafeAdminLoginNext(headerStore.get("x-hrp-request-path"));
    redirect(`/login?next=${encodeURIComponent(nextPath)}`);
  }

  // WP13 M1: reuse the full request-scoped `resolveNavActorForAppShell` projection
  // (sharing React.cache with `resolveActorForRequest`) so top-level AppShell items
  // never disappear inside `/admin/*`. Admin area access itself remains decoupled
  // from `DIRECT_ENTRY_UI_ENABLED`.
  const directEntryEnabled = isDirectEntryUiEnabled(process.env.DIRECT_ENTRY_UI_ENABLED);
  const navActor = await resolveNavActorForAppShell({
    directEntryEnabled,
    adminNavigationEnabled: true,
  }).catch(() => null);

  let effectiveDecision = decision;
  if (decision === "ACCESS_DENIED" && navActor?.hasApprovalConfigAdminAccess === true) {
    const headerStore = await headers();
    const requestPath = resolveSafeAdminLoginNext(headerStore.get("x-hrp-request-path"));
    if (
      requestPath === "/admin/approvals" ||
      requestPath.startsWith("/admin/approvals/") ||
      requestPath.startsWith("/admin/approvals?")
    ) {
      effectiveDecision = "ALLOW";
    }
  }

  let content: ReactNode;
  switch (effectiveDecision) {
    case "ACCOUNT_UNAVAILABLE":
      content = <AccountUnavailable />;
      break;
    case "TEMPORARY_UNAVAILABLE":
      content = <TemporaryUnavailable />;
      break;
    case "ACCESS_DENIED":
      content = <AccessDenied />;
      break;
    case "ALLOW":
      content = (
        <>
          <Suspense fallback={null}>
            <AdminBreadcrumb />
          </Suspense>
          {children}
        </>
      );
      break;
    case "NOT_FOUND":
      content = <AccessDenied />;
      break;
  }

  return (
    <AppShell actor={navActor}>
      <div
        data-bi-page-frame="true"
        className="mx-auto w-full max-w-[1440px] px-4 py-4 sm:px-6 sm:py-6"
      >
        {content}
      </div>
    </AppShell>
  );
}

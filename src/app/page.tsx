import { redirect } from "next/navigation";
import { connection } from "next/server";

import { AppShell } from "@/components/app-shell/app-shell";
import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import {
  HomeWorkspace,
  type HomeFocusTarget,
} from "@/components/home/home-workspace";
import { decideSessionPageAccess } from "@/lib/auth/session-page-access";
import { isDirectEntryUiEnabled } from "@/lib/direct-entry/ui-model";
import { createHomeRepository } from "@/lib/home/home-repository";
import {
  resolveActorForRequest,
  resolveNavActorForAppShell,
} from "@/lib/navigation/resolve-nav-actor";
import { resolveBiInternalMenuEntries } from "@/lib/navigation/registry";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Tổng quan",
};

type SearchParams = Record<string, string | string[] | undefined>;

function resolveInitialFocus(params: SearchParams): HomeFocusTarget | null {
  const raw = params.focus;
  if (raw === "crm") return "crm";
  if (Array.isArray(raw) && raw[0] === "crm") return "crm";
  return null;
}

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await connection();

  const [params, actor] = await Promise.all([
    searchParams,
    resolveActorForRequest().catch(() => null),
  ]);
  const initialFocus = resolveInitialFocus(params);
  const directEntryEnabled = isDirectEntryUiEnabled(
    process.env.DIRECT_ENTRY_UI_ENABLED,
  );
  const resolveShellActor = () =>
    resolveNavActorForAppShell({
      directEntryEnabled,
      adminNavigationEnabled: true,
    }).catch(() => null);

  switch (decideSessionPageAccess(actor)) {
    case "REDIRECT_LOGIN": {
      const nextPath = initialFocus === "crm" ? "/?focus=crm" : "/";
      redirect(`/login?next=${encodeURIComponent(nextPath)}`);
    }
    case "ACCOUNT_UNAVAILABLE": {
      const navActor = await resolveShellActor();
      return (
        <AppShell actor={navActor}>
          <AccountUnavailable />
        </AppShell>
      );
    }
    case "TEMPORARY_UNAVAILABLE": {
      const navActor = await resolveShellActor();
      return (
        <AppShell actor={navActor}>
          <TemporaryUnavailable backHref="/" backLabel="Về trang chính" />
        </AppShell>
      );
    }
    case "ALLOW":
      break;
  }

  if (!actor?.ok) {
    const navActor = await resolveShellActor();
    return (
      <AppShell actor={navActor}>
        <TemporaryUnavailable backHref="/" backLabel="Về trang chính" />
      </AppShell>
    );
  }
  if (actor.actor.partner_account) {
    redirect("/partner");
  }
  if (actor.actor.worker_account) {
    const navActor = await resolveShellActor();
    return (
      <AppShell actor={navActor}>
        <AccessDenied />
      </AppShell>
    );
  }

  const [navActor, result] = await Promise.all([
    resolveShellActor(),
    createHomeRepository().getSummary({
      auth_subject: actor.actor.auth_subject.toLowerCase(),
      app_user_id: actor.actor.app_user_id.toLowerCase(),
    }),
  ]);
  const allowedEntries = [
    ...resolveBiInternalMenuEntries({
      actor: navActor,
      directEntryEnabled,
    }),
    {
      id: "my-assets",
      label: "Tài sản của tôi",
      path: "/assets?tab=my-holdings",
    },
  ];

  return (
    <AppShell actor={navActor}>
      <HomeWorkspace
        initialSummary={result.ok ? result.data : null}
        initialErrorCode={result.ok ? null : result.code}
        initialFocus={initialFocus}
        allowedEntries={allowedEntries}
      />
    </AppShell>
  );
}

import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { AppShell } from "@/components/app-shell/app-shell";
import { ApprovalHubWorkspace } from "@/components/approvals/approval-hub-workspace";
import { parseApprovalHubTabParam } from "@/components/approvals/approval-hub-ui-model";
import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import {
  APPROVAL_DEFAULT_LIMIT,
  approvalErrorMessage,
} from "@/lib/approvals/contract";
import { createApprovalRepository } from "@/lib/approvals/repository";
import { decideSessionPageAccess } from "@/lib/auth/session-page-access";
import { isDirectEntryUiEnabled } from "@/lib/direct-entry/ui-model";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import {
  resolveActorForRequest,
  resolveNavActorForAppShell,
} from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Trung tâm Phê duyệt",
};

type SearchParams = Record<string, string | string[] | undefined>;

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await connection();

  const [params, actor] = await Promise.all([
    searchParams,
    resolveActorForRequest().catch(() => null),
  ]);

  const initialTab = parseApprovalHubTabParam(params?.tab);
  const rawReqId = params?.requestId;
  const initialRequestId =
    typeof rawReqId === "string" && rawReqId.trim()
      ? rawReqId.trim()
      : Array.isArray(rawReqId) && typeof rawReqId[0] === "string" && rawReqId[0].trim()
        ? rawReqId[0].trim()
        : null;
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
      const qs = new URLSearchParams();
      if (initialTab !== "ACTION_REQUIRED") {
        qs.set("tab", initialTab);
      }
      if (initialRequestId) {
        qs.set("requestId", initialRequestId);
      }
      const queryStr = qs.toString();
      const nextUrl = queryStr ? `/approvals?${queryStr}` : "/approvals";
      redirect(`/login?next=${encodeURIComponent(nextUrl)}`);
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
          <TemporaryUnavailable />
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
        <TemporaryUnavailable />
      </AppShell>
    );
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
    const navActor = await resolveShellActor();
    return (
      <AppShell actor={navActor}>
        <AccessDenied />
      </AppShell>
    );
  }

  const actorRef = {
    auth_subject: actor.actor.auth_subject.toLowerCase(),
    app_user_id: actor.actor.app_user_id.toLowerCase(),
  };
  const approvalRepo = createApprovalRepository();

  const [navActor, inboxOutcome, countsOutcome] = await Promise.all([
    resolveShellActor(),
    approvalRepo
      .listInbox({
        ...actorRef,
        tab: initialTab,
        source_kind: null,
        project_id: null,
        search: null,
        limit: APPROVAL_DEFAULT_LIMIT,
        offset: 0,
      })
      .catch(() => null),
    approvalRepo.getCounts(actorRef).catch(() => null),
  ]);

  return (
    <AppShell actor={navActor}>
      <Suspense fallback={null}>
        <ApprovalHubWorkspace
          initialTab={initialTab}
          initialRequestId={initialRequestId}
          initialInbox={inboxOutcome && inboxOutcome.ok ? inboxOutcome.data : null}
          initialCounts={countsOutcome && countsOutcome.ok ? countsOutcome.data : null}
          initialError={
            inboxOutcome && !inboxOutcome.ok
              ? approvalErrorMessage(inboxOutcome.code)
              : null
          }
        />
      </Suspense>
    </AppShell>
  );
}

import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied } from "@/components/auth/access-denied";
import { CrmInboxWorkspace } from "@/components/crm/crm-inbox-workspace";
import { resolveCrmAccessForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Hộp thư OA & Fanpage | CRM",
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseConversationId(
  raw: string | string[] | undefined,
): string | null {
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  if (!candidate) return null;
  const trimmed = candidate.trim();
  return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

export default async function CrmInboxPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const [resolvedSearchParams, access] = await Promise.all([
    searchParams,
    resolveCrmAccessForRequest(),
  ]);

  if (!access.canOperateLeads && access.canViewBodAnalytics) {
    redirect("/crm/management?tab=analytics");
  }
  if (!access.canOperateLeads) {
    return <AccessDenied />;
  }

  const initialConversationId = parseConversationId(
    resolvedSearchParams?.conversationId,
  );

  return (
    <Suspense fallback={null}>
      <CrmInboxWorkspace
        initialAccess={access}
        initialConversationId={initialConversationId}
      />
    </Suspense>
  );
}

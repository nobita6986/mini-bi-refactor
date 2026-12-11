import { redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied } from "@/components/auth/access-denied";
import { CrmReEngagementWorkspace } from "@/components/crm/crm-re-engagement-workspace";
import { resolveCrmAccessForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Tái chăm sóc NLĐ nghỉ | CRM",
};

export default async function CrmReEngagementPage() {
  await connection();
  const access = await resolveCrmAccessForRequest();

  if (!access.canOperateLeads && access.canViewBodAnalytics) {
    redirect("/crm/management?tab=analytics");
  }
  if (!access.canOperateLeads) {
    return <AccessDenied />;
  }

  return <CrmReEngagementWorkspace access={access} />;
}

import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied } from "@/components/auth/access-denied";
import { CrmLeadsWorkspace } from "@/components/crm/crm-leads-workspace";
import { resolveCrmAccessForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "CRM Hồ sơ & Chăm sóc",
};

export default async function CrmLeadsPage() {
  await connection();
  const access = await resolveCrmAccessForRequest();

  if (!access.canOperateLeads && access.canResolveDisputes) {
    redirect("/crm/management?tab=reconcile");
  }
  if (!access.canOperateLeads && access.canViewBodAnalytics) {
    redirect("/crm/management?tab=analytics");
  }
  if (!access.canOperateLeads) {
    return <AccessDenied />;
  }

  return (
    <Suspense fallback={null}>
      <CrmLeadsWorkspace access={access} />
    </Suspense>
  );
}

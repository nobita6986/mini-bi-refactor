import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied } from "@/components/auth/access-denied";
import { CrmTodayWorkspace } from "@/components/crm/crm-today-workspace";
import { resolveCrmAccessForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "CRM Hôm nay",
};

export default async function CrmTodayPage() {
  await connection();
  const access = await resolveCrmAccessForRequest();

  if (!access.canOperateLeads && access.canViewBodAnalytics) {
    redirect("/crm/management?tab=analytics");
  }
  if (!access.canOperateLeads) {
    return <AccessDenied />;
  }

  return (
    <Suspense fallback={null}>
      <CrmTodayWorkspace access={access} />
    </Suspense>
  );
}

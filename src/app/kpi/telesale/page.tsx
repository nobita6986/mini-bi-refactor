import { redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { TelesaleKpiWorkspace } from "@/components/kpi/telesale-kpi-workspace";
import { decideSessionPageAccess } from "@/lib/auth/session-page-access";
import { createTelesaleKpiRepository } from "@/lib/kpi/telesale-kpi-repository";
import {
  getCurrentVnYearMonth,
  parseYearAndQuarterFromMonth,
  type TelesaleKpiMonthlyDashboardPayload,
  type TelesaleKpiQuarterlyAnnualPayload,
} from "@/lib/kpi/telesale-kpi-types";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "KPI Telesale",
};

type SearchParams = Record<string, string | string[] | undefined>;

function resolveInitialPeriodMonth(params: SearchParams): string {
  const raw = params?.period_month;
  const candidate =
    typeof raw === "string" ? raw.trim() : Array.isArray(raw) ? (raw[0] ?? "").trim() : "";
  if (/^\d{4}-\d{2}$/.test(candidate)) return `${candidate}-01`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return `${candidate.slice(0, 7)}-01`;
  return `${getCurrentVnYearMonth()}-01`;
}

export default async function TelesaleKpiPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await connection();

  const [params, actor] = await Promise.all([
    searchParams,
    resolveActorForRequest().catch(() => null),
  ]);

  switch (decideSessionPageAccess(actor)) {
    case "REDIRECT_LOGIN":
      redirect(`/login?next=${encodeURIComponent("/kpi/telesale")}`);
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable />;
    case "ALLOW":
      break;
  }

  const partnerBlock = resolveInternalBiPartnerBlock(actor);
  if (partnerBlock === "REDIRECT_CHANGE_PASSWORD") {
    redirect("/partner/change-password");
  }
  if (
    partnerBlock === "ACCESS_DENIED" ||
    !actor?.ok ||
    actor.actor.partner_account !== undefined ||
    actor.actor.worker_account !== undefined
  ) {
    return <AccessDenied />;
  }

  const actorRef = {
    auth_subject: actor.actor.auth_subject,
    app_user_id: actor.actor.app_user_id,
  };
  const repo = createTelesaleKpiRepository();
  const accessRes = await repo.resolveActorAccess(actorRef).catch(() => null);

  if (!accessRes) {
    return <TemporaryUnavailable />;
  }
  if (!accessRes.ok) {
    return accessRes.code === "KPI_FORBIDDEN" ? <AccessDenied /> : <TemporaryUnavailable />;
  }
  if (accessRes.data.can_access !== true) {
    return <AccessDenied />;
  }

  const initialPeriodMonth = resolveInitialPeriodMonth(params);
  const { year, quarter } = parseYearAndQuarterFromMonth(initialPeriodMonth);

  const [dashboardRes, qaRes] = await Promise.all([
    repo.getMonthlyDashboard(actorRef, { period_month: initialPeriodMonth }).catch(() => null),
    repo.getQuarterlyAndAnnual(actorRef, { year, quarter }).catch(() => null),
  ]);

  if (!dashboardRes || !dashboardRes.ok) {
    return dashboardRes && !dashboardRes.ok && dashboardRes.code === "KPI_FORBIDDEN" ? (
      <AccessDenied />
    ) : (
      <TemporaryUnavailable />
    );
  }

  const initialDashboard = dashboardRes.data as unknown as TelesaleKpiMonthlyDashboardPayload;
  const initialQuarterlyAnnual = qaRes?.ok
    ? (qaRes.data as unknown as TelesaleKpiQuarterlyAnnualPayload)
    : null;

  return (
    <TelesaleKpiWorkspace
      initialDashboard={initialDashboard}
      initialQuarterlyAnnual={initialQuarterlyAnnual}
    />
  );
}

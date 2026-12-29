import { redirect } from "next/navigation";
import { connection } from "next/server";

import { AccountingKpiWorkspace } from "@/components/accounting-kpi/accounting-kpi-workspace";
import type { AccountingKpiRoleFilter } from "@/components/accounting-kpi/accounting-kpi-ui-model";
import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import {
  isValidAccountingKpiPeriodCode,
  resolveDefaultAccountingKpiPeriodCode,
  type AccountingKpiRoleKind,
} from "@/lib/accounting-kpi/contract";
import { createAccountingKpiRepository } from "@/lib/accounting-kpi/repository";
import { decideSessionPageAccess } from "@/lib/auth/session-page-access";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "KPI Phòng Kế toán",
};

type SearchParams = Record<string, string | string[] | undefined>;

export default async function FinanceAccountingKpiPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await connection();

  const [params, actor] = await Promise.all([
    searchParams,
    resolveActorForRequest().catch(() => null),
  ]);

  const rawPeriod = Array.isArray(params?.period_code)
    ? params.period_code[0]
    : params?.period_code;
  const periodCode = isValidAccountingKpiPeriodCode(rawPeriod)
    ? rawPeriod.trim()
    : resolveDefaultAccountingKpiPeriodCode();

  const rawRole = Array.isArray(params?.role_kind)
    ? params.role_kind[0]
    : params?.role_kind;
  const upperRole = typeof rawRole === "string" ? rawRole.trim().toUpperCase() : "";
  const roleKind: AccountingKpiRoleKind | null =
    upperRole === "PROJECT_ACCOUNTANT" || upperRole === "DISBURSING_ACCOUNTANT"
      ? upperRole
      : null;
  const initialRoleFilter: AccountingKpiRoleFilter = roleKind ?? "ALL";

  switch (decideSessionPageAccess(actor)) {
    case "REDIRECT_LOGIN":
      redirect(`/login?next=${encodeURIComponent("/finance/accounting-kpi")}`);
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

  const outcome = await createAccountingKpiRepository()
    .listSnapshots({
      auth_subject: actor.actor.auth_subject,
      app_user_id: actor.actor.app_user_id,
      period_code: periodCode,
      role_kind: roleKind,
    })
    .catch(() => null);

  if (!outcome) {
    return <TemporaryUnavailable />;
  }
  if (!outcome.ok) {
    return outcome.code === "ACCOUNTING_KPI_FORBIDDEN" ? (
      <AccessDenied />
    ) : (
      <TemporaryUnavailable />
    );
  }

  return (
    <AccountingKpiWorkspace
      initialResult={outcome.data}
      initialRoleFilter={initialRoleFilter}
    />
  );
}

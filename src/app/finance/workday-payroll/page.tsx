import { redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import {
  parseWorkdayTabParam,
  type WorkdayProjectOption,
  type WorkdayUserOption,
} from "@/components/workday-payroll/workday-payroll-ui-model";
import { WorkdayPayrollWorkspace } from "@/components/workday-payroll/workday-payroll-workspace";
import { createApprovalRepository } from "@/lib/approvals/repository";
import { decideSessionPageAccess } from "@/lib/auth/session-page-access";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";
import { createProjectHubRepository } from "@/lib/project-hub/project-hub-repository";
import type {
  PayrollCompanyAlias,
  PayrollRecruiterAlias,
  WorkdayImportBatch,
  WorkdayImportRowRecord,
  WorkdayReconPeriod,
  WorkdayReconPolicy,
} from "@/lib/workday-payroll/contract";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Bảng công & Đối soát",
};

type SearchParams = Record<string, string | string[] | undefined>;

export default async function FinanceWorkdayPayrollPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await connection();

  const [params, actor] = await Promise.all([
    searchParams,
    resolveActorForRequest().catch(() => null),
  ]);

  const rawProjectId = params?.projectId;
  const requestedProjectId =
    typeof rawProjectId === "string" && rawProjectId.trim()
      ? rawProjectId.trim()
      : Array.isArray(rawProjectId) &&
          typeof rawProjectId[0] === "string" &&
          rawProjectId[0].trim()
        ? rawProjectId[0].trim()
        : null;

  switch (decideSessionPageAccess(actor)) {
    case "REDIRECT_LOGIN": {
      const nextPath = requestedProjectId
        ? `/finance/workday-payroll?projectId=${encodeURIComponent(requestedProjectId)}`
        : "/finance/workday-payroll";
      redirect(`/login?next=${encodeURIComponent(nextPath)}`);
    }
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
  const repo = createWorkdayPayrollRepository();
  const accessOutcome = await repo.getActorAccess(actorRef).catch(() => null);

  if (!accessOutcome) {
    return <TemporaryUnavailable />;
  }
  if (!accessOutcome.ok) {
    return accessOutcome.code === "WORKDAY_FORBIDDEN" ? (
      <AccessDenied />
    ) : (
      <TemporaryUnavailable />
    );
  }

  const access = accessOutcome.data;
  const hasAnyAccess =
    access.can_manage_payroll ||
    access.can_read_all_projects ||
    access.allowed_project_ids.length > 0;
  if (!hasAnyAccess) {
    return <AccessDenied />;
  }

  const canManage = access.can_manage_payroll === true;
  const initialTab = parseWorkdayTabParam(params?.tab, canManage);
  const initialProjectId =
    requestedProjectId &&
    (canManage ||
      access.can_read_all_projects ||
      access.allowed_project_ids.includes(requestedProjectId))
      ? requestedProjectId
      : null;

  const [
    periodsOutcome,
    companyAliasesOutcome,
    recruiterAliasesOutcome,
    policiesOutcome,
    projectListOutcome,
    directoryOutcome,
  ] = await Promise.all([
    repo.listPeriods(actorRef).catch(() => null),
    canManage ? repo.listCompanyAliases(actorRef).catch(() => null) : Promise.resolve(null),
    canManage
      ? repo.listRecruiterAliases(actorRef).catch(() => null)
      : Promise.resolve(null),
    canManage
      ? repo.listPolicies({ ...actorRef, active_only: false }).catch(() => null)
      : Promise.resolve(null),
    createProjectHubRepository()
      .listProjects({
        ...actorRef,
        search: null,
        lifecycle_group: "ALL",
        priority_level: null,
        province_id: null,
        industrial_park_id: null,
        manager_recruiter_id: null,
        accountant_user_id: null,
        missing_gps_only: false,
        only_my_projects: false,
        limit: 200,
        offset: 0,
      })
      .catch(() => null),
    canManage
      ? createApprovalRepository().listAssigneeDirectory(actorRef).catch(() => null)
      : Promise.resolve(null),
  ]);

  const initialPeriods: WorkdayReconPeriod[] = periodsOutcome?.ok
    ? periodsOutcome.data
    : [];
  const preferredPeriod =
    initialPeriods.find((p) => p.status === "OPEN") ?? initialPeriods[0] ?? null;

  let initialBatches: WorkdayImportBatch[] = [];
  if (preferredPeriod) {
    const batchesOutcome = await repo
      .listBatches({ ...actorRef, period_id: preferredPeriod.period_id })
      .catch(() => null);
    if (batchesOutcome?.ok) {
      initialBatches = batchesOutcome.data;
    }
  }

  const preferredBatch =
    initialBatches.find((b) => b.status === "PUBLISHED" && !b.is_stale) ??
    initialBatches[0] ??
    null;

  let initialRows: WorkdayImportRowRecord[] = [];
  let initialRowsTotal = 0;
  if (preferredBatch) {
    const rowsOutcome = await repo
      .listRows({
        ...actorRef,
        batch_id: preferredBatch.batch_id,
        project_id: initialProjectId,
        limit: 50,
        offset: 0,
      })
      .catch(() => null);
    if (rowsOutcome?.ok) {
      initialRows = rowsOutcome.data.rows;
      initialRowsTotal = rowsOutcome.data.total_count;
    }
  }

  const projectMap = new Map<string, string>();
  if (projectListOutcome?.ok) {
    for (const p of projectListOutcome.data.items) {
      projectMap.set(p.project_id, p.display_name || p.project_id);
    }
  }
  const projects: WorkdayProjectOption[] = Array.from(projectMap.entries())
    .map(([project_id, project_name]) => ({ project_id, project_name }))
    .sort((a, b) => a.project_name.localeCompare(b.project_name, "vi"));

  const usersMap = new Map<string, WorkdayUserOption>();
  if (directoryOutcome?.ok) {
    for (const u of directoryOutcome.data.users) {
      usersMap.set(u.app_user_id, {
        app_user_id: u.app_user_id,
        display_name: u.display_name || u.app_user_id,
        employee_code: u.employee_code,
      });
    }
  }
  const initialRecruiterAliases: PayrollRecruiterAlias[] = recruiterAliasesOutcome?.ok
    ? recruiterAliasesOutcome.data
    : [];
  for (const a of initialRecruiterAliases) {
    if (a.app_user_id && !usersMap.has(a.app_user_id)) {
      usersMap.set(a.app_user_id, {
        app_user_id: a.app_user_id,
        display_name: a.display_name || a.app_user_id,
        employee_code: null,
      });
    }
  }
  const users = Array.from(usersMap.values()).sort((a, b) =>
    a.display_name.localeCompare(b.display_name, "vi"),
  );

  const initialCompanyAliases: PayrollCompanyAlias[] = companyAliasesOutcome?.ok
    ? companyAliasesOutcome.data
    : [];
  const initialPolicies: WorkdayReconPolicy[] = policiesOutcome?.ok
    ? policiesOutcome.data
    : [];

  return (
    <WorkdayPayrollWorkspace
      access={access}
      initialTab={initialTab}
      initialProjectId={initialProjectId}
      initialPeriods={initialPeriods}
      initialBatches={initialBatches}
      initialRows={initialRows}
      initialRowsTotal={initialRowsTotal}
      initialCompanyAliases={initialCompanyAliases}
      initialRecruiterAliases={initialRecruiterAliases}
      initialPolicies={initialPolicies}
      projects={projects}
      users={users}
    />
  );
}

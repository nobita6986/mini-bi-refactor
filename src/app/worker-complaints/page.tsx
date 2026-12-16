import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { InternalWorkerComplaintsWorkspace } from "@/components/worker-complaints/internal-worker-complaints-workspace";
import { decideSessionPageAccess } from "@/lib/auth/session-page-access";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import {
  resolveActorForRequest,
  resolveWorkerComplaintsAccessForRequest,
} from "@/lib/navigation/resolve-nav-actor";
import { createProjectHubRepository } from "@/lib/project-hub/project-hub-repository";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Khiếu nại NLĐ",
};

export default async function InternalWorkerComplaintsPage() {
  await connection();
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    notFound();
  }

  const actor = await resolveActorForRequest().catch(() => null);
  const sessionDecision = decideSessionPageAccess(actor);
  if (sessionDecision === "REDIRECT_LOGIN") {
    redirect("/login?next=%2Fworker-complaints");
  }
  if (sessionDecision === "ACCOUNT_UNAVAILABLE") {
    return <AccountUnavailable />;
  }
  if (sessionDecision === "TEMPORARY_UNAVAILABLE" || !actor?.ok) {
    return <TemporaryUnavailable />;
  }

  const partnerBlock = resolveInternalBiPartnerBlock(actor);
  if (partnerBlock === "REDIRECT_CHANGE_PASSWORD") {
    redirect("/partner/change-password");
  }
  if (partnerBlock === "ACCESS_DENIED" || actor.actor.worker_account !== undefined) {
    return <AccessDenied />;
  }

  const access = await resolveWorkerComplaintsAccessForRequest().catch(() => null);
  if (!access) {
    return <TemporaryUnavailable />;
  }
  if (!access.can_view) {
    return <AccessDenied />;
  }

  const projectListOutcome = await createProjectHubRepository()
    .listProjects({
      auth_subject: actor.actor.auth_subject,
      app_user_id: actor.actor.app_user_id,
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
    .catch(() => null);

  const allowedPmProjects = access.can_view_hr_bod_only
    ? null
    : new Set(access.managed_project_ids);
  const projectMap = new Map<string, string>();
  if (projectListOutcome?.ok) {
    for (const p of projectListOutcome.data.items) {
      if (allowedPmProjects && !allowedPmProjects.has(p.project_id)) continue;
      projectMap.set(p.project_id, p.display_name || p.project_id);
    }
  }
  if (allowedPmProjects) {
    for (const pid of allowedPmProjects) {
      if (!projectMap.has(pid)) projectMap.set(pid, pid);
    }
  }
  const initialProjects = Array.from(projectMap.entries())
    .map(([project_id, display_name]) => ({ project_id, display_name }))
    .sort((a, b) => a.display_name.localeCompare(b.display_name, "vi"));

  return (
    <InternalWorkerComplaintsWorkspace
      initialAccess={access}
      initialProjects={initialProjects}
    />
  );
}

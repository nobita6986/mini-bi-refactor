import { redirect } from "next/navigation";
import { connection } from "next/server";

import { ApprovalWorkflowBuilder } from "@/components/approvals/approval-workflow-builder";
import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import type {
  ApprovalAssigneeDirectory,
  ApprovalTemplate,
  ApprovalWorkflowVersion,
} from "@/lib/approvals/contract";
import { createApprovalRepository } from "@/lib/approvals/repository";
import { createProjectHubRepository } from "@/lib/project-hub/project-hub-repository";
import { decideSessionPageAccess } from "@/lib/auth/session-page-access";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Cấu hình phê duyệt động",
};

const EMPTY_DIRECTORY: ApprovalAssigneeDirectory = {
  users: [],
  groups: [],
  module_roles: [],
  departments: [],
};

export default async function AdminApprovalsPage() {
  await connection();

  const actor = await resolveActorForRequest().catch(() => null);
  switch (decideSessionPageAccess(actor)) {
    case "REDIRECT_LOGIN":
      redirect("/login?next=/admin/approvals");
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable />;
    case "ALLOW":
      break;
  }

  if (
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
  const repo = createApprovalRepository();
  const accessOutcome = await repo.getActorAccess(actorRef).catch(() => null);

  if (!accessOutcome) {
    return <TemporaryUnavailable />;
  }
  if (!accessOutcome.ok) {
    return accessOutcome.code === "APPROVAL_FORBIDDEN" ? (
      <AccessDenied />
    ) : (
      <TemporaryUnavailable />
    );
  }
  if (!accessOutcome.data.can_config_workflows) {
    return <AccessDenied />;
  }

  const projectHubRepo = createProjectHubRepository();
  const [templatesOutcome, directoryOutcome, projectsOutcome] = await Promise.all([
    repo.listTemplates({ ...actorRef, include_inactive: true }).catch(() => null),
    repo.listAssigneeDirectory(actorRef).catch(() => null),
    projectHubRepo
      .listProjects({
        ...actorRef,
        search: null,
        lifecycle_group: "ACTIVE",
        priority_level: null,
        province_id: null,
        industrial_park_id: null,
        manager_recruiter_id: null,
        accountant_user_id: null,
        missing_gps_only: false,
        only_my_projects: false,
        limit: 100,
        offset: 0,
      })
      .catch(() => null),
  ]);

  const initialTemplates: ApprovalTemplate[] =
    templatesOutcome?.ok ? templatesOutcome.data : [];
  const initialDirectory: ApprovalAssigneeDirectory =
    directoryOutcome?.ok ? directoryOutcome.data : EMPTY_DIRECTORY;
  const initialProjects = (projectsOutcome?.ok ? projectsOutcome.data.items : [])
    .map((p) => ({
      project_id: p.project_id,
      display_name: p.display_name,
    }))
    .sort((a, b) => a.display_name.localeCompare(b.display_name, "vi"));

  let initialVersions: ApprovalWorkflowVersion[] = [];
  const defaultTemplate =
    initialTemplates.find((t) => t.is_active) ?? initialTemplates[0] ?? null;
  if (defaultTemplate) {
    const versionsOutcome = await repo
      .listTemplateVersions({
        ...actorRef,
        template_id: defaultTemplate.template_id,
      })
      .catch(() => null);
    if (versionsOutcome?.ok) {
      initialVersions = versionsOutcome.data.versions;
    }
  }

  return (
    <ApprovalWorkflowBuilder
      initialTemplates={initialTemplates}
      initialDirectory={initialDirectory}
      initialVersions={initialVersions}
      initialProjects={initialProjects}
    />
  );
}

/**
 * P3-W06A R1 — Request-scoped actor resolution cho page + layout.
 *
 * Muc tieu:
 * - Moi request chi thuc hien mot chuoi Supabase getUser + actor repository
 *   resolution, duoc chia se giua layout (AppShell) va page (route access).
 * - React `cache()` (RSC) dam bao request-scoped: moi render pass goi
 *   resolver 1 lan, nhung request tiep theo van resolve lai (khong leak
 *   actor qua user).
 * - Tuyet doi KHONG dung `unstable_cache` (cross-request) cho actor — do
 *   la PII + role decision, phai theo user hien tai.
 *
 * Refs:
 * - node_modules/next/dist/docs/01-app/02-guides/caching-without-cache-components.md
 *   (React cache: request-scoped memoization).
 * - src/lib/auth/direct-entry-session.ts (Supabase client + resolveActor).
 * - src/lib/auth/direct-entry-session-retry.ts (bounded retry H07).
 *
 * Layout goi `resolveNavActorForAppShell()` de lay `NavActorProjection`;
 * page goi `resolveActorForRequest()` de lay `ActorResolution` day du cho
 * route access decision. Ca hai cung share cache key (request-scoped).
 *
 * Dashboard may opt into resolving the minimal nav actor for Admin even if
 * Direct Entry UI is disabled; direct-entry layouts retain the old skip.
 */

import "server-only";

import { cache } from "react";

import {
  EMPTY_CHANGE_REQUEST_HISTORICAL_PROBE,
  probeHistoricalChangeRequestAccess,
  type ChangeRequestHistoricalAccessProbe,
  type WorkReportAssignmentAccessStatus,
} from "@/lib/auth/direct-entry-page-access";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { resolveSessionWithBoundedRetry } from "@/lib/auth/direct-entry-session-retry";
import { createApprovalRepository } from "@/lib/approvals/repository";
import { checkBranchNavAccess } from "@/lib/branches/branch-repository";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { createChangeRequestReadRepository } from "@/lib/direct-entry/change-request-read-repository";
import { createCrmRepository } from "@/lib/crm/crm-repository";
import { createLeaveRepository } from "@/lib/leave/leave-repository";
import { createSalaryAdvanceRepository } from "@/lib/salary-advance/salary-advance-repository";
import { createVendorFinanceRepository } from "@/lib/vendor-finance/vendor-finance-repository";
import { createAssignmentRepository } from "@/lib/work-reports/assignment-repository";
import { createSubmissionRepository } from "@/lib/work-reports/submission-repository";
import { createWorkerAttendanceRepository } from "@/lib/worker-attendance/repository";
import { createWorkerComplaintsRepository } from "@/lib/worker-complaints/repository";
import type { WorkerComplaintBiAccess } from "@/lib/worker-complaints/contract";
import { createWorkerNotificationsRepository } from "@/lib/worker-notifications/repository";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";
import type { ActorResolution } from "@/lib/auth/direct-entry-v2";
import {
  adminAuthorityNavPredicate,
  branchesNavPredicate,
  hasActiveDepartmentHeadRole,
  type NavActorProjection,
  salaryAdvanceNavPredicate,
  vendorFinanceRecordNavPredicate,
  workReportAssignmentPredicate,
  workReportsNavPredicate,
} from "@/lib/navigation/registry-capability";

/**
 * Request-scoped resolver: tra ve `ActorResolution` day du (goc tu
 * `resolveDirectEntrySession`).
 *
 * - Request dau tien trong mot render pass goi getDirectEntryActor +
 *   resolveActor + (H07) bounded retry.
 * - Lan goi tiep theo trong cung render pass (layout + page) tra ve
 *   cung ket qua (React cache).
 * - Request moi bat dau render pass moi → resolver chay lai, khong
 *   share actor giua user (React cache khong persist qua request).
 */
export const resolveActorForRequest = cache(
  async (): Promise<ActorResolution> => {
    const result = await resolveSessionWithBoundedRetry(() =>
      getDirectEntryActor(createDirectEntryActorRepository(), {
        cookieWriteMode: "read-only",
      }));
    return result.actor;
  },
);

/**
 * Request-scoped nav projection (chỉ capabilities + scopes.kind).
 *
 * Predicate trong `registry-capability.ts` chi dung `capabilities` + `scopes.kind`
 * (xem `decideNavEntryVisibility`, `directEntryNavPredicate`,
 *  `adminAuthorityNavPredicate`). `app_user_id` chi duoc dung server-side de
 * probe nghia vu dang hieu luc; van bi loai khoi projection tra cho nav.
 *
 * - Tra ve `null` neu actor resolution fail (UNAUTHENTICATED, ...) hoac
 *   ca Direct Entry va Admin nav deu khong duoc yeu cau.
 * - Tra ve projection neu actor OK.
 * - Cung dung React cache nhu `resolveActorForRequest` de tranh duplicate
 *   getUser + repository resolution.
 */
export const resolveChangeRequestHistoricalAccessForRequest = cache(
  async (): Promise<ChangeRequestHistoricalAccessProbe> => {
    const actor = await resolveActorForRequest();
    if (!actor.ok) {
      return EMPTY_CHANGE_REQUEST_HISTORICAL_PROBE;
    }
    const repository = createChangeRequestReadRepository();
    return probeHistoricalChangeRequestAccess({
      auth_subject: actor.actor.auth_subject,
      app_user_id: actor.actor.app_user_id,
      listChangeRequests: (query) => repository.listChangeRequests(query),
    });
  },
);

export const resolveVendorFinanceAccessForRequest = cache(
  async (): Promise<{
    can_view: boolean;
    can_record: boolean;
    can_reconcile: boolean;
    can_manage_project_assignments: boolean;
  }> => {
    const actor = await resolveActorForRequest();
    if (!actor.ok) {
      return {
        can_view: false,
        can_record: false,
        can_reconcile: false,
        can_manage_project_assignments: false,
      };
    }
    try {
      const access = await createVendorFinanceRepository().getActorAccess({
        auth_subject: actor.actor.auth_subject,
        app_user_id: actor.actor.app_user_id,
      });
      if (access.ok && access.data.can_view) {
        return {
          can_view: true,
          can_record: access.data.can_record,
          can_reconcile: access.data.can_reconcile,
          can_manage_project_assignments: access.data.can_manage_project_assignments,
        };
      }
    } catch {
      // Fail closed without disrupting AppShell rendering.
    }
    return {
      can_view: false,
      can_record: false,
      can_reconcile: false,
      can_manage_project_assignments: false,
    };
  },
);

export const resolveLeaveManagementAccessForRequest = cache(
  async (): Promise<{
    canAccess: boolean;
    canApproveRequests: boolean;
    canManageConfig: boolean;
    canViewMonthlyReport: boolean;
    pendingApprovalCount: number;
  } | null> => {
    const actor = await resolveActorForRequest();
    if (!actor.ok) {
      return null;
    }
    try {
      const repository = createLeaveRepository();
      const access = await repository.getActorAccess({
        auth_subject: actor.actor.auth_subject,
        app_user_id: actor.actor.app_user_id,
      });
      if (access.ok) {
        let pendingApprovalCount = 0;
        if (
          access.data.can_approve_requests &&
          typeof repository.listApprovalInbox === "function"
        ) {
          try {
            const inbox = await repository.listApprovalInbox({
              auth_subject: actor.actor.auth_subject,
              app_user_id: actor.actor.app_user_id,
              status_filter: "PENDING",
              limit: 1,
              offset: 0,
            });
            const total = inbox.ok ? inbox.data?.total : 0;
            if (typeof total === "number" && Number.isFinite(total) && total > 0) {
              pendingApprovalCount = Math.trunc(total);
            }
          } catch {
            // Fail closed to 0 badge count without disrupting AppShell rendering.
          }
        }
        return {
          canAccess: access.data.can_access,
          canApproveRequests: access.data.can_approve_requests === true,
          canManageConfig: access.data.can_manage_config,
          canViewMonthlyReport: access.data.can_view_monthly_report,
          pendingApprovalCount,
        };
      }
    } catch {
      // Fail closed without disrupting AppShell rendering.
    }
    return null;
  },
);

export const resolveSalaryAdvanceAccessForRequest = cache(
  async (): Promise<{
    canAccess: boolean;
  } | null> => {
    const actor = await resolveActorForRequest();
    if (!actor.ok) {
      return null;
    }
    try {
      const access = await createSalaryAdvanceRepository().getActorAccess({
        auth_subject: actor.actor.auth_subject,
        app_user_id: actor.actor.app_user_id,
      });
      if (access.ok) {
        const canAccess = Boolean(
          access.data.can_access &&
            (access.data.is_project_manager ||
              access.data.is_project_accountant ||
              access.data.is_disbursing_accountant ||
              access.data.is_supervisory_viewer)
        );
        return { canAccess };
      }
    } catch {
      // Fail closed without disrupting AppShell rendering.
    }
    return null;
  },
);

export type WorkReportAssignmentAccessProbe = {
  status: WorkReportAssignmentAccessStatus;
  hasAssignmentAccess: boolean;
};

/**
 * WP8D-2 R1: Request-scoped read-only server projection for effective `report_assign`
 * authority (including delegated `report_assign` without expanding `effective_grants`,
 * preserving WP5 R3 and the 12/13-key actor RPC contract).
 *
 * The boolean RPC keeps expected denials out of the data-reading path.
 * Direct authority and Full Admin still short-circuit here.
 */
export const resolveWorkReportAssignmentAccessForRequest = cache(
  async (): Promise<WorkReportAssignmentAccessProbe> => {
    try {
      const actor = await resolveActorForRequest();
      if (!actor.ok) {
        return { status: "denied", hasAssignmentAccess: false };
      }
      if (workReportAssignmentPredicate(actor.actor)) {
        return { status: "allowed", hasAssignmentAccess: true };
      }
      const access = await createAssignmentRepository().hasAssignmentAccess({
        auth_subject: actor.actor.auth_subject,
        app_user_id: actor.actor.app_user_id,
      });
      if (access.ok && typeof access.data === "boolean") {
        return { status: access.data ? "allowed" : "denied", hasAssignmentAccess: access.data };
      }
      if (!access.ok && access.kind === "denied") {
        return { status: "denied", hasAssignmentAccess: false };
      }
      return { status: "unavailable", hasAssignmentAccess: false };
    } catch {
      // Fail closed without disrupting AppShell rendering.
      return { status: "unavailable", hasAssignmentAccess: false };
    }
  },
);

export const resolveWorkReportShellActorForRequest = cache(
  async (): Promise<NavActorProjection | null> => {
    const actor = await resolveActorForRequest();
    if (!actor.ok) return null;
    const projection: NavActorProjection = {
      capabilities: actor.actor.capabilities,
      scopes: actor.actor.scopes.map((scope) => ({ kind: scope.kind })),
      ...(actor.actor.effective_grants !== undefined
        ? { effective_grants: actor.actor.effective_grants }
        : {}),
      ...(actor.actor.effective_report_review_scopes !== undefined
        ? { effective_report_review_scopes: actor.actor.effective_report_review_scopes }
        : {}),
    };
    if (
      process.env.WORK_REPORTS_API_ENABLED === "true" &&
      !workReportAssignmentPredicate(projection)
    ) {
      const assignmentAccess = await resolveWorkReportAssignmentAccessForRequest();
      if (assignmentAccess.hasAssignmentAccess) {
        projection.hasWorkReportAssignmentAccess = true;
      }
    }
    return projection;
  },
);

export const resolveWorkReportObligationsAccessForRequest = cache(
  async (): Promise<{
    hasActiveObligations: boolean;
  }> => {
    const actor = await resolveActorForRequest();
    if (!actor.ok) {
      return { hasActiveObligations: false };
    }
    try {
      const probe = await createSubmissionRepository().hasActiveObligations({
        auth_subject: actor.actor.auth_subject,
        app_user_id: actor.actor.app_user_id,
      });
      if (probe.ok && probe.data.has_active_obligations) {
        return { hasActiveObligations: true };
      }
    } catch {
      // Fail closed without disrupting AppShell rendering.
    }
    return { hasActiveObligations: false };
  },
);

export const resolveWorkerAttendanceReportAccessForRequest = cache(
  async (): Promise<{ canAccess: boolean } | null> => {
    if (
      process.env.DIRECT_ENTRY_API_ENABLED !== "true" ||
      process.env.WORKER_ATTENDANCE_ENABLED !== "true"
    ) {
      return { canAccess: false };
    }
    const actor = await resolveActorForRequest();
    if (!actor.ok) {
      return { canAccess: false };
    }
    try {
      const access = await createWorkerAttendanceRepository().hasReconciliationAccess({
        auth_subject: actor.actor.auth_subject,
        app_user_id: actor.actor.app_user_id,
      });
      if (access.ok) {
        return { canAccess: access.data === true };
      }
      if (access.kind === "db_rejected") {
        return { canAccess: false };
      }
    } catch {
      // Fail closed without disrupting AppShell rendering.
    }
    return null;
  },
);

export const resolveCrmAccessForRequest = cache(
  async (): Promise<{
    canAccess: boolean;
    canOperateLeads: boolean;
    canManageCrm: boolean;
    canAdminCrm?: boolean;
    canResolveDisputes: boolean;
    canViewBodAnalytics: boolean;
    isBranchScopedManager?: boolean;
    managedBranchIds?: string[];
    managedBranches?: Array<{
      branch_id: string;
      branch_code: string;
      display_name: string;
    }>;
  }> => {
    const actor = await resolveActorForRequest();
    if (
      !actor.ok ||
      actor.actor.enabled !== true ||
      actor.actor.partner_account !== undefined ||
      actor.actor.worker_account !== undefined
    ) {
      return {
        canAccess: false,
        canOperateLeads: false,
        canManageCrm: false,
        canAdminCrm: false,
        canResolveDisputes: false,
        canViewBodAnalytics: false,
        isBranchScopedManager: false,
        managedBranchIds: [],
        managedBranches: [],
      };
    }
    try {
      const access = await createCrmRepository().getActorAccess({
        auth_subject: actor.actor.auth_subject,
        app_user_id: actor.actor.app_user_id,
      });
      if (access.ok && access.data.can_access) {
        return {
          canAccess: true,
          canOperateLeads: access.data.can_operate_leads,
          canManageCrm: access.data.can_manage_crm,
          canAdminCrm: access.data.can_admin_crm,
          canResolveDisputes: Boolean(
            access.data.can_resolve_disputes ?? access.data.can_manage_crm,
          ),
          canViewBodAnalytics: access.data.can_view_bod_analytics,
          isBranchScopedManager: Boolean(access.data.is_branch_scoped_manager),
          managedBranchIds: access.data.managed_branch_ids ?? [],
          managedBranches: access.data.managed_branches ?? [],
        };
      }
    } catch {
      // Fail closed without disrupting AppShell rendering.
    }
    return {
      canAccess: false,
      canOperateLeads: false,
      canManageCrm: false,
      canAdminCrm: false,
      canResolveDisputes: false,
      canViewBodAnalytics: false,
      isBranchScopedManager: false,
      managedBranchIds: [],
      managedBranches: [],
    };
  },
);

export const resolveApprovalConfigAccessForRequest = cache(
  async (): Promise<{
    canConfigWorkflows: boolean;
    canViewBranchFinance: boolean;
  }> => {
    const actor = await resolveActorForRequest();
    if (
      !actor.ok ||
      actor.actor.enabled !== true ||
      actor.actor.partner_account !== undefined ||
      actor.actor.worker_account !== undefined
    ) {
      return { canConfigWorkflows: false, canViewBranchFinance: false };
    }
    try {
      const access = await createApprovalRepository().getActorAccess({
        auth_subject: actor.actor.auth_subject,
        app_user_id: actor.actor.app_user_id,
      });
      return {
        canConfigWorkflows: access.ok && access.data.can_config_workflows === true,
        canViewBranchFinance:
          access.ok &&
          (access.data.is_full_admin === true ||
            access.data.is_bod_approver === true ||
            access.data.is_finance_reviewer === true),
      };
    } catch {
      return { canConfigWorkflows: false, canViewBranchFinance: false };
    }
  },
);

export const resolveBranchNavAccessForRequest = cache(
  async (): Promise<{ canAccess: boolean }> => {
    const actor = await resolveActorForRequest();
    if (
      !actor.ok ||
      actor.actor.enabled !== true ||
      actor.actor.partner_account !== undefined ||
      actor.actor.worker_account !== undefined
    ) {
      return { canAccess: false };
    }
    const canAccess = await checkBranchNavAccess({
      authSubject: actor.actor.auth_subject,
      appUserId: actor.actor.app_user_id,
    }).catch(() => false);
    return { canAccess: canAccess === true };
  },
);

export const resolveWorkdayPayrollAccessForRequest = cache(
  async (): Promise<{ canAccess: boolean }> => {
    const actor = await resolveActorForRequest();
    if (
      !actor.ok ||
      actor.actor.enabled !== true ||
      actor.actor.partner_account !== undefined ||
      actor.actor.worker_account !== undefined
    ) {
      return { canAccess: false };
    }
    try {
      const access = await createWorkdayPayrollRepository().getActorAccess({
        auth_subject: actor.actor.auth_subject,
        app_user_id: actor.actor.app_user_id,
      });
      return {
        canAccess: Boolean(
          access.ok &&
            (access.data.can_manage_payroll ||
              access.data.can_read_all_projects ||
              access.data.allowed_project_ids.length > 0),
        ),
      };
    } catch {
      return { canAccess: false };
    }
  },
);

export const resolveWorkerComplaintsAccessForRequest = cache(
  async (): Promise<WorkerComplaintBiAccess | null> => {
    const actor = await resolveActorForRequest();
    if (
      !actor.ok ||
      actor.actor.enabled !== true ||
      actor.actor.partner_account !== undefined ||
      actor.actor.worker_account !== undefined
    ) {
      return {
        can_view: false,
        can_manage: false,
        can_view_hr_bod_only: false,
        can_escalate_to_hr_bod: false,
        can_view_referrals: false,
        managed_project_ids: [],
      };
    }
    try {
      const access = await createWorkerComplaintsRepository().getBiAccess({
        auth_subject: actor.actor.auth_subject,
        app_user_id: actor.actor.app_user_id,
      });
      if (access.ok) {
        return access.data;
      }
      if (access.code === "WORKER_COMPLAINT_FORBIDDEN") {
        return {
          can_view: false,
          can_manage: false,
          can_view_hr_bod_only: false,
          can_escalate_to_hr_bod: false,
          can_view_referrals: false,
          managed_project_ids: [],
        };
      }
    } catch {
      // Fail closed without disrupting AppShell rendering.
    }
    return null;
  },
);

export const resolveWorkerReferralsAccessForRequest = cache(
  async (): Promise<{ canAccess: boolean } | null> => {
    const access = await resolveWorkerComplaintsAccessForRequest();
    if (!access) {
      return null;
    }
    return {
      canAccess:
        access.can_view_referrals === true ||
        (access.can_view_referrals === undefined && access.can_view_hr_bod_only === true),
    };
  },
);

export const resolveWorkerNotificationsAccessForRequest = cache(
  async (): Promise<{ canAccess: boolean } | null> => {
    const actor = await resolveActorForRequest();
    if (
      !actor.ok ||
      actor.actor.enabled !== true ||
      actor.actor.partner_account !== undefined ||
      actor.actor.worker_account !== undefined
    ) {
      return { canAccess: false };
    }
    try {
      const access = await createWorkerNotificationsRepository().adminListFilterOptions({
        auth_subject: actor.actor.auth_subject,
        app_user_id: actor.actor.app_user_id,
      });
      if (access.ok) {
        return { canAccess: true };
      }
      if (access.code === "WORKER_NOTIF_FORBIDDEN") {
        return { canAccess: false };
      }
    } catch {
      // Fail closed without disrupting AppShell rendering.
    }
    return null;
  },
);

export const resolveNavActorForAppShell = cache(
  async (input: {
    directEntryEnabled: boolean;
    adminNavigationEnabled?: boolean;
  }): Promise<NavActorProjection | null> => {
    if (!input.directEntryEnabled && !input.adminNavigationEnabled) {
      return null;
    }
    const actor = await resolveActorForRequest();
    if (!actor.ok) return null;
    if (actor.actor.worker_account) {
      const workerAttendanceFlag =
        process.env.WORKER_PORTAL_ATTENDANCE_ENABLED?.trim().toLowerCase();
      return {
        capabilities: [],
        scopes: [],
        worker_account: {
          account_state: actor.actor.worker_account.account_state,
          must_change_password: actor.actor.worker_account.must_change_password,
        },
        workerAttendanceEnabled:
          workerAttendanceFlag === "true" || workerAttendanceFlag === "1",
      };
    }
    if (actor.actor.partner_account) {
      return {
        capabilities: [],
        scopes: [],
        partner_account: {
          partner_kind: actor.actor.partner_account.partner_kind,
          must_change_password:
            actor.actor.partner_account.must_change_password ||
            actor.actor.partner_account.account_state === "ACTIVE_MUST_CHANGE_PASSWORD",
        },
      };
    }
    const projection: NavActorProjection & {
      effective_report_review_scopes?: typeof actor.actor.effective_report_review_scopes;
    } = {
      capabilities: actor.actor.capabilities,
      scopes: actor.actor.scopes.map((scope) => ({ kind: scope.kind })),
      ...(actor.actor.effective_grants !== undefined
        ? { effective_grants: actor.actor.effective_grants }
        : {}),
      ...(actor.actor.effective_report_review_scopes !== undefined
        ? { effective_report_review_scopes: actor.actor.effective_report_review_scopes }
        : {}),
      ...(actor.actor.allowed_worker_tabs !== undefined
        ? { allowed_worker_tabs: actor.actor.allowed_worker_tabs }
        : {}),
      hasAttendanceDepartmentHeadAccess: hasActiveDepartmentHeadRole(actor.actor),
    };
    const workReportsEnabled = process.env.WORK_REPORTS_API_ENABLED === "true";
    const directEntryApiEnabled = process.env.DIRECT_ENTRY_API_ENABLED === "true";
    const workerAttendanceReportEnabled =
      directEntryApiEnabled && process.env.WORKER_ATTENDANCE_ENABLED === "true";
    const needAssignmentProbe = workReportsEnabled && !workReportAssignmentPredicate(projection);
    const needObligationsProbe = workReportsEnabled && !workReportsNavPredicate(projection);

    const [
      workReportProbes,
      vfinAccess,
      leaveAccess,
      salaryAdvanceAccess,
      workerAttendanceAccess,
      crmAccess,
      approvalConfigAccess,
      workdayPayrollAccess,
      workerComplaintsAccess,
      workerNotificationsAccess,
      branchNavAccess,
    ] = await Promise.all([
      (async () => {
        const assignmentAccess = needAssignmentProbe
          ? await resolveWorkReportAssignmentAccessForRequest()
          : null;
        if (assignmentAccess?.hasAssignmentAccess) {
          projection.hasWorkReportAssignmentAccess = true;
        }
        // Short-circuit obligations if delegated assignment access already opened Work Reports.
        const obligations =
          needObligationsProbe && !workReportsNavPredicate(projection)
            ? await resolveWorkReportObligationsAccessForRequest()
            : null;
        return { obligations };
      })(),
      directEntryApiEnabled && !vendorFinanceRecordNavPredicate(projection)
        ? resolveVendorFinanceAccessForRequest()
        : Promise.resolve(null),
      directEntryApiEnabled
        ? resolveLeaveManagementAccessForRequest()
        : Promise.resolve(null),
      directEntryApiEnabled && !salaryAdvanceNavPredicate(projection)
        ? resolveSalaryAdvanceAccessForRequest()
        : Promise.resolve(null),
      workerAttendanceReportEnabled
        ? resolveWorkerAttendanceReportAccessForRequest()
        : Promise.resolve(null),
      directEntryApiEnabled
        ? resolveCrmAccessForRequest()
        : Promise.resolve(null),
      (directEntryApiEnabled || input.adminNavigationEnabled) &&
      !adminAuthorityNavPredicate(projection)
        ? resolveApprovalConfigAccessForRequest()
        : Promise.resolve(null),
      directEntryApiEnabled && !adminAuthorityNavPredicate(projection)
        ? resolveWorkdayPayrollAccessForRequest()
        : Promise.resolve(null),
      directEntryApiEnabled && !adminAuthorityNavPredicate(projection)
        ? resolveWorkerComplaintsAccessForRequest()
        : Promise.resolve(null),
      directEntryApiEnabled && !adminAuthorityNavPredicate(projection)
        ? resolveWorkerNotificationsAccessForRequest()
        : Promise.resolve(null),
      (directEntryApiEnabled || input.adminNavigationEnabled) &&
      !branchesNavPredicate(projection)
        ? resolveBranchNavAccessForRequest()
        : Promise.resolve(null),
    ]);

    if (workReportProbes.obligations?.hasActiveObligations) {
      projection.hasWorkReportObligations = true;
    }
    if (vfinAccess?.can_view) {
      projection.hasVendorFinanceAccess = true;
      if (vfinAccess.can_record) {
        projection.hasVendorFinanceRecordAccess = true;
      }
      if (vfinAccess.can_reconcile) {
        projection.hasVendorFinanceReconcileAccess = true;
      }
    }
    if (leaveAccess) {
      if (leaveAccess.canAccess) {
        projection.hasLeaveManagementAccess = true;
        projection.hasLeaveAdminAccess =
          leaveAccess.canManageConfig || leaveAccess.canViewMonthlyReport;
      }
      if (leaveAccess.canApproveRequests) {
        projection.hasLeaveApprovalAccess = true;
        if (leaveAccess.pendingApprovalCount > 0) {
          projection.pendingLeaveApprovalCount = leaveAccess.pendingApprovalCount;
        }
      }
    }
    if (salaryAdvanceAccess?.canAccess) {
      projection.hasSalaryAdvanceAccess = true;
    }
    if (workerAttendanceAccess?.canAccess) {
      projection.hasWorkerAttendanceReportAccess = true;
    }
    if (crmAccess?.canAccess) {
      projection.hasCrmAccess = true;
      if (crmAccess.canOperateLeads) {
        projection.hasCrmOperateAccess = true;
      }
      if (crmAccess.canManageCrm) {
        projection.hasCrmManagementAccess = true;
      }
      if (crmAccess.canResolveDisputes) {
        projection.hasCrmDisputeResolveAccess = true;
      }
      if (crmAccess.canViewBodAnalytics) {
        projection.hasCrmBodAnalyticsAccess = true;
      }
    }
    if (approvalConfigAccess?.canConfigWorkflows) {
      projection.hasApprovalConfigAdminAccess = true;
    }
    if (approvalConfigAccess?.canViewBranchFinance) {
      projection.hasBranchFinanceAccess = true;
    }
    if (workdayPayrollAccess?.canAccess) {
      projection.hasWorkdayPayrollAccess = true;
    }
    if (workerComplaintsAccess?.can_view) {
      projection.hasWorkerComplaintsAccess = true;
    }
    if (
      workerComplaintsAccess?.can_view_referrals === true ||
      (workerComplaintsAccess?.can_view_referrals === undefined &&
        workerComplaintsAccess?.can_view_hr_bod_only === true)
    ) {
      projection.hasWorkerReferralsAccess = true;
    }
    if (workerNotificationsAccess?.canAccess) {
      projection.hasWorkerNotificationsAccess = true;
    }
    if (branchNavAccess?.canAccess) {
      projection.hasBranchHubAccess = true;
    }
    return projection;
  },
);

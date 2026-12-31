/**
 * P3-W06A — Capability projection cho navigation.
 *
 * Nguyên tắc (P2-P3 R00 §Reuse matrix + P3-C01 §2.1/§2.1a):
 * - Tái sử dụng `CAPABILITIES` từ src/lib/auth/direct-entry-v2.ts.
 * - Tái sử dụng `DirectEntryActor` shape từ cùng module (đã được `actorProjection`
 *   trong auth-session-core.ts sanitize trước khi lộ ra client).
 * - Không tạo role engine mới: mỗi entry khai báo `capability` metadata
 *   (đã có sẵn trong registry), nav chỉ hỏi "actor có ít nhất một token trong
 *   entry's predicate không?".
 * - Direct Entry nav entry có `capability: "entry_admin"` đại diện cho
 *   "một trong entry_own | entry_team | entry_admin" (registry.ts giải thích).
 *   T1A biến metadata tĩnh đó thành pure predicate resolve từ session thật.
 * - Full Admin authority rule (P3-C01 §2.1a) là AND của `entry_admin` ∧
 *   `recruiter_master_manage` ∧ `team_master_manage` cùng effective all scope.
 * - Catalog operator authority yêu cầu `catalog_master_manage` cùng effective all scope.
 *
 * Tách thành file riêng để:
 * - test thuần với `node:test` (registry.ts chỉ phụ thuộc React, file này thuần).
 * - page boundary (server component) import thẳng — không phải build module mới.
 */

import {
  normalizeAllowedWorkerOperationsTabs,
  type AssignedRoleSummary,
  type Capability,
  type PairedEffectiveGrant,
  type PartnerKind,
  type WorkerOperationsTabId,
} from "../auth/direct-entry-v2.ts";

export type NavPartnerAccountProjection = {
  partner_kind: PartnerKind;
  must_change_password: boolean;
};

export type NavWorkerAccountProjection = {
  account_state?: string;
  must_change_password?: boolean;
};

/** Subset các field mà nav cần từ actor projection. */
export type NavActorProjection = {
  capabilities: readonly Capability[];
  scopes: readonly { kind: "own" | "team" | "all" }[];
  effective_grants?: readonly PairedEffectiveGrant[];
  effective_report_review_scopes?: readonly { kind: "all" | "team"; team_id?: string | null; label?: string }[];
  hasHistoricalChangeRequests?: boolean;
  hasWorkReportObligations?: boolean;
  hasWorkReportAssignmentAccess?: boolean;
  hasVendorFinanceAccess?: boolean;
  hasVendorFinanceRecordAccess?: boolean;
  hasVendorFinanceReconcileAccess?: boolean;
  hasLeaveManagementAccess?: boolean;
  hasLeaveApprovalAccess?: boolean;
  pendingLeaveApprovalCount?: number;
  hasLeaveAdminAccess?: boolean;
  hasSalaryAdvanceAccess?: boolean;
  hasAttendanceDepartmentHeadAccess?: boolean;
  hasWorkerAttendanceReportAccess?: boolean;
  hasCrmAccess?: boolean;
  hasCrmOperateAccess?: boolean;
  hasCrmManagementAccess?: boolean;
  hasCrmDisputeResolveAccess?: boolean;
  hasCrmBodAnalyticsAccess?: boolean;
  hasApprovalConfigAdminAccess?: boolean;
  hasWorkdayPayrollAccess?: boolean;
  hasWorkerComplaintsAccess?: boolean;
  hasWorkerReferralsAccess?: boolean;
  hasWorkerNotificationsAccess?: boolean;
  hasBranchHubAccess?: boolean;
  hasBranchFinanceAccess?: boolean;
  allowed_worker_tabs?: readonly WorkerOperationsTabId[];
  partner_account?: NavPartnerAccountProjection | null;
  worker_account?: NavWorkerAccountProjection | null;
  workerAttendanceEnabled?: boolean;
};

function isInternalBiActor(actor: NavActorProjection): boolean {
  return !actor.partner_account && !actor.worker_account;
}

/** Predicate phụ thuộc entry — registry.ts có metadata `capability`. */
export type NavCapabilityPredicate = (actor: NavActorProjection) => boolean;

/** Bộ token "một trong" mà registry metadata `entry_admin` đại diện. */
const DIRECT_ENTRY_ENTRY_CAPABILITIES: readonly Capability[] = [
  "entry_own",
  "entry_team",
  "entry_admin",
];

/** Direct Entry: actor phải có ít nhất một trong entry_own (@ OWN|ALL) | entry_team (@ CONTEXT_TEAM|ALL) | entry_admin (@ ALL). */
export const directEntryNavPredicate: NavCapabilityPredicate = (actor) => {
  if (!isInternalBiActor(actor)) return false;
  if (actor.effective_grants !== undefined) {
    return (
      hasNavOwnCapability(actor, "entry_own") ||
      hasNavAllCapability(actor, "entry_own") ||
      hasNavTeamCapability(actor, "entry_team") ||
      hasNavAllCapability(actor, "entry_team") ||
      hasNavAllCapability(actor, "entry_admin")
    );
  }
  return (
    Array.isArray(actor.capabilities) &&
    actor.capabilities.some((capability) =>
      DIRECT_ENTRY_ENTRY_CAPABILITIES.includes(capability),
    )
  );
};

/** Admin authority rule (P3-C01 §2.1a): AND của 3 token ở scope `all`. */
export const ADMIN_AUTHORITY_CAPABILITIES: readonly Capability[] = [
  "entry_admin",
  "recruiter_master_manage",
  "team_master_manage",
];

function hasNavOwnCapability(actor: NavActorProjection, capability: Capability): boolean {
  if (actor.effective_grants !== undefined) {
    if (!Array.isArray(actor.effective_grants)) return false;
    return actor.effective_grants.some(
      (grant) =>
        grant !== null &&
        typeof grant === "object" &&
        grant.capability === capability &&
        grant.scope_kind === "OWN" &&
        (grant.scope_id === null || grant.scope_id === undefined),
    );
  }
  return Array.isArray(actor.capabilities) && actor.capabilities.includes(capability);
}

function hasStrictNavPairedAll(actor: NavActorProjection, capability: Capability): boolean {
  if (!Array.isArray(actor.effective_grants)) return false;
  return actor.effective_grants.some(
    (grant) =>
      grant !== null &&
      typeof grant === "object" &&
      grant.capability === capability &&
      grant.scope_kind === "ALL" &&
      (grant.scope_id === null || grant.scope_id === undefined),
  );
}

function hasNavAllCapability(actor: NavActorProjection, capability: Capability): boolean {
  if (actor.effective_grants !== undefined) {
    return hasStrictNavPairedAll(actor, capability);
  }
  return (
    Array.isArray(actor.scopes) &&
    Array.isArray(actor.capabilities) &&
    actor.scopes.some((scope) => scope?.kind === "all") &&
    actor.capabilities.includes(capability)
  );
}

export const adminAuthorityNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  ADMIN_AUTHORITY_CAPABILITIES.every((required) => hasNavAllCapability(actor, required));

/** Narrow catalog authority shared by Admin and Accounting (WP5B-2 paired @ ALL when effective_grants is present). */
export const catalogOperatorNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  hasNavAllCapability(actor, "catalog_master_manage");

/** Shared external portal account provisioning authority (`worker_account_provision` or `vendor_account_provision` @ ALL). */
export const externalAccountProvisionerNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (hasNavAllCapability(actor, "vendor_account_provision") ||
    hasNavAllCapability(actor, "worker_account_provision"));

/** Security administration remains limited to the canonical Full Admin triple. */
export const adminSecurityNavPredicate = adminAuthorityNavPredicate;

export type ReviewHoldAuthorityActor =
  | NavActorProjection
  | {
      capabilities: readonly string[];
      scopes: readonly { kind: string }[];
      effective_grants?: readonly {
        capability: string;
        scope_kind: string;
        scope_id?: string | null;
      }[];
      partner_account?: NavPartnerAccountProjection | null;
      worker_account?: NavWorkerAccountProjection | null;
    };

/**
 * Mirrors SQL `worker_identity__internal_assert_review_hold_ops`:
 * Full Admin (`adminSecurityNavPredicate`) OR paired `ALL` grant on
 * `entry_admin` | `entry_privileged_edit` | `change_review`.
 */
export function canManageWorkerReviewHolds(
  actor: ReviewHoldAuthorityActor | null | undefined,
): boolean {
  if (!actor) return false;
  const normalized = actor as NavActorProjection;
  if (!isInternalBiActor(normalized)) return false;
  return (
    adminSecurityNavPredicate(normalized) ||
    hasNavAllCapability(normalized, "entry_admin") ||
    hasNavAllCapability(normalized, "entry_privileged_edit") ||
    hasNavAllCapability(normalized, "change_review")
  );
}

/** Admin area catalog tabs remain available to catalog operators or Full Admin. */
export const adminAreaNavPredicate: NavCapabilityPredicate = (actor) =>
  catalogOperatorNavPredicate(actor) || adminSecurityNavPredicate(actor);

/** Vendor catalog & account provisioning tab admits catalog operators, Full Admin, or external account provisioners. */
export const vendorCatalogNavPredicate: NavCapabilityPredicate = (actor) =>
  adminAreaNavPredicate(actor) || externalAccountProvisionerNavPredicate(actor);

/** The company-wide worker edit history is a separate, explicitly granted Group A paired authority. */
export const workerEditHistoryNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  hasStrictNavPairedAll(actor, "worker_edit_history_view");

/**
 * Canonical Full Admin or BoD executive authority (paired `@ ALL` when `effective_grants` is provided,
 * with legacy `{ capabilities, scopes }` fallback for un-migrated Group B/C/WP6 test actors):
 * - Full Admin triple (`entry_admin` + `recruiter_master_manage` + `team_master_manage` @ `all`), OR
 * - `entry_privileged_edit` (Direct Entry / P3.1 BoD executive capability) @ `all`, OR
 * - BOTH `report_analytics_view` AND `report_view` (Work Reports F0 §2 BoD executive bundle) @ `all`.
 *
 * Used for Provinces & Industrial Parks catalog (`/admin/catalog/provinces`, `/admin/catalog/industrial-parks`)
 * and global attendance admin configuration / branch / slot-policy surfaces.
 */
export const recruitmentLocationCatalogNavPredicate: NavCapabilityPredicate = (actor) => {
  if (!isInternalBiActor(actor)) return false;
  if (adminSecurityNavPredicate(actor)) return true;
  if (hasNavAllCapability(actor, "entry_privileged_edit")) return true;
  return (
    hasNavAllCapability(actor, "report_analytics_view") &&
    hasNavAllCapability(actor, "report_view")
  );
};

export const attendanceFullAdminOrBodNavPredicate = recruitmentLocationCatalogNavPredicate;

/**
 * Strict Admin / BoD-only predicate for Permanent > 90 continuous days ON -> OFF audit.
 * Mirrors SQL `public.direct_entry__internal_is_admin_or_bod`:
 * - Full Admin triple (`adminSecurityNavPredicate`), OR
 * - `entry_admin` @ ALL, OR
 * - BoD executive signals (`hasCrmBodAnalyticsAccess` or `report_analytics_view` + `report_view` @ ALL).
 * Intentionally excludes Accounting (`entry_privileged_edit`), PM, Team Leader, and Recruiter.
 */
export const canAuditPermanentOver90dWorkers: NavCapabilityPredicate = (actor) => {
  if (!isInternalBiActor(actor)) return false;
  if (adminSecurityNavPredicate(actor)) return true;
  if (hasNavAllCapability(actor, "entry_admin")) return true;
  if (actor.hasCrmBodAnalyticsAccess === true) return true;
  return (
    hasNavAllCapability(actor, "report_analytics_view") &&
    hasNavAllCapability(actor, "report_view")
  );
};

const ATTENDANCE_TEAM_LEADER_REQUIRED_CAPABILITIES: readonly Capability[] = [
  "team_manager_assign",
  "report_view",
  "report_analytics_view",
];

/**
 * Pure check for an active contextual `DEPARTMENT_HEAD` assignment on a non-empty department scope.
 */
export function hasActiveDepartmentHeadRole(
  actor: { assigned_roles?: readonly AssignedRoleSummary[] } | null | undefined,
): boolean {
  return (actor?.assigned_roles ?? []).some(
    (role) =>
      role.role_code === "DEPARTMENT_HEAD" &&
      role.scope_kind === "CONTEXT_DEPARTMENT" &&
      typeof role.scope_id === "string" &&
      role.scope_id.trim().length > 0,
  );
}

/**
 * Canonical Team Leader bundle for viewing team-scoped attendance reports:
 * - When `effective_grants` is present: ALL 3 paired grants (`team_manager_assign`, `report_view`,
 *   `report_analytics_view`) on the SAME non-empty `CONTEXT_TEAM` `scope_id`.
 * - Legacy fallback (test actors without `effective_grants`): `team` scope + all 3 capabilities.
 * Database remains the final authority via `direct_entry_assert_team_leader_current_team`.
 */
export const attendanceTeamLeaderReportNavPredicate: NavCapabilityPredicate = (actor) => {
  if (Array.isArray(actor.effective_grants)) {
    const capabilitiesByTeamScope = new Map<string, Set<Capability>>();
    for (const grant of actor.effective_grants) {
      if (
        grant.scope_kind !== "CONTEXT_TEAM" ||
        typeof grant.scope_id !== "string" ||
        grant.scope_id.trim().length === 0
      ) {
        continue;
      }
      if (!ATTENDANCE_TEAM_LEADER_REQUIRED_CAPABILITIES.includes(grant.capability)) {
        continue;
      }
      const scopeId = grant.scope_id.trim();
      let caps = capabilitiesByTeamScope.get(scopeId);
      if (!caps) {
        caps = new Set<Capability>();
        capabilitiesByTeamScope.set(scopeId, caps);
      }
      caps.add(grant.capability);
      if (caps.size === ATTENDANCE_TEAM_LEADER_REQUIRED_CAPABILITIES.length) {
        return true;
      }
    }
    return false;
  }
  return (
    actor.scopes.some((scope) => scope.kind === "team") &&
    actor.capabilities.includes("team_manager_assign") &&
    actor.capabilities.includes("report_view") &&
    actor.capabilities.includes("report_analytics_view")
  );
};

/**
 * Department Head predicate for viewing department-scoped attendance reports:
 * accepts either the minimal server-projected boolean (`hasAttendanceDepartmentHeadAccess`)
 * or a full server actor carrying an active `DEPARTMENT_HEAD @ CONTEXT_DEPARTMENT` assignment.
 */
export const attendanceDepartmentHeadReportNavPredicate = (
  actor: NavActorProjection & { assigned_roles?: readonly AssignedRoleSummary[] },
): boolean =>
  actor.hasAttendanceDepartmentHeadAccess === true ||
  hasActiveDepartmentHeadRole(actor);

/**
 * Attendance report viewer predicate (`/admin/attendance`):
 * - Full Admin or BoD (`recruitmentLocationCatalogNavPredicate`), OR
 * - Canonical Team Leader bundle (`attendanceTeamLeaderReportNavPredicate`), OR
 * - Active Department Head (`attendanceDepartmentHeadReportNavPredicate`).
 */
export const attendanceReportNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (recruitmentLocationCatalogNavPredicate(actor) ||
    attendanceTeamLeaderReportNavPredicate(actor) ||
    attendanceDepartmentHeadReportNavPredicate(actor));

/**
 * Worker Attendance reconciliation report entry (`/attendance/workers`) for internal actors
 * granted DB reconciliation access (both HRP viewers and PM-only actors).
 */
export const workerAttendanceReportNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) && actor.hasWorkerAttendanceReportAccess === true;

/** Top-level Admin panel shell admits catalog operators, Full Admin, external account provisioners, Attendance Report readers (BoD or Team Leader), or Worker Edit History readers. */
export const adminPanelNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAreaNavPredicate(actor) ||
    externalAccountProvisionerNavPredicate(actor) ||
    attendanceReportNavPredicate(actor) ||
    workerEditHistoryNavPredicate(actor));

/**
 * P2.5-W06A-R1 / WP8B-1 / WP8C-1: Project Operations authority chinh xac theo DB W02
 * (direct_entry_assert_project_admin) = entry_admin paired @ ALL (khi co effective_grants)
 * hoac Team Leader contextual (`team_manager_assign` paired @ CONTEXT_TEAM).
 * KHONG yeu cau recruiter_master_manage/team_master_manage (RPC W02 khong yeu cau).
 * Dung CHUNG cho nav visibility va page decision.
 */
export const projectAdminNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (hasNavTeamCapability(actor, "team_manager_assign") ||
    hasNavAllCapability(actor, "entry_admin"));

/** Project Hub 360 (`/projects`): visible to all authenticated internal BI actors (never partner/worker accounts). */
export const projectHubNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor);

/** Approval Hub (`/approvals`): visible to all authenticated internal BI actors (never partner/worker accounts). */
export const approvalsNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor);

/**
 * P2.5-W06-R1: Worker Operations audience.
 *
 * Mo surface khi actor la mot trong:
 *  - (entry_admin | change_review) + effective all scope  → admin / BoD-Ke toan reviewer
 *  - change_request_create                                 → nguoi de xuat (PM qua assignment)
 *  - entry_own | entry_team | entry_admin                  → audience uploader hien huu
 * Reporting audience=all ma thieu capability KHONG mo (fail-closed).
 */
export const WORKER_OPERATIONS_ALL_CAPABILITIES: readonly Capability[] = [
  "entry_admin",
  "change_review",
];

/** scope=all tab + review queue: (entry_admin | change_review) + effective all scope (WP8C-1 paired @ ALL). */
export const workerOperationsAllScopePredicate: NavCapabilityPredicate = (actor) =>
  hasNavAllCapability(actor, "entry_admin") ||
  hasNavAllCapability(actor, "change_review");

/** Reviewer queue: change_review + effective all scope (khop W05 #55; WP8C-1 paired @ ALL). */
export const workerOperationsReviewPredicate: NavCapabilityPredicate = (actor) =>
  hasNavAllCapability(actor, "change_review");

/** Team tab visibility only; the directory RPC still checks current assignment per request (WP8C-1 paired @ CONTEXT_TEAM). */
export const workerOperationsTeamScopePredicate: NavCapabilityPredicate = (actor) =>
  hasNavTeamCapability(actor, "team_manager_assign");

export const workerOperationsNavPredicate: NavCapabilityPredicate = (actor) => {
  if (!isInternalBiActor(actor)) return false;
  if (resolveAllowedWorkerOperationsTabs(actor).length > 0) return true;
  if (workerOperationsAllScopePredicate(actor)) return true;
  if (
    hasNavOwnCapability(actor, "change_request_create") ||
    hasNavAllCapability(actor, "change_request_create")
  ) {
    return true;
  }
  if (workerOperationsTeamScopePredicate(actor)) return true;
  return directEntryNavPredicate(actor);
};

/**
 * Resolves the canonical ordered list of Worker Operations tabs (`uploader`, `recruited`, `managed`, `team`, `all`)
 * confirmed by `direct_entry_resolve_actor_context.allowed_worker_tabs`.
 * Fail-closed (`[]`) when `allowed_worker_tabs` is absent or empty; never guesses tab authority on the client/app layer.
 */
export function resolveAllowedWorkerOperationsTabs(
  actor: { allowed_worker_tabs?: readonly WorkerOperationsTabId[] | null } | null | undefined,
): readonly WorkerOperationsTabId[] {
  if (!actor || !Array.isArray(actor.allowed_worker_tabs)) return [];
  return normalizeAllowedWorkerOperationsTabs(actor.allowed_worker_tabs);
}

/**
 * Mirrors `direct_entry_input_catalog_unscoped_v42` capability requirement (`entry_create` OR `entry_own`)
 * so `/direct-entry/workers` does not fire an avoidable 403 to `GET /api/direct-entry/catalog` on mount.
 * Evaluates strictly from paired `effective_grants` when present (WP8C-1).
 */
export function canReadWorkerDirectoryCatalog(
  actor: {
    capabilities: readonly string[];
    effective_grants?: readonly PairedEffectiveGrant[];
  } | null | undefined,
): boolean {
  if (!actor) return false;
  if (actor.effective_grants !== undefined) {
    if (!Array.isArray(actor.effective_grants)) return false;
    return actor.effective_grants.some(
      (grant) =>
        grant !== null &&
        typeof grant === "object" &&
        ((grant.capability === "entry_create" || grant.capability === "entry_own") &&
          (grant.scope_kind === "OWN" || grant.scope_kind === "ALL") &&
          (grant.scope_id === null || grant.scope_id === undefined)),
    );
  }
  return (
    Array.isArray(actor.capabilities) &&
    (actor.capabilities.includes("entry_create") ||
      actor.capabilities.includes("entry_own"))
  );
}

/**
 * R2.2 / WP8C-1: Reviewer mode predicate cho module /direct-entry/change-requests.
 * Actor co tham quyen duyet khi co (entry_admin | change_review) @ all hoac team_manager_assign / change_review @ team.
 */
export const changeRequestsReviewerPredicate: NavCapabilityPredicate = (actor) =>
  workerOperationsAllScopePredicate(actor) ||
  workerOperationsTeamScopePredicate(actor) ||
  hasNavTeamCapability(actor, "change_review");

/**
 * R2.2 / WP8C-1: Proposer / history mode predicate cho module /direct-entry/change-requests.
 */
export const changeRequestsProposerPredicate: NavCapabilityPredicate = (actor) =>
  hasNavOwnCapability(actor, "change_request_create") ||
  hasNavAllCapability(actor, "change_request_create") ||
  directEntryNavPredicate(actor);

/**
 * R2.2: Navigation & default page predicate cho /direct-entry/change-requests.
 */
export const changeRequestsNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (changeRequestsReviewerPredicate(actor) ||
    changeRequestsProposerPredicate(actor) ||
    actor.hasHistoricalChangeRequests === true);

/**
 * WP8D-2: All 6 Work Reports predicates evaluate strictly from paired `effective_grants`
 * when present (`hasNavAllCapability` / `hasNavTeamCapability`), preserving canonical
 * Full Admin override (`adminAuthorityNavPredicate`) and server-projected review scopes
 * (`effective_report_review_scopes`), while preventing cross-scope escalation and
 * rejecting `own`-only `report_view` (matching SQL guards).
 */
export const workReportTemplateManagePredicate: NavCapabilityPredicate = (actor) =>
  adminAuthorityNavPredicate(actor) ||
  hasNavAllCapability(actor, "report_form_manage");

export const workReportAssignmentPredicate: NavCapabilityPredicate = (actor) =>
  actor.hasWorkReportAssignmentAccess === true ||
  adminAuthorityNavPredicate(actor) ||
  hasNavAllCapability(actor, "report_assign") ||
  hasNavTeamCapability(actor, "report_assign");

export const workReportViewPredicate: NavCapabilityPredicate = (actor) =>
  adminAuthorityNavPredicate(actor) ||
  hasNavAllCapability(actor, "report_view") ||
  hasNavTeamCapability(actor, "report_view");

export const workReportAnalyticsPredicate: NavCapabilityPredicate = (actor) =>
  adminAuthorityNavPredicate(actor) ||
  hasNavAllCapability(actor, "report_analytics_view") ||
  hasNavTeamCapability(actor, "report_analytics_view");

export const workReportReviewPredicate: NavCapabilityPredicate = (actor) =>
  adminAuthorityNavPredicate(actor) ||
  hasNavAllCapability(actor, "report_review") ||
  hasNavTeamCapability(actor, "report_review") ||
  (Array.isArray(actor.effective_report_review_scopes) &&
    actor.effective_report_review_scopes.some(
      (scope) =>
        scope !== null &&
        typeof scope === "object" &&
        (scope.kind === "all" ||
          (scope.kind === "team" &&
            typeof scope.team_id === "string" &&
            scope.team_id.trim().length > 0)),
    ));

export const workReportDelegationPredicate: NavCapabilityPredicate = (actor) =>
  adminAuthorityNavPredicate(actor) ||
  hasNavAllCapability(actor, "report_delegate") ||
  hasNavTeamCapability(actor, "report_delegate");

/**
 * WP13 W1: Canonical priority order for the single top-level "Quản lý báo cáo"
 * management destination. Priority #3 uses `analytics || view` to match
 * `decideWorkReportAnalyticsPageAccess` while keeping internal Analytics and
 * Submissions tabs/guards strictly independent (`view`-only mounts Submissions only).
 */
export const WORK_REPORT_MANAGEMENT_DESTINATIONS: ReadonlyArray<{
  readonly path:
    | "/work-reports/assignments"
    | "/work-reports/reviews"
    | "/work-reports/analytics"
    | "/work-reports/templates"
    | "/work-reports/delegations";
  readonly predicate: NavCapabilityPredicate;
}> = [
  { path: "/work-reports/assignments", predicate: workReportAssignmentPredicate },
  { path: "/work-reports/reviews", predicate: workReportReviewPredicate },
  {
    path: "/work-reports/analytics",
    predicate: (actor) =>
      workReportAnalyticsPredicate(actor) || workReportViewPredicate(actor),
  },
  { path: "/work-reports/templates", predicate: workReportTemplateManagePredicate },
  { path: "/work-reports/delegations", predicate: workReportDelegationPredicate },
];

export type WorkReportManagementPath =
  (typeof WORK_REPORT_MANAGEMENT_DESTINATIONS)[number]["path"];

/** Resolves the first authorized Work Reports management URL in W1 priority order, or null when none allowed. */
export function resolveWorkReportManagementPath(
  actor: NavActorProjection | null,
): WorkReportManagementPath | null {
  if (!actor) return null;
  for (const destination of WORK_REPORT_MANAGEMENT_DESTINATIONS) {
    if (destination.predicate(actor)) return destination.path;
  }
  return null;
}

export const workReportManagementNavPredicate: NavCapabilityPredicate = (actor) =>
  resolveWorkReportManagementPath(actor) !== null;

/** Staff access is projected by the server from an active obligation, never inferred from role/title. */
export const workReportsNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (actor.hasWorkReportObligations === true ||
    workReportManagementNavPredicate(actor));

function hasNavTeamCapability(actor: NavActorProjection, capability: Capability): boolean {
  if (actor.effective_grants !== undefined) {
    if (!Array.isArray(actor.effective_grants)) return false;
    return actor.effective_grants.some(
      (grant) =>
        grant !== null &&
        typeof grant === "object" &&
        grant.capability === capability &&
        grant.scope_kind === "CONTEXT_TEAM" &&
        typeof grant.scope_id === "string" &&
        grant.scope_id.trim().length > 0,
    );
  }
  return (
    Array.isArray(actor.scopes) &&
    Array.isArray(actor.capabilities) &&
    actor.scopes.some((scope) => scope?.kind === "team") &&
    actor.capabilities.includes(capability)
  );
}

/**
 * WP8B-2: Offboarding report visibility predicate (paired when `effective_grants` is present):
 * - Full Admin triple paired at `ALL`, OR
 * - BoD `entry_privileged_edit` paired at `ALL` (report-only BoD remains excluded), OR
 * - Team Leader `team_manager_assign` paired on a non-empty `CONTEXT_TEAM` scope.
 * Database (`direct_entry_offboarding_authority`) remains final authority.
 */
export const workforceOffboardingNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) ||
    hasNavAllCapability(actor, "entry_privileged_edit") ||
    hasNavTeamCapability(actor, "team_manager_assign"));

/**
 * VFIN-01 / VFIN-02: Vendor Finance navigation predicate (fail-closed).
 * Accepts:
 *  1. Canonical Full Admin (`entry_admin` + `recruiter_master_manage` + `team_master_manage` @ `all`);
 *  2. Server-probed active membership in immutable `system_key = 'ACCOUNTING'` department or
 *     narrow VFIN global role (`hasVendorFinanceAccess === true` / `hasVendorFinanceRecordAccess === true` /
 *     `hasVendorFinanceReconcileAccess === true`, never synthesized into actor grants);
 *  3. Direct VFIN capability grant (`vendor_finance_view` | `vendor_finance_record`) with effective `all` scope.
 * `catalog_master_manage`, `team_manager_assign`, `entry_admin` alone, Work Reports capabilities,
 * and retired `payment_view` / `payment_edit` never open Vendor Finance.
 */
export const vendorFinanceNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) ||
    actor.hasVendorFinanceAccess === true ||
    actor.hasVendorFinanceRecordAccess === true ||
    actor.hasVendorFinanceReconcileAccess === true ||
    hasNavAllCapability(actor, "vendor_finance_view") ||
    hasNavAllCapability(actor, "vendor_finance_record"));

/** VFIN-01 / VFIN-02: Record/mutation predicate (excludes BoD view-only & narrow reconcilers). */
export const vendorFinanceRecordNavPredicate: NavCapabilityPredicate = (actor) =>
  adminAuthorityNavPredicate(actor) ||
  actor.hasVendorFinanceRecordAccess === true ||
  hasNavAllCapability(actor, "vendor_finance_record");

/** VFIN-02: Narrow reconcile predicate (includes `GLOBAL_RECONCILER` and `CASH_HOLDER` without requiring `can_record`). */
export const vendorFinanceReconcileNavPredicate: NavCapabilityPredicate = (actor) =>
  vendorFinanceRecordNavPredicate(actor) ||
  actor.hasVendorFinanceReconcileAccess === true;

/** VFIN-02: Full Admin governance predicate for project accountant assignments, Vendor-Project links & global roles. */
export const vendorFinanceAdminNavPredicate: NavCapabilityPredicate = adminAuthorityNavPredicate;

/**
 * WP2 Leave Management navigation predicate:
 * Opens for Canonical Full Admin or server-verified personal employee / leave operator / approver / HR report viewer
 * (`hasLeaveManagementAccess === true`, excluding shared non-employee accounts).
 */
export const leaveManagementNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) || actor.hasLeaveManagementAccess === true);

export const leaveApprovalsNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) && actor.hasLeaveApprovalAccess === true;

export const leaveAdminNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) ||
    actor.hasLeaveAdminAccess === true);

export const recruitmentPostsNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor);

export const bulletinsNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor);

export const cccdReviewNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor);

export const workReportAnalyticsNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (workReportAnalyticsPredicate(actor) || workReportViewPredicate(actor));

export const adminPermissionGroupsNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (Array.isArray(actor.effective_grants)
    ? ADMIN_AUTHORITY_CAPABILITIES.every((required) => hasStrictNavPairedAll(actor, required))
    : adminSecurityNavPredicate(actor));

/**
 * W2S2 WP2 Salary Advance navigation predicate:
 * Opens for Canonical Full Admin, BoD (`entry_privileged_edit` @ `all` or
 * `report_analytics_view` + `report_view` @ `all`), or server-verified
 * Project Manager / Project Accountant / Supervisory Viewer (`hasSalaryAdvanceAccess === true`).
 */
export const salaryAdvanceNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) ||
    actor.hasSalaryAdvanceAccess === true ||
    hasNavAllCapability(actor, "entry_privileged_edit") ||
    (hasNavAllCapability(actor, "report_analytics_view") &&
      hasNavAllCapability(actor, "report_view")));

export const crmOperateNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) || actor.hasCrmOperateAccess === true);

export const crmManageNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) || actor.hasCrmManagementAccess === true);

export const crmManagementOrBodNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) ||
    actor.hasCrmManagementAccess === true ||
    actor.hasCrmDisputeResolveAccess === true ||
    actor.hasCrmBodAnalyticsAccess === true);

export const adminApprovalConfigNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) || actor.hasApprovalConfigAdminAccess === true);

export const branchesNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) ||
    attendanceFullAdminOrBodNavPredicate(actor) ||
    actor.hasBranchHubAccess === true);

export const branchFinanceNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) ||
    attendanceFullAdminOrBodNavPredicate(actor) ||
    actor.hasBranchFinanceAccess === true);

/** Assets & Warehouses (`/assets`) in Admin nav: visible only to actors with branch/warehouse/finance hub access (regular staff view/acknowledge their own CCDC in `/profile`). */
export const assetsNavPredicate: NavCapabilityPredicate = (actor) =>
  branchesNavPredicate(actor) || branchFinanceNavPredicate(actor);

export const workdayPayrollNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) || actor.hasWorkdayPayrollAccess === true);

export const workerComplaintsNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) || actor.hasWorkerComplaintsAccess === true);

export const workerReferralsNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) || actor.hasWorkerReferralsAccess === true);

export const workerNotificationsNavPredicate: NavCapabilityPredicate = (actor) =>
  isInternalBiActor(actor) &&
  (adminAuthorityNavPredicate(actor) || actor.hasWorkerNotificationsAccess === true);

/** Partner Portal predicates: isolated strictly to partner accounts (never worker accounts). */
export const partnerVendorNavPredicate: NavCapabilityPredicate = (actor) =>
  !actor.worker_account &&
  Boolean(actor.partner_account && actor.partner_account.partner_kind === "VENDOR");

export const partnerCollaboratorNavPredicate: NavCapabilityPredicate = (actor) =>
  !actor.worker_account &&
  Boolean(actor.partner_account && actor.partner_account.partner_kind === "COLLABORATOR");

export const partnerPortalNavPredicate: NavCapabilityPredicate = (actor) =>
  !actor.worker_account && Boolean(actor.partner_account);

const PARTNER_NAV_CAPABILITY_KEYS = new Set([
  "partner_vendor",
  "partner_collaborator",
  "partner_portal",
]);

/** Worker Portal predicates: isolated strictly to active worker accounts (voluntary password change). */
export const workerPortalNavPredicate: NavCapabilityPredicate = (actor) =>
  Boolean(
    !actor.partner_account &&
      actor.worker_account &&
      actor.worker_account.account_state !== "LOCKED" &&
      actor.worker_account.account_state !== "PROVISIONING",
  );

export const workerAttendanceNavPredicate: NavCapabilityPredicate = (actor) =>
  workerPortalNavPredicate(actor) && actor.workerAttendanceEnabled === true;

const WORKER_NAV_CAPABILITY_KEYS = new Set([
  "worker_portal",
  "worker_attendance",
]);

/** Bảng ánh xạ `entry.capability` metadata → predicate tương ứng. */
export const NAV_CAPABILITY_PREDICATES: Readonly<Record<string, NavCapabilityPredicate>> = {
  any: () => true,
  owner: adminAuthorityNavPredicate,
  admin_area: vendorCatalogNavPredicate,
  admin_security: adminSecurityNavPredicate,
  admin_permission_groups: adminPermissionGroupsNavPredicate,
  catalog_admin_area: adminAreaNavPredicate,
  recruitment_location_catalog: recruitmentLocationCatalogNavPredicate,
  vendor_catalog: vendorCatalogNavPredicate,
  worker_edit_history: workerEditHistoryNavPredicate,
  recruitment_posts: recruitmentPostsNavPredicate,
  bulletins: bulletinsNavPredicate,
  cccd_review: cccdReviewNavPredicate,
  attendance_report: attendanceReportNavPredicate,
  attendance_config: attendanceFullAdminOrBodNavPredicate,
  worker_attendance_report: workerAttendanceReportNavPredicate,
  finance: vendorFinanceNavPredicate,
  vendor_finance: vendorFinanceNavPredicate,
  leave: leaveManagementNavPredicate,
  leave_approvals: leaveApprovalsNavPredicate,
  attendance_explanations: leaveManagementNavPredicate,
  leave_admin: leaveAdminNavPredicate,
  salary_advances: salaryAdvanceNavPredicate,
  workday_payroll: workdayPayrollNavPredicate,
  worker_complaints: workerComplaintsNavPredicate,
  worker_referrals: workerReferralsNavPredicate,
  worker_notifications: workerNotificationsNavPredicate,
  hrp: directEntryNavPredicate,
  entry_own: directEntryNavPredicate,
  entry_team: directEntryNavPredicate,
  entry_admin: directEntryNavPredicate,
  project_admin: projectAdminNavPredicate,
  project_hub: projectHubNavPredicate,
  worker_operations: workerOperationsNavPredicate,
  change_requests: changeRequestsNavPredicate,
  work_reports: workReportsNavPredicate,
  work_report_management: workReportManagementNavPredicate,
  work_report_assignments: workReportAssignmentPredicate,
  work_report_reviews: workReportReviewPredicate,
  work_report_analytics: workReportAnalyticsNavPredicate,
  work_report_templates: workReportTemplateManagePredicate,
  work_report_delegations: workReportDelegationPredicate,
  approvals: approvalsNavPredicate,
  admin_approvals: adminApprovalConfigNavPredicate,
  branches: branchesNavPredicate,
  assets: assetsNavPredicate,
  branch_finance: branchFinanceNavPredicate,
  workforce_offboarding: workforceOffboardingNavPredicate,
  crm_operate: crmOperateNavPredicate,
  crm_manage: crmManageNavPredicate,
  crm_management_or_bod: crmManagementOrBodNavPredicate,
  partner_vendor: partnerVendorNavPredicate,
  partner_collaborator: partnerCollaboratorNavPredicate,
  partner_portal: partnerPortalNavPredicate,
  worker_portal: workerPortalNavPredicate,
  worker_attendance: workerAttendanceNavPredicate,
};

/** Resolver trung tâm — đảm bảo mỗi entry luôn có predicate. */
export function resolveNavCapabilityPredicate(
  capabilityKey: string,
): NavCapabilityPredicate {
  const predicate = NAV_CAPABILITY_PREDICATES[capabilityKey];
  if (predicate) return predicate;
  // Token không xác định → fail-closed: ẩn entry thay vì render với quyền ngầm định.
  return () => false;
}

/**
 * Quyết định một nav entry có được render cho actor này không.
 * Thuần, không phụ thuộc React, không đọc env.
 */
export function decideNavEntryVisibility(input: {
  capabilityKey: string;
  actor: NavActorProjection | null;
  viewport: "desktop" | "mobile";
  entryVisibleInViewport: boolean;
}): boolean {
  if (!input.entryVisibleInViewport) return false;
  // Actor chưa resolve (page chưa có session) hoặc resolve fail:
  // - `any` vẫn hiện (Dashboard).
  // - capability khác: ẩn cho tới khi actor OK.
  if (input.actor === null) {
    return input.capabilityKey === "any";
  }
  // Partner accounts NEVER see BI internal or Worker navigation entries.
  if (input.actor.partner_account) {
    if (!PARTNER_NAV_CAPABILITY_KEYS.has(input.capabilityKey)) {
      return false;
    }
  }
  // Worker accounts NEVER see BI internal or Partner navigation entries.
  if (input.actor.worker_account) {
    if (!WORKER_NAV_CAPABILITY_KEYS.has(input.capabilityKey)) {
      return false;
    }
  }
  return resolveNavCapabilityPredicate(input.capabilityKey)(input.actor);
}

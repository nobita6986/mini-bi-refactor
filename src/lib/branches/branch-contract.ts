export const BRANCH_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const BRANCH_CODE_PATTERN = /^[A-Z0-9][A-Z0-9._:-]{0,63}$/;

export const BRANCH_KINDS = ["HO", "BRANCH"] as const;
export type BranchKind = (typeof BRANCH_KINDS)[number];

export const BRANCH_LIFECYCLE_STATUSES = ["PREPARING", "ACTIVE", "PAUSED", "CLOSED"] as const;
export type BranchLifecycleStatus = (typeof BRANCH_LIFECYCLE_STATUSES)[number];

export const BRANCH_LIFECYCLE_GROUPS = ["ALL", "ACTIVE", "PREPARING", "PAUSED", "CLOSED"] as const;
export type BranchLifecycleGroup = (typeof BRANCH_LIFECYCLE_GROUPS)[number];

export type BranchViewerTier =
  | "EXECUTIVE"
  | "HR_OPERATOR"
  | "FINANCE"
  | "BRANCH_MANAGER"
  | "STAFF_DIRECTORY";

export const BRANCH_LEADER_ROLE_KINDS = ["MANAGER", "CUSTODIAN"] as const;
export type BranchLeaderRoleKind = (typeof BRANCH_LEADER_ROLE_KINDS)[number];

export const BRANCH_WAREHOUSE_KINDS = ["PHYSICAL", "DIGITAL", "MIXED"] as const;
export type BranchWarehouseKind = (typeof BRANCH_WAREHOUSE_KINDS)[number];

export const BRANCH_ATTACHMENT_CATEGORIES = [
  "EXTERIOR_PHOTO",
  "INTERIOR_PHOTO",
  "LEASE_CONTRACT",
  "BUSINESS_LICENSE",
  "FIRE_SAFETY",
  "HANDOVER_DOC",
  "INVOICE",
  "GENERAL",
] as const;
export type BranchAttachmentCategory = (typeof BRANCH_ATTACHMENT_CATEGORIES)[number];

export type BranchPersonSummary = {
  app_user_id: string;
  display_name: string;
  personnel_code: string | null;
  phone: string | null;
};

export type BranchProvinceOption = {
  province_id: string;
  code: string;
  name: string;
};

export type BranchLeaseSummary = {
  monthly_rent_vnd: number | null;
  lease_end_date: string | null;
};

export type BranchLeaseDetail = {
  landlord_name: string | null;
  landlord_phone: string | null;
  area_sqm: number | null;
  monthly_rent_vnd: number | null;
  deposit_vnd: number | null;
  start_date: string | null;
  end_date: string | null;
  payment_day: number | null;
};

export type BranchListItem = {
  branch_id: string;
  branch_code: string;
  display_name: string;
  branch_kind: BranchKind;
  lifecycle_status: BranchLifecycleStatus;
  active: boolean;
  address: string;
  province_id: string | null;
  province_name: string | null;
  phone: string;
  email: string;
  latitude: number | null;
  longitude: number | null;
  geofence_radius_meters: number;
  opened_on: string | null;
  closed_on: string | null;
  current_manager: BranchPersonSummary | null;
  assigned_staff_count: number;
  warehouse_count: number;
  linked_project_count: number;
  lease_summary: BranchLeaseSummary | null;
  version: number;
  updated_at: string;
};

export type BranchListKpis = {
  total_branches: number;
  active_branches: number;
  total_assigned_staff: number;
  total_linked_projects: number;
  total_warehouses: number;
};

export type BranchListViewer = {
  tier: BranchViewerTier;
  can_create_branch: boolean;
  can_view_lease: boolean;
  managed_branch_ids: string[];
};

export type BranchListResult = {
  viewer: BranchListViewer;
  kpis: BranchListKpis;
  provinces: BranchProvinceOption[];
  employee_options: BranchPersonSummary[];
  items: BranchListItem[];
};

export type BranchDetailPermissions = {
  tier: BranchViewerTier;
  can_view_full_tabs: boolean;
  can_edit_branch_master: boolean;
  can_edit_lease: boolean;
  can_edit_operational_notes: boolean;
  can_view_lease: boolean;
  can_manage_leaders: boolean;
  can_manage_staff_assignments: boolean;
  can_create_warehouse: boolean;
  can_edit_warehouse: boolean;
  can_link_projects: boolean;
  can_manage_attachments: boolean;
};

export type BranchProfileDetail = {
  branch_id: string;
  branch_code: string;
  display_name: string;
  branch_kind: BranchKind;
  lifecycle_status: BranchLifecycleStatus;
  active: boolean;
  address: string;
  province_id: string | null;
  province_name: string | null;
  phone: string;
  email: string;
  latitude: number | null;
  longitude: number | null;
  geofence_radius_meters: number;
  opened_on: string | null;
  closed_on: string | null;
  operational_notes: string;
  current_manager: BranchPersonSummary | null;
  lease: BranchLeaseDetail | null;
  version: number;
  created_at: string;
  updated_at: string;
  updated_by_display_name: string | null;
};

export type BranchLeaderAssignmentItem = {
  assignment_id: string;
  branch_id: string;
  app_user_id: string;
  display_name: string;
  personnel_code: string | null;
  phone: string | null;
  role_kind: BranchLeaderRoleKind;
  valid_from: string;
  valid_to: string | null;
  effective: boolean;
  note: string;
  revoked_at: string | null;
  revoke_reason: string | null;
  assigned_by_display_name: string | null;
  version: number;
  created_at: string;
};

export type BranchStaffAssignmentItem = {
  assignment_id: string;
  app_user_id: string;
  display_name: string;
  personnel_code: string | null;
  phone: string | null;
  valid_from: string;
  valid_to: string | null;
  effective: boolean;
  checked_in_today: boolean;
  version: number;
};

export type BranchLinkedProjectItem = {
  project_id: string;
  project_code: string;
  project_name: string;
  lifecycle_status: string;
  active_worker_count: number;
  open_post_count: number;
};

export type BranchProjectOption = {
  project_id: string;
  project_code: string;
  project_name: string;
  lifecycle_status: string;
  current_branch_id: string | null;
  current_branch_name: string | null;
};

export type BranchWarehouseItem = {
  warehouse_id: string;
  branch_id: string;
  warehouse_code: string;
  display_name: string;
  warehouse_kind: BranchWarehouseKind;
  is_default: boolean;
  custodian_app_user_id: string | null;
  custodian_display_name: string | null;
  address_or_location: string;
  notes: string;
  active: boolean;
  version: number;
  updated_at: string;
};

export type BranchAttachmentItem = {
  attachment_id: string;
  category: BranchAttachmentCategory;
  title: string;
  file_name: string;
  mime_type: "image/webp" | "application/pdf";
  byte_size: number;
  uploaded_by_display_name: string | null;
  created_at: string;
};

export type BranchTimelineEventItem = {
  event_id: string;
  event_kind: string;
  summary: string;
  payload: Record<string, unknown>;
  actor_display_name: string | null;
  occurred_at: string;
};

export type BranchDetailResult = {
  permissions: BranchDetailPermissions;
  profile: BranchProfileDetail;
  provinces: BranchProvinceOption[];
  employee_options: BranchPersonSummary[];
  leaders: BranchLeaderAssignmentItem[];
  staff: {
    active_assigned_count: number;
    checked_in_today_count: number;
    assignments: BranchStaffAssignmentItem[];
  };
  projects: {
    linked_projects: BranchLinkedProjectItem[];
    project_options: BranchProjectOption[];
  };
  warehouses: BranchWarehouseItem[];
  attachments: BranchAttachmentItem[];
  events: BranchTimelineEventItem[];
};

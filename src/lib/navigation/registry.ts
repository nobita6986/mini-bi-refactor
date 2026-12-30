/**
 * Navigation registry thuần (Server-safe, không 'use client').
 *
 * Mục đích:
 * - Đăng ký tất cả menu items mà App Shell render.
 * - Cung cấp metadata ổn định cho P1.6/P2/P3 (status, capability, visibility).
 * - Tách biệt "đăng ký" với "render" để có thể test thuần + filter ở client.
 *
 * Không phải authorization: `capability` chỉ là metadata, không thay thế RBAC.
 *
 * Current entries are filtered by viewport, feature availability and actor capability.
 * Pipeline Check (Google Sheets → n8n) đã được dự án loại bỏ và không còn
 * là product feature; route cũ vẫn được redirect server-side về /dashboard.
 */

import type { ComponentType, SVGProps } from "react";
import {
  ArrowLeftRight,
  Banknote,
  BarChart3,
  BellRing,
  Boxes,
  Briefcase,
  Building2,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Factory,
  FileCheck2,
  FileDiff,
  FileSpreadsheet,
  GitCompareArrows,
  History,
  KeyRound,
  Landmark,
  LayoutDashboard,
  LayoutTemplate,
  ListChecks,
  MapPin,
  MessageSquareWarning,
  MessagesSquare,
  Network,
  Newspaper,
  NotebookPen,
  Palette,
  PhoneCall,
  Receipt,
  ScanSearch,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Store,
  UserCheck,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";

import {
  DEFAULT_BI_BRAND_NAME,
  DEFAULT_BI_SHORT_NAME,
} from "../appearance/contract.ts";
import {
  decideNavEntryVisibility,
  resolveWorkReportManagementPath,
  type NavActorProjection,
} from "./registry-capability.ts";

export type NavBranding = {
  brandName?: string;
  shortName?: string;
};

/** Trạng thái vòng đời của một nav entry. */
export type NavStatus = "current" | "planned";

/**
 * Capability metadata cho nav registry; predicate thuần lọc theo actor đã resolve.
 */
export type NavCapability =
  | "any"
  | "owner"
  | "finance"
  | "vendor_finance"
  | "hrp"
  | "entry_own"
  | "entry_team"
  | "entry_admin"
  | "project_admin"
  | "project_hub"
  | "admin_area"
  | "admin_security"
  | "admin_permission_groups"
  | "catalog_admin_area"
  | "recruitment_location_catalog"
  | "vendor_catalog"
  | "worker_edit_history"
  | "recruitment_posts"
  | "bulletins"
  | "cccd_review"
  | "attendance_report"
  | "attendance_config"
  | "worker_attendance_report"
  | "worker_operations"
  | "change_requests"
  | "work_reports"
  | "work_report_management"
  | "work_report_assignments"
  | "work_report_reviews"
  | "work_report_analytics"
  | "work_report_templates"
  | "work_report_delegations"
  | "approvals"
  | "admin_approvals"
  | "branches"
  | "assets"
  | "branch_finance"
  | "workforce_offboarding"
  | "crm_operate"
  | "crm_manage"
  | "crm_management_or_bod"
  | "leave"
  | "leave_approvals"
  | "attendance_explanations"
  | "leave_admin"
  | "salary_advances"
  | "workday_payroll"
  | "worker_complaints"
  | "worker_referrals"
  | "worker_notifications"
  | "partner_vendor"
  | "partner_collaborator"
  | "partner_portal"
  | "worker_portal"
  | "worker_attendance";

/** Icon component type — accept cả LucideIcon và custom SVG component. */
export type NavIcon = LucideIcon | ComponentType<SVGProps<SVGSVGElement>>;

/** Visibility rules cho desktop navbar và mobile Sheet. */
export type NavVisibility = {
  desktop: boolean;
  mobile: boolean;
};

export type NavGroupId =
  | "recruitment"
  | "crm"
  | "attendance-leave"
  | "work"
  | "finance"
  | "admin"
  | "my-work";

export const NAV_GROUP_LABELS: Readonly<Record<NavGroupId, string>> = {
  recruitment: "Tuyển dụng",
  crm: "CRM",
  "attendance-leave": "Công & Phép",
  work: "Công việc",
  finance: "Tài chính",
  admin: "Quản trị",
  "my-work": "Công việc của tôi",
};

export type NavSubGroupId = "recruitment-catalog";

export const NAV_SUBGROUP_LABELS: Readonly<Record<NavSubGroupId, string>> = {
  "recruitment-catalog": "Danh mục tuyển dụng",
};

/** Một entry trong navigation registry. */
export type NavEntry = {
  /** Stable id — dùng làm React key và test selector. */
  id: string;
  /** Nhãn hiển thị (tiếng Việt). */
  label: string;
  /** Path mặc định trong App Router (e.g. "/dashboard" hoặc "/dashboard?tab=cccd-review"). */
  path: string;
  /** Các path chỉ khớp chính xác (không khớp nhánh con bất kỳ). */
  exactPaths?: readonly string[];
  /** Các nhánh path sở hữu bởi entry này (khớp chính xác hoặc prefix + "/"). Mặc định [path]. */
  matchPaths?: readonly string[];
  /** Mô tả ngắn cho a11y / tooltip. */
  description: string;
  /** Icon component từ lucide-react. */
  icon: NavIcon;
  /** Vòng đời. 'planned' KHÔNG render ở App Shell. */
  status: NavStatus;
  /** Capability metadata đối chiếu session đã resolve. */
  capability: NavCapability;
  /** Menu cha; entry vẫn được lọc quyền độc lập trước khi nhóm. */
  group?: NavGroupId;
  /** Nhóm phụ (non-clickable heading) bên trong dropdown cha. */
  subGroup?: NavSubGroupId;
  /** Visibility cho desktop + mobile. */
  visibility: NavVisibility;
};

export type NavMenuEntry = Pick<
  NavEntry,
  "id" | "label" | "path" | "group" | "subGroup"
> & {
  badgeCount?: number;
};

export type NavMenuNode =
  | { type: "entry"; entry: NavMenuEntry }
  | { type: "group"; id: NavGroupId; label: string; entries: NavMenuEntry[] };

/** Nhóm sau khi filter capability/feature flag, nên nhóm rỗng tự biến mất. */
export function groupNavEntries(entries: readonly NavMenuEntry[]): NavMenuNode[] {
  const result: NavMenuNode[] = [];
  for (const entry of entries) {
    if (!entry.group) {
      result.push({ type: "entry", entry });
      continue;
    }
    const group = result.find((item): item is Extract<NavMenuNode, { type: "group" }> =>
      item.type === "group" && item.id === entry.group
    );
    if (group) group.entries.push(entry);
    else result.push({
      type: "group",
      id: entry.group,
      label: NAV_GROUP_LABELS[entry.group],
      entries: [entry],
    });
  }
  return result;
}

/**
 * Registry nguồn — chỉ một chỗ để thêm/bớt menu.
 * Renderer (App Shell) chỉ map và filter; không hardcode nhãn ở component.
 */
export const NAV_ENTRIES: ReadonlyArray<NavEntry> = [
  // 1. Tổng quan (Level-1)
  {
    id: "dashboard",
    label: "Tổng quan",
    path: "/",
    exactPaths: ["/", "/crm"],
    matchPaths: ["/dashboard"],
    description: "Không gian làm việc trong ngày và báo cáo tổng quan tuyển dụng.",
    icon: LayoutDashboard,
    status: "current",
    capability: "any",
    visibility: { desktop: true, mobile: true },
  },

  // 2. Tuyển dụng
  {
    id: "direct-entry",
    label: "Nhập hồ sơ",
    path: "/direct-entry",
    description: `Nhập hồ sơ trực tiếp cho ${DEFAULT_BI_SHORT_NAME}: hồ sơ, thanh toán, tài liệu.`,
    icon: ClipboardList,
    status: "current",
    capability: "entry_admin",
    group: "recruitment",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "worker-operations",
    label: "Danh sách NLĐ",
    path: "/direct-entry/workers",
    description: "Tra cứu người lao động theo phạm vi nhập, tuyển và quản lý dự án.",
    icon: Users,
    status: "current",
    capability: "worker_operations",
    group: "recruitment",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "change-requests",
    label: "Yêu cầu chỉnh sửa hồ sơ",
    path: "/direct-entry/change-requests",
    description:
      "Theo dõi yêu cầu chỉnh sửa hồ sơ đã gửi, xử lý yêu cầu chờ duyệt theo thẩm quyền và tra cứu lịch sử.",
    icon: FileDiff,
    status: "current",
    capability: "change_requests",
    group: "recruitment",
    visibility: { desktop: false, mobile: false },
  },
  {
    id: "project-operations",
    label: "Dự án",
    path: "/projects",
    matchPaths: ["/projects", "/direct-entry/projects"],
    description: "Quản lý dự án và phân công quản lý dự án theo thẩm quyền.",
    icon: Building2,
    status: "current",
    capability: "project_hub",
    group: "recruitment",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "recruitment-posts",
    label: "Tin tuyển dụng",
    path: "/recruitment-posts",
    description: "Tra cứu tin tuyển dụng đang hiệu lực theo dự án, khu công nghiệp và hình thức tuyển dụng.",
    icon: ListChecks,
    status: "current",
    capability: "recruitment_posts",
    group: "recruitment",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "cccd-review",
    label: "Rà soát hồ sơ NLĐ",
    path: "/dashboard?tab=cccd-review",
    description: "Rà soát và xử lý thông tin CCCD/hồ sơ người lao động trong phạm vi quyền.",
    icon: ScanSearch,
    status: "current",
    capability: "cccd_review",
    group: "recruitment",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "worker-edit-history",
    label: "Lịch sử chỉnh sửa NLĐ",
    path: "/admin/worker-edit-history",
    description: "Tra cứu nhật ký chỉnh sửa hồ sơ người lao động toàn hệ thống.",
    icon: History,
    status: "current",
    capability: "worker_edit_history",
    group: "recruitment",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "worker-complaints",
    label: "Khiếu nại NLĐ",
    path: "/worker-complaints",
    description: "Tiếp nhận, phân luồng bảo mật và xử lý khiếu nại từ Người lao động.",
    icon: MessageSquareWarning,
    status: "current",
    capability: "worker_complaints",
    group: "recruitment",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "worker-referrals",
    label: "Giới thiệu NLĐ",
    path: "/worker-referrals",
    description: "Theo dõi lượt giới thiệu ứng viên từ Người lao động và liên kết CRM Leads.",
    icon: UserPlus,
    status: "current",
    capability: "worker_referrals",
    group: "recruitment",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "worker-notifications",
    label: "Thông báo App Việc làm",
    path: "/worker-notifications",
    description:
      "Soạn thảo, ước tính thiết bị, hẹn giờ và theo dõi hiệu quả thông báo đẩy cho người lao động trên App Việc làm.",
    icon: BellRing,
    status: "current",
    capability: "worker_notifications",
    group: "recruitment",
    visibility: { desktop: true, mobile: true },
  },
  // Sub-heading: Danh mục tuyển dụng
  {
    id: "catalog-personnel",
    label: "Hồ sơ tính công tuyển dụng",
    path: "/admin/catalog/personnel",
    description: "Quản lý danh mục hồ sơ tính công tuyển dụng.",
    icon: UserCheck,
    status: "current",
    capability: "catalog_admin_area",
    group: "recruitment",
    subGroup: "recruitment-catalog",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "catalog-teams",
    label: "Tổ đội",
    path: "/admin/catalog/teams",
    matchPaths: ["/admin/catalog/teams", "/admin/departments/?from=catalog-teams"],
    description: "Quản lý danh mục tổ đội tuyển dụng.",
    icon: Users,
    status: "current",
    capability: "catalog_admin_area",
    group: "recruitment",
    subGroup: "recruitment-catalog",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "catalog-labor-types",
    label: "Loại hình lao động",
    path: "/admin/catalog/labor-types",
    description: "Quản lý danh mục loại hình lao động.",
    icon: FileSpreadsheet,
    status: "current",
    capability: "catalog_admin_area",
    group: "recruitment",
    subGroup: "recruitment-catalog",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "catalog-provinces",
    label: "Tỉnh/Thành",
    path: "/admin/catalog/provinces",
    description: "Quản lý danh mục tỉnh/thành phố phục vụ tuyển dụng.",
    icon: MapPin,
    status: "current",
    capability: "recruitment_location_catalog",
    group: "recruitment",
    subGroup: "recruitment-catalog",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "catalog-industrial-parks",
    label: "Khu công nghiệp",
    path: "/admin/catalog/industrial-parks",
    description: "Quản lý danh mục khu công nghiệp theo tỉnh/thành.",
    icon: Factory,
    status: "current",
    capability: "recruitment_location_catalog",
    group: "recruitment",
    subGroup: "recruitment-catalog",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "catalog-project-team-scopes",
    label: "Phân công Dự án ↔ Tổ đội",
    path: "/admin/catalog/project-team-scopes",
    description: "Thiết lập phạm vi phân công giữa dự án và tổ đội tuyển dụng.",
    icon: GitCompareArrows,
    status: "current",
    capability: "admin_security",
    group: "recruitment",
    subGroup: "recruitment-catalog",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "catalog-vendors",
    label: "Vendor",
    path: "/admin/catalog/vendors",
    description: "Quản lý danh mục nhà cung cấp (Vendor) và tài khoản cổng đối tác.",
    icon: Store,
    status: "current",
    capability: "vendor_catalog",
    group: "recruitment",
    subGroup: "recruitment-catalog",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "catalog-collaborators",
    label: "CTV",
    path: "/admin/catalog/collaborators",
    description: "Quản lý danh mục cộng tác viên tuyển dụng.",
    icon: UserPlus,
    status: "current",
    capability: "catalog_admin_area",
    group: "recruitment",
    subGroup: "recruitment-catalog",
    visibility: { desktop: true, mobile: true },
  },

  // CRM
  {
    id: "crm-leads",
    label: "Hồ sơ & Chăm sóc",
    path: "/crm/leads",
    description: "Hàng chờ, hồ sơ chăm sóc ứng viên và chuyển đổi theo CCCD.",
    icon: PhoneCall,
    status: "current",
    capability: "crm_operate",
    group: "crm",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "crm-inbox",
    label: "Hộp thư OA & Fanpage",
    path: "/crm/inbox",
    description: "Hộp thư đa kênh Zalo OA và Facebook Fanpage, phân công và chuyển đổi ứng viên.",
    icon: MessagesSquare,
    status: "current",
    capability: "crm_operate",
    group: "crm",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "crm-management",
    label: "Quản lý CRM",
    path: "/crm/management",
    description: "Điều phối hàng chờ, đối soát chuyển đổi, cấu hình chính sách và phân tích CRM.",
    icon: SlidersHorizontal,
    status: "current",
    capability: "crm_management_or_bod",
    group: "crm",
    visibility: { desktop: true, mobile: true },
  },

  // 3. Công & Phép
  {
    id: "leave",
    label: "Nghỉ phép của tôi",
    path: "/leave",
    description: "Theo dõi quỹ phép cá nhân và tạo đơn xin nghỉ phép.",
    icon: CalendarDays,
    status: "current",
    capability: "leave",
    group: "attendance-leave",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "leave-approvals",
    label: "Duyệt phép",
    path: "/leave?tab=approvals",
    description: "Xem và phê duyệt đơn xin nghỉ phép thuộc phạm vi quản lý.",
    icon: CheckCircle2,
    status: "current",
    capability: "leave_approvals",
    group: "attendance-leave",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "attendance-explanations",
    label: "Giải trình chấm công",
    path: "/leave?tab=explanations",
    description: "Gửi và xử lý giải trình chấm công của nhân sự.",
    icon: MessageSquareWarning,
    status: "current",
    capability: "attendance_explanations",
    group: "attendance-leave",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "attendance-report",
    label: `Báo cáo chấm công ${DEFAULT_BI_SHORT_NAME}`,
    path: "/admin/attendance",
    description: `Tra cứu lịch sử check-in GPS, báo cáo tháng và báo cáo giải trình ${DEFAULT_BI_SHORT_NAME}.`,
    icon: CalendarDays,
    status: "current",
    capability: "attendance_report",
    group: "attendance-leave",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "worker-attendance-report",
    label: "Chấm công NLĐ",
    path: "/attendance/workers",
    description: "Theo dõi và đối soát lượt chấm công ca làm việc của Người lao động theo phạm vi được cấp.",
    icon: Clock,
    status: "current",
    capability: "worker_attendance_report",
    group: "attendance-leave",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "leave-admin",
    label: "Quản trị nghỉ phép",
    path: "/leave/admin",
    description: "Cấu hình chính sách, hồ sơ, số dư đầu kỳ và xem báo cáo nghỉ phép.",
    icon: CalendarDays,
    status: "current",
    capability: "leave_admin",
    group: "attendance-leave",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "attendance-config",
    label: "Cấu hình chấm công",
    path: "/admin/attendance/config",
    description: `Quản lý chi nhánh ${DEFAULT_BI_SHORT_NAME} và cấu hình tọa độ/khung giờ chấm công.`,
    icon: Settings,
    status: "current",
    capability: "attendance_config",
    group: "attendance-leave",
    visibility: { desktop: true, mobile: true },
  },

  // 4. Công việc
  {
    id: "work-reports",
    label: "Báo cáo của tôi",
    path: "/work-reports",
    exactPaths: ["/work-reports"],
    matchPaths: ["/work-reports/my-reports"],
    description: "Tạo, nộp và tra cứu báo cáo công việc cá nhân.",
    icon: NotebookPen,
    status: "current",
    capability: "work_reports",
    group: "work",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "work-report-assignments",
    label: "Giao báo cáo",
    path: "/work-reports/assignments",
    description: "Giao đợt báo cáo công việc và quản lý nhóm nhận báo cáo.",
    icon: ClipboardList,
    status: "current",
    capability: "work_report_assignments",
    group: "work",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "work-report-reviews",
    label: "Duyệt báo cáo",
    path: "/work-reports/reviews",
    description: "Kiểm tra và duyệt bài nộp báo cáo công việc.",
    icon: FileCheck2,
    status: "current",
    capability: "work_report_reviews",
    group: "work",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "work-report-analytics",
    label: "Theo dõi báo cáo",
    path: "/work-reports/analytics",
    description: "Theo dõi tiến độ tổng quan và bài nộp báo cáo công việc.",
    icon: BarChart3,
    status: "current",
    capability: "work_report_analytics",
    group: "work",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "work-report-templates",
    label: "Mẫu báo cáo",
    path: "/work-reports/templates",
    description: "Thiết kế và quản lý biểu mẫu báo cáo công việc.",
    icon: LayoutTemplate,
    status: "current",
    capability: "work_report_templates",
    group: "work",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "work-report-delegations",
    label: "Ủy quyền",
    path: "/work-reports/delegations",
    description: "Thiết lập ủy quyền giao và duyệt báo cáo công việc.",
    icon: ArrowLeftRight,
    status: "current",
    capability: "work_report_delegations",
    group: "work",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "bulletins",
    label: `Bản tin ${DEFAULT_BI_BRAND_NAME}`,
    path: "/bulletins",
    description: `Tra cứu kho bản tin ${DEFAULT_BI_BRAND_NAME} vĩnh viễn và quản trị xuất bản bản tin nội bộ.`,
    icon: Newspaper,
    status: "current",
    capability: "bulletins",
    group: "work",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "approvals",
    label: "Đề xuất & Phê duyệt",
    path: "/approvals",
    description:
      "Tạo đề xuất mới (mua sắm, công tác, thanh toán, cấp phát...) và phê duyệt tập trung cho nghỉ phép, giải trình công, ứng lương, khiếu nại và báo cáo.",
    icon: ClipboardCheck,
    status: "current",
    capability: "approvals",
    group: "work",
    visibility: { desktop: true, mobile: true },
  },

  // 5. Tài chính
  {
    id: "finance",
    label: "Công nợ đối tác",
    path: "/finance/vendors",
    matchPaths: [
      "/finance",
      "/finance/vendors",
      "/finance/opening-balance",
      "/finance/documents",
      "/finance/project-assignments",
    ],
    description:
      "Theo dõi công nợ, tạm ứng, sổ cái, đối soát và chứng từ tài chính đối tác theo quyền được máy chủ xác nhận.",
    icon: Receipt,
    status: "current",
    capability: "vendor_finance",
    group: "finance",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "finance-reports",
    label: "Báo cáo công nợ",
    path: "/finance/reports",
    description: "Xem báo cáo tổng hợp và đối soát công nợ đối tác.",
    icon: BarChart3,
    status: "current",
    capability: "vendor_finance",
    group: "finance",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "salary-advances",
    label: "Ứng lương NLĐ",
    path: "/salary-advances",
    description:
      "Tạo đề nghị ứng lương cho người lao động thuộc dự án, xử lý phê duyệt/từ chối và đối chiếu ảnh NLĐ nhận tiền mặt theo phân quyền máy chủ.",
    icon: Banknote,
    status: "current",
    capability: "salary_advances",
    group: "finance",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "workday-payroll",
    label: "Bảng công & Đối soát",
    path: "/finance/workday-payroll",
    description:
      "Tải lên bảng công chuẩn, chuẩn hóa ánh xạ công ty/nhân sự và tra cứu dữ liệu công phục vụ đối soát.",
    icon: FileSpreadsheet,
    status: "current",
    capability: "workday_payroll",
    group: "finance",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "branch-finance",
    label: "Tài chính chi nhánh",
    path: "/finance/branches",
    matchPaths: ["/finance/branches"],
    description:
      "So sánh thu – chi, P&L theo kỳ, chi phí vận hành và hiệu quả giữa Trụ sở chính (HO) và các chi nhánh.",
    icon: Landmark,
    status: "current",
    capability: "branch_finance",
    group: "finance",
    visibility: { desktop: true, mobile: true },
  },

  // 6. Quản trị
  {
    id: "admin-users",
    label: "Người dùng",
    path: "/admin/organization/persons",
    matchPaths: ["/admin/organization/persons", "/admin/access/accounts"],
    description: "Quản lý hồ sơ nhân sự, tài khoản và phân công trực tiếp.",
    icon: Users,
    status: "current",
    capability: "admin_security",
    group: "admin",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "admin-permission-groups",
    label: "Nhóm quyền",
    path: "/admin/access/groups",
    matchPaths: ["/admin/access/groups", "/admin/access/effective"],
    description: "Quản lý nhóm quyền và ma trận quyền hiệu lực.",
    icon: ShieldCheck,
    status: "current",
    capability: "admin_permission_groups",
    group: "admin",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "admin-departments",
    label: "Phòng ban",
    path: "/admin/departments",
    description: "Quản lý cơ cấu phòng ban và tổ đội trực thuộc.",
    icon: Network,
    status: "current",
    capability: "admin_security",
    group: "admin",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "admin-branches",
    label: "Chi nhánh",
    path: "/branches",
    matchPaths: ["/branches"],
    description: "Quản lý hồ sơ 360° Trụ sở chính (HO), các chi nhánh, Trưởng chi nhánh, kho và mặt bằng.",
    icon: Building2,
    status: "current",
    capability: "branches",
    group: "admin",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "assets",
    label: "Kho & Tài sản",
    path: "/assets",
    matchPaths: ["/assets"],
    description:
      "Quản lý kho chi nhánh, tài sản vật lý, SIM công vụ, bản quyền phần mềm và CCDC đang bàn giao cho cá nhân.",
    icon: Boxes,
    status: "current",
    capability: "assets",
    group: "admin",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "admin-settings-appearance",
    label: "Cài đặt",
    path: "/admin/settings/appearance",
    matchPaths: [
      "/admin/settings",
      "/admin/settings/appearance",
      "/admin/settings/portal-branding",
      "/admin/settings/maintenance",
    ],
    description: "Cấu hình thương hiệu, logo, favicon và bộ màu mặc định Web BI.",
    icon: Palette,
    status: "current",
    capability: "admin_permission_groups",
    group: "admin",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "admin-approvals",
    label: "Cấu hình phê duyệt",
    path: "/admin/approvals",
    description: "Thiết kế luồng node phê duyệt động và chạy thử định tuyến.",
    icon: SlidersHorizontal,
    status: "current",
    capability: "admin_approvals",
    group: "admin",
    visibility: { desktop: true, mobile: true },
  },

  // Partner / Collaborator Portal (untouched)
  {
    id: "partner-public-jobs",
    label: "Tin tuyển dụng",
    path: "/viec-lam",
    description: `Mở danh sách tin tuyển dụng công khai trên cổng Việc làm ${DEFAULT_BI_BRAND_NAME}.`,
    icon: ClipboardList,
    status: "current",
    capability: "partner_vendor",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "partner-recruitment",
    label: "Tuyển dụng của tôi",
    path: "/partner/recruitment",
    description: "Thống kê lượt tuyển dụng của Vendor theo dự án và theo thời gian.",
    icon: Briefcase,
    status: "current",
    capability: "partner_vendor",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "partner-workers",
    label: "Danh sách NLĐ",
    path: "/partner/workers",
    description: "Danh sách người lao động đã nộp do Vendor giới thiệu.",
    icon: Users,
    status: "current",
    capability: "partner_vendor",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "partner-finance",
    label: "Sổ công nợ",
    path: "/partner/finance",
    description: "Theo dõi công nợ, tạm ứng, lịch sử giao dịch và báo cáo tài chính theo tháng của Vendor / CTV.",
    icon: Receipt,
    status: "current",
    capability: "partner_portal",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "partner-profile",
    label: "Hồ sơ của tôi",
    path: "/partner/profile",
    matchPaths: ["/partner/profile", "/partner/change-password"],
    description: "Thông tin hồ sơ đối tác và bảo mật tài khoản cổng đối tác.",
    icon: UserCheck,
    status: "current",
    capability: "partner_collaborator",
    group: "my-work",
    visibility: { desktop: true, mobile: true },
  },

  // Worker Portal (untouched)
  {
    id: "worker-profile",
    label: "Hồ sơ của tôi",
    path: "/worker/profile",
    description: "Thông tin hồ sơ cá nhân chỉ đọc của Người lao động.",
    icon: UserCheck,
    status: "current",
    capability: "worker_portal",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "worker-history",
    label: "Lịch sử làm việc",
    path: "/worker/history",
    description: "Danh sách các đợt làm việc đã xác nhận và lịch sử chuyển dự án của Người lao động.",
    icon: History,
    status: "current",
    capability: "worker_portal",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "worker-account",
    label: "Tài khoản",
    path: "/worker/account",
    description: "Trạng thái tài khoản và đổi mật khẩu tự nguyện cho Người lao động.",
    icon: KeyRound,
    status: "current",
    capability: "worker_portal",
    visibility: { desktop: true, mobile: true },
  },
  {
    id: "worker-attendance",
    label: "Chấm công",
    path: "/worker/attendance",
    description: "Chấm công Đợt 2 dành cho Người lao động khi tính năng được mở.",
    icon: Clock,
    status: "current",
    capability: "worker_attendance",
    visibility: { desktop: true, mobile: true },
  },
];

/**
 * P2.5-W06A: moi route thuoc khu vực Direct Entry (ke ca /direct-entry/projects)
 * deu bi gate boi cung flag DIRECT_ENTRY_UI_ENABLED.
 */
export function isDirectEntryRoute(entry: NavEntry): boolean {
  return entry.path === "/direct-entry" || entry.path.startsWith("/direct-entry/");
}

/** Chỉ các entry hiện hành (status = 'current'). */
export const CURRENT_NAV_ENTRIES: ReadonlyArray<NavEntry> = NAV_ENTRIES.filter(
  (e) => e.status === "current"
);

/** Lọc theo viewport và cờ hiển thị server-side của Direct Entry. */
export function entriesForViewport(
  viewport: "desktop" | "mobile",
  directEntryEnabled: boolean,
): ReadonlyArray<NavEntry> {
  return CURRENT_NAV_ENTRIES.filter((entry) =>
    entry.visibility[viewport] && (!isDirectEntryRoute(entry) || directEntryEnabled)
  );
}

/**
 * Filter cùng registry theo viewport + capability predicate từ session thật.
 */
export function filterEntriesForActor(input: {
  viewport: "desktop" | "mobile";
  directEntryEnabled: boolean;
  actor: {
    capabilities: readonly string[];
    scopes: readonly { kind: "own" | "team" | "all" }[];
  } | null;
  decide: (entry: NavEntry) => boolean;
}): ReadonlyArray<NavEntry> {
  return CURRENT_NAV_ENTRIES.filter((entry) => {
    if (!entry.visibility[input.viewport]) return false;
    if (isDirectEntryRoute(entry) && !input.directEntryEnabled) return false;
    if (input.actor === null && entry.id !== "dashboard") return false;
    return input.decide(entry);
  });
}

/**
 * Chuyển danh sách NavEntry đã lọc thành payload serializable tối thiểu truyền xuống Client Nav.
 * Không bao giờ gửi grants, source IDs, capabilities, scopes hay PII xuống client.
 */
export function projectNavMenuEntries(
  entries: readonly NavEntry[],
  actor: NavActorProjection | null,
  branding?: NavBranding | null,
): NavMenuEntry[] {
  const workReportManagementPath = resolveWorkReportManagementPath(actor);
  const brandName = branding?.brandName?.trim() || DEFAULT_BI_BRAND_NAME;
  const shortName = branding?.shortName?.trim() || DEFAULT_BI_SHORT_NAME;
  const pendingLeaveApprovalCount =
    typeof actor?.pendingLeaveApprovalCount === "number" &&
    Number.isFinite(actor.pendingLeaveApprovalCount) &&
    actor.pendingLeaveApprovalCount > 0
      ? Math.trunc(actor.pendingLeaveApprovalCount)
      : undefined;

  return entries.map(({ id, label, path, group, subGroup }) => {
    const resolvedLabel =
      id === "attendance-report"
        ? `Báo cáo chấm công ${shortName}`
        : id === "bulletins"
          ? `Bản tin ${brandName}`
          : label;
    return {
      id,
      label: resolvedLabel,
      path:
        id === "work-report-management" && workReportManagementPath
          ? workReportManagementPath
          : path,
      group,
      ...(subGroup ? { subGroup } : {}),
      ...(id === "leave-approvals" && pendingLeaveApprovalCount !== undefined
        ? { badgeCount: pendingLeaveApprovalCount }
        : {}),
    };
  });
}

const BI_WORK_REPORTS_NAV_ENTRY_IDS = new Set([
  "work-reports",
  "work-report-assignments",
  "work-report-reviews",
  "work-report-analytics",
  "work-report-templates",
  "work-report-delegations",
]);

const BI_DIRECT_ENTRY_API_GATED_IDS = new Set([
  "crm-leads",
  "crm-inbox",
  "crm-management",
  "finance",
  "finance-reports",
  "leave",
  "leave-approvals",
  "attendance-explanations",
  "leave-admin",
  "salary-advances",
  "workday-payroll",
  "worker-complaints",
  "worker-referrals",
  "recruitment-posts",
  "bulletins",
]);

const BI_EXTERNAL_PORTAL_ENTRY_IDS = new Set([
  "partner-public-jobs",
  "partner-recruitment",
  "partner-workers",
  "partner-finance",
  "partner-profile",
  "worker-profile",
  "worker-history",
  "worker-account",
  "worker-attendance",
]);

/**
 * Resolves the serialized BI-internal menu entries allowed for an actor under
 * the same viewport/capability/feature-flag gates as `AppShell`.
 */
export function resolveBiInternalMenuEntries(input: {
  actor: NavActorProjection | null;
  viewport?: "desktop" | "mobile";
  directEntryEnabled: boolean;
  env?: Record<string, string | undefined>;
  branding?: NavBranding | null;
}): NavMenuEntry[] {
  const env = input.env ?? process.env;
  const viewport = input.viewport ?? "desktop";
  const directEntryApiEnabled = env.DIRECT_ENTRY_API_ENABLED === "true";
  const workReportsEnabled = env.WORK_REPORTS_API_ENABLED === "true";
  const workerAttendanceReportEnabled =
    directEntryApiEnabled && env.WORKER_ATTENDANCE_ENABLED === "true";

  const entries = filterEntriesForActor({
    viewport,
    directEntryEnabled: input.directEntryEnabled,
    actor: input.actor,
    decide: (entry) => {
      if (BI_EXTERNAL_PORTAL_ENTRY_IDS.has(entry.id)) return false;
      if (BI_WORK_REPORTS_NAV_ENTRY_IDS.has(entry.id) && !workReportsEnabled) return false;
      if (BI_DIRECT_ENTRY_API_GATED_IDS.has(entry.id) && !directEntryApiEnabled) return false;
      if (entry.id === "worker-attendance-report" && !workerAttendanceReportEnabled) return false;
      return decideNavEntryVisibility({
        capabilityKey: entry.capability,
        actor: input.actor,
        viewport,
        entryVisibleInViewport: entry.visibility[viewport],
      });
    },
  });

  return projectNavMenuEntries(entries, input.actor, input.branding);
}

export type NavSearchParamsInput =
  | URLSearchParams
  | { get(name: string): string | null }
  | string
  | null
  | undefined;

function normalizeMatchPathname(rawPath: string): string {
  const withoutHash = rawPath.split("#")[0] ?? rawPath;
  const withoutQuery = withoutHash.split("?")[0] ?? withoutHash;
  if (withoutQuery.length > 1 && withoutQuery.endsWith("/")) {
    return withoutQuery.slice(0, -1);
  }
  return withoutQuery;
}

function splitPathAndQuery(rawPath: string): {
  pathname: string;
  isPrefixPattern: boolean;
  inlineQuery: URLSearchParams;
} {
  const withoutHash = rawPath.split("#")[0] ?? rawPath;
  const qIndex = withoutHash.indexOf("?");
  if (qIndex === -1) {
    return {
      pathname: normalizeMatchPathname(withoutHash),
      isPrefixPattern: withoutHash.length > 1 && withoutHash.endsWith("/"),
      inlineQuery: new URLSearchParams(),
    };
  }
  const rawPathname = withoutHash.slice(0, qIndex);
  const rawQuery = withoutHash.slice(qIndex + 1);
  return {
    pathname: normalizeMatchPathname(rawPathname),
    isPrefixPattern: rawPathname.length > 1 && rawPathname.endsWith("/"),
    inlineQuery: new URLSearchParams(rawQuery),
  };
}

function resolveSearchParamGetter(
  inlineQuery: URLSearchParams,
  searchParams?: NavSearchParamsInput,
): (key: string) => string | null {
  if (
    searchParams &&
    typeof searchParams === "object" &&
    typeof searchParams.get === "function"
  ) {
    return (key) => searchParams.get(key) ?? inlineQuery.get(key);
  }
  if (typeof searchParams === "string" && searchParams.length > 0) {
    const cleaned = searchParams.startsWith("?") ? searchParams.slice(1) : searchParams;
    const parsed = new URLSearchParams(cleaned);
    return (key) => parsed.get(key) ?? inlineQuery.get(key);
  }
  return (key) => inlineQuery.get(key);
}

function queryMatches(
  expectedQuery: URLSearchParams,
  getParam: (key: string) => string | null,
): boolean {
  let hasEntries = false;
  for (const [key, value] of expectedQuery.entries()) {
    hasEntries = true;
    if (getParam(key) !== value) {
      return false;
    }
  }
  return hasEntries;
}

function collectEntryPatterns(entry: NavEntry): {
  queryPatterns: Array<{ pathname: string; isPrefix: boolean; query: URLSearchParams }>;
  exactOnlyPaths: string[];
  branchPaths: string[];
} {
  const queryPatterns: Array<{ pathname: string; isPrefix: boolean; query: URLSearchParams }> = [];
  const exactOnlyPaths: string[] = [];
  const branchPaths: string[] = [];

  const pathParsed = splitPathAndQuery(entry.path);
  if ([...pathParsed.inlineQuery.keys()].length > 0) {
    queryPatterns.push({
      pathname: pathParsed.pathname,
      isPrefix: pathParsed.isPrefixPattern,
      query: pathParsed.inlineQuery,
    });
  }

  for (const p of entry.exactPaths ?? []) {
    const parsed = splitPathAndQuery(p);
    if ([...parsed.inlineQuery.keys()].length > 0) {
      queryPatterns.push({
        pathname: parsed.pathname,
        isPrefix: false,
        query: parsed.inlineQuery,
      });
    } else {
      exactOnlyPaths.push(parsed.pathname);
    }
  }

  const rawBranches =
    entry.matchPaths ??
    (entry.exactPaths || [...pathParsed.inlineQuery.keys()].length > 0
      ? []
      : [entry.path]);
  for (const p of rawBranches) {
    const parsed = splitPathAndQuery(p);
    if ([...parsed.inlineQuery.keys()].length > 0) {
      queryPatterns.push({
        pathname: parsed.pathname,
        isPrefix: parsed.isPrefixPattern,
        query: parsed.inlineQuery,
      });
    } else {
      branchPaths.push(parsed.pathname);
    }
  }

  return { queryPatterns, exactOnlyPaths, branchPaths };
}

const PARSED_CURRENT_NAV_ENTRIES = CURRENT_NAV_ENTRIES.map((entry) => ({
  entry,
  patterns: collectEntryPatterns(entry),
}));

/**
 * Tìm entry sở hữu path + query theo quy tắc cụ thể nhất trên toàn registry (A1/A2):
 * 1a) Khớp chính xác cả pathname + query params (e.g. `/dashboard?tab=cccd-review`) thắng trước.
 * 1b) Khớp prefix + query params (e.g. `/admin/departments/?from=catalog-teams` -> `pathname.startsWith(prefix + "/")`).
 * 2) Khớp chính xác pathname (`exactPaths` hoặc `matchPaths` / `[path]`).
 * 3) Prefix dài nhất trong `matchPaths ?? [path]` (khớp `prefix + "/"`).
 */
export function findEntryByPath(
  rawPath: string,
  searchParams?: NavSearchParamsInput,
): NavEntry | undefined {
  const { pathname, inlineQuery } = splitPathAndQuery(rawPath);
  const getParam = resolveSearchParamGetter(inlineQuery, searchParams);

  // 1a. Exact pathname + query-matched entries beat base pathname entries
  for (const { entry, patterns } of PARSED_CURRENT_NAV_ENTRIES) {
    for (const qp of patterns.queryPatterns) {
      if (!qp.isPrefix && qp.pathname === pathname && queryMatches(qp.query, getParam)) {
        return entry;
      }
    }
  }

  // 1b. Prefix + query-matched entries (longest prefix wins)
  let bestQueryPrefix: { entry: NavEntry; prefixLength: number } | undefined;
  for (const { entry, patterns } of PARSED_CURRENT_NAV_ENTRIES) {
    for (const qp of patterns.queryPatterns) {
      if (
        qp.isPrefix &&
        pathname.startsWith(qp.pathname + "/") &&
        queryMatches(qp.query, getParam) &&
        (!bestQueryPrefix || qp.pathname.length > bestQueryPrefix.prefixLength)
      ) {
        bestQueryPrefix = { entry, prefixLength: qp.pathname.length };
      }
    }
  }
  if (bestQueryPrefix) return bestQueryPrefix.entry;

  // 2. Exact pathname match
  for (const { entry, patterns } of PARSED_CURRENT_NAV_ENTRIES) {
    if (patterns.exactOnlyPaths.includes(pathname)) return entry;
    if (patterns.branchPaths.includes(pathname)) return entry;
  }

  // 3. Longest prefix match
  let best: { entry: NavEntry; prefixLength: number } | undefined;
  for (const { entry, patterns } of PARSED_CURRENT_NAV_ENTRIES) {
    for (const prefix of patterns.branchPaths) {
      if (
        pathname.startsWith(prefix + "/") &&
        (!best || prefix.length > best.prefixLength)
      ) {
        best = { entry, prefixLength: prefix.length };
      }
    }
  }
  return best?.entry;
}

/**
 * Shared A1/A2 matcher dùng chung cho DesktopNav, MobileNav và ActivePageLabel:
 * 1) Xác định mục sở hữu thực sự của `pathname` (+ optional `searchParams`) trên registry.
 * 2) Chỉ trả về mục active nếu mục sở hữu đó nằm trong danh sách `visibleItems` đã lọc.
 * Khi mục sở hữu bị ẩn/không có quyền, trả về `undefined` — KHÔNG để prefix ngắn hơn
 * tô nhầm mục khác và KHÔNG lộ nhãn mục ẩn trong ActivePageLabel.
 */
export function findActiveNavEntry<T extends Pick<NavMenuEntry, "id">>(
  pathname: string | null | undefined,
  visibleItems: readonly T[],
  searchParams?: NavSearchParamsInput,
): T | undefined {
  if (!pathname) return undefined;
  const owner = findEntryByPath(pathname, searchParams);
  if (!owner) return undefined;
  return visibleItems.find((item) => item.id === owner.id);
}

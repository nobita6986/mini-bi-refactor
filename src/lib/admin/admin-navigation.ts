import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../appearance/contract.ts";
import {
  adminAreaNavPredicate,
  adminSecurityNavPredicate,
  attendanceReportNavPredicate,
  recruitmentLocationCatalogNavPredicate,
  vendorCatalogNavPredicate,
  workerEditHistoryNavPredicate,
  type NavActorProjection,
  type NavCapabilityPredicate,
} from "../navigation/registry-capability.ts";
import { effectiveAccessAdminNavPredicate } from "./effective-access-page-guard.ts";

export type AdminSection = {
  readonly id: string;
  readonly label: string;
  readonly href: string;
};

export type AdminSectionMenuItem =
  | { readonly type: "section"; readonly section: AdminSection }
  | {
      readonly id: "recruitment";
      readonly type: "group";
      readonly label: "Danh mục tuyển dụng";
      readonly sections: readonly AdminSection[];
    };

type AdminSectionConfig = AdminSection & {
  readonly visible: NavCapabilityPredicate;
};

export const ADMIN_SECTIONS: readonly AdminSectionConfig[] = [
  { id: "organization-persons", label: "Người dùng", href: "/admin/organization/persons", visible: adminSecurityNavPredicate },
  { id: "permission-groups", label: "Nhóm quyền", href: "/admin/access/groups", visible: effectiveAccessAdminNavPredicate },
  { id: "departments", label: "Phòng ban", href: "/admin/departments", visible: adminSecurityNavPredicate },
  { id: "personnel", label: "Hồ sơ tính công tuyển dụng", href: "/admin/catalog/personnel", visible: adminAreaNavPredicate },
  { id: "teams", label: "Tổ đội tuyển dụng", href: "/admin/catalog/teams", visible: (actor) => adminAreaNavPredicate(actor) && !adminSecurityNavPredicate(actor) },
  { id: "labor-types", label: "Loại hình lao động", href: "/admin/catalog/labor-types", visible: adminAreaNavPredicate },
  { id: "provinces", label: "Tỉnh/Thành", href: "/admin/catalog/provinces", visible: recruitmentLocationCatalogNavPredicate },
  { id: "industrial-parks", label: "Khu công nghiệp", href: "/admin/catalog/industrial-parks", visible: recruitmentLocationCatalogNavPredicate },
  { id: "project-team-scopes", label: "Phân công Dự án ↔ Tổ đội", href: "/admin/catalog/project-team-scopes", visible: adminSecurityNavPredicate },
  { id: "vendors", label: "Vendor (NCC)", href: "/admin/catalog/vendors", visible: vendorCatalogNavPredicate },
  { id: "collaborators", label: "Cộng tác viên", href: "/admin/catalog/collaborators", visible: adminAreaNavPredicate },
  { id: "attendance", label: "Báo cáo chấm công", href: "/admin/attendance", visible: attendanceReportNavPredicate },
  { id: "worker-edit-history", label: "Lịch sử chỉnh sửa NLĐ", href: "/admin/worker-edit-history", visible: workerEditHistoryNavPredicate },
  { id: "settings-appearance", label: "Cài đặt", href: "/admin/settings/appearance", visible: effectiveAccessAdminNavPredicate },
];

const RECRUITMENT_SECTION_IDS = new Set([
  "personnel",
  "teams",
  "labor-types",
  "provinces",
  "industrial-parks",
  "project-team-scopes",
  "vendors",
  "collaborators",
]);

export function groupAdminSections(sections: readonly AdminSection[]): AdminSectionMenuItem[] {
  const recruitmentSections = sections.filter((section) => RECRUITMENT_SECTION_IDS.has(section.id));
  const result: AdminSectionMenuItem[] = [];
  let recruitmentInserted = false;

  for (const section of sections) {
    if (RECRUITMENT_SECTION_IDS.has(section.id)) {
      if (!recruitmentInserted && recruitmentSections.length > 0) {
        result.push({
          type: "group",
          id: "recruitment",
          label: "Danh mục tuyển dụng",
          sections: recruitmentSections,
        });
        recruitmentInserted = true;
      }
      continue;
    }
    result.push({ type: "section", section });
  }

  return result;
}

export function isAdminSectionActive(pathname: string, href: string): boolean {
  const cleanPath = pathname.split("?")[0] ?? pathname;
  if (cleanPath === href || cleanPath.startsWith(`${href}/`)) {
    return true;
  }
  return false;
}

export function visibleAdminSections(actor: NavActorProjection | null): readonly AdminSection[] {
  if (!actor) return [];
  return ADMIN_SECTIONS
    .filter((section) => section.visible(actor))
    .map(({ id, label, href }) => ({ id, label, href }));
}

export type AdminBreadcrumbItem = {
  readonly label: string;
  readonly href?: string;
};

type SearchParamsLike =
  | URLSearchParams
  | { get(name: string): string | null }
  | string
  | null
  | undefined;

const ADMIN_CATALOG_BREADCRUMB_ITEMS: ReadonlyArray<{
  readonly segment: string;
  readonly label: string;
}> = [
  { segment: "personnel", label: "Hồ sơ tính công tuyển dụng" },
  { segment: "teams", label: "Tổ đội" },
  { segment: "labor-types", label: "Loại hình lao động" },
  { segment: "provinces", label: "Tỉnh/Thành" },
  { segment: "industrial-parks", label: "Khu công nghiệp" },
  { segment: "project-team-scopes", label: "Phân công Dự án ↔ Tổ đội" },
  { segment: "vendors", label: "Vendor" },
  { segment: "collaborators", label: "CTV" },
];

function readSearchParam(searchParams: SearchParamsLike, name: string): string | null {
  if (!searchParams) return null;
  if (typeof searchParams === "string") {
    return new URLSearchParams(searchParams).get(name);
  }
  return searchParams.get(name);
}

function normalizeAdminPath(pathname: string | null | undefined): string {
  const withoutQuery = (pathname ?? "").split("?")[0] ?? "";
  if (withoutQuery.length > 1 && withoutQuery.endsWith("/")) {
    return withoutQuery.slice(0, -1);
  }
  return withoutQuery;
}

/**
 * Resolves the contextual Level-1 -> Level-2 (-> Level-3) breadcrumb trail for `/admin/*`
 * aligned with the main navigation IA (`Quản trị`, `Tuyển dụng`, `Công & Phép`).
 */
export function resolveAdminBreadcrumbs(
  pathname: string | null | undefined,
  searchParams?: SearchParamsLike,
  branding: Partial<OrgBrandingIdentity> | null = null,
): readonly AdminBreadcrumbItem[] {
  const path = normalizeAdminPath(pathname);
  if (!path.startsWith("/admin")) return [];

  if (path === "/admin/organization/persons") {
    return [{ label: "Quản trị" }, { label: "Người dùng" }];
  }
  if (path.startsWith("/admin/organization/persons/account/")) {
    return [
      { label: "Quản trị" },
      { label: "Người dùng", href: "/admin/organization/persons" },
      { label: "Tài khoản" },
    ];
  }
  if (path.startsWith("/admin/organization/persons/")) {
    return [
      { label: "Quản trị" },
      { label: "Người dùng", href: "/admin/organization/persons" },
      { label: "Chi tiết nhân sự" },
    ];
  }

  if (path === "/admin/access/groups") {
    return [{ label: "Quản trị" }, { label: "Nhóm quyền" }];
  }
  if (path === "/admin/access/effective") {
    return [
      { label: "Quản trị" },
      { label: "Nhóm quyền", href: "/admin/access/groups" },
      { label: "Ma trận quyền hiệu lực" },
    ];
  }
  if (path === "/admin/access/accounts") {
    return [
      { label: "Quản trị" },
      { label: "Người dùng", href: "/admin/organization/persons" },
      { label: "Tài khoản hệ thống" },
    ];
  }

  if (path === "/admin/departments") {
    return [{ label: "Quản trị" }, { label: "Phòng ban" }];
  }
  if (path.startsWith("/admin/departments/")) {
    if (readSearchParam(searchParams, "from") === "catalog-teams") {
      return [
        { label: "Tuyển dụng" },
        { label: "Danh mục tuyển dụng" },
        { label: "Tổ đội" },
      ];
    }
    const isTeamsView = readSearchParam(searchParams, "view") === "teams";
    return [
      { label: "Quản trị" },
      { label: "Phòng ban", href: "/admin/departments" },
      { label: isTeamsView ? "Tổ đội" : "Chi tiết phòng ban" },
    ];
  }

  for (const item of ADMIN_CATALOG_BREADCRUMB_ITEMS) {
    const base = `/admin/catalog/${item.segment}`;
    if (path === base || path.startsWith(`${base}/`)) {
      return [
        { label: "Tuyển dụng" },
        { label: "Danh mục tuyển dụng" },
        { label: item.label },
      ];
    }
  }

  if (path === "/admin/worker-edit-history" || path.startsWith("/admin/worker-edit-history/")) {
    return [{ label: "Tuyển dụng" }, { label: "Lịch sử chỉnh sửa NLĐ" }];
  }

  if (path === "/admin/attendance/config" || path.startsWith("/admin/attendance/config/")) {
    return [{ label: "Công & Phép" }, { label: "Cấu hình chấm công" }];
  }
  if (path === "/admin/attendance" || path.startsWith("/admin/attendance/")) {
    return [
      { label: "Công & Phép" },
      { label: `Báo cáo chấm công ${resolveBrandingIdentity(branding).shortName}` },
    ];
  }

  if (path === "/admin/approvals" || path.startsWith("/admin/approvals/")) {
    return [{ label: "Quản trị" }, { label: "Cấu hình phê duyệt" }];
  }

  if (path === "/admin/settings" || path.startsWith("/admin/settings/")) {
    return [
      { label: "Quản trị" },
      { label: "Cài đặt", href: "/admin/settings/appearance" },
      { label: "Giao diện & thương hiệu" },
    ];
  }

  return [{ label: "Quản trị" }];
}

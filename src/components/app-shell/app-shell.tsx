/**
 * App Shell — Server Component bọc quanh Dashboard / Direct Entry.
 *
 * Cấu trúc:
 * - Header: logo "HRPartner" + ThemeSelector hiện có + trigger Sheet cho mobile.
 * - Desktop: hiển thị header + nội dung (children). Không sidebar cố định ở FT0
 *   (giao diện là "compact navigation" trên header — desktop chỉ có nav bar trên).
 * - Mobile: Sheet (shadcn-style, dựa trên `radix-ui` Dialog) bên trái.
 *
 * P3-W06A — Capability-aware navigation:
 * - Nhận `actor` projection tối thiểu từ page boundary (đã resolve ở layout).
 *   KHÔNG tự resolve session/cookie ở AppShell; tránh duplicate query + lộ PII.
 * - `actor` chỉ chứa `capabilities` + `scopes` (đã sanitize từ
 *   `actorProjection` của `auth-session-core.ts`). Không có `auth_subject`,
 *   không có email, không có PII khác.
 * - Filter cùng `NAV_ENTRIES` qua `filterEntriesForActor` cho desktop và
 *   mobile — không tạo registry thứ hai.
 * - `actor === null` (page chưa resolve được) → chỉ `any` còn hiện (Dashboard)
 *   trên bề mặt nội bộ BI; các portal chuyên biệt fail-closed không fallback /dashboard.
 *
 * P3-W06A R1:
 * - Tầng chịu trách nhiệm viewport: `filterEntriesForActor` (dùng
 *   `entry.visibility[viewport]` để quyết định). AppShell chỉ truyền
 *   viewport đúng cho từng tầng; KHÔNG tự xây predicate để tránh mobile
 *   dùng nhầm desktop visibility.
 * - Capability predicate (`decideNavEntryVisibility`) chỉ xét capability
 *   + actor, không trộn viewport vào.
 *
 * Lưu ý:
 * - Route/API/DB vẫn là authority; visibility chỉ là UI hint.
 * - ThemeSelector giữ nguyên (W05 R1 đã ổn định).
 */

import type { ReactNode } from "react";
import { cookies } from "next/headers";
import Link from "next/link";
import { connection } from "next/server";
import { Megaphone } from "lucide-react";

import { ThemeSelector } from "@/components/dashboard/theme-selector";
import {
  DEFAULT_BI_LOGO_SRC,
  resolveBrandingIdentity,
} from "@/lib/appearance/contract";
import { getPublicOrgAppearance } from "@/lib/appearance/server-appearance";
import { resolveServerUserAppearancePreferences } from "@/lib/appearance/server-user-preferences";
import {
  BI_LAYOUT_PREF_COOKIE,
  BI_PREF_SCOPE_COOKIE,
  parseLayoutPrefCookie,
  resolveEffectiveLayoutId,
  type LayoutPreference,
} from "@/lib/theme/theme-registry";
import {
  DEFAULT_BI_LAYOUT_ID,
  resolveSafeLayoutAndTheme,
  type BiLayoutId,
} from "@/lib/appearance/skin-package-contract";
import {
  isAppShellEntryAllowedInSurface,
  isBiInternalSurface,
  resolveAppShellBrandHref,
  resolveAppShellSurface,
  type AppShellSurface,
} from "@/lib/app-shell/surface-scope";
import { isDirectEntryUiEnabled } from "@/lib/direct-entry/ui-model";
import {
  filterEntriesForActor,
  projectNavMenuEntries,
  type NavMenuEntry,
} from "@/lib/navigation/registry";
import {
  decideNavEntryVisibility,
  type NavActorProjection,
} from "@/lib/navigation/registry-capability";
import { resolvePublicPortalUrl } from "@/lib/portal/host";
import {
  isWorkerAttendanceEnabled,
  isWorkerPortalEnabled,
} from "@/lib/worker-portal/feature-flags";

import { TransferNotificationsControl } from "./transfer-notifications-control";
import { BiShellSwitcher } from "./bi-shell-switcher";
import type {
  AppShellBrandModel,
  AppShellNavigationModel,
} from "./shell-types";
import { TopNavShell } from "./top-nav-shell";
import { UserSessionControl } from "./user-session-control";

const CRM_NAV_ENTRY_IDS = new Set([
  "crm-leads",
  "crm-inbox",
  "crm-management",
]);

const WORK_REPORTS_NAV_ENTRY_IDS = new Set([
  "work-reports",
  "work-report-assignments",
  "work-report-reviews",
  "work-report-analytics",
  "work-report-templates",
  "work-report-delegations",
]);

const PARTNER_NAV_ENTRY_IDS = new Set([
  "partner-public-jobs",
  "partner-recruitment",
  "partner-workers",
  "partner-finance",
  "partner-profile",
]);

const WORKER_NAV_ENTRY_IDS = new Set([
  "worker-profile",
  "worker-history",
  "worker-account",
  "worker-attendance",
]);

/**
 * Props:
 * - children: nội dung trang.
 * - headerActions: các action do route hiện tại cung cấp, nếu có.
 *   P3-W06A Scope B: AI deferred → header actions chỉ render khi page truyền vào.
 * - actor: projection tối thiểu từ page boundary (đã resolve ở layout). Có thể
 *   null khi page không resolve được session — AppShell giữ đúng surface boundary.
 * - publicPortalHost: true khi đang render Partner Portal trên Public Jobs Host;
 *   giới hạn nav chỉ còn các mục partner, không fallback /dashboard.
 * - surface: bề mặt UI tường minh từ route boundary (tùy chọn).
 *
 * P2.5-W06A-R1: highlight active link tinh bang usePathname() trong nav/client
 * (layout khong biet route con) thay vi tinh active path tu server layout.
 */
export async function AppShell({
  children,
  headerActions,
  actor,
  publicPortalHost = false,
  surface,
}: {
  children: ReactNode;
  headerActions?: ReactNode;
  actor: NavActorProjection | null;
  publicPortalHost?: boolean;
  surface?: AppShellSurface;
}) {
  await connection();
  const effectiveSurface = resolveAppShellSurface({
    surface,
    publicPortalHost,
    actor,
  });

  const directEntryEnabled = isDirectEntryUiEnabled(process.env.DIRECT_ENTRY_UI_ENABLED);
  const directEntryApiEnabled = process.env.DIRECT_ENTRY_API_ENABLED === "true";
  const workReportsEnabled = process.env.WORK_REPORTS_API_ENABLED === "true";
  const vendorFinanceEnabled = process.env.DIRECT_ENTRY_API_ENABLED === "true";
  const recruitmentPostsEnabled = process.env.DIRECT_ENTRY_API_ENABLED === "true";
  const bulletinsEnabled = process.env.DIRECT_ENTRY_API_ENABLED === "true";
  const partnerPortalEnabled = process.env.DIRECT_ENTRY_API_ENABLED === "true";
  const workerPortalEnabled = isWorkerPortalEnabled(
    process.env.WORKER_PORTAL_ENABLED,
  );
  const workerAttendanceEnabled =
    workerPortalEnabled &&
    isWorkerAttendanceEnabled(process.env.WORKER_PORTAL_ATTENDANCE_ENABLED);
  const workerAttendanceReportEnabled =
    process.env.DIRECT_ENTRY_API_ENABLED === "true" &&
    process.env.WORKER_ATTENDANCE_ENABLED === "true";
  const isEntryFeatureEnabled = (entry: { id: string }) => {
    if (
      !isAppShellEntryAllowedInSurface({
        surface: effectiveSurface,
        entryId: entry.id,
        actor,
        partnerNavEntryIds: PARTNER_NAV_ENTRY_IDS,
        workerNavEntryIds: WORKER_NAV_ENTRY_IDS,
      })
    ) {
      return false;
    }
    return (
      (!WORK_REPORTS_NAV_ENTRY_IDS.has(entry.id) || workReportsEnabled) &&
      (!CRM_NAV_ENTRY_IDS.has(entry.id) || directEntryApiEnabled) &&
      ((entry.id !== "finance" && entry.id !== "finance-reports") ||
        vendorFinanceEnabled) &&
      ((entry.id !== "leave" &&
        entry.id !== "leave-approvals" &&
        entry.id !== "attendance-explanations" &&
        entry.id !== "leave-admin") ||
        vendorFinanceEnabled) &&
      (entry.id !== "salary-advances" || vendorFinanceEnabled) &&
      ((entry.id !== "worker-complaints" &&
        entry.id !== "worker-referrals" &&
        entry.id !== "worker-notifications") ||
        directEntryApiEnabled) &&
      (entry.id !== "recruitment-posts" || recruitmentPostsEnabled) &&
      (entry.id !== "bulletins" || bulletinsEnabled) &&
      (entry.id !== "worker-attendance-report" || workerAttendanceReportEnabled) &&
      ((entry.id !== "partner-public-jobs" &&
        entry.id !== "partner-recruitment" &&
        entry.id !== "partner-workers" &&
        entry.id !== "partner-finance" &&
        entry.id !== "partner-profile") ||
        partnerPortalEnabled) &&
      ((entry.id !== "worker-profile" &&
        entry.id !== "worker-history" &&
        entry.id !== "worker-account") ||
        workerPortalEnabled) &&
      (entry.id !== "worker-attendance" || workerAttendanceEnabled)
    );
  };

  // P3-W06A R1: phan tach ro rang tang viewport va tang capability.
  // - `filterEntriesForActor` chiu trach nhiem viewport/visibility: loc
  //   `entry.visibility[viewport]` va flag `directEntryEnabled`.
  // - `decideNavEntryVisibility` chi xet capability + actor, khong quan
  //   tam viewport. Truyen dung viewport va `entryVisibleInViewport` cho
  //   tung nhanh desktop/mobile de tranh mobile dung nham desktop visibility
  //   (bug P3-W06A R1 gap 2).
  const desktopItems = filterEntriesForActor({
    viewport: "desktop",
    directEntryEnabled,
    actor,
    decide: (entry) =>
      isEntryFeatureEnabled(entry) && decideNavEntryVisibility({
        capabilityKey: entry.capability,
        actor,
        viewport: "desktop",
        entryVisibleInViewport: entry.visibility.desktop,
      }),
  });
  const mobileItems = filterEntriesForActor({
    viewport: "mobile",
    directEntryEnabled,
    actor,
    decide: (entry) =>
      isEntryFeatureEnabled(entry) && decideNavEntryVisibility({
        capabilityKey: entry.capability,
        actor,
        viewport: "mobile",
        entryVisibleInViewport: entry.visibility.mobile,
      }),
  });
  const biInternalSurface = isBiInternalSurface(effectiveSurface);
  const [appearance, serverUserPrefs] = await Promise.all([
    getPublicOrgAppearance().catch(() => null),
    biInternalSurface
      ? resolveServerUserAppearancePreferences().catch(() => ({
          accountScopeKey: null,
          preferences: null,
        }))
      : Promise.resolve({ accountScopeKey: null, preferences: null }),
  ]);
  const branding = resolveBrandingIdentity(appearance?.branding);
  let resolvedLayoutPreference: LayoutPreference = "system";
  if (biInternalSurface && serverUserPrefs.accountScopeKey !== null) {
    if (serverUserPrefs.preferences !== null) {
      resolvedLayoutPreference = serverUserPrefs.preferences.layoutPreference;
    } else {
      try {
        const cookieStore = await cookies();
        if (
          cookieStore.get(BI_PREF_SCOPE_COOKIE)?.value ===
          serverUserPrefs.accountScopeKey
        ) {
          resolvedLayoutPreference = parseLayoutPrefCookie(
            cookieStore.get(BI_LAYOUT_PREF_COOKIE)?.value,
          );
        }
      } catch {
        resolvedLayoutPreference = "system";
      }
    }
  }

  const desktopMenuItems = projectNavMenuEntries(desktopItems, actor, branding);
  const mobileMenuItems = projectNavMenuEntries(mobileItems, actor, branding);
  const partnerPublicJobsPath = resolvePublicPortalUrl("/viec-lam", {
    publicPortalHost,
  });
  for (const item of [...desktopMenuItems, ...mobileMenuItems]) {
    if (item.id === "partner-public-jobs") {
      item.path = partnerPublicJobsPath;
    }
  }
  const activeLabelItems: ReadonlyArray<Pick<NavMenuEntry, "id" | "label">> = Array.from(
    new Map(
      [...desktopMenuItems, ...mobileMenuItems].map((item) => [
        item.id,
        { id: item.id, label: item.label },
      ]),
    ).values(),
  );
  const brandHref = resolveAppShellBrandHref({
    surface: effectiveSurface,
    publicPortalHost,
    actor,
  });

  const canViewBulletins =
    desktopMenuItems.some((item) => item.id === "bulletins") ||
    mobileMenuItems.some((item) => item.id === "bulletins");

  const transferNotificationsControl =
    !biInternalSurface || Boolean(actor?.worker_account)
      ? null
      : directEntryApiEnabled && actor !== null && !actor.partner_account ? (
          <TransferNotificationsControl />
        ) : null;

  const notificationsControl = transferNotificationsControl;
  const bulletinsLabel = `Bản tin ${branding.brandName}`;

  const bulletinsControl =
    biInternalSurface && !(publicPortalHost || actor?.worker_account) && canViewBulletins ? (
      <Link
        href="/bulletins"
        aria-label={bulletinsLabel}
        title={bulletinsLabel}
        data-testid="bulletins-header-link"
        className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border/80 bg-surface text-foreground shadow-[var(--shadow-card)] transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 lg:h-9 lg:w-9 xl:h-10 xl:w-10"
      >
        <Megaphone className="h-4 w-4" aria-hidden="true" />
      </Link>
    ) : null;

  const sessionControl = publicPortalHost ? (
    <UserSessionControl publicPortalHost />
  ) : (
    <UserSessionControl />
  );

  const brand: AppShellBrandModel = {
    href: brandHref,
    logoSrc: DEFAULT_BI_LOGO_SRC,
    fallbackLogoSrc: DEFAULT_BI_LOGO_SRC,
    logoAlt: branding.brandName,
    logoWidth: 2166,
    logoHeight: 1706,
    unoptimized: publicPortalHost,
    name: branding.brandName,
    allowPreview: biInternalSurface,
  };

  if (biInternalSurface && appearance) {
    brand.logoSrc = appearance.branding.logoUrl;
  }

  const baseLayoutId: BiLayoutId =
    biInternalSurface && appearance
      ? resolveSafeLayoutAndTheme(appearance.theme, appearance.skins).layoutId
      : DEFAULT_BI_LAYOUT_ID;
  const serverLayoutId: BiLayoutId = biInternalSurface
    ? resolveEffectiveLayoutId(
        resolvedLayoutPreference,
        {
          layoutId: baseLayoutId,
          allowUserLayoutOverride: appearance?.theme.allowUserLayoutOverride ?? true,
        },
        biInternalSurface,
      )
    : DEFAULT_BI_LAYOUT_ID;

  const navigation: AppShellNavigationModel = {
    surface: effectiveSurface,
    layoutId: serverLayoutId,
    brand,
    desktopItems: desktopMenuItems,
    mobileItems: mobileMenuItems,
    activeLabelItems,
  };

  const themeSelector = <ThemeSelector />;

  if (biInternalSurface) {
    return (
      <BiShellSwitcher
        serverLayoutId={serverLayoutId}
        serverAccountScopeKey={serverUserPrefs.accountScopeKey}
        serverUserPreferences={serverUserPrefs.preferences}
        navigation={navigation}
        headerActions={headerActions}
        notificationsControl={notificationsControl}
        bulletinsControl={bulletinsControl}
        sessionControl={sessionControl}
        themeSelector={themeSelector}
      >
        {children}
      </BiShellSwitcher>
    );
  }

  return (
    <TopNavShell
      navigation={navigation}
      headerActions={headerActions}
      notificationsControl={notificationsControl}
      bulletinsControl={bulletinsControl}
      sessionControl={sessionControl}
      themeSelector={themeSelector}
    >
      {children}
    </TopNavShell>
  );
}

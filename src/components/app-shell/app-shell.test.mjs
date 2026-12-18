/**
 * Source-string / structure tests cho App Shell.
 * Đảm bảo App Shell:
 * - Là Server Component an toàn (mobile trigger là client boundary rõ ràng).
 * - Không import module server-only hoặc @/lib/ai-* (server boundary).
 * - Không fetch dữ liệu trong shell (chỉ render children + currentPath).
 * - Có thuộc tính a11y cần thiết cho header / navigation.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import path from "node:path";
import ts from "typescript";

import {
  DEFAULT_BI_BRAND_NAME,
  DEFAULT_BI_LOGO_SRC,
} from "../../lib/appearance/contract.ts";
import {
  isAppShellEntryAllowedInSurface,
  isBiInternalSurface,
  resolveAppShellBrandHref,
  resolveAppShellSurface,
} from "../../lib/app-shell/surface-scope.ts";
import { CURRENT_NAV_ENTRIES, filterEntriesForActor } from "../../lib/navigation/registry.ts";
import { decideNavEntryVisibility } from "../../lib/navigation/registry-capability.ts";

const appShellSource = readFileSync(new URL("./app-shell.tsx", import.meta.url), "utf8");
const surfaceScopeSource = readFileSync(
  new URL("../../lib/app-shell/surface-scope.ts", import.meta.url),
  "utf8",
);
const topNavShellSource = readFileSync(new URL("./top-nav-shell.tsx", import.meta.url), "utf8");
const biBrandLogoSource = readFileSync(new URL("../appearance/bi-brand-logo.tsx", import.meta.url), "utf8");
const temporaryUnavailableSource = readFileSync(
  new URL("../auth/temporary-unavailable.tsx", import.meta.url),
  "utf8",
);
const mobileNavSource = readFileSync(new URL("./mobile-nav.tsx", import.meta.url), "utf8");
const desktopNavSource = readFileSync(new URL("./desktop-nav.tsx", import.meta.url), "utf8");
const sidebarNavSource = readFileSync(new URL("./sidebar-nav.tsx", import.meta.url), "utf8");
const sidebarShellSource = readFileSync(new URL("./sidebar-shell.tsx", import.meta.url), "utf8");
const biShellSwitcherSource = readFileSync(new URL("./bi-shell-switcher.tsx", import.meta.url), "utf8");

test("app-shell.tsx, top-nav-shell.tsx & sidebar-shell.tsx: là Server Component (KHÔNG có 'use client')", () => {
  assert.ok(!appShellSource.includes('"use client"'), "app-shell.tsx phải là Server Component");
  assert.ok(!appShellSource.includes("'use client'"), "app-shell.tsx phải là Server Component");
  assert.ok(!topNavShellSource.includes('"use client"'), "top-nav-shell.tsx phải là Server Component");
  assert.ok(!topNavShellSource.includes("'use client'"), "top-nav-shell.tsx phải là Server Component");
  assert.ok(!sidebarShellSource.includes('"use client"'), "sidebar-shell.tsx phải là Server Component");
  assert.ok(!sidebarShellSource.includes("'use client'"), "sidebar-shell.tsx phải là Server Component");
  assert.ok(!sidebarShellSource.includes("server-only"), "sidebar-shell.tsx không được pull server-only");
});

test("app-shell.tsx: không import @/lib/ai-* (server boundary)", () => {
  assert.ok(
    !/from\s+["']@\/lib\/ai\//.test(appShellSource),
    "app-shell.tsx không được import @/lib/ai/*"
  );
  assert.ok(
    !/from\s+["']@\/lib\/ai-config\//.test(appShellSource),
    "app-shell.tsx không được import @/lib/ai-config/*"
  );
  assert.ok(
    !appShellSource.includes("server-only"),
    "app-shell.tsx không được pull server-only"
  );
});

test("top-nav-shell.tsx & app-shell.tsx: có header cấu trúc đúng, surface/layout attributes, và không overflow-hidden/transition-all", () => {
  assert.equal(DEFAULT_BI_BRAND_NAME, "HRPartner");
  assert.ok(appShellSource.includes("resolveBrandingIdentity("), "phải resolve branding động từ org appearance");
  assert.ok(appShellSource.includes("name: branding.brandName"), "brand name phải lấy từ branding đã resolve");
  assert.ok(appShellSource.includes("logoAlt: branding.brandName"), "alt logo phải lấy từ branding đã resolve");
  assert.ok(topNavShellSource.includes("<BiBrandLogo"), "phải render brand qua BiBrandLogo");
  assert.ok(topNavShellSource.includes("defaultName={navigation.brand.name}"), "brand name phải lấy từ brand model");
  assert.ok(topNavShellSource.includes("logoAlt={navigation.brand.logoAlt}"), "alt logo phải lấy từ brand model");
  assert.ok(biBrandLogoSource.includes("{effectiveName}"), "BiBrandLogo phải render tên brand");
  assert.ok(topNavShellSource.includes("<header"), "phải dùng <header> cho top bar");
  assert.match(topNavShellSource, /data-ui-surface=\{navigation\.surface\}/);
  assert.match(topNavShellSource, /data-bi-layout="topnav"/);
  assert.ok(!topNavShellSource.includes("overflow-hidden"), "top-nav-shell.tsx không được clip theme menu");
  assert.ok(!topNavShellSource.includes("transition-all"), "top-nav-shell.tsx không được dùng transition-all");
  // aria-label 'Điều hướng chính' nằm ở DesktopNav/MobileNav (đã test riêng bên dưới).
});

test("app-shell lọc nav theo feature flag + capability predicate tại request-time", () => {
  // P3-W06A: AppShell nhận `actor` prop từ page boundary, filter qua
  // `filterEntriesForActor` + `decideNavEntryVisibility`. Page boundary tự
  // resolve session; AppShell KHÔNG tự query env/cookie.
  // P3-W06A R1: 2 lan goi filterEntriesForActor voi viewport RIENG (gap 2 fix).
  assert.match(appShellSource, /await connection\(\)/);
  assert.match(appShellSource, /isDirectEntryUiEnabled\(process\.env\.DIRECT_ENTRY_UI_ENABLED\)/);
  // Desktop viewport trong filterEntriesForActor.
  assert.match(appShellSource, /filterEntriesForActor\(\{[\s\S]{0,200}viewport:\s*"desktop"[\s\S]{0,400}\}/);
  // Mobile viewport trong filterEntriesForActor.
  assert.match(appShellSource, /filterEntriesForActor\(\{[\s\S]{0,200}viewport:\s*"mobile"[\s\S]{0,400}\}/);
  assert.match(appShellSource, /decideNavEntryVisibility\(/);
  assert.match(appShellSource, /WORK_REPORTS_NAV_ENTRY_IDS\.has\(entry\.id\)/);
  assert.match(appShellSource, /\(entry\.id !== "bulletins" \|\| bulletinsEnabled\)/);
  assert.match(
    appShellSource,
    /new Set\(\[\s*"work-reports",\s*"work-report-assignments",\s*"work-report-reviews",\s*"work-report-analytics",\s*"work-report-templates",\s*"work-report-delegations",?\s*\]\)/,
  );
  assert.match(appShellSource, /projectNavMenuEntries\(desktopItems,\s*actor,\s*branding\)/);
  assert.match(appShellSource, /projectNavMenuEntries\(mobileItems,\s*actor,\s*branding\)/);
  assert.match(appShellSource, /desktopItems:\s*desktopMenuItems/);
  assert.match(appShellSource, /mobileItems:\s*mobileMenuItems/);
  assert.match(appShellSource, /activeLabelItems,/);
  assert.match(appShellSource, /<TopNavShell/);
  assert.match(topNavShellSource, /<DesktopNav items=\{navigation\.desktopItems\} \/>/);
  assert.match(topNavShellSource, /<MobileNav items=\{navigation\.mobileItems\} \/>/);
  // F6 + A2: active label duoc tinh client-side tu danh sach da loc, khong con currentPath server.
  assert.match(topNavShellSource, /<ActivePageLabel items=\{navigation\.activeLabelItems\} \/>/);
  assert.ok(!/currentPath/.test(appShellSource), "AppShell khong con nhan currentPath");
});

test("public partner portal serves the header logo from its static asset path", () => {
  assert.equal(DEFAULT_BI_LOGO_SRC, "/brand/hrpartner-logo.png");
  assert.match(appShellSource, /logoSrc:\s*DEFAULT_BI_LOGO_SRC/);
  assert.match(appShellSource, /fallbackLogoSrc:\s*DEFAULT_BI_LOGO_SRC/);
  assert.match(appShellSource, /allowPreview:\s*biInternalSurface/);
  assert.match(appShellSource, /unoptimized:\s*publicPortalHost/);
  const logo = topNavShellSource.match(/<BiBrandLogo\b[\s\S]*?\/>/);
  assert.ok(logo);
  assert.match(logo[0], /\bdefaultLogoSrc=\{navigation\.brand\.logoSrc\}/);
  assert.match(logo[0], /\bfallbackLogoSrc=\{navigation\.brand\.fallbackLogoSrc\}/);
  assert.match(logo[0], /\ballowPreview=\{navigation\.brand\.allowPreview\}/);
  assert.match(logo[0], /\bshowName=\{false\}/);
  for (const sbLogo of sidebarShellSource.match(/<BiBrandLogo\b[\s\S]*?\/>/g) ?? []) {
    assert.match(sbLogo, /\bshowName=\{false\}/);
  }
});

test("app-shell.tsx: actor prop là NavActorProjection tối thiểu, không nhận auth_subject/email", () => {
  // Đảm bảo AppShell chỉ yêu cầu { app_user_id, capabilities, scopes }.
  // KHÔNG nhận `actor` object gốc từ v2 (tránh rò PII/auth_subject).
  assert.match(appShellSource, /actor:\s*NavActorProjection\s*\|\s*null/);
  assert.ok(!/actor:\s*DirectEntryActor/.test(appShellSource),
    "AppShell KHÔNG nhận DirectEntryActor đầy đủ (tránh rò auth_subject/email/PII)");
  // auth_subject/email chỉ được phép xuất hiện trong comment (PII hygiene).
  const codeLines = appShellSource.split("\n").filter((line) => !/^\s*(\*|\/\/)/.test(line));
  const codeOnly = codeLines.join("\n");
  assert.ok(!/auth_subject/.test(codeOnly),
    "AppShell code (khong tinh comment) KHÔNG reference auth_subject");
  assert.ok(!/\bemail\b/.test(codeOnly),
    "AppShell code (khong tinh comment) KHÔNG reference email");
});

test("app-shell.tsx: AI deferred (P3-W06A Scope B) — KHÔNG render 'Tạo báo cáo AI' / 'Cấu hình AI'", () => {
  // P3-W06A Scope B: AI actions deferred to P3.1. AppShell chỉ render
  // `headerActions` do page truyền vào; dashboard layout truyền undefined.
  // Ở cấp component, đảm bảo KHÔNG có button/anchor mang nhãn AI cố định.
  for (const forbidden of ["Tạo báo cáo AI", "Cấu hình AI", "AiReportPanel", "AiSettingsPanel"]) {
    assert.ok(!appShellSource.includes(forbidden),
      `app-shell.tsx không được chứa '${forbidden}' (AI deferred to P3.1)`);
  }
  // Đồng thời không tham chiếu AI feature flag / settings panel.
  assert.ok(!/isAiSettingsEnabled/.test(appShellSource));
  assert.ok(!/isAiReportsEnabled/.test(appShellSource));
});

test("app-shell.tsx: re-export ThemeSelector hiện có (không phá W05 R1)", () => {
  assert.ok(
    appShellSource.includes("ThemeSelector"),
    "phải giữ ThemeSelector từ @/components/dashboard/theme-selector"
  );
});

test("theme selector chỉ nằm ở desktop header (topnav) hoặc sidebar footer (sidebar) từ breakpoint lg trở lên", () => {
  assert.match(topNavShellSource, /<div className="hidden lg:block">\{themeSelector\}<\/div>/);
  // In sidebar layout, desktop themeSelector lives in the pinned bottom-left footer of SidebarAside (hidden lg:flex),
  // gated to desktop viewport only, while mobile (< lg) uses MobileNav drawer footer.
  assert.match(sidebarShellSource, /data-bi-chrome-part="sidebar-footer"/);
  assert.match(sidebarShellSource, /<SidebarViewportGate[\s\S]*?target="desktop"[\s\S]*?\{themeSelector\}/);
  assert.doesNotMatch(
    sidebarShellSource.slice(sidebarShellSource.indexOf("export function SidebarUtilityBar")),
    /hidden lg:block">\{themeSelector\}/,
  );
  assert.match(appShellSource, /const themeSelector = <ThemeSelector \/>;/);
  assert.match(appShellSource, /themeSelector=\{themeSelector\}/);
  assert.equal((appShellSource.match(/<ThemeSelector/g) ?? []).length, 1);
  assert.match(appShellSource, /<UserSessionControl \/>/);
});

test("mobile theme selector là mục cuối drawer sau toàn bộ nav links", () => {
  const navEnd = mobileNavSource.indexOf("</nav>");
  const selector = mobileNavSource.indexOf("<ThemeSelector\n              compact");
  const footer = mobileNavSource.lastIndexOf('className="mt-auto flex justify-end border-t border-border pt-3"');
  const contentEnd = mobileNavSource.indexOf("</Dialog.Content>");
  assert.ok(navEnd > -1 && selector > navEnd && footer > navEnd && selector < contentEnd);
  assert.match(mobileNavSource, /<nav[^>]*className="flex min-h-0 flex-1[^"]*overflow-y-auto"/);
  assert.match(mobileNavSource, /w-72 max-w-\[85vw\]/);
  assert.match(mobileNavSource, /h-10 shrink-0/);
  assert.match(mobileNavSource, /onEscapeKeyDown=\{\(event\) => \{\s*if \(themePickerOpen\) event\.preventDefault\(\)/);
  assert.match(mobileNavSource, /onOpenChange=\{setThemePickerOpen\}/);
});

test("mobile-nav.tsx: là Client Component với 'use client' ở đầu file", () => {
  assert.ok(
    /^\s*"use client"/.test(mobileNavSource),
    "mobile-nav.tsx phải là Client Component (cần state cho Sheet open)"
  );
});

test("mobile-nav.tsx: dùng radix-ui Dialog với Trigger, Content, Overlay", () => {
  assert.ok(mobileNavSource.includes('Dialog.Root'), "phải có Dialog.Root");
  assert.ok(mobileNavSource.includes('Dialog.Trigger'), "phải có Dialog.Trigger");
  assert.ok(mobileNavSource.includes('Dialog.Portal'), "phải có Dialog.Portal");
  assert.ok(mobileNavSource.includes('Dialog.Overlay'), "phải có Dialog.Overlay (backdrop)");
  assert.ok(mobileNavSource.includes('Dialog.Content'), "phải có Dialog.Content (panel)");
  assert.ok(mobileNavSource.includes('Dialog.Close'), "phải có Dialog.Close (nút đóng)");
});

test("mobile-nav.tsx: trigger có aria-label và aria-controls", () => {
  assert.ok(mobileNavSource.includes("aria-label=\"Mở menu điều hướng\""));
  assert.ok(mobileNavSource.includes("aria-controls=\"mobile-nav-sheet\""));
});

test("mobile-nav.tsx: trigger chỉ hiện dưới lg (<1024px, lg:hidden)", () => {
  assert.ok(
    mobileNavSource.includes("lg:hidden"),
    "trigger phải ẩn từ lg trở lên (mobile + tablet <1024px)"
  );
});

test("mobile-nav.tsx: KHÔNG import @/lib/ai-* (server boundary)", () => {
  assert.ok(
    !/from\s+["']@\/lib\/ai\//.test(mobileNavSource),
    "mobile-nav.tsx không được import @/lib/ai/*"
  );
  assert.ok(
    !/from\s+["']@\/lib\/ai-config\//.test(mobileNavSource),
    "mobile-nav.tsx không được import @/lib/ai-config/*"
  );
});

test("mobile-nav.tsx: không dùng localStorage / console.log / API key", () => {
  for (const forbidden of ["localStorage", "sessionStorage", "document.cookie", "console.log", "api_key", "API key", "Authorization", "Bearer"]) {
    assert.ok(!mobileNavSource.includes(forbidden), `mobile-nav.tsx không được dùng '${forbidden}'`);
  }
});

test("desktop-nav.tsx: là Client Component dùng usePathname + shared findActiveNavEntry (A1)", () => {
  assert.ok(desktopNavSource.includes('"use client"'), "desktop-nav.tsx phải là Client Component");
  assert.ok(desktopNavSource.includes("usePathname"), "dùng usePathname de tinh active");
  assert.ok(desktopNavSource.includes("findActiveNavEntry"), "dùng shared findActiveNavEntry (A1)");
});

test("desktop-nav.tsx: dùng next/link và có nav landmark", () => {
  assert.ok(desktopNavSource.includes('from "next/link"'), "phải dùng next/link");
  assert.ok(desktopNavSource.includes("<nav"), "phải có <nav>");
  assert.ok(desktopNavSource.includes("aria-label"), "phải có aria-label cho nav");
});

test("desktop-nav.tsx: ẩn dưới lg (<1024px, lg:flex)", () => {
  assert.ok(
    desktopNavSource.includes("lg:flex"),
    "desktop-nav phải ẩn dưới lg breakpoint"
  );
});

test("desktop-nav.tsx: link active có aria-current='page'", () => {
  assert.ok(desktopNavSource.includes('aria-current'), "phải set aria-current cho active link");
});

test("desktop-nav nhận các entry đã filter từ AppShell, không tự quyết định visibility", () => {
  assert.ok(desktopNavSource.includes("items: ReadonlyArray<DesktopNavItem>"));
  assert.ok(!desktopNavSource.includes("entriesForViewport"));
  assert.ok(desktopNavSource.includes('from "@/lib/navigation/registry"'));
  // Không hard-code label cũ (Pipeline Check) hay mới trong component.
  assert.ok(!desktopNavSource.includes("Pipeline check"));
  assert.ok(!desktopNavSource.includes("Nhập liệu trực tiếp"));
});

test("desktop nav client boundary only receives serializable fields; icons stay local", () => {
  assert.match(appShellSource, /const desktopMenuItems = projectNavMenuEntries\(desktopItems,\s*actor,\s*branding\)/);
  assert.match(appShellSource, /desktopItems:\s*desktopMenuItems/);
  assert.match(topNavShellSource, /<DesktopNav items=\{navigation\.desktopItems\} \/>/);
  assert.doesNotMatch(desktopNavSource, /\bNavEntry\b/, "client nav must not accept registry entries with component icons");
  assert.ok(desktopNavSource.includes('"project-operations": Building2'));
  assert.ok(desktopNavSource.includes('"direct-entry": ClipboardList'));
  assert.ok(desktopNavSource.includes('"finance": Landmark'), "desktop group icon for Tài chính");
});

test("desktop/mobile/sidebar nav have a local icon for every current registry entry", () => {
  for (const entry of CURRENT_NAV_ENTRIES) {
    const escapedId = entry.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const mapping = new RegExp(`["']?${escapedId}["']?\\s*:`);
    assert.match(desktopNavSource, mapping, `desktop icon missing for ${entry.id}`);
    assert.match(mobileNavSource, mapping, `mobile icon missing for ${entry.id}`);
    assert.match(sidebarNavSource, mapping, `sidebar icon missing for ${entry.id}`);
  }
  for (const src of [appShellSource, desktopNavSource, mobileNavSource, sidebarNavSource]) {
    assert.doesNotMatch(src, /workforce-offboarding/, "removed workforce-offboarding must have no lingering shell refs");
    assert.doesNotMatch(src, /crm-re-engagement/, "removed crm-re-engagement must have no lingering shell refs");
  }
  assert.match(
    appShellSource,
    /const CRM_NAV_ENTRY_IDS = new Set\(\[\s*"crm-leads",\s*"crm-inbox",\s*"crm-management",?\s*\]\)/,
  );
});

test("mobile-nav nhận danh sách server-filtered, dùng usePathname + shared findActiveNavEntry, không đọc env", () => {
  assert.ok(mobileNavSource.includes("items: ReadonlyArray<MobileNavItem>"));
  assert.ok(!mobileNavSource.includes("entriesForViewport"));
  assert.ok(!mobileNavSource.includes("process.env"));
  // A1: mobile dùng chung findActiveNavEntry với DesktopNav và ActivePageLabel.
  assert.ok(mobileNavSource.includes("findActiveNavEntry"));
  assert.ok(mobileNavSource.includes("usePathname"));
  assert.ok(mobileNavSource.includes('"project-operations": Building2'), "mobile co icon cho Dự án");
  assert.ok(!mobileNavSource.includes("Pipeline check"));
  assert.ok(!mobileNavSource.includes("Nhập liệu trực tiếp"));
});

test("desktop-nav.tsx & mobile-nav.tsx: KHÔNG có chuỗi 'Google Sheets' hay 'n8n'", () => {
  assert.ok(!/Google Sheets/i.test(desktopNavSource), "desktop-nav không nhắc Google Sheets");
  assert.ok(!/\bn8n\b/i.test(desktopNavSource), "desktop-nav không nhắc n8n");
  assert.ok(!/Google Sheets/i.test(mobileNavSource), "mobile-nav không nhắc Google Sheets");
  assert.ok(!/\bn8n\b/i.test(mobileNavSource), "mobile-nav không nhắc n8n");
});

test("app-shell.tsx: gates partner nav entries by DIRECT_ENTRY_API_ENABLED and links partner logo and Tin tuyển dụng safely", () => {
  assert.match(appShellSource, /partnerPortalEnabled = process\.env\.DIRECT_ENTRY_API_ENABLED === "true"/);
  assert.match(appShellSource, /"partner-public-jobs"/);
  assert.match(appShellSource, /"partner-recruitment"/);
  assert.match(appShellSource, /"partner-workers"/);
  assert.match(appShellSource, /"partner-finance"/);
  assert.match(appShellSource, /"partner-profile"/);
  assert.match(appShellSource, /resolvePublicPortalUrl\("\/viec-lam",\s*\{\s*publicPortalHost,?\s*\}\)/);
  assert.match(surfaceScopeSource, /actor\?\.partner_account/);
});

test("Vendor DesktopNav & MobileNav promote top-level items in exact order without Công việc của tôi group", async () => {
  const { filterEntriesForActor, findActiveNavEntry, groupNavEntries, projectNavMenuEntries } = await import("../../lib/navigation/registry.ts");
  const { decideNavEntryVisibility } = await import("../../lib/navigation/registry-capability.ts");
  const { resolvePublicPortalUrl } = await import("../../lib/portal/host.ts");

  const vendorActor = {
    capabilities: [],
    scopes: [],
    partner_account: { partner_kind: "VENDOR", must_change_password: false },
  };
  const applyPartnerJobsHref = (items, publicPortalHost) => {
    const href = resolvePublicPortalUrl("/viec-lam", { publicPortalHost });
    return items.map((item) => (item.id === "partner-public-jobs" ? { ...item, path: href } : item));
  };

  const prevCanonical = process.env.PUBLIC_JOBS_CANONICAL_HOST;
  try {
    for (const viewport of ["desktop", "mobile"]) {
      const entries = filterEntriesForActor({
        viewport,
        directEntryEnabled: true,
        actor: vendorActor,
        decide: (entry) =>
          decideNavEntryVisibility({
            capabilityKey: entry.capability,
            actor: vendorActor,
            viewport,
            entryVisibleInViewport: entry.visibility[viewport],
          }),
      });

      const publicGrouped = groupNavEntries(applyPartnerJobsHref(projectNavMenuEntries(entries, vendorActor), true));
      assert.deepEqual(
        publicGrouped.map((node) =>
          node.type === "entry"
            ? { id: node.entry.id, label: node.entry.label, path: node.entry.path }
            : { group: node.id, children: node.entries.map((entry) => entry.id) },
        ),
        [
          { id: "partner-public-jobs", label: "Tin tuyển dụng", path: "/viec-lam" },
          { id: "partner-recruitment", label: "Tuyển dụng của tôi", path: "/partner/recruitment" },
          { id: "partner-workers", label: "Danh sách NLĐ", path: "/partner/workers" },
          { id: "partner-finance", label: "Sổ công nợ", path: "/partner/finance" },
        ],
      );

      assert.equal(findActiveNavEntry("/partner/recruitment", publicGrouped.map((n) => n.entry))?.id, "partner-recruitment");
      assert.equal(findActiveNavEntry("/partner/workers", publicGrouped.map((n) => n.entry))?.id, "partner-workers");
      assert.equal(findActiveNavEntry("/partner/finance", publicGrouped.map((n) => n.entry))?.id, "partner-finance");

      delete process.env.PUBLIC_JOBS_CANONICAL_HOST;
      const prodBiGrouped = groupNavEntries(applyPartnerJobsHref(projectNavMenuEntries(entries, vendorActor), false));
      assert.equal(prodBiGrouped[0]?.type, "entry");
      assert.equal(prodBiGrouped[0]?.entry.path, "https://hrpartner.vn/viec-lam");

      process.env.PUBLIC_JOBS_CANONICAL_HOST = "x-ai.click";
      const greenBiGrouped = groupNavEntries(applyPartnerJobsHref(projectNavMenuEntries(entries, vendorActor), false));
      assert.equal(greenBiGrouped[0]?.type, "entry");
      assert.equal(greenBiGrouped[0]?.entry.path, "https://x-ai.click/viec-lam");
    }
  } finally {
    if (prevCanonical === undefined) delete process.env.PUBLIC_JOBS_CANONICAL_HOST;
    else process.env.PUBLIC_JOBS_CANONICAL_HOST = prevCanonical;
  }

  assert.match(desktopNavSource, /groupNavEntries\(items\)/);
  assert.match(desktopNavSource, /!entry\.path\.startsWith\("\/"\)/);
  assert.match(mobileNavSource, /groupNavEntries\(items\)/);
  assert.match(mobileNavSource, /!entry\.path\.startsWith\("\/"\)/);
});

test("desktop-nav.tsx & mobile-nav.tsx: KHÔNG có client-side role/filter giả (Admin/Kế toán/Leader)", () => {
  // Bảo đảm App Shell không hard-code UI role (đó là việc của P3 RBAC thật).
  for (const src of [desktopNavSource, mobileNavSource]) {
    assert.ok(!/role\s*===?\s*["']admin["']/i.test(src), "không hard-code role admin");
    assert.ok(!/Admin|Kế toáni|Leader/i.test(src.replace(/\badmin\b/gi, "")),
      "không hard-code UI role label (entry id 'admin' được phép)");
  }
});

test("PageShell & globals.css unify Web BI content frame at max-w-[1440px] without nested double-padding", () => {
  const pageShellSource = readFileSync(new URL("../ui/page-shell.tsx", import.meta.url), "utf8");
  const globalsCssSource = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");

  assert.match(pageShellSource, /export const BI_CONTENT_FRAME_CLASS\s*=\s*"mx-auto w-full max-w-\[1440px\] px-4 py-4 sm:px-6 sm:py-6"/);
  assert.match(pageShellSource, /data-bi-page-frame="true"/);
  assert.match(pageShellSource, /!hasCustomMaxWidth && "max-w-\[1440px\]"/);
  assert.match(pageShellSource, /!hasCustomPadding && "px-4 py-4 sm:px-6 sm:py-6"/);

  for (const selector of [
    '[data-bi-page-frame="true"] [data-bi-page-frame="true"]',
    '[data-bi-page-frame="true"] [data-ui-page-shell="true"]',
    '[data-admin-subnav="true"] ~ [data-ui-page-shell="true"]',
    '[data-admin-subnav="true"] ~ * [data-ui-page-shell="true"]',
    '[role="tabpanel"] > main[data-bi-page-frame="true"]',
  ]) {
    assert.ok(
      globalsCssSource.includes(selector),
      `globals.css missing nested frame reset selector: ${selector}`,
    );
  }
});

test("header controls keep Megaphone quick link for Bản tin HRPartner, remove ApplicationNotificationsControl from AppShell, and keep compact 1024px fit", () => {
  const notificationsSource = readFileSync(
    new URL("./application-notifications-control.tsx", import.meta.url),
    "utf8",
  );
  const userSessionSource = readFileSync(
    new URL("./user-session-control.tsx", import.meta.url),
    "utf8",
  );

  assert.match(notificationsSource, /export const JOB_APPLICATIONS_CHANGED_EVENT/);
  assert.doesNotMatch(appShellSource, /ApplicationNotificationsControl/);
  assert.doesNotMatch(appShellSource, /application-notifications-control/);

  assert.match(appShellSource, /import \{ Megaphone \} from "lucide-react"/);
  assert.doesNotMatch(appShellSource, /\bBell\b/);
  assert.match(
    appShellSource,
    /const canViewBulletins =\s*desktopMenuItems\.some\(\(item\) => item\.id === "bulletins"\) \|\|\s*mobileMenuItems\.some\(\(item\) => item\.id === "bulletins"\)/,
  );
  assert.match(
    appShellSource,
    /biInternalSurface && !\(publicPortalHost \|\| actor\?\.worker_account\) && canViewBulletins/,
  );
  assert.match(appShellSource, /href="\/bulletins"/);
  assert.match(appShellSource, /const bulletinsLabel = `Bản tin \$\{branding\.brandName\}`;/);
  assert.match(appShellSource, /aria-label=\{bulletinsLabel\}/);
  assert.match(appShellSource, /title=\{bulletinsLabel\}/);
  assert.match(appShellSource, /data-testid="bulletins-header-link"/);
  assert.match(appShellSource, /<Megaphone className="h-4 w-4" aria-hidden="true" \/>/);

  assert.match(topNavShellSource, /lg:flex-nowrap lg:gap-1 lg:px-2\.5 xl:gap-1\.5 xl:px-4 2xl:gap-2\.5 2xl:px-6/);
  assert.match(topNavShellSource, /className="h-6 w-auto xl:h-7 2xl:h-9"/);
  assert.match(desktopNavSource, /ChevronDown className="h-3 w-3 shrink-0 xl:h-3\.5 xl:w-3\.5"/);
  assert.match(desktopNavSource, /xl:px-2 xl:text-\[13px\] 2xl:gap-1\.5 2xl:px-3 2xl:text-sm/);
  assert.match(userSessionSource, /max-w-\[6\.25rem\]/);
  assert.match(userSessionSource, /lg:max-w-\[7\.5rem\] lg:px-2 xl:max-w-\[10rem\]/);
});

test("AppShell surface boundary keeps surface='worker_portal' and surface='partner_portal' isolated when actor === null", () => {
  assert.match(appShellSource, /surface\?:\s*AppShellSurface/);
  assert.match(
    appShellSource,
    /biInternalSurface && appearance\s*\?\s*resolveSafeLayoutAndTheme\(appearance\.theme,\s*appearance\.skins\)\.layoutId\s*:\s*DEFAULT_BI_LAYOUT_ID/,
  );
  assert.match(
    appShellSource,
    /if \(biInternalSurface\)\s*\{\s*return \(\s*<BiShellSwitcher[\s\S]*?serverLayoutId=\{serverLayoutId\}/,
  );
  assert.match(appShellSource, /return \(\s*<TopNavShell/);
  assert.doesNotMatch(surfaceScopeSource, /\bUiSurfaceScope\b|\bBiLayoutId\b|\bresolveUiSurfaceScope\b|\bresolveEffectiveBiLayout\b/);
  assert.match(appShellSource, /resolveAppShellSurface\(/);
  assert.match(appShellSource, /isAppShellEntryAllowedInSurface\(/);
  assert.match(appShellSource, /resolveAppShellBrandHref\(/);
  assert.match(appShellSource, /isBiInternalSurface\(effectiveSurface\)/);

  const partnerIds = new Set([
    "partner-public-jobs",
    "partner-recruitment",
    "partner-workers",
    "partner-finance",
    "partner-profile",
  ]);
  const workerIds = new Set([
    "worker-profile",
    "worker-history",
    "worker-account",
    "worker-attendance",
  ]);

  for (const dedicatedSurface of ["worker_portal", "partner_portal"]) {
    const resolvedSurface = resolveAppShellSurface({
      surface: dedicatedSurface,
      publicPortalHost: false,
      actor: null,
    });
    assert.equal(resolvedSurface, dedicatedSurface);
    assert.equal(isBiInternalSurface(resolvedSurface), false);
    assert.equal(
      resolveAppShellBrandHref({ surface: resolvedSurface, publicPortalHost: false, actor: null }),
      dedicatedSurface === "worker_portal" ? "/worker/profile" : "/partner",
    );

    for (const viewport of ["desktop", "mobile"]) {
      const entries = filterEntriesForActor({
        viewport,
        directEntryEnabled: true,
        actor: null,
        decide: (entry) =>
          isAppShellEntryAllowedInSurface({
            surface: resolvedSurface,
            entryId: entry.id,
            actor: null,
            partnerNavEntryIds: partnerIds,
            workerNavEntryIds: workerIds,
          }) &&
          decideNavEntryVisibility({
            capabilityKey: entry.capability,
            actor: null,
            viewport,
            entryVisibleInViewport: entry.visibility[viewport],
          }),
      });
      assert.deepEqual(
        entries,
        [],
        `${dedicatedSurface} (${viewport}) with actor=null must return 0 nav entries and never fall back to /dashboard`,
      );
    }
  }
});

test("TemporaryUnavailable supports surface-specific backHref and backLabel with safe BI defaults", () => {
  assert.match(temporaryUnavailableSource, /backHref\s*=\s*"\/dashboard"/);
  assert.match(temporaryUnavailableSource, /backLabel\s*=\s*"Về Dashboard"/);
  assert.match(temporaryUnavailableSource, /backHref\?:\s*string/);
  assert.match(temporaryUnavailableSource, /backLabel\?:\s*string/);
  assert.match(temporaryUnavailableSource, /<Link href=\{backHref\}/);
  assert.match(temporaryUnavailableSource, /\{backLabel\}/);
  assert.match(temporaryUnavailableSource, /router\.refresh\(\)/);
  assert.match(temporaryUnavailableSource, /Thử lại/);
});

test("sidebar-shell.tsx & top-nav-shell.tsx preserve min-w-0 flex safety and layout contracts", () => {
  assert.match(topNavShellSource, /<main className="min-w-0 flex-1">\{children\}<\/main>/);
  assert.match(sidebarShellSource, /data-ui-surface=\{navigation\.surface\}/);
  assert.match(sidebarShellSource, /data-bi-layout="sidebar"/);
  assert.match(sidebarShellSource, /className="flex min-h-full w-full flex-1 flex-col lg:flex-row"/);
  assert.match(sidebarShellSource, /<aside[\s\S]*?aria-label="Thanh bên điều hướng"[\s\S]*?lg:sticky lg:top-0 lg:flex lg:h-dvh/);
  assert.match(sidebarShellSource, /className="flex min-h-full min-w-0 flex-1 flex-col"/);
  assert.match(sidebarShellSource, /<main className="min-w-0 flex-1">\{children\}<\/main>/);
  assert.match(sidebarShellSource, /<SidebarNav items=\{navigation\.desktopItems\} \/>/);
  assert.match(sidebarShellSource, /<MobileNav items=\{navigation\.mobileItems\} \/>/);
  assert.match(sidebarShellSource, /<ActivePageLabel items=\{navigation\.activeLabelItems\} \/>/);
  assert.match(sidebarShellSource, /<BiBrandLogo[\s\S]*?allowPreview=\{navigation\.brand\.allowPreview\}/);
  assert.ok(!sidebarShellSource.includes("overflow-hidden"), "sidebar-shell.tsx không được clip menu/dropdown");
  assert.ok(!sidebarShellSource.includes("transition-all"), "sidebar-shell.tsx không được dùng transition-all");
});

test("sidebar-nav.tsx supports accordion groups, active query matching, live leave badge, and security hygiene", () => {
  assert.ok(/^\s*"use client"/.test(sidebarNavSource), "sidebar-nav.tsx phải là Client Component");
  assert.match(sidebarNavSource, /usePathname/);
  assert.match(sidebarNavSource, /useSearchParams/);
  assert.match(sidebarNavSource, /findActiveNavEntry\(pathname,\s*items,\s*searchParams\)/);
  assert.match(sidebarNavSource, /groupNavEntries\(items\)/);
  assert.match(sidebarNavSource, /NAV_SUBGROUP_LABELS/);
  assert.match(sidebarNavSource, /subscribeLeavePendingApprovalCount/);
  assert.match(sidebarNavSource, /data-testid="leave-approvals-nav-badge"/);
  assert.match(sidebarNavSource, /aria-label="Điều hướng chính"/);
  assert.match(sidebarNavSource, /aria-expanded=\{isExpanded\}/);
  assert.match(sidebarNavSource, /aria-current=\{isActive \? "page" : undefined\}/);
  assert.match(sidebarNavSource, /aria-current=\{entryActive \? "page" : undefined\}/);
  assert.match(sidebarNavSource, /!entry\.path\.startsWith\("\/"\)/);
  assert.match(sidebarNavSource, /"admin-settings-appearance":\s*Palette/);
  assert.match(sidebarNavSource, /"finance":\s*Landmark|finance:\s*Landmark/);
  assert.ok(!sidebarNavSource.includes("transition-all"), "sidebar-nav.tsx không được dùng transition-all");
  assert.ok(!sidebarNavSource.includes("overflow-hidden"), "sidebar-nav.tsx không được dùng overflow-hidden");
  assert.ok(!sidebarNavSource.includes("process.env"), "sidebar-nav.tsx không được đọc process.env");
  assert.ok(!/Google Sheets/i.test(sidebarNavSource));
  assert.ok(!/\bn8n\b/i.test(sidebarNavSource));
  assert.ok(!/role\s*===?\s*["']admin["']/i.test(sidebarNavSource));
});

test("bi-shell-switcher.tsx dispatches internal BI layout with a single reconciliation-stable <main>{children}</main> tree", () => {
  assert.ok(/^\s*"use client"/.test(biShellSwitcherSource), "bi-shell-switcher.tsx phải là Client Component");
  assert.match(topNavShellSource, /export function TopNavHeaderBar\(/);
  assert.match(sidebarShellSource, /export function SidebarAside\(/);
  assert.match(sidebarShellSource, /export function SidebarUtilityBar\(/);
  assert.match(biShellSwitcherSource, /useOptionalBiAppearancePreview/);
  assert.match(biShellSwitcherSource, /previewContext\?\.preview\?\.layoutId/);
  assert.match(biShellSwitcherSource, /key="bi-shell-aside"/);
  assert.match(biShellSwitcherSource, /key="bi-shell-main-column"/);
  assert.match(biShellSwitcherSource, /<SidebarAside[\s\S]*?navigation=\{nextNavigation\}/);
  assert.match(biShellSwitcherSource, /<SidebarUtilityBar/);
  assert.match(biShellSwitcherSource, /<TopNavHeaderBar/);
  assert.equal((biShellSwitcherSource.match(/<main\b/g) ?? []).length, 1);
  assert.match(biShellSwitcherSource, /<main className="min-w-0 flex-1">\{children\}<\/main>/);
  assert.doesNotMatch(biShellSwitcherSource, /<SidebarShell\b/);
  assert.doesNotMatch(biShellSwitcherSource, /<TopNavShell\b/);
  assert.ok(!biShellSwitcherSource.includes("overflow-hidden"), "bi-shell-switcher.tsx không được clip menu/dropdown");
  assert.ok(!biShellSwitcherSource.includes("transition-all"), "bi-shell-switcher.tsx không được dùng transition-all");
});

function loadActivePageLabelExports() {
  const fullPath = path.join(import.meta.dirname, "active-page-label.tsx");
  const source = readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  const localRequire = Module.createRequire(fullPath);
  const customRequire = (specifier) => {
    if (specifier === "next/navigation") {
      return { usePathname: () => "/dashboard", useSearchParams: () => new URLSearchParams() };
    }
    if (specifier === "@/lib/navigation/registry") {
      return { findActiveNavEntry: () => null };
    }
    return localRequire(specifier);
  };
  const fn = new Function("exports", "require", "module", "__filename", "__dirname", outputText);
  fn(mod.exports, customRequire, mod, fullPath, import.meta.dirname);
  return mod.exports;
}

test("active-page-label.tsx and globals.css never flash/fade <main> or re-animate panels on in-page ?tab= switches", () => {
  const activePageLabelSource = readFileSync(
    new URL("./active-page-label.tsx", import.meta.url),
    "utf8",
  );
  const globalsCssSource = readFileSync(
    new URL("../../app/globals.css", import.meta.url),
    "utf8",
  );

  // Preserves A1/A2 query-aware active label resolution
  assert.match(activePageLabelSource, /findActiveNavEntry\(pathname,\s*items,\s*searchParams\)/);
  // Capture-phase click listener ensures Next.js <Link> progress starts before React preventDefault()
  assert.match(activePageLabelSource, /document\.addEventListener\("click",\s*onDocumentClick,\s*true\)/);
  assert.match(activePageLabelSource, /document\.removeEventListener\("click",\s*onDocumentClick,\s*true\)/);
  // Safety timeout + StrictMode resume + timer cleanup prevent stuck/cancelled loading bars
  assert.match(activePageLabelSource, /ROUTE_PROGRESS_SAFETY_MS/);
  assert.match(activePageLabelSource, /finishingPathRef/);
  assert.match(activePageLabelSource, /clearTimers\(/);
  // Route progress & h1 focus must react strictly to pathname changes, never searchParams/tab switches
  assert.match(activePageLabelSource, /\},\s*\[pathname\]\);/);
  assert.doesNotMatch(activePageLabelSource, /routeKey/);
  // Never runs WAAPI .animate() fade/stagger/pill-stretch over <main>, sections, rows, or tab pills
  assert.doesNotMatch(activePageLabelSource, /\.animate\(/);
  assert.doesNotMatch(activePageLabelSource, /\[role="tab"\]/);
  assert.doesNotMatch(activePageLabelSource, /data-route-state/);
  // Never dims <main> during route transitions
  assert.doesNotMatch(globalsCssSource, /html\[data-route-state="loading"\]\s+main/);
});

test("shouldStartRouteProgress skips same-pathname ?tab= links and /api/ downloads but enables cross-pathname links", () => {
  const { shouldStartRouteProgress } = loadActivePageLabelExports();
  const baseLocation = {
    href: "https://bi.hrpvietnam.vn/crm/management?tab=approval",
    origin: "https://bi.hrpvietnam.vn",
    pathname: "/crm/management",
  };

  assert.equal(
    shouldStartRouteProgress(
      {
        rawHref: "/crm/management?tab=analytics",
        href: "https://bi.hrpvietnam.vn/crm/management?tab=analytics",
        target: "",
        hasDownload: false,
      },
      baseLocation,
    ),
    false,
    "Same-pathname ?tab= switch must NOT start route progress",
  );

  assert.equal(
    shouldStartRouteProgress(
      {
        rawHref: "/crm/management/",
        href: "https://bi.hrpvietnam.vn/crm/management/",
        target: "",
        hasDownload: false,
      },
      baseLocation,
    ),
    false,
    "Trailing-slash same pathname must NOT start route progress",
  );

  assert.equal(
    shouldStartRouteProgress(
      {
        rawHref: "/api/workforce/offboarding/export",
        href: "https://bi.hrpvietnam.vn/api/workforce/offboarding/export",
        target: "",
        hasDownload: false,
      },
      baseLocation,
    ),
    false,
    "Plain /api/ export links without download attr must NOT freeze route progress",
  );

  assert.equal(
    shouldStartRouteProgress(
      {
        rawHref: "/api/direct-entry/entries/123/download",
        href: "https://bi.hrpvietnam.vn/api/direct-entry/entries/123/download",
        target: "",
        hasDownload: false,
      },
      baseLocation,
    ),
    false,
    "Plain /api/ file download links must NOT freeze route progress",
  );

  assert.equal(
    shouldStartRouteProgress(
      {
        rawHref: "https://example.com/profile",
        href: "https://example.com/profile",
        target: "",
        hasDownload: false,
      },
      baseLocation,
    ),
    false,
    "External links must NOT start route progress",
  );

  assert.equal(
    shouldStartRouteProgress(
      {
        rawHref: "/profile",
        href: "https://bi.hrpvietnam.vn/profile",
        target: "_blank",
        hasDownload: false,
      },
      baseLocation,
    ),
    false,
    "New-tab links must NOT start route progress",
  );

  assert.equal(
    shouldStartRouteProgress(
      {
        rawHref: "#top",
        href: "https://bi.hrpvietnam.vn/crm/management#top",
        target: "",
        hasDownload: false,
      },
      baseLocation,
    ),
    false,
    "Hash links must NOT start route progress",
  );

  assert.equal(
    shouldStartRouteProgress(
      {
        rawHref: "/profile",
        href: "https://bi.hrpvietnam.vn/profile",
        target: "",
        hasDownload: false,
      },
      baseLocation,
    ),
    true,
    "Cross-pathname internal links MUST start route progress",
  );

  assert.equal(
    shouldStartRouteProgress(
      {
        rawHref: "/dashboard?tab=cccd-review",
        href: "https://bi.hrpvietnam.vn/dashboard?tab=cccd-review",
        target: "_self",
        hasDownload: false,
      },
      baseLocation,
    ),
    true,
    "Cross-pathname internal links with query params MUST start route progress",
  );
});

test("Sidebar desktop layout pins utility cluster in bottom-left SidebarAside footer, hides desktop right-column header, and preserves TopNav + Mobile", () => {
  const glassCssSource = readFileSync(new URL("../../app/hrpartner-glass.css", import.meta.url), "utf8");
  const themeSelectorSource = readFileSync(
    new URL("../dashboard/theme-selector.tsx", import.meta.url),
    "utf8",
  );
  const chromePlacementSource = readFileSync(
    new URL("./chrome-placement-context.tsx", import.meta.url),
    "utf8",
  );

  // Desktop right-column header is hidden (lg:hidden) ONLY in sidebar layout; TopNav stays completely intact.
  assert.match(biShellSwitcherSource, /isSidebar && "lg:hidden"/);
  assert.match(sidebarShellSource, /<header[\s\S]*?data-bi-chrome="header"[\s\S]*?lg:hidden/);
  assert.doesNotMatch(topNavShellSource, /lg:hidden[^>]*>[\s\S]*?<TopNavHeaderBar/);
  assert.match(topNavShellSource, /<header className="sticky top-0 z-20 border-b border-border\/60 bg-background\/88 backdrop-blur-md print:hidden">/);

  // ActivePageLabel sits outside the lg:hidden <header> in BiShellSwitcher and SidebarShell so route progress + sr-only remain active on desktop.
  assert.ok(
    biShellSwitcherSource.indexOf("</header>") < biShellSwitcherSource.indexOf("<ActivePageLabel"),
    "BiShellSwitcher must render ActivePageLabel outside <header> so desktop sidebar keeps route progress and a11y label",
  );
  assert.ok(
    sidebarShellSource.indexOf("</header>") < sidebarShellSource.indexOf("<ActivePageLabel"),
    "SidebarShell must render ActivePageLabel outside <header> so desktop sidebar keeps route progress and a11y label",
  );

  // SidebarAside passes the entire utility cluster into a pinned bottom footer with sidebar-footer placement context and scrollable nav above.
  assert.match(
    biShellSwitcherSource,
    /<SidebarAside[\s\S]*?notificationsControl=\{notificationsControl\}[\s\S]*?bulletinsControl=\{bulletinsControl\}[\s\S]*?sessionControl=\{sessionControl\}[\s\S]*?themeSelector=\{themeSelector\}/,
  );
  assert.match(sidebarShellSource, /className="min-h-0 flex-1 overflow-y-auto px-2\.5 py-3"/);
  assert.match(
    sidebarShellSource,
    /data-bi-chrome-part="sidebar-footer"[\s\S]*?<SidebarViewportGate[\s\S]*?target="desktop"[\s\S]*?<AppShellChromePlacementProvider placement="sidebar-footer">[\s\S]*?\{notificationsControl\}[\s\S]*?\{bulletinsControl\}[\s\S]*?\{themeSelector\}[\s\S]*?\{sessionControl\}/,
  );
  // Mobile utility bar wraps shared controls in SidebarViewportGate target="mobile" so desktop & mobile never mount duplicates.
  assert.match(
    sidebarShellSource,
    /<SidebarViewportGate target="mobile">[\s\S]*?\{notificationsControl\}[\s\S]*?\{bulletinsControl\}[\s\S]*?\{sessionControl\}[\s\S]*?<\/SidebarViewportGate>/,
  );

  // Viewport gate uses useSyncExternalStore with null server snapshot to guarantee 0 hydration mismatch and 0 duplicate client fetches.
  assert.match(chromePlacementSource, /useSyncExternalStore/);
  assert.match(chromePlacementSource, /const DESKTOP_MEDIA_QUERY = "\(min-width: 1024px\)"/);
  assert.match(chromePlacementSource, /function getDesktopViewportServerSnapshot\(\): null/);

  // ThemeSelector portals with data-bi-overlay="true" and prefers opening upward in sidebar-footer.
  assert.match(themeSelectorSource, /useAppShellChromePlacement/);
  assert.match(themeSelectorSource, /data-bi-overlay="true"/);
  assert.match(themeSelectorSource, /const openUpward = isSidebarFooter/);

  // hrpartner-glass.css styles sidebar footer controls cleanly without heavy nested shadows.
  assert.match(glassCssSource, /\[data-bi-chrome-part="sidebar-footer"\]/);
});

test("SidebarViewportGate runtime: mounts only ONE breakpoint slot across SSR, Desktop (>= 1024px), and Mobile (< 1024px)", async () => {
  const fullPath = path.join(import.meta.dirname, "chrome-placement-context.tsx");
  const source = readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  });

  const localRequire = Module.createRequire(fullPath);
  const React = localRequire("react");
  const { renderToStaticMarkup } = localRequire("react-dom/server");

  const mod = { exports: {} };
  const fn = new Function("exports", "require", "module", "__filename", "__dirname", outputText);
  fn(mod.exports, localRequire, mod, fullPath, import.meta.dirname);
  const { SidebarViewportGate } = mod.exports;

  // 1. SSR (getServerSnapshot === null): neither desktop nor mobile children mount; desktop renders fallback placeholder.
  const ssrHtml = renderToStaticMarkup(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(
        SidebarViewportGate,
        { target: "desktop", fallback: React.createElement("div", { "data-slot": "skeleton" }) },
        React.createElement("div", { "data-slot": "desktop-controls" }),
      ),
      React.createElement(
        SidebarViewportGate,
        { target: "mobile" },
        React.createElement("div", { "data-slot": "mobile-controls" }),
      ),
    ),
  );
  assert.match(ssrHtml, /data-slot="skeleton"/);
  assert.doesNotMatch(ssrHtml, /data-slot="desktop-controls"/);
  assert.doesNotMatch(ssrHtml, /data-slot="mobile-controls"/);

  // 2. Client snapshots with simulated matchMedia (desktop = true vs mobile = false) via minimal useSyncExternalStore hook
  const originalWindow = globalThis.window;
  let desktopMatches = true;
  const listeners = new Set();
  globalThis.window = {
    matchMedia: () => ({
      matches: desktopMatches,
      addEventListener: (_event, cb) => listeners.add(cb),
      removeEventListener: (_event, cb) => listeners.delete(cb),
    }),
  };
  try {
    const clientMod = { exports: {} };
    const clientRequire = (specifier) => {
      if (specifier === "react") {
        return {
          ...React,
          useSyncExternalStore: (subscribe, getSnapshot) => {
            const unsub = subscribe(() => {});
            unsub();
            return getSnapshot();
          },
        };
      }
      return localRequire(specifier);
    };
    fn(clientMod.exports, clientRequire, clientMod, fullPath, import.meta.dirname);
    const { SidebarViewportGate: ClientGate } = clientMod.exports;

    // Desktop (>= 1024px): ONLY desktop slot mounts
    desktopMatches = true;
    const desktopHtml = renderToStaticMarkup(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ClientGate, { target: "desktop" }, React.createElement("span", null, "DESKTOP_ONLY")),
        React.createElement(ClientGate, { target: "mobile" }, React.createElement("span", null, "MOBILE_ONLY")),
      ),
    );
    assert.match(desktopHtml, /DESKTOP_ONLY/);
    assert.doesNotMatch(desktopHtml, /MOBILE_ONLY/);

    // Mobile (< 1024px): ONLY mobile slot mounts
    desktopMatches = false;
    const mobileHtml = renderToStaticMarkup(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ClientGate, { target: "desktop" }, React.createElement("span", null, "DESKTOP_ONLY")),
        React.createElement(ClientGate, { target: "mobile" }, React.createElement("span", null, "MOBILE_ONLY")),
      ),
    );
    assert.doesNotMatch(mobileHtml, /DESKTOP_ONLY/);
    assert.match(mobileHtml, /MOBILE_ONLY/);
    assert.equal(listeners.size, 0, "subscription cleanup removes listener");
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});

test("desktop-nav.tsx: tách biệt trạng thái active vs highlighted và có flex flex-col gap-1 cho submenu", () => {
  assert.match(
    desktopNavSource,
    /<DropdownMenu\.Content[\s\S]*?className="[^"]*\bflex\b[^"]*\bflex-col\b[^"]*\bgap-1\b[^"]*"/,
    "DropdownMenu.Content phải dùng flex flex-col gap-1 để các mục submenu không dính sát nhau",
  );
  assert.match(
    desktopNavSource,
    /entryActive\s*\?\s*"bg-\[var\(--selected-bg\)\] font-semibold text-primary ring-1 ring-primary\/15 data-\[highlighted\]:bg-\[var\(--selected-bg\)\] data-\[highlighted\]:text-primary"\s*:\s*"text-muted hover:bg-surface-hover hover:text-\[var\(--navy\)\] data-\[highlighted\]:bg-surface-hover data-\[highlighted\]:text-\[var\(--navy\)\]"/,
    "Mục submenu đang active và mục đang hover/highlighted phải tách biệt rõ nền và màu chữ",
  );
  assert.doesNotMatch(
    desktopNavSource,
    /"data-\[highlighted\]:bg-\[var\(--selected-bg\)\] data-\[highlighted\]:text-primary",/,
    "Không dùng chung màu active [var(--selected-bg)] cho data-[highlighted] của mục không active",
  );
});

test("standardized menu PageHeaders omit decorative eyebrows and redundant top-of-page info banners", () => {
  const standardizedWorkspaces = [
    "../salary-advances/salary-advance-workspace.tsx",
    "../workday-payroll/workday-payroll-workspace.tsx",
    "../bulletins/bulletin-workspace.tsx",
    "../approvals/approval-hub-workspace.tsx",
    "../leave/leave-management-workspace.tsx",
    "../work-reports/work-reports-shell.tsx",
    "../project-hub/project-hub-list-workspace.tsx",
    "../branches/branch-list-workspace.tsx",
    "../admin/person-list-manager.tsx",
    "../admin/permission-groups-manager.tsx",
    "../admin/department-list-manager.tsx",
    "../admin/worker-edit-history-manager.tsx",
  ];
  const forbiddenBannerTokens = [
    "salary-advance-business-notice-banner",
    "wp-readonly-banner",
    "Phạm vi dữ liệu",
    "Nguyên tắc phân quyền theo nhóm",
    "Quản lý tập trung trạng thái làm việc và đăng nhập",
  ];
  for (const rel of standardizedWorkspaces) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.match(src, /<PageHeader\b/, `${rel} must use <PageHeader`);
    const headers = src.match(/<PageHeader\b[\s\S]*?(?:\/>|actions=\{)/g) ?? [];
    for (const h of headers) {
      assert.doesNotMatch(h, /\beyebrow=/, `${rel} PageHeader must omit decorative eyebrow`);
    }
    for (const token of forbiddenBannerTokens) {
      assert.equal(src.includes(token), false, `${rel} must not contain static banner token ${token}`);
    }
  }
});

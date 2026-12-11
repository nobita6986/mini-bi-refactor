import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const component = readFileSync(new URL("./admin-subnav.tsx", import.meta.url), "utf8");
const desktopNav = readFileSync(new URL("../app-shell/desktop-nav.tsx", import.meta.url), "utf8");
const mobileNav = readFileSync(new URL("../app-shell/mobile-nav.tsx", import.meta.url), "utf8");
const registry = readFileSync(new URL("../../lib/navigation/registry.ts", import.meta.url), "utf8");
const adminLayout = readFileSync(new URL("../../app/admin/layout.tsx", import.meta.url), "utf8");

test("Admin subnav renders canonical active state and exactly one current tab from pathname", () => {
  assert.match(component, /const pathname = usePathname\(\)/);
  assert.match(component, /isAdminSectionActive\(pathname, section\.href\)/);
  assert.match(component, /aria-current=\{current \? "page" : undefined\}/);
  assert.match(component, /border-primary/);
  assert.match(component, /bg-primary\/10/);
  assert.match(component, /font-semibold/);
  assert.match(component, /focus-visible:ring-2/);
  assert.match(component, /flex flex-nowrap sm:flex-wrap gap-1 sm:gap-2/);
  assert.match(adminLayout, /<Suspense fallback=\{null\}>\s*<AdminBreadcrumb \/>\s*<\/Suspense>/);
  assert.match(adminLayout, /data-bi-page-frame="true"/);
  assert.match(adminLayout, /mx-auto w-full max-w-\[1440px\] px-4 py-4 sm:px-6 sm:py-6/);
  assert.doesNotMatch(adminLayout, /max-w-6xl|max-w-7xl/);
});

test("Admin routes resolve via Level-2 admin entries in both navigation renderers", () => {
  assert.match(registry, /id: "admin-users",\s*label: "Người dùng",\s*path: "\/admin\/organization\/persons"/);
  assert.match(registry, /id: "admin-permission-groups",\s*label: "Nhóm quyền",\s*path: "\/admin\/access\/groups"/);
  assert.match(registry, /id: "admin-departments",\s*label: "Phòng ban",\s*path: "\/admin\/departments"/);
  assert.match(desktopNav, /href=\{entry\.path\}/);
  assert.match(mobileNav, /href=\{entry\.path\}/);
  assert.match(desktopNav, /findActiveNavEntry\(pathname, items, searchParams\)/);
  assert.match(mobileNav, /findActiveNavEntry\(pathname, items, searchParams\)/);
});

test("Admin subnav keeps DropdownMenu non-modal with viewport collision padding so sticky shell chrome stays pinned on scroll", () => {
  assert.match(component, /<DropdownMenu\.Root\s+modal=\{false\}>/);
  assert.match(component, /<DropdownMenu\.Content[\s\S]*?collisionPadding=\{12\}/);
});

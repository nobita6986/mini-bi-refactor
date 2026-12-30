import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const PORTAL_TEST_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: "data:text/javascript,export {}", shortCircuit: true };
    if (specifier === "next/link") return nextResolve("next/link.js", context);
    if (specifier === "next/image") return nextResolve("next/image.js", context);
    if (specifier === "next/navigation") return nextResolve("next/navigation.js", context);
    if (specifier.startsWith("@/")) {
      const target = path.join(PORTAL_TEST_ROOT, "src", specifier.slice(2));
      for (const ext of ["", ".ts", ".tsx", ".js", ".mjs"]) {
        try {
          return nextResolve(pathToFileURL(target + ext).href, context);
        } catch {
          // continue searching extensions
        }
      }
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
      const baseDir = path.dirname(fileURLToPath(context.parentURL));
      const target = path.resolve(baseDir, specifier);
      for (const ext of ["", ".ts", ".tsx", ".js", ".mjs"]) {
        try {
          return nextResolve(pathToFileURL(target + ext).href, context);
        } catch {
          // continue searching extensions
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const filePath = fileURLToPath(url);
      const fileSource = readFileSync(filePath, "utf8");
      const { outputText } = ts.transpileModule(fileSource, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          jsx: ts.JsxEmit.ReactJSX,
          target: ts.ScriptTarget.ES2022,
        },
      });
      return { format: "module", shortCircuit: true, source: outputText };
    }
    return nextLoad(url, context);
  },
});

import {
  PUBLIC_JOB_HOST,
  PUBLIC_JOB_ORIGIN,
  isDirectLoopbackProxyRequest,
  isIndexablePublicJobHost,
  isPublicJobHost,
  normalizePortalHost,
  portalRoute,
  resolveCanonicalPublicJobHost,
  resolveCanonicalPublicJobOrigin,
  resolvePortalHostRole,
  resolvePortalProxyDecision,
  resolvePublicPortalUrl,
} from "./host.ts";
import { handlePublicJobApply } from "./apply-handler.ts";
import { createQuickApplyRateLimiter } from "./apply-rate-limit.ts";
import {
  formatPublicJobContactLabel,
  toSafeTelHref,
} from "./contact-phone.ts";
import {
  jobDetail,
  jobDetailWithContact,
  jobList,
  jobListWithContact,
  jobLookupKey,
  normalizeApplicantName,
  normalizeVietnamPhone,
  parseJobsQuery,
  parsePublicJobDetailQuery,
  parseQuickApplyBody,
} from "./jobs-contract.ts";
import {
  buildBiSpatialHierarchy,
  buildGoogleMapsUrl,
  formatGpsDisplay,
  summarizePublicJobsForMap,
} from "./spatial/spatial-adapter.js";

function source(relativePath) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

function makePublicJobRecord(overrides = {}) {
  const id = overrides.id ?? "11111111-2222-4333-8444-555555555555";
  const slug = overrides.public_slug ?? `cong-nhan-san-xuat-${id}`;
  return {
    id,
    brief_id: overrides.brief_id ?? id,
    public_slug: slug,
    version: 1,
    published_at: "2026-11-28T08:00:00.000000Z",
    updated_at: "2026-11-28T09:00:00.000000Z",
    location: {
      province_code: "VP",
      province_name: "Vĩnh Phúc",
      industrial_park_code: "VP_BA_THIEN_2",
      industrial_park_name: "KCN Bá Thiện 2",
      ...overrides.location,
    },
    general: {
      customer_name: "Công ty Điện tử ABC",
      investment_origin: "Nhật Bản",
      manufacturing_industry: "Linh kiện điện tử",
      job_description: "Lắp ráp linh kiện điện tử trong phòng sạch",
      environment_types: ["CLEAN_ROOM"],
      work_postures: ["SITTING"],
      shift_pattern: "TWO_SHIFTS",
      shift_details: "Ca ngày 08:00-20:00, ca đêm 20:00-08:00",
      labor_types: [{ labor_type_key: "CHINH_THUC", display_name: "Chính thức" }],
      supply_schedule_text: "Phỏng vấn thứ 2 - thứ 6",
      expected_headcount: 50,
      ...overrides.general,
    },
    candidate: {
      age_min: 18,
      age_max: 40,
      gender_requirement: "ANY",
      gender_label: "Nam/Nữ",
      education_requirement: "SECONDARY",
      experience_required: false,
      experience_details: null,
      accept_former_customer_workers: true,
      entry_assessment_text: null,
      other_requirements_text: null,
      ...overrides.candidate,
    },
    compensation: {
      base_salary_vnd: "5500000",
      base_salary_conditions: null,
      attendance_bonus_vnd: "500000",
      attendance_bonus_conditions: null,
      living_allowance_vnd: "400000",
      living_allowance_conditions: null,
      seniority_allowance_vnd: null,
      seniority_allowance_conditions: null,
      eyesight_allowance_vnd: null,
      eyesight_allowance_conditions: null,
      other_allowance_text: null,
      average_income_min_vnd: "8000000",
      average_income_max_vnd: "11000000",
      salary_payment_schedule: "Ngày 10 hàng tháng",
      salary_advance_available: true,
      salary_advance_amount_vnd: "2000000",
      salary_advance_schedule: "Thứ 6 hàng tuần",
      weekly_salary_available: false,
      weekly_salary_payment_schedule: null,
      day_shift_8h_vnd: null,
      day_shift_11h_vnd: null,
      night_shift_8h_vnd: null,
      night_shift_11h_vnd: null,
      sunday_day_11h_vnd: null,
      sunday_night_11h_vnd: null,
      holiday_day_11h_vnd: null,
      holiday_night_11h_vnd: null,
      ppe_provided: true,
      ppe_details: "Áo chống tĩnh điện",
      other_benefits: "Hỗ trợ ăn ca",
      ...overrides.compensation,
    },
    documents: {
      require_original_cccd_and_copy: true,
      require_certified_resume: false,
      require_health_certificate_within_6_months: false,
      require_photo_3x4: true,
      require_degree_or_certificate: false,
      require_social_insurance_book: false,
      require_other_documents: false,
      other_documents_text: null,
      ...overrides.documents,
    },
  };
}

test("normalizePortalHost trims, strips scheme/path/port, lowercases, and returns null when empty", () => {
  assert.equal(PUBLIC_JOB_HOST, "hrpartner.vn");
  assert.equal(PUBLIC_JOB_ORIGIN, "https://hrpartner.vn");

  assert.equal(normalizePortalHost(null), null);
  assert.equal(normalizePortalHost(undefined), null);
  assert.equal(normalizePortalHost(""), null);
  assert.equal(normalizePortalHost("   "), null);
  assert.equal(normalizePortalHost("https://"), null);
  assert.equal(normalizePortalHost(":3000"), null);

  assert.equal(
    normalizePortalHost("  HTTPS://HRPartner.VN:443/viec-lam?q=abc  "),
    "hrpartner.vn",
  );
  assert.equal(
    normalizePortalHost("http://PREVIEW.Example.COM:3000/portal"),
    "preview.example.com",
  );
  assert.equal(normalizePortalHost("LOCALHOST:3000"), "localhost");
});

test("portalRoute isolates public production/preview hosts from internal staff host", () => {
  // Public production host (including uppercase + port)
  for (const host of [PUBLIC_JOB_HOST, "HRPartner.VN:443"]) {
    for (const p of [
      "/",
      "/viec-lam",
      "/viec-lam/",
      "/viec-lam/cong-nhan-123",
      "/viec-lam/cong-nhan-123/",
      "/gioi-thieu",
      "/gioi-thieu/",
      "/lien-he",
      "/lien-he/",
      "/robots.txt",
      "/sitemap.xml",
      "/sitemap/1",
      "/sitemap/25",
    ]) {
      assert.equal(portalRoute(host, p, undefined), "rewrite", `${host} ${p}`);
    }
    for (const p of [
      "/api/public/jobs",
      "/api/public/jobs/",
      "/api/public/jobs/cong-nhan-123",
      "/api/branding/assets/11111111-2222-4333-8444-555555555555",
      "/api/branding/assets/11111111-2222-4333-8444-555555555555/",
      "/_next/static/chunks/app.js",
      "/brand/hrpartner-logo.png",
      "/skins/christmas-2006/christmas-festive-garden-day-v1-2x.jpg",
      "/skins/christmas-2006/christmas-red-snowflake-texture-v1.jpg",
      "/skins/christmas-2006/window-frame-desktop.svg",
      "/skins/christmas-2006/window-frame-mobile.svg",
      "/skins/christmas-2006/input-postcard.svg",
      "/skins/christmas-2006/input-sleigh-bell.svg",
      "/skins/christmas-2006/cormorant-garamond-semibold.ttf",
      "/skins/christmas-2006/cormorant-garamond-semibold-italic.ttf",
      "/portal-about/hero-campus.webp",
      "/portal-about/workforce-operations.webp",
      "/portal-about/logistics-services.webp",
      "/portal-about/digital-corridor.webp",
      "/portal-about/finale-dusk.webp",
      "/portal-about/s1-mid.webp",
      "/portal-about/s1-near.webp",
      "/portal-about/s2-near.webp",
      "/portal-about/s2-wipe.webp",
      "/portal-about/s3-near.webp",
      "/portal-about/s4-mid.webp",
      "/portal-about/s4-door-left.webp",
      "/portal-about/s4-door-right.webp",
      "/favicon.ico",
    ]) {
      assert.equal(portalRoute(host, p, undefined), "public", `${host} ${p}`);
    }
    for (const p of [
      "/dashboard",
      "/login",
      "/admin",
      "/direct-entry",
      "/portal",
      "/portal/viec-lam",
      "/api/recruitment-posts",
      "/api/admin/settings/portal-branding",
      "/api/admin/settings/appearance/assets/11111111-2222-4333-8444-555555555555",
      "/api/branding/assets/not-a-uuid",
      "/api/branding/assets/11111111-2222-4333-8444-555555555555/extra",
      "/api/public/jobs/a/b",
      "/viec-lam/a/b",
      "/gioi-thieu/extra",
      "/lien-he/extra",
      "/sitemap/abc",
      "/sitemap/",
      "/skins/christmas-2006/app.js",
      "/skins/christmas-2006/../secret.env",
      "/skins/other/foo.jpg",
      "/portal-about/app.js",
      "/portal-about/../secret.env",
      "/portal-about/nested/foo.webp",
    ]) {
      assert.equal(portalRoute(host, p, undefined), "deny", `${host} ${p}`);
    }
  }

  // Preview hosts: single and comma-separated with URL/port/whitespace
  const previewEnv = "preview-1.example.com, https://PREVIEW-2.Example.Com:8443/viec-lam ";
  assert.equal(portalRoute("preview-1.example.com:3000", "/viec-lam", previewEnv), "rewrite");
  assert.equal(portalRoute("PREVIEW-2.example.com", "/gioi-thieu/", previewEnv), "rewrite");
  assert.equal(portalRoute("preview-2.example.com:443", "/dashboard", previewEnv), "deny");
  assert.equal(portalRoute("other.example.com", "/viec-lam", previewEnv), "deny");

  // Internal staff host blocks all public portal, public API, worker portal, and partner portal/activation paths
  const internalHostOptions = { preview: previewEnv, biHosts: "bi.x-ai.click" };
  for (const host of ["bi.hrpartner.vn", "bi.hrpvietnam.vn", "bi.x-ai.click", "localhost:3000"]) {
    for (const p of [
      "/portal",
      "/portal/viec-lam",
      "/viec-lam",
      "/viec-lam/cong-nhan-123",
      "/api/public/jobs",
      "/api/public/jobs/cong-nhan-123",
      "/api/public/jobs/extra/segment",
      "/worker",
      "/worker/profile",
      "/worker/attendance",
      "/api/worker/profile",
      "/api/worker/attendance/punch",
      "/partner",
      "/partner/",
      "/partner/recruitment",
      "/partner/workers",
      "/partner/finance",
      "/partner/profile",
      "/partner/change-password",
      "/api/partner",
      "/api/partner/profile",
      "/api/partner/finance",
      "/api/partner/finance/transactions",
      "/api/partner/finance/monthly",
      "/api/partner/recruitment/summary",
      "/api/partner/workers",
      "/activate",
      "/activate/",
      "/activate/token-1",
      "/api/auth/activate-partner",
      "/api/auth/activate-partner/",
    ]) {
      assert.equal(portalRoute(host, p, internalHostOptions), "deny", `internal ${host} ${p}`);
    }
    for (const p of [
      "/",
      "/dashboard",
      "/login",
      "/admin",
      "/workforce/workers",
      "/api/admin/partners/conflicts",
      "/api/admin/partners/vendor/v1/provision",
      "/api/admin/worker-accounts",
      "/api/recruitment-posts",
      "/api/vendor-finance",
    ]) {
      assert.equal(portalRoute(host, p, internalHostOptions), "staff", `internal ${host} ${p}`);
    }
  }

  // SEC-18: trailing DNS dot normalization & fail-closed on empty/unknown host (and loopback in production)
  assert.equal(resolvePortalHostRole("hrpartner.vn."), "public-jobs");
  assert.equal(resolvePortalHostRole("x-ai.click.", { canonicalHost: "x-ai.click" }), "public-jobs");
  assert.equal(portalRoute("x-ai.click.", "/dashboard", { canonicalHost: "x-ai.click" }), "deny");
  assert.equal(portalRoute("hrpartner.vn.:443", "/admin", undefined), "deny");
  assert.equal(resolvePortalHostRole("bi.hrpartner.vn."), "bi");
  assert.equal(resolvePortalHostRole("bi.hrpvietnam.com"), "bi");
  assert.equal(resolvePortalHostRole("bi.hrpvietnam.com."), "bi");
  assert.equal(resolvePortalHostRole(null), "deny");
  assert.equal(resolvePortalHostRole(""), "deny");
  assert.equal(resolvePortalHostRole("."), "deny");
  assert.equal(resolvePortalHostRole("unknown.attacker.invalid"), "deny");
  assert.equal(resolvePortalHostRole("localhost:3000", { nodeEnv: "production" }), "deny");
  assert.equal(resolvePortalHostRole("127.0.0.1:3000", { nodeEnv: "production" }), "deny");
  assert.equal(
    resolvePortalHostRole("127.0.0.1:3000", { nodeEnv: "production", allowLoopback: true }),
    "bi",
  );
  assert.equal(
    resolvePortalHostRole("unknown.attacker.invalid", { nodeEnv: "production", allowLoopback: true }),
    "deny",
  );
  assert.equal(resolvePortalHostRole("localhost:3000", { nodeEnv: "development" }), "bi");
  for (const deniedHost of [null, "", "unknown.attacker.invalid", "localhost:3000"]) {
    assert.deepEqual(
      resolvePortalProxyDecision({
        host: deniedHost,
        path: "/dashboard",
        method: "GET",
        preview: undefined,
        nodeEnv: "production",
      }),
      { kind: "deny", status: 404, headers: { "Cache-Control": "no-store" } },
      `prod fail-closed ${String(deniedHost)}`,
    );
  }
  assert.deepEqual(
    resolvePortalProxyDecision({
      host: "127.0.0.1:3000",
      path: "/login",
      method: "GET",
      preview: undefined,
      nodeEnv: "production",
      allowLoopback: true,
    }),
    { kind: "staff" },
    "direct unproxied loopback healthcheck allowed in production",
  );
  // Next.js 16 base-server auto-populates x-forwarded-* for local loopback sockets
  assert.equal(
    isDirectLoopbackProxyRequest(
      new Headers({
        host: "127.0.0.1:3000",
        "x-forwarded-for": "127.0.0.1",
        "x-forwarded-proto": "http",
        "x-forwarded-host": "127.0.0.1:3000",
      }),
    ),
    true,
  );
  assert.equal(
    isDirectLoopbackProxyRequest(
      new Headers({
        host: "127.0.0.1:3000",
        "x-forwarded-for": "::ffff:127.0.0.1",
        "x-forwarded-proto": "http",
        "x-forwarded-host": "127.0.0.1:3000",
      }),
    ),
    true,
  );
  assert.equal(
    isDirectLoopbackProxyRequest(new Headers({ host: "[::1]:3000", "x-forwarded-for": "::1" })),
    true,
  );
  assert.equal(
    isDirectLoopbackProxyRequest(new Headers({ host: "127.0.0.1:3000" })),
    true,
  );
  // Any external IP, proxy chain, HTTPS proto, mismatched forwarded host, or non-loopback Host fails closed
  for (const deniedHeaders of [
    { host: "127.0.0.1:3000", "x-forwarded-for": "203.0.113.5", "x-forwarded-proto": "http" },
    { host: "127.0.0.1:3000", "x-forwarded-for": "127.0.0.1, 203.0.113.5", "x-forwarded-proto": "http" },
    { host: "127.0.0.1:3000", "x-forwarded-for": "127.0.0.1", "x-forwarded-proto": "https" },
    {
      host: "127.0.0.1:3000",
      "x-forwarded-for": "127.0.0.1",
      "x-forwarded-proto": "http",
      "x-forwarded-host": "evil.example",
    },
    {
      host: "127.0.0.1:3000",
      "x-forwarded-for": "127.0.0.1",
      "x-forwarded-proto": "http",
      "x-forwarded-host": "127.0.0.1:3000, evil.example",
    },
    { host: "evil.example", "x-forwarded-for": "127.0.0.1", "x-forwarded-proto": "http" },
  ]) {
    assert.equal(
      isDirectLoopbackProxyRequest(new Headers(deniedHeaders)),
      false,
      `proxied loopback denied: ${JSON.stringify(deniedHeaders)}`,
    );
  }
  const proxySrc = source("../../proxy.ts");
  assert.match(proxySrc, /isDirectLoopbackProxyRequest\(request\.headers\)/);
  assert.match(proxySrc, /allowLoopback/);
});

test("resolvePortalProxyDecision enforces no-store, noindex on non-prod, rewrites, and 404 denies", () => {
  // Production public host: no X-Robots-Tag even with uppercase + port
  const prodRoot = resolvePortalProxyDecision({
    host: "HRPartner.VN:443",
    path: "/",
    method: "GET",
    preview: undefined,
  });
  assert.deepEqual(prodRoot, {
    kind: "rewrite",
    rewritePathname: "/portal/viec-lam",
    headers: { "Cache-Control": "no-store" },
  });

  const prodDetail = resolvePortalProxyDecision({
    host: PUBLIC_JOB_HOST,
    path: "/viec-lam/cong-nhan-abc",
    method: "HEAD",
    preview: undefined,
  });
  assert.deepEqual(prodDetail, {
    kind: "rewrite",
    rewritePathname: "/portal/viec-lam/cong-nhan-abc",
    headers: { "Cache-Control": "no-store" },
  });

  // Preview host: always sets X-Robots-Tag: noindex, nofollow (even uppercase + port)
  const previewDetail = resolvePortalProxyDecision({
    host: "PREVIEW.Example.COM:3000",
    path: "/gioi-thieu/",
    method: "GET",
    preview: "preview.example.com",
  });
  assert.deepEqual(previewDetail, {
    kind: "rewrite",
    rewritePathname: "/portal/gioi-thieu/",
    headers: {
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });

  // Static assets on preview omit Cache-Control: no-store but keep noindex
  const previewStatic = resolvePortalProxyDecision({
    host: "PREVIEW.Example.COM",
    path: "/_next/static/chunks/main.js",
    method: "GET",
    preview: "preview.example.com",
  });
  assert.deepEqual(previewStatic, {
    kind: "next",
    headers: { "X-Robots-Tag": "noindex, nofollow" },
  });

  // Public API / brand assets on prod keep Cache-Control: no-store without noindex
  const prodApi = resolvePortalProxyDecision({
    host: PUBLIC_JOB_HOST,
    path: "/api/public/jobs",
    method: "GET",
    preview: undefined,
  });
  assert.deepEqual(prodApi, {
    kind: "next",
    headers: { "Cache-Control": "no-store" },
  });

  for (const method of ["GET", "HEAD"]) {
    assert.deepEqual(
      resolvePortalProxyDecision({
        host: PUBLIC_JOB_HOST,
        path: "/api/branding/assets/11111111-2222-4333-8444-555555555555",
        method,
        preview: undefined,
      }),
      {
        kind: "next",
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  // Non-GET/HEAD methods and denied paths return 404 with no-store
  for (const denied of [
    { host: PUBLIC_JOB_HOST, path: "/viec-lam", method: "POST" },
    { host: PUBLIC_JOB_HOST, path: "/api/public/jobs", method: "DELETE" },
    { host: PUBLIC_JOB_HOST, path: "/api/branding/assets/11111111-2222-4333-8444-555555555555", method: "POST" },
    { host: PUBLIC_JOB_HOST, path: "/api/branding/assets/11111111-2222-4333-8444-555555555555", method: "DELETE" },
    { host: PUBLIC_JOB_HOST, path: "/api/branding/assets/not-a-uuid", method: "GET" },
    { host: PUBLIC_JOB_HOST, path: "/api/admin/settings/portal-branding", method: "GET" },
    { host: PUBLIC_JOB_HOST, path: "/api/admin/settings/appearance/assets/11111111-2222-4333-8444-555555555555", method: "GET" },
    { host: PUBLIC_JOB_HOST, path: "/dashboard", method: "GET" },
    { host: PUBLIC_JOB_HOST, path: "/portal/viec-lam", method: "GET" },
    { host: "bi.hrpartner.vn", path: "/viec-lam", method: "GET" },
    { host: "bi.hrpartner.vn", path: "/api/public/jobs", method: "GET" },
    { host: "bi.hrpartner.vn", path: "/partner", method: "GET" },
    { host: "bi.hrpartner.vn", path: "/partner/finance", method: "GET" },
    { host: "bi.hrpartner.vn", path: "/api/partner/profile", method: "GET" },
    { host: "bi.hrpartner.vn", path: "/api/partner/profile", method: "PATCH" },
    { host: "bi.hrpartner.vn", path: "/activate", method: "GET" },
    { host: "bi.hrpartner.vn", path: "/activate/any", method: "GET" },
    { host: "bi.hrpartner.vn", path: "/api/auth/activate-partner", method: "POST" },
    { host: "bi.x-ai.click", path: "/partner", method: "GET" },
    { host: "bi.x-ai.click", path: "/api/partner/finance", method: "GET" },
    { host: "bi.x-ai.click", path: "/activate", method: "GET" },
    { host: "bi.x-ai.click", path: "/api/auth/activate-partner", method: "POST" },
  ]) {
    assert.deepEqual(
      resolvePortalProxyDecision({ ...denied, preview: "preview.example.com" }),
      { kind: "deny", status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Internal staff route passes untouched
  assert.deepEqual(
    resolvePortalProxyDecision({
      host: "bi.hrpartner.vn",
      path: "/dashboard",
      method: "GET",
      preview: "preview.example.com",
    }),
    { kind: "staff" },
  );

  // Source invariant: src/proxy.ts delegates cleanly to resolvePortalProxyDecision
  const proxySrc = source("../../proxy.ts");
  assert.match(proxySrc, /resolvePortalProxyDecision/);
  assert.match(proxySrc, /NextResponse\.redirect/);
  assert.match(proxySrc, /NextResponse\.rewrite/);
  assert.match(proxySrc, /new NextResponse\(null,\s*\{\s*status:\s*decision\.status,\s*headers:\s*decision\.headers\s*\}\)/);
});

test("public job host opens shared auth, worker portal, and partner portal per feature gates while blocking BI internal routes", () => {
  const decide = (
    path,
    method = "GET",
    { workerPortalEnabled = true, partnerPortalEnabled = false, host = PUBLIC_JOB_HOST, canonicalHost, noIndex } = {},
  ) =>
    resolvePortalProxyDecision({
      host,
      path,
      method,
      preview: undefined,
      canonicalHost,
      noIndex,
      workerPortalEnabled,
      partnerPortalEnabled,
    });

  // Shared auth routes open when workerPortalEnabled || partnerPortalEnabled
  assert.deepEqual(decide("/login"), {
    kind: "next",
    headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" },
  });
  assert.deepEqual(decide("/api/auth/session"), {
    kind: "next",
    headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" },
  });
  assert.equal(decide("/login", "GET", { workerPortalEnabled: false, partnerPortalEnabled: false }).kind, "deny");
  assert.equal(decide("/api/auth/session", "GET", { workerPortalEnabled: false, partnerPortalEnabled: false }).kind, "deny");
  assert.equal(decide("/login", "GET", { workerPortalEnabled: false, partnerPortalEnabled: true }).kind, "next");
  assert.equal(decide("/api/auth/session", "GET", { workerPortalEnabled: false, partnerPortalEnabled: true }).kind, "next");
  assert.equal(decide("/api/auth/login", "POST").kind, "next");
  assert.equal(decide("/api/auth/logout", "POST").kind, "next");
  assert.equal(decide("/api/auth/change-password", "POST").kind, "next");
  assert.equal(decide("/api/auth/login").kind, "deny");
  assert.equal(decide("/activate", "GET", { workerPortalEnabled: true, partnerPortalEnabled: false }).kind, "deny");
  assert.equal(decide("/api/auth/activate-partner", "POST", { workerPortalEnabled: true, partnerPortalEnabled: false }).kind, "deny");
  assert.equal(decide("/api/auth/activate-partner", "GET", { workerPortalEnabled: true, partnerPortalEnabled: true }).kind, "deny");
  assert.equal(decide("/activate", "POST", { workerPortalEnabled: true, partnerPortalEnabled: true }).kind, "deny");

  // Worker routes gated behind workerPortalEnabled
  assert.equal(decide("/worker/profile").kind, "next");
  assert.equal(decide("/worker/payroll").kind, "next");
  assert.equal(decide("/worker/salary-advances").kind, "next");
  assert.equal(decide("/api/worker/attendance/history").kind, "next");
  assert.equal(decide("/api/worker/attendance/punch", "POST").kind, "next");
  assert.deepEqual(decide("/api/worker/workday-check", "GET"), {
    kind: "next",
    headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" },
  });
  assert.equal(decide("/api/worker/workday-check/", "HEAD").kind, "next");
  assert.equal(decide("/api/worker/workday-check", "POST").kind, "deny");
  assert.equal(decide("/api/worker/workday-check", "DELETE").kind, "deny");
  assert.deepEqual(decide("/api/worker/workday-check/confirm", "POST"), {
    kind: "next",
    headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" },
  });
  assert.equal(decide("/api/worker/workday-check/confirm/", "POST").kind, "next");
  assert.equal(decide("/api/worker/workday-check/confirm", "GET").kind, "deny");
  assert.equal(decide("/api/worker/workday-check/confirm", "DELETE").kind, "deny");
  assert.equal(
    decide("/api/worker/workday-check", "GET", { workerPortalEnabled: false, partnerPortalEnabled: true }).kind,
    "deny",
  );
  assert.equal(
    decide("/api/worker/workday-check/confirm", "POST", { workerPortalEnabled: false, partnerPortalEnabled: true }).kind,
    "deny",
  );
  assert.equal(
    resolvePortalProxyDecision({
      host: "bi.hrpartner.vn",
      path: "/api/worker/workday-check",
      method: "GET",
      preview: undefined,
      workerPortalEnabled: true,
    }).kind,
    "deny",
  );
  assert.equal(
    resolvePortalProxyDecision({
      host: "bi.hrpartner.vn",
      path: "/api/worker/workday-check/confirm",
      method: "POST",
      preview: undefined,
      workerPortalEnabled: true,
    }).kind,
    "deny",
  );
  // PR 2 Worker Portal payslips routes
  assert.deepEqual(decide("/api/worker/payslips", "GET"), {
    kind: "next",
    headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" },
  });
  assert.equal(decide("/api/worker/payslips/", "HEAD").kind, "next");
  assert.equal(decide("/api/worker/payslips", "POST").kind, "deny");
  assert.equal(decide("/api/worker/payslips", "DELETE").kind, "deny");
  assert.deepEqual(
    decide("/api/worker/payslips/11111111-2222-4333-8444-555555555555/confirm", "POST"),
    {
      kind: "next",
      headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" },
    },
  );
  assert.equal(
    decide("/api/worker/payslips/11111111-2222-4333-8444-555555555555/confirm", "GET").kind,
    "deny",
  );
  assert.equal(decide("/api/worker/payslips/not-a-uuid/confirm", "POST").kind, "deny");
  assert.equal(
    decide("/api/worker/payslips", "GET", { workerPortalEnabled: false, partnerPortalEnabled: true }).kind,
    "deny",
  );
  assert.equal(
    decide("/api/worker/payslips/11111111-2222-4333-8444-555555555555/confirm", "POST", {
      workerPortalEnabled: false,
      partnerPortalEnabled: true,
    }).kind,
    "deny",
  );
  assert.equal(
    resolvePortalProxyDecision({
      host: "bi.hrpartner.vn",
      path: "/api/worker/payslips",
      method: "GET",
      preview: undefined,
      workerPortalEnabled: true,
    }).kind,
    "deny",
  );
  assert.equal(
    resolvePortalProxyDecision({
      host: "bi.hrpartner.vn",
      path: "/api/worker/payslips/11111111-2222-4333-8444-555555555555/confirm",
      method: "POST",
      preview: undefined,
      workerPortalEnabled: true,
    }).kind,
    "deny",
  );
  assert.equal(decide("/worker/profile", "GET", { workerPortalEnabled: false, partnerPortalEnabled: true }).kind, "deny");
  assert.equal(decide("/api/worker/profile", "GET", { workerPortalEnabled: false, partnerPortalEnabled: true }).kind, "deny");

  // Partner routes denied when partnerPortalEnabled is false
  for (const path of ["/partner", "/partner/finance", "/api/partner/profile", "/activate", "/api/admin/worker-accounts", "/admin", "/portal/login"]) {
    assert.equal(decide(path).kind, "deny", path);
  }

  // Partner routes opened when partnerPortalEnabled is true (including /activate, POST /api/auth/activate-partner, PATCH /api/partner/profile)
  for (const [host, canonicalHost] of [
    [PUBLIC_JOB_HOST, undefined],
    ["x-ai.click", "x-ai.click"],
  ]) {
    for (const [path, method] of [
      ["/partner", "GET"],
      ["/partner/recruitment", "GET"],
      ["/partner/workers", "GET"],
      ["/partner/finance", "GET"],
      ["/partner/profile", "HEAD"],
      ["/partner/change-password", "GET"],
      ["/activate", "GET"],
      ["/activate/", "HEAD"],
      ["/api/auth/activate-partner", "POST"],
      ["/api/partner/recruitment/summary", "GET"],
      ["/api/partner/workers", "GET"],
      ["/api/partner/finance", "GET"],
      ["/api/partner/finance/transactions", "GET"],
      ["/api/partner/finance/monthly", "GET"],
      ["/api/partner/profile", "GET"],
      ["/api/partner/profile", "PATCH"],
    ]) {
      assert.deepEqual(
        decide(path, method, { workerPortalEnabled: false, partnerPortalEnabled: true, host, canonicalHost }),
        {
          kind: "next",
          headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" },
        },
        `${host} ${method} ${path}`,
      );
    }
  }
  assert.equal(
    decide("/api/partner/profile", "POST", { workerPortalEnabled: false, partnerPortalEnabled: true }).kind,
    "deny",
  );
  assert.equal(
    decide("/api/partner/finance", "PATCH", { workerPortalEnabled: false, partnerPortalEnabled: true }).kind,
    "deny",
  );

  // BI internal routes always denied on public-jobs host even when both portals are enabled
  for (const biPath of [
    "/dashboard",
    "/direct-entry",
    "/workforce/workers",
    "/admin",
    "/admin/users",
    "/api/direct-entry/session",
    "/api/admin/worker-accounts",
    "/api/recruitment-posts",
    "/api/vendor-finance",
  ]) {
    assert.equal(
      decide(biPath, "GET", { workerPortalEnabled: true, partnerPortalEnabled: true }).kind,
      "deny",
      biPath,
    );
  }

  assert.equal(portalRoute("bi.hrpartner.vn", "/login", undefined, true), "staff");
});

test("4-host role matrix, canonical host resolution, UAT noindex invariant, and legacy 308 redirects", () => {
  assert.equal(resolveCanonicalPublicJobHost(undefined), "hrpartner.vn");
  assert.equal(resolveCanonicalPublicJobHost("  HTTPS://HRPVietnam.VN:443/viec-lam "), "hrpvietnam.vn");
  assert.equal(resolveCanonicalPublicJobOrigin(undefined), "https://hrpartner.vn");
  assert.equal(resolveCanonicalPublicJobOrigin("hrpvietnam.vn"), "https://hrpvietnam.vn");
  assert.equal(resolvePublicPortalUrl("/", { publicPortalHost: true }), "/");
  assert.equal(resolvePublicPortalUrl("/viec-lam", { publicPortalHost: true }), "/viec-lam");
  assert.equal(resolvePublicPortalUrl("/", { publicPortalHost: false }), "https://hrpartner.vn/");
  assert.equal(
    resolvePublicPortalUrl("/", { publicPortalHost: false, canonicalHost: "x-ai.click" }),
    "https://x-ai.click/",
  );
  assert.equal(
    resolvePublicPortalUrl("/viec-lam", { publicPortalHost: false, canonicalHost: "x-ai.click" }),
    "https://x-ai.click/viec-lam",
  );

  // Built-in BI safety never allows bi.hrpartner.vn / bi.hrpvietnam.vn to become public-jobs or redirect
  for (const biHost of ["bi.hrpartner.vn", "BI.HRPVietnam.VN:443"]) {
    assert.equal(
      resolvePortalHostRole(biHost, {
        canonicalHost: "hrpartner.vn",
        preview: biHost,
        redirectHosts: biHost,
      }),
      "bi",
    );
    assert.equal(isPublicJobHost(biHost, biHost), false);
  }

  assert.equal(
    resolvePortalHostRole("custom-bi.example.com", {
      preview: "custom-bi.example.com",
      biHosts: "custom-bi.example.com",
    }),
    "bi",
  );
  assert.equal(
    resolvePortalHostRole("vieclammienbac.com.vn", {
      redirectHosts: "vieclammienbac.com.vn, www.vieclammienbac.com.vn",
    }),
    "legacy-redirect",
  );
  assert.equal(
    resolvePortalHostRole("hrpvietnam.vn", { canonicalHost: "hrpvietnam.vn" }),
    "public-jobs",
  );

  // Indexability guard: ONLY hrpartner.vn with canonicalHost=hrpartner.vn and noIndex!==true
  assert.equal(isIndexablePublicJobHost("hrpartner.vn"), true);
  assert.equal(isIndexablePublicJobHost("hrpartner.vn", { noIndex: true }), false);
  assert.equal(isIndexablePublicJobHost("hrpartner.vn", { canonicalHost: "hrpvietnam.vn" }), false);
  assert.equal(isIndexablePublicJobHost("hrpvietnam.vn"), false);
  assert.equal(isIndexablePublicJobHost("hrpvietnam.vn", { canonicalHost: "hrpvietnam.vn", noIndex: false }), false);

  // UAT hrpvietnam.vn always emits X-Robots-Tag: noindex, nofollow on public pages
  assert.deepEqual(
    resolvePortalProxyDecision({
      host: "hrpvietnam.vn",
      path: "/viec-lam",
      method: "GET",
      preview: "hrpvietnam.vn",
      canonicalHost: "hrpvietnam.vn",
      noIndex: false,
    }),
    {
      kind: "rewrite",
      rewritePathname: "/portal/viec-lam",
      headers: {
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
      },
    },
  );

  // Legacy vieclammienbac.com.vn 308 redirects ONLY public vanity routes (GET/HEAD) and 404s everything else
  for (const [path, search, expectedLocation] of [
    ["/", "", "https://hrpartner.vn/"],
    ["/", "?utm_source=fb", "https://hrpartner.vn/?utm_source=fb"],
    ["/viec-lam", "?province=BN", "https://hrpartner.vn/viec-lam?province=BN"],
    ["/viec-lam/cong-nhan-123", "?province=BN", "https://hrpartner.vn/viec-lam/cong-nhan-123?province=BN"],
    ["/gioi-thieu", undefined, "https://hrpartner.vn/gioi-thieu"],
    ["/lien-he/", "", "https://hrpartner.vn/lien-he/"],
  ]) {
    assert.deepEqual(
      resolvePortalProxyDecision({
        host: "vieclammienbac.com.vn",
        path,
        search,
        method: "GET",
        preview: undefined,
        redirectHosts: "vieclammienbac.com.vn",
      }),
      {
        kind: "redirect",
        status: 308,
        location: expectedLocation,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
  for (const [path, method] of [
    ["/viec-lam", "POST"],
    ["/dashboard", "GET"],
    ["/api/admin/users", "GET"],
    ["/login", "GET"],
    ["/partner", "GET"],
    ["/worker", "GET"],
    ["/api/public/jobs", "GET"],
  ]) {
    assert.deepEqual(
      resolvePortalProxyDecision({
        host: "vieclammienbac.com.vn",
        path,
        method,
        preview: undefined,
        redirectHosts: "vieclammienbac.com.vn",
      }),
      { kind: "deny", status: 404, headers: { "Cache-Control": "no-store" } },
      `${method} ${path}`,
    );
  }
});

test("parseJobsQuery validates filters and rejects invalid or duplicate params", () => {
  assert.deepEqual(parseJobsQuery(new URLSearchParams()), {
    sort: "updated_desc",
    page: 1,
    page_size: 12,
  });

  assert.deepEqual(
    parseJobsQuery(
      new URLSearchParams(
        "q=%20%C4%91i%E1%BB%87n%20t%E1%BB%AD%20&province_code=VP&industrial_park_code=VP_BA_THIEN_2&labor_type_key=CHINH_THUC&shift_pattern=TWO_SHIFTS&gender_requirement=ANY&salary_advance_available=true&sort=published_desc&page=2&page_size=50",
      ),
    ),
    {
      q: "điện tử",
      province_code: "VP",
      industrial_park_code: "VP_BA_THIEN_2",
      labor_type_key: "CHINH_THUC",
      shift_pattern: "TWO_SHIFTS",
      gender_requirement: "ANY",
      salary_advance_available: "true",
      sort: "published_desc",
      page: 2,
      page_size: 50,
    },
  );

  // Rejects duplicate keys, unknown keys, out-of-range page_size, invalid values
  for (const raw of [
    "page=1&page=2",
    "q=a&q=b",
    "unexpected=1",
    "page=0",
    "page=abc",
    "page_size=51",
    "salary_advance_available=false",
    "sort=invalid",
    "province_code=lowercase",
    `q=${"a".repeat(121)}`,
  ]) {
    assert.equal(parseJobsQuery(new URLSearchParams(raw)), null, raw);
  }
});

test("jobLookupKey, jobList, and jobDetail enforce strict schemas and canonical slug binding", () => {
  const id = "11111111-2222-4333-8444-555555555555";
  const canonicalSlug = `cong-nhan-san-xuat-${id}`;

  assert.equal(jobLookupKey.test(canonicalSlug), true);
  assert.equal(jobLookupKey.test(`bi-${id}`), true);
  assert.equal(jobLookupKey.test("cong-nhan-alias"), true);
  assert.equal(jobLookupKey.test("Invalid_Slug"), false);
  assert.equal(jobLookupKey.test("a/b"), false);
  assert.equal(jobLookupKey.test("-leading"), false);

  const validItem = makePublicJobRecord({ id, public_slug: canonicalSlug });
  const parsedList = jobList.parse({
    items: [validItem],
    pagination: { page: 1, page_size: 12, total_count: 1, total_pages: 1 },
    facets: {
      total_published_count: 1,
      provinces: [
        { province_code: "VP", display_name: "Vĩnh Phúc", job_count: 1 },
        { province_code: "BG", display_name: "Bắc Giang", job_count: 2 },
      ],
      industrial_parks: [
        {
          industrial_park_code: "VP_BA_THIEN_2",
          province_code: "VP",
          display_name: "KCN Bá Thiện 2",
          job_count: 1,
        },
      ],
      labor_types: [{ labor_type_key: "CHINH_THUC", display_name: "Chính thức", job_count: 1 }],
    },
  });
  assert.deepEqual(
    parsedList.facets.provinces.map((p) => p.province_code),
    ["BG", "VP"],
  );

  // Strict top-level & nested object rejection
  assert.throws(() =>
    jobList.parse({
      items: [validItem],
      pagination: { page: 1, page_size: 12, total_count: 1, total_pages: 1 },
      facets: {
        total_published_count: 1,
        provinces: [],
        industrial_parks: [],
        labor_types: [],
      },
      extra_field: true,
    }),
  );

  // Rejects forbidden internal keys or unexpected properties on item
  assert.throws(() =>
    jobDetail.parse({
      match_status: "FOUND_CANONICAL",
      canonical_slug: canonicalSlug,
      item: { ...validItem, manager_phone: "0900000000" },
      related_items: [],
    }),
  );

  // Rejects mismatched canonical_slug vs item.public_slug or wrong brief_id suffix
  assert.throws(() =>
    jobDetail.parse({
      match_status: "FOUND_CANONICAL",
      canonical_slug: `other-slug-${id}`,
      item: validItem,
      related_items: [],
    }),
  );
  assert.throws(() =>
    jobDetail.parse({
      match_status: "FOUND_CANONICAL",
      canonical_slug: "cong-nhan-san-xuat-99999999-2222-4333-8444-555555555555",
      item: makePublicJobRecord({
        id,
        public_slug: "cong-nhan-san-xuat-99999999-2222-4333-8444-555555555555",
      }),
      related_items: [],
    }),
  );

  // Accepts FOUND_ALIAS when canonical_slug matches item.public_slug
  const aliasDetail = jobDetail.parse({
    match_status: "FOUND_ALIAS",
    canonical_slug: canonicalSlug,
    item: validItem,
    related_items: [],
  });
  assert.equal(aliasDetail.canonical_slug, canonicalSlug);
});

test("Mobile/Desktop 3D gating, default 2D + auto-hidden sidebar, offline tile guard, and withdrawn-404 invariants hold", () => {
  const explorerSrc = source("../../components/portal/spatial-explorer.tsx");
  assert.match(explorerSrc, /const \[wide, setWide\] = useState\(false\)/, "wide must default to false");
  assert.match(explorerSrc, /const \[enabled, setEnabled\] = useState\(false\)/, "public portal must default to 2D view mode");
  assert.match(explorerSrc, /const \[isDrawerCollapsed, setIsDrawerCollapsed\] = useState\(true\)/, "desktop left sidebar must default to auto-hidden/collapsed");
  assert.match(explorerSrc, /id="desktop-toggle-sidebar-btn"/);
  assert.match(explorerSrc, /matchMedia\("\(min-width: 900px\)"\)/);
  assert.match(
    explorerSrc,
    /if\s*\(\s*!wide\s*\|\|\s*!enabled\s*\|\|\s*!jobs\.length\s*\|\|\s*unavailable\s*\)\s*return;/,
  );
  assert.match(explorerSrc, /import\("\.\/spatial-scene"\)/);
  assert.match(explorerSrc, /Danh sách 2D/);
  assert.match(explorerSrc, /Mở bản đồ 3D/);
  assert.match(explorerSrc, /onFailure=\{\(\)\s*=>\s*setUnavailable\(true\)\}/);
  assert.match(explorerSrc, /id="spatial-topbar"/);
  assert.match(explorerSrc, /id="spatial-left-drawer"/);
  assert.match(explorerSrc, /id="fast-2d-view"/);
  assert.match(explorerSrc, /id="spatial-bottom-bar"/);
  assert.match(explorerSrc, /id="spatial-compass-btn"/);
  assert.match(explorerSrc, /href=\{`\/viec-lam\/\$\{job\.public_slug\}`\}/);
  assert.doesNotMatch(explorerSrc, /innerHTML|live-bi-feed|snapshot\.json/);

  const sceneSrc = source("../../components/portal/spatial-scene.tsx");
  assert.match(sceneSrc, /id="floating-anchors-layer"/);
  assert.match(sceneSrc, /kcn-pin-card/);
  assert.match(sceneSrc, /company-roof-card/);
  assert.doesNotMatch(sceneSrc, /innerHTML/);

  const headerSrc = source("../../components/portal/portal-header.tsx");
  assert.match(headerSrc, /usePathname/);
  assert.match(headerSrc, /normalized === "\/viec-lam"/);

  const cssSrc = source("../../app/portal/portal.css");
  for (const skin of [
    "hr-partner",
    "royal-navy",
    "ocean-trust",
    "emerald-growth",
    "violet-future",
    "executive-gold",
  ]) {
    assert.match(cssSrc, new RegExp(`data-theme="${skin}"`));
  }
  assert.match(cssSrc, /\[data-lighting="night"\]/);

  const engineSrc = source("./spatial/spatial-3d-engine.js");
  assert.match(engineSrc, /_buildMacroMapTileLayer\(\)\s*\{\s*if\s*\(!this\.tileOrigin\)\s*return;/);
  assert.match(
    engineSrc,
    /_loadKcnHighZoomMapCanvas\([^)]*\)\s*\{\s*if\s*\(!this\.tileOrigin\s*\|\|\s*!kcnRec\?\.mapPadState\)\s*return;/,
  );
  assert.match(engineSrc, /_syncCameraViewOffset\(/);
  assert.match(engineSrc, /getElementById\('spatial-left-drawer'\)/);
  assert.match(engineSrc, /tileUrlTemplates/);

  const detailPageSrc = source("../../app/portal/viec-lam/[slug]/page.tsx");
  assert.match(detailPageSrc, /if\s*\(!d\)\s*notFound\(\)/);
  assert.match(
    detailPageSrc,
    /if\s*\(d\.match_status==="FOUND_ALIAS"\|\|slug!==d\.canonical_slug\)\s*\{[\s\S]*?permanentRedirect\("\/viec-lam\/"\+d\.canonical_slug(?:\+suffix)?\)/,
  );
  assert.match(detailPageSrc, /try\s*\{[\s\S]*await get\(slug\)[\s\S]*\}\s*catch/);
  assert.match(detailPageSrc, /Chưa tải được tin tuyển dụng/);

  const notFoundSrc = source("../../app/portal/not-found.tsx");
  assert.match(notFoundSrc, /Tin tuyển dụng không còn hiển thị/);
  assert.match(notFoundSrc, /<a href="\/viec-lam">Xem việc làm đang tuyển<\/a>/);
  assert.doesNotMatch(notFoundSrc, /\/(?:dashboard|login|admin|direct-entry)/);
});

test("parseJobsQuery strictly validates include_map_summary", () => {
  const withSummary = parseJobsQuery(
    new URLSearchParams("page=1&page_size=12&include_map_summary=true"),
  );
  assert.equal(withSummary.include_map_summary, "true");

  assert.equal(
    parseJobsQuery(new URLSearchParams("include_map_summary=false")),
    null,
  );
  assert.equal(
    parseJobsQuery(new URLSearchParams("include_contact=true"))?.include_contact,
    "true",
  );
  assert.equal(
    parseJobsQuery(new URLSearchParams("include_contact=true&include_map_summary=true"))?.include_contact,
    "true",
  );
  for (const bad of ["include_contact=false", "include_contact=1", "include_contact=true&include_contact=true"]) {
    assert.equal(parseJobsQuery(new URLSearchParams(bad)), null, bad);
  }

  assert.deepEqual(parsePublicJobDetailQuery(new URLSearchParams()), { includeContact: false });
  assert.deepEqual(parsePublicJobDetailQuery(new URLSearchParams("include_contact=true")), { includeContact: true });
  for (const bad of ["include_contact=false", "include_contact=1", "foo=bar", "include_contact=true&include_contact=true"]) {
    assert.equal(parsePublicJobDetailQuery(new URLSearchParams(bad)), null, bad);
  }

  const baseJob = makePublicJobRecord();
  const baseListPayload = {
    items: [baseJob],
    pagination: { page: 1, page_size: 12, total_count: 1, total_pages: 1 },
    facets: { total_published_count: 1, provinces: [], industrial_parks: [], labor_types: [] },
  };
  assert.equal(Object.hasOwn(jobList.parse(baseListPayload).items[0], "contact_phone"), false);

  const contactJob = {
    ...baseJob,
    contact_phone: "0912 345 678",
    contact_name: "Nguyễn Văn A",
    contact_role: "PROJECT_MANAGER",
  };
  assert.throws(() => jobList.parse({ ...baseListPayload, items: [contactJob] }));
  assert.throws(() =>
    jobDetail.parse({ match_status: "FOUND_CANONICAL", canonical_slug: baseJob.public_slug, item: contactJob, related_items: [] }),
  );
  const parsedContactList = jobListWithContact.parse({ ...baseListPayload, items: [contactJob] });
  assert.equal(parsedContactList.items[0].contact_phone, "0912 345 678");
  assert.equal(parsedContactList.items[0].contact_role, "PROJECT_MANAGER");
  const parsedContactDetail = jobDetailWithContact.parse({
    match_status: "FOUND_CANONICAL",
    canonical_slug: baseJob.public_slug,
    item: contactJob,
    related_items: [contactJob],
  });
  assert.equal(parsedContactDetail.item.contact_name, "Nguyễn Văn A");
  assert.throws(() =>
    jobListWithContact.parse({ ...baseListPayload, items: [{ ...contactJob, manager_phone: "0900000000" }] }),
  );
  assert.throws(() =>
    jobListWithContact.parse({ ...baseListPayload, items: [{ ...contactJob, contact_phone: "123" }] }),
  );
  assert.throws(() =>
    jobListWithContact.parse({ ...baseListPayload, items: [{ ...contactJob, contact_phone: "+84+123456" }] }),
  );
  assert.throws(() =>
    jobListWithContact.parse({ ...baseListPayload, items: [{ ...contactJob, contact_phone: "+8412345678901234" }] }),
  );
  assert.throws(() =>
    jobListWithContact.parse({ ...baseListPayload, items: [{ ...contactJob, contact_role: "ADMIN" }] }),
  );
  assert.throws(() => jobListWithContact.parse(baseListPayload));

  // Shared client-safe tel: helper
  assert.equal(toSafeTelHref("0912 345 678"), "tel:0912345678");
  assert.equal(toSafeTelHref(" +84 (912) 345-678\u00A0"), "tel:+84912345678");
  assert.equal(toSafeTelHref("123456"), "tel:123456");
  assert.equal(toSafeTelHref("+123456789012345"), "tel:+123456789012345");
  for (const unsafe of [
    null,
    undefined,
    "",
    "   ",
    "12345",
    "1234567890123456",
    "0912***678",
    "0912•••678",
    "0912345678x12",
    "0912345678X12",
    "0912345abc",
    "++849123456",
    "+84+123456",
    "0912/345678",
    "0912345678#1",
    "0912345678\n0900",
    "０９１２３４５６７８",
  ]) {
    assert.equal(toSafeTelHref(unsafe), null, `expected null for ${JSON.stringify(unsafe)}`);
  }
  assert.equal(formatPublicJobContactLabel("Trần A", "PROJECT_MANAGER"), "QLDA · Trần A");
  assert.equal(formatPublicJobContactLabel(null, "POSTER"), "Người đăng tin");
  assert.equal(formatPublicJobContactLabel("  ", "CONTACT"), "Liên hệ");
});

test("Unverified out-of-catalog KCNs never receive synthetic GPS or 3D coordinates", () => {
  assert.equal(formatGpsDisplay(null, null), null);
  assert.equal(buildGoogleMapsUrl(null, null), null);

  const unverifiedJob = makePublicJobRecord({
    id: "aaaaaaaa-2222-4333-8444-555555555555",
    location: {
      province_code: "BN",
      province_name: "Bắc Ninh",
      industrial_park_code: "BN_YEN_PHONG_UNVERIFIED",
      industrial_park_name: "KCN Yên Phong Mở Rộng",
    },
    general: {
      customer_name: "Công ty Ngoài Danh Mục",
    },
  });

  const hierarchy = buildBiSpatialHierarchy([unverifiedJob]);
  const unverifiedProv = hierarchy.provinces.find(
    (p) => p.province_code === "BN",
  );
  const unverifiedKcn = hierarchy.industrial_parks.find(
    (k) => k.industrial_park_code === "BN_YEN_PHONG_UNVERIFIED",
  );
  const unverifiedCompany = hierarchy.companies[0];
  const unverifiedSpatialJob = hierarchy.jobs[0];

  assert.ok(unverifiedProv);
  assert.equal(unverifiedProv.location_verified, false);
  assert.equal(unverifiedProv.lat, null);
  assert.equal(unverifiedProv.lng, null);
  assert.equal(unverifiedProv.gpsDisplay, null);
  assert.equal(unverifiedProv.googleMapsUrl, null);

  assert.ok(unverifiedKcn);
  assert.equal(unverifiedKcn.location_verified, false);
  assert.equal(unverifiedKcn.lat, null);
  assert.equal(unverifiedKcn.lng, null);
  assert.equal(unverifiedKcn.gpsDisplay, null);
  assert.equal(unverifiedKcn.googleMapsUrl, null);
  assert.equal(unverifiedKcn.worldPosition, null);

  assert.equal(unverifiedCompany.location_verified, false);
  assert.equal(unverifiedCompany.lat, null);
  assert.equal(unverifiedCompany.lng, null);
  assert.equal(unverifiedCompany.gpsDisplay, null);
  assert.equal(unverifiedCompany.googleMapsUrl, null);

  assert.equal(unverifiedSpatialJob.location_verified, false);
  assert.equal(unverifiedSpatialJob.lat, null);
  assert.equal(unverifiedSpatialJob.lng, null);
  assert.equal(unverifiedSpatialJob.gpsDisplay, null);
  assert.equal(unverifiedSpatialJob.googleMapsUrl, null);
});

test("summarizePublicJobsForMap + buildBiSpatialHierarchy keeps all 14 paginated jobs visible on map", () => {
  const hexSuffix = (n) => String(n).padStart(12, "0");
  const page1Jobs = Array.from({ length: 12 }, (_, idx) =>
    makePublicJobRecord({
      id: `10000000-2222-4333-8444-${hexSuffix(idx + 1)}`,
      location: {
        province_code: "VP",
        province_name: "Vĩnh Phúc",
        industrial_park_code: "VP_BA_THIEN_2",
        industrial_park_name: "KCN Bá Thiện 2",
      },
      general: {
        customer_name: `Công ty Trang 1 #${idx + 1}`,
        expected_headcount: 10,
      },
    }),
  );

  const page2VerifiedJob = makePublicJobRecord({
    id: "20000000-2222-4333-8444-000000000013",
    location: {
      province_code: "VP",
      province_name: "Vĩnh Phúc",
      industrial_park_code: "VP_BINH_XUYEN_1",
      industrial_park_name: "KCN Bình Xuyên 1",
    },
    general: {
      customer_name: "Công ty Trang 2 Verified",
      expected_headcount: 25,
    },
  });

  const page2UnverifiedJob = makePublicJobRecord({
    id: "30000000-2222-4333-8444-000000000014",
    location: {
      province_code: "HN",
      province_name: "Hà Nội",
      industrial_park_code: "HN_QUANG_MINH_NEW",
      industrial_park_name: "KCN Quang Minh Mới",
    },
    general: {
      customer_name: "Công ty Trang 2 Unverified",
      expected_headcount: 15,
    },
  });

  const all14Jobs = [...page1Jobs, page2VerifiedJob, page2UnverifiedJob];
  const mapSummary = summarizePublicJobsForMap(all14Jobs);
  const hierarchy = buildBiSpatialHierarchy(page1Jobs, mapSummary);

  assert.equal(hierarchy.meta.total_jobs, 14);
  assert.equal(hierarchy.jobs.length, 12);

  const bt2 = hierarchy.industrial_parks.find(
    (k) => k.industrial_park_code === "VP_BA_THIEN_2",
  );
  const bx1 = hierarchy.industrial_parks.find(
    (k) => k.industrial_park_code === "VP_BINH_XUYEN_1",
  );
  const unverified = hierarchy.industrial_parks.find(
    (k) => k.industrial_park_code === "HN_QUANG_MINH_NEW",
  );

  assert.equal(bt2?.location_verified, true);
  assert.equal(bt2?.job_count, 12);
  assert.equal(bx1?.location_verified, true);
  assert.equal(bx1?.job_count, 1);
  assert.equal(bx1?.company_count, 1);
  assert.equal(unverified?.location_verified, false);
  assert.equal(unverified?.job_count, 1);
  assert.equal(unverified?.lat, null);
  assert.equal(unverified?.lng, null);
});

test("Round 2 map-summary, unverified-KCN, and mobile zero-summary source invariants hold", () => {
  const engineSrc = source("./spatial/spatial-3d-engine.js");
  assert.match(engineSrc, /location_verified === false/);
  assert.doesNotMatch(engineSrc, /lat:\s*21\.3\s*,\s*lng:\s*105\.68/);
  assert.doesNotMatch(engineSrc, /\|\|\s*21\.3188/);

  const sceneSrc = source("../../components/portal/spatial-scene.tsx");
  assert.match(sceneSrc, /k\.location_verified/);
  assert.match(sceneSrc, /c\.location_verified/);

  const explorerSrc = source("../../components/portal/spatial-explorer.tsx");
  assert.match(explorerSrc, /Chưa xác minh tọa độ bản đồ/);
  assert.match(explorerSrc, /Xem trong danh sách 2D ›/);
  assert.match(explorerSrc, /Boolean\(wide && options\.includeMapSummary\)/);
  assert.match(explorerSrc, /Trang \{pagination\.page\} \/ \{pagination\.total_pages\}/);

  const readerSrc = source("./jobs-reader.ts");
  assert.match(readerSrc, /listPublicJobsWithMapSummary/);
  assert.match(readerSrc, /MAX_MAP_PAGES/);

  const routeSrc = source("../../app/api/public/jobs/route.ts");
  assert.match(routeSrc, /include_map_summary === "true"/);
});

test("portalRoute and resolvePortalProxyDecision isolate POST /api/public/jobs/<slug>/apply", () => {
  assert.equal(
    portalRoute(PUBLIC_JOB_HOST, "/api/public/jobs/cong-nhan-123/apply", undefined),
    "public-apply",
  );
  assert.equal(
    portalRoute("preview.example.com:3000", "/api/public/jobs/cong-nhan-123/apply/", "preview.example.com"),
    "public-apply",
  );
  assert.equal(
    portalRoute("bi.hrpartner.vn", "/api/public/jobs/cong-nhan-123/apply", "preview.example.com"),
    "deny",
  );

  // POST allowed on public/preview /apply
  assert.deepEqual(
    resolvePortalProxyDecision({
      host: PUBLIC_JOB_HOST,
      path: "/api/public/jobs/cong-nhan-123/apply",
      method: "POST",
      preview: undefined,
    }),
    { kind: "next", headers: { "Cache-Control": "no-store" } },
  );
  assert.deepEqual(
    resolvePortalProxyDecision({
      host: "preview.example.com:3000",
      path: "/api/public/jobs/cong-nhan-123/apply",
      method: "POST",
      preview: "preview.example.com",
    }),
    {
      kind: "next",
      headers: {
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
      },
    },
  );

  // GET/HEAD on /apply denied, POST on other public paths denied, staff /apply denied
  for (const denied of [
    { host: PUBLIC_JOB_HOST, path: "/api/public/jobs/cong-nhan-123/apply", method: "GET" },
    { host: PUBLIC_JOB_HOST, path: "/api/public/jobs/cong-nhan-123/apply", method: "HEAD" },
    { host: PUBLIC_JOB_HOST, path: "/api/public/jobs", method: "POST" },
    { host: PUBLIC_JOB_HOST, path: "/api/public/jobs/cong-nhan-123", method: "POST" },
    { host: "bi.hrpartner.vn", path: "/api/public/jobs/cong-nhan-123/apply", method: "POST" },
  ]) {
    assert.deepEqual(
      resolvePortalProxyDecision({ ...denied, preview: "preview.example.com" }),
      { kind: "deny", status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
});

test("parseQuickApplyBody validates and normalizes VN phone, name, idempotency key, and rejects extra keys", () => {
  assert.equal(normalizeApplicantName("  Nguyễn   Văn   An  "), "Nguyễn Văn An");
  assert.equal(normalizeApplicantName("A"), null);
  assert.equal(normalizeApplicantName("Nguyễn\nAn"), null);

  assert.equal(normalizeVietnamPhone("+84 912-345.678"), "0912345678");
  assert.equal(normalizeVietnamPhone("84987654321"), "0987654321");
  assert.equal(normalizeVietnamPhone("01234567890"), "01234567890");
  assert.equal(normalizeVietnamPhone("123456"), null);

  const ok = parseQuickApplyBody(
    { applicant_name: "  Trần   Bình ", applicant_phone: "+84 912.345.678" },
    "idem_key_1234567890",
  );
  assert.deepEqual(ok, {
    ok: true,
    value: {
      applicant_name: "Trần Bình",
      applicant_phone: "0912345678",
      idempotency_key: "idem_key_1234567890",
    },
  });

  // Unknown key rejected (400)
  assert.equal(
    parseQuickApplyBody(
      { applicant_name: "Trần Bình", applicant_phone: "0912345678", extra: 1 },
      "idem_key_1234567890",
    ).status,
    400,
  );
  // Missing/mismatched idempotency key (400)
  assert.equal(
    parseQuickApplyBody(
      { applicant_name: "Trần Bình", applicant_phone: "0912345678", idempotency_key: "idem_a_1234567890" },
      "idem_b_1234567890",
    ).code,
    "INVALID_IDEMPOTENCY_KEY",
  );
  // Invalid phone (422)
  assert.equal(
    parseQuickApplyBody(
      { applicant_name: "Trần Bình", applicant_phone: "99999" },
      "idem_key_1234567890",
    ).status,
    422,
  );
});

test("createQuickApplyRateLimiter enforces windows and grants bounded replay grace", () => {
  let now = 1_000_000;
  const limiter = createQuickApplyRateLimiter({
    now: () => now,
    windowMs: 60_000,
    ipLimit: 4,
    ipSlugLimit: 3,
    slugPhoneLimit: 2,
    replayGraceMs: 60_000,
  });

  const first = limiter.check({
    ip: "1.2.3.4",
    slug: "job-1",
    phone: "0912345678",
    idempotencyKey: "idem_000000000001",
  });
  assert.deepEqual(first, { allowed: true, replayGrace: false });
  limiter.recordAccepted({
    ip: "1.2.3.4",
    slug: "job-1",
    idempotencyKey: "idem_000000000001",
  });

  // Replay grace does not consume budget
  assert.deepEqual(
    limiter.check({
      ip: "1.2.3.4",
      slug: "job-1",
      phone: "0912345678",
      idempotencyKey: "idem_000000000001",
    }),
    { allowed: true, replayGrace: true },
  );

  // Second distinct submission for same (slug, phone) hits slug_phone limit on 3rd attempt
  assert.equal(
    limiter.check({
      ip: "1.2.3.4",
      slug: "job-1",
      phone: "0912345678",
      idempotencyKey: "idem_000000000002",
    }).allowed,
    true,
  );
  const blocked = limiter.check({
    ip: "1.2.3.4",
    slug: "job-1",
    phone: "0912345678",
    idempotencyKey: "idem_000000000003",
  });
  assert.equal(blocked.allowed, false);
  if (!blocked.allowed) {
    assert.equal(blocked.scope, "slug_phone");
    assert.ok(blocked.retryAfterSeconds >= 1);
  }

  // Advance clock past window -> allowed again
  now += 61_000;
  assert.equal(
    limiter.check({
      ip: "1.2.3.4",
      slug: "job-1",
      phone: "0912345678",
      idempotencyKey: "idem_000000000003",
    }).allowed,
    true,
  );
});

test("handlePublicJobApply enforces 4KB limit, rate limit, idempotency, and zero PII response", async () => {
  const rateLimiter = createQuickApplyRateLimiter({
    ipLimit: 10,
    ipSlugLimit: 10,
    slugPhoneLimit: 2,
  });

  const makeReq = (body, headers = {}) =>
    new Request("https://vieclammienbac.com.vn/api/public/jobs/job-a/apply", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.10",
        "idempotency-key": "idem_apply_key_0001",
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  // Oversized body > 4KB -> 413
  const bigRes = await handlePublicJobApply(
    makeReq({ applicant_name: "A".repeat(4200), applicant_phone: "0912345678" }),
    "job-a",
    { rateLimiter, submit: async () => ({ ok: false, status: 503, code: "PUBLIC_JOBS_UNAVAILABLE" }) },
  );
  assert.equal(bigRes.status, 413);

  // Fresh submit -> 201 with zero PII
  const freshRes = await handlePublicJobApply(
    makeReq({ applicant_name: "Nguyễn Văn An", applicant_phone: "+84 912 345 678" }),
    "job-a",
    {
      rateLimiter,
      submit: async () => ({
        ok: true,
        data: {
          status: "ACCEPTED",
          application_id: "11111111-1111-4111-8111-111111111111",
          submitted_at: "2026-11-28T15:00:00.000000Z",
          idempotent_replay: false,
        },
      }),
    },
  );
  assert.equal(freshRes.status, 201);
  const freshJson = await freshRes.json();
  assert.deepEqual(freshJson, {
    schema_version: 1,
    data: {
      status: "ACCEPTED",
      application_id: "11111111-1111-4111-8111-111111111111",
      submitted_at: "2026-11-28T15:00:00.000000Z",
      idempotent_replay: false,
    },
  });

  // Idempotent replay with same key -> 200 (not 429)
  const replayRes = await handlePublicJobApply(
    makeReq({ applicant_name: "Nguyễn Văn An", applicant_phone: "0912345678" }),
    "job-a",
    {
      rateLimiter,
      submit: async () => ({
        ok: true,
        data: {
          status: "ACCEPTED",
          application_id: "11111111-1111-4111-8111-111111111111",
          submitted_at: "2026-11-28T15:00:00.000000Z",
          idempotent_replay: true,
        },
      }),
    },
  );
  assert.equal(replayRes.status, 200);

  // Conflict -> 409
  const conflictRes = await handlePublicJobApply(
    makeReq(
      { applicant_name: "Người Khác", applicant_phone: "0912345678" },
      { "idempotency-key": "idem_apply_key_0001" },
    ),
    "job-a",
    {
      rateLimiter,
      submit: async () => ({ ok: false, status: 409, code: "APPLICATION_IDEMPOTENCY_CONFLICT" }),
    },
  );
  assert.equal(conflictRes.status, 409);

  // Second distinct key consumes 2nd slugPhone slot -> 201
  const secondRes = await handlePublicJobApply(
    makeReq(
      { applicant_name: "Nguyễn Văn An", applicant_phone: "0912345678" },
      { "idempotency-key": "idem_apply_key_0002" },
    ),
    "job-a",
    {
      rateLimiter,
      submit: async () => ({
        ok: true,
        data: {
          status: "ACCEPTED",
          application_id: "22222222-2222-4222-8222-222222222222",
          submitted_at: "2026-11-28T15:01:00.000000Z",
          idempotent_replay: false,
        },
      }),
    },
  );
  assert.equal(secondRes.status, 201);

  // Trigger rate limit on 3rd distinct key for same (slug, phone) -> 429 with Retry-After
  const limitedRes = await handlePublicJobApply(
    makeReq(
      { applicant_name: "Nguyễn Văn An", applicant_phone: "0912345678" },
      { "idempotency-key": "idem_apply_key_0003" },
    ),
    "job-a",
    { rateLimiter, submit: async () => ({ ok: false, status: 503, code: "PUBLIC_JOBS_UNAVAILABLE" }) },
  );
  assert.equal(limitedRes.status, 429);
  assert.ok(Number(limitedRes.headers.get("retry-after")) >= 1);
});

test("QuickApplyModal renders 2-field form, tel inputMode, job header, and wires all 4 portal entry points without Three.js on mobile", async () => {
  const modalSrc = source("../../components/portal/quick-apply-modal.tsx");
  const mod = await import("../../components/portal/quick-apply-modal.tsx");

  const job = makePublicJobRecord();
  const modalHtml = renderToStaticMarkup(
    createElement(mod.QuickApplyModal, { job, onClose: () => {} }),
  );
  assert.match(modalHtml, /Công ty Điện tử ABC · KCN Bá Thiện 2 · Vĩnh Phúc/);
  assert.match(modalHtml, /Họ và tên/);
  assert.match(modalHtml, /autoComplete="name"|autocomplete="name"/);
  assert.match(modalHtml, /Số điện thoại/);
  assert.match(modalHtml, /type="tel"/);
  assert.match(modalHtml, /inputMode="tel"|inputmode="tel"/);
  assert.match(modalHtml, /autoComplete="tel"|autocomplete="tel"/);
  assert.match(modalHtml, /Gửi đơn ứng tuyển/);

  const detailBtnHtml = renderToStaticMarkup(
    createElement(mod.QuickApplyDetailButton, { job }),
  );
  assert.match(detailBtnHtml, /data-testid="detail-quick-apply-btn"/);
  assert.match(detailBtnHtml, />Ứng tuyển</);

  // Source contracts for idempotency retry, input preservation, and 4 entry points
  assert.match(modalSrc, /Đã gửi đơn ứng tuyển/);
  assert.match(modalSrc, /idempotencyKeyRef\.current/);
  assert.match(modalSrc, /\/api\/public\/jobs\/\$\{encodeURIComponent\(job\.public_slug\)\}\/apply/);
  assert.match(modalSrc, /disabled=\{submitting\}/);
  assert.doesNotMatch(modalSrc, /from\s+["']three["']/);

  const explorerSrc = source("../../components/portal/spatial-explorer.tsx");
  assert.match(explorerSrc, /import \{ QuickApplyModal \} from "\.\/quick-apply-modal"/);
  assert.match(explorerSrc, /import \{ JobDetailModal/);
  // JobListCard renders Ứng tuyển (covers #fast-2d-view + 3D drawer Level 1 + Level 3)
  assert.match(explorerSrc, /className="card-apply-btn"[\s\S]{0,220}Ứng tuyển/);
  // Level 3 factory cards open Xem nhanh directly on title/body click
  assert.match(explorerSrc, /jobsInSelectedCompany\.map\(\(job\)[\s\S]{0,250}openPreviewOnBodyClick/);
  // Layered Escape disables JobDetailModal Escape while QuickApplyModal is open
  assert.match(explorerSrc, /disableEscape=\{Boolean\(quickApplyJob\)\}/);
  // QuickApplyModal stops propagation on Escape
  assert.match(modalSrc, /stopImmediatePropagation\(\)/);
  // QuickApplyModal mounted
  assert.match(explorerSrc, /<QuickApplyModal[\s\S]{0,120}job=\{quickApplyJob\}/);
  assert.doesNotMatch(explorerSrc, /from\s+["']three["']/);

  const detailPageSrc = source("../../app/portal/viec-lam/[slug]/page.tsx");
  assert.match(detailPageSrc, /JobDetailStandalonePopup/);
  assert.match(detailPageSrc, /<JobDetailStandalonePopup[\s\S]{0,120}job=\{j\}[\s\S]{0,120}relatedItems=\{d\.related_items\}/);
  assert.match(detailPageSrc, /application\/ld\+json/);
});

test("JobDetailModal supports quick-preview, in-place full detail, consolidated footer CTA, and direct-URL popup mode", async () => {
  const modalMod = await import("../../components/portal/job-detail-modal.tsx");
  const modalSrc = source("../../components/portal/job-detail-modal.tsx");
  const job = makePublicJobRecord({
    compensation: {
      day_shift_8h_vnd: "320000",
      night_shift_11h_vnd: "480000",
    },
  });

  // 1. Quick mode: footer has ONLY Ứng tuyển + Xem trang chi tiết; no Liên hệ tuyển dụng; no duplicate detail link
  const quickHtml = renderToStaticMarkup(
    createElement(modalMod.JobDetailModal, {
      job,
      mode: "quick",
      onShowFull: () => {},
      onClose: () => {},
      onApply: () => {},
    }),
  );
  assert.match(quickHtml, /data-detail-mode="quick"/);
  assert.match(quickHtml, /data-testid="modal-quick-apply-btn"[^>]*>Ứng tuyển</);
  assert.match(quickHtml, /data-testid="modal-full-detail-btn"[^>]*>Xem trang chi tiết ›</);
  assert.doesNotMatch(quickHtml, /Liên hệ tuyển dụng/);
  assert.doesNotMatch(quickHtml, /Mở đầy đủ bảng 8 mức lương ca/);

  // 2. Full mode: renders all 4 sections including 8 shift rates & docs checklist; no Liên hệ tuyển dụng
  const fullHtml = renderToStaticMarkup(
    createElement(modalMod.JobDetailModal, {
      job,
      mode: "full",
      closeHref: "/viec-lam",
      onApply: () => {},
    }),
  );
  assert.match(fullHtml, /data-detail-mode="full"/);
  assert.match(fullHtml, /Công việc/);
  assert.match(fullHtml, /Yêu cầu ứng viên/);
  assert.match(fullHtml, /Lương và phụ cấp/);
  assert.match(fullHtml, /Ca ngày 8h/);
  assert.match(fullHtml, /Ca đêm 12h/);
  assert.match(fullHtml, /Hồ sơ/);
  assert.match(fullHtml, /CCCD bản gốc &amp; bản sao/);
  assert.match(fullHtml, /<a[^>]*id="modal-close-btn"[^>]*href="\/viec-lam"/);
  assert.match(fullHtml, /data-testid="modal-quick-apply-btn"[^>]*>Ứng tuyển</);
  assert.doesNotMatch(fullHtml, /data-testid="modal-full-detail-btn"/);
  assert.doesNotMatch(fullHtml, /Liên hệ tuyển dụng/);

  // Standalone wrapper mounts JobDetailModal + QuickApplyModal
  assert.match(modalSrc, /export function JobDetailStandalonePopup/);
  assert.match(modalSrc, /disableEscape=\{Boolean\(applyJob\)\}/);

  // Level 3 selected roof card opens full detail for 1-job factory and expands drawer for multi-job factory
  const explorerSrc = source("../../components/portal/spatial-explorer.tsx");
  const sceneSrc = source("../../components/portal/spatial-scene.tsx");
  assert.match(
    explorerSrc,
    /level === 3 && selectedCompanyKey === companyKey[\s\S]*compJobs\.length === 1[\s\S]*setDetailModal\(\{\s*job:\s*compJobs\[0\],\s*mode:\s*"full"/,
  );
  assert.match(sceneSrc, /isSelected && comp\.job_count === 1[\s\S]*Xem chi tiết tin/);
  assert.match(sceneSrc, /showSplitJobCards[\s\S]*roof-card-group[\s\S]*data-node-type="company-job"[\s\S]*onOpenJobDetail\(job\)/);
  assert.match(explorerSrc, /onOpenJobDetail=\{\(job\)\s*=>\s*setDetailModal\(\{\s*job,\s*mode:\s*"full"/);
});

test("About and Contact portal pages render HRP Vietnam company profile, 5 services, and map/contact channels", async () => {
  const [{ default: About }, { default: Contact }] = await Promise.all([
    import("../../app/portal/gioi-thieu/page.tsx"),
    import("../../app/portal/lien-he/page.tsx"),
  ]);

  const aboutHtml = renderToStaticMarkup(createElement(About));
  assert.match(aboutHtml, /\/brand\/hrpartner-logo\.png/);
  assert.match(aboutHtml, /HRP Việt Nam<br\s*\/>Kết nối doanh nghiệp và người lao động/);
  assert.match(aboutHtml, /HRP Việt Nam – Kết nối doanh nghiệp và người lao động/);
  assert.match(aboutHtml, /Việc làm HRPartner/);
  assert.match(aboutHtml, /Cung ứng và cho thuê lại lao động thời vụ ngắn hạn, dài hạn/);
  assert.match(aboutHtml, /Dịch vụ gia công và kiểm tra, phân loại linh kiện điện tử/);
  assert.match(aboutHtml, /Dịch vụ giới thiệu lao động, việc làm/);
  assert.match(aboutHtml, /Dịch vụ bốc xếp hàng hóa/);
  assert.match(aboutHtml, /Dịch vụ đóng gói hàng hóa/);
  assert.match(aboutHtml, /href="\/viec-lam"/);
  assert.match(aboutHtml, /href="\/lien-he"/);
  assert.match(aboutHtml, /\/portal-about\/hero-campus\.webp/);
  assert.match(aboutHtml, /\/portal-about\/s1-mid\.webp/);
  assert.match(aboutHtml, /\/portal-about\/s2-wipe\.webp/);
  assert.match(aboutHtml, /\/portal-about\/s4-door-left\.webp/);
  assert.match(aboutHtml, /\/portal-about\/s4-mid\.webp/);
  assert.match(aboutHtml, /\/portal-about\/finale-dusk\.webp/);
  assert.match(aboutHtml, /MST: 2500754513/);
  assert.match(aboutHtml, /Người lao động/);
  assert.match(aboutHtml, /Doanh nghiệp/);
  assert.match(aboutHtml, /<dialog[^>]*class="portal-about-dialog"/);
  assert.doesNotMatch(aboutHtml, /\/ctv-portal/);

  const prevZalo = process.env.PUBLIC_JOBS_APPROVED_ZALO;
  const prevHotline = process.env.PUBLIC_JOBS_APPROVED_HOTLINE;
  try {
    process.env.PUBLIC_JOBS_APPROVED_ZALO = "https://zalo.me/0964984866";
    process.env.PUBLIC_JOBS_APPROVED_HOTLINE = "0988111222";
    const contactHtml = renderToStaticMarkup(createElement(Contact));
    assert.match(contactHtml, /CÔNG TY TNHH HRP VIỆT NAM/);
    assert.match(contactHtml, /MST: 2500754513/);
    assert.match(contactHtml, /Khu đất DV Tân Ngọc, Thống Nhất, Bắc Kế, Xã Bình Tuyền, Tỉnh Phú Thọ, Việt Nam/);
    assert.match(contactHtml, /href="tel:02112216999"/);
    assert.match(contactHtml, /href="tel:0366060116"/);
    assert.match(contactHtml, /0366 060 116/);
    assert.match(contactHtml, /href="tel:0988111222"/);
    assert.match(contactHtml, /href="https:\/\/zalo\.me\/0964984866\?openChat=true"/);
    assert.match(contactHtml, /href="mailto:nhanluchrp@gmail\.com"/);
    assert.match(contactHtml, /href="https:\/\/hrpvietnam\.com\/"/);
    assert.match(contactHtml, /21\.314035,105\.680883/);
    assert.match(contactHtml, /Dịch vụ đóng gói hàng hóa/);
    assert.match(contactHtml, /href="\/viec-lam"/);
    assert.match(contactHtml, /href="\/gioi-thieu"/);
  } finally {
    if (prevZalo === undefined) delete process.env.PUBLIC_JOBS_APPROVED_ZALO;
    else process.env.PUBLIC_JOBS_APPROVED_ZALO = prevZalo;
    if (prevHotline === undefined) delete process.env.PUBLIC_JOBS_APPROVED_HOTLINE;
    else process.env.PUBLIC_JOBS_APPROVED_HOTLINE = prevHotline;
  }
});

test("floating recruitment contacts render approved HRP defaults when env is omitted and validate overrides", async () => {
  const { FloatingContactActions } = await import("../../components/portal/floating-contact-actions.tsx");
  const keys = ["PUBLIC_JOBS_APPROVED_HOTLINE", "PUBLIC_JOBS_APPROVED_ZALO", "PUBLIC_JOBS_APPROVED_FACEBOOK_PAGE"];
  const previous = keys.map((key) => process.env[key]);

  try {
    for (const empty of [undefined, "", "   "]) {
      for (const key of keys) {
        if (empty === undefined) delete process.env[key];
        else process.env[key] = empty;
      }
      const defaultHtml = renderToStaticMarkup(createElement(FloatingContactActions));
      assert.match(defaultHtml, /class="portal-floating-contact-phone" href="tel:02112216999"/);
      assert.match(
        defaultHtml,
        /class="portal-floating-contact-zalo" href="https:\/\/zalo\.me\/513711630796103098\?openChat=true" target="_blank" rel="noopener noreferrer"/,
      );
      assert.match(
        defaultHtml,
        /class="portal-floating-contact-facebook" href="https:\/\/www\.facebook\.com\/profile\.php\?id=61592484350338" target="_blank" rel="noopener noreferrer"/,
      );
    }

    process.env.PUBLIC_JOBS_APPROVED_HOTLINE = " 0988111222 ";
    process.env.PUBLIC_JOBS_APPROVED_ZALO = "https://zalo.me/1234567890123456789";
    process.env.PUBLIC_JOBS_APPROVED_FACEBOOK_PAGE = "https://www.facebook.com/example-page";
    const approvedHtml = renderToStaticMarkup(createElement(FloatingContactActions));
    assert.match(approvedHtml, /href="tel:0988111222"/);
    assert.match(approvedHtml, /href="https:\/\/zalo\.me\/1234567890123456789\?openChat=true" target="_blank" rel="noopener noreferrer"/);
    assert.match(approvedHtml, /aria-label="Nhắn tin với HRP Việt Nam qua Zalo/);
    assert.match(approvedHtml, /href="https:\/\/www\.facebook\.com\/example-page" target="_blank" rel="noopener noreferrer"/);
    assert.match(approvedHtml, /aria-label="Mở Facebook Fanpage tuyển dụng/);

    process.env.PUBLIC_JOBS_APPROVED_ZALO = "https://zalo.me/example-oa?chatbotID=123&openChat=false";
    process.env.PUBLIC_JOBS_APPROVED_FACEBOOK_PAGE = "https://facebook.com/profile.php?id=123456789";
    const alternativeHtml = renderToStaticMarkup(createElement(FloatingContactActions));
    assert.match(alternativeHtml, /href="https:\/\/zalo\.me\/example-oa\?chatbotID=123&amp;openChat=true"/);
    assert.match(alternativeHtml, /href="https:\/\/facebook\.com\/profile\.php\?id=123456789"/);

    process.env.PUBLIC_JOBS_APPROVED_HOTLINE = "invalid";
    process.env.PUBLIC_JOBS_APPROVED_ZALO = "https://zalo.me.example/0964984866";
    for (const facebook of [
      "https://m.me/example",
      "http://facebook.com/example",
      "https://facebook.com.example/profile",
      "https://user@facebook.com/example",
      "https://facebook.com:444/example",
      "https://facebook.com/l.php?u=https://example.net",
      "https://facebook.com/profile.php",
    ]) {
      process.env.PUBLIC_JOBS_APPROVED_FACEBOOK_PAGE = facebook;
      const fallbackHtml = renderToStaticMarkup(createElement(FloatingContactActions));
      assert.match(fallbackHtml, /href="tel:02112216999"/);
      assert.match(fallbackHtml, /href="https:\/\/zalo\.me\/513711630796103098\?openChat=true"/);
      assert.match(fallbackHtml, /href="https:\/\/www\.facebook\.com\/profile\.php\?id=61592484350338"/);
      assert.doesNotMatch(fallbackHtml, /zalo\.me\.example|m\.me\/example|l\.php|facebook\.com\.example|facebook\.com:444/);
    }
  } finally {
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
  }

  const cssSrc = source("../../app/portal/portal.css");
  const floatingBlock = cssSrc.match(/\.portal-floating-contact\s*\{[\s\S]*?\}/)?.[0] ?? "";
  assert.match(floatingBlock, /position:\s*fixed;/);
  assert.match(floatingBlock, /z-index:\s*46;/);
  assert.match(floatingBlock, /pointer-events:\s*none;/);
  assert.match(cssSrc, /\.portal-floating-contact a\s*\{[\s\S]*?pointer-events:\s*auto;/);
  assert.match(cssSrc, /\.jobs-portal:has\(\.job-detail-modal,\s*\.quick-apply-modal\)\s*\.portal-floating-contact\s*\{\s*display:\s*none;\s*\}/);
  assert.match(cssSrc, /\.job-detail-modal\s*\{[\s\S]*?z-index:\s*60;/);
  assert.match(cssSrc, /\.quick-apply-modal\s*\{[\s\S]*?z-index:\s*70;/);
  assert.doesNotMatch(cssSrc, /--portal-contact-right/);
  assert.match(cssSrc, /\.fast-2d-view\s*\{[\s\S]*?right:\s*16px;/);
});

test("PublicWorkerMenu renders worker/vendor/CTV work dropdown on Jobs navbar and hides it for guests", async () => {
  const { PublicWorkerMenu, getPublicPortalWorkLinks } = await import(
    "../../components/worker-portal/public-worker-nav.tsx"
  );
  const guestHtml = renderToStaticMarkup(
    createElement(PublicWorkerMenu, {
      worker: null,
      workerLoginEnabled: true,
      showWorkMenu: true,
    }),
  );
  assert.match(guestHtml, /href="\/login"[^>]*>Đăng nhập<\/a>/);
  assert.doesNotMatch(guestHtml, /worker-nav-menu-trigger/);
  assert.doesNotMatch(guestHtml, /portal-work-menu-trigger/);
  assert.doesNotMatch(guestHtml, /Công việc của tôi/);

  const signedInHtml = renderToStaticMarkup(
    createElement(PublicWorkerMenu, {
      worker: { displayName: "Nguyễn Thế Vũ" },
      workerLoginEnabled: true,
      attendanceEnabled: true,
      showWorkMenu: true,
    }),
  );
  assert.match(signedInHtml, /data-testid="worker-nav-menu-trigger"/);
  assert.match(signedInHtml, /data-testid="portal-work-menu-trigger"/);
  assert.match(signedInHtml, /Công việc của tôi/);
  assert.match(signedInHtml, /Nguyễn Thế Vũ/);

  const vendorHtml = renderToStaticMarkup(
    createElement(PublicWorkerMenu, {
      worker: null,
      partner: { displayName: "Công ty Vendor ABC", partnerKind: "VENDOR" },
      loginEnabled: true,
      showWorkMenu: true,
    }),
  );
  assert.match(vendorHtml, /data-testid="partner-nav-menu-trigger"/);
  assert.match(vendorHtml, /data-testid="portal-work-menu-trigger"/);
  assert.match(vendorHtml, /Công việc của tôi/);
  assert.match(vendorHtml, /Công ty Vendor ABC/);

  const ctvHtml = renderToStaticMarkup(
    createElement(PublicWorkerMenu, {
      worker: null,
      partner: { displayName: "CTV Minh", partnerKind: "COLLABORATOR" },
      loginEnabled: true,
      showWorkMenu: true,
    }),
  );
  assert.match(ctvHtml, /data-testid="partner-nav-menu-trigger"/);
  assert.match(ctvHtml, /data-testid="portal-work-menu-trigger"/);
  assert.match(ctvHtml, /Công việc của tôi/);
  assert.deepEqual(
    getPublicPortalWorkLinks({
      worker: null,
      partner: { displayName: "CTV Minh", partnerKind: "COLLABORATOR" },
      showWorkMenu: true,
    }).map((item) => ({ href: item.href, label: item.label })),
    [{ href: "/partner/finance", label: "Sổ công nợ" }],
  );

  const portalHeaderSrc = source("../../components/portal/portal-header.tsx");
  const spatialExplorerSrc = source("../../components/portal/spatial-explorer.tsx");
  const portalCssSrc = source("../../app/portal/portal.css");
  assert.match(portalHeaderSrc, /<PublicWorkerMenu[\s\S]*?showWorkMenu/);
  assert.match(spatialExplorerSrc, /<PublicWorkerMenu[\s\S]*?showWorkMenu/);
  assert.match(portalCssSrc, /\.worker-work-menu-wrap/);
  assert.match(portalCssSrc, /\.worker-work-menu-popover/);
});

test("handlePublicJobApply resolves signed-in worker profile on server and handles missing phone/expired session/CSRF", async () => {
  const rateLimiter = createQuickApplyRateLimiter({
    ipLimit: 10,
    ipSlugLimit: 10,
    slugPhoneLimit: 5,
  });
  const submissions = [];
  const makeWorkerReq = (body, origin = "https://job.hrpartner.vn") =>
    new Request("https://job.hrpartner.vn/api/public/jobs/job-a/apply", {
      method: "POST",
      headers: {
        host: "job.hrpartner.vn",
        origin,
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.55",
        "idempotency-key": body.idempotency_key ?? "idem_worker_apply_0001",
      },
      body: JSON.stringify(body),
    });

  // 1) Cross-origin rejected (403)
  const csrfRes = await handlePublicJobApply(
    makeWorkerReq({ use_worker_profile: true }, "https://evil.example"),
    "job-a",
    {
      rateLimiter,
      resolveWorkerContact: async () => ({ displayName: "Nguyễn Thế Vũ", phoneRaw: "0912345678" }),
      submit: async () => {
        throw new Error("should not submit");
      },
    },
  );
  assert.equal(csrfRes.status, 403);

  // 2) Expired / guest session rejected (401)
  const unauthRes = await handlePublicJobApply(
    makeWorkerReq({ use_worker_profile: true }),
    "job-a",
    {
      rateLimiter,
      resolveWorkerContact: async () => null,
      submit: async () => {
        throw new Error("should not submit");
      },
    },
  );
  assert.equal(unauthRes.status, 401);

  // 3) Profile WITH valid phone ignores client phone & uses server profile
  const okWithProfilePhone = await handlePublicJobApply(
    makeWorkerReq({
      use_worker_profile: true,
      applicant_phone: "0999888777",
      idempotency_key: "idem_worker_apply_0002",
    }),
    "job-a",
    {
      rateLimiter,
      resolveWorkerContact: async () => ({ displayName: "Nguyễn Thế Vũ", phoneRaw: "0912345678" }),
      submit: async (input) => {
        submissions.push(input);
        return {
          ok: true,
          data: {
            status: "ACCEPTED",
            application_id: "11111111-1111-4111-8111-111111111111",
            submitted_at: "2026-12-01T14:00:00.000Z",
            idempotent_replay: false,
          },
        };
      },
    },
  );
  assert.equal(okWithProfilePhone.status, 201);
  assert.deepEqual(submissions[0], {
    slug: "job-a",
    applicant_name: "Nguyễn Thế Vũ",
    applicant_phone: "0912345678",
    idempotency_key: "idem_worker_apply_0002",
  });

  // 4) Profile WITHOUT valid phone: requires supplemental applicant_phone (422 if omitted)
  const missingPhoneRes = await handlePublicJobApply(
    makeWorkerReq({
      use_worker_profile: true,
      idempotency_key: "idem_worker_apply_0003",
    }),
    "job-a",
    {
      rateLimiter,
      resolveWorkerContact: async () => ({ displayName: "Hà Xuân Giáp", phoneRaw: null }),
      submit: async () => {
        throw new Error("should not submit");
      },
    },
  );
  assert.equal(missingPhoneRes.status, 422);
  assert.equal((await missingPhoneRes.json()).field, "applicant_phone");

  // 5) Profile WITHOUT valid phone succeeds when user provides valid phone
  const okSupplementalPhone = await handlePublicJobApply(
    makeWorkerReq({
      use_worker_profile: true,
      applicant_phone: "+84 987.654.321",
      idempotency_key: "idem_worker_apply_0004",
    }),
    "job-a",
    {
      rateLimiter,
      resolveWorkerContact: async () => ({ displayName: "Hà Xuân Giáp", phoneRaw: null }),
      submit: async (input) => {
        submissions.push(input);
        return {
          ok: true,
          data: {
            status: "ACCEPTED",
            application_id: "22222222-2222-4222-8222-222222222222",
            submitted_at: "2026-12-01T14:01:00.000Z",
            idempotent_replay: false,
          },
        };
      },
    },
  );
  assert.equal(okSupplementalPhone.status, 201);
  assert.deepEqual(submissions[1], {
    slug: "job-a",
    applicant_name: "Hà Xuân Giáp",
    applicant_phone: "0987654321",
    idempotency_key: "idem_worker_apply_0004",
  });
});

test("QuickApplyModal renders confirmation for signed-in workers with phone, phone-only input when missing, and full form for guests", async () => {
  const { QuickApplyModal } = await import("../../components/portal/quick-apply-modal.tsx");
  const sampleJob = {
    brief_id: "11111111-1111-4111-8111-111111111111",
    public_slug: "cong-nhan-dien-tu-11111111-1111-4111-8111-111111111111",
    published_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    general: {
      customer_name: "Công Ty Heriz",
      job_description: "Lắp ráp linh kiện",
      labor_type_label: "Chính thức",
      shift_pattern: "TWO_SHIFTS",
      gender_requirement: "ANY",
      headcount: 10,
      salary_advance_available: false,
      income_min_vnd: 9000000,
      income_max_vnd: 13000000,
    },
    location: {
      province_name: "Phú Thọ",
      industrial_park_name: "KCN Bình Xuyên",
    },
    pay_details: { lines: [] },
    required_documents: [],
  };

  const guestHtml = renderToStaticMarkup(
    createElement(QuickApplyModal, { job: sampleJob, onClose: () => {}, workerApplicant: null }),
  );
  assert.match(guestHtml, /name="applicant_name"/);
  assert.match(guestHtml, /name="applicant_phone"/);

  const workerWithPhoneHtml = renderToStaticMarkup(
    createElement(QuickApplyModal, {
      job: sampleJob,
      onClose: () => {},
      workerApplicant: { displayName: "Nguyễn Thế Vũ", phoneMasked: "******6789", hasValidPhone: true },
    }),
  );
  assert.match(workerWithPhoneHtml, /Nguyễn Thế Vũ/);
  assert.match(workerWithPhoneHtml, /\*\*\*\*\*\*6789/);
  assert.doesNotMatch(workerWithPhoneHtml, /name="applicant_name"/);
  assert.doesNotMatch(workerWithPhoneHtml, /name="applicant_phone"/);
  assert.match(workerWithPhoneHtml, /Xác nhận gửi đơn/);

  const workerMissingPhoneHtml = renderToStaticMarkup(
    createElement(QuickApplyModal, {
      job: sampleJob,
      onClose: () => {},
      workerApplicant: { displayName: "Hà Xuân Giáp", phoneMasked: null, hasValidPhone: false },
    }),
  );
  assert.match(workerMissingPhoneHtml, /Hà Xuân Giáp/);
  assert.doesNotMatch(workerMissingPhoneHtml, /name="applicant_name"/);
  assert.match(workerMissingPhoneHtml, /name="applicant_phone"/);
});

test("spatial-explorer removes satellite map switcher and renders icon-only lighting toggle", () => {
  const explorerSrc = source("../../components/portal/spatial-explorer.tsx");
  const viecLamPageSrc = source("../../app/portal/viec-lam/page.tsx");
  assert.doesNotMatch(explorerSrc, /map-style-switcher|map-style-satellite-btn|map-style-street-btn/);
  assert.doesNotMatch(explorerSrc, /setMapStyle/);
  assert.match(explorerSrc, /id="lighting-toggle-btn"/);
  assert.doesNotMatch(explorerSrc, /isNight \? "Ban đêm" : "Ban ngày"/);
  assert.doesNotMatch(viecLamPageSrc, /satelliteUrlTemplate|World_Imagery/);
});

test("Portal Noel off-season defaults keep calibrated hat & snow settings while staying OFF with hidden toggle button", async () => {
  const { DEFAULT_PORTAL_NOEL_CONFIG, PORTAL_NOEL_SEASON_ACTIVE } = await import("./noel-config.ts");

  assert.equal(PORTAL_NOEL_SEASON_ACTIVE, false);
  assert.deepEqual(DEFAULT_PORTAL_NOEL_CONFIG, {
    enabled: false,
    hat: {
      left: 24.3,
      top: 2.0,
      width: 34,
      rotate: -31,
      flipX: false,
      sway: true,
    },
    snow: {
      density: 89,
      speed: 1.2,
      wind: 1.5,
    },
  });

  const { PortalNoelProvider } = await import(
    "../../components/portal/portal-noel-provider.tsx"
  );
  const {
    PortalNoelControlButton,
    PortalNoelFooterSnowOverlay,
    PortalNoelLogoBadge,
  } = await import("../../components/portal/portal-noel-decor.tsx");

  // Outside PortalNoelProvider (BI internal routes): renders zero Santa hat / toggle / footer snow
  const outsideHtml = renderToStaticMarkup(
    createElement(
      "div",
      null,
      createElement(PortalNoelLogoBadge, null, createElement("img", { src: "/brand/hrpartner-logo.png", alt: "HR Partner" })),
      createElement(PortalNoelControlButton),
      createElement(PortalNoelFooterSnowOverlay),
    ),
  );
  assert.doesNotMatch(outsideHtml, /portal-noel-santa-hat|noel-control-btn|portal-noel-footer-snow/);

  // Inside PortalNoelProvider while off-season: stays OFF (data-noel="off"), hides toggle button, Santa hat, snowfall canvas, and footer snow
  const portalHtml = renderToStaticMarkup(
    createElement(
      PortalNoelProvider,
      null,
      createElement(PortalNoelLogoBadge, null, createElement("img", { src: "/brand/hrpartner-logo.png", alt: "HR Partner" })),
      createElement(PortalNoelControlButton, { variant: "spatial" }),
      createElement(PortalNoelFooterSnowOverlay),
    ),
  );
  assert.match(portalHtml, /class="jobs-portal" data-noel="off"/);
  assert.match(portalHtml, /--noel-hat-left:24\.3%/);
  assert.match(portalHtml, /--noel-hat-top:2%/);
  assert.match(portalHtml, /--noel-hat-width:34%/);
  assert.match(portalHtml, /--noel-hat-rotate:-31deg/);
  assert.doesNotMatch(portalHtml, /id="portal-noel-snow-canvas"/);
  assert.doesNotMatch(portalHtml, /class="portal-noel-santa-hat"/);
  assert.doesNotMatch(portalHtml, /id="noel-control-btn"/);
  assert.doesNotMatch(portalHtml, /noel-trigger-btn/);
  assert.doesNotMatch(portalHtml, /class="portal-noel-footer-snow"/);
  assert.doesNotMatch(portalHtml, /noel-panel-popover|type="range"|role="dialog"|hrp-noel-toggle-btn|Tắt tuyết rơi/);

  // Scope invariants: strictly mounted in portal layout, NOT root BI layout
  const portalLayoutSrc = source("../../app/portal/layout.tsx");
  const rootLayoutSrc = source("../../app/layout.tsx");
  const explorerSrc = source("../../components/portal/spatial-explorer.tsx");
  const portalHeaderSrc = source("../../components/portal/portal-header.tsx");
  const cssSrc = source("../../app/portal/portal.css");

  assert.match(portalLayoutSrc, /<div data-ui-surface="public_jobs"[^>]*>[\s\S]*?<PortalNoelProvider>/);
  assert.match(portalLayoutSrc, /<PortalNoelProvider>/);
  assert.doesNotMatch(rootLayoutSrc, /PortalNoelProvider|portal-noel/);
  assert.match(explorerSrc, /<PortalNoelLogoBadge[\s\S]*?>[\s\S]*?<PortalBrandLogo/);
  assert.match(explorerSrc, /id="lighting-toggle-btn"[\s\S]*?<PortalNoelControlButton[\s\S]*?view-mode-switcher/);
  assert.match(explorerSrc, /<div className="bottom-carousel-shell">[\s\S]*?<PortalNoelFooterSnowOverlay \/>/);
  assert.match(portalHeaderSrc, /<PortalNoelLogoBadge[\s\S]*?>[\s\S]*?<PortalBrandLogo/);
  assert.match(portalHeaderSrc, /<PortalNoelControlButton variant="subpage"/);

  // Accumulated snow caps gated strictly on [data-noel="on"] so toggling Noel OFF hides hat + snow + snow caps together
  assert.match(cssSrc, /\.jobs-portal\[data-noel="on"\]\s+\.portal-floating-contact a::before/);
  assert.match(cssSrc, /\.jobs-portal\[data-noel="on"\]\s+\.portal-floating-contact a::after/);
  assert.match(cssSrc, /\.jobs-portal\[data-noel="on"\]\s+\.portal-floating-contact-phone::before/);
  assert.match(cssSrc, /\.jobs-portal\[data-noel="on"\]\s+\.portal-floating-contact-zalo::before/);
  assert.match(cssSrc, /\.jobs-portal\[data-noel="on"\]\s+\.portal-floating-contact-facebook::before/);
  assert.match(cssSrc, /\.jobs-portal\[data-noel="on"\]\s+\.spatial-compass::before/);
  assert.match(cssSrc, /\.jobs-portal\[data-noel="on"\]\s+\.portal-info-footer::before/);
  assert.match(cssSrc, /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.portal-noel-santa-hat\[data-sway="true"\]/);
});

test("portal.css applies high-contrast night mode overrides on drawer context header and portal-themed worker menus", () => {
  const cssSrc = source("../../app/portal/portal.css");

  // Bug 1: drawer-context-header night overrides
  const nightBlock = cssSrc.match(/\.spatial-shell\[data-lighting="night"\]\s*\{[\s\S]*?\}/)?.[0] ?? "";
  assert.match(nightBlock, /--hud-active-row:\s*rgba\(24,\s*37,\s*62,\s*0\.94\);/);
  assert.match(cssSrc, /\.drawer-context-header\s*\{[\s\S]*?background:\s*var\(--hud-active-row\);/);
  assert.match(
    cssSrc,
    /\.spatial-shell\[data-lighting="night"\]\s+\.context-back-btn,[\s\S]*?\.spatial-shell\[data-lighting="night"\]\s+\.context-count-pill,[\s\S]*?\.spatial-shell\[data-lighting="night"\]\s+\.gps-map-link\s*\{[\s\S]*?background:\s*rgba\(15,\s*23,\s*42,\s*0\.88\);[\s\S]*?border-color:\s*rgba\(148,\s*163,\s*184,\s*0\.36\);/,
  );
  assert.match(cssSrc, /\.spatial-shell\[data-lighting="night"\]\s+\.context-back-btn\s*\{\s*color:\s*#E2E8F0;\s*\}/);
  assert.match(
    cssSrc,
    /\.spatial-shell\[data-lighting="night"\]\s+\.context-count-pill,[\s\S]*?\.spatial-shell\[data-lighting="night"\]\s+\.gps-map-link\s*\{\s*color:\s*#93C5FD;\s*\}/,
  );
  assert.match(
    cssSrc,
    /\.spatial-shell\[data-lighting="night"\]\s+\.context-back-btn:hover,[\s\S]*?\.spatial-shell\[data-lighting="night"\]\s+\.gps-map-link:hover\s*\{[\s\S]*?background:\s*rgba\(56,\s*189,\s*248,\s*0\.22\);[\s\S]*?border-color:\s*rgba\(125,\s*211,\s*252,\s*0\.6\);[\s\S]*?color:\s*#F8FAFC;/,
  );
  assert.match(
    cssSrc,
    /\.spatial-shell\[data-lighting="night"\]\s+\.context-back-btn:focus-visible,[\s\S]*?\.spatial-shell\[data-lighting="night"\]\s+\.gps-map-link:focus-visible\s*\{[\s\S]*?outline:\s*2px solid #93C5FD;[\s\S]*?outline-offset:\s*2px;/,
  );

  // Bug 2: worker & work menus replace hardcoded #ffffff and support portal day/night + mobile bounds
  assert.doesNotMatch(
    cssSrc,
    /\.worker-(?:work-)?menu-popover[^{]*\{[^}]*background:\s*#ffffff;/i,
  );
  assert.match(
    cssSrc,
    /\.worker-menu-popover,\s*\.worker-work-menu-popover\s*\{[\s\S]*?background:\s*var\(--hud-surface-elevated\);[\s\S]*?z-index:\s*120;/,
  );
  assert.match(cssSrc, /\.jobs-portal\s+\.worker-menu-trigger/);
  assert.match(cssSrc, /\.spatial-shell\s+\.worker-work-menu-trigger/);
  assert.match(cssSrc, /\.jobs-portal\s+\.worker-menu-header/);
  assert.match(cssSrc, /\.jobs-portal\s+\.worker-menu-divider/);
  assert.match(cssSrc, /\.spatial-shell\[data-lighting="night"\]\s+\.worker-menu-trigger/);
  assert.match(cssSrc, /\.spatial-shell\[data-lighting="night"\]\s+\.worker-menu-popover/);
  assert.match(cssSrc, /\.spatial-shell\[data-lighting="night"\]\s+\.worker-menu-item\.worker-menu-logout\s*\{\s*color:\s*#FCA5A5;/);
  assert.match(cssSrc, /\.spatial-shell\[data-lighting="night"\]\s+\.worker-menu-error\s*\{\s*color:\s*#FECACA;/);
  assert.match(
    cssSrc,
    /@media \(max-width: 899px\)[\s\S]*?\.worker-menu-popover,\s*\.worker-work-menu-popover\s*\{[\s\S]*?right:\s*12px;[\s\S]*?left:\s*auto;[\s\S]*?max-width:\s*calc\(100vw - 24px\);[\s\S]*?background:\s*var\(--hud-surface-elevated\);[\s\S]*?z-index:\s*120;/,
  );
});

test("QuickApplySuccessPanel renders conditional Zalo HRPartner CTA only when NEXT_PUBLIC_ZALO_OA_ID is valid", async () => {
  const { QuickApplySuccessPanel, resolveQuickApplyZaloCtaUrl } = await import(
    "../../components/portal/quick-apply-modal.tsx"
  );

  // URL validator accepts trimmed digits/alphanumeric/._- and rejects unsafe/empty values
  assert.equal(resolveQuickApplyZaloCtaUrl("1234567890123456789"), "https://zalo.me/1234567890123456789");
  assert.equal(resolveQuickApplyZaloCtaUrl("  hrpartner.oa_1-vn  "), "https://zalo.me/hrpartner.oa_1-vn");
  for (const invalid of [undefined, "", "   ", "https://zalo.me/123", "oa/evil", "oa?x=1", "oa 123", "javascript:alert(1)"]) {
    assert.equal(resolveQuickApplyZaloCtaUrl(invalid), null, `expected null for ${String(invalid)}`);
  }

  const previousOaId = process.env.NEXT_PUBLIC_ZALO_OA_ID;
  try {
    delete process.env.NEXT_PUBLIC_ZALO_OA_ID;
    const withoutOaHtml = renderToStaticMarkup(
      createElement(QuickApplySuccessPanel, {
        jobSummaryLine: "Công Ty Heriz · KCN Bình Xuyên · Phú Thọ",
        onClose: () => {},
      }),
    );
    assert.match(withoutOaHtml, /Đã gửi đơn ứng tuyển/);
    assert.doesNotMatch(withoutOaHtml, /quick-apply-zalo-cta|https:\/\/zalo\.me|Nhận lịch phỏng vấn qua Zalo HRPartner/);

    process.env.NEXT_PUBLIC_ZALO_OA_ID = "   ";
    const blankOaHtml = renderToStaticMarkup(
      createElement(QuickApplySuccessPanel, {
        jobSummaryLine: "Công Ty Heriz · KCN Bình Xuyên · Phú Thọ",
        onClose: () => {},
      }),
    );
    assert.doesNotMatch(blankOaHtml, /quick-apply-zalo-cta|https:\/\/zalo\.me/);

    process.env.NEXT_PUBLIC_ZALO_OA_ID = " 314159265358979 ";
    const withOaHtml = renderToStaticMarkup(
      createElement(QuickApplySuccessPanel, {
        jobSummaryLine: "Công Ty Heriz · KCN Bình Xuyên · Phú Thọ",
        onClose: () => {},
      }),
    );
    assert.match(withOaHtml, /data-testid="quick-apply-zalo-cta"/);
    assert.match(withOaHtml, /href="https:\/\/zalo\.me\/314159265358979"/);
    assert.match(withOaHtml, /target="_blank"/);
    assert.match(withOaHtml, /rel="noopener noreferrer"/);
    assert.match(withOaHtml, /Nhận lịch phỏng vấn qua Zalo HRPartner/);

    // Malformed env value renders nothing extra
    process.env.NEXT_PUBLIC_ZALO_OA_ID = "../bad/path";
    const malformedOaHtml = renderToStaticMarkup(
      createElement(QuickApplySuccessPanel, {
        jobSummaryLine: "Công Ty Heriz · KCN Bình Xuyên · Phú Thọ",
        onClose: () => {},
      }),
    );
    assert.doesNotMatch(malformedOaHtml, /quick-apply-zalo-cta|https:\/\/zalo\.me/);
  } finally {
    if (previousOaId === undefined) {
      delete process.env.NEXT_PUBLIC_ZALO_OA_ID;
    } else {
      process.env.NEXT_PUBLIC_ZALO_OA_ID = previousOaId;
    }
  }
});

test("runWithNavSessionTimeout resolves fast tasks and aborts hung auth lookups cleanly", async () => {
  const {
    PUBLIC_PORTAL_NAV_SESSION_TIMEOUT_MS,
    runWithNavSessionTimeout,
  } = await import("./worker-nav-core.ts");

  assert.ok(
    PUBLIC_PORTAL_NAV_SESSION_TIMEOUT_MS >= 1_000 &&
      PUBLIC_PORTAL_NAV_SESSION_TIMEOUT_MS <= 10_000,
  );

  const fast = await runWithNavSessionTimeout(async (signal) => {
    assert.equal(signal.aborted, false);
    return { status: "ok" };
  }, 500);
  assert.deepEqual(fast, { timedOut: false, value: { status: "ok" } });

  let sawAbort = false;
  let capturedSignal = null;
  const hung = await runWithNavSessionTimeout((signal) => {
    capturedSignal = signal;
    return new Promise((_resolve, reject) => {
      signal.addEventListener(
        "abort",
        () => {
          sawAbort = true;
          reject(new Error("aborted by timeout"));
        },
        { once: true },
      );
    });
  }, 25);

  assert.equal(hung.timedOut, true);
  assert.equal(hung.value, null);
  assert.equal(sawAbort, true);
  assert.equal(capturedSignal?.aborted, true);
});

test("resolvePublicPortalNavFromActor isolates worker, partner, staff, and timed-out lookups", async () => {
  const { resolvePublicPortalNavFromActor } = await import("./worker-nav-core.ts");
  const { resolveWorkerPortalSession } = await import("../worker-portal/session-context.ts");

  const timedOutNav = await resolvePublicPortalNavFromActor({
    actorResult: null,
    workerLoginEnabled: true,
    partnerLoginEnabled: true,
    resolveWorkerSession: resolveWorkerPortalSession,
  });
  assert.deepEqual(timedOutNav, { worker: null, partner: null });

  const workerActorResult = {
    actor: {
      ok: true,
      actor: {
        auth_subject: "11111111-1111-4111-8111-111111111111",
        app_user_id: "22222222-2222-4222-8222-222222222222",
        display_name: "Nguyễn Văn A",
        enabled: true,
        worker_account: {
          worker_account_id: "33333333-3333-4333-8333-333333333333",
          cccd_masked: "0012***5678",
          cccd_last4: "5678",
          account_state: "ACTIVE",
          activated_at: "2026-01-01T00:00:00Z",
          must_change_password: false,
          verified_episode_count: 1,
        },
      },
    },
    response_headers: {},
  };
  const workerNav = await resolvePublicPortalNavFromActor({
    actorResult: workerActorResult,
    workerLoginEnabled: true,
    partnerLoginEnabled: true,
    resolveWorkerSession: resolveWorkerPortalSession,
  });
  assert.deepEqual(workerNav, {
    worker: { displayName: "Nguyễn Văn A" },
    partner: null,
  });

  const partnerActorResult = {
    actor: {
      ok: true,
      actor: {
        auth_subject: "44444444-4444-4444-8444-444444444444",
        app_user_id: "55555555-5555-4555-8555-555555555555",
        display_name: "Vendor Hanbo",
        enabled: true,
        partner_account: {
          partner_active: true,
          partner_kind: "VENDOR",
          account_state: "ACTIVE",
        },
      },
    },
    response_headers: {},
  };
  const partnerNav = await resolvePublicPortalNavFromActor({
    actorResult: partnerActorResult,
    workerLoginEnabled: true,
    partnerLoginEnabled: true,
    resolveWorkerSession: resolveWorkerPortalSession,
  });
  assert.deepEqual(partnerNav, {
    worker: null,
    partner: { displayName: "Vendor Hanbo", partnerKind: "VENDOR" },
  });

  const staffActorResult = {
    actor: {
      ok: true,
      actor: {
        auth_subject: "66666666-6666-4666-8666-666666666666",
        app_user_id: "77777777-7777-4777-8777-777777777777",
        display_name: "Admin HRP",
        enabled: true,
      },
    },
    response_headers: {},
  };
  const staffNav = await resolvePublicPortalNavFromActor({
    actorResult: staffActorResult,
    workerLoginEnabled: true,
    partnerLoginEnabled: true,
    resolveWorkerSession: resolveWorkerPortalSession,
  });
  assert.deepEqual(staffNav, { worker: null, partner: null });
});

test("public portal nav caching, AbortSignal plumbing, and mobile header scrollbar hiding invariants", () => {
  const workerNavSrc = source("./worker-nav.ts");
  const sessionSrc = source("../auth/direct-entry-session.ts");
  const headerSrc = source("../../components/portal/portal-header.tsx");

  assert.match(workerNavSrc, /import \{ cache \} from "react";/);
  assert.match(workerNavSrc, /const loadCachedPublicPortalActor = cache\(/);
  assert.match(workerNavSrc, /cookieWriteMode:\s*"read-only"/);
  assert.match(workerNavSrc, /runWithNavSessionTimeout/);

  assert.match(sessionSrc, /createAbortAwareFetch/);
  assert.match(sessionSrc, /runWithSupabaseAbortSignal/);
  assert.match(sessionSrc, /signal\?:\s*AbortSignal/);

  assert.match(headerSrc, /\[scrollbar-width:none\]/);
  assert.match(headerSrc, /\[&::-webkit-scrollbar\]:hidden/);
});

test("portalRoute and resolvePortalProxyDecision isolate public job media and project photo routes to public hosts", () => {
  const photoId = "11111111-2222-4333-8444-555555555555";
  const mediaPaths = [
    "/api/public/jobs/cong-nhan-san-xuat-11111111-2222-4333-8444-555555555555/media",
    `/api/public/project-photos/${photoId}`,
  ];

  for (const mediaPath of mediaPaths) {
    assert.equal(portalRoute(PUBLIC_JOB_HOST, mediaPath, undefined), "public", mediaPath);
    assert.equal(portalRoute("bi.hrpartner.vn", mediaPath, undefined), "deny", `bi ${mediaPath}`);

    for (const method of ["GET", "HEAD"]) {
      const publicDecision = resolvePortalProxyDecision({
        host: PUBLIC_JOB_HOST,
        path: mediaPath,
        method,
        preview: undefined,
      });
      assert.equal(publicDecision.kind, "next", `${method} ${mediaPath}`);

      const biDecision = resolvePortalProxyDecision({
        host: "bi.hrpartner.vn",
        path: mediaPath,
        method,
        preview: undefined,
      });
      assert.deepEqual(
        biDecision,
        { kind: "deny", status: 404, headers: { "Cache-Control": "no-store" } },
        `bi ${method} ${mediaPath}`,
      );
    }

    for (const method of ["POST", "PATCH", "DELETE"]) {
      assert.deepEqual(
        resolvePortalProxyDecision({
          host: PUBLIC_JOB_HOST,
          path: mediaPath,
          method,
          preview: undefined,
        }),
        { kind: "deny", status: 404, headers: { "Cache-Control": "no-store" } },
        `public ${method} ${mediaPath}`,
      );
    }
  }
});

test("JobDetailModal renders public project media gallery in quick and full modes, hides when empty, and guards Escape during lightbox", async () => {
  const { JobDetailModal, loadPublicJobProjectMedia } = await import(
    "../../components/portal/job-detail-modal.tsx"
  );
  const sampleJob = makePublicJobRecord();
  const albumId = "aaaaaaaa-1111-4111-8111-111111111111";
  const photoId = "bbbbbbbb-2222-4222-8222-222222222222";
  const photoUrl = `/api/public/project-photos/${photoId}`;

  const populatedMedia = {
    canonical_slug: sampleJob.public_slug,
    total_photo_count: 1,
    cover_photo_id: photoId,
    albums: [
      {
        album_id: albumId,
        title: "Nhà xưởng & KTX",
        description: "Hình ảnh thực tế",
        sort_order: 0,
        photo_count: 1,
        photos: [
          {
            photo_id: photoId,
            album_id: albumId,
            caption: "Dây chuyền lắp ráp",
            width: 1280,
            height: 960,
            is_cover: true,
            sort_order: 0,
            url: photoUrl,
          },
        ],
      },
    ],
  };

  for (const mode of ["quick", "full"]) {
    const withPhotosHtml = renderToStaticMarkup(
      createElement(JobDetailModal, {
        job: sampleJob,
        mode,
        onApply: () => {},
        initialMedia: populatedMedia,
      }),
    );
    assert.match(withPhotosHtml, /class="bi-detail-section"/);
    assert.match(withPhotosHtml, /data-testid="job-detail-media-section"/);
    assert.match(withPhotosHtml, /Hình ảnh thực tế nhà máy \/ dự án/);
    assert.match(withPhotosHtml, /Nhà xưởng &amp; KTX \(1\)/);
    assert.match(withPhotosHtml, new RegExp(`src="${photoUrl}"`));
    assert.doesNotMatch(withPhotosHtml, /Chỉ nội bộ/);

    const emptyMediaHtml = renderToStaticMarkup(
      createElement(JobDetailModal, {
        job: sampleJob,
        mode,
        onApply: () => {},
        initialMedia: {
          canonical_slug: sampleJob.public_slug,
          total_photo_count: 0,
          cover_photo_id: null,
          albums: [],
        },
      }),
    );
    assert.doesNotMatch(emptyMediaHtml, /job-detail-media-section|Hình ảnh thực tế nhà máy \/ dự án/);

    const nullMediaHtml = renderToStaticMarkup(
      createElement(JobDetailModal, {
        job: sampleJob,
        mode,
        onApply: () => {},
        initialMedia: null,
      }),
    );
    assert.doesNotMatch(nullMediaHtml, /job-detail-media-section|Hình ảnh thực tế nhà máy \/ dự án/);
  }

  // Client fetch helper uses /api/public/jobs/[slug]/media and fails open
  const requested = [];
  const fetched = await loadPublicJobProjectMedia({
    slug: sampleJob.public_slug,
    fetchImpl: async (url) => {
      requested.push(String(url));
      return new Response(
        JSON.stringify({ schema_version: 1, data: populatedMedia }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });
  assert.deepEqual(requested, [
    `/api/public/jobs/${encodeURIComponent(sampleJob.public_slug)}/media`,
  ]);
  assert.equal(fetched?.total_photo_count, 1);

  assert.equal(
    await loadPublicJobProjectMedia({
      slug: sampleJob.public_slug,
      fetchImpl: async () => new Response(JSON.stringify({ code: "NOT_FOUND" }), { status: 404 }),
    }),
    null,
  );
  assert.equal(
    await loadPublicJobProjectMedia({
      slug: sampleJob.public_slug,
      fetchImpl: async () => {
        throw new Error("network");
      },
    }),
    null,
  );

  // Source invariants: Escape guard when lightboxOpen, and SSR parallel fail-open wiring in [slug]/page.tsx
  const modalSrc = source("../../components/portal/job-detail-modal.tsx");
  assert.match(modalSrc, /if \(disableEscape \|\| lightboxOpen\) return;/);
  assert.match(modalSrc, /onLightboxOpenChange=\{[\s\S]*setLightboxSlugOpen/);

  const detailPageSrc = source("../../app/portal/viec-lam/[slug]/page.tsx");
  assert.match(detailPageSrc, /getPublicJobProjectMedia\(d\.canonical_slug\)\.catch\(\(\) => null\)/);
  assert.match(detailPageSrc, /initialMedia=\{initialMedia\}/);
});

test("portalRoute and resolvePortalProxyDecision isolate worker complaints/referrals on portal vs BI hosts", () => {
  const sampleCid = "11111111-1111-4111-8111-111111111111";
  const samplePid = "22222222-2222-4222-8222-222222222222";

  // Portal host allows worker pages & APIs ONLY when workerPortalEnabled=true
  for (const [p, method, expectedAction] of [
    ["/worker/complaints", "GET", "worker-read"],
    ["/worker/referrals", "GET", "worker-read"],
    ["/worker/salary-advances", "GET", "worker-read"],
    ["/api/worker/salary-advances", "GET", "worker-read"],
    [`/api/worker/salary-advances/${sampleCid}/evidence/2/preview`, "GET", "worker-read"],
    ["/api/worker/complaints", "GET", "worker-complaints"],
    ["/api/worker/complaints", "POST", "worker-complaints"],
    [`/api/worker/complaints/${sampleCid}`, "GET", "worker-read"],
    [`/api/worker/complaints/${sampleCid}/messages`, "POST", "worker-write"],
    [`/api/worker/complaints/${sampleCid}/appeal`, "POST", "worker-write"],
    [`/api/worker/complaints/${sampleCid}/photos/${samplePid}`, "GET", "worker-read"],
    ["/api/worker/referrals", "GET", "worker-referrals"],
    ["/api/worker/referrals", "POST", "worker-referrals"],
  ]) {
    assert.equal(portalRoute(PUBLIC_JOB_HOST, p, { workerPortalEnabled: true }), expectedAction);
    assert.equal(portalRoute(PUBLIC_JOB_HOST, p, { workerPortalEnabled: false }), "deny");
    assert.equal(
      resolvePortalProxyDecision({
        host: PUBLIC_JOB_HOST,
        path: p,
        method,
        preview: undefined,
        workerPortalEnabled: true,
      }).kind,
      "next",
    );
    // BI host MUST deny portal-only /worker/* & /api/worker/*
    assert.equal(portalRoute("bi.hrpartner.vn", p, { workerPortalEnabled: true }), "deny");
  }

  // Public portal host MUST deny internal BI /worker-complaints* & /worker-referrals* routes
  assert.equal(
    resolvePortalProxyDecision({
      host: PUBLIC_JOB_HOST,
      path: "/api/worker/salary-advances",
      method: "POST",
      preview: undefined,
      workerPortalEnabled: true,
    }).kind,
    "deny",
  );
  assert.equal(
    portalRoute(PUBLIC_JOB_HOST, `/api/worker/salary-advances/${sampleCid}/evidence/0/preview`, { workerPortalEnabled: true }),
    "deny",
  );
  assert.equal(
    portalRoute(PUBLIC_JOB_HOST, `/api/worker/salary-advances/${sampleCid}/evidence/10000000/preview`, { workerPortalEnabled: true }),
    "deny",
  );
  for (const internalPath of [
    "/worker-complaints",
    "/worker-referrals",
    "/api/worker-complaints/access",
    "/api/worker-complaints/analytics",
    "/api/worker-complaints",
    `/api/worker-complaints/${sampleCid}`,
    `/api/worker-complaints/${sampleCid}/messages`,
    `/api/worker-complaints/${sampleCid}/photos/${samplePid}`,
    "/api/worker-referrals",
  ]) {
    assert.equal(portalRoute(PUBLIC_JOB_HOST, internalPath, { workerPortalEnabled: true }), "deny");
    assert.equal(portalRoute("bi.hrpartner.vn", internalPath, { workerPortalEnabled: true }), "staff");
  }
});

test("parseQuickApplyBody & handlePublicJobApply forward valid ref_code, fail-open invalid ref_code, and preserve exact 4 keys", async () => {
  const valid = parseQuickApplyBody(
    { applicant_name: "Trần Bình", applicant_phone: "0912345678", ref_code: "  gt-abcd2345  " },
    "idem_ref_valid_00001",
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.value.ref_code, "GT-ABCD2345");

  const invalidRef = parseQuickApplyBody(
    { applicant_name: "Trần Bình", applicant_phone: "0912345678", ref_code: "not-a-valid-code!" },
    "idem_ref_invalid_001",
  );
  assert.equal(invalidRef.ok, true);
  assert.equal(invalidRef.value.ref_code, null);

  let submittedRefCode;
  const res = await handlePublicJobApply(
    new Request("https://hrpartner.vn/api/public/jobs/job-ref/apply", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.21",
        "idempotency-key": "idem_apply_ref_00001",
      },
      body: JSON.stringify({
        applicant_name: "Nguyễn Văn An",
        applicant_phone: "0912345678",
        ref_code: "gt-abcd2345",
      }),
    }),
    "job-ref",
    {
      submit: async (input) => {
        submittedRefCode = input.ref_code;
        return {
          ok: true,
          data: {
            status: "ACCEPTED",
            application_id: "11111111-1111-4111-8111-111111111111",
            submitted_at: "2026-12-16T05:00:00.000Z",
            idempotent_replay: false,
          },
        };
      },
      rateLimiter: createQuickApplyRateLimiter({ ipLimit: 10, ipSlugLimit: 10, slugPhoneLimit: 10 }),
    },
  );
  assert.equal(res.status, 201);
  assert.equal(submittedRefCode, "GT-ABCD2345");
  const json = await res.json();
  assert.equal(json.schema_version, 1);
  assert.deepEqual(Object.keys(json.data).sort(), [
    "application_id",
    "idempotent_replay",
    "status",
    "submitted_at",
  ]);
});

test("Public jobs [slug] route and JobDetailModal support opt-in contact phone display", async () => {
  const { GET } = await import("../../app/api/public/jobs/[slug]/route.ts");
  const badRes = await GET(new Request("https://hrpartner.vn/api/public/jobs/abc?include_contact=false"), {
    params: Promise.resolve({ slug: "abc" }),
  });
  assert.equal(badRes.status, 400);
  assert.deepEqual(await badRes.json(), { code: "INVALID_QUERY" });
  const extraRes = await GET(new Request("https://hrpartner.vn/api/public/jobs/abc?foo=1"), {
    params: Promise.resolve({ slug: "abc" }),
  });
  assert.equal(extraRes.status, 400);

  const { JobDetailModal } = await import("../../components/portal/job-detail-modal.tsx");
  const jobWithContact = {
    ...makePublicJobRecord(),
    contact_phone: "0912 345 678",
    contact_name: "Trần QLDA",
    contact_role: "PROJECT_MANAGER",
  };
  for (const mode of ["quick", "full"]) {
    const html = renderToStaticMarkup(
      createElement(JobDetailModal, {
        job: jobWithContact,
        mode,
        onApply: () => {},
        initialMedia: null,
      }),
    );
    assert.match(html, /href="tel:0912345678"/);
    assert.match(html, /QLDA · Trần QLDA/);
    assert.match(html, /Gọi 0912 345 678/);
  }
  const maskedHtml = renderToStaticMarkup(
    createElement(JobDetailModal, {
      job: { ...makePublicJobRecord(), contact_phone: "0912***678", contact_name: "Ẩn", contact_role: "CONTACT" },
      mode: "quick",
      onApply: () => {},
      initialMedia: null,
    }),
  );
  assert.match(maskedHtml, /0912\*\*\*678/);
  assert.doesNotMatch(maskedHtml, /href="tel:/);
  assert.doesNotMatch(maskedHtml, /modal-call-contact-btn/);
});

test("Portal privacy & data deletion routes, passive quick-apply consent notice, legal footers, and BI login isolation", async () => {
  // 1. Proxy / host routing for canonical legal routes & aliases
  for (const legalPath of [
    "/chinh-sach-bao-mat",
    "/chinh-sach-bao-mat/",
    "/xoa-du-lieu",
    "/xoa-du-lieu/",
    "/privacy",
    "/privacy/",
    "/account-deletion",
    "/account-deletion/",
  ]) {
    assert.equal(portalRoute("hrpartner.vn", legalPath), "rewrite");
    const getDecision = resolvePortalProxyDecision({
      host: "hrpartner.vn",
      path: legalPath,
      method: "GET",
      preview: undefined,
    });
    assert.equal(getDecision.kind, "rewrite");
    assert.equal(getDecision.rewritePathname, `/portal${legalPath}`);

    const headDecision = resolvePortalProxyDecision({
      host: "hrpartner.vn",
      path: legalPath,
      method: "HEAD",
      preview: undefined,
    });
    assert.equal(headDecision.kind, "rewrite");

    const postDecision = resolvePortalProxyDecision({
      host: "hrpartner.vn",
      path: legalPath,
      method: "POST",
      preview: undefined,
    });
    assert.equal(postDecision.kind, "deny");
    assert.equal(postDecision.status, 404);

    const legacyDecision = resolvePortalProxyDecision({
      host: "vieclammienbac.com.vn",
      path: legalPath,
      method: "GET",
      preview: undefined,
      redirectHosts: "vieclammienbac.com.vn",
    });
    assert.equal(legacyDecision.kind, "redirect");
    assert.equal(legacyDecision.status, 308);
    assert.equal(legacyDecision.location, `https://hrpartner.vn${legalPath}`);
  }

  // BI internal host still blocks /portal/*
  assert.equal(portalRoute("bi.hrpartner.vn", "/portal/chinh-sach-bao-mat"), "deny");
  assert.equal(portalRoute("bi.hrpartner.vn", "/portal/xoa-du-lieu"), "deny");

  // 2. QuickApplyModal uses frictionless passive consent notice (no blocking checkbox)
  const { QuickApplyModal } = await import("../../components/portal/quick-apply-modal.tsx");
  const modalHtml = renderToStaticMarkup(
    createElement(QuickApplyModal, {
      job: makePublicJobRecord(),
      onClose: () => {},
    }),
  );
  assert.match(modalHtml, /data-testid="quick-apply-privacy-notice"/);
  assert.match(modalHtml, /Bằng việc bấm/);
  assert.match(modalHtml, /href="\/chinh-sach-bao-mat"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
  assert.doesNotMatch(modalHtml, /type="checkbox"/);

  // 3. PortalInfoFooter exposes legal links
  const { PortalInfoFooter } = await import("../../components/portal/hrp-info-sections.tsx");
  const footerHtml = renderToStaticMarkup(createElement(PortalInfoFooter));
  assert.match(footerHtml, /href="\/chinh-sach-bao-mat"/);
  assert.match(footerHtml, /href="\/xoa-du-lieu"/);
  assert.match(footerHtml, /href="\/lien-he"/);

  // 4. ChristmasLoginShell renders legal links ONLY for portalKind="jobs", never for "bi"
  const loginShellSrc = source("../../components/auth/christmas-login-shell.tsx");
  assert.match(loginShellSrc, /\{isJobs \? \([\s\S]*?PORTAL_PRIVACY_PATH[\s\S]*?PORTAL_DATA_DELETION_PATH/);

  // 5. Legal pages contain both entities, Law 91/2025/QH15 & Decree 356/2025/NĐ-CP, English sections, and zero e-commerce terms
  const privacySrc = source("../../app/portal/chinh-sach-bao-mat/page.tsx");
  const deletionSrc = source("../../app/portal/xoa-du-lieu/page.tsx");
  const legalDataSrc = source("./legal-policy.ts");
  const combinedLegal = `${privacySrc}\n${deletionSrc}\n${legalDataSrc}`;
  assert.match(combinedLegal, /0901113506/);
  assert.match(combinedLegal, /2500754513/);
  assert.match(combinedLegal, /91\/2025\/QH15/);
  assert.match(combinedLegal, /356\/2025\/NĐ-CP/);
  assert.match(combinedLegal, /Privacy Policy Summary/);
  assert.match(combinedLegal, /User Data Deletion Instructions/);
  for (const forbiddenEcommerce of ["giỏ hàng", "vận chuyển", "đổi trả"]) {
    assert.equal(
      combinedLegal.toLowerCase().includes(forbiddenEcommerce),
      false,
      `legal pages must not include e-commerce wording: ${forbiddenEcommerce}`,
    );
  }
});

test("Worker App Notifications V2 host allowlist (hrpartner.vn & preview x-ai.click) and Quick Apply campaign_id", () => {
  const sampleCampaignUuid = "11111111-1111-4111-8111-111111111111";
  const sampleNotifUuid = "22222222-2222-4222-8222-222222222222";

  for (const host of [PUBLIC_JOB_HOST, "x-ai.click"]) {
    // PUT & DELETE /api/public/jobs/push-devices allowed; GET/POST denied
    for (const method of ["PUT", "DELETE"]) {
      const dec = resolvePortalProxyDecision({
        host,
        path: "/api/public/jobs/push-devices",
        method,
        preview: "x-ai.click",
      });
      assert.equal(dec.kind, "next", `${host} ${method} /api/public/jobs/push-devices`);
    }
    for (const method of ["GET", "POST"]) {
      const dec = resolvePortalProxyDecision({
        host,
        path: "/api/public/jobs/push-devices",
        method,
        preview: "x-ai.click",
      });
      assert.equal(dec.kind, "deny", `${host} ${method} /api/public/jobs/push-devices must deny`);
    }

    // GET & HEAD /api/public/jobs/notifications allowed; POST denied
    for (const method of ["GET", "HEAD"]) {
      const dec = resolvePortalProxyDecision({
        host,
        path: "/api/public/jobs/notifications",
        method,
        preview: "x-ai.click",
      });
      assert.equal(dec.kind, "next", `${host} ${method} /api/public/jobs/notifications`);
    }
    assert.equal(
      resolvePortalProxyDecision({
        host,
        path: "/api/public/jobs/notifications",
        method: "POST",
        preview: "x-ai.click",
      }).kind,
      "deny",
    );

    // POST /api/public/jobs/notifications/[campaignId]/track-open allowed; GET denied; non-UUID denied
    assert.equal(
      resolvePortalProxyDecision({
        host,
        path: `/api/public/jobs/notifications/${sampleCampaignUuid}/track-open`,
        method: "POST",
        preview: "x-ai.click",
      }).kind,
      "next",
    );
    assert.equal(
      resolvePortalProxyDecision({
        host,
        path: `/api/public/jobs/notifications/${sampleCampaignUuid}/track-open`,
        method: "GET",
        preview: "x-ai.click",
      }).kind,
      "deny",
    );
    assert.equal(
      resolvePortalProxyDecision({
        host,
        path: "/api/public/jobs/notifications/not-a-uuid/track-open",
        method: "POST",
        preview: "x-ai.click",
      }).kind,
      "deny",
    );

    // Worker notifications endpoints allowed ONLY when workerPortalEnabled === true
    for (const [method, p] of [
      ["GET", "/api/worker/notifications"],
      ["HEAD", "/api/worker/notifications"],
      ["POST", `/api/worker/notifications/${sampleNotifUuid}/read`],
      ["POST", "/api/worker/notifications/read-all"],
    ]) {
      assert.equal(
        resolvePortalProxyDecision({
          host,
          path: p,
          method,
          preview: "x-ai.click",
          workerPortalEnabled: true,
        }).kind,
        "next",
        `${host} ${method} ${p} (workerPortalEnabled=true)`,
      );
      assert.equal(
        resolvePortalProxyDecision({
          host,
          path: p,
          method,
          preview: "x-ai.click",
          workerPortalEnabled: false,
        }).kind,
        "deny",
        `${host} ${method} ${p} (workerPortalEnabled=false)`,
      );
    }

    // BI Admin CMS routes MUST be 404 denied on hrpartner.vn and x-ai.click
    for (const adminPath of [
      "/api/admin/worker-notifications",
      `/api/admin/worker-notifications/${sampleCampaignUuid}`,
      "/api/admin/worker-notifications/estimate",
      `/api/admin/worker-notifications/${sampleCampaignUuid}/publish`,
    ]) {
      const dec = resolvePortalProxyDecision({
        host,
        path: adminPath,
        method: "GET",
        preview: "x-ai.click",
        workerPortalEnabled: true,
      });
      assert.equal(dec.kind, "deny");
      assert.equal(dec.status, 404);
    }
  }

  // On bi.hrpartner.vn: admin CMS routes are staff, while public/worker routes are denied
  assert.equal(
    resolvePortalProxyDecision({
      host: "bi.hrpartner.vn",
      path: "/api/admin/worker-notifications",
      method: "GET",
      preview: "x-ai.click",
    }).kind,
    "staff",
  );
  for (const deniedOnBi of [
    "/api/public/jobs/push-devices",
    "/api/public/jobs/notifications",
    `/api/public/jobs/notifications/${sampleCampaignUuid}/track-open`,
    "/api/worker/notifications",
    `/api/worker/notifications/${sampleNotifUuid}/read`,
    "/api/worker/notifications/read-all",
  ]) {
    const dec = resolvePortalProxyDecision({
      host: "bi.hrpartner.vn",
      path: deniedOnBi,
      method: "GET",
      preview: "x-ai.click",
      workerPortalEnabled: true,
    });
    assert.equal(dec.kind, "deny", `bi.hrpartner.vn must deny ${deniedOnBi}`);
    assert.equal(dec.status, 404);
  }

  // Quick Apply accepts optional campaign_id UUID and ignores malformed campaign_id fail-open
  const withCampaign = parseQuickApplyBody({
    applicant_name: "Nguyễn Văn A",
    applicant_phone: "0912345678",
    idempotency_key: "apply-idem-campaign-0001",
    campaign_id: sampleCampaignUuid.toUpperCase(),
  });
  assert.equal(withCampaign.ok, true);
  assert.equal(withCampaign.value.campaign_id, sampleCampaignUuid);

  const badCampaign = parseQuickApplyBody({
    applicant_name: "Nguyễn Văn A",
    applicant_phone: "0912345678",
    idempotency_key: "apply-idem-campaign-0002",
    campaign_id: "not-a-uuid",
  });
  assert.equal(badCampaign.ok, true);
  assert.equal(badCampaign.value.campaign_id, null);
});

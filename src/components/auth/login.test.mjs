import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { normalizeWorkerLoginCccd } from "../../lib/worker-portal/ui-helpers.ts";
import { resolvePublicPortalUrl } from "../../lib/portal/host.ts";

function source(relative) {
  return readFileSync(new URL(relative, import.meta.url), "utf8");
}

const form = source("./login-form.tsx");
const gate = source("./login-gate.tsx");
const shell = source("./christmas-login-shell.tsx");
const skinCss = source("./christmas-2006.css");
const globalsCss = source("../../app/globals.css");
const control = source("../app-shell/user-session-control.tsx");
const page = source("../../app/login/page.tsx");
const publicWorkerLogin = source("../worker-portal/public-worker-login.tsx");

test("login form: native form, allowedModes toggle (BI HRP+Partner, Public NLD+Partner), single POST", () => {
  assert.match(form, /<form\b[^>]*\bmethod="post"[^>]*\bonSubmit=\{submit\}/);
  assert.match(form, /\/api\/auth\/login/);
  assert.match(form, /method: "POST"/);
  assert.equal((form.match(/fetch\(/g) ?? []).length, 1);
  assert.match(form, /resolveInitialLoginMode\(effectiveModes,\s*rawNext\)/);
  assert.match(form, /\{effectiveModes\.length > 1 && \(/);
  assert.match(form, /effectiveModes\.length === 2 \? "grid-cols-2" : "grid-cols-3"/);

  assert.match(form, /hrp:\s*"HRP"/);
  assert.match(form, /partner:\s*"Vendor\/CTV"/);
  assert.match(form, /worker:\s*"NLĐ"/);
  assert.match(form, /rawNext\.startsWith\("\/partner"\) && allowedModes\.includes\("partner"\)/);
  assert.match(form, /rawNext\.startsWith\("\/worker"\) && allowedModes\.includes\("worker"\)/);

  assert.match(form, /aria-pressed=\{loginMode === mode\}/);
  assert.match(form, /loginMode === "worker"\s*\?\s*"Tài khoản đăng nhập"/);
  assert.match(form, /loginMode === "partner"\s*\?\s*"Mã Vendor\/CTV"\s*:\s*"Mã đăng nhập hoặc Email"/);
  assert.match(form, /inputMode=\{loginMode === "worker" \? "numeric" : "text"\}/);
  assert.match(form, /placeholder=\{loginMode === "worker" \? "Nhập 12 số CCCD" : undefined\}/);
  assert.match(form, /login_mode: loginMode/);
  assert.match(form, /normalizeWorkerLoginCccd\(identifier\)/);
  assert.match(form, /identifier\.trim\(\)/);
  assert.match(form, /resolvePostLoginDestination/);
  assert.match(form, /type="text"/);
  assert.match(form, /type=\{showPassword \? "text" : "password"\}/);
  assert.match(form, /aria-pressed=\{showPassword\}/);
  assert.match(form, /aria-label=\{showPassword \? "Ẩn mật khẩu" : "Hiện mật khẩu"\}/);
  assert.match(form, /autoComplete="username"/);
  assert.match(form, /autoComplete="current-password"/);
  assert.match(form, /autoCorrect="off"/);
  assert.match(form, /spellCheck=\{false\}/);
  assert.doesNotMatch(form, /\/activate/);
});

test("login form NLĐ tab: leading 0 preserved, Đăng ký placeholder, disabled Quên mật khẩu placeholder", () => {
  assert.equal(normalizeWorkerLoginCccd("001204001234"), "001204001234");
  assert.equal(normalizeWorkerLoginCccd(" 0010 9500-0123 "), "001095000123");
  assert.match(form, /Quên mật khẩu\?/);
  assert.match(form, /<button[\s\S]*?disabled[\s\S]*?Quên mật khẩu\?/);
  assert.match(form, /loginMode === "worker"[\s\S]*?>\s*Đăng ký\s*<\/button>/);
});

test("login form: chan double submit, xoa password sau loi, khong luu tru/credential", () => {
  assert.match(form, /if \(busy\) return;/);
  assert.match(form, /disabled=\{busy\}/);
  assert.match(form, /aria-busy=\{busy\}/);
  assert.match(form, /setPassword\(""\)/);
  assert.doesNotMatch(form + gate + control + shell, /localStorage|sessionStorage/);
  assert.doesNotMatch(form + shell, /console\.(?:log|error|warn)\(/);
  assert.doesNotMatch(form + gate, /app_user_id|auth_subject|capabilit|scope_kind|self_recruiter/);
  assert.doesNotMatch(form + gate + shell + skinCss, /hrp12345/i);
});

test("login gate: session goi mot lan, safe redirect, khong auto-loop, khong link /activate", () => {
  assert.match(gate, /\/api\/auth\/session/);
  assert.equal((gate.match(/fetch\("\/api\/auth\/session"/g) ?? []).length, 1);
  assert.match(gate, /resolveSafeAuthDestination\(searchParams\.get\("next"\)\)/);
  assert.match(gate, /resolvePostLoginDestination/);
  assert.match(gate, /\/login\?next=\$\{encodeURIComponent\(safeAuthDestination\)\}/);
  assert.match(gate, /ACCOUNT_PENDING_ACTIVATION/);
  assert.doesNotMatch(gate, /href="\/activate"/);
  assert.match(gate, /router\.replace\(destination\)/);
  assert.match(gate, /res\.status === 401/);
  assert.match(gate, /res\.status === 403/);
  assert.match(gate, /setAttempt\(\(value\) => value \+ 1\)/);
  assert.doesNotMatch(gate, /setTimeout|setInterval/);
});

test("session control: logout 204 -> /login, khong gia vo thanh cong, 44px touch", () => {
  assert.match(control, /\/api\/auth\/logout/);
  assert.match(control, /res\.status === 204/);
  assert.match(control, /router\.replace\("\/login"\)/);
  assert.match(control, /Không thể đăng xuất lúc này/);
  assert.doesNotMatch(control, /app_user_id|capabilit|scope/);
  assert.match(control, /h-11/);
  assert.doesNotMatch(control, /localStorage|sessionStorage/);
});

test("login page la server page mong + Suspense + truyen allowedModes cho BI & Public host", () => {
  assert.match(page, /export async function generateMetadata/);
  assert.match(page, /Đăng nhập — HRPartner/);
  assert.match(page, /getPublicPortalBranding/);
  assert.match(page, /resolvePortalLoginDocumentTitle\(portalBranding\)/);
  assert.match(page, /<ChristmasLoginShell/);
  assert.match(page, /<Suspense/);
  assert.match(page, /<LoginGate/);
  assert.match(page, /isWorkerPortalEnabled\(process\.env\.WORKER_PORTAL_ENABLED\)/);
  assert.match(page, /process\.env\.DIRECT_ENTRY_API_ENABLED === "true"/);
  assert.match(page, /allowedModes=\{\["hrp", "partner"\]\}/);
  assert.match(page, /workerPortalEnabled=\{workerPortalEnabled\}/);
  assert.match(gate, /workerPortalEnabled = false/);
  assert.match(gate, /workerPortalEnabled=\{workerPortalEnabled\}/);
  assert.match(gate, /publicPortalHost = false/);
  assert.match(gate, /allowedModes=\{allowedModes\}/);
});

test("public jobs host login uses LoginGate inside shared ChristmasLoginShell with dual NLD/Partner modes and notFound guard", () => {
  assert.match(page, /if \(isPublicJobHost\([\s\S]+?if \(!workerPortalEnabled && !partnerPortalEnabled\) \{\s*notFound\(\);\s*\}[\s\S]+?return \(\s*<div data-ui-surface="public_jobs"[^>]*>\s*<PublicWorkerLogin/);
  assert.match(page, /<div data-ui-surface="public_jobs"[^>]*>[\s\S]*?<PublicWorkerLogin/);
  assert.match(page, /<div data-ui-surface="bi_login"[^>]*>[\s\S]*?<ChristmasLoginShell/);
  assert.match(publicWorkerLogin, /<ChristmasLoginShell/);
  assert.match(publicWorkerLogin, /portalKind="jobs"/);
  assert.match(publicWorkerLogin, /if \(!resolvedWorkerEnabled && !resolvedPartnerEnabled\) notFound\(\);/);
  assert.match(publicWorkerLogin, /<Suspense[\s\S]*?<LoginGate[\s\S]*?publicPortalHost/);
  assert.match(publicWorkerLogin, /resolvePublicPortalUrl\("\/",\s*\{\s*publicPortalHost:\s*true\s*\}\)/);
  assert.match(publicWorkerLogin, /backLabel="Về trang chủ"/);
  assert.match(publicWorkerLogin, /brandName=\{brandName\}/);
  assert.match(publicWorkerLogin, /logoSrc=\{logoSrc\}/);
  assert.match(publicWorkerLogin, /fallbackLogoSrc=\{DEFAULT_PORTAL_LOGO_SRC\}/);
});

test("Về trang chủ link renders outside <form>, visible on desktop and mobile, resolving Jobs '/' and BI canonical origin", () => {
  assert.match(page, /resolvePublicPortalUrl\("\/",\s*\{\s*publicPortalHost:\s*false\s*\}\)/);
  assert.match(page, /backHref=\{homeHref\}/);
  assert.match(page, /backLabel="Về trang chủ"/);

  // ChristmasLoginShell places xmas-back-wrap outside LoginGate/LoginForm ({children})
  const childrenIdx = shell.indexOf("{children}");
  const backWrapIdx = shell.indexOf('className="xmas-back-wrap"');
  assert.ok(childrenIdx > 0 && backWrapIdx > childrenIdx, "Về trang chủ must render outside form children");
  assert.match(shell, /backLabel = "Về trang chủ"/);
  assert.match(shell, /<a href=\{backHref\} className="xmas-back-link">/);
  assert.match(shell, /<Link href=\{backHref\} className="xmas-back-link">/);
  assert.doesNotMatch(form, /Về trang chủ/);

  // Mobile CSS must never hide xmas-back-wrap or xmas-back-link
  assert.doesNotMatch(skinCss, /\.xmas-back-(?:wrap|link)[^}]*display:\s*none/);

  // Canonical origin resolution for Prod (hrpartner.vn) and Green (x-ai.click)
  const prevCanonical = process.env.PUBLIC_JOBS_CANONICAL_HOST;
  try {
    delete process.env.PUBLIC_JOBS_CANONICAL_HOST;
    assert.equal(resolvePublicPortalUrl("/", { publicPortalHost: true }), "/");
    assert.equal(resolvePublicPortalUrl("/", { publicPortalHost: false }), "https://hrpartner.vn/");

    process.env.PUBLIC_JOBS_CANONICAL_HOST = "x-ai.click";
    assert.equal(resolvePublicPortalUrl("/", { publicPortalHost: true }), "/");
    assert.equal(resolvePublicPortalUrl("/", { publicPortalHost: false }), "https://x-ai.click/");
  } finally {
    if (prevCanonical === undefined) delete process.env.PUBLIC_JOBS_CANONICAL_HOST;
    else process.env.PUBLIC_JOBS_CANONICAL_HOST = prevCanonical;
  }
});

test("shared Christmas 2006 skin uses strictly scoped CSS, HRPartner brand text, and clean visual assets", () => {
  assert.match(shell, /portalKind === "jobs"/);
  assert.match(shell, /"HRPartner"/);
  assert.doesNotMatch(shell, /HR Partner/);
  assert.match(shell, /DEFAULT_PORTAL_BRAND_NAME/);
  assert.match(shell, /DEFAULT_PORTAL_LOGO_SRC/);
  assert.match(shell, /<PortalBrandLogo[\s\S]*?src=\{resolvedLogoSrc\}[\s\S]*?fallbackSrc=\{fallbackLogoSrc\}[\s\S]*?alt=\{resolvedBrandName\}/);
  assert.match(shell, /<BiBrandLogo/);
  assert.match(shell, /import "\.\/christmas-2006\.css"/);
  assert.doesNotMatch(globalsCss, /christmas-2006/);

  // Every rule outside @font-face / @keyframes / @media must stay scoped under .xmas-login-shell
  const strippedCss = skinCss
    .replace(/@font-face\s*\{[\s\S]*?\}/g, "")
    .replace(/@keyframes\s+[^{]+\{[\s\S]*?\}\s*\}/g, "");
  assert.doesNotMatch(strippedCss, /(^|\n)\s*(:root|html|body|\*|h1|button|input)\b/);
  assert.match(skinCss, /\.xmas-login-shell\b/);

  const assetDir = path.resolve(new URL("../../../public/skins/christmas-2006", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  for (const file of [
    "christmas-festive-garden-day-v1-2x.jpg",
    "christmas-red-snowflake-texture-v1.jpg",
    "window-frame-desktop.svg",
    "window-frame-mobile.svg",
    "input-postcard.svg",
    "input-sleigh-bell.svg",
    "cormorant-garamond-semibold.ttf",
    "cormorant-garamond-semibold-italic.ttf",
  ]) {
    const full = path.join(assetDir, file);
    assert.ok(existsSync(full), `Missing skin asset: ${file}`);
    if (file.endsWith(".svg")) {
      const svg = readFileSync(full, "utf8");
      assert.doesNotMatch(svg, /<script\b/i, `${file} must not contain inline script`);
    }
  }
});

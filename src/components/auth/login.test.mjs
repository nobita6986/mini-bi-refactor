import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function source(relative) {
  return readFileSync(new URL(relative, import.meta.url), "utf8");
}

const form = source("./login-form.tsx");
const gate = source("./login-gate.tsx");
const control = source("../app-shell/user-session-control.tsx");
const page = source("../../app/login/page.tsx");
const publicWorkerLogin = source("../worker-portal/public-worker-login.tsx");

test("login form: native form, allowedModes toggle (BI HRP+Partner, Public Worker+Partner), single POST", () => {
  assert.match(form, /<form\b[^>]*\bmethod="post"[^>]*\bonSubmit=\{submit\}/);
  assert.match(form, /\/api\/auth\/login/);
  assert.match(form, /method: "POST"/);
  assert.equal((form.match(/fetch\(/g) ?? []).length, 1);
  assert.match(form, /resolveInitialLoginMode\(effectiveModes,\s*rawNext\)/);
  assert.match(form, /\{effectiveModes\.length > 1 && \(/);
  assert.match(form, /effectiveModes\.length === 2 \? "grid-cols-2" : "grid-cols-3"/);

  assert.match(form, /hrp:\s*"HRP"/);
  assert.match(form, /partner:\s*"Vendor\/CTV"/);
  assert.match(form, /worker:\s*"Người lao động"/);
  assert.match(form, /rawNext\.startsWith\("\/partner"\) && allowedModes\.includes\("partner"\)/);
  assert.match(form, /rawNext\.startsWith\("\/worker"\) && allowedModes\.includes\("worker"\)/);

  assert.match(form, /aria-pressed=\{loginMode === mode\}/);
  assert.match(form, /loginMode === "worker"\s*\?\s*"Số CCCD"/);
  assert.match(form, /loginMode === "partner"\s*\?\s*"Mã Vendor\/CTV"\s*:\s*"Mã đăng nhập hoặc Email"/);
  assert.match(form, /inputMode=\{loginMode === "worker" \? "numeric" : "text"\}/);
  assert.match(form, /placeholder=\{loginMode === "worker" \? "Nhập 12 số CCCD" : undefined\}/);
  assert.match(form, /login_mode: loginMode/);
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

test("login form: chan double submit, xoa password sau loi, khong luu tru/credential", () => {
  assert.match(form, /if \(busy\) return;/);
  assert.match(form, /disabled=\{busy\}/);
  assert.match(form, /aria-busy=\{busy\}/);
  assert.match(form, /setPassword\(""\)/);
  assert.doesNotMatch(form + gate + control, /localStorage|sessionStorage/);
  assert.doesNotMatch(form, /console\.(?:log|error|warn)\(/);
  assert.doesNotMatch(form + gate, /app_user_id|auth_subject|capabilit|scope_kind|self_recruiter/);
});

test("login gate: session goi mot lan, safe redirect, khong auto-loop, khong link /activate", () => {
  assert.match(gate, /\/api\/auth\/session/);
  assert.equal((gate.match(/fetch\("\/api\/auth\/session"/g) ?? []).length, 1);
  assert.match(gate, /resolveSafeAuthDestination\(searchParams\.get\("next"\)\)/);
  assert.match(gate, /resolvePostLoginDestination/);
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
  assert.match(page, /export const metadata/);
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

test("public jobs host login uses LoginGate inside HR Partner card with dual Worker/Partner modes and notFound guard", () => {
  assert.match(page, /if \(isPublicJobHost\([\s\S]+?if \(!workerPortalEnabled && !partnerPortalEnabled\) \{\s*notFound\(\);\s*\}[\s\S]+?return \(\s*<PublicWorkerLogin/);
  assert.match(publicWorkerLogin, /HR Partner · Cổng Việc làm HRP/);
  assert.match(publicWorkerLogin, /if \(!resolvedWorkerEnabled && !resolvedPartnerEnabled\) notFound\(\);/);
  assert.match(publicWorkerLogin, /<Suspense[\s\S]*?<LoginGate[\s\S]*?publicPortalHost/);
  assert.match(publicWorkerLogin, /href="\/viec-lam"/);
});

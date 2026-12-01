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

test("login form: native form, 3 mode buttons (HRP default, Vendor/CTV, NLĐ gated), single POST", () => {
  assert.match(form, /<form\b[^>]*\bmethod="post"[^>]*\bonSubmit=\{submit\}/);
  assert.match(form, /\/api\/auth\/login/);
  assert.match(form, /method: "POST"/);
  assert.equal((form.match(/fetch\(/g) ?? []).length, 1);
  assert.match(form, /useState<LoginMode>\(workerOnly \? "worker" : "hrp"\)/);
  assert.match(form, /\{!workerOnly && <div\s+role="group"/);

  // Exact button order on top of the form: HRP -> Vendor/CTV -> NLĐ
  const hrpIdx = form.indexOf(">\n          HRP\n");
  const partnerIdx = form.indexOf(">\n          Vendor/CTV\n");
  const nldIdx = form.indexOf(">\n          NLĐ\n");
  assert.ok(hrpIdx > -1 && partnerIdx > hrpIdx && nldIdx > partnerIdx, "mode buttons must stay in order HRP -> Vendor/CTV -> NLĐ");

  assert.match(form, /aria-pressed=\{loginMode === "hrp"\}/);
  assert.match(form, /aria-pressed=\{loginMode === "partner"\}/);
  assert.match(form, /workerPortalEnabled \? loginMode === "worker" : undefined/);
  assert.match(form, /disabled=\{!workerPortalEnabled \|\| busy\}/);
  assert.match(form, /aria-disabled=\{!workerPortalEnabled \? "true" : undefined\}/);
  assert.match(form, /title=\{!workerPortalEnabled \? "Sắp ra mắt" : undefined\}/);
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

test("login page la server page mong + Suspense + truyen workerPortalEnabled", () => {
  assert.match(page, /export const metadata/);
  assert.match(page, /<Suspense/);
  assert.match(page, /<LoginGate/);
  assert.match(page, /isWorkerPortalEnabled\(process\.env\.WORKER_PORTAL_ENABLED\)/);
  assert.match(page, /workerPortalEnabled=\{workerPortalEnabled\}/);
  assert.match(gate, /workerPortalEnabled = false/);
  assert.match(gate, /workerPortalEnabled=\{workerPortalEnabled\}/);
});

test("the jobs host uses the worker-only form and lands on the worker profile", () => {
  assert.match(page, /if \(isPublicJobHost\([\s\S]+?return <PublicWorkerLogin \/>/);
  assert.match(publicWorkerLogin, /<LoginForm destination="\/worker\/profile" workerOnly \/>/);
});

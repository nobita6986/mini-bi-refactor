import assert from "node:assert/strict";
import test from "node:test";

import {
  isWorkerAttendanceEnabled,
  isWorkerPortalEnabled,
} from "./feature-flags.ts";
import {
  maskWorkerCccd,
  normalizeWorkerLoginCccd,
  sanitizeWorkerErrorMessage,
  sanitizeWorkerSensitiveText,
} from "./contract.ts";
import {
  fetchWorkerPortalHistory,
  fetchWorkerPortalProfile,
  fetchWorkerProvisionStatus,
  submitWorkerAccountProvision,
} from "./client.ts";
import { decideWorkerPortalPageAccess } from "./portal-access.ts";
import { WORKER_PORTAL_UAT_FIXTURES } from "./fixtures.ts";

test("feature flags: fail-closed unless strictly 'true' or '1'", () => {
  assert.equal(isWorkerPortalEnabled(undefined), false);
  assert.equal(isWorkerPortalEnabled(null), false);
  assert.equal(isWorkerPortalEnabled(""), false);
  assert.equal(isWorkerPortalEnabled("false"), false);
  assert.equal(isWorkerPortalEnabled("0"), false);
  assert.equal(isWorkerPortalEnabled("true"), true);
  assert.equal(isWorkerPortalEnabled("TRUE"), true);
  assert.equal(isWorkerPortalEnabled(" 1 "), true);

  assert.equal(isWorkerAttendanceEnabled(undefined), false);
  assert.equal(isWorkerAttendanceEnabled(null), false);
  assert.equal(isWorkerAttendanceEnabled("false"), false);
  assert.equal(isWorkerAttendanceEnabled("true"), true);
  assert.equal(isWorkerAttendanceEnabled("1"), true);
});

test("normalizeWorkerLoginCccd preserves leading zeroes and rejects invalid values", () => {
  assert.equal(normalizeWorkerLoginCccd("001204001234"), "001204001234");
  assert.equal(normalizeWorkerLoginCccd("  000000000001  "), "000000000001");
  assert.equal(normalizeWorkerLoginCccd("000000000000"), null);
  assert.equal(normalizeWorkerLoginCccd("12345678901"), null);
  assert.equal(normalizeWorkerLoginCccd("1234567890123"), null);
  assert.equal(normalizeWorkerLoginCccd("00120400123a"), null);
  assert.equal(normalizeWorkerLoginCccd(""), null);
});

test("maskWorkerCccd masks trailing 4 digits and fails closed under 4 digits", () => {
  assert.equal(maskWorkerCccd("001204000034"), "••••••••0034");
  assert.equal(maskWorkerCccd("••••••••1234"), "••••••••1234");
  assert.equal(maskWorkerCccd("123"), null);
  assert.equal(maskWorkerCccd(null), null);
  assert.equal(maskWorkerCccd(undefined), null);
});

test("sanitizeWorkerErrorMessage & sanitizeWorkerSensitiveText strip CCCD & credential keys", () => {
  const msg = sanitizeWorkerErrorMessage("ENTRY_VERSION_CONFLICT", 409);
  assert.match(msg, /tải lại/i);
  assert.equal(msg.includes("ENTRY_VERSION_CONFLICT"), false);

  const sanitized = sanitizeWorkerSensitiveText(
    "Error cccd=001234567890 default_password=Secret123! raw=0987654321",
  );
  assert.equal(sanitized.includes("001234567890"), false);
  assert.equal(sanitized.includes("0987654321"), false);
  assert.equal(sanitized.includes("Secret123!"), false);
  assert.equal(sanitized.includes("default_password"), false);
});

test("client helpers handle 200, 401, 403, 409, 404, and network errors cleanly", async () => {
  const f1 = WORKER_PORTAL_UAT_FIXTURES.scenario1ProvisionSuccess;
  const okGet = await fetchWorkerProvisionStatus(f1.entryId, async (url, init) => {
    assert.equal(init.method, "GET");
    assert.equal(init.cache, "no-store");
    assert.equal(init.credentials, "same-origin");
    assert.equal(
      url,
      `/api/direct-entry/entries/${encodeURIComponent(f1.entryId)}/worker-account`,
    );
    return Response.json(f1.statusBefore, { status: 200 });
  });
  assert.equal(okGet.ok, true);
  if (okGet.ok) {
    assert.equal(okGet.data.eligibility, "ELIGIBLE");
  }

  // POST strips unexpected default_password / raw_cccd if present in payload
  const okPost = await submitWorkerAccountProvision(
    f1.entryId,
    f1.request,
    async () =>
      Response.json(
        {
          ...f1.result,
          default_password: "SHOULD_BE_STRIPPED",
          raw_cccd: "001234567890",
        },
        { status: 200 },
      ),
  );
  assert.equal(okPost.ok, true);
  if (okPost.ok) {
    assert.equal("default_password" in okPost.data, false);
    assert.equal("raw_cccd" in okPost.data, false);
  }

  const stale = await submitWorkerAccountProvision(f1.entryId, f1.request, async () =>
    Response.json({ ok: false, code: "ENTRY_VERSION_CONFLICT" }, { status: 409 }),
  );
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.kind, "stale_profile");

  const expired = await fetchWorkerPortalProfile(async () =>
    Response.json({ ok: false, code: "AUTH_UNAUTHENTICATED" }, { status: 401 }),
  );
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.kind, "session_expired");

  const forbidden = await fetchWorkerPortalHistory(async () =>
    Response.json({ ok: false, code: "WORKER_FORBIDDEN" }, { status: 403 }),
  );
  assert.equal(forbidden.ok, false);
  if (!forbidden.ok) assert.equal(forbidden.kind, "forbidden");

  const disabled = await fetchWorkerPortalProfile(async () =>
    Response.json({ ok: false, code: "WORKER_PORTAL_DISABLED" }, { status: 404 }),
  );
  assert.equal(disabled.ok, false);
  if (!disabled.ok) assert.equal(disabled.kind, "disabled");

  const networkErr = await fetchWorkerPortalHistory(async () => {
    throw new Error("socket hang up");
  });
  assert.equal(networkErr.ok, false);
  if (!networkErr.ok) assert.equal(networkErr.kind, "network_error");
});

test("decideWorkerPortalPageAccess covers all 7 UAT access states", () => {
  assert.equal(
    decideWorkerPortalPageAccess({
      workerPortalEnabled: false,
      actor: WORKER_PORTAL_UAT_FIXTURES.scenario4FirstLoginPortal.firstLoginActor,
    }),
    "NOT_FOUND",
  );
  assert.equal(
    decideWorkerPortalPageAccess({
      workerPortalEnabled: true,
      actor: WORKER_PORTAL_UAT_FIXTURES.scenario4FirstLoginPortal.firstLoginActor,
      requireAttendanceWave2: true,
      workerAttendanceEnabled: false,
    }),
    "NOT_FOUND",
  );
  assert.equal(
    decideWorkerPortalPageAccess({
      workerPortalEnabled: true,
      actor: WORKER_PORTAL_UAT_FIXTURES.scenario6SessionExpired.unauthenticatedActor,
    }),
    "REDIRECT_LOGIN",
  );
  assert.equal(
    decideWorkerPortalPageAccess({
      workerPortalEnabled: true,
      actor: WORKER_PORTAL_UAT_FIXTURES.scenario3Forbidden.biEmployeeActor,
    }),
    "WORKER_FORBIDDEN",
  );
  assert.equal(
    decideWorkerPortalPageAccess({
      workerPortalEnabled: true,
      actor: {
        ok: true,
        actor: {
          enabled: true,
          worker_account: { account_state: "SUSPENDED", must_change_password: false },
        },
      },
    }),
    "ACCOUNT_UNAVAILABLE",
  );
  assert.equal(
    decideWorkerPortalPageAccess({
      workerPortalEnabled: true,
      actor: WORKER_PORTAL_UAT_FIXTURES.scenario4FirstLoginPortal.firstLoginActor,
    }),
    "ALLOW",
  );
  assert.equal(
    decideWorkerPortalPageAccess({
      workerPortalEnabled: true,
      actor: WORKER_PORTAL_UAT_FIXTURES.scenario7VoluntaryPasswordChange.activeActor,
      requireAttendanceWave2: true,
      workerAttendanceEnabled: true,
    }),
    "ALLOW",
  );
});

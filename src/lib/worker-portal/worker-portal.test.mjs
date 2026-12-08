import assert from "node:assert/strict";
import test from "node:test";

import {
  isWorkerAttendanceEnabled,
  isWorkerPortalEnabled,
} from "./feature-flags.ts";
import {
  describeReconciliationReason,
  maskWorkerCccdClient,
  normalizeWorkerLoginCccd,
  sanitizeWorkerErrorMessage,
  sanitizeWorkerSensitiveText,
} from "./ui-helpers.ts";
import {
  fetchWorkerPortalEpisodeDetail,
  fetchWorkerPortalEpisodes,
  fetchWorkerPortalProfile,
  fetchWorkerProfileAccountStatus,
  fetchWorkerProvisionStatus,
  submitAdminResetWorkerPassword,
  submitWorkerAccountProvision,
  submitWorkerProfileAccountProvision,
} from "./client.ts";
import { decideWorkerPortalPageAccess } from "./portal-access.ts";
import { WORKER_PORTAL_UI_FIXTURES } from "./fixtures.ts";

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
  assert.equal(normalizeWorkerLoginCccd(" 0010 9500-0123 "), "001095000123");
  assert.equal(normalizeWorkerLoginCccd("12345678901"), null);
  assert.equal(normalizeWorkerLoginCccd("1234567890123"), null);
  assert.equal(normalizeWorkerLoginCccd("00120400123a"), null);
  assert.equal(normalizeWorkerLoginCccd(""), null);
});

test("maskWorkerCccdClient masks trailing 4 digits and fails closed for malformed inputs", () => {
  assert.equal(maskWorkerCccdClient("001204000034"), "********0034");
  assert.equal(maskWorkerCccdClient("********1234"), "********1234");
  assert.equal(maskWorkerCccdClient("123"), "************");
  assert.equal(maskWorkerCccdClient(null), null);
  assert.equal(maskWorkerCccdClient(undefined), null);
});

test("sanitizeWorkerErrorMessage & sanitizeWorkerSensitiveText strip CCCD & credential keys", () => {
  const msg = sanitizeWorkerErrorMessage("WORKER_PROFILE_CHANGED", 409);
  assert.match(msg, /tải lại/i);
  assert.equal(msg.includes("WORKER_PROFILE_CHANGED"), false);

  const sanitized = sanitizeWorkerSensitiveText(
    "Error cccd=001234567890 default_password=Secret123! login=nld_0123456789abcdef0123456789abcdef",
  );
  assert.equal(sanitized.includes("001234567890"), false);
  assert.equal(sanitized.includes("Secret123!"), false);
  assert.equal(sanitized.includes("nld_0123456789abcdef0123456789abcdef"), false);
});

test("client helpers handle T1A response envelopes and all error classes cleanly", async () => {
  const statusFixture = WORKER_PORTAL_UI_FIXTURES.statusNotCreated;
  const okGet = await fetchWorkerProvisionStatus(
    statusFixture.entry_id,
    async (url, init) => {
      assert.equal(init.method, "GET");
      assert.equal(init.cache, "no-store");
      assert.equal(init.credentials, "same-origin");
      assert.equal(
        url,
        `/api/direct-entry/entries/${encodeURIComponent(statusFixture.entry_id)}/worker-account`,
      );
      return Response.json({ ok: true, status: statusFixture }, { status: 200 });
    },
  );
  assert.equal(okGet.ok, true);
  if (okGet.ok) {
    assert.equal(okGet.data.ui_state, "NOT_CREATED");
    assert.equal(okGet.data.cccd_valid, true);
  }

  const reqPayload = {
    expected_entry_version: 2,
    reason: null,
    idempotency_key: "ui-test-key-001",
  };
  const okPost = await submitWorkerAccountProvision(
    statusFixture.entry_id,
    reqPayload,
    async (url, init) => {
      assert.equal(
        url,
        `/api/direct-entry/entries/${encodeURIComponent(statusFixture.entry_id)}/worker-account/provision`,
      );
      const headers = new Headers(init.headers);
      assert.equal(headers.get("Idempotency-Key"), reqPayload.idempotency_key);
      return Response.json(
        {
          ok: true,
          provision: {
            ...WORKER_PORTAL_UI_FIXTURES.provisionSuccessNew,
            default_password: "SHOULD_BE_STRIPPED",
            raw_cccd: "001234567890",
          },
        },
        { status: 200 },
      );
    },
  );
  assert.equal(okPost.ok, true);
  if (okPost.ok) {
    assert.equal(okPost.data.mode, "PROVISION_AUTH");
    assert.equal("default_password" in okPost.data, false);
    assert.equal("raw_cccd" in okPost.data, false);
  }

  const stale = await submitWorkerAccountProvision(
    statusFixture.entry_id,
    reqPayload,
    async () =>
      Response.json(
        { ok: false, code: "WORKER_PROFILE_CHANGED", current_version: 5 },
        { status: 409 },
      ),
  );
  assert.equal(stale.ok, false);
  if (!stale.ok) {
    assert.equal(stale.kind, "stale_profile");
    if (stale.kind === "stale_profile") assert.equal(stale.current_version, 5);
  }

  const reconciled = await submitWorkerAccountProvision(
    statusFixture.entry_id,
    reqPayload,
    async () =>
      Response.json(
        {
          ok: false,
          code: "WORKER_RECONCILIATION_REQUIRED",
          reasons: ["CONFLICTING_DISPLAY_NAME"],
        },
        { status: 409 },
      ),
  );
  assert.equal(reconciled.ok, false);
  if (!reconciled.ok) {
    assert.equal(reconciled.kind, "reconciliation_required");
    if (reconciled.kind === "reconciliation_required") {
      assert.deepEqual(reconciled.reasons, ["CONFLICTING_DISPLAY_NAME"]);
    }
  }

  const alreadyProv = await submitWorkerAccountProvision(
    statusFixture.entry_id,
    reqPayload,
    async () =>
      Response.json(
        { ok: false, code: "WORKER_ACCOUNT_ALREADY_PROVISIONED" },
        { status: 409 },
      ),
  );
  assert.equal(alreadyProv.ok, false);
  if (!alreadyProv.ok) assert.equal(alreadyProv.kind, "already_provisioned");

  const expired = await fetchWorkerPortalProfile(async () =>
    Response.json({ ok: false, code: "UNAUTHENTICATED" }, { status: 401 }),
  );
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.kind, "session_expired");

  const forbidden = await fetchWorkerPortalEpisodes(undefined, async () =>
    Response.json({ ok: false, code: "WORKER_FORBIDDEN" }, { status: 403 }),
  );
  assert.equal(forbidden.ok, false);
  if (!forbidden.ok) assert.equal(forbidden.kind, "forbidden");

  const detailOk = await fetchWorkerPortalEpisodeDetail(
    WORKER_PORTAL_UI_FIXTURES.portalEpisodeDetail.entry_id,
    async (url) => {
      assert.match(url, /^\/api\/worker\/episodes\/[0-9a-f-]+$/);
      return Response.json(
        { ok: true, episode: WORKER_PORTAL_UI_FIXTURES.portalEpisodeDetail },
        { status: 200 },
      );
    },
  );
  assert.equal(detailOk.ok, true);

  const networkErr = await fetchWorkerPortalEpisodes(undefined, async () => {
    throw new Error("socket hang up");
  });
  assert.equal(networkErr.ok, false);
  if (!networkErr.ok) assert.equal(networkErr.kind, "network_error");
});

test("decideWorkerPortalPageAccess covers all Wave 1 & Wave 2 access states", () => {
  const activeWorker = {
    ok: true,
    actor: {
      enabled: true,
      worker_account: {
        account_state: "ACTIVE",
        must_change_password: true,
      },
    },
  };
  assert.equal(
    decideWorkerPortalPageAccess({ workerPortalEnabled: false, actor: activeWorker }),
    "NOT_FOUND",
  );
  assert.equal(
    decideWorkerPortalPageAccess({
      workerPortalEnabled: true,
      actor: activeWorker,
      requireAttendanceWave2: true,
      workerAttendanceEnabled: false,
    }),
    "NOT_FOUND",
  );
  assert.equal(
    decideWorkerPortalPageAccess({
      workerPortalEnabled: true,
      actor: { ok: false, reason: "UNAUTHENTICATED" },
    }),
    "REDIRECT_LOGIN",
  );
  assert.equal(
    decideWorkerPortalPageAccess({
      workerPortalEnabled: true,
      actor: { ok: true, actor: { enabled: true } },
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
          worker_account: { account_state: "LOCKED", must_change_password: false },
        },
      },
    }),
    "ACCOUNT_UNAVAILABLE",
  );
  assert.equal(
    decideWorkerPortalPageAccess({ workerPortalEnabled: true, actor: activeWorker }),
    "ALLOW",
  );
  assert.equal(
    decideWorkerPortalPageAccess({
      workerPortalEnabled: true,
      actor: activeWorker,
      requireAttendanceWave2: true,
      workerAttendanceEnabled: true,
    }),
    "ALLOW",
  );
});

test("submitAdminResetWorkerPassword handles success, replay, indeterminate 409, validation, 403 and 404", async () => {
  const accountId = "99000000-0000-4000-8000-000000000001";
  const body = {
    new_password: "new-password-1234",
    new_password_confirm: "new-password-1234",
    reason: null,
    idempotency_key: "reset-idem-001",
  };
  const dto = {
    worker_account_id: accountId,
    app_user_id: "88000000-0000-4000-8000-000000000001",
    cccd_masked: "********0034",
    cccd_last4: "0034",
    account_state: "ACTIVE",
    session_revoked_before: "2026-12-01T15:00:00Z",
    version: 3,
  };

  const ok = await submitAdminResetWorkerPassword(accountId, body, async (url, init) => {
    assert.equal(url, `/api/admin/worker-accounts/${accountId}/reset-password`);
    assert.equal(init.method, "POST");
    return Response.json({ ok: true, replayed: false, reset: dto }, { status: 200 });
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.data.replayed, false);
    assert.equal(ok.data.cccd_masked, "********0034");
  }

  const replayed = await submitAdminResetWorkerPassword(accountId, body, async () =>
    Response.json({ ok: true, replayed: true, reset: dto }, { status: 200 }),
  );
  assert.equal(replayed.ok, true);
  if (replayed.ok) assert.equal(replayed.data.replayed, true);

  const indeterminate = await submitAdminResetWorkerPassword(accountId, body, async () =>
    Response.json(
      { ok: false, code: "WORKER_PROVISION_INDETERMINATE", message: "pending reconciliation" },
      { status: 409 },
    ),
  );
  assert.equal(indeterminate.ok, false);
  if (!indeterminate.ok) assert.equal(indeterminate.kind, "indeterminate");

  const validation = await submitAdminResetWorkerPassword(accountId, body, async () =>
    Response.json({ ok: false, code: "WORKER_PASSWORD_INVALID", message: "mismatch" }, { status: 400 }),
  );
  assert.equal(validation.ok, false);
  if (!validation.ok) {
    assert.equal(validation.kind, "error");
    assert.equal(validation.code, "WORKER_PASSWORD_INVALID");
  }

  const forbidden = await submitAdminResetWorkerPassword(accountId, body, async () =>
    Response.json({ ok: false, code: "ADMIN_FORBIDDEN" }, { status: 403 }),
  );
  assert.equal(forbidden.ok, false);
  if (!forbidden.ok) assert.equal(forbidden.kind, "forbidden");

  const disabled = await submitAdminResetWorkerPassword(accountId, body, async () =>
    Response.json({ ok: false, code: "NOT_FOUND" }, { status: 404 }),
  );
  assert.equal(disabled.ok, false);
  if (!disabled.ok) assert.equal(disabled.kind, "disabled");
});

test("R3 root-profile client helpers, 0-episode portal projection, and reconciliation reason labels", async () => {
  const workerId = "10000000-0000-4000-8000-000000000901";

  for (const reasonCode of [
    "MISSING_CCCD",
    "INVALID_CCCD",
    "PROFILE_NOT_VERIFIED",
    "IDENTITY_REVIEW_HOLD_OPEN",
    "PROFILE_NOT_LINKED",
    "ACCOUNT_MAPPING_REVIEW_REQUIRED",
    "PROFILE_NOT_FOUND",
  ]) {
    const label = describeReconciliationReason(reasonCode);
    assert.notEqual(label, reasonCode);
    assert.ok(label.length > 5);
  }

  const profileStatusRes = await fetchWorkerProfileAccountStatus(workerId, async (url, init) => {
    assert.equal(init.method, "GET");
    assert.equal(url, `/api/direct-entry/worker-profiles/${encodeURIComponent(workerId)}/worker-account`);
    return Response.json(
      {
        ok: true,
        status: {
          worker_id: workerId,
          worker_code: "NLD-0003433",
          profile_version: 2,
          identity_status: "VERIFIED",
          display_name: "Nguyễn Văn Gốc",
          cccd_masked: "********0123",
          cccd_last4: "0123",
          cccd_valid: true,
          ui_state: "NOT_CREATED",
          can_provision: true,
          account_linked: false,
          reconciliation_reasons: [],
          eligible_episode_count: 0,
          verified_episode_count: 0,
          existing_account: null,
        },
      },
      { status: 200 },
    );
  });
  assert.equal(profileStatusRes.ok, true);
  if (profileStatusRes.ok) {
    assert.equal(profileStatusRes.data.worker_code, "NLD-0003433");
    assert.equal(profileStatusRes.data.eligible_episode_count, 0);
  }

  const reqPayload = {
    expected_profile_version: 2,
    reason: "Cấp từ hồ sơ gốc",
    idempotency_key: "root-ui-key-001",
  };
  const profileProvisionRes = await submitWorkerProfileAccountProvision(
    workerId,
    reqPayload,
    async (url, init) => {
      assert.equal(
        url,
        `/api/direct-entry/worker-profiles/${encodeURIComponent(workerId)}/worker-account/provision`,
      );
      const headers = new Headers(init.headers);
      assert.equal(headers.get("Idempotency-Key"), reqPayload.idempotency_key);
      assert.deepEqual(JSON.parse(String(init.body)), reqPayload);
      return Response.json(
        {
          ok: true,
          provision: {
            mode: "PROVISION_AUTH",
            worker_account_id: "20000000-0000-4000-8000-000000000902",
            worker_id: workerId,
            worker_code: "NLD-0003433",
            profile_version: 2,
            identity_status: "VERIFIED",
            app_user_id: "30000000-0000-4000-8000-000000000903",
            entry_id: null,
            link_id: null,
            cccd_masked: "********0123",
            cccd_last4: "0123",
            display_name: "Nguyễn Văn Gốc",
            account_state: "ACTIVE",
            must_change_password: false,
            activated_at: "2026-12-07T01:00:00.000Z",
            auto_links_created_count: 2,
            resumed: false,
            default_password: "STRIPPED",
          },
        },
        { status: 200 },
      );
    },
  );
  assert.equal(profileProvisionRes.ok, true);
  if (profileProvisionRes.ok) {
    assert.equal(profileProvisionRes.data.entry_id, null);
    assert.equal(profileProvisionRes.data.link_id, null);
    assert.equal(profileProvisionRes.data.auto_links_created_count, 2);
    assert.equal("default_password" in profileProvisionRes.data, false);
  }

  const zeroEpisodeProfile = await fetchWorkerPortalProfile(async () =>
    Response.json(
      {
        ok: true,
        profile: {
          worker_account_id: "20000000-0000-4000-8000-000000000902",
          worker_id: workerId,
          worker_code: "NLD-0003433",
          app_user_id: "30000000-0000-4000-8000-000000000903",
          display_name: "Nguyễn Văn Gốc",
          cccd_masked: "********0123",
          cccd_last4: "0123",
          account_state: "ACTIVE",
          activated_at: "2026-12-07T01:00:00.000Z",
          must_change_password: false,
          password_changed_at: null,
          verified_episode_count: 0,
          version: 1,
        },
      },
      { status: 200 },
    ),
  );
  assert.equal(zeroEpisodeProfile.ok, true);
  if (zeroEpisodeProfile.ok) {
    assert.equal(zeroEpisodeProfile.data.worker_id, workerId);
    assert.equal(zeroEpisodeProfile.data.worker_code, "NLD-0003433");
    assert.equal(zeroEpisodeProfile.data.verified_episode_count, 0);
  }

  const emptyEpisodes = await fetchWorkerPortalEpisodes(undefined, async () =>
    Response.json(
      {
        ok: true,
        worker_account_id: "20000000-0000-4000-8000-000000000902",
        page: 1,
        page_size: 25,
        total: 0,
        episodes: [],
      },
      { status: 200 },
    ),
  );
  assert.equal(emptyEpisodes.ok, true);
  if (emptyEpisodes.ok) {
    assert.equal(emptyEpisodes.data.total, 0);
    assert.deepEqual(emptyEpisodes.data.episodes, []);
  }
});

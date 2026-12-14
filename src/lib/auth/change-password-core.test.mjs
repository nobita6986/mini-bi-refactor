import assert from "node:assert/strict";
import test from "node:test";

import { createChangePasswordResponse } from "./change-password-core.ts";
import { resolveActor } from "./direct-entry-v2.ts";

const SESSION_USER = {
  id: "11111111-1111-1111-1111-111111111111",
  email: "vinhnt.td@hrpartner.vn",
};

const validPayload = () => ({
  currentPassword: "old-secret-pw",
  newPassword: "new-secret-pw",
  confirmPassword: "new-secret-pw",
});

const post = (payload) =>
  new Request("https://app.example/api/auth/change-password", {
    method: "POST",
    headers: {
      Origin: "https://app.example",
      Host: "app.example",
      "Content-Type": "application/json",
    },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
const proxiedPost = (payload, headers = {}) =>
  new Request("http://bi-app:3000/api/auth/change-password", {
    method: "POST",
    headers: {
      Origin: "https://app.example",
      Host: "app.example",
      "X-Forwarded-Proto": "https",
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(payload),
  });

function clientRecorder(overrides = {}) {
  const calls = {
    getUser: 0,
    signIn: 0,
    update: 0,
    updateArg: null,
    signInArg: null,
  };
  const defaultGetUser = async () => ({ data: { user: SESSION_USER }, error: null });
  const defaultSignIn = async (input) => {
    calls.signInArg = input;
    return { data: { user: SESSION_USER }, error: null };
  };
  const defaultUpdate = async (input) => {
    calls.updateArg = input;
    return { data: { user: SESSION_USER }, error: null };
  };
  const getUser = overrides.getUser ?? defaultGetUser;
  const signIn = overrides.signIn ?? defaultSignIn;
  const update = overrides.update ?? defaultUpdate;
  const client = {
    auth: {
      getUser: async () => {
        calls.getUser++;
        return getUser();
      },
      ...(overrides.getClaims ? { getClaims: overrides.getClaims } : {}),
      signInWithPassword: async (input) => {
        calls.signIn++;
        calls.signInArg = input;
        return signIn(input);
      },
      updateUser: async (input) => {
        calls.update++;
        calls.updateArg = input;
        return update(input);
      },
    },
  };
  return { client, calls };
}

test("change-password rejects cross-origin and any non-JSON / unbounded body before creating a client", async () => {
  let created = 0;
  const deps = {
    createClient: async () => { created++; return clientRecorder().client; },
    now: () => "2026-01-01T00:00:00.000Z",
  };
  const invalidRequests = [
    [new Request("https://app.example/api/auth/change-password", { method: "POST", headers: { Host: "app.example" }, body: JSON.stringify(validPayload()) }), 403],
    [new Request("https://app.example/api/auth/change-password", { method: "POST", headers: { Origin: "https://app.example", Host: "app.example" }, body: "x".repeat(4097) }), 400],
    [post({ ...validPayload(), email: "attacker@hrpartner.vn" }), 400],
    [post({ ...validPayload(), user_id: "11111111-1111-1111-1111-111111111111" }), 400],
    [post({ ...validPayload(), app_user_id: "11111111-1111-1111-1111-111111111111" }), 400],
    [post({ currentPassword: "old-secret-pw", newPassword: "new-secret-pw" }), 400],
    [post({ currentPassword: "old-secret-pw", newPassword: "new-secret-pw", confirmPassword: "different" }), 400],
    [post({ currentPassword: "old-secret-pw", newPassword: "short", confirmPassword: "short" }), 400],
    [post({ currentPassword: "same-secret-pw", newPassword: "same-secret-pw", confirmPassword: "same-secret-pw" }), 400],
    [post({ currentPassword: 12345, newPassword: "new-secret-pw", confirmPassword: "new-secret-pw" }), 400],
  ];
  for (const [request, expectedStatus] of invalidRequests) {
    const response = await createChangePasswordResponse(request, deps);
    assert.equal(response.status, expectedStatus);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff",
      "every JSON response must declare X-Content-Type-Options: nosniff");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer",
      "every JSON response must declare Referrer-Policy: no-referrer");
  }
  assert.equal(created, 0, "client must never be created for an invalid request");
});

test("change-password returns UNAUTHENTICATED when the active session is missing", async () => {
  const { client, calls } = clientRecorder({
    getUser: async () => ({ data: { user: null }, error: null }),
  });
  const response = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => client,
    now: () => "2026-01-01T00:00:00.000Z",
  });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.clone().json(), { ok: false, code: "AUTH_UNAUTHENTICATED" });
  assert.equal(calls.getUser, 1);
  assert.equal(calls.signIn, 0, "must not re-auth without a live session");
  assert.equal(calls.update, 0, "must not call updateUser without a live session");
});

test("change-password accepts a public HTTPS origin through the TLS-terminating proxy", async () => {
  const { client, calls } = clientRecorder();
  const response = await createChangePasswordResponse(proxiedPost(validPayload()), {
    createClient: async () => client,
    now: () => "2026-01-01T00:00:00.000Z",
  });
  assert.equal(response.status, 200);
  assert.equal(calls.getUser, 1);
  assert.equal(calls.signIn, 1);
  assert.equal(calls.update, 1);
});

test("change-password rejects current password mismatches with sanitized INVALID_CURRENT_PASSWORD code", async () => {
  const { client, calls } = clientRecorder({
    signIn: async () => ({
      data: { user: null },
      error: Object.assign(new Error("provider detail access-secret"), { status: 400 }),
    }),
  });
  const response = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => client,
    now: () => "2026-01-01T00:00:00.000Z",
  });
  assert.equal(response.status, 401);
  const sanitizedOutput = await response.clone().text();
  assert.equal(sanitizedOutput.includes("provider detail"), false);
  assert.equal(sanitizedOutput.includes("access-secret"), false);
  assert.equal(sanitizedOutput.includes("old-secret-pw"), false, "must never leak the current password");
  assert.equal(sanitizedOutput.includes("new-secret-pw"), false, "must never leak the new password");
  assert.equal(sanitizedOutput.includes("vinhnt.td"), false, "must never leak the HRP identifier");
  assert.deepEqual(await response.clone().json(), { ok: false, code: "AUTH_INVALID_CURRENT_PASSWORD" });
  assert.equal(calls.getUser, 1);
  assert.equal(calls.signIn, 1);
  assert.equal(calls.update, 0, "must not call updateUser when current password fails");
});

test("change-password rejects re-auth that returns a different auth_subject", async () => {
  const { client, calls } = clientRecorder({
    signIn: async () => ({
      data: { user: { id: "22222222-2222-2222-2222-222222222222", email: "vinhnt.td@hrpartner.vn" } },
      error: null,
    }),
  });
  const response = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => client,
    now: () => "2026-01-01T00:00:00.000Z",
  });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.clone().json(), { ok: false, code: "AUTH_INVALID_CURRENT_PASSWORD" });
  assert.equal(calls.update, 0);
});

test("change-password maps HR Partner IDs to the internal email and ignores client-supplied identifiers", async () => {
  const { client, calls } = clientRecorder({
    getUser: async () => ({
      data: { user: { id: SESSION_USER.id, email: "VinhNT.TD" } },
      error: null,
    }),
  });
  const response = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => client,
    now: () => "2026-01-01T00:00:00.000Z",
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls.signInArg, { email: "vinhnt.td@hrpartner.vn", password: "old-secret-pw" });
  assert.deepEqual(calls.updateArg, { password: "new-secret-pw" });
  assert.deepEqual(await response.clone().json(), { ok: true });
});

test("change-password succeeds on the live session and never echoes the new password", async () => {
  const { client, calls } = clientRecorder();
  const response = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => client,
    now: () => "2026-01-01T00:00:00.000Z",
  });
  assert.equal(response.status, 200);
  const body = await response.clone().text();
  assert.equal(body.includes("new-secret-pw"), false);
  assert.equal(body.includes("old-secret-pw"), false);
  assert.equal(body.includes("vinhnt.td"), false);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(calls.getUser, 1);
  assert.equal(calls.signIn, 1);
  assert.equal(calls.update, 1);
});

test("change-password returns PASSWORD_TOO_WEAK when Supabase rejects the update as too weak", async () => {
  const { client, calls } = clientRecorder({
    update: async () => ({
      data: { user: null },
      error: Object.assign(new Error("Password should be at least 8 characters"), { status: 422 }),
    }),
  });
  const response = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => client,
    now: () => "2026-01-01T00:00:00.000Z",
  });
  assert.equal(response.status, 422);
  const weakOutput = await response.clone().text();
  assert.equal(weakOutput.includes("characters"), false);
  assert.equal(weakOutput.includes("password"), false, "must not echo provider wording about the new password");
  assert.deepEqual(await response.clone().json(), { ok: false, code: "AUTH_PASSWORD_TOO_WEAK" });
  assert.equal(calls.update, 1);
});

test("change-password returns ACTOR_NOT_AVAILABLE when the session is bound to a disabled account", async () => {
  const { client, calls } = clientRecorder();
  const response = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => client,
    now: () => "2026-01-01T00:00:00.000Z",
    resolveActor: async () => ({ ok: false, reason: "ACTOR_DISABLED" }),
    repository: { loadByAuthSubject: async () => null },
  });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.clone().json(), { ok: false, code: "ACCOUNT_NOT_AVAILABLE" });
  assert.equal(calls.signIn, 0, "must not re-auth when the actor is disabled");
  assert.equal(calls.update, 0, "must not update the password when the actor is disabled");
});

test("change-password returns AUTH_UNAVAILABLE if the session has no email and cannot be re-authenticated", async () => {
  const { client } = clientRecorder({
    getUser: async () => ({ data: { user: { id: SESSION_USER.id, email: null } }, error: null }),
  });
  const response = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => client,
    now: () => "2026-01-01T00:00:00.000Z",
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.clone().json(), { ok: false, code: "AUTH_UNAVAILABLE" });
});

test("change-password: every response carries the auth no-store / nosniff / no-referrer headers", async () => {
  // 1) success path
  const success = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => clientRecorder().client,
    now: () => "2026-01-01T00:00:00.000Z",
  });
  assert.equal(success.status, 200);
  for (const [name, expected] of [
    ["cache-control", "private, no-store"],
    ["x-content-type-options", "nosniff"],
    ["referrer-policy", "no-referrer"],
  ]) {
    assert.equal(success.headers.get(name), expected, `success response missing ${name}=${expected}`);
  }

  // 2) 401 UNAUTHENTICATED (no live session)
  const { client: anon } = clientRecorder({
    getUser: async () => ({ data: { user: null }, error: null }),
  });
  const unauth = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => anon,
    now: () => "2026-01-01T00:00:00.000Z",
  });
  assert.equal(unauth.status, 401);
  for (const [name, expected] of [
    ["x-content-type-options", "nosniff"],
    ["referrer-policy", "no-referrer"],
  ]) {
    assert.equal(unauth.headers.get(name), expected, `401 response missing ${name}=${expected}`);
  }

  // 3) 403 ACCOUNT_NOT_AVAILABLE (actor disabled)
  const { client: disabled } = clientRecorder();
  const forbidden = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => disabled,
    now: () => "2026-01-01T00:00:00.000Z",
    resolveActor: async () => ({ ok: false, reason: "ACTOR_DISABLED" }),
    repository: { loadByAuthSubject: async () => null },
  });
  assert.equal(forbidden.status, 403);
  for (const [name, expected] of [
    ["x-content-type-options", "nosniff"],
    ["referrer-policy", "no-referrer"],
  ]) {
    assert.equal(forbidden.headers.get(name), expected, `403 response missing ${name}=${expected}`);
  }

  // 4) 422 AUTH_PASSWORD_TOO_WEAK
  const { client: weak } = clientRecorder({
    update: async () => ({
      data: { user: null },
      error: Object.assign(new Error("Password should be at least 8 characters"), { status: 422 }),
    }),
  });
  const tooWeak = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => weak,
    now: () => "2026-01-01T00:00:00.000Z",
  });
  assert.equal(tooWeak.status, 422);
  for (const [name, expected] of [
    ["x-content-type-options", "nosniff"],
    ["referrer-policy", "no-referrer"],
  ]) {
    assert.equal(tooWeak.headers.get(name), expected, `422 response missing ${name}=${expected}`);
  }

  // 5) 403 CSRF_REJECTED
  const csrf = await createChangePasswordResponse(
    new Request("https://app.example/api/auth/change-password", { method: "POST", headers: { Host: "app.example" }, body: JSON.stringify(validPayload()) }),
    {
      createClient: async () => { throw new Error("createClient must not be called for CSRF failure"); },
      now: () => "2026-01-01T00:00:00.000Z",
    },
  );
  assert.equal(csrf.status, 403);
  for (const [name, expected] of [
    ["x-content-type-options", "nosniff"],
    ["referrer-policy", "no-referrer"],
  ]) {
    assert.equal(csrf.headers.get(name), expected, `CSRF response missing ${name}=${expected}`);
  }
});

test("change-password supports hrp@123 currentPassword for partners and calls markPartnerPasswordChanged", async () => {
  const markedCalls = [];
  const { client, calls } = clientRecorder({
    getUser: async () => ({
      data: { user: { id: SESSION_USER.id, email: "vnd_01@hrpartner.vn" } },
      error: null,
    }),
  });
  const partnerActor = {
    auth_subject: SESSION_USER.id,
    app_user_id: "22222222-2222-4222-8222-222222222222",
    display_name: "Vendor 01",
    enabled: true,
    capabilities: [],
    scopes: [{ kind: "own", reference: "22222222-2222-4222-8222-222222222222", valid_from: "0001-01-01", valid_to: null }],
    self_recruiter_suggestion: null,
    partner_account: {
      partner_account_id: "33333333-3333-4333-8333-333333333333",
      partner_kind: "VENDOR",
      vendor_id: "VND_01",
      collaborator_id: null,
      partner_id: "VND_01",
      partner_display_name: "Vendor 01",
      partner_active: true,
      canonical_code: "vnd_01",
      username: "vnd_01",
      account_state: "ACTIVE_MUST_CHANGE_PASSWORD",
      activated_at: "2026-11-28T00:00:00.000Z",
      must_change_password: true,
      password_changed_at: null,
    },
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };
  const response = await createChangePasswordResponse(
    post({
      currentPassword: "hrp@123",
      newPassword: "StrongPartnerPassword1!",
      confirmPassword: "StrongPartnerPassword1!",
    }),
    {
      createClient: async () => client,
      now: () => "2026-11-28T01:00:00.000Z",
      resolveActor: async () => ({ ok: true, actor: partnerActor }),
      markPartnerPasswordChanged: async (input) => {
        markedCalls.push(input);
        return { ok: true };
      },
    },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.deepEqual(calls.signInArg, { email: "vnd_01@hrpartner.vn", password: "hrp@123" });
  assert.deepEqual(markedCalls, [
    { auth_subject: SESSION_USER.id, app_user_id: "22222222-2222-4222-8222-222222222222" },
  ]);

  // Fail closed with 503 if markPartnerPasswordChanged fails
  const failedMark = await createChangePasswordResponse(
    post({
      currentPassword: "hrp@123",
      newPassword: "StrongPartnerPassword1!",
      confirmPassword: "StrongPartnerPassword1!",
    }),
    {
      createClient: async () => client,
      now: () => "2026-11-28T01:00:00.000Z",
      resolveActor: async () => ({ ok: true, actor: partnerActor }),
      markPartnerPasswordChanged: async () => ({ ok: false }),
    },
  );
  assert.equal(failedMark.status, 503);
  assert.deepEqual(await failedMark.json(), { ok: false, code: "AUTH_UNAVAILABLE" });
});

test("change-password rejects hrp@123 as newPassword and maps ACTOR_PENDING_ACTIVATION to 403 ACCOUNT_PENDING_ACTIVATION", async () => {
  for (const forbidden of ["hrp@123", " HRP@123 ", "Hrp@123"]) {
    let created = 0;
    const res = await createChangePasswordResponse(
      post({
        currentPassword: "old-secret-pw",
        newPassword: forbidden,
        confirmPassword: forbidden,
      }),
      {
        createClient: async () => {
          created += 1;
          return clientRecorder().client;
        },
        now: () => "2026-11-28T01:00:00.000Z",
      },
    );
    assert.equal(res.status, 422, forbidden);
    assert.deepEqual(await res.json(), { ok: false, code: "AUTH_PASSWORD_TOO_WEAK" });
    assert.equal(created, 0, forbidden);
  }

  const { client, calls } = clientRecorder();
  const pendingRes = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => client,
    now: () => "2026-11-28T01:00:00.000Z",
    resolveActor: async () => ({ ok: false, reason: "ACTOR_PENDING_ACTIVATION" }),
    repository: { loadByAuthSubject: async () => null },
  });
  assert.equal(pendingRes.status, 403);
  assert.deepEqual(await pendingRes.json(), { ok: false, code: "ACCOUNT_PENDING_ACTIVATION" });
  assert.equal(calls.signIn, 0);
  assert.equal(calls.update, 0);
});

test("change-password verifies per-session session_id and rejects pre-activation sessions even after re-login", async () => {
  const partnerAuthSubject = "11111111-1111-4111-8111-111111111111";
  const oldSessionId = "44444444-4444-4444-8444-444444444444";
  const newSessionId = "55555555-5555-4555-8555-555555555555";
  const partnerRecord = {
    auth_subject: partnerAuthSubject,
    app_user_id: "22222222-2222-4222-8222-222222222222",
    display_name: "Vendor 01",
    enabled: true,
    capabilities: [],
    recruiter_links: [],
    teams: [],
    team_scope_grants: [],
    all_scope_grants: [],
    partner_account: {
      partner_account_id: "33333333-3333-4333-8333-333333333333",
      partner_kind: "VENDOR",
      vendor_id: "VND_01",
      collaborator_id: null,
      partner_id: "VND_01",
      partner_display_name: "Vendor 01",
      partner_active: true,
      canonical_code: "vnd_01",
      username: "vnd_01",
      account_state: "ACTIVE",
      activated_at: "2026-11-28T10:10:00.000Z",
      must_change_password: false,
      password_changed_at: "2026-11-28T10:10:00.000Z",
    },
  };
  const partnerRepo = {
    loadByAuthSubject: async () => partnerRecord,
    verifyPartnerSession: async (_auth, sid) =>
      sid === newSessionId ? { ok: true } : { ok: false, reason: "UNAUTHENTICATED" },
  };

  // Old pre-activation session_id is STILL rejected even when account last_sign_in_at is AFTER activation!
  const preActivation = clientRecorder({
    getUser: async () => ({
      data: {
        user: {
          id: partnerAuthSubject,
          email: "vnd_01@hrpartner.vn",
          last_sign_in_at: "2026-11-28T10:15:00.000Z",
        },
      },
      error: null,
    }),
    getClaims: async () => ({
      data: { claims: { sub: partnerAuthSubject, session_id: oldSessionId } },
      error: null,
    }),
  });
  const preRes = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => preActivation.client,
    now: () => "2026-11-28T10:20:00.000Z",
    resolveActor,
    repository: partnerRepo,
  });
  assert.equal(preRes.status, 401);
  assert.deepEqual(await preRes.json(), { ok: false, code: "AUTH_UNAUTHENTICATED" });
  assert.equal(preActivation.calls.signIn, 0);
  assert.equal(preActivation.calls.update, 0);

  // Missing session_id claims also fail closed
  const missingClaims = clientRecorder({
    getUser: async () => ({
      data: {
        user: {
          id: partnerAuthSubject,
          email: "vnd_01@hrpartner.vn",
          last_sign_in_at: "2026-11-28T10:15:00.000Z",
        },
      },
      error: null,
    }),
  });
  const missingClaimsRes = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => missingClaims.client,
    now: () => "2026-11-28T10:20:00.000Z",
    resolveActor,
    repository: partnerRepo,
  });
  assert.equal(missingClaimsRes.status, 401);
  assert.deepEqual(await missingClaimsRes.json(), { ok: false, code: "AUTH_UNAUTHENTICATED" });

  // New post-activation session_id succeeds
  const postActivation = clientRecorder({
    getUser: async () => ({
      data: {
        user: {
          id: partnerAuthSubject,
          email: "vnd_01@hrpartner.vn",
          last_sign_in_at: "2026-11-28T10:15:00.000Z",
        },
      },
      error: null,
    }),
    getClaims: async () => ({
      data: { claims: { sub: partnerAuthSubject, session_id: newSessionId } },
      error: null,
    }),
    signIn: async () => ({
      data: {
        user: {
          id: partnerAuthSubject,
          email: "vnd_01@hrpartner.vn",
        },
      },
      error: null,
    }),
  });
  const postRes = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => postActivation.client,
    now: () => "2026-11-28T10:20:00.000Z",
    resolveActor,
    repository: partnerRepo,
    markPartnerPasswordChanged: async () => ({ ok: true }),
  });
  assert.equal(postRes.status, 200);
  assert.equal(postActivation.calls.signIn, 1);
  assert.equal(postActivation.calls.update, 1);
});

test("change-password rejects initial worker/partner passwords and supports voluntary worker password change", async () => {
  for (const forbiddenPw of ["hrp12345", "  HRP12345  ", "hrp@123"]) {
    let created = 0;
    const res = await createChangePasswordResponse(
      post({
        currentPassword: "OldStrongPassword1!",
        newPassword: forbiddenPw,
        confirmPassword: forbiddenPw,
      }),
      {
        createClient: async () => {
          created += 1;
          return clientRecorder().client;
        },
        now: () => "2026-12-01T10:00:00.000Z",
      },
    );
    assert.equal(res.status, 422);
    assert.deepEqual(await res.json(), { ok: false, code: "AUTH_PASSWORD_TOO_WEAK" });
    assert.equal(created, 0);
  }

  const workerAuthSubject = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9";
  const workerAppUserId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb9";
  const workerAccountId = "cccccccc-cccc-4ccc-8ccc-ccccccccccc9";
  const sessionId = "dddddddd-dddd-4ddd-8ddd-ddddddddddd9";
  const workerEmail = "nld_0123456789abcdef0123456789abcdef@hrpartner.vn";

  const workerRepo = {
    loadByAuthSubject: async () => ({
      auth_subject: workerAuthSubject,
      app_user_id: workerAppUserId,
      display_name: "Nguyễn Văn NLĐ",
      enabled: true,
      capabilities: [],
      recruiter_links: [],
      teams: [],
      team_scope_grants: [],
      all_scope_grants: [],
      effective_grants: [],
      worker_account: {
        worker_account_id: workerAccountId,
        cccd_masked: "********1234",
        cccd_last4: "1234",
        account_state: "ACTIVE",
        activated_at: "2026-12-01T00:00:00Z",
        must_change_password: true,
        password_changed_at: null,
        verified_episode_count: 1,
      },
    }),
    verifyWorkerSession: async () => ({ ok: true }),
  };

  let markArgs = null;
  const workerClient = clientRecorder({
    getUser: async () => ({
      data: {
        user: {
          id: workerAuthSubject,
          email: workerEmail,
          last_sign_in_at: "2026-12-01T09:50:00.000Z",
        },
      },
      error: null,
    }),
    getClaims: async () => ({
      data: { claims: { sub: workerAuthSubject, session_id: sessionId } },
      error: null,
    }),
    signIn: async () => ({
      data: { user: { id: workerAuthSubject, email: workerEmail } },
      error: null,
    }),
    update: async () => ({
      data: { user: { id: workerAuthSubject, email: workerEmail } },
      error: null,
    }),
  });

  const okRes = await createChangePasswordResponse(
    post({
      currentPassword: "hrp12345",
      newPassword: "WorkerNewPassword!2026",
      confirmPassword: "WorkerNewPassword!2026",
    }),
    {
      createClient: async () => workerClient.client,
      now: () => "2026-12-01T10:00:00.000Z",
      resolveActor,
      repository: workerRepo,
      markWorkerPasswordChanged: async (input) => {
        markArgs = input;
        return { ok: true };
      },
    },
  );
  assert.equal(okRes.status, 200);
  assert.deepEqual(workerClient.calls.signInArg, { email: workerEmail, password: "hrp12345" });
  assert.deepEqual(workerClient.calls.updateArg, { password: "WorkerNewPassword!2026" });
  assert.deepEqual(markArgs, {
    auth_subject: workerAuthSubject,
    app_user_id: workerAppUserId,
  });

  // Fail closed 503 if markWorkerPasswordChanged hook fails
  const failMarkRes = await createChangePasswordResponse(
    post({
      currentPassword: "hrp12345",
      newPassword: "WorkerNewPassword!2026",
      confirmPassword: "WorkerNewPassword!2026",
    }),
    {
      createClient: async () => workerClient.client,
      now: () => "2026-12-01T10:00:00.000Z",
      resolveActor,
      repository: workerRepo,
      markWorkerPasswordChanged: async () => ({ ok: false }),
    },
  );
  assert.equal(failMarkRes.status, 503);
  assert.deepEqual(await failMarkRes.json(), { ok: false, code: "AUTH_UNAVAILABLE" });
});

test("change-password hostScope isolates public-jobs (worker+partner) vs bi (hrp only)", async () => {
  const hrpActor = {
    auth_subject: SESSION_USER.id,
    app_user_id: "22222222-2222-4222-8222-222222222222",
    display_name: "HRP User",
    enabled: true,
    capabilities: ["entry_create"],
    scopes: [{ kind: "own", reference: "22222222-2222-4222-8222-222222222222", valid_from: "0001-01-01", valid_to: null }],
    self_recruiter_suggestion: null,
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };
  const partnerActor = {
    ...hrpActor,
    capabilities: [],
    partner_account: {
      partner_account_id: "33333333-3333-4333-8333-333333333333",
      partner_kind: "VENDOR",
      vendor_id: "VND_01",
      collaborator_id: null,
      partner_id: "VND_01",
      partner_display_name: "Vendor 01",
      partner_active: true,
      canonical_code: "vnd_01",
      username: "vnd_01",
      account_state: "ACTIVE",
      activated_at: "2026-11-28T00:00:00.000Z",
      must_change_password: false,
      password_changed_at: null,
    },
  };
  const workerActor = {
    ...hrpActor,
    capabilities: [],
    worker_account: {
      worker_account_id: "44444444-4444-4444-8444-444444444444",
      cccd_masked: "********1234",
      cccd_last4: "1234",
      account_state: "ACTIVE",
      activated_at: "2026-12-01T00:00:00Z",
      must_change_password: false,
      password_changed_at: null,
      verified_episode_count: 1,
    },
  };

  // HRP on public-jobs -> 403 ACCOUNT_NOT_AVAILABLE before re-auth/update
  const { client: pubHrpClient, calls: pubHrpCalls } = clientRecorder();
  const pubHrpRes = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => pubHrpClient,
    now: () => "2026-12-01T10:00:00.000Z",
    hostScope: "public-jobs",
    resolveActor: async () => ({ ok: true, actor: hrpActor }),
  });
  assert.equal(pubHrpRes.status, 403);
  assert.deepEqual(await pubHrpRes.json(), { ok: false, code: "ACCOUNT_NOT_AVAILABLE" });
  assert.equal(pubHrpCalls.signIn, 0);
  assert.equal(pubHrpCalls.update, 0);

  // Worker on bi -> 403 ACCOUNT_NOT_AVAILABLE before re-auth/update
  const { client: biWorkerClient, calls: biWorkerCalls } = clientRecorder();
  const biWorkerRes = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => biWorkerClient,
    now: () => "2026-12-01T10:00:00.000Z",
    hostScope: "bi",
    resolveActor: async () => ({ ok: true, actor: workerActor }),
  });
  assert.equal(biWorkerRes.status, 403);
  assert.deepEqual(await biWorkerRes.json(), { ok: false, code: "ACCOUNT_NOT_AVAILABLE" });
  assert.equal(biWorkerCalls.signIn, 0);
  assert.equal(biWorkerCalls.update, 0);

  const collaboratorActor = {
    ...partnerActor,
    partner_account: {
      ...partnerActor.partner_account,
      partner_kind: "COLLABORATOR",
      vendor_id: null,
      collaborator_id: "CTV_01",
      partner_id: "CTV_01",
      partner_display_name: "CTV 01",
      canonical_code: "ctv_01",
      username: "ctv_01",
    },
  };

  // Partner (Vendor & CTV) on bi -> 403 ACCOUNT_NOT_AVAILABLE before re-auth/update/mark
  for (const [label, actor] of [
    ["vendor", partnerActor],
    ["collaborator", collaboratorActor],
  ]) {
    const { client: biPartnerClient, calls: biPartnerCalls } = clientRecorder();
    let markCalls = 0;
    const biPartnerRes = await createChangePasswordResponse(post(validPayload()), {
      createClient: async () => biPartnerClient,
      now: () => "2026-12-01T10:00:00.000Z",
      hostScope: "bi",
      resolveActor: async () => ({ ok: true, actor }),
      markPartnerPasswordChanged: async () => {
        markCalls += 1;
        return { ok: true };
      },
    });
    assert.equal(biPartnerRes.status, 403, label);
    assert.deepEqual(await biPartnerRes.json(), { ok: false, code: "ACCOUNT_NOT_AVAILABLE" });
    assert.equal(biPartnerCalls.signIn, 0, label);
    assert.equal(biPartnerCalls.update, 0, label);
    assert.equal(markCalls, 0, label);
  }

  // Partner (Vendor & CTV) succeeds on public-jobs
  for (const [label, actor] of [
    ["vendor", partnerActor],
    ["collaborator", collaboratorActor],
  ]) {
    const res = await createChangePasswordResponse(post(validPayload()), {
      createClient: async () => clientRecorder().client,
      now: () => "2026-12-01T10:00:00.000Z",
      hostScope: "public-jobs",
      resolveActor: async () => ({ ok: true, actor }),
      markPartnerPasswordChanged: async () => ({ ok: true }),
    });
    assert.equal(res.status, 200, label);
  }

  // Worker succeeds on public-jobs, HRP succeeds on bi
  assert.equal(
    (
      await createChangePasswordResponse(post(validPayload()), {
        createClient: async () => clientRecorder().client,
        now: () => "2026-12-01T10:00:00.000Z",
        hostScope: "public-jobs",
        resolveActor: async () => ({ ok: true, actor: workerActor }),
        markWorkerPasswordChanged: async () => ({ ok: true }),
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await createChangePasswordResponse(post(validPayload()), {
        createClient: async () => clientRecorder().client,
        now: () => "2026-12-01T10:00:00.000Z",
        hostScope: "bi",
        resolveActor: async () => ({ ok: true, actor: hrpActor }),
      })
    ).status,
    200,
  );
});

test("SEC-19: change-password revokes other active sessions via signOut({ scope: 'others' }) after updateUser succeeds", async () => {
  const signOutCalls = [];
  const { client } = clientRecorder();
  client.auth.signOut = async (opts) => {
    signOutCalls.push(opts);
    return { error: null };
  };

  const okRes = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => client,
    now: () => "2026-12-14T10:00:00.000Z",
  });
  assert.equal(okRes.status, 200);
  assert.deepEqual(signOutCalls, [{ scope: "others" }]);

  // Must NOT revoke sessions when updateUser fails
  const failedSignOutCalls = [];
  const { client: failClient } = clientRecorder({
    update: async () => ({ data: { user: null }, error: { status: 422 } }),
  });
  failClient.auth.signOut = async (opts) => {
    failedSignOutCalls.push(opts);
    return { error: null };
  };
  const failRes = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => failClient,
    now: () => "2026-12-14T10:00:00.000Z",
  });
  assert.equal(failRes.status, 422);
  assert.equal(failedSignOutCalls.length, 0);

  // Must remain 200 if signOut({ scope: 'others' }) rejects (best-effort)
  const { client: throwingSignOutClient } = clientRecorder();
  throwingSignOutClient.auth.signOut = async () => {
    throw new Error("network hiccup");
  };
  const bestEffortRes = await createChangePasswordResponse(post(validPayload()), {
    createClient: async () => throwingSignOutClient,
    now: () => "2026-12-14T10:00:00.000Z",
  });
  assert.equal(bestEffortRes.status, 200);
});

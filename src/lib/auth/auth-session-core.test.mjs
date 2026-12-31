import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  BI_PARTNER_LOGIN_MOVED_MESSAGE,
  createAuthLoginResponse,
  createAuthLogoutResponse,
  createAuthSessionResponse,
} from "./auth-session-core.ts";
import { resolveDirectEntrySession } from "./direct-entry-session-core.ts";
import { resolveActor } from "./direct-entry-v2.ts";
import {
  createDirectEntryActorRepository,
  markWorkerPasswordChanged,
} from "../direct-entry/actor-context-repository.ts";
// P3-W08A regression matrix: re-registered here so the suite runs as
// part of the canonical `pnpm test:server` path. The W08A test file
// imports this module's *production* code (`./auth-session-core.ts`)
// and never references this test module, so the import is one-way and
// introduces no cycle.
import "./p3-w08a-session-revocation-cache.test.mjs";

const actor = {
  auth_subject: "auth-subject-must-not-leak",
  app_user_id: "app-user-1",
  display_name: "Synthetic Account",
  enabled: true,
  capabilities: ["entry_create"],
  scopes: [{ kind: "own", reference: "app-user-1", valid_from: "0001-01-01", valid_to: null }],
  self_recruiter_suggestion: "recruiter-1",
  session: { provider: "supabase", verification: "getUser", authenticated_at: null },
};
const repository = { loadByAuthSubject: async () => null };
const validResolution = { ok: true, actor };
const baseDependencies = () => ({
  createClient: async () => { throw new Error("unexpected client creation"); },
  repository,
  resolveActor: async () => validResolution,
  now: () => "2026-01-01T00:00:00.000Z",
});
const request = (path, body) => new Request(`https://app.example${path}`, {
  method: "POST",
  headers: {
    Origin: "https://app.example",
    Host: "app.example",
    "Content-Type": "application/json",
  },
  body: JSON.stringify(body),
});
const reverseProxiedRequest = (path, body, headers = {}) => new Request(`http://bi-app:3000${path}`, {
  method: "POST",
  headers: {
    Origin: "https://app.example",
    Host: "app.example",
    "X-Forwarded-Proto": "https",
    "Sec-Fetch-Site": "same-origin",
    "Content-Type": "application/json",
    ...headers,
  },
  body: JSON.stringify(body),
});
const credentials = { email: " user@example.com ", password: "  keep exact  " };
const successClient = (overrides = {}) => ({
  auth: {
    signInWithPassword: async () => ({ data: { user: { id: "trusted-auth-subject" } }, error: null }),
    getUser: async () => ({ data: { user: { id: "trusted-auth-subject" } }, error: null }),
    signOut: async () => ({ error: null }),
    ...overrides,
  },
});

test("the public worker sign-in surface rejects staff and partner credentials before Auth", async () => {
  let clientCalls = 0;
  const dependencies = {
    ...baseDependencies(),
    workerOnly: true,
    workerPortalEnabled: true,
    createClient: async () => { clientCalls += 1; return successClient(); },
  };
  for (const payload of [credentials, { ...credentials, login_mode: "hrp" },
    { email: "partner-code", password: "example", login_mode: "partner" }]) {
    const result = await createAuthLoginResponse(request("/api/auth/login", payload), dependencies);
    assert.equal(result.status, 403);
    assert.equal((await result.json()).code, "AUTH_LOGIN_MODE_MISMATCH");
  }
  assert.equal(clientCalls, 0);
});

test("login validates origin and exact bounded credentials before creating a client", async () => {
  const invalidRequests = [
    [new Request("https://app.example/api/auth/login", { method: "POST", headers: { Host: "app.example" }, body: JSON.stringify(credentials) }), 403],
    [request("/api/auth/login", { ...credentials, role: "admin" }), 400],
    [request("/api/auth/login", { ...credentials, authority: { capabilities: ["*"] } }), 400],
    [request("/api/auth/login", { email: { nested: "user@example.com" }, password: "pw" }), 400],
    [request("/api/auth/login", { email: "user@.example.com", password: "pw" }), 400],
    [new Request("https://app.example/api/auth/login", {
      method: "POST",
      headers: { Origin: "https://app.example", Host: "app.example", "Content-Type": "application/json" },
      body: "x".repeat(4097),
    }), 400],
    [new Request("https://app.example/api/auth/login", {
      method: "POST",
      headers: { Origin: "http://app.example", Host: "app.example", "Content-Type": "application/json" },
      body: JSON.stringify(credentials),
    }), 403],
  ];
  for (const [req, expectedStatus] of invalidRequests) {
    let created = 0;
    const response = await createAuthLoginResponse(req, {
      ...baseDependencies(),
      createClient: async () => { created++; return successClient(); },
    });
    assert.equal(response.status, expectedStatus);
    assert.equal(created, 0);
  }
});

test("login and logout accept same-origin requests when TLS terminates at the reverse proxy", async () => {
  let loginCalls = 0;
  const login = await createAuthLoginResponse(
    reverseProxiedRequest("/api/auth/login", credentials),
    {
      ...baseDependencies(),
      createClient: async () => {
        loginCalls++;
        return successClient();
      },
    },
  );
  assert.equal(login.status, 200);
  assert.equal(loginCalls, 1);

  let logoutCalls = 0;
  const logout = await createAuthLogoutResponse(
    reverseProxiedRequest("/api/auth/logout", {}),
    {
      createClient: async () => {
        logoutCalls++;
        return successClient();
      },
    },
  );
  assert.equal(logout.status, 204);
  assert.equal(logoutCalls, 1);

  for (const headers of [
    { Origin: "https://attacker.example" },
    { "X-Forwarded-Proto": "http" },
    { "X-Forwarded-Proto": "https,http" },
    { "Sec-Fetch-Site": "cross-site" },
  ]) {
    let deniedCalls = 0;
    const denied = await createAuthLoginResponse(
      reverseProxiedRequest("/api/auth/login", credentials, headers),
      {
        ...baseDependencies(),
        createClient: async () => {
          deniedCalls++;
          return successClient();
        },
      },
    );
    assert.equal(denied.status, 403);
    assert.equal(deniedCalls, 0);
  }
});

test("login verifies returned auth id and returns only the minimal actor projection", async () => {
  let input;
  let resolveInput;
  const dependencies = {
    ...baseDependencies(),
    createClient: async () => successClient({
      signInWithPassword: async (value) => {
        input = value;
        return { data: { user: { id: "trusted-auth-subject" } }, error: null };
      },
    }),
    resolveActor: async (value) => { resolveInput = value; return validResolution; },
  };
  const response = await createAuthLoginResponse(request("/api/auth/login", credentials), dependencies);
  assert.equal(response.status, 200);
  assert.deepEqual(input, { email: "user@example.com", password: credentials.password });
  assert.equal(resolveInput.session.auth_subject, "trusted-auth-subject");
  assert.deepEqual(await response.json(), {
    ok: true,
    actor: {
      app_user_id: actor.app_user_id,
      display_name: "Synthetic Account",
      capabilities: actor.capabilities,
      scopes: actor.scopes,
      self_recruiter_suggestion: actor.self_recruiter_suggestion,
    },
  });
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});

test("login projects the actor repository's current team scopes", async () => {
  const authSubject = "11111111-1111-4111-8111-111111111111";
  const appUserId = "22222222-2222-4222-8222-222222222222";
  const teamId = "33333333-3333-4333-8333-333333333333";
  const response = await createAuthLoginResponse(request("/api/auth/login", credentials), {
    ...baseDependencies(),
    createClient: async () => successClient({
      signInWithPassword: async () => ({ data: { user: { id: authSubject } }, error: null }),
    }),
    repository: {
      async loadByAuthSubject() {
        return {
          auth_subject: authSubject,
          app_user_id: appUserId,
          display_name: "Synthetic Marker Account",
          enabled: true,
          capabilities: ["entry_team"],
          recruiter_links: [],
          teams: [{ team_id: teamId, code: "T01", display: "Synthetic team", active: true }],
          team_scope_grants: [
            { team_id: teamId, valid_from: "2026-01-01", valid_to: null },
          ],
          all_scope_grants: [],
        };
      },
    },
    resolveActor,
    now: () => "2026-10-19T00:00:00.000Z",
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.actor.app_user_id, appUserId);
  assert.deepEqual(body.actor.scopes.filter((scope) => scope.kind === "team"), [{
    kind: "team",
    reference: teamId,
    valid_from: "2026-01-01",
    valid_to: null,
  }]);
});

test("login accepts an HR Partner account ID and maps it to the internal @hrpartner.vn email", async () => {
  let input;
  const response = await createAuthLoginResponse(
    request("/api/auth/login", { email: " VinhNT.TD ", password: "temporary" }),
    {
      ...baseDependencies(),
      createClient: async () => successClient({
        signInWithPassword: async (value) => {
          input = value;
          return { data: { user: { id: "trusted-auth-subject" } }, error: null };
        },
      }),
    },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(input, { email: "vinhnt.td@hrpartner.vn", password: "temporary" });
});

test("login returns generic credentials failure and actor rejection signs out locally", async () => {
  const rejected = await createAuthLoginResponse(request("/api/auth/login", credentials), {
    ...baseDependencies(),
    createClient: async () => successClient({
      signInWithPassword: async () => ({ data: { user: null }, error: new Error("provider detail") }),
    }),
  });
  assert.equal(rejected.status, 401);
  assert.deepEqual(await rejected.json(), { ok: false, code: "AUTH_INVALID_CREDENTIALS" });

  let signOutOptions;
  let resolved = 0;
  const unavailable = await createAuthLoginResponse(request("/api/auth/login", credentials), {
    ...baseDependencies(),
    createClient: async () => successClient({
      signOut: async (options) => { signOutOptions = options; return { error: null }; },
    }),
    resolveActor: async () => { resolved++; return { ok: false, reason: "ACTOR_DISABLED" }; },
  });
  assert.equal(unavailable.status, 403);
  assert.equal(resolved, 1);
  assert.deepEqual(signOutOptions, { scope: "local" });
  assert.deepEqual(await unavailable.json(), { ok: false, code: "ACCOUNT_NOT_AVAILABLE" });
});

test("login never exposes credentials, tokens, provider errors, or auth subject", async () => {
  const secrets = ["user@example.com", credentials.password, "access-secret", "refresh-secret", "provider detail"];
  const response = await createAuthLoginResponse(request("/api/auth/login", credentials), {
    ...baseDependencies(),
    createClient: async () => successClient({
      signInWithPassword: async () => ({
        data: { user: null },
        error: Object.assign(new Error("provider detail access-secret refresh-secret"), { status: 400 }),
      }),
    }),
  });
  const output = await response.text();
  for (const secret of secrets) assert.equal(output.includes(secret), false);
  assert.equal(output.includes("auth-subject"), false);
  assert.equal(response.headers.get("cache-control"), "private, no-store");

  const unavailable = await createAuthLoginResponse(request("/api/auth/login", credentials), {
    ...baseDependencies(),
    createClient: async () => successClient({
      signInWithPassword: async () => ({
        data: { user: null },
        error: Object.assign(new Error("provider detail"), { status: 503 }),
      }),
    }),
  });
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { ok: false, code: "AUTH_UNAVAILABLE" });
});

test("logout is same-origin guarded, local, idempotent and no-store", async () => {
  let calls = 0;
  const dependencies = {
    createClient: async () => {
      calls++;
      return successClient({
        signOut: async (options) => {
          assert.deepEqual(options, { scope: "local" });
          return { error: null };
        },
      });
    },
  };
  const denied = await createAuthLogoutResponse(
    new Request("https://app.example/api/auth/logout", { method: "POST", headers: { Host: "app.example" } }),
    dependencies,
  );
  assert.equal(denied.status, 403);
  assert.equal(calls, 0);
  const response = await createAuthLogoutResponse(request("/api/auth/logout"), dependencies);
  assert.equal(response.status, 204);
  assert.equal(calls, 1);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const logoutCookies = response.headers.getSetCookie();
  for (const cookieName of [
    "bi_pref_layout",
    "bi_pref_color_mode",
    "bi_pref_theme",
    "bi_pref_scope",
  ]) {
    assert.ok(
      logoutCookies.some(
        (c) => c.startsWith(`${cookieName}=;`) && c.includes("Path=/") && c.includes("Max-Age=0"),
      ),
      `logout response must expire ${cookieName}`,
    );
  }
  const noSession = await createAuthLogoutResponse(request("/api/auth/logout"), {
    createClient: async () => successClient({
      signOut: async () => ({ error: null }),
    }),
  });
  assert.equal(noSession.status, 204);
});

test("session uses the trusted actor result and sanitizes unauthenticated/unavailable states", async () => {
  let getUserCalls = 0;
  const success = await createAuthSessionResponse(async () => {
    getUserCalls++;
    const user = await successClient().auth.getUser();
    assert.equal(user.data.user.id, "trusted-auth-subject");
    return { actor: validResolution };
  });
  assert.equal(getUserCalls, 1);
  assert.equal(success.status, 200);
  assert.equal(success.headers.get("cache-control"), "private, no-store");

  const unauthenticated = await createAuthSessionResponse(async () => ({
    actor: { ok: false, reason: "UNAUTHENTICATED" },
  }));
  assert.equal(unauthenticated.status, 401);
  const unavailable = await createAuthSessionResponse(async () => ({
    actor: { ok: false, reason: "ACTOR_MAPPING_MISSING" },
  }));
  assert.equal(unavailable.status, 403);
  assert.deepEqual(await unavailable.json(), { ok: false, code: "ACCOUNT_NOT_AVAILABLE" });
});

test("route handlers are dynamic Node server compositions and session reuses getUser bootstrap", () => {
  for (const routePath of [
    "../../app/api/auth/login/route.ts",
    "../../app/api/auth/logout/route.ts",
    "../../app/api/auth/session/route.ts",
  ]) {
    const source = readFileSync(new URL(routePath, import.meta.url), "utf8");
    assert.match(source, /export const runtime = "nodejs"/);
    assert.match(source, /export const dynamic = "force-dynamic"/);
    assert.doesNotMatch(source, /\bfetch\s*\(/);
    assert.doesNotMatch(source, /createServiceSupabaseClient/);
  }
  const sessionRoute = readFileSync(new URL("../../app/api/auth/session/route.ts", import.meta.url), "utf8");
  assert.match(sessionRoute, /getDirectEntryActor/);
  const sessionCore = readFileSync(new URL("./direct-entry-session-core.ts", import.meta.url), "utf8");
  assert.match(sessionCore, /client\.auth\.getUser\(\)/);
});

test("WP8C-2: auth session and login responses project paired effective_grants without leaking grant metadata and drop stale legacy mirrors or invalid scope pairings", async () => {
  const teamId = "33333333-3333-4333-8333-333333333333";
  const sourceIdA = "44444444-4444-4444-8444-444444444444";
  const sourceIdB = "55555555-5555-4555-8555-555555555555";
  const sourceIdC = "66666666-6666-4666-8666-666666666666";

  const canonicalActor = {
    ...actor,
    capabilities: [],
    scopes: [{ kind: "own", reference: actor.app_user_id, valid_from: "0001-01-01", valid_to: null }],
    effective_grants: [
      {
        capability: "entry_admin",
        scope_kind: "ALL",
        scope_id: null,
        source_type: "ROLE_BUNDLE",
        source_id: sourceIdA,
      },
      {
        capability: "document_upload",
        scope_kind: "ALL",
        scope_id: null,
        source_type: "DIRECT_GRANT",
        source_id: sourceIdB,
      },
      {
        capability: "team_manager_assign",
        scope_kind: "CONTEXT_TEAM",
        scope_id: teamId,
        source_type: "CONTEXTUAL_ASSIGNMENT",
        source_id: sourceIdC,
      },
    ],
  };

  const staleLegacyActor = {
    ...actor,
    capabilities: ["entry_admin"],
    scopes: [
      { kind: "own", reference: actor.app_user_id, valid_from: "0001-01-01", valid_to: null },
      { kind: "all", reference: "all", valid_from: "2020-01-01", valid_to: null },
    ],
    effective_grants: [],
  };

  const invalidPairingActor = {
    ...actor,
    capabilities: ["entry_admin", "team_manager_assign"],
    scopes: [
      { kind: "own", reference: actor.app_user_id, valid_from: "0001-01-01", valid_to: null },
      { kind: "all", reference: "all", valid_from: "2020-01-01", valid_to: null },
    ],
    effective_grants: [
      {
        capability: "entry_admin",
        scope_kind: "OWN",
        scope_id: null,
        source_type: "DIRECT_GRANT",
        source_id: null,
      },
      {
        capability: "team_manager_assign",
        scope_kind: "ALL",
        scope_id: null,
        source_type: "DIRECT_GRANT",
        source_id: null,
      },
    ],
  };

  const callBoth = async (targetActor) => {
    const sessionRes = await createAuthSessionResponse(async () => ({
      actor: { ok: true, actor: targetActor },
    }));
    const loginRes = await createAuthLoginResponse(request("/api/auth/login", credentials), {
      ...baseDependencies(),
      createClient: async () => successClient(),
      resolveActor: async () => ({ ok: true, actor: targetActor }),
    });
    return [sessionRes, loginRes];
  };

  // 1. Mirror-cleared canonical managed actor gets paired capabilities & derived scopes with zero grant metadata leak
  for (const res of await callBoth(canonicalActor)) {
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(Object.keys(body.actor).sort(), [
      "app_user_id",
      "capabilities",
      "display_name",
      "scopes",
      "self_recruiter_suggestion",
    ]);
    assert.deepEqual(body.actor.capabilities, [
      "entry_admin",
      "document_upload",
      "team_manager_assign",
    ]);
    assert.deepEqual(body.actor.scopes, [
      { kind: "own", reference: actor.app_user_id, valid_from: "0001-01-01", valid_to: null },
      { kind: "team", reference: teamId, valid_from: "0001-01-01", valid_to: null },
      { kind: "all", reference: "all", valid_from: "0001-01-01", valid_to: null },
    ]);
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes("effective_grants"), false);
    assert.equal(serialized.includes("source_type"), false);
    assert.equal(serialized.includes("source_id"), false);
    assert.equal(serialized.includes("ROLE_BUNDLE"), false);
    assert.equal(serialized.includes(sourceIdA), false);
    assert.equal(serialized.includes("auth_subject"), false);
  }

  // 2. Stale legacy actor with effective_grants: [] gets empty capabilities and own-only scope
  for (const res of await callBoth(staleLegacyActor)) {
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.actor.capabilities, []);
    assert.deepEqual(body.actor.scopes, [
      { kind: "own", reference: actor.app_user_id, valid_from: "0001-01-01", valid_to: null },
    ]);
  }

  // 3. Invalid scope pairings in effective_grants are dropped from capabilities and scopes
  for (const res of await callBoth(invalidPairingActor)) {
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.actor.capabilities, []);
    assert.deepEqual(body.actor.scopes, [
      { kind: "own", reference: actor.app_user_id, valid_from: "0001-01-01", valid_to: null },
    ]);
  }
});

test("WP10-5: createAuthSessionResponse preserves team/all scope query-date metadata (valid_from/valid_to) and keeps own at 0001-01-01/null", async () => {
  const authSubject = "11111111-1111-4111-8111-111111111111";
  const appUserId = "22222222-2222-4222-8222-222222222222";
  const teamId = "33333333-3333-4333-8333-333333333333";
  const queryDate = "2026-11-25";

  const resolution = await resolveActor({
    session: {
      auth_subject: authSubject,
      provider: "supabase",
      authenticated_at: null,
    },
    repository: {
      async loadByAuthSubject() {
        return {
          auth_subject: authSubject,
          app_user_id: appUserId,
          display_name: "WP10-5 Metadata Actor",
          enabled: true,
          capabilities: ["entry_admin", "entry_team"],
          recruiter_links: [],
          teams: [{ team_id: teamId, code: "T01", display: "Team 01", active: true }],
          team_scope_grants: [{ team_id: teamId, valid_from: queryDate, valid_to: null }],
          all_scope_grants: [{ valid_from: queryDate, valid_to: null }],
          effective_grants: [
            {
              capability: "entry_admin",
              scope_kind: "ALL",
              scope_id: null,
              source_type: "ROLE_BUNDLE",
              source_id: "44444444-4444-4444-8444-444444444444",
            },
            {
              capability: "entry_team",
              scope_kind: "CONTEXT_TEAM",
              scope_id: teamId,
              source_type: "ROLE_BUNDLE",
              source_id: "55555555-5555-4555-8555-555555555555",
            },
          ],
        };
      },
    },
    at: "2026-11-25T15:00:00.000Z",
  });

  assert.equal(resolution.ok, true);
  const response = await createAuthSessionResponse(async () => ({ actor: resolution }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.actor.scopes, [
    { kind: "own", reference: appUserId, valid_from: "0001-01-01", valid_to: null },
    { kind: "team", reference: teamId, valid_from: queryDate, valid_to: null },
    { kind: "all", reference: "all", valid_from: queryDate, valid_to: null },
  ]);
});

test("Partner accounts: PENDING_ACTIVATION returns ACCOUNT_PENDING_ACTIVATION & signs out; ACTIVE projects partner_account", async () => {
  const authSubject = "11111111-1111-4111-8111-111111111111";
  const appUserId = "22222222-2222-4222-8222-222222222222";
  const partnerAccountId = "33333333-3333-4333-8333-333333333333";

  const makePartnerRecord = (overrides = {}) => ({
    auth_subject: authSubject,
    app_user_id: appUserId,
    display_name: "Vendor Alpha",
    enabled: false,
    capabilities: [],
    recruiter_links: [],
    teams: [],
    team_scope_grants: [],
    all_scope_grants: [],
    allowed_worker_tabs: [],
    effective_grants: [],
    assigned_roles: [],
    partner_account: {
      partner_account_id: partnerAccountId,
      partner_kind: "VENDOR",
      vendor_id: "VND_ALPHA",
      collaborator_id: null,
      partner_id: "VND_ALPHA",
      partner_display_name: "Vendor Alpha",
      partner_active: true,
      canonical_code: "vnd_alpha",
      username: "vnd_alpha",
      account_state: "PENDING_ACTIVATION",
      activated_at: null,
      must_change_password: true,
      password_changed_at: null,
      ...overrides,
    },
  });

    // 1) PENDING_ACTIVATION with active parent -> signs out locally + 403 ACCOUNT_PENDING_ACTIVATION
  let signOutPending = null;
  const pendingRes = await createAuthLoginResponse(
    request("/api/auth/login", { email: "vnd_alpha", password: "hrp@123", login_mode: "partner" }),
    {
      ...baseDependencies(),
      createClient: async () =>
        successClient({
          signInWithPassword: async () => ({ data: { user: { id: authSubject } }, error: null }),
          signOut: async (opts) => {
            signOutPending = opts;
            return { error: null };
          },
        }),
      repository: { loadByAuthSubject: async () => makePartnerRecord() },
      resolveActor,
      now: () => "2026-11-28T10:00:00.000Z",
    },
  );
  assert.equal(pendingRes.status, 403);
  assert.deepEqual(signOutPending, { scope: "local" });
  assert.deepEqual(await pendingRes.json(), { ok: false, code: "ACCOUNT_PENDING_ACTIVATION" });

  // 2) PENDING_ACTIVATION with inactive parent -> generic 403 ACCOUNT_NOT_AVAILABLE
  let signOutInactive = null;
  const inactiveRes = await createAuthLoginResponse(
    request("/api/auth/login", { email: "vnd_alpha", password: "hrp@123", login_mode: "partner" }),
    {
      ...baseDependencies(),
      createClient: async () =>
        successClient({
          signInWithPassword: async () => ({ data: { user: { id: authSubject } }, error: null }),
          signOut: async (opts) => {
            signOutInactive = opts;
            return { error: null };
          },
        }),
      repository: { loadByAuthSubject: async () => makePartnerRecord({ partner_active: false }) },
      resolveActor,
      now: () => "2026-11-28T10:00:00.000Z",
    },
  );
  assert.equal(inactiveRes.status, 403);
  assert.deepEqual(signOutInactive, { scope: "local" });
  assert.deepEqual(await inactiveRes.json(), { ok: false, code: "ACCOUNT_NOT_AVAILABLE" });

  // 3) ACTIVE_MUST_CHANGE_PASSWORD -> 200 with minimal partner_account projection (no auth_subject/email/tokens)
  const postActivationSessionId = "44444444-4444-4444-8444-444444444444";
  const preActivationSessionId = "55555555-5555-4555-8555-555555555555";
  const activeRecord = {
    ...makePartnerRecord({
      account_state: "ACTIVE_MUST_CHANGE_PASSWORD",
      activated_at: "2026-11-28T09:00:00.000Z",
      must_change_password: true,
    }),
    enabled: true,
  };
  const partnerRepoWithSessions = (record, validSessions = new Set([postActivationSessionId])) => ({
    loadByAuthSubject: async () => record,
    verifyPartnerSession: async (_sub, sid) =>
      validSessions.has(sid) ? { ok: true } : { ok: false, reason: "UNAUTHENTICATED" },
  });
  const activeLogin = await createAuthLoginResponse(
    request("/api/auth/login", { email: "vnd_alpha", password: "hrp@123", login_mode: "partner" }),
    {
      ...baseDependencies(),
      createClient: async () =>
        successClient({
          signInWithPassword: async () => ({
            data: { user: { id: authSubject }, session: { access_token: "jwt-active" } },
            error: null,
          }),
          getClaims: async (jwt) => {
            assert.equal(jwt, "jwt-active");
            return {
              data: { claims: { sub: authSubject, session_id: postActivationSessionId } },
              error: null,
            };
          },
        }),
      repository: partnerRepoWithSessions(activeRecord),
      resolveActor,
      now: () => "2026-11-28T10:00:00.000Z",
    },
  );
  assert.equal(activeLogin.status, 200);
  const loginBody = await activeLogin.json();
  assert.deepEqual(loginBody, {
    ok: true,
    actor: {
      app_user_id: appUserId,
      display_name: "Vendor Alpha",
      capabilities: [],
      scopes: [{ kind: "own", reference: appUserId, valid_from: "0001-01-01", valid_to: null }],
      self_recruiter_suggestion: null,
      partner_account: {
        partner_kind: "VENDOR",
        partner_code: "VND_ALPHA",
        account_state: "ACTIVE_MUST_CHANGE_PASSWORD",
        must_change_password: true,
      },
    },
  });
  const serialized = JSON.stringify(loginBody);
  assert.equal(serialized.includes(authSubject), false);
  assert.equal(serialized.includes("@hrpartner.vn"), false);

  // 4) Session GET also projects partner_account when present
  const resolved = await resolveActor({
    session: {
      auth_subject: authSubject,
      provider: "supabase",
      authenticated_at: null,
      session_id: postActivationSessionId,
    },
    repository: partnerRepoWithSessions(activeRecord),
    at: "2026-11-28T10:00:00.000Z",
  });
  const sessionRes = await createAuthSessionResponse(async () => ({ actor: resolved }));
  assert.equal(sessionRes.status, 200);
  assert.deepEqual(await sessionRes.json(), loginBody);

  // 5) Even if enabled === true, PENDING_ACTIVATION or missing activated_at -> ACTOR_PENDING_ACTIVATION
  for (const overrides of [
    { account_state: "PENDING_ACTIVATION", activated_at: "2026-11-28T09:00:00.000Z" },
    { account_state: "ACTIVE", activated_at: null },
  ]) {
    const blocked = await resolveActor({
      session: { auth_subject: authSubject, provider: "supabase", authenticated_at: null },
      repository: partnerRepoWithSessions({
        ...makePartnerRecord(overrides),
        enabled: true,
      }),
      at: "2026-11-28T10:00:00.000Z",
    });
    assert.deepEqual(blocked, { ok: false, reason: "ACTOR_PENDING_ACTIVATION" });
  }

  // 6) Per-session verification: pre-activation session_id (even after newer login) -> UNAUTHENTICATED; post-activation succeeds
  const activatedRecord = {
    ...makePartnerRecord({
      account_state: "ACTIVE",
      activated_at: "2026-11-28T09:00:00.000Z",
      must_change_password: false,
      password_changed_at: "2026-11-28T09:00:00.000Z",
    }),
    enabled: true,
  };
  const preActivation = await resolveActor({
    session: {
      auth_subject: authSubject,
      provider: "supabase",
      authenticated_at: "2026-11-28T10:00:00.000Z",
      session_id: preActivationSessionId,
    },
    repository: partnerRepoWithSessions(activatedRecord),
    at: "2026-11-28T10:00:00.000Z",
  });
  assert.deepEqual(preActivation, { ok: false, reason: "UNAUTHENTICATED" });

  // Fail closed when session_id or verifyPartnerSession is missing
  const missingSid = await resolveActor({
    session: { auth_subject: authSubject, provider: "supabase", authenticated_at: null },
    repository: partnerRepoWithSessions(activatedRecord),
    at: "2026-11-28T10:00:00.000Z",
  });
  assert.deepEqual(missingSid, { ok: false, reason: "UNAUTHENTICATED" });

  const missingVerifier = await resolveActor({
    session: {
      auth_subject: authSubject,
      provider: "supabase",
      authenticated_at: null,
      session_id: postActivationSessionId,
    },
    repository: { loadByAuthSubject: async () => activatedRecord },
    at: "2026-11-28T10:00:00.000Z",
  });
  assert.deepEqual(missingVerifier, { ok: false, reason: "UNAUTHENTICATED" });

  const postActivation = await resolveActor({
    session: {
      auth_subject: authSubject,
      provider: "supabase",
      authenticated_at: "2026-11-28T08:00:00.000Z",
      session_id: postActivationSessionId,
    },
    repository: partnerRepoWithSessions(activatedRecord),
    at: "2026-11-28T10:00:00.000Z",
  });
  assert.equal(postActivation.ok, true);

  // 7) resolveDirectEntrySession reads session_id lazily via getClaims without consulting getSession
  const resolvedPartnerSession = await resolveDirectEntrySession({
    createClient: () => ({
      auth: {
        getUser: async () => ({
          data: {
            user: { id: authSubject, last_sign_in_at: "2026-11-28T10:00:00.123456Z" },
          },
          error: null,
        }),
        getClaims: async () => ({
          data: { claims: { sub: authSubject, session_id: postActivationSessionId } },
          error: null,
        }),
      },
    }),
    resolveActor,
    supabaseUrl: "https://example.supabase.co",
    publishableKey: "anon-key",
    cookieStore: { getAll: () => [], set: () => {} },
    repository: partnerRepoWithSessions(activatedRecord),
    at: "2026-11-28T10:00:00.000Z",
  });
  assert.equal(resolvedPartnerSession.actor.ok, true);
});

test("Login modes: legacy 2-key HRP payload works; invalid/NLĐ login_mode rejected 400; cross-mode mismatch signs out 403; 429 mapped", async () => {
  const authSubject = "11111111-1111-4111-8111-111111111111";
  const appUserId = "22222222-2222-4222-8222-222222222222";
  const partnerAccountId = "33333333-3333-4333-8333-333333333333";
  const sessionId = "44444444-4444-4444-8444-444444444444";

  for (const invalidBody of [
    { email: "vnd_alpha", password: "pw", login_mode: "nld" },
    { email: "nguyễn văn a", password: "pw", login_mode: "worker" },
    { email: "worker@hrpartner.vn", password: "pw", login_mode: "worker" },
    { email: "vnd_alpha", password: "pw", login_mode: "" },
    { email: "vnd_alpha@hrpartner.vn", password: "pw", login_mode: "partner" },
    { email: "__system_vendor__", password: "pw", login_mode: "partner" },
  ]) {
    let clientCalls = 0;
    const res = await createAuthLoginResponse(request("/api/auth/login", invalidBody), {
      ...baseDependencies(),
      createClient: async () => {
        clientCalls += 1;
        return successClient();
      },
    });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { ok: false, code: "AUTH_REQUEST_INVALID" });
    assert.equal(clientCalls, 0);
  }

  // Partner account attempting login with login_mode: "hrp" or legacy 2-key -> 403 AUTH_LOGIN_MODE_MISMATCH + local signOut
  const activePartnerRecord = {
    auth_subject: authSubject,
    app_user_id: appUserId,
    display_name: "Vendor Alpha",
    enabled: true,
    capabilities: [],
    recruiter_links: [],
    teams: [],
    team_scope_grants: [],
    all_scope_grants: [],
    allowed_worker_tabs: [],
    effective_grants: [],
    assigned_roles: [],
    partner_account: {
      partner_account_id: partnerAccountId,
      partner_kind: "VENDOR",
      vendor_id: "VND_ALPHA",
      collaborator_id: null,
      partner_id: "VND_ALPHA",
      partner_display_name: "Vendor Alpha",
      partner_active: true,
      canonical_code: "vnd_alpha",
      username: "vnd_alpha",
      account_state: "ACTIVE",
      activated_at: "2026-11-28T09:00:00.000Z",
      must_change_password: false,
      password_changed_at: null,
    },
  };
  for (const body of [
    { email: "vnd_alpha", password: "hrp@123" },
    { email: "vnd_alpha@hrpartner.vn", password: "hrp@123", login_mode: "hrp" },
  ]) {
    let signOuts = 0;
    const res = await createAuthLoginResponse(request("/api/auth/login", body), {
      ...baseDependencies(),
      createClient: async () =>
        successClient({
          signInWithPassword: async () => ({
            data: { user: { id: authSubject }, session: { access_token: "jwt-p" } },
            error: null,
          }),
          getClaims: async () => ({
            data: { claims: { sub: authSubject, session_id: sessionId } },
            error: null,
          }),
          signOut: async (opts) => {
            assert.deepEqual(opts, { scope: "local" });
            signOuts += 1;
            return { error: null };
          },
        }),
      repository: {
        loadByAuthSubject: async () => activePartnerRecord,
        verifyPartnerSession: async () => ({ ok: true }),
      },
      resolveActor,
      now: () => "2026-11-28T10:00:00.000Z",
    });
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { ok: false, code: "AUTH_LOGIN_MODE_MISMATCH" });
    assert.equal(signOuts, 1);
  }

  // HRP employee attempting login with login_mode: "partner" -> 403 AUTH_LOGIN_MODE_MISMATCH + local signOut
  let hrpSignOuts = 0;
  const hrpWrongMode = await createAuthLoginResponse(
    request("/api/auth/login", { email: "vinhnt.td", password: "secret", login_mode: "partner" }),
    {
      ...baseDependencies(),
      createClient: async () =>
        successClient({
          signOut: async (opts) => {
            assert.deepEqual(opts, { scope: "local" });
            hrpSignOuts += 1;
            return { error: null };
          },
        }),
    },
  );
  assert.equal(hrpWrongMode.status, 403);
  assert.deepEqual(await hrpWrongMode.json(), { ok: false, code: "AUTH_LOGIN_MODE_MISMATCH" });
  assert.equal(hrpSignOuts, 1);

  // HRP login with explicit login_mode: "hrp" -> 200
  const hrpExplicit = await createAuthLoginResponse(
    request("/api/auth/login", { email: "user@example.com", password: "secret", login_mode: "hrp" }),
    {
      ...baseDependencies(),
      createClient: async () => successClient(),
    },
  );
  assert.equal(hrpExplicit.status, 200);

  // Supabase 429 rate-limit -> 429 AUTH_RATE_LIMITED
  const rateLimited = await createAuthLoginResponse(
    request("/api/auth/login", { email: "vnd_alpha", password: "pw", login_mode: "partner" }),
    {
      ...baseDependencies(),
      createClient: async () =>
        successClient({
          signInWithPassword: async () => ({
            data: { user: null },
            error: Object.assign(new Error("too many requests"), { status: 429 }),
          }),
        }),
    },
  );
  assert.equal(rateLimited.status, 429);
  assert.deepEqual(await rateLimited.json(), { ok: false, code: "AUTH_RATE_LIMITED" });
});

test("Worker Portal login_mode: worker preserves leading-zero CCCD, isolates modes, and projects clean worker_account", async () => {
  const workerAuth = "11111111-1111-4111-8111-1111111111a1";
  const workerApp = "22222222-2222-4222-8222-2222222222a1";
  const workerId = "33333333-3333-4333-8333-3333333333a1";
  const sessionId = "44444444-4444-4444-8444-4444444444a1";
  const leadingZeroCccd = "001095001234";
  const internalCode = "nld_0123456789abcdef0123456789abcdef";

  const activeWorkerRecord = {
    auth_subject: workerAuth,
    app_user_id: workerApp,
    display_name: "Nguyễn Văn NLĐ",
    enabled: true,
    capabilities: [],
    recruiter_links: [],
    teams: [],
    team_scope_grants: [],
    all_scope_grants: [],
    effective_grants: [],
    worker_account: {
      worker_account_id: workerId,
      cccd_masked: "********1234",
      cccd_last4: "1234",
      account_state: "ACTIVE",
      activated_at: "2026-12-01T00:00:00Z",
      must_change_password: true,
      password_changed_at: null,
      verified_episode_count: 3,
    },
  };

  // 0) When WORKER_PORTAL_ENABLED is false or omitted, login_mode: "worker" fails closed with 403 WORKER_PORTAL_DISABLED
  //    before touching repository/Auth, while HRP & Partner logins remain enabled.
  for (const disabledFlag of [undefined, false]) {
    let repoCalled = 0;
    let authCalled = 0;
    const disabledWorkerRes = await createAuthLoginResponse(
      request("/api/auth/login", { email: leadingZeroCccd, password: "hrp12345", login_mode: "worker" }),
      {
        ...baseDependencies(),
        ...(disabledFlag === undefined ? {} : { workerPortalEnabled: disabledFlag }),
        createClient: async () => {
          authCalled += 1;
          return successClient();
        },
        repository: {
          loadByAuthSubject: async () => null,
          resolveWorkerLoginIdentifier: async () => {
            repoCalled += 1;
            return { ok: false, reason: "NOT_FOUND" };
          },
        },
      },
    );
    assert.equal(disabledWorkerRes.status, 403);
    assert.deepEqual(await disabledWorkerRes.json(), { ok: false, code: "WORKER_PORTAL_DISABLED" });
    assert.equal(repoCalled, 0);
    assert.equal(authCalled, 0);
  }

  const hrpWhileWorkerDisabled = await createAuthLoginResponse(
    request("/api/auth/login", { email: "user@example.com", password: "secret", login_mode: "hrp" }),
    {
      ...baseDependencies(),
      workerPortalEnabled: false,
      createClient: async () => successClient(),
    },
  );
  assert.equal(hrpWhileWorkerDisabled.status, 200);

  // 1) Invalid worker identifier formats (spaces, Vietnamese diacritics, @, <3 chars, reserved) fail before repository/Auth calls
  for (const badIdent of [
    "",
    "ab",
    "0010 9500 1234",
    "nguyễn.an",
    "worker@hrpartner.vn",
    "__system_vendor__",
    "nld_0123456789abcdef0123456789abcdef",
    "_leading_underscore",
  ]) {
    let repoCalled = 0;
    const res = await createAuthLoginResponse(
      request("/api/auth/login", { email: badIdent, password: "hrp12345", login_mode: "worker" }),
      {
        ...baseDependencies(),
        workerPortalEnabled: true,
        repository: {
          loadByAuthSubject: async () => null,
          resolveWorkerLoginIdentifier: async () => {
            repoCalled += 1;
            return { ok: false, reason: "NOT_FOUND" };
          },
        },
      },
    );
    assert.equal(res.status, 400, `expected 400 for bad worker identifier "${badIdent}"`);
    assert.deepEqual(await res.json(), { ok: false, code: "AUTH_REQUEST_INVALID" });
    assert.equal(repoCalled, 0);
  }

  // 1b) Worker multi-identifier login accepts trimmed lowercase worker_code, employee_code, and custom UID username
  for (const [rawIdent, expectedForwarded] of [
    [" NLD-0003433 ", "nld-0003433"],
    [" HRP-2026-005362 ", "hrp-2026-005362"],
    [" Nguyen.An_01 ", "nguyen.an_01"],
  ]) {
    let forwarded = null;
    const res = await createAuthLoginResponse(
      request("/api/auth/login", { email: rawIdent, password: "hrp12345", login_mode: "worker" }),
      {
        ...baseDependencies(),
        workerPortalEnabled: true,
        createClient: async () =>
          successClient({
            signInWithPassword: async ({ email }) => {
              assert.equal(email, `${internalCode}@hrpartner.vn`);
              return { data: { user: { id: workerAuth }, session: { access_token: "jwt-w" } }, error: null };
            },
            getClaims: async () => ({
              data: { claims: { sub: workerAuth, session_id: sessionId } },
              error: null,
            }),
          }),
        repository: {
          loadByAuthSubject: async () => activeWorkerRecord,
          verifyWorkerSession: async () => ({ ok: true }),
          resolveWorkerLoginIdentifier: async (ident) => {
            forwarded = ident;
            return {
              ok: true,
              internal_login_code: internalCode,
              account_state: "ACTIVE",
              enabled: true,
            };
          },
        },
        resolveActor,
        now: () => "2026-12-01T10:00:00.000Z",
      },
    );
    assert.equal(res.status, 200, `expected 200 for worker identifier "${rawIdent}"`);
    assert.equal(forwarded, expectedForwarded);
  }

  // 2) Missing worker CCCD -> runs consistent dummy signInWithPassword path (SEC-29) & returns 401 AUTH_INVALID_CREDENTIALS
  let seenNormalizedCccd = null;
  const dummySignInEmails = [];
  const missingRes = await createAuthLoginResponse(
    request("/api/auth/login", { email: `  ${leadingZeroCccd}  `, password: "hrp12345", login_mode: "worker" }),
    {
      ...baseDependencies(),
      workerPortalEnabled: true,
      createClient: async () => ({
        auth: {
          signInWithPassword: async ({ email }) => {
            dummySignInEmails.push(email);
            return { data: { user: null }, error: { status: 400 } };
          },
          getUser: async () => ({ data: { user: null }, error: null }),
          signOut: async () => ({ error: null }),
        },
      }),
      repository: {
        loadByAuthSubject: async () => null,
        resolveWorkerLoginIdentifier: async (cccd) => {
          seenNormalizedCccd = cccd;
          return { ok: false, reason: "NOT_FOUND" };
        },
      },
    },
  );
  assert.equal(seenNormalizedCccd, leadingZeroCccd);
  assert.equal(dummySignInEmails.length, 1);
  assert.match(dummySignInEmails[0], /^nld_0+@hrpartner\.vn$/);
  assert.equal(missingRes.status, 401);
  assert.deepEqual(await missingRes.json(), { ok: false, code: "AUTH_INVALID_CREDENTIALS" });

  // 3) Locked worker -> 403 ACCOUNT_NOT_AVAILABLE
  const lockedDirectRes = await createAuthLoginResponse(
    request("/api/auth/login", { email: leadingZeroCccd, password: "hrp12345", login_mode: "worker" }),
    {
      ...baseDependencies(),
      workerPortalEnabled: true,
      repository: {
        loadByAuthSubject: async () => null,
        resolveWorkerLoginIdentifier: async () => ({ ok: false, reason: "LOCKED" }),
      },
    },
  );
  assert.equal(lockedDirectRes.status, 403);
  assert.deepEqual(await lockedDirectRes.json(), { ok: false, code: "ACCOUNT_NOT_AVAILABLE" });

  // 4) Valid worker login -> maps to opaque @hrpartner.vn email, verifies session, projects clean worker_account
  let seenAuthEmail = null;
  const okRes = await createAuthLoginResponse(
    request("/api/auth/login", { email: ` ${leadingZeroCccd} `, password: "hrp12345", login_mode: "worker" }),
    {
      workerPortalEnabled: true,
      createClient: async () => ({
        auth: {
          signInWithPassword: async ({ email }) => {
            seenAuthEmail = email;
            return { data: { user: { id: workerAuth }, session: { access_token: "jwt-w" } }, error: null };
          },
          getUser: async () => ({ data: { user: { id: workerAuth } }, error: null }),
          getClaims: async () => ({ data: { claims: { sub: workerAuth, session_id: sessionId } }, error: null }),
          signOut: async () => ({ error: null }),
        },
      }),
      repository: {
        loadByAuthSubject: async () => structuredClone(activeWorkerRecord),
        resolveWorkerLoginIdentifier: async (cccd) => {
          assert.equal(cccd, leadingZeroCccd);
          return {
            ok: true,
            internal_login_code: internalCode,
            account_state: "ACTIVE",
            enabled: true,
          };
        },
        verifyWorkerSession: async () => ({ ok: true }),
      },
      resolveActor,
      now: () => "2026-12-01T10:00:00.000Z",
    },
  );
  assert.equal(okRes.status, 200);
  assert.equal(seenAuthEmail, `${internalCode}@hrpartner.vn`);
  const okText = await okRes.clone().text();
  assert.equal(okText.includes(leadingZeroCccd), false, "raw CCCD must never appear in response");
  assert.equal(okText.includes(internalCode), false, "internal_login_code must never appear in response");
  assert.equal(okText.includes(workerAuth), false, "auth_subject must never appear in response");
  assert.equal(okText.includes(workerId), false, "worker_account_id must not appear in actorProjection");
  const okJson = await okRes.json();
  assert.deepEqual(okJson, {
    ok: true,
    actor: {
      app_user_id: workerApp,
      display_name: "Nguyễn Văn NLĐ",
      capabilities: [],
      scopes: [{ kind: "own", reference: workerApp, valid_from: "0001-01-01", valid_to: null }],
      self_recruiter_suggestion: null,
      worker_account: {
        cccd_masked: "********1234",
        cccd_last4: "1234",
        account_state: "ACTIVE",
        must_change_password: true,
        verified_episode_count: 3,
      },
    },
  });

  // 5) Worker actor attempting hrp or partner login_mode -> 403 AUTH_LOGIN_MODE_MISMATCH + local signOut
  for (const wrongMode of ["hrp", "partner"]) {
    let signOuts = 0;
    const mismatchRes = await createAuthLoginResponse(
      request("/api/auth/login", { email: internalCode, password: "hrp12345", login_mode: wrongMode }),
      {
        createClient: async () => ({
          auth: {
            signInWithPassword: async () => ({
              data: { user: { id: workerAuth }, session: { access_token: "jwt-w" } },
              error: null,
            }),
            getUser: async () => ({ data: { user: { id: workerAuth } }, error: null }),
            getClaims: async () => ({ data: { claims: { sub: workerAuth, session_id: sessionId } }, error: null }),
            signOut: async (opts) => {
              assert.deepEqual(opts, { scope: "local" });
              signOuts += 1;
              return { error: null };
            },
          },
        }),
        repository: {
          loadByAuthSubject: async () => structuredClone(activeWorkerRecord),
          verifyWorkerSession: async () => ({ ok: true }),
        },
        resolveActor,
        now: () => "2026-12-01T10:00:00.000Z",
      },
    );
    assert.equal(mismatchRes.status, 403);
    assert.deepEqual(await mismatchRes.json(), { ok: false, code: "AUTH_LOGIN_MODE_MISMATCH" });
    assert.equal(signOuts, 1);
  }
});

test("actor-context-repository maps worker RPCs fail-closed and never logs raw CCCD", async () => {
  const secretCccd = "001095001234";
  const authSubject = "11111111-1111-4111-8111-1111111111b1";
  const appUserId = "22222222-2222-4222-8222-2222222222b1";
  const sessionId = "33333333-3333-4333-8333-3333333333b1";
  const internalCode = "nld_0123456789abcdef0123456789abcdef";

  const repo = createDirectEntryActorRepository(
    async () => ({ data: null, error: null }),
    async (name, args) => {
      if (name === "worker_account_resolve_login_identifier") {
        assert.equal(args.p_cccd, secretCccd);
        return {
          data: {
            found: true,
            internal_login_code: internalCode,
            auth_email: `${internalCode}@hrpartner.vn`,
            account_state: "ACTIVE",
            enabled: true,
          },
          error: null,
        };
      }
      if (name === "worker_account_verify_session") {
        return { data: { ok: false, reason: "ACTOR_DISABLED" }, error: null };
      }
      if (name === "worker_account_mark_password_changed") {
        return { data: { ok: true }, error: null };
      }
      return { data: null, error: new Error("unexpected") };
    },
  );

  const idRes = await repo.resolveWorkerLoginIdentifier(secretCccd);
  assert.deepEqual(idRes, {
    ok: true,
    internal_login_code: internalCode,
    account_state: "ACTIVE",
    enabled: true,
  });

  assert.deepEqual(
    await repo.verifyWorkerSession(authSubject, sessionId),
    { ok: false, reason: "ACTOR_DISABLED" },
  );

  assert.deepEqual(
    await markWorkerPasswordChanged(
      { auth_subject: authSubject, app_user_id: appUserId },
      async (name, args) => {
        assert.equal(name, "worker_account_mark_password_changed");
        assert.deepEqual(args, { p_auth_subject: authSubject, p_app_user_id: appUserId });
        return { data: { ok: true }, error: null };
      },
    ),
    { ok: true },
  );

  // Error path never logs raw CCCD
  const origError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.join(" "));
  try {
    const errRepo = createDirectEntryActorRepository(
      async () => ({ data: null, error: null }),
      async () => ({ data: null, error: { message: "rpc boom" } }),
    );
    const failRes = await errRepo.resolveWorkerLoginIdentifier(secretCccd);
    assert.deepEqual(failRes, { ok: false, reason: "UNAVAILABLE" });
  } finally {
    console.error = origError;
  }
  assert.equal(logged.join("\n").includes(secretCccd), false);
});

test("hostScope enforces public-jobs vs bi isolation across login, session, and route wiring", async () => {
  const partnerActor = {
    ...actor,
    capabilities: [],
    scopes: [{ kind: "own", reference: actor.app_user_id, valid_from: "0001-01-01", valid_to: null }],
    partner_account: {
      partner_account_id: "33333333-3333-4333-8333-333333333333",
      partner_kind: "VENDOR",
      vendor_id: "VND_ALPHA",
      collaborator_id: null,
      partner_id: "VND_ALPHA",
      partner_display_name: "Vendor Alpha",
      partner_active: true,
      canonical_code: "vnd_alpha",
      username: "vnd_alpha",
      account_state: "ACTIVE",
      activated_at: "2026-11-28T09:00:00.000Z",
      must_change_password: false,
      password_changed_at: null,
    },
  };
  const workerActor = {
    ...actor,
    capabilities: [],
    scopes: [{ kind: "own", reference: actor.app_user_id, valid_from: "0001-01-01", valid_to: null }],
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

  // 1) public-jobs rejects HRP mode before Auth and rejects partner mode when partnerPortalEnabled !== true
  let preAuthClientCalls = 0;
  for (const payload of [
    credentials,
    { ...credentials, login_mode: "hrp" },
    { email: "vnd_alpha", password: "secret", login_mode: "partner" },
  ]) {
    const res = await createAuthLoginResponse(request("/api/auth/login", payload), {
      ...baseDependencies(),
      hostScope: "public-jobs",
      workerPortalEnabled: true,
      partnerPortalEnabled: false,
      createClient: async () => {
        preAuthClientCalls += 1;
        return successClient();
      },
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "AUTH_LOGIN_MODE_MISMATCH");
  }
  assert.equal(preAuthClientCalls, 0);

  // 2) public-jobs allows partner login when partnerPortalEnabled === true
  const publicPartnerRes = await createAuthLoginResponse(
    request("/api/auth/login", { email: "vnd_alpha", password: "secret", login_mode: "partner" }),
    {
      ...baseDependencies(),
      hostScope: "public-jobs",
      partnerPortalEnabled: true,
      createClient: async () => successClient(),
      resolveActor: async () => ({ ok: true, actor: partnerActor }),
    },
  );
  assert.equal(publicPartnerRes.status, 200);

  // 3) public-jobs signs out and rejects an HRP actor even if resolved in partner mode
  let publicHrpSignOuts = 0;
  const publicHrpActorRes = await createAuthLoginResponse(
    request("/api/auth/login", { email: "vnd_alpha", password: "secret", login_mode: "partner" }),
    {
      ...baseDependencies(),
      hostScope: "public-jobs",
      partnerPortalEnabled: true,
      createClient: async () =>
        successClient({
          signOut: async (opts) => {
            assert.deepEqual(opts, { scope: "local" });
            publicHrpSignOuts += 1;
            return { error: null };
          },
        }),
      resolveActor: async () => ({ ok: true, actor }),
    },
  );
  assert.equal(publicHrpActorRes.status, 403);
  assert.equal((await publicHrpActorRes.json()).code, "AUTH_LOGIN_MODE_MISMATCH");
  assert.equal(publicHrpSignOuts, 1);

  // 4) bi rejects worker and partner login_modes before Auth and signs out worker/partner actors if resolved
  let biPreAuthCalls = 0;
  for (const payload of [
    { email: "001095001234", password: "secret", login_mode: "worker" },
    { email: "vnd_alpha", password: "secret", login_mode: "partner" },
  ]) {
    const biDeniedModeRes = await createAuthLoginResponse(
      request("/api/auth/login", payload),
      {
        ...baseDependencies(),
        hostScope: "bi",
        workerPortalEnabled: true,
        partnerPortalEnabled: true,
        createClient: async () => {
          biPreAuthCalls += 1;
          return successClient();
        },
      },
    );
    assert.equal(biDeniedModeRes.status, 403, payload.login_mode);
    const biDeniedModeBody = await biDeniedModeRes.json();
    assert.equal(biDeniedModeBody.code, "AUTH_LOGIN_MODE_MISMATCH", payload.login_mode);
    assert.equal(
      biDeniedModeBody.message,
      payload.login_mode === "partner" ? BI_PARTNER_LOGIN_MOVED_MESSAGE : undefined,
      payload.login_mode,
    );
  }
  assert.equal(biPreAuthCalls, 0);

  for (const [label, blockedActor, loginPayload] of [
    ["worker", workerActor, { email: "user@example.com", password: "secret", login_mode: "hrp" }],
    ["partner-explicit-hrp", partnerActor, { email: "user@example.com", password: "secret", login_mode: "hrp" }],
    ["partner-default-mode", partnerActor, { email: "vnd_alpha", password: "secret" }],
  ]) {
    let biActorSignOuts = 0;
    const biBlockedActorRes = await createAuthLoginResponse(
      request("/api/auth/login", loginPayload),
      {
        ...baseDependencies(),
        hostScope: "bi",
        partnerPortalEnabled: true,
        createClient: async () =>
          successClient({
            signOut: async (opts) => {
              assert.deepEqual(opts, { scope: "local" });
              biActorSignOuts += 1;
              return { error: null };
            },
          }),
        resolveActor: async () => ({ ok: true, actor: blockedActor }),
      },
    );
    assert.equal(biBlockedActorRes.status, 403, label);
    const biBlockedBody = await biBlockedActorRes.json();
    assert.equal(biBlockedBody.code, "AUTH_LOGIN_MODE_MISMATCH", label);
    assert.equal(
      biBlockedBody.message,
      label.startsWith("partner") ? BI_PARTNER_LOGIN_MOVED_MESSAGE : undefined,
      label,
    );
    assert.equal(biActorSignOuts, 1, label);
  }

  // 5) bi allows internal HRP login only
  const biHrpRes = await createAuthLoginResponse(
    request("/api/auth/login", { email: "user@example.com", password: "secret", login_mode: "hrp" }),
    {
      ...baseDependencies(),
      hostScope: "bi",
      createClient: async () => successClient(),
    },
  );
  assert.equal(biHrpRes.status, 200);

  // 6) Session hostScope rejects HRP on public-jobs and worker/partner on bi with 403 ACCOUNT_NOT_AVAILABLE
  const pubSessionHrp = await createAuthSessionResponse(
    async () => ({ actor: { ok: true, actor } }),
    { hostScope: "public-jobs" },
  );
  assert.equal(pubSessionHrp.status, 403);
  assert.deepEqual(await pubSessionHrp.json(), { ok: false, code: "ACCOUNT_NOT_AVAILABLE" });

  for (const [label, blockedActor] of [
    ["worker", workerActor],
    ["partner", partnerActor],
  ]) {
    const biSessionBlocked = await createAuthSessionResponse(
      async () => ({ actor: { ok: true, actor: blockedActor } }),
      { hostScope: "bi" },
    );
    assert.equal(biSessionBlocked.status, 403, label);
    assert.deepEqual(await biSessionBlocked.json(), { ok: false, code: "ACCOUNT_NOT_AVAILABLE" });
  }

  assert.equal(
    (await createAuthSessionResponse(async () => ({ actor: { ok: true, actor: partnerActor } }), { hostScope: "public-jobs" })).status,
    200,
  );
  assert.equal(
    (await createAuthSessionResponse(async () => ({ actor: { ok: true, actor: workerActor } }), { hostScope: "public-jobs" })).status,
    200,
  );
  assert.equal(
    (await createAuthSessionResponse(async () => ({ actor: { ok: true, actor } }), { hostScope: "bi" })).status,
    200,
  );

  // 7) Route compositions wire resolvePortalHostRole -> hostScope & partnerPortalEnabled
  const loginRouteSrc = readFileSync(new URL("../../app/api/auth/login/route.ts", import.meta.url), "utf8");
  assert.match(loginRouteSrc, /resolvePortalHostRole/);
  assert.match(loginRouteSrc, /hostScope/);
  assert.match(loginRouteSrc, /partnerPortalEnabled:\s*process\.env\.DIRECT_ENTRY_API_ENABLED === "true"/);

  const sessionRouteSrc = readFileSync(new URL("../../app/api/auth/session/route.ts", import.meta.url), "utf8");
  assert.match(sessionRouteSrc, /resolvePortalHostRole/);
  assert.match(sessionRouteSrc, /hostScope/);
});

test("SEC-29: worker login runs dummy signInWithPassword on PROVISIONING and NOT_FOUND, propagates 429, and never logs in dummy account", async () => {
  const cccd = "001095009999";

  // PROVISIONING state hits dummy signInWithPassword and returns 401 even if signInWithPassword returned a user
  let dummySignInCount = 0;
  let dummySignOutCount = 0;
  const provRes = await createAuthLoginResponse(
    request("/api/auth/login", { email: cccd, password: "StrongPassword!1", login_mode: "worker" }),
    {
      ...baseDependencies(),
      workerPortalEnabled: true,
      createClient: async () => ({
        auth: {
          signInWithPassword: async ({ email }) => {
            dummySignInCount += 1;
            assert.match(email, /^nld_0+@hrpartner\.vn$/);
            return { data: { user: { id: "unexpected-dummy" } }, error: null };
          },
          getUser: async () => ({ data: { user: null }, error: null }),
          signOut: async (opts) => {
            assert.deepEqual(opts, { scope: "local" });
            dummySignOutCount += 1;
            return { error: null };
          },
        },
      }),
      repository: {
        loadByAuthSubject: async () => null,
        resolveWorkerLoginIdentifier: async () => ({
          ok: true,
          internal_login_code: "nld_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          account_state: "PROVISIONING",
          enabled: false,
        }),
      },
    },
  );
  assert.equal(provRes.status, 401);
  assert.deepEqual(await provRes.json(), { ok: false, code: "AUTH_INVALID_CREDENTIALS" });
  assert.equal(dummySignInCount, 1);
  assert.equal(dummySignOutCount, 1);

  // NOT_FOUND propagates 429 rate-limit response consistently with real accounts
  const rateRes = await createAuthLoginResponse(
    request("/api/auth/login", { email: cccd, password: "StrongPassword!1", login_mode: "worker" }),
    {
      ...baseDependencies(),
      workerPortalEnabled: true,
      createClient: async () => ({
        auth: {
          signInWithPassword: async () => ({ data: { user: null }, error: { status: 429 } }),
          getUser: async () => ({ data: { user: null }, error: null }),
          signOut: async () => ({ error: null }),
        },
      }),
      repository: {
        loadByAuthSubject: async () => null,
        resolveWorkerLoginIdentifier: async () => ({ ok: false, reason: "NOT_FOUND" }),
      },
    },
  );
  assert.equal(rateRes.status, 429);
  assert.deepEqual(await rateRes.json(), { ok: false, code: "AUTH_RATE_LIMITED" });
});

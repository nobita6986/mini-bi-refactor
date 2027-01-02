import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { createAuthLoginResponse } from "../src/lib/auth/auth-session-core.ts";
import { resolveActor } from "../src/lib/auth/direct-entry-v2.ts";
import { projectWorkerDirectoryRow } from "../src/lib/direct-entry/worker-directory-contract.ts";
import { projectWorkerSearchResult } from "../src/lib/direct-entry/worker-identity-contract.ts";
import { portalRoute, resolvePortalProxyDecision } from "../src/lib/portal/host.ts";
import {
  handlePublicWorkerRegister,
  parseWorkerRegisterBody,
} from "../src/lib/portal/worker-register-handler.ts";
import { createWorkerRegisterRateLimiter } from "../src/lib/portal/worker-register-rate-limit.ts";
import {
  projectWorkerAdminCorrectCccdResponse,
  projectWorkerEntryStatusResponse,
  projectWorkerPortalProfileResponse,
  projectWorkerProfileStatusResponse,
} from "../src/lib/worker-portal/client.ts";
import {
  projectEntryWorkerAccountStatus,
  projectProfileWorkerAccountStatus,
  projectWorkerCorrectCccd,
  projectWorkerPortalProfile,
} from "../src/lib/worker-portal/contract.ts";
import { projectWorkerReferralBiItem } from "../src/lib/worker-referrals/contract.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readRel(rel) {
  return readFileSync(path.join(ROOT, rel), "utf8");
}

function makeRegisterRequest(body, opts = {}) {
  const host = opts.host ?? "hrpartner.vn";
  const origin = opts.origin ?? `https://${host}`;
  return new Request(`https://${host}/api/public/worker-register`, {
    method: opts.method ?? "POST",
    headers: {
      Host: host,
      Origin: origin,
      "Content-Type": "application/json",
      "X-Forwarded-For": opts.ip ?? "203.0.113.10",
      ...(opts.headers ?? {}),
    },
    body: JSON.stringify(body),
  });
}

function makeBaseDeps(overrides = {}) {
  const calls = {
    begin: [],
    createAuthUser: [],
    deleteAuthUser: [],
    finalize: [],
    fail: [],
    signIn: [],
  };
  const deps = {
    workerPortalEnabled: true,
    isPublicJobsHost: true,
    rateLimiter: createWorkerRegisterRateLimiter({ limit: 5, windowMs: 15 * 60 * 1000 }),
    begin: async (input) => {
      calls.begin.push(input);
      return {
        ok: true,
        data: {
          intent_id: "11111111-1111-4111-8111-111111111111",
          intent_token: "tok_intent_001",
          internal_login_code: "nld_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          internal_email: "nld_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@hrpartner.vn",
          display_name: input.display_name,
          registration_phone: input.phone,
          login_username: input.username,
          cccd_normalized: input.cccd,
          expires_at: "2027-01-02T16:00:00Z",
        },
      };
    },
    createAuthUser: async (input) => {
      calls.createAuthUser.push(input);
      return { ok: true, auth_subject: "22222222-2222-4222-8222-222222222222" };
    },
    deleteAuthUser: async (authSubject) => {
      calls.deleteAuthUser.push(authSubject);
    },
    finalize: async (input) => {
      calls.finalize.push(input);
      const lastBegin = calls.begin[calls.begin.length - 1];
      const hasCccd = Boolean(lastBegin?.cccd);
      return {
        ok: true,
        data: {
          worker_account_id: "33333333-3333-4333-8333-333333333333",
          app_user_id: "44444444-4444-4444-8444-444444444444",
          worker_id: "55555555-5555-4555-8555-555555555555",
          worker_code: "NLD-0009001",
          login_username: lastBegin.username,
          registration_phone: lastBegin.phone,
          referral_code: "GT-ABCD2345",
          account_origin: "SELF_REGISTERED",
          cccd_masked: hasCccd ? `********${lastBegin.cccd.slice(-4)}` : null,
          cccd_last4: hasCccd ? lastBegin.cccd.slice(-4) : null,
        },
      };
    },
    fail: async (input) => {
      calls.fail.push(input);
    },
    signInAndProjectActor: async (input) => {
      calls.signIn.push(input);
      return {
        ok: true,
        actor: {
          app_user_id: input.finalized.app_user_id,
          display_name: calls.begin[calls.begin.length - 1].display_name,
          capabilities: [],
          scopes: [],
          self_recruiter_suggestion: null,
          worker_account: {
            cccd_masked: input.finalized.cccd_masked,
            cccd_last4: input.finalized.cccd_last4,
            login_username: input.finalized.login_username,
            account_origin: "SELF_REGISTERED",
            registration_phone: input.finalized.registration_phone,
            referral_code: input.finalized.referral_code,
            account_state: "ACTIVE",
            must_change_password: false,
            verified_episode_count: 0,
          },
        },
      };
    },
    ...overrides,
  };
  return { deps, calls };
}

describe("portal host isolation for POST /api/public/worker-register", () => {
  it("allows POST only on public-jobs host when workerPortalEnabled=true with no-store & noindex", () => {
    assert.equal(
      portalRoute("hrpartner.vn", "/api/public/worker-register", {
        workerPortalEnabled: true,
      }),
      "worker-register",
    );
    const allowDecision = resolvePortalProxyDecision({
      host: "hrpartner.vn",
      path: "/api/public/worker-register",
      method: "POST",
      preview: "x-ai.click",
      workerPortalEnabled: true,
    });
    assert.equal(allowDecision.kind, "next");
    assert.equal(allowDecision.headers["Cache-Control"], "private, no-store");
    assert.equal(allowDecision.headers["X-Robots-Tag"], "noindex, nofollow");

    const previewDecision = resolvePortalProxyDecision({
      host: "x-ai.click",
      path: "/api/public/worker-register",
      method: "POST",
      preview: "x-ai.click",
      workerPortalEnabled: true,
    });
    assert.equal(previewDecision.kind, "next");
    assert.equal(previewDecision.headers["Cache-Control"], "private, no-store");
    assert.equal(previewDecision.headers["X-Robots-Tag"], "noindex, nofollow");

    // GET denied 404
    const getDecision = resolvePortalProxyDecision({
      host: "hrpartner.vn",
      path: "/api/public/worker-register",
      method: "GET",
      preview: "x-ai.click",
      workerPortalEnabled: true,
    });
    assert.equal(getDecision.kind, "deny");
    assert.equal(getDecision.status, 404);

    // Flag OFF denied 404
    const offDecision = resolvePortalProxyDecision({
      host: "hrpartner.vn",
      path: "/api/public/worker-register",
      method: "POST",
      preview: "x-ai.click",
      workerPortalEnabled: false,
    });
    assert.equal(offDecision.kind, "deny");
    assert.equal(offDecision.status, 404);

    // BI host strictly denied 404
    const biDecision = resolvePortalProxyDecision({
      host: "bi.hrpartner.vn",
      path: "/api/public/worker-register",
      method: "POST",
      preview: "x-ai.click",
      workerPortalEnabled: true,
    });
    assert.equal(biDecision.kind, "deny");
    assert.equal(biDecision.status, 404);
  });
});

describe("worker self-registration validation, rate limiting, and 2-phase saga", () => {
  it("validates payload fields and rejects weak passwords, phone-shaped usernames, and bad CCCD", () => {
    assert.equal(
      parseWorkerRegisterBody({
        display_name: "A",
        phone: "0912345678",
        username: "nguyen.an",
        password: "Password123",
      }).code,
      "WORKER_DISPLAY_NAME_INVALID",
    );
    assert.equal(
      parseWorkerRegisterBody({
        display_name: "Nguyễn Văn An",
        phone: "09123",
        username: "nguyen.an",
        password: "Password123",
      }).code,
      "WORKER_PHONE_INVALID",
    );
    assert.equal(
      parseWorkerRegisterBody({
        display_name: "Nguyễn Văn An",
        phone: "0912345678",
        username: "0912345678",
        password: "Password123",
      }).code,
      "WORKER_USERNAME_INVALID",
    );
    assert.equal(
      parseWorkerRegisterBody({
        display_name: "Nguyễn Văn An",
        phone: "0912345678",
        username: "nld_abc123",
        password: "Password123",
      }).code,
      "WORKER_USERNAME_INVALID",
    );
    assert.equal(
      parseWorkerRegisterBody({
        display_name: "Nguyễn Văn An",
        phone: "0912345678",
        username: "nguyen.an",
        password: "short",
      }).code,
      "WORKER_PASSWORD_WEAK",
    );
    assert.equal(
      parseWorkerRegisterBody({
        display_name: "Nguyễn Văn An",
        phone: "0912345678",
        username: "nguyen.an",
        password: "Password123",
        cccd: "0012000",
      }).code,
      "WORKER_CCCD_INVALID",
    );
    const valid = parseWorkerRegisterBody({
      display_name: "  Nguyễn  Văn  An ",
      phone: "+84 912-345.678",
      username: " Nguyen.An_01 ",
      password: "StrongPassword1!",
      cccd: "   ",
    });
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.equal(valid.value.display_name, "Nguyễn Văn An");
      assert.equal(valid.value.phone, "0912345678");
      assert.equal(valid.value.username, "nguyen.an_01");
      assert.equal(valid.value.cccd, null);
    }
  });

  it("enforces 5 attempts per 15 min per IP and returns 429 RATE_LIMITED", async () => {
    let nowMs = 1_000_000;
    const rateLimiter = createWorkerRegisterRateLimiter({
      now: () => nowMs,
      windowMs: 15 * 60 * 1000,
      limit: 5,
    });
    const { deps } = makeBaseDeps({ rateLimiter });
    const body = {
      display_name: "Nguyễn Văn An",
      phone: "0912345678",
      username: "nguyen.an",
      password: "Password123!",
    };
    for (let i = 0; i < 5; i++) {
      const res = await handlePublicWorkerRegister(makeRegisterRequest(body, { ip: "198.51.100.7" }), deps);
      assert.equal(res.status, 201);
    }
    const blocked = await handlePublicWorkerRegister(makeRegisterRequest(body, { ip: "198.51.100.7" }), deps);
    assert.equal(blocked.status, 429);
    const json = await blocked.json();
    assert.equal(json.ok, false);
    assert.equal(json.code, "RATE_LIMITED");
    assert.equal(json.error, "RATE_LIMITED");
    assert.ok(Number(blocked.headers.get("retry-after")) >= 1);

    // Different IP still works
    const otherIp = await handlePublicWorkerRegister(makeRegisterRequest(body, { ip: "198.51.100.8" }), deps);
    assert.equal(otherIp.status, 201);

    // Window expires after 15 minutes
    nowMs += 15 * 60 * 1000 + 1;
    const afterWindow = await handlePublicWorkerRegister(makeRegisterRequest(body, { ip: "198.51.100.7" }), deps);
    assert.equal(afterWindow.status, 201);
  });

  it("returns 201 with null cccd_masked/last4 when omitted, and masked CCCD with leading zero preserved when supplied", async () => {
    const { deps, calls } = makeBaseDeps();
    const resNoCccd = await handlePublicWorkerRegister(
      makeRegisterRequest({
        display_name: "Trần Thị B",
        phone: "0987654321",
        username: "tran.thi.b",
        password: "Password123!",
      }),
      deps,
    );
    assert.equal(resNoCccd.status, 201);
    const jsonNoCccd = await resNoCccd.json();
    assert.equal(jsonNoCccd.ok, true);
    assert.equal(jsonNoCccd.account_origin, "SELF_REGISTERED");
    assert.equal(jsonNoCccd.cccd_masked, null);
    assert.equal(jsonNoCccd.cccd_last4, null);
    assert.equal(jsonNoCccd.referral_code, "GT-ABCD2345");
    assert.equal(jsonNoCccd.registration_phone, "0987654321");
    assert.equal(jsonNoCccd.login_username, "tran.thi.b");
    assert.equal(calls.deleteAuthUser.length, 0);
    assert.equal(calls.fail.length, 0);

    const resWithCccd = await handlePublicWorkerRegister(
      makeRegisterRequest({
        display_name: "Lê Văn C",
        phone: "0911223344",
        username: "le.van.c",
        password: "Password123!",
        cccd: "001200012345",
      }),
      deps,
    );
    assert.equal(resWithCccd.status, 201);
    const jsonWithCccd = await resWithCccd.json();
    assert.equal(jsonWithCccd.cccd_masked, "********2345");
    assert.equal(jsonWithCccd.cccd_last4, "2345");
    assert.equal(calls.begin[1].cccd, "001200012345");
  });

  it("rejects mismatched origin (403) and BI host / disabled flag (404)", async () => {
    const { deps } = makeBaseDeps();
    const csrfRes = await handlePublicWorkerRegister(
      makeRegisterRequest(
        {
          display_name: "Nguyễn Văn A",
          phone: "0912345678",
          username: "nguyen.a",
          password: "Password123!",
        },
        { origin: "https://evil.example" },
      ),
      deps,
    );
    assert.equal(csrfRes.status, 403);
    assert.equal((await csrfRes.json()).code, "CSRF_REJECTED");

    const biRes = await handlePublicWorkerRegister(
      makeRegisterRequest({}),
      makeBaseDeps({ isPublicJobsHost: false }).deps,
    );
    assert.equal(biRes.status, 404);

    const offRes = await handlePublicWorkerRegister(
      makeRegisterRequest({}),
      makeBaseDeps({ workerPortalEnabled: false }).deps,
    );
    assert.equal(offRes.status, 404);
  });

  it("deletes orphaned Auth user and calls fail when finalize fails (409 PHONE_TAKEN)", async () => {
    const { deps, calls } = makeBaseDeps({
      finalize: async () => ({ ok: false, code: "WORKER_PHONE_TAKEN" }),
    });
    const res = await handlePublicWorkerRegister(
      makeRegisterRequest({
        display_name: "Nguyễn Văn A",
        phone: "0912345678",
        username: "nguyen.a",
        password: "Password123!",
      }),
      deps,
    );
    assert.equal(res.status, 409);
    const json = await res.json();
    assert.equal(json.ok, false);
    assert.equal(json.code, "WORKER_PHONE_TAKEN");
    assert.equal(json.error, "WORKER_PHONE_TAKEN");
    assert.deepEqual(calls.deleteAuthUser, ["22222222-2222-4222-8222-222222222222"]);
    assert.equal(calls.fail.length, 1);
    assert.equal(calls.fail[0].error_code, "WORKER_PHONE_TAKEN");
    assert.equal(calls.signIn.length, 0);
  });
});

describe("null-safety and 10-digit phone login across auth, worker portal, referrals & directory", () => {
  it("accepts 10-digit VN phone in login_mode: worker and resolves CCCD-less SELF_REGISTERED actor", async () => {
    const authSub = "11111111-1111-4111-8111-1111111111a1";
    const appUserId = "22222222-2222-4222-8222-2222222222a1";
    const sessionId = "33333333-3333-4333-8333-3333333333a1";
    const seen = [];

    for (const rawPhone of ["0912345678", "+84912345678", "84912345678", "0912 345 678"]) {
      const res = await createAuthLoginResponse(
        new Request("https://hrpartner.vn/api/auth/login", {
          method: "POST",
          headers: {
            Host: "hrpartner.vn",
            Origin: "https://hrpartner.vn",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            email: rawPhone,
            password: "Password123!",
            login_mode: "worker",
          }),
        }),
        {
          hostScope: "public-jobs",
          workerPortalEnabled: true,
          createClient: async () => ({
            auth: {
              signInWithPassword: async () => ({
                data: { user: { id: authSub }, session: { access_token: "tok" } },
                error: null,
              }),
              getUser: async () => ({ data: { user: { id: authSub } }, error: null }),
              getClaims: async () => ({
                data: { claims: { sub: authSub, session_id: sessionId } },
                error: null,
              }),
              signOut: async () => ({ error: null }),
            },
          }),
          repository: {
            resolveWorkerLoginIdentifier: async (ident) => {
              seen.push(ident);
              return {
                ok: true,
                internal_login_code: "nld_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                account_state: "ACTIVE",
                enabled: true,
              };
            },
            verifyWorkerSession: async () => ({ ok: true }),
            loadByAuthSubject: async () => ({
              auth_subject: authSub,
              app_user_id: appUserId,
              display_name: "Khách Tự Đăng Ký",
              enabled: true,
              capabilities: [],
              recruiter_links: [],
              teams: [],
              team_scope_grants: [],
              all_scope_grants: [],
              effective_grants: [],
              worker_account: {
                worker_account_id: "44444444-4444-4444-8444-4444444444a1",
                cccd_masked: null,
                cccd_last4: null,
                login_username: "khach.tu.dk",
                account_origin: "SELF_REGISTERED",
                registration_phone: "0912345678",
                referral_code: "GT-WXYZ6789",
                account_state: "ACTIVE",
                activated_at: "2027-01-02T08:00:00Z",
                must_change_password: false,
                password_changed_at: null,
                verified_episode_count: 0,
              },
            }),
          },
          resolveActor,
          now: () => "2027-01-02T08:05:00.000Z",
        },
      );
      assert.equal(res.status, 200, `Expected 200 for ${rawPhone}`);
      const json = await res.json();
      assert.equal(json.actor.worker_account.cccd_masked, null);
      assert.equal(json.actor.worker_account.cccd_last4, null);
      assert.equal(json.actor.worker_account.login_username, "khach.tu.dk");
      assert.equal(json.actor.worker_account.account_origin, "SELF_REGISTERED");
      assert.equal(json.actor.worker_account.registration_phone, "0912345678");
      assert.equal(json.actor.worker_account.referral_code, "GT-WXYZ6789");
      assert.equal(json.actor.worker_account.verified_episode_count, 0);
    }
    assert.deepEqual(seen, ["0912345678", "0912345678", "0912345678", "0912345678"]);
  });

  it("projects null CCCD in profile, correct-cccd backfill, referrals, and directory search", () => {
    const profileRaw = {
      worker_account_id: "11111111-1111-4111-8111-111111111111",
      worker_id: "22222222-2222-4222-8222-222222222222",
      worker_code: "NLD-0009002",
      app_user_id: "33333333-3333-4333-8333-333333333333",
      display_name: "Nguyễn Tự Đăng Ký",
      cccd_masked: null,
      cccd_last4: null,
      login_username: "tu.dang.ky",
      account_origin: "SELF_REGISTERED",
      registration_phone: "0912345678",
      referral_code: "GT-ABCD2345",
      account_state: "ACTIVE",
      activated_at: "2027-01-02T08:00:00Z",
      must_change_password: false,
      password_changed_at: null,
      verified_episode_count: 0,
      version: 1,
    };
    const serverProfile = projectWorkerPortalProfile(profileRaw);
    assert.ok(serverProfile);
    assert.equal(serverProfile.cccd_masked, null);
    assert.equal(serverProfile.cccd_last4, null);
    assert.equal(serverProfile.account_origin, "SELF_REGISTERED");

    const clientProfile = projectWorkerPortalProfileResponse({ ok: true, profile: profileRaw });
    assert.ok(clientProfile);
    assert.equal(clientProfile.cccd_masked, null);
    assert.equal(clientProfile.registration_phone, "0912345678");

    const correctionRaw = {
      ok: true,
      worker_account_id: "11111111-1111-4111-8111-111111111111",
      cccd_masked: "********2345",
      cccd_last4: "2345",
      previous_cccd_masked: null,
      identity_status: "PENDING_VERIFICATION",
      preserved_verified_link_count: 0,
      version: 2,
    };
    const serverCorrection = projectWorkerCorrectCccd(correctionRaw);
    assert.ok(serverCorrection);
    assert.equal(serverCorrection.previous_cccd_masked, null);
    assert.equal(serverCorrection.identity_status, "PENDING_VERIFICATION");

    const clientCorrection = projectWorkerAdminCorrectCccdResponse({
      ok: true,
      correction: correctionRaw,
    });
    assert.ok(clientCorrection);
    assert.equal(clientCorrection.previous_cccd_masked, null);

    const refBi = projectWorkerReferralBiItem({
      referral_id: "11111111-1111-4111-8111-111111111111",
      crm_contact_id: null,
      crm_care_cycle_id: null,
      application_id: null,
      referred_by_worker_account_id: "22222222-2222-4222-8222-222222222222",
      referred_by_worker_id: "33333333-3333-4333-8333-333333333333",
      referred_by_worker_name: "Nguyễn Tự Đăng Ký",
      referred_by_worker_code: "NLD-0009002",
      referred_by_account_origin: "SELF_REGISTERED",
      referred_by_registration_phone: "0912345678",
      referred_by_login_username: "tu.dang.ky",
      referred_by_cccd_masked: null,
      referred_by_cccd_last4: null,
      referral_code_used: "GT-ABCD2345",
      candidate_name: "Bạn Bè",
      candidate_phone_masked: "******4321",
      source_mode: "DIRECT_FORM",
      brief_id: null,
      project_id: null,
      project_name: null,
      job_title: null,
      progress_status: "SUBMITTED",
      note: null,
      created_at: "2027-01-02T08:00:00Z",
      updated_at: "2027-01-02T08:00:00Z",
    });
    assert.ok(refBi);
    assert.equal(refBi.referred_by_account_origin, "SELF_REGISTERED");
    assert.equal(refBi.referred_by_registration_phone, "0912345678");
    assert.equal(refBi.referred_by_cccd_masked, null);

    const searchRes = projectWorkerSearchResult({
      items: [
        {
          worker_id: "11111111-1111-4111-8111-111111111111",
          worker_code: "NLD-0009002",
          identity_status: "LEGACY_UNVERIFIED",
          display_name: "Nguyễn Tự Đăng Ký",
          date_of_birth: null,
          gender: null,
          phone: "0912345678",
          address: null,
          national_id_kind: null,
          national_id_masked: null,
          national_id: null,
          cccd_ref: null,
          version: 1,
          cccd_locked: false,
          worker_account_id: "22222222-2222-4222-8222-222222222222",
          worker_account_linked: true,
          worker_account_state: "EXISTS",
          worker_account_origin: "SELF_REGISTERED",
          worker_registration_phone: "0912345678",
          worker_login_username: "tu.dang.ky",
          worker_account_has_cccd: false,
          episode_count: 0,
          matched_via: "PHONE",
          matched_entry_id: null,
          created_at: "2027-01-02T08:00:00Z",
          updated_at: "2027-01-02T08:00:00Z",
        },
      ],
      total: 1,
      page_size: 25,
      offset: 0,
    });
    assert.ok(searchRes);
    assert.equal(searchRes.items[0].worker_account_origin, "SELF_REGISTERED");
    assert.equal(searchRes.items[0].worker_account_has_cccd, false);

    // Must-fix #1 regression: entry & profile account status projectors accept cccd_masked: null
    const existingNullCccdAccount = {
      worker_account_id: "22222222-2222-4222-8222-222222222222",
      worker_id: "11111111-1111-4111-8111-111111111111",
      app_user_id: "33333333-3333-4333-8333-333333333333",
      display_name: "Nguyễn Tự Đăng Ký",
      login_username: "tu.dang.ky",
      account_origin: "SELF_REGISTERED",
      registration_phone: "0912345678",
      cccd_masked: null,
      cccd_last4: null,
      account_state: "ACTIVE",
      must_change_password: false,
      activated_at: "2027-01-02T08:00:00Z",
      password_changed_at: null,
      locked_at: null,
      lock_reason: null,
      version: 1,
      verified_episode_count: 0,
    };
    const profileStatusRaw = {
      worker_id: "11111111-1111-4111-8111-111111111111",
      worker_code: "NLD-0009002",
      profile_version: 1,
      identity_status: "LEGACY_UNVERIFIED",
      display_name: "Nguyễn Tự Đăng Ký",
      cccd_masked: null,
      cccd_last4: null,
      cccd_valid: false,
      ui_state: "ALREADY_CREATED",
      can_provision: false,
      can_manage_username: true,
      account_linked: true,
      reconciliation_reasons: ["MISSING_CCCD"],
      eligible_episode_count: 0,
      verified_episode_count: 0,
      existing_account: existingNullCccdAccount,
    };
    const serverProfileStatus = projectProfileWorkerAccountStatus(profileStatusRaw);
    assert.ok(serverProfileStatus);
    assert.equal(serverProfileStatus.cccd_masked, null);
    assert.equal(serverProfileStatus.existing_account?.cccd_masked, null);
    const clientProfileStatus = projectWorkerProfileStatusResponse({
      ok: true,
      status: profileStatusRaw,
    });
    assert.ok(clientProfileStatus);
    assert.equal(clientProfileStatus.cccd_masked, null);
    assert.equal(clientProfileStatus.existing_account?.cccd_masked, null);

    const entryStatusRaw = {
      entry_id: "44444444-4444-4444-8444-444444444444",
      entry_version: 1,
      worker_id: "11111111-1111-4111-8111-111111111111",
      worker_code: "NLD-0009002",
      profile_version: 1,
      identity_status: "LEGACY_UNVERIFIED",
      display_name: "Nguyễn Tự Đăng Ký",
      project_id: "PRJ1",
      employee_code: "hrp-2027-000001",
      cccd_masked: null,
      cccd_last4: null,
      cccd_valid: false,
      ui_state: "ALREADY_CREATED",
      can_provision: false,
      can_manage_username: true,
      entry_linked: true,
      reconciliation_reasons: ["MISSING_CCCD"],
      existing_account: existingNullCccdAccount,
      links: [],
    };
    const serverEntryStatus = projectEntryWorkerAccountStatus(entryStatusRaw);
    assert.ok(serverEntryStatus);
    assert.equal(serverEntryStatus.cccd_masked, null);
    const clientEntryStatus = projectWorkerEntryStatusResponse({
      ok: true,
      status: entryStatusRaw,
    });
    assert.ok(clientEntryStatus);
    assert.equal(clientEntryStatus.cccd_masked, null);

    // Regression: worker_identity_list_workers_filtered returns 5 new worker_account_* keys in #425
    const baseDirectoryRow = {
      entry_id: "44444444-4444-4444-8444-444444444444",
      entry_version: 1,
      submission_state: "SUBMITTED",
      employee_code: "hrp-2027-000001",
      display_name: "Nguyễn Tự Đăng Ký",
      project_id: "PRJ1",
      project_display: "Dự án 1",
      first_work_date: "2027-01-02",
      labor_type: "CHINH_THUC",
      labor_type_display: "Chính thức",
      employment_status: "ON",
      recruiter_id: "55555555-5555-4555-8555-555555555555",
      recruiter_display: "Tuyển dụng A",
      worker_profile_version: 1,
      worker_account_linked: true,
      can_reset_worker_password: true,
      cccd_locked: true,
      worker_account_state: "EXISTS",
      payment: null,
      pending_request: null,
      last_decision: null,
      is_project_manager: false,
      allowed_actions: {
        view: true,
        view_pii: true,
        view_payment: true,
        propose_change: false,
        propose_change_code: "NOT_PROJECT_MANAGER",
        direct_edit: true,
      },
    };
    const selfRegDirRow = projectWorkerDirectoryRow({
      ...baseDirectoryRow,
      worker_account_id: "22222222-2222-4222-8222-222222222222",
      worker_account_origin: "SELF_REGISTERED",
      worker_registration_phone: "0912345678",
      worker_login_username: "tu.dang.ky",
      worker_account_has_cccd: false,
    });
    assert.ok(selfRegDirRow);
    assert.equal(selfRegDirRow.worker_account_id, "22222222-2222-4222-8222-222222222222");
    assert.equal(selfRegDirRow.worker_account_origin, "SELF_REGISTERED");
    assert.equal(selfRegDirRow.worker_registration_phone, "0912345678");
    assert.equal(selfRegDirRow.worker_login_username, "tu.dang.ky");
    assert.equal(selfRegDirRow.worker_account_has_cccd, false);

    const nullAccountDirRow = projectWorkerDirectoryRow({
      ...baseDirectoryRow,
      worker_account_linked: false,
      can_reset_worker_password: false,
      cccd_locked: false,
      worker_account_state: "AVAILABLE",
      worker_account_id: null,
      worker_account_origin: null,
      worker_registration_phone: null,
      worker_login_username: null,
      worker_account_has_cccd: null,
    });
    assert.ok(nullAccountDirRow);
    assert.equal(nullAccountDirRow.worker_account_id, null);
    assert.equal(nullAccountDirRow.worker_account_has_cccd, null);
  });
});

describe("route wiring and UI contract checks", () => {
  it("wires POST /api/public/worker-register route and UI components cleanly without hardcoded brand strings", () => {
    const routeSrc = readRel("src/app/api/public/worker-register/route.ts");
    assert.match(routeSrc, /worker_account_self_register_begin/);
    assert.match(routeSrc, /worker_account_self_register_finalize/);
    assert.match(routeSrc, /worker_account_self_register_fail/);
    assert.match(routeSrc, /email_confirm:\s*true/);
    assert.match(routeSrc, /deleteUser/);
    assert.match(routeSrc, /defaultWorkerRegisterRateLimiter/);
    assert.match(routeSrc, /resolvePortalHostRole/);

    const regFormSrc = readRel("src/components/auth/worker-register-form.tsx");
    assert.match(regFormSrc, /\/api\/public\/worker-register/);
    assert.match(regFormSrc, /\/worker\/referrals\?welcome=1/);
    assert.match(regFormSrc, /\/chinh-sach-bao-mat/);
    assert.match(regFormSrc, /Bằng việc bấm Đăng ký, bạn đồng ý với/);
    assert.doesNotMatch(regFormSrc, /type="checkbox"/);
    assert.doesNotMatch(regFormSrc, /HRPartner|HRP Việt Nam/i);

    const referralsWsSrc = readRel("src/components/worker-portal/worker-referrals-workspace.tsx");
    assert.match(referralsWsSrc, /worker-referral-welcome-banner/);

    const internalRefsSrc = readRel("src/components/worker-referrals/internal-worker-referrals-workspace.tsx");
    assert.match(internalRefsSrc, /SELF_REGISTERED/);
    assert.match(internalRefsSrc, /Tự đăng ký/);
    assert.match(internalRefsSrc, /referred_by_registration_phone/);

    const opsSrc = readRel("src/components/direct-entry/worker-operations.tsx");
    assert.match(opsSrc, /Tự đăng ký/);
    assert.match(opsSrc, /Chưa cập nhật CCCD/);

    const provCtrlSrc = readRel("src/components/direct-entry/worker-account-provision-control.tsx");
    assert.match(provCtrlSrc, /submitAdminCorrectWorkerCccd/);
    assert.match(provCtrlSrc, /Tự đăng ký/);
    assert.match(provCtrlSrc, /Chưa cập nhật CCCD/);
    assert.match(provCtrlSrc, /Bổ sung CCCD/);
  });
});

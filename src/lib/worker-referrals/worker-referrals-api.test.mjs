import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  handleBiListReferrals,
  handleWorkerCreateReferral,
  handleWorkerGetReferrals,
} from "./api.ts";
import { parseWorkerCreateReferralBody } from "./contract.ts";

const WORKER_SUB = "11111111-1111-4111-8111-111111111111";
const WORKER_UID = "22222222-2222-4222-8222-222222222222";
const WORKER_ACC_ID = "33333333-3333-4333-8333-333333333333";
const STAFF_SUB = "44444444-4444-4444-8444-444444444444";
const STAFF_UID = "55555555-5555-4555-8555-555555555555";
const BRIEF_ID = "66666666-6666-4666-8666-666666666666";
const REFERRAL_ID = "77777777-7777-4777-8777-777777777777";

function workerSession() {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: WORKER_SUB,
        app_user_id: WORKER_UID,
        display_name: "Cong Nhan Test",
        enabled: true,
        capabilities: [],
        scopes: [],
        allowed_worker_tabs: [],
        worker_account: {
          worker_account_id: WORKER_ACC_ID,
          cccd_masked: "********0301",
          cccd_last4: "0301",
          display_name: "Cong Nhan Test",
          must_change_password: false,
          account_state: "ACTIVE",
          activated_at: "2026-12-01T00:00:00.000Z",
          verified_episode_count: 2,
        },
      },
    },
  });
}

function staffSession() {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: STAFF_SUB,
        app_user_id: STAFF_UID,
        display_name: "CRM Agent",
        enabled: true,
        capabilities: [],
        scopes: [],
        allowed_worker_tabs: [],
      },
    },
  });
}

function sampleReferralItem(overrides = {}) {
  return {
    referral_id: REFERRAL_ID,
    source_mode: "DIRECT_FORM",
    candidate_name: "Pham Van Ban",
    candidate_phone_masked: "09****5678",
    brief_id: BRIEF_ID,
    job_title: "Cong nhan lap rap dien tu",
    project_id: "prj_alpha",
    project_name: "Du an Alpha",
    progress_status: "SUBMITTED",
    note: "Ban cung que",
    created_at: "2026-12-16T05:00:00.000Z",
    updated_at: "2026-12-16T05:00:00.000Z",
    ...overrides,
  };
}

describe("Worker Job Referrals API", () => {
  it("parses and normalizes VN phone, name, optional brief_id, note, and rejects invalid inputs", () => {
    const ok = parseWorkerCreateReferralBody(
      {
        candidate_name: "  Nguyen   Van   Ban  ",
        candidate_phone: "+84 912-345-678",
        brief_id: BRIEF_ID,
        note: "Ban than muon lam ca ngay",
      },
      "ref-parse-0000000001",
    );
    assert.equal(ok.ok, true);
    assert.equal(ok.value.candidate_name, "Nguyen Van Ban");
    assert.equal(ok.value.candidate_phone, "0912345678");
    assert.equal(ok.value.brief_id, BRIEF_ID);
    assert.equal(ok.value.note, "Ban than muon lam ca ngay");

    const badPhone = parseWorkerCreateReferralBody(
      { candidate_name: "Nguyen Van A", candidate_phone: "12345" },
      "ref-parse-0000000002",
    );
    assert.equal(badPhone.ok, false);
    assert.equal(badPhone.code, "WORKER_REFERRAL_INVALID_INPUT");

    const badIdem = parseWorkerCreateReferralBody(
      { candidate_name: "Nguyen Van A", candidate_phone: "0912345678" },
      "short",
    );
    assert.equal(badIdem.ok, false);
    assert.equal(badIdem.code, "WORKER_REFERRAL_IDEMPOTENCY_INVALID");
  });

  it("handles GET /api/worker/referrals with canonical & preview share_base_url and exact top-level wire keys", async () => {
    const repository = {
      getWorkerReferrals: async () => ({
        ok: true,
        data: {
          worker_account_id: WORKER_ACC_ID,
          referral_code: "GT-ABCD2345",
          counts: { total: 1, submitted: 1, contacting: 0, hired: 0, not_eligible: 0 },
          total: 1,
          limit: 30,
          offset: 0,
          items: [sampleReferralItem()],
          active_jobs: [
            {
              brief_id: BRIEF_ID,
              public_slug: "cong-nhan-dien-tu-alpha",
              job_title: "Cong nhan lap rap dien tu",
              project_id: "prj_alpha",
              project_name: "Du an Alpha",
            },
          ],
        },
      }),
    };

    const res = await handleWorkerGetReferrals(
      new Request("https://hrpartner.vn/api/worker/referrals?limit=20&offset=0", {
        headers: { host: "hrpartner.vn" },
      }),
      "true",
      { resolveSession: workerSession(), repository },
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.deepEqual(Object.keys(json).sort(), [
      "active_jobs",
      "counts",
      "items",
      "limit",
      "offset",
      "referral_code",
      "share_base_url",
      "total",
      "worker_account_id",
    ]);
    assert.equal(json.share_base_url, "https://hrpartner.vn");
    assert.equal(json.referral_code, "GT-ABCD2345");

    // Explicit shareBaseUrl override (e.g. UAT x-ai.click) strips trailing slash
    const resOverride = await handleWorkerGetReferrals(
      new Request("https://x-ai.click/api/worker/referrals"),
      "true",
      { resolveSession: workerSession(), repository, shareBaseUrl: "https://x-ai.click/" },
    );
    assert.equal((await resOverride.json()).share_base_url, "https://x-ai.click");

    // Staff account denied on worker referrals route
    const staffDenied = await handleWorkerGetReferrals(
      new Request("https://hrpartner.vn/api/worker/referrals"),
      "true",
      { resolveSession: staffSession(), repository },
    );
    assert.equal(staffDenied.status, 403);
    assert.equal((await staffDenied.json()).code, "WORKER_FORBIDDEN");
  });

  it("handles POST /api/worker/referrals (201, 200 replay, 422 self, 409 duplicate, 403 CSRF, 400 authority header)", async () => {
    let nextOutcome = { ok: true, data: { idempotent_replay: false, referral: sampleReferralItem() } };
    const repository = {
      createWorkerReferral: async () => nextOutcome,
    };

    const makeReq = (body, headers = {}) =>
      new Request("https://hrpartner.vn/api/worker/referrals", {
        method: "POST",
        headers: {
          origin: "https://hrpartner.vn",
          host: "hrpartner.vn",
          "content-type": "application/json",
          "idempotency-key": "ref-api-create-00001",
          ...headers,
        },
        body: JSON.stringify(body),
      });

    // 201 Created
    const res201 = await handleWorkerCreateReferral(
      makeReq({ candidate_name: "Pham Van Ban", candidate_phone: "0912345678", brief_id: BRIEF_ID }),
      "true",
      { resolveSession: workerSession(), repository },
    );
    assert.equal(res201.status, 201);
    assert.deepEqual(Object.keys(await res201.json()).sort(), ["idempotent_replay", "referral"]);

    // 200 Replay
    nextOutcome = { ok: true, data: { idempotent_replay: true, referral: sampleReferralItem() } };
    const res200 = await handleWorkerCreateReferral(
      makeReq({ candidate_name: "Pham Van Ban", candidate_phone: "0912345678", brief_id: BRIEF_ID }),
      "true",
      { resolveSession: workerSession(), repository },
    );
    assert.equal(res200.status, 200);

    // 422 Self-referral
    nextOutcome = { ok: false, code: "WORKER_REFERRAL_SELF_FORBIDDEN" };
    const resSelf = await handleWorkerCreateReferral(
      makeReq({ candidate_name: "Chinh Toi", candidate_phone: "0988000301" }),
      "true",
      { resolveSession: workerSession(), repository },
    );
    assert.equal(resSelf.status, 422);
    assert.equal((await resSelf.json()).code, "WORKER_REFERRAL_SELF_FORBIDDEN");

    // 409 30-day duplicate
    nextOutcome = { ok: false, code: "WORKER_REFERRAL_DUPLICATE_ACTIVE" };
    const resDup = await handleWorkerCreateReferral(
      makeReq({ candidate_name: "Pham Van Ban", candidate_phone: "0912345678" }),
      "true",
      { resolveSession: workerSession(), repository },
    );
    assert.equal(resDup.status, 409);
    assert.equal((await resDup.json()).code, "WORKER_REFERRAL_DUPLICATE_ACTIVE");

    // 403 CSRF
    const resCsrf = await handleWorkerCreateReferral(
      makeReq({ candidate_name: "Pham Van Ban", candidate_phone: "0912345678" }, { origin: "https://evil.example" }),
      "true",
      { resolveSession: workerSession(), repository },
    );
    assert.equal(resCsrf.status, 403);
    assert.equal((await resCsrf.json()).code, "CSRF_REJECTED");

    // 400 Authority header
    const resAuthHdr = await handleWorkerCreateReferral(
      makeReq({ candidate_name: "Pham Van Ban", candidate_phone: "0912345678" }, { "x-worker-account-id": WORKER_ACC_ID }),
      "true",
      { resolveSession: workerSession(), repository },
    );
    assert.equal(resAuthHdr.status, 400);
    assert.equal((await resAuthHdr.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  });

  it("handles GET /api/worker-referrals filters, RBAC 403, and worker-account rejection", async () => {
    let capturedFilter = null;
    let nextOutcome = {
      ok: true,
      data: {
        total: 1,
        limit: 20,
        offset: 0,
        counts: { total: 1, submitted: 1, contacting: 0, hired: 0, not_eligible: 0 },
        items: [],
      },
    };
    const repository = {
      listBiReferrals: async (input) => {
        capturedFilter = input;
        return nextOutcome;
      },
    };

    const okRes = await handleBiListReferrals(
      new Request(
        "https://bi.hrpartner.vn/api/worker-referrals?status=SUBMITTED&source_mode=REFERRAL_LINK&project_id=prj_alpha&search=Pham&limit=20&offset=0",
      ),
      "true",
      { resolveSession: staffSession(), repository },
    );
    assert.equal(okRes.status, 200);
    assert.equal(capturedFilter.status, "SUBMITTED");
    assert.equal(capturedFilter.source_mode, "REFERRAL_LINK");
    assert.equal(capturedFilter.project_id, "prj_alpha");
    assert.equal(capturedFilter.search, "Pham");
    assert.deepEqual(Object.keys(await okRes.json()).sort(), ["counts", "items", "limit", "offset", "total"]);

    // Worker account calling internal BI route -> 403 WORKER_REFERRAL_FORBIDDEN
    const workerRes = await handleBiListReferrals(
      new Request("https://bi.hrpartner.vn/api/worker-referrals"),
      "true",
      { resolveSession: workerSession(), repository },
    );
    assert.equal(workerRes.status, 403);
    assert.equal((await workerRes.json()).code, "WORKER_REFERRAL_FORBIDDEN");

    // Unauthorized staff (e.g., PM without CRM/HR role) -> 403
    nextOutcome = { ok: false, code: "WORKER_REFERRAL_FORBIDDEN" };
    const forbidRes = await handleBiListReferrals(
      new Request("https://bi.hrpartner.vn/api/worker-referrals"),
      "true",
      { resolveSession: staffSession(), repository },
    );
    assert.equal(forbidRes.status, 403);
    assert.equal((await forbidRes.json()).code, "WORKER_REFERRAL_FORBIDDEN");
  });
});

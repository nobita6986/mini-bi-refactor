import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  MAX_CRM_JSON_BYTES,
  handleDeleteCrmPreset,
  handleGetCrmAccess,
  handleGetCrmAnalytics,
  handleGetCrmCampaigns,
  handleGetCrmCatalogs,
  handleGetCrmLeadDetail,
  handleGetCrmLeads,
  handleGetCrmOffboarding,
  handleGetCrmPolicy,
  handleGetCrmReconcile,
  handleGetCrmTags,
  handleGetCrmToday,
  handlePatchCrmPolicy,
  handlePostCrmAppointment,
  handlePostCrmAssign,
  handlePostCrmAttempt,
  handlePostCrmCampaigns,
  handlePostCrmConvertTier1,
  handlePostCrmLeadTags,
  handlePostCrmLeads,
  handlePostCrmOffboardingEnqueue,
  handlePostCrmPhoneCheck,
  handlePostCrmPresets,
  handlePostCrmResolveReconcile,
  handlePostCrmTags,
} from "./crm-api.ts";
import { createCrmRepository, mapCrmRpcError } from "./crm-repository.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const CYCLE_ID = "33333333-3333-4333-8333-333333333333";
const CONV_ID = "44444444-4444-4444-8444-444444444444";
const PRESET_ID = "55555555-5555-4555-8555-555555555555";
const TAG_ID = "66666666-6666-4666-8666-666666666666";

function makeInternalSession(overrides = {}) {
  return {
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: APP_USER_ID,
        display_name: "MKT Agent",
        enabled: true,
        capabilities: [],
        scopes: [],
        self_recruiter_suggestion: null,
        session: { provider: "supabase", verification: "getUser", authenticated_at: null },
        ...overrides,
      },
    },
  };
}

function makeDeps(rpcHandler, sessionOverrides = {}) {
  const calls = [];
  const repository = createCrmRepository(async (fn, args) => {
    calls.push({ fn, args });
    return rpcHandler(fn, args);
  });
  return {
    calls,
    dependencies: {
      resolveSession: async () => makeInternalSession(sessionOverrides),
      repository,
    },
  };
}

function makeRequest(urlPath, options = {}) {
  const method = options.method ?? "GET";
  const headers = {
    ...(method !== "GET"
      ? {
          origin: "https://bi.local",
          host: "bi.local",
          "content-type": "application/json",
          "idempotency-key": "idem-crm-test-1",
        }
      : {}),
    ...(options.headers ?? {}),
  };
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) delete headers[k];
  }
  const body =
    options.rawBody !== undefined
      ? options.rawBody
      : options.body !== undefined
        ? JSON.stringify(options.body)
        : undefined;
  return new Request(`https://bi.local${urlPath}`, { method, headers, body });
}

test("CRM API enforces DIRECT_ENTRY_API_ENABLED, disallowed headers, CSRF origin, and Cache-Control: private, no-store", async () => {
  const { dependencies } = makeDeps(async () => ({ data: {}, error: null }));

  const disabledRes = await handleGetCrmToday(makeRequest("/api/crm/today"), "false", dependencies);
  assert.equal(disabledRes.status, 404);
  assert.equal(disabledRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await disabledRes.json(), { ok: false, code: "NOT_FOUND" });

  const headerRes = await handleGetCrmToday(
    makeRequest("/api/crm/today", { headers: { "x-app-user-id": APP_USER_ID } }),
    "true",
    dependencies,
  );
  assert.equal(headerRes.status, 403);
  assert.deepEqual(await headerRes.json(), { ok: false, code: "DISALLOWED_AUTHORITY_HEADER" });

  const csrfRes = await handlePostCrmLeads(
    makeRequest("/api/crm/leads", {
      method: "POST",
      headers: { origin: "https://evil.example", host: "bi.local" },
      body: { full_name: "An", phone: "0912345678" },
    }),
    "true",
    dependencies,
  );
  assert.equal(csrfRes.status, 403);
  assert.deepEqual(await csrfRes.json(), { ok: false, code: "CSRF_ORIGIN_MISMATCH" });
});

test("CRM API fails closed for unauthenticated, partner, worker, disabled, and oversized/invalid payloads", async () => {
  const { dependencies: unauthDeps } = makeDeps(async () => ({ data: {}, error: null }));
  unauthDeps.resolveSession = async () => ({ actor: { ok: false, reason: "UNAUTHENTICATED" } });
  const unauthRes = await handleGetCrmAccess(makeRequest("/api/crm/access"), "true", unauthDeps);
  assert.equal(unauthRes.status, 401);
  assert.deepEqual(await unauthRes.json(), { ok: false, code: "UNAUTHENTICATED" });

  for (const badActor of [
    { enabled: false },
    { partner_account: { partner_kind: "VENDOR", partner_id: "v1", account_state: "ACTIVE", must_change_password: false } },
    { worker_account: { cccd_masked: "********1234", cccd_last4: "1234", account_state: "ACTIVE", must_change_password: false, verified_episode_count: 1 } },
  ]) {
    const { dependencies } = makeDeps(async () => ({ data: {}, error: null }), badActor);
    const res = await handleGetCrmAccess(makeRequest("/api/crm/access"), "true", dependencies);
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { ok: false, code: "ACTOR_NOT_AVAILABLE" });
  }

  const { dependencies } = makeDeps(async () => ({ data: {}, error: null }));
  const tooLarge = await handlePostCrmLeads(
    makeRequest("/api/crm/leads", {
      method: "POST",
      rawBody: JSON.stringify({ full_name: "x".repeat(MAX_CRM_JSON_BYTES + 100), phone: "0912345678" }),
    }),
    "true",
    dependencies,
  );
  assert.equal(tooLarge.status, 413);
  assert.deepEqual(await tooLarge.json(), { ok: false, code: "PAYLOAD_TOO_LARGE" });

  const invalidJson = await handlePostCrmLeads(
    makeRequest("/api/crm/leads", { method: "POST", rawBody: "{bad" }),
    "true",
    dependencies,
  );
  assert.equal(invalidJson.status, 400);
  assert.deepEqual(await invalidJson.json(), { ok: false, code: "INVALID_JSON" });
});

test("mapCrmRpcError maps PT400/22023 -> 400, PT403/42501 -> 403, P0002 -> 404, PT409 -> 409", async () => {
  assert.equal(mapCrmRpcError({ code: "PT400", message: "CRM_VALIDATION_ERROR" }), "CRM_VALIDATION_ERROR");
  assert.equal(mapCrmRpcError({ code: "22023", message: "bad input" }), "CRM_VALIDATION_ERROR");
  assert.equal(mapCrmRpcError({ code: "PT403", message: "CRM_FORBIDDEN" }), "CRM_FORBIDDEN");
  assert.equal(mapCrmRpcError({ code: "PT403", message: "CRM_SELF_CLAIM_DISABLED" }), "CRM_SELF_CLAIM_DISABLED");
  assert.equal(mapCrmRpcError({ code: "42501", message: "permission denied" }), "ACTOR_NOT_AVAILABLE");
  assert.equal(mapCrmRpcError({ code: "P0002", message: "CARE_CYCLE_NOT_FOUND" }), "CARE_CYCLE_NOT_FOUND");
  assert.equal(mapCrmRpcError({ code: "PT409", message: "VERSION_CONFLICT" }), "VERSION_CONFLICT");
  assert.equal(mapCrmRpcError({ code: "PT409", message: "WORKER_IDENTITY_REVIEW_REQUIRED" }), "WORKER_IDENTITY_REVIEW_REQUIRED");
  assert.equal(mapCrmRpcError({ code: "PT400", message: "SYSTEM_TAG_CODE_IMMUTABLE" }), "SYSTEM_TAG_CODE_IMMUTABLE");

  const { dependencies } = makeDeps(async () => ({
    data: null,
    error: { code: "PT409", message: "VERSION_CONFLICT" },
  }));
  const res = await handlePostCrmAttempt(
    makeRequest(`/api/crm/leads/${CYCLE_ID}/attempts`, {
      method: "POST",
      body: { expected_version: 1, channel: "CALL", outcome_code: "NO_ANSWER" },
    }),
    CYCLE_ID,
    "true",
    dependencies,
  );
  assert.equal(res.status, 409);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  const errPayload = await res.json();
  assert.deepEqual(errPayload, { ok: false, code: "VERSION_CONFLICT" });
  assert.equal("error" in errPayload, false);

  const { dependencies: forbiddenDeps } = makeDeps(async () => ({
    data: null,
    error: { code: "PT403", message: "CRM_FORBIDDEN" },
  }));
  const forbiddenRes = await handleGetCrmLeads(makeRequest("/api/crm/leads"), "true", forbiddenDeps);
  assert.equal(forbiddenRes.status, 403);
  assert.deepEqual(await forbiddenRes.json(), { ok: false, code: "CRM_FORBIDDEN" });
});

test("all 25 CRM handlers invoke the exact expected Gói 1 & Gói 2 RPCs with server-trusted actor refs", async () => {
  const { calls, dependencies } = makeDeps(async (fn) => {
    if (fn === "crm_resolve_actor_access") {
      return {
        data: {
          can_access: true,
          is_full_admin: false,
          roles: ["CRM_MANAGER"],
          can_operate_leads: true,
          can_self_claim_queue: true,
          can_manage_crm: true,
          can_admin_crm: false,
          can_view_bod_analytics: true,
          actor_person_id: null,
        },
        error: null,
      };
    }
    if (fn === "crm_create_manual_lead_v1") {
      return { data: { care_cycle_id: CYCLE_ID, replayed: false }, error: null };
    }
    if (fn === "crm_record_contact_attempt_v1") {
      return { data: { attempt_id: TAG_ID, replayed: true }, error: null };
    }
    return { data: { ok_stub: true }, error: null };
  });

  assert.equal((await handleGetCrmAccess(makeRequest("/api/crm/access"), "true", dependencies)).status, 200);
  assert.equal((await handleGetCrmCatalogs(makeRequest("/api/crm/catalogs"), "true", dependencies)).status, 200);
  assert.equal((await handleGetCrmToday(makeRequest("/api/crm/today"), "true", dependencies)).status, 200);
  assert.equal(
    (await handleGetCrmLeads(
      makeRequest(`/api/crm/leads?tag_ids=${TAG_ID}&schedule_filter=TODAY&page=1`),
      "true",
      dependencies,
    )).status,
    200,
  );
  const createLeadRes = await handlePostCrmLeads(
    makeRequest("/api/crm/leads", {
      method: "POST",
      body: { full_name: "Nguyễn Văn An", phone: "0912345678" },
    }),
    "true",
    dependencies,
  );
  assert.equal(createLeadRes.status, 201);

  assert.equal(
    (await handlePostCrmPhoneCheck(
      makeRequest("/api/crm/leads/phone-check", {
        method: "POST",
        headers: { "idempotency-key": undefined },
        body: { phone: "+84 912 345 678" },
      }),
      "true",
      dependencies,
    )).status,
    200,
  );
  const phoneCheckCsrf = await handlePostCrmPhoneCheck(
    makeRequest("/api/crm/leads/phone-check", {
      method: "POST",
      headers: { origin: "https://evil.example", host: "bi.local" },
      body: { phone: "0912345678" },
    }),
    "true",
    dependencies,
  );
  assert.equal(phoneCheckCsrf.status, 403);
  assert.equal(
    (await handlePostCrmAssign(
      makeRequest("/api/crm/leads/assign", { method: "POST", body: { action: "CLAIM", claim_count: 2 } }),
      "true",
      dependencies,
    )).status,
    200,
  );
  assert.equal(
    (await handlePostCrmLeadTags(
      makeRequest("/api/crm/leads/tags", {
        method: "POST",
        body: { care_cycle_ids: [CYCLE_ID], tag_ids: [TAG_ID], mode: "ADD" },
      }),
      "true",
      dependencies,
    )).status,
    200,
  );
  assert.equal(
    (await handleGetCrmLeadDetail(makeRequest(`/api/crm/leads/${CYCLE_ID}`), CYCLE_ID, "true", dependencies)).status,
    200,
  );
  const replayedAttemptRes = await handlePostCrmAttempt(
    makeRequest(`/api/crm/leads/${CYCLE_ID}/attempts`, {
      method: "POST",
      body: { expected_version: 1, channel: "CALL", outcome_code: "NO_ANSWER" },
    }),
    CYCLE_ID,
    "true",
    dependencies,
  );
  assert.equal(replayedAttemptRes.status, 200);

  assert.equal(
    (await handlePostCrmAppointment(
      makeRequest(`/api/crm/leads/${CYCLE_ID}/appointments`, {
        method: "POST",
        body: { appointment_kind: "INTERVIEW", scheduled_at: "2026-12-10T09:00:00Z" },
      }),
      CYCLE_ID,
      "true",
      dependencies,
    )).status,
    200,
  );
  assert.equal(
    (await handlePostCrmConvertTier1(
      makeRequest(`/api/crm/leads/${CYCLE_ID}/convert-tier1`, {
        method: "POST",
        body: { cccd: "001200012345", display_name: "Nguyễn Văn An" },
      }),
      CYCLE_ID,
      "true",
      dependencies,
    )).status,
    200,
  );
  assert.equal((await handleGetCrmOffboarding(makeRequest("/api/crm/offboarding"), "true", dependencies)).status, 200);
  assert.equal(
    (await handlePostCrmOffboardingEnqueue(
      makeRequest("/api/crm/offboarding/enqueue", { method: "POST", body: { entry_ids: [CYCLE_ID] } }),
      "true",
      dependencies,
    )).status,
    200,
  );
  assert.equal((await handleGetCrmReconcile(makeRequest("/api/crm/reconcile"), "true", dependencies)).status, 200);
  assert.equal(
    (await handlePostCrmResolveReconcile(
      makeRequest(`/api/crm/reconcile/${CONV_ID}/resolve`, {
        method: "POST",
        body: { expected_version: 1, decision: "REJECT", reason: "Không đúng ứng viên" },
      }),
      CONV_ID,
      "true",
      dependencies,
    )).status,
    200,
  );
  assert.equal((await handleGetCrmPolicy(makeRequest("/api/crm/policy"), "true", dependencies)).status, 200);
  assert.equal(
    (await handlePatchCrmPolicy(
      makeRequest("/api/crm/policy", {
        method: "PATCH",
        body: {
          expected_version: 1,
          lead_protection_window_days: 30,
          appointment_protection_grace_days: 7,
          handoff_auto_match_days: 7,
          unworked_reclaim_hours: 24,
          default_offboarding_cooldown_days: 14,
          recare_cooldown_after_closed_cycle_days: 30,
          excluded_leave_reason_keywords: ["sa thải"],
          allow_agent_self_claim_queue: true,
        },
      }),
      "true",
      dependencies,
    )).status,
    200,
  );
  assert.equal(
    (await handlePostCrmPresets(
      makeRequest("/api/crm/presets", {
        method: "POST",
        body: { name: "Của tôi", scope_kind: "PERSONAL", filter_payload: {} },
      }),
      "true",
      dependencies,
    )).status,
    200,
  );
  assert.equal(
    (await handleDeleteCrmPreset(
      makeRequest(`/api/crm/presets/${PRESET_ID}?expected_version=1`, { method: "DELETE" }),
      PRESET_ID,
      "true",
      dependencies,
    )).status,
    200,
  );
  assert.equal((await handleGetCrmCampaigns(makeRequest("/api/crm/campaigns"), "true", dependencies)).status, 200);
  assert.equal(
    (await handlePostCrmCampaigns(
      makeRequest("/api/crm/campaigns", { method: "POST", body: { code: "C1", name: "Chiến dịch 1" } }),
      "true",
      dependencies,
    )).status,
    200,
  );
  assert.equal((await handleGetCrmTags(makeRequest("/api/crm/tags"), "true", dependencies)).status, 200);
  assert.equal(
    (await handlePostCrmTags(
      makeRequest("/api/crm/tags", { method: "POST", body: { code: "TAG_NEW", label: "Nhãn mới", color_key: "sky" } }),
      "true",
      dependencies,
    )).status,
    200,
  );
  assert.equal((await handleGetCrmAnalytics(makeRequest("/api/crm/analytics"), "true", dependencies)).status, 200);

  assert.deepEqual(
    calls.map((c) => c.fn),
    [
      "crm_resolve_actor_access",
      "crm_get_reference_catalogs_v1",
      "crm_get_today_workspace_v1",
      "crm_list_care_cycles_v2",
      "crm_create_manual_lead_v1",
      "crm_check_phone_live_v1",
      "crm_assign_or_claim_cycles_v1",
      "crm_set_care_cycle_tags_v1",
      "crm_get_care_cycle_detail_v1",
      "crm_record_contact_attempt_v1",
      "crm_upsert_appointment_v1",
      "crm_convert_tier1_by_cccd_v1",
      "crm_list_offboarding_candidates_v1",
      "crm_enqueue_offboarding_candidates_v1",
      "crm_list_reconcile_queue_v1",
      "crm_resolve_reconcile_conversion_v1",
      "crm_get_policy_and_presets_v1",
      "crm_update_policy_settings_v1",
      "crm_upsert_filter_preset_v1",
      "crm_delete_filter_preset_v1",
      "crm_list_campaigns_v1",
      "crm_upsert_campaign_v1",
      "crm_list_tags_v1",
      "crm_upsert_tag_v1",
      "crm_get_analytics_summary_v1",
    ],
  );
  for (const c of calls) {
    assert.equal(c.args.p_auth_subject, AUTH_SUBJECT);
    assert.equal(c.args.p_app_user_id, APP_USER_ID);
  }
});

test("CRM workspace API and route files contain zero console.log PII leakage", () => {
  const libDir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  for (const file of ["crm-contract.ts", "crm-repository.ts", "crm-api.ts"]) {
    const src = readFileSync(path.join(libDir, file), "utf8");
    assert.doesNotMatch(src, /console\.(log|info|debug)/, `${file} must not log PII`);
  }

  const routesRoot = path.resolve(libDir, "../../app/api/crm");
  const walkRoutes = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkRoutes(full);
      else if (entry.name === "route.ts") {
        const src = readFileSync(full, "utf8");
        assert.doesNotMatch(src, /console\./, `${full} must not console log`);
      }
    }
  };
  walkRoutes(routesRoot);
});

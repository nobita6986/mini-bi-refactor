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
  handleGetCrmDispatchWeights,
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
  handlePostCrmDispatchWeights,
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
  assert.equal(mapCrmRpcError({ code: "PT403", message: "CRM_SELF_RECLAIM_FORBIDDEN" }), "CRM_SELF_RECLAIM_FORBIDDEN");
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
      "crm_list_care_cycles_v3",
      "crm_create_manual_lead_v1",
      "crm_check_phone_live_v1",
      "crm_assign_or_claim_cycles_v2",
      "crm_set_care_cycle_tags_v1",
      "crm_get_care_cycle_detail_v1",
      "crm_record_contact_attempt_v1",
      "crm_upsert_appointment_v1",
      "crm_convert_tier1_by_cccd_v1",
      "crm_list_offboarding_candidates_v3",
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

test("Phase 4 dispatch-weights API enforces BoD 0-PII GET/POST, Manager GET-only/403 POST, Agent 403 GET/POST, and OCC 409", async () => {
  const TARGET_AGENT_ID = "77777777-7777-4777-8777-777777777777";
  const zeroPiiWeightItem = {
    app_user_id: TARGET_AGENT_ID,
    employee_code: "NV001",
    display_name: "Nguyễn Tuyển Dụng",
    department_name: "Tuyển dụng miền Bắc",
    allocation_weight: 1.5,
    auto_dispatch_enabled: true,
    max_open_assigned: 80,
    weight_source: "MANUAL_BOD",
    note: "Ưu tiên khu vực Bắc Ninh",
    version: 1,
    open_assigned_count: 12,
    overdue_open_count: 1,
    assigned_last_7d_count: 25,
    converted_last_7d_count: 6,
  };

  // 1. CRM_BOD_VIEWER: 200 GET (0-PII) + 200 POST
  const bodSetup = makeDeps(async (fn, args) => {
    if (fn === "crm_list_dispatch_weights_v1") {
      return {
        data: {
          items: [zeroPiiWeightItem],
          can_edit_weights: true,
          auto_weighted_dispatch_enabled: true,
        },
        error: null,
      };
    }
    if (fn === "crm_upsert_dispatch_weight_v1") {
      return {
        data: {
          weight: {
            app_user_id: args.p_target_app_user_id,
            allocation_weight: args.p_allocation_weight,
            auto_dispatch_enabled: args.p_auto_dispatch_enabled,
            max_open_assigned: args.p_max_open_assigned,
            weight_source: "MANUAL_BOD",
            note: args.p_note,
            updated_by_app_user_id: APP_USER_ID,
            version: 2,
            created_at: "2026-12-10T01:00:00Z",
            updated_at: "2026-12-10T02:00:00Z",
          },
        },
        error: null,
      };
    }
    throw new Error(`unexpected rpc ${fn}`);
  });

  const bodGetRes = await handleGetCrmDispatchWeights(
    makeRequest("/api/crm/dispatch-weights"),
    "true",
    bodSetup.dependencies,
  );
  assert.equal(bodGetRes.status, 200);
  assert.equal(bodGetRes.headers.get("cache-control"), "private, no-store");
  const bodGetJson = await bodGetRes.json();
  assert.equal(bodGetJson.ok, true);
  assert.equal(bodGetJson.data.can_edit_weights, true);
  assert.equal(bodGetJson.data.auto_weighted_dispatch_enabled, true);
  const itemKeys = Object.keys(bodGetJson.data.items[0]);
  for (const forbiddenPiiKey of ["phone", "primary_phone", "phone_normalized", "cccd", "full_name", "contact_id"]) {
    assert.equal(itemKeys.includes(forbiddenPiiKey), false, `0-PII violated: ${forbiddenPiiKey}`);
  }

  const bodPostRes = await handlePostCrmDispatchWeights(
    makeRequest("/api/crm/dispatch-weights", {
      method: "POST",
      body: {
        target_app_user_id: TARGET_AGENT_ID,
        allocation_weight: 2.25,
        auto_dispatch_enabled: true,
        max_open_assigned: 100,
        note: "Tăng hệ số",
        expected_version: 1,
      },
    }),
    "true",
    bodSetup.dependencies,
  );
  assert.equal(bodPostRes.status, 200);
  const upsertCall = bodSetup.calls.find((c) => c.fn === "crm_upsert_dispatch_weight_v1");
  assert.ok(upsertCall);
  assert.deepEqual(upsertCall.args, {
    p_auth_subject: AUTH_SUBJECT,
    p_app_user_id: APP_USER_ID,
    p_target_app_user_id: TARGET_AGENT_ID,
    p_allocation_weight: 2.25,
    p_auto_dispatch_enabled: true,
    p_max_open_assigned: 100,
    p_note: "Tăng hệ số",
    p_expected_version: 1,
    p_idempotency_key: "idem-crm-test-1",
  });

  // 2. CRM_MANAGER: 200 GET (can_edit_weights: false) + 403 POST
  const managerSetup = makeDeps(async (fn) => {
    if (fn === "crm_list_dispatch_weights_v1") {
      return {
        data: { items: [zeroPiiWeightItem], can_edit_weights: false, auto_weighted_dispatch_enabled: false },
        error: null,
      };
    }
    if (fn === "crm_upsert_dispatch_weight_v1") {
      return { data: null, error: { code: "PT403", message: "CRM_FORBIDDEN" } };
    }
    throw new Error(`unexpected rpc ${fn}`);
  });
  const mgrGet = await handleGetCrmDispatchWeights(makeRequest("/api/crm/dispatch-weights"), "true", managerSetup.dependencies);
  assert.equal(mgrGet.status, 200);
  assert.equal((await mgrGet.json()).data.can_edit_weights, false);
  const mgrPost = await handlePostCrmDispatchWeights(
    makeRequest("/api/crm/dispatch-weights", {
      method: "POST",
      body: { target_app_user_id: TARGET_AGENT_ID, allocation_weight: 1.5, auto_dispatch_enabled: true },
    }),
    "true",
    managerSetup.dependencies,
  );
  assert.equal(mgrPost.status, 403);
  assert.deepEqual(await mgrPost.json(), { ok: false, code: "CRM_FORBIDDEN" });

  // 3. CRM_AGENT: 403 GET + 403 POST
  const agentSetup = makeDeps(async () => ({
    data: null,
    error: { code: "PT403", message: "CRM_FORBIDDEN" },
  }));
  assert.equal(
    (await handleGetCrmDispatchWeights(makeRequest("/api/crm/dispatch-weights"), "true", agentSetup.dependencies)).status,
    403,
  );
  assert.equal(
    (await handlePostCrmDispatchWeights(
      makeRequest("/api/crm/dispatch-weights", {
        method: "POST",
        body: { target_app_user_id: TARGET_AGENT_ID, allocation_weight: 1.0, auto_dispatch_enabled: true },
      }),
      "true",
      agentSetup.dependencies,
    )).status,
    403,
  );

  // 4. OCC 409 + CSRF 403 + 32KB cap 413
  const occSetup = makeDeps(async () => ({
    data: null,
    error: { code: "PT409", message: "VERSION_CONFLICT" },
  }));
  const occRes = await handlePostCrmDispatchWeights(
    makeRequest("/api/crm/dispatch-weights", {
      method: "POST",
      body: { target_app_user_id: TARGET_AGENT_ID, allocation_weight: 1.0, auto_dispatch_enabled: true, expected_version: 0 },
    }),
    "true",
    occSetup.dependencies,
  );
  assert.equal(occRes.status, 409);
  assert.deepEqual(await occRes.json(), { ok: false, code: "VERSION_CONFLICT" });

  const csrfRes = await handlePostCrmDispatchWeights(
    makeRequest("/api/crm/dispatch-weights", {
      method: "POST",
      headers: { origin: "https://evil.example", host: "bi.local" },
      body: { target_app_user_id: TARGET_AGENT_ID, allocation_weight: 1.0, auto_dispatch_enabled: true },
    }),
    "true",
    bodSetup.dependencies,
  );
  assert.equal(csrfRes.status, 403);
  assert.deepEqual(await csrfRes.json(), { ok: false, code: "CSRF_ORIGIN_MISMATCH" });

  const bigRes = await handlePostCrmDispatchWeights(
    makeRequest("/api/crm/dispatch-weights", {
      method: "POST",
      rawBody: JSON.stringify({ target_app_user_id: TARGET_AGENT_ID, allocation_weight: 1, auto_dispatch_enabled: true, note: "x".repeat(MAX_CRM_JSON_BYTES + 10) }),
    }),
    "true",
    bodSetup.dependencies,
  );
  assert.equal(bigRes.status, 413);
});

test("Phase 4 assign actions (RELEASE_TO_QUEUE, AUTO_DISPATCH_WEIGHTED, CRM_SELF_RECLAIM_FORBIDDEN) and 18-param policy PATCH work", async () => {
  const { calls, dependencies } = makeDeps(async (fn) => {
    if (fn === "crm_assign_or_claim_cycles_v2") {
      return {
        data: { action: "AUTO_DISPATCH_WEIGHTED", affected_count: 2, dispatched_count: 2, skipped_count: 0, assignments: [] },
        error: null,
      };
    }
    if (fn === "crm_update_policy_settings_v1") {
      return { data: { policy: { policy_key: "DEFAULT", version: 2 } }, error: null };
    }
    throw new Error(`unexpected rpc ${fn}`);
  });

  // RELEASE_TO_QUEUE rejects short/missing reason with 400 and 0 RPC calls
  const badReason = await handlePostCrmAssign(
    makeRequest("/api/crm/leads/assign", {
      method: "POST",
      body: { action: "RELEASE_TO_QUEUE", care_cycle_ids: [CYCLE_ID], reason: "  no " },
    }),
    "true",
    dependencies,
  );
  assert.equal(badReason.status, 400);
  assert.deepEqual(await badReason.json(), { ok: false, code: "CRM_VALIDATION_ERROR" });
  assert.equal(calls.length, 0);

  // RELEASE_TO_QUEUE valid
  const relOk = await handlePostCrmAssign(
    makeRequest("/api/crm/leads/assign", {
      method: "POST",
      body: { action: "RELEASE_TO_QUEUE", care_cycle_ids: [CYCLE_ID], reason: "Ứng viên muốn chuyển sang KCN khác" },
    }),
    "true",
    dependencies,
  );
  assert.equal(relOk.status, 200);
  assert.equal(calls[0].args.p_action, "RELEASE_TO_QUEUE");
  assert.equal(calls[0].args.p_reason, "Ứng viên muốn chuyển sang KCN khác");

  // AUTO_DISPATCH_WEIGHTED (with claim_count: 50 and omitted claim_count -> null)
  const autoOk = await handlePostCrmAssign(
    makeRequest("/api/crm/leads/assign", {
      method: "POST",
      body: { action: "AUTO_DISPATCH_WEIGHTED", claim_count: 50 },
    }),
    "true",
    dependencies,
  );
  assert.equal(autoOk.status, 200);
  assert.equal(calls[1].args.p_action, "AUTO_DISPATCH_WEIGHTED");
  assert.equal(calls[1].args.p_claim_count, 50);

  const autoDefault = await handlePostCrmAssign(
    makeRequest("/api/crm/leads/assign", {
      method: "POST",
      body: { action: "AUTO_DISPATCH_WEIGHTED" },
    }),
    "true",
    dependencies,
  );
  assert.equal(autoDefault.status, 200);
  assert.equal(calls[2].args.p_claim_count, null);

  // CRM_SELF_RECLAIM_FORBIDDEN -> HTTP 403
  const selfReclaimDeps = makeDeps(async () => ({
    data: null,
    error: { code: "PT403", message: "CRM_SELF_RECLAIM_FORBIDDEN" },
  }));
  const selfReclaimRes = await handlePostCrmAssign(
    makeRequest("/api/crm/leads/assign", {
      method: "POST",
      body: { action: "CLAIM", care_cycle_ids: [CYCLE_ID] },
    }),
    "true",
    selfReclaimDeps.dependencies,
  );
  assert.equal(selfReclaimRes.status, 403);
  assert.deepEqual(await selfReclaimRes.json(), { ok: false, code: "CRM_SELF_RECLAIM_FORBIDDEN" });

  // PATCH /api/crm/policy sends all 18 named params including 5 new Phase 4 fields
  const patchRes = await handlePatchCrmPolicy(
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
        excluded_leave_reason_keywords: ["sa thải", "kỷ luật"],
        allow_agent_self_claim_queue: true,
        auto_assign_offboarding_to_recruiter: true,
        recruiter_offboarding_priority_days: 10,
        auto_assign_web_lead_to_pm: false,
        web_lead_pm_priority_days: 5,
        auto_weighted_dispatch_enabled: true,
        reason: "Bật chia lead theo trọng số",
      },
    }),
    "true",
    dependencies,
  );
  assert.equal(patchRes.status, 200);
  const policyCall = calls.find((c) => c.fn === "crm_update_policy_settings_v1");
  assert.ok(policyCall);
  assert.equal(Object.keys(policyCall.args).length, 18);
  assert.equal(policyCall.args.p_auto_assign_offboarding_to_recruiter, true);
  assert.equal(policyCall.args.p_recruiter_offboarding_priority_days, 10);
  assert.equal(policyCall.args.p_auto_assign_web_lead_to_pm, false);
  assert.equal(policyCall.args.p_web_lead_pm_priority_days, 5);
  assert.equal(policyCall.args.p_auto_weighted_dispatch_enabled, true);
});

test("Vendor/CTV offboarding origin_kind and pool_bucket pass through API & repository intact", async () => {
  const { calls, dependencies } = makeDeps(async (fn) => {
    if (fn === "crm_list_care_cycles_v3") {
      return {
        data: {
          items: [
            {
              care_cycle_id: CYCLE_ID,
              offboarding_origin_kind: "VENDOR",
              offboarding_partner_name: "Công ty Vendor A",
            },
          ],
          pagination: { page: 1, page_size: 20, total_count: 1, total_pages: 1 },
          pool_counts: { general_queued: 5, vendor_offboarding_queued: 2 },
        },
        error: null,
      };
    }
    return { data: { ok_stub: true }, error: null };
  });

  const leadsRes = await handleGetCrmLeads(
    makeRequest("/api/crm/leads?pool_bucket=VENDOR_OFFBOARDING"),
    "true",
    dependencies,
  );
  assert.equal(leadsRes.status, 200);
  const leadsJson = await leadsRes.json();
  assert.deepEqual(leadsJson.data.pool_counts, {
    general_queued: 5,
    vendor_offboarding_queued: 2,
  });
  assert.equal(leadsJson.data.items[0].offboarding_origin_kind, "VENDOR");
  assert.equal(leadsJson.data.items[0].offboarding_partner_name, "Công ty Vendor A");
  assert.equal(calls[0].fn, "crm_list_care_cycles_v3");
  assert.equal(calls[0].args.p_pool_bucket, "VENDOR_OFFBOARDING");

  const leadsBadPool = await handleGetCrmLeads(
    makeRequest("/api/crm/leads?pool_bucket=INVALID"),
    "true",
    dependencies,
  );
  assert.equal(leadsBadPool.status, 400);

  const assignRes = await handlePostCrmAssign(
    makeRequest("/api/crm/leads/assign", {
      method: "POST",
      body: { action: "CLAIM", claim_count: 1, pool_bucket: "VENDOR_OFFBOARDING" },
    }),
    "true",
    dependencies,
  );
  assert.equal(assignRes.status, 200);
  assert.equal(calls[1].fn, "crm_assign_or_claim_cycles_v2");
  assert.equal(calls[1].args.p_pool_bucket, "VENDOR_OFFBOARDING");

  const assignBadPool = await handlePostCrmAssign(
    makeRequest("/api/crm/leads/assign", {
      method: "POST",
      body: { action: "CLAIM", pool_bucket: "ALL" },
    }),
    "true",
    dependencies,
  );
  assert.equal(assignBadPool.status, 400);

  const offRes = await handleGetCrmOffboarding(
    makeRequest("/api/crm/offboarding?origin_kind=HRP_CTV"),
    "true",
    dependencies,
  );
  assert.equal(offRes.status, 200);
  assert.equal(calls[2].fn, "crm_list_offboarding_candidates_v3");
  assert.equal(calls[2].args.p_origin_kind, "HRP_CTV");
  assert.equal(calls[2].args.p_only_with_phone, true);

  const offBadOrigin = await handleGetCrmOffboarding(
    makeRequest("/api/crm/offboarding?origin_kind=BAD"),
    "true",
    dependencies,
  );
  assert.equal(offBadOrigin.status, 400);

  // Hotfix #4: DB PT403 CRM_FORBIDDEN on VENDOR_OFFBOARDING list/claim maps cleanly to HTTP 403
  const { dependencies: forbiddenDeps } = makeDeps(async () => ({
    data: null,
    error: { code: "PT403", message: "CRM_FORBIDDEN" },
  }));
  const forbiddenVendorList = await handleGetCrmLeads(
    makeRequest("/api/crm/leads?pool_bucket=VENDOR_OFFBOARDING"),
    "true",
    forbiddenDeps,
  );
  assert.equal(forbiddenVendorList.status, 403);
  assert.equal((await forbiddenVendorList.json()).code, "CRM_FORBIDDEN");

  const forbiddenVendorClaim = await handlePostCrmAssign(
    makeRequest("/api/crm/leads/assign", {
      method: "POST",
      body: { action: "CLAIM", claim_count: 1, pool_bucket: "VENDOR_OFFBOARDING" },
    }),
    "true",
    forbiddenDeps,
  );
  assert.equal(forbiddenVendorClaim.status, 403);
  assert.equal((await forbiddenVendorClaim.json()).code, "CRM_FORBIDDEN");
});

test("Hotfix #3: Offboarding API rejects CRM_AGENT and CRM_BOD_VIEWER with 403 CRM_FORBIDDEN and allows CRM_MANAGER", async () => {
  const forbiddenSetup = makeDeps(async () => ({
    data: null,
    error: { code: "PT403", message: "CRM_FORBIDDEN" },
  }));

  const agentListRes = await handleGetCrmOffboarding(
    makeRequest("/api/crm/offboarding"),
    "true",
    forbiddenSetup.dependencies,
  );
  assert.equal(agentListRes.status, 403);
  assert.equal(agentListRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await agentListRes.json(), { ok: false, code: "CRM_FORBIDDEN" });

  const agentEnqueueRes = await handlePostCrmOffboardingEnqueue(
    makeRequest("/api/crm/offboarding/enqueue", {
      method: "POST",
      body: { entry_ids: [CYCLE_ID], assign_to_self: false },
    }),
    "true",
    forbiddenSetup.dependencies,
  );
  assert.equal(agentEnqueueRes.status, 403);
  assert.equal(agentEnqueueRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await agentEnqueueRes.json(), { ok: false, code: "CRM_FORBIDDEN" });

  const mgrSetup = makeDeps(async (fn) => {
    if (fn === "crm_list_offboarding_candidates_v3") {
      return {
        data: {
          items: [],
          pagination: { page: 1, page_size: 20, total_count: 0, total_pages: 0 },
          applied_policy: {
            min_off_days: 14,
            recare_cooldown_days: 30,
            excluded_keywords: [],
            only_with_phone: true,
          },
        },
        error: null,
      };
    }
    if (fn === "crm_enqueue_offboarding_candidates_v1") {
      return {
        data: { enqueued_count: 1, skipped_count: 0, enqueued: [], skipped: [] },
        error: null,
      };
    }
    throw new Error(`unexpected rpc ${fn}`);
  });

  const mgrListRes = await handleGetCrmOffboarding(
    makeRequest("/api/crm/offboarding"),
    "true",
    mgrSetup.dependencies,
  );
  assert.equal(mgrListRes.status, 200);
  assert.equal(mgrSetup.calls[0].fn, "crm_list_offboarding_candidates_v3");

  const mgrEnqueueRes = await handlePostCrmOffboardingEnqueue(
    makeRequest("/api/crm/offboarding/enqueue", {
      method: "POST",
      body: { entry_ids: [CYCLE_ID], assign_to_self: false },
    }),
    "true",
    mgrSetup.dependencies,
  );
  assert.equal(mgrEnqueueRes.status, 200);
  assert.equal(mgrSetup.calls[1].fn, "crm_enqueue_offboarding_candidates_v1");
});

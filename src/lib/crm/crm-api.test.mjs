import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  MAX_CRM_JSON_BYTES,
  handleDeleteCrmPreset,
  handleGetCrmAccess,
  handleGetCrmAnalytics,
  handleGetCrmBranchLeaders,
  handlePutCrmBranchLeaderScopes,
  handleTransferCrmLeadsToBranch,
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
  handleManageStopCare,
  handlePatchCrmPolicy,
  handlePostCrmAppointment,
  handlePostCrmAssign,
  handlePostCrmAttempt,
  handlePostCrmCampaigns,
  handlePostCrmConvertTier1,
  handlePostCrmDispatchWeights,
  handlePostCrmLeadTags,
  handlePostCrmLeads,
  handlePostCrmLeadsAuditReturnedToWork,
  handlePostCrmLeadsCleanupStandard,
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
        body: {
          cccd: "001200012345",
          display_name: "Nguyễn Văn An",
          target_project_id: "PRJ_01",
        },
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
      "crm_list_care_cycles_v5",
      "crm_create_manual_lead_v1",
      "crm_check_phone_live_v1",
      "crm_assign_or_claim_cycles_v3",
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
      "crm_update_policy_settings_v3",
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
    if (fn === "crm_upsert_dispatch_weight_v2") {
      return {
        data: {
          weight: {
            app_user_id: args.p_target_app_user_id,
            allocation_weight: args.p_allocation_weight,
            auto_dispatch_enabled: args.p_auto_dispatch_enabled,
            is_telesale: args.p_is_telesale ?? true,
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
  const upsertCall = bodSetup.calls.find((c) => c.fn === "crm_upsert_dispatch_weight_v2");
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
    p_is_telesale: null,
  });

  // 2. Non-privileged POST rejection (403)
  const managerSetup = makeDeps(async (fn) => {
    if (fn === "crm_list_dispatch_weights_v1") {
      return {
        data: { items: [zeroPiiWeightItem], can_edit_weights: false, auto_weighted_dispatch_enabled: false },
        error: null,
      };
    }
    if (fn === "crm_upsert_dispatch_weight_v2") {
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
    if (fn === "crm_assign_or_claim_cycles_v3") {
      return {
        data: { action: "AUTO_DISPATCH_WEIGHTED", affected_count: 2, dispatched_count: 2, skipped_count: 0, assignments: [] },
        error: null,
      };
    }
    if (fn === "crm_update_policy_settings_v3") {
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
  assert.equal(calls[2].args.p_claim_count, 20);
  assert.equal(calls[2].args.p_only_with_phone, true);
  assert.equal(calls[2].args.p_pool_bucket, "ALL");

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
  const policyCall = calls.find((c) => c.fn === "crm_update_policy_settings_v3");
  assert.ok(policyCall);
  assert.equal(Object.keys(policyCall.args).length, 22);
  assert.equal(policyCall.args.p_auto_assign_offboarding_to_recruiter, true);
  assert.equal(policyCall.args.p_recruiter_offboarding_priority_days, 10);
  assert.equal(policyCall.args.p_auto_assign_web_lead_to_pm, false);
  assert.equal(policyCall.args.p_web_lead_pm_priority_days, 5);
  assert.equal(policyCall.args.p_auto_weighted_dispatch_enabled, true);
  assert.equal(policyCall.args.p_auto_assign_vendor_offboarding_to_pm, null);
  assert.equal(policyCall.args.p_vendor_offboarding_pm_priority_days, null);
  assert.equal(policyCall.args.p_vendor_offboarding_pm_daily_cap, null);
  assert.equal(policyCall.args.p_auto_assign_ads_lead_to_telesale, null);

  // PATCH /api/crm/policy with explicit X3 Vendor PM & Ads Telesale fields forwards them to crm_update_policy_settings_v3
  const patchX3Res = await handlePatchCrmPolicy(
    makeRequest("/api/crm/policy", {
      method: "PATCH",
      body: {
        expected_version: 2,
        lead_protection_window_days: 30,
        appointment_protection_grace_days: 7,
        handoff_auto_match_days: 7,
        unworked_reclaim_hours: 24,
        default_offboarding_cooldown_days: 14,
        recare_cooldown_after_closed_cycle_days: 30,
        excluded_leave_reason_keywords: ["sa thải"],
        allow_agent_self_claim_queue: false,
        auto_assign_vendor_offboarding_to_pm: false,
        vendor_offboarding_pm_priority_days: 12,
        vendor_offboarding_pm_daily_cap: 25,
        auto_assign_ads_lead_to_telesale: false,
      },
    }),
    "true",
    dependencies,
  );
  assert.equal(patchX3Res.status, 200);
  const policyCallX3 = calls[calls.length - 1];
  assert.equal(policyCallX3.fn, "crm_update_policy_settings_v3");
  assert.equal(policyCallX3.args.p_auto_assign_vendor_offboarding_to_pm, false);
  assert.equal(policyCallX3.args.p_vendor_offboarding_pm_priority_days, 12);
  assert.equal(policyCallX3.args.p_vendor_offboarding_pm_daily_cap, 25);
  assert.equal(policyCallX3.args.p_auto_assign_ads_lead_to_telesale, false);

  // POST /api/crm/leads/assign with ASSIGN_TO_LAST_PROJECT_PM forwards filter-aware args to crm_assign_or_claim_cycles_v3
  const assignPmRes = await handlePostCrmAssign(
    makeRequest("/api/crm/leads/assign", {
      method: "POST",
      body: {
        action: "ASSIGN_TO_LAST_PROJECT_PM",
        pool_bucket: "VENDOR_OFFBOARDING",
        offboarding_origin_kind: "VENDOR",
        project_id: "PRJ-01",
        claim_count: 30,
      },
    }),
    "true",
    dependencies,
  );
  assert.equal(assignPmRes.status, 200);
  const assignPmCall = calls[calls.length - 1];
  assert.equal(assignPmCall.fn, "crm_assign_or_claim_cycles_v3");
  assert.equal(assignPmCall.args.p_action, "ASSIGN_TO_LAST_PROJECT_PM");
  assert.equal(assignPmCall.args.p_pool_bucket, "VENDOR_OFFBOARDING");
  assert.equal(assignPmCall.args.p_offboarding_origin_kind, "VENDOR");
  assert.equal(assignPmCall.args.p_project_id, "PRJ-01");
  assert.equal(assignPmCall.args.p_claim_count, 30);
  assert.equal(assignPmCall.args.p_only_with_phone, true);
});

test("Vendor/CTV offboarding origin_kind and pool_bucket pass through API & repository intact", async () => {
  const { calls, dependencies } = makeDeps(async (fn) => {
    if (fn === "crm_list_care_cycles_v5") {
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
          pool_counts: {
            common_pool_queued: 7,
            general_queued: 5,
            vendor_offboarding_queued: 2,
            assigned_active: 10,
            stop_care_proposed_count: 1,
            stop_care_archived: 3,
          },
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
    common_pool_queued: 7,
    general_queued: 5,
    vendor_offboarding_queued: 2,
    assigned_active: 10,
    stop_care_proposed_count: 1,
    stop_care_archived: 3,
  });
  assert.equal(leadsJson.data.items[0].offboarding_origin_kind, "VENDOR");
  assert.equal(leadsJson.data.items[0].offboarding_partner_name, "Công ty Vendor A");
  assert.equal(calls[0].fn, "crm_list_care_cycles_v5");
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
  assert.equal(calls[1].fn, "crm_assign_or_claim_cycles_v3");
  assert.equal(calls[1].args.p_pool_bucket, "VENDOR_OFFBOARDING");

  const assignBadPool = await handlePostCrmAssign(
    makeRequest("/api/crm/leads/assign", {
      method: "POST",
      body: { action: "CLAIM", pool_bucket: "INVALID" },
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

test("Unified Pool v4 list, filter-aware v3 dispatch, and POST /api/crm/leads/stop-care pass exact RPC args and enforce security", async () => {
  const PARK_ID = "77777777-7777-4777-8777-777777777777";
  const SOURCE_BRANCH_ID = "88888888-8888-4888-8888-888888888888";
  const SOURCE_CHANNEL_ID = "99999999-9999-4999-8999-999999999999";
  const { calls, dependencies } = makeDeps(async (fn, args) => {
    if (fn === "crm_list_care_cycles_v5") {
      return {
        data: {
          items: [],
          pagination: { page: 1, page_size: 20, total_count: 0, total_pages: 0 },
          pool_counts: {
            common_pool_queued: 12,
            general_queued: 8,
            vendor_offboarding_queued: 4,
            assigned_active: 15,
            stop_care_proposed_count: 2,
            stop_care_archived: 6,
          },
        },
        error: null,
      };
    }
    if (fn === "crm_assign_or_claim_cycles_v3") {
      return {
        data: {
          action: args.p_action,
          affected_count: 3,
          affected_cycle_ids: [CYCLE_ID],
          skipped_cycle_ids: [],
          dispatched_count: 3,
          skipped_count: 0,
          assignments: [],
        },
        error: null,
      };
    }
    if (fn === "crm_manage_stop_care_v1") {
      return {
        data: {
          action: args.p_action,
          processed_count: 1,
          processed_cycle_ids: args.p_care_cycle_ids,
          skipped_count: 0,
          skipped_cycle_ids: [],
        },
        error: null,
      };
    }
    throw new Error(`unexpected rpc ${fn}`);
  });

  // 1. GET /api/crm/leads forwards all 26 args cleanly to crm_list_care_cycles_v5 (including Phase 1 branch & channel filters)
  const v4Res = await handleGetCrmLeads(
    makeRequest(
      `/api/crm/leads?pool_view=COMMON_POOL&offboarding_origin_kind=VENDOR&min_off_days=14&only_with_phone=true&only_stop_care_proposed=true&stop_care_reason_code=HAS_STABLE_JOB&target_project_id=PRJ_01&target_industrial_park_id=${PARK_ID}&source_branch_id=${SOURCE_BRANCH_ID}&source_channel_account_id=${SOURCE_CHANNEL_ID}&search=An`,
    ),
    "true",
    dependencies,
  );
  assert.equal(v4Res.status, 200);
  assert.equal(v4Res.headers.get("cache-control"), "private, no-store");
  assert.equal(calls[0].fn, "crm_list_care_cycles_v5");
  assert.equal(Object.keys(calls[0].args).length, 26);
  assert.deepEqual(calls[0].args, {
    p_auth_subject: AUTH_SUBJECT,
    p_app_user_id: APP_USER_ID,
    p_queue_state: null,
    p_stage: null,
    p_source_channel: null,
    p_assigned_app_user_id: null,
    p_target_project_id: "PRJ_01",
    p_target_industrial_park_id: PARK_ID,
    p_campaign_id: null,
    p_search: "An",
    p_only_overdue: false,
    p_only_new_inbound: false,
    p_only_reapplied_dnc: false,
    p_page: 1,
    p_page_size: 20,
    p_tag_ids: null,
    p_schedule_filter: null,
    p_pool_bucket: "ALL",
    p_pool_view: "COMMON_POOL",
    p_offboarding_origin_kind: "VENDOR",
    p_min_off_days: 14,
    p_only_with_phone: true,
    p_only_stop_care_proposed: true,
    p_stop_care_reason_code: "HAS_STABLE_JOB",
    p_source_branch_id: SOURCE_BRANCH_ID,
    p_source_channel_account_id: SOURCE_CHANNEL_ID,
  });

  // 2. POST /api/crm/leads/assign forwards all 16 args cleanly to crm_assign_or_claim_cycles_v3
  const v3Res = await handlePostCrmAssign(
    makeRequest("/api/crm/leads/assign", {
      method: "POST",
      headers: { "idempotency-key": "idem-v3-dispatch-1" },
      body: {
        action: "AUTO_DISPATCH_WEIGHTED",
        source_channel: "OFFBOARDING",
        offboarding_origin_kind: "VENDOR",
        project_id: "PRJ_01",
        industrial_park_id: PARK_ID,
        min_off_days: 30,
        only_with_phone: false,
        search: "Vendor A",
        claim_count: 40,
      },
    }),
    "true",
    dependencies,
  );
  assert.equal(v3Res.status, 200);
  assert.equal(calls[1].fn, "crm_assign_or_claim_cycles_v3");
  assert.equal(Object.keys(calls[1].args).length, 16);
  assert.deepEqual(calls[1].args, {
    p_auth_subject: AUTH_SUBJECT,
    p_app_user_id: APP_USER_ID,
    p_action: "AUTO_DISPATCH_WEIGHTED",
    p_care_cycle_ids: null,
    p_target_app_user_id: null,
    p_claim_count: 40,
    p_reason: null,
    p_idempotency_key: "idem-v3-dispatch-1",
    p_pool_bucket: "ALL",
    p_source_channel: "OFFBOARDING",
    p_offboarding_origin_kind: "VENDOR",
    p_project_id: "PRJ_01",
    p_industrial_park_id: PARK_ID,
    p_min_off_days: 30,
    p_only_with_phone: false,
    p_search: "Vendor A",
  });

  // 3. POST /api/crm/leads/stop-care: all 5 actions + header/body idempotency key
  const stopCareActions = [
    {
      body: {
        action: "PROPOSE_STOP_CARE",
        care_cycle_ids: [CYCLE_ID],
        reason_code: "NO_LONGER_INTERESTED",
        note: "Khách từ chối tuyển dụng",
      },
      headers: { "idempotency-key": "idem-sc-1" },
      expectedKey: "idem-sc-1",
    },
    {
      body: {
        action: "CANCEL_STOP_CARE_PROPOSAL",
        care_cycle_ids: [CYCLE_ID],
        idempotency_key: "idem-sc-2",
      },
      headers: { "idempotency-key": undefined },
      expectedKey: "idem-sc-2",
    },
    {
      body: {
        action: "MOVE_TO_STOP_CARE",
        care_cycle_ids: [CYCLE_ID],
        reason_code: "DISCIPLINARY_OR_INELIGIBLE",
        note: "Vi phạm kỷ luật",
      },
      headers: { "idempotency-key": "idem-sc-3" },
      expectedKey: "idem-sc-3",
    },
    {
      body: {
        action: "REJECT_STOP_CARE_PROPOSAL",
        care_cycle_ids: [CYCLE_ID],
        note: "Thử gọi lại thêm 1 lần",
      },
      headers: { "idempotency-key": "idem-sc-4" },
      expectedKey: "idem-sc-4",
    },
    {
      body: {
        action: "RESTORE_TO_POOL",
        care_cycle_ids: [CYCLE_ID],
      },
      headers: { "idempotency-key": "idem-sc-5" },
      expectedKey: "idem-sc-5",
    },
  ];

  for (const tc of stopCareActions) {
    const res = await handleManageStopCare(
      makeRequest("/api/crm/leads/stop-care", {
        method: "POST",
        headers: tc.headers,
        body: tc.body,
      }),
      "true",
      dependencies,
    );
    assert.equal(res.status, 200, `expected 200 for ${tc.body.action}`);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.data.action, tc.body.action);
    assert.equal(json.data.processed_count, 1);

    const lastCall = calls[calls.length - 1];
    assert.equal(lastCall.fn, "crm_manage_stop_care_v1");
    assert.equal(Object.keys(lastCall.args).length, 7);
    assert.deepEqual(lastCall.args, {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
      p_action: tc.body.action,
      p_care_cycle_ids: [CYCLE_ID],
      p_reason_code: tc.body.reason_code ?? null,
      p_note: tc.body.note ?? null,
      p_idempotency_key: tc.expectedKey,
    });
  }

  // 4. CSRF, validation, missing idempotency key, unexpected query -> 0 extra RPC calls
  const countBeforeErrors = calls.length;

  const csrfRes = await handleManageStopCare(
    makeRequest("/api/crm/leads/stop-care", {
      method: "POST",
      headers: { origin: "https://evil.example", host: "bi.local" },
      body: { action: "RESTORE_TO_POOL", care_cycle_ids: [CYCLE_ID] },
    }),
    "true",
    dependencies,
  );
  assert.equal(csrfRes.status, 403);
  assert.equal(csrfRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await csrfRes.json(), { ok: false, code: "CSRF_ORIGIN_MISMATCH" });

  const missingReasonRes = await handleManageStopCare(
    makeRequest("/api/crm/leads/stop-care", {
      method: "POST",
      body: { action: "PROPOSE_STOP_CARE", care_cycle_ids: [CYCLE_ID] },
    }),
    "true",
    dependencies,
  );
  assert.equal(missingReasonRes.status, 400);
  assert.deepEqual(await missingReasonRes.json(), { ok: false, code: "CRM_VALIDATION_ERROR" });

  const missingIdemRes = await handleManageStopCare(
    makeRequest("/api/crm/leads/stop-care", {
      method: "POST",
      headers: { "idempotency-key": undefined },
      body: { action: "RESTORE_TO_POOL", care_cycle_ids: [CYCLE_ID] },
    }),
    "true",
    dependencies,
  );
  assert.equal(missingIdemRes.status, 400);
  assert.deepEqual(await missingIdemRes.json(), { ok: false, code: "IDEMPOTENCY_KEY_INVALID" });

  const queryRes = await handleManageStopCare(
    makeRequest("/api/crm/leads/stop-care?extra=1", {
      method: "POST",
      body: { action: "RESTORE_TO_POOL", care_cycle_ids: [CYCLE_ID] },
    }),
    "true",
    dependencies,
  );
  assert.equal(queryRes.status, 400);
  assert.deepEqual(await queryRes.json(), { ok: false, code: "INVALID_QUERY" });

  assert.equal(calls.length, countBeforeErrors);

  // 5. RPC error mappings: 403 CRM_FORBIDDEN (non-manager MOVE/RESTORE & BOD), 404 CARE_CYCLE_NOT_FOUND, 409 IDEMPOTENCY_CONFLICT, 400 CRM_VALIDATION_ERROR
  for (const [rpcErr, expectedStatus, expectedCode] of [
    [{ code: "PT403", message: "CRM_FORBIDDEN" }, 403, "CRM_FORBIDDEN"],
    [{ code: "P0002", message: "CARE_CYCLE_NOT_FOUND" }, 404, "CARE_CYCLE_NOT_FOUND"],
    [{ code: "PT409", message: "IDEMPOTENCY_CONFLICT" }, 409, "IDEMPOTENCY_CONFLICT"],
    [{ code: "PT400", message: "CRM_VALIDATION_ERROR" }, 400, "CRM_VALIDATION_ERROR"],
  ]) {
    const errDeps = makeDeps(async () => ({ data: null, error: rpcErr }));
    const errRes = await handleManageStopCare(
      makeRequest("/api/crm/leads/stop-care", {
        method: "POST",
        body: { action: "MOVE_TO_STOP_CARE", care_cycle_ids: [CYCLE_ID] },
      }),
      "true",
      errDeps.dependencies,
    );
    assert.equal(errRes.status, expectedStatus);
    assert.equal(errRes.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await errRes.json(), { ok: false, code: expectedCode });
  }
});

test("convert-tier1 requires target_project_id (400 TARGET_PROJECT_REQUIRED) and supports blank-CCCD linked profile handoff", async () => {
  const { calls, dependencies } = makeDeps(async (fn) => {
    if (fn === "crm_convert_tier1_by_cccd_v1") {
      return {
        data: {
          conversion: { conversion_id: CONV_ID, status: "WAITING_ENTRY", target_project_id: "PRJ_B" },
          worker_id: TAG_ID,
          worker_code: "NLD-0002947",
          created_new_worker: false,
        },
        error: null,
      };
    }
    throw new Error(`unexpected rpc ${fn}`);
  });

  // Missing target_project_id fails fast at API boundary with 400 TARGET_PROJECT_REQUIRED (0 RPC calls)
  const missingProjRes = await handlePostCrmConvertTier1(
    makeRequest(`/api/crm/leads/${CYCLE_ID}/convert-tier1`, {
      method: "POST",
      headers: { "idempotency-key": "idem-missing-proj" },
      body: { cccd: "001200012345", display_name: "Nguyễn Văn An" },
    }),
    CYCLE_ID,
    "true",
    dependencies,
  );
  assert.equal(missingProjRes.status, 400);
  assert.equal(missingProjRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await missingProjRes.json(), { ok: false, code: "TARGET_PROJECT_REQUIRED" });
  assert.equal(calls.length, 0);

  // Linked CCCD_12 profile handoff omits cccd/display_name -> sends null to SQL RPC
  const linkedRes = await handlePostCrmConvertTier1(
    makeRequest(`/api/crm/leads/${CYCLE_ID}/convert-tier1`, {
      method: "POST",
      headers: { "idempotency-key": "idem-linked-handoff" },
      body: {
        use_linked_worker_cccd: true,
        cccd: null,
        display_name: null,
        target_project_id: "PRJ_B",
        note: "Ứng viên đi làm sáng mai",
      },
    }),
    CYCLE_ID,
    "true",
    dependencies,
  );
  assert.equal(linkedRes.status, 200);
  assert.equal(linkedRes.headers.get("cache-control"), "private, no-store");
  const linkedJson = await linkedRes.json();
  assert.equal(linkedJson.ok, true);
  assert.equal(linkedJson.data.worker_code, "NLD-0002947");
  assert.equal(linkedJson.data.created_new_worker, false);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    fn: "crm_convert_tier1_by_cccd_v1",
    args: {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
      p_care_cycle_id: CYCLE_ID,
      p_cccd: null,
      p_display_name: null,
      p_date_of_birth: null,
      p_gender: null,
      p_phone: null,
      p_address: null,
      p_target_project_id: "PRJ_B",
      p_note: "Ứng viên đi làm sáng mai",
      p_idempotency_key: "idem-linked-handoff",
    },
  });

  // SQL error mappings for new tokens
  assert.equal(
    mapCrmRpcError({ code: "PT400", message: "TARGET_PROJECT_REQUIRED" }),
    "TARGET_PROJECT_REQUIRED",
  );
  assert.equal(
    mapCrmRpcError({ code: "PT409", message: "HANDOFF_NOT_PENDING" }),
    "HANDOFF_NOT_PENDING",
  );
});

test("POST /api/crm/leads/cleanup-standard forwards all 14 args, enforces CSRF/RBAC/idempotency, and supports is_telesale weight upsert", async () => {
  const TARGET_USER_ID = "77777777-7777-4777-8777-777777777778";
  const { calls, dependencies } = makeDeps(async (fn) => {
    if (fn === "crm_cleanup_pool_by_standard_rules_v1") {
      return {
        data: {
          dry_run: true,
          replayed: false,
          total_matching: 12,
          processed_count: 0,
          to_original_recruiter_count: 3,
          to_vendor_pm_count: 4,
          to_web_pm_count: 1,
          to_telesale_count: 3,
          archive_no_phone_count: 1,
          skipped_no_phone_count: 0,
          remaining_queued_count: 0,
          remaining_actionable_count: 12,
          has_more: false,
          active_telesale_count: 2,
        },
        error: null,
      };
    }
    if (fn === "crm_upsert_dispatch_weight_v2") {
      return {
        data: {
          weight: {
            app_user_id: TARGET_USER_ID,
            is_telesale: true,
            allocation_weight: 2,
            auto_dispatch_enabled: true,
            version: 1,
          },
        },
        error: null,
      };
    }
    throw new Error(`unexpected rpc ${fn}`);
  });

  // 1. Dry-run cleanup standard (no idempotency key required)
  const dryRes = await handlePostCrmLeadsCleanupStandard(
    makeRequest("/api/crm/leads/cleanup-standard", {
      method: "POST",
      headers: { "idempotency-key": "" },
      body: {
        dry_run: true,
        dispatch_residual_to_telesale: true,
        archive_no_phone: true,
        source_channel: "OFFBOARDING",
        offboarding_origin_kind: "VENDOR",
        project_id: "PRJ-01",
        min_off_days: 7,
      },
    }),
    "true",
    dependencies,
  );
  assert.equal(dryRes.status, 200);
  assert.equal(dryRes.headers.get("cache-control"), "private, no-store");
  assert.equal(calls[0].fn, "crm_cleanup_pool_by_standard_rules_v1");
  assert.equal(Object.keys(calls[0].args).length, 14);
  assert.equal(calls[0].args.p_dry_run, true);
  assert.equal(calls[0].args.p_dispatch_residual_to_telesale, true);
  assert.equal(calls[0].args.p_archive_no_phone, true);
  assert.equal(calls[0].args.p_project_id, "PRJ-01");
  assert.equal(calls[0].args.p_min_off_days, 7);

  // 2. Non-dry-run without idempotency key -> 400 IDEMPOTENCY_KEY_INVALID
  const noIdemRes = await handlePostCrmLeadsCleanupStandard(
    makeRequest("/api/crm/leads/cleanup-standard", {
      method: "POST",
      headers: { "idempotency-key": "" },
      body: { dry_run: false, batch_limit: 500 },
    }),
    "true",
    dependencies,
  );
  assert.equal(noIdemRes.status, 400);
  assert.deepEqual(await noIdemRes.json(), { ok: false, code: "IDEMPOTENCY_KEY_INVALID" });

  // 3. Non-dry-run with idempotency key -> 200
  const runRes = await handlePostCrmLeadsCleanupStandard(
    makeRequest("/api/crm/leads/cleanup-standard", {
      method: "POST",
      headers: { "idempotency-key": "idem-cleanup-batch-1" },
      body: { dry_run: false, batch_limit: 500, archive_no_phone: false },
    }),
    "true",
    dependencies,
  );
  assert.equal(runRes.status, 200);
  const runCall = calls[calls.length - 1];
  assert.equal(runCall.args.p_dry_run, false);
  assert.equal(runCall.args.p_archive_no_phone, false);
  assert.equal(runCall.args.p_batch_limit, 500);
  assert.equal(runCall.args.p_idempotency_key, "idem-cleanup-batch-1");

  // 4. CSRF mismatch -> 403
  const csrfRes = await handlePostCrmLeadsCleanupStandard(
    makeRequest("/api/crm/leads/cleanup-standard", {
      method: "POST",
      headers: { origin: "https://evil.example", host: "bi.local" },
      body: { dry_run: true },
    }),
    "true",
    dependencies,
  );
  assert.equal(csrfRes.status, 403);

  // 5. POST /api/crm/dispatch-weights forwards explicit is_telesale boolean to v2
  const tlsRes = await handlePostCrmDispatchWeights(
    makeRequest("/api/crm/dispatch-weights", {
      method: "POST",
      body: {
        target_app_user_id: TARGET_USER_ID,
        allocation_weight: 2,
        auto_dispatch_enabled: true,
        is_telesale: true,
      },
    }),
    "true",
    dependencies,
  );
  assert.equal(tlsRes.status, 200);
  const tlsCall = calls[calls.length - 1];
  assert.equal(tlsCall.fn, "crm_upsert_dispatch_weight_v2");
  assert.equal(tlsCall.args.p_is_telesale, true);
});

test("CRM returned-to-work audit endpoint forwards dry-run, scope flags, and idempotency", async () => {
  const { calls, dependencies } = makeDeps(async (fn, args) => {
    if (fn === "crm_audit_returned_to_work_leads_v1") {
      return {
        data: {
          dry_run: Boolean(args.p_dry_run),
          total_detected_count: 3,
          total_selected_count: 2,
          common_pool_count: 1,
          vendor_pool_count: 1,
          assigned_unworked_count: 0,
          assigned_worked_count: 1,
          worker_id_match_count: 3,
          phone_match_count: 0,
          closed_count: args.p_dry_run ? 0 : 2,
          closed_common_pool_count: args.p_dry_run ? 0 : 1,
          closed_vendor_pool_count: args.p_dry_run ? 0 : 1,
          closed_assigned_unworked_count: 0,
          closed_assigned_worked_count: 0,
          remaining_selected_count: args.p_dry_run ? 2 : 0,
          has_more: false,
          preview_items: [],
        },
        error: null,
      };
    }
    throw new Error(`unexpected rpc ${fn}`);
  });

  // 1. Dry-run without idempotency key -> 200
  const dryRes = await handlePostCrmLeadsAuditReturnedToWork(
    makeRequest("/api/crm/leads/audit-returned-to-work", {
      method: "POST",
      headers: { "idempotency-key": "" },
      body: {
        dry_run: true,
        include_common_pool: true,
        include_vendor_pool: true,
        include_assigned_unworked: true,
        include_assigned_worked: false,
        include_phone_match: true,
      },
    }),
    "true",
    dependencies,
  );
  assert.equal(dryRes.status, 200);
  assert.equal(dryRes.headers.get("cache-control"), "private, no-store");
  assert.equal(calls[0].fn, "crm_audit_returned_to_work_leads_v1");
  assert.equal(Object.keys(calls[0].args).length, 10);
  assert.equal(calls[0].args.p_dry_run, true);
  assert.equal(calls[0].args.p_include_phone_match, true);
  assert.equal(calls[0].args.p_include_assigned_worked, false);

  // 2. Non-dry-run without idempotency key -> 400 IDEMPOTENCY_KEY_INVALID
  const noIdemRes = await handlePostCrmLeadsAuditReturnedToWork(
    makeRequest("/api/crm/leads/audit-returned-to-work", {
      method: "POST",
      headers: { "idempotency-key": "" },
      body: { dry_run: false, batch_limit: 500 },
    }),
    "true",
    dependencies,
  );
  assert.equal(noIdemRes.status, 400);
  assert.deepEqual(await noIdemRes.json(), { ok: false, code: "IDEMPOTENCY_KEY_INVALID" });

  // 3. Non-dry-run with idempotency key -> 200
  const runRes = await handlePostCrmLeadsAuditReturnedToWork(
    makeRequest("/api/crm/leads/audit-returned-to-work", {
      method: "POST",
      headers: { "idempotency-key": "idem-audit-rtw-1" },
      body: { dry_run: false, include_assigned_worked: true, batch_limit: 200 },
    }),
    "true",
    dependencies,
  );
  assert.equal(runRes.status, 200);
  const runCall = calls[calls.length - 1];
  assert.equal(runCall.args.p_dry_run, false);
  assert.equal(runCall.args.p_include_assigned_worked, true);
  assert.equal(runCall.args.p_batch_limit, 200);
  assert.equal(runCall.args.p_idempotency_key, "idem-audit-rtw-1");

  // 4. CSRF mismatch -> 403
  const csrfRes = await handlePostCrmLeadsAuditReturnedToWork(
    makeRequest("/api/crm/leads/audit-returned-to-work", {
      method: "POST",
      headers: { origin: "https://evil.example", host: "bi.local" },
      body: { dry_run: true },
    }),
    "true",
    dependencies,
  );
  assert.equal(csrfRes.status, 403);
});

test("handleGetCrmBranchLeaders & handlePutCrmBranchLeaderScopes validate payloads, CSRF, and RPC wiring", async () => {
  const targetId = "11111111-1111-4111-8111-111111111111";
  const branchA = "22222222-2222-4222-8222-222222222222";
  const branchB = "33333333-3333-4333-8333-333333333333";

  const { calls, dependencies } = makeDeps((fn) => {
    if (fn === "crm_list_branch_leader_scopes_v1") {
      return { data: { branches: [], leaders: [], eligible_staff: [] }, error: null };
    }
    if (fn === "crm_set_branch_leader_scopes_v1") {
      return { data: { app_user_id: targetId, branch_ids: [branchA, branchB], branches: [] }, error: null };
    }
    return { data: null, error: { code: "PT403", message: "CRM_FORBIDDEN" } };
  });

  const getRes = await handleGetCrmBranchLeaders(
    makeRequest("/api/crm/branch-leaders"),
    "true",
    dependencies,
  );
  assert.equal(getRes.status, 200);
  assert.equal(calls[0].fn, "crm_list_branch_leader_scopes_v1");

  const putRes = await handlePutCrmBranchLeaderScopes(
    makeRequest("/api/crm/branch-leaders", {
      method: "PUT",
      headers: { "idempotency-key": "idem-bl-1" },
      body: { target_app_user_id: targetId, branch_ids: [branchB, branchA, branchA] },
    }),
    "true",
    dependencies,
  );
  assert.equal(putRes.status, 200);
  assert.equal(calls[1].fn, "crm_set_branch_leader_scopes_v1");
  assert.equal(calls[1].args.p_target_app_user_id, targetId);
  assert.deepEqual(calls[1].args.p_branch_ids, [branchA, branchB]);

  const badRes = await handlePutCrmBranchLeaderScopes(
    makeRequest("/api/crm/branch-leaders", {
      method: "PUT",
      body: { target_app_user_id: "not-a-uuid", branch_ids: [] },
    }),
    "true",
    dependencies,
  );
  assert.equal(badRes.status, 400);

  const csrfRes = await handlePutCrmBranchLeaderScopes(
    makeRequest("/api/crm/branch-leaders", {
      method: "PUT",
      headers: { origin: "https://evil.example", host: "bi.local" },
      body: { target_app_user_id: targetId, branch_ids: [] },
    }),
    "true",
    dependencies,
  );
  assert.equal(csrfRes.status, 403);
});

test("handleTransferCrmLeadsToBranch validates payload, CSRF, and calls crm_transfer_cycles_to_branch_v1", async () => {
  const cycleA = "11111111-1111-4111-8111-111111111111";
  const branchA = "22222222-2222-4222-8222-222222222222";

  const { calls, dependencies } = makeDeps((fn) => {
    if (fn === "crm_transfer_cycles_to_branch_v1") {
      return {
        data: {
          affected_count: 1,
          affected_cycle_ids: [cycleA],
          skipped_cycle_ids: [],
          target_branch_id: branchA,
          target_branch_code: "BACNINH",
          target_branch_name: "CHI NHÁNH BẮC NINH",
        },
        error: null,
      };
    }
    return { data: null, error: { code: "PT403", message: "CRM_FORBIDDEN" } };
  });

  const okRes = await handleTransferCrmLeadsToBranch(
    makeRequest("/api/crm/leads/transfer-branch", {
      method: "POST",
      headers: { "idempotency-key": "idem-tb-1" },
      body: {
        care_cycle_ids: [cycleA, cycleA],
        target_branch_id: branchA,
        reason: "  Lead dự án Bắc Ninh sót ở HO  ",
      },
    }),
    "true",
    dependencies,
  );
  assert.equal(okRes.status, 200);
  assert.equal(calls[0].fn, "crm_transfer_cycles_to_branch_v1");
  assert.deepEqual(calls[0].args.p_care_cycle_ids, [cycleA]);
  assert.equal(calls[0].args.p_target_branch_id, branchA);
  assert.equal(calls[0].args.p_reason, "Lead dự án Bắc Ninh sót ở HO");

  const badRes = await handleTransferCrmLeadsToBranch(
    makeRequest("/api/crm/leads/transfer-branch", {
      method: "POST",
      body: { care_cycle_ids: [], target_branch_id: branchA },
    }),
    "true",
    dependencies,
  );
  assert.equal(badRes.status, 400);

  const csrfRes = await handleTransferCrmLeadsToBranch(
    makeRequest("/api/crm/leads/transfer-branch", {
      method: "POST",
      headers: { origin: "https://evil.example", host: "bi.local" },
      body: { care_cycle_ids: [cycleA], target_branch_id: branchA },
    }),
    "true",
    dependencies,
  );
  assert.equal(csrfRes.status, 403);
});

test("handleGetCrmAnalytics enriches by_mkt_staff.is_telesale from listDispatchWeights and falls back cleanly", async () => {
  const teleId = "11111111-1111-4111-8111-111111111111";
  const otherId = "22222222-2222-4222-8222-222222222222";
  const summaryBase = {
    date_from: "2026-12-01",
    date_to: "2026-12-30",
    funnel: {
      total_cycles: 10,
      queued_count: 2,
      assigned_count: 8,
      contacting_count: 4,
      interview_scheduled_count: 1,
      waiting_intake_count: 0,
      converted_count: 1,
      closed_no_convert_count: 0,
      pending_reconcile_count: 0,
      conversion_rate_pct: 10,
    },
    by_source_channel: [],
    by_campaign: [],
    by_project: [],
    by_mkt_staff: [
      {
        app_user_id: teleId,
        display_name: "Telesale A",
        assigned_cycle_count: 5,
        meaningful_touched_count: 3,
        converted_count: 1,
        conversion_rate_pct: 20,
      },
      {
        app_user_id: otherId,
        display_name: "Nhân sự B",
        assigned_cycle_count: 3,
        meaningful_touched_count: 1,
        converted_count: 0,
        conversion_rate_pct: 0,
      },
    ],
  };

  const enrichedDeps = {
    resolveSession: async () => makeInternalSession(),
    repository: {
      getAnalyticsSummary: async () => ({ ok: true, data: summaryBase }),
      listDispatchWeights: async () => ({
        ok: true,
        data: {
          items: [
            { app_user_id: teleId, is_telesale: true },
            { app_user_id: otherId, is_telesale: false },
          ],
        },
      }),
    },
  };
  const enrichedRes = await handleGetCrmAnalytics(
    makeRequest("/api/crm/analytics"),
    "true",
    enrichedDeps,
  );
  assert.equal(enrichedRes.status, 200);
  const enrichedBody = await enrichedRes.json();
  assert.equal(enrichedBody.data.by_mkt_staff[0].is_telesale, true);
  assert.equal(enrichedBody.data.by_mkt_staff[1].is_telesale, false);

  const fallbackDeps = {
    resolveSession: async () => makeInternalSession(),
    repository: {
      getAnalyticsSummary: async () => ({ ok: true, data: summaryBase }),
      listDispatchWeights: async () => {
        throw new Error("weights unavailable");
      },
    },
  };
  const fallbackRes = await handleGetCrmAnalytics(
    makeRequest("/api/crm/analytics"),
    "true",
    fallbackDeps,
  );
  assert.equal(fallbackRes.status, 200);
  const fallbackBody = await fallbackRes.json();
  assert.equal(fallbackBody.data.by_mkt_staff.length, 2);
});

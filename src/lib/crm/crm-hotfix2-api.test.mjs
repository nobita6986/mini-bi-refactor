import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  handleGetCrmDisputes,
  handleGetCrmHandoffs,
  handleGetCrmLeads,
  handleGetCrmNotifications,
  handleGetCrmOffboarding,
  handleManageStopCare,
  handlePostCrmAcknowledgeIntakeMismatch,
  handlePostCrmAppointment,
  handlePostCrmAssign,
  handlePostCrmAttempt,
  handlePostCrmDisputes,
  handlePostCrmDisputesLookup,
  handlePostCrmNotificationsRead,
  handlePostCrmOffboardingEnqueue,
  handlePostCrmRecheckCycleDispute,
  handlePostCrmRejectHandoff,
  handlePostCrmResolveDispute,
  handlePostCrmRespondQldaDispute,
  handlePostCrmTags,
} from "./crm-api.ts";
import {
  CRM_APPOINTMENT_KINDS,
  CRM_ATTEMPT_OUTCOMES,
  CRM_ATTEMPT_OUTCOME_LABELS,
  CRM_KANBAN_STAGES,
  CRM_MUTABLE_STAGES,
  CRM_STAGES,
  crmCareCycleDetailSchema,
  crmHttpStatusForError,
  crmNotificationsListResponseSchema,
  crmPmPendingHandoffsListResponseSchema,
  crmTodayWorkspaceSchema,
  formatCrmAttemptOutcomeLabel,
  normalizeCrmDisputeLookupKey,
  parseListOffboardingQuery,
  parseUpsertFilterPresetBody,
} from "./crm-contract.ts";
import { createCrmRepository, mapCrmRpcError } from "./crm-repository.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const APP_USER_ID = "22222222-2222-4222-8222-222222222222";
const CYCLE_ID = "33333333-3333-4333-8333-333333333333";
const ENTRY_ID = "44444444-4444-4444-8444-444444444444";
const DISPUTE_ID = "55555555-5555-4555-8555-555555555555";
const NOTIF_ID = "66666666-6666-4666-8666-666666666666";
const APPT_ID = "77777777-7777-4777-8777-777777777777";
const CONTACT_ID = "88888888-8888-4888-8888-888888888888";

function makeInternalSession(overrides = {}) {
  return {
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: APP_USER_ID,
        display_name: "Internal Staff",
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

test("Hotfix 2 retires WAITING_INTAKE / JOINING / CONNECTED_SCHEDULED_JOINING while preserving historical attempt label & Today PM appointments", async () => {
  assert.deepEqual(CRM_STAGES, [
    "NEW",
    "CONTACTING",
    "INTERVIEW_SCHEDULED",
    "PENDING_INTAKE",
    "CONVERTED",
    "CLOSED_NO_CONVERT",
  ]);
  assert.deepEqual(CRM_MUTABLE_STAGES, [
    "NEW",
    "CONTACTING",
    "INTERVIEW_SCHEDULED",
    "CLOSED_NO_CONVERT",
  ]);
  assert.deepEqual(CRM_KANBAN_STAGES, [
    "NEW",
    "CONTACTING",
    "INTERVIEW_SCHEDULED",
    "PENDING_INTAKE",
  ]);
  assert.deepEqual(CRM_APPOINTMENT_KINDS, ["CALLBACK", "INTERVIEW"]);
  assert.equal(CRM_ATTEMPT_OUTCOMES.includes("CONNECTED_SCHEDULED_JOINING"), false);
  assert.equal("CONNECTED_SCHEDULED_JOINING" in CRM_ATTEMPT_OUTCOME_LABELS, false);

  // Historical immutable attempt label fallback
  assert.equal(
    formatCrmAttemptOutcomeLabel("CONNECTED_SCHEDULED_JOINING"),
    "Chốt lịch phỏng vấn",
  );
  assert.equal(
    formatCrmAttemptOutcomeLabel("CONNECTED_SCHEDULED_INTERVIEW"),
    "Chốt lịch phỏng vấn",
  );
  assert.equal(formatCrmAttemptOutcomeLabel("CUSTOM_FUTURE_CODE"), "CUSTOM_FUTURE_CODE");
  assert.equal(formatCrmAttemptOutcomeLabel(null), "");
  assert.equal(formatCrmAttemptOutcomeLabel("toString"), "toString");

  // Historical immutable crm_contact_attempts rows still parse in detail schema
  const historicalDetail = crmCareCycleDetailSchema.safeParse({
    cycle: {
      care_cycle_id: CYCLE_ID,
      contact_id: CONTACT_ID,
      queue_state: "ASSIGNED",
      stage: "INTERVIEW_SCHEDULED",
      phone_masked: false,
      tags: [],
      assigned_app_user_id: APP_USER_ID,
      assigned_display_name: "MKT Agent",
      assigned_person_id: null,
      assigned_at: "2026-12-10T01:00:00Z",
      assignment_origin: "MANUAL_CREATE",
      priority_reclaim_due_at: null,
      previous_assigned_app_user_id: null,
      last_reclaim_reason: null,
      reclaimed_to_pool_count: 0,
      first_attempt_at: "2026-12-10T01:05:00Z",
      last_attempt_at: "2026-12-10T01:05:00Z",
      last_meaningful_touch_at: "2026-12-10T01:05:00Z",
      last_outcome_code: "CONNECTED_SCHEDULED_INTERVIEW",
      next_action_due_at: null,
      latest_source_channel: "MANUAL",
      latest_source_at: "2026-12-10T01:00:00Z",
      target_project_id: "PRJ_01",
      target_project_name: "Dự án 01",
      target_industrial_park_id: null,
      target_industrial_park_name: null,
      target_brief_id: null,
      has_new_inbound_touch: false,
      reapplied_after_dnc: false,
      close_reason_code: null,
      close_note: null,
      closed_at: null,
      version: 2,
      created_at: "2026-12-10T01:00:00Z",
      updated_at: "2026-12-10T01:05:00Z",
    },
    protection_expires_at: "2027-01-09T01:00:00Z",
    contact: {
      contact_id: CONTACT_ID,
      full_name: "Nguyễn Văn An",
      birth_year: null,
      gender: null,
      desired_province_id: null,
      desired_industrial_park_id: null,
      desired_project_id: "PRJ_01",
      area_text: null,
      demand_note: null,
      do_not_contact: false,
      dnc_reason: null,
      dnc_marked_at: null,
      worker_id: null,
      worker_code: null,
      version: 1,
    },
    phones: [],
    lead_sources: [],
    attempts: [
      {
        attempt_id: APPT_ID,
        actor_app_user_id: APP_USER_ID,
        actor_display_name: "MKT Agent",
        channel: "CALL",
        direction: "OUTBOUND",
        outcome_code: "CONNECTED_SCHEDULED_JOINING",
        is_meaningful_two_way: true,
        summary_note: "Lịch sử cũ trước Hotfix 2",
        next_action_due_at: null,
        created_at: "2026-12-01T08:00:00Z",
      },
    ],
    appointments: [],
    conversions: [],
  });
  assert.equal(historicalDetail.success, true);

  // Additive Today workspace managed_project_appointments shape
  const todayParsed = crmTodayWorkspaceSchema.safeParse({
    today_vn: "2026-12-10",
    counts: {
      overdue_callbacks: 0,
      due_today_callbacks: 0,
      new_inbound_touches: 0,
      today_interviews: 1,
      today_joinings: 0,
      my_assigned_open: 1,
      queued_available: 0,
      vendor_queued_available: 0,
      pending_reconcile: 0,
    },
    due_cycles: [],
    today_appointments: [],
    managed_project_appointments: [
      {
        appointment_id: APPT_ID,
        care_cycle_id: CYCLE_ID,
        contact_id: CONTACT_ID,
        full_name: "Trần Thị Bình",
        phone_normalized: "0912345678",
        worker_code: "NL0001",
        scheduled_at: "2026-12-11T02:00:00.000000Z",
        project_id: "PRJ_01",
        project_name: "Dự án Foxconn",
        assigned_app_user_id: APP_USER_ID,
        assigned_display_name: "NVTD A",
        location_text: "KCN Quế Võ",
        note: "Đón ở cổng B",
      },
    ],
  });
  assert.equal(todayParsed.success, true);

  // API endpoints reject all retired values cleanly with 400 and 0 RPC calls
  const { calls, dependencies } = makeDeps(async () => ({ data: {}, error: null }));

  const badLeadStage = await handleGetCrmLeads(
    makeRequest("/api/crm/leads?stage=WAITING_INTAKE"),
    "true",
    dependencies,
  );
  assert.equal(badLeadStage.status, 400);
  assert.deepEqual(await badLeadStage.json(), { ok: false, code: "INVALID_QUERY" });

  const badAttemptStage = await handlePostCrmAttempt(
    makeRequest(`/api/crm/leads/${CYCLE_ID}/attempts`, {
      method: "POST",
      headers: { "idempotency-key": "idem-ret-1" },
      body: {
        expected_version: 1,
        channel: "CALL",
        outcome_code: "CONNECTED_INTERESTED",
        new_stage: "WAITING_INTAKE",
      },
    }),
    CYCLE_ID,
    "true",
    dependencies,
  );
  assert.equal(badAttemptStage.status, 400);
  assert.deepEqual(await badAttemptStage.json(), { ok: false, code: "CRM_VALIDATION_ERROR" });

  const badAttemptOutcome = await handlePostCrmAttempt(
    makeRequest(`/api/crm/leads/${CYCLE_ID}/attempts`, {
      method: "POST",
      headers: { "idempotency-key": "idem-ret-2" },
      body: {
        expected_version: 1,
        channel: "CALL",
        outcome_code: "CONNECTED_SCHEDULED_JOINING",
      },
    }),
    CYCLE_ID,
    "true",
    dependencies,
  );
  assert.equal(badAttemptOutcome.status, 400);
  assert.deepEqual(await badAttemptOutcome.json(), { ok: false, code: "CRM_VALIDATION_ERROR" });

  const badApptKind = await handlePostCrmAppointment(
    makeRequest(`/api/crm/leads/${CYCLE_ID}/appointments`, {
      method: "POST",
      headers: { "idempotency-key": "idem-ret-3" },
      body: {
        appointment_kind: "JOINING",
        scheduled_at: "2026-12-12T08:00:00+07:00",
      },
    }),
    CYCLE_ID,
    "true",
    dependencies,
  );
  assert.equal(badApptKind.status, 400);
  assert.deepEqual(await badApptKind.json(), { ok: false, code: "CRM_VALIDATION_ERROR" });

  const badTagStage = await handlePostCrmTags(
    makeRequest("/api/crm/tags", {
      method: "POST",
      headers: { "idempotency-key": "idem-ret-4" },
      body: {
        code: "TAG_OLD",
        label: "Tag cũ",
        stage_hint: "WAITING_INTAKE",
      },
    }),
    "true",
    dependencies,
  );
  assert.equal(badTagStage.status, 400);
  assert.deepEqual(await badTagStage.json(), { ok: false, code: "CRM_VALIDATION_ERROR" });

  assert.equal(calls.length, 0);
});

test("Offboarding only_with_phone defaults to true, honors explicit false, rejects invalid values, and calls v3", async () => {
  const defaultParsed = parseListOffboardingQuery(new URLSearchParams(""));
  assert.equal(defaultParsed.ok, true);
  if (defaultParsed.ok) assert.equal(defaultParsed.data.only_with_phone, true);

  const falseParsed = parseListOffboardingQuery(new URLSearchParams("only_with_phone=false"));
  assert.equal(falseParsed.ok, true);
  if (falseParsed.ok) assert.equal(falseParsed.data.only_with_phone, false);

  for (const qs of [
    "only_with_phone=1",
    "only_with_phone=yes",
    "only_with_phone=",
    "only_with_phone=true&only_with_phone=false",
  ]) {
    assert.deepEqual(parseListOffboardingQuery(new URLSearchParams(qs)), {
      ok: false,
      code: "INVALID_QUERY",
    });
  }

  assert.equal(
    parseUpsertFilterPresetBody(
      {
        name: "NLĐ nghỉ gồm cả chưa có SĐT",
        scope_kind: "PERSONAL",
        filter_payload: {
          kind: "OFFBOARDING_FILTER",
          origin_kind: "HRP_DIRECT",
          only_with_phone: false,
        },
      },
      "idem-off-preset",
    ).ok,
    true,
  );

  const { calls, dependencies } = makeDeps(async (fn, args) => {
    assert.equal(fn, "crm_list_offboarding_candidates_v3");
    return {
      data: {
        items: [],
        pagination: { page: 1, page_size: 20, total_count: 0, total_pages: 0 },
        applied_policy: {
          min_off_days: 14,
          recare_cooldown_days: 30,
          excluded_keywords: [],
          only_with_phone: args.p_only_with_phone,
        },
      },
      error: null,
    };
  });

  const resDefault = await handleGetCrmOffboarding(
    makeRequest("/api/crm/offboarding"),
    "true",
    dependencies,
  );
  assert.equal(resDefault.status, 200);
  assert.equal(resDefault.headers.get("cache-control"), "private, no-store");
  assert.equal((await resDefault.json()).data.applied_policy.only_with_phone, true);
  assert.equal(calls[0].fn, "crm_list_offboarding_candidates_v3");
  assert.equal(calls[0].args.p_only_with_phone, true);

  const resFalse = await handleGetCrmOffboarding(
    makeRequest("/api/crm/offboarding?only_with_phone=false&origin_kind=VENDOR"),
    "true",
    dependencies,
  );
  assert.equal(resFalse.status, 200);
  assert.equal((await resFalse.json()).data.applied_policy.only_with_phone, false);
  assert.equal(calls[1].args.p_only_with_phone, false);
  assert.equal(calls[1].args.p_origin_kind, "VENDOR");

  const resBad = await handleGetCrmOffboarding(
    makeRequest("/api/crm/offboarding?only_with_phone=invalid"),
    "true",
    dependencies,
  );
  assert.equal(resBad.status, 400);
  assert.deepEqual(await resBad.json(), { ok: false, code: "INVALID_QUERY" });
  assert.equal(calls.length, 2);

  // Hotfix #3: Offboarding list + enqueue reject CRM_AGENT / CRM_BOD_VIEWER with 403 CRM_FORBIDDEN
  const agentForbidden = makeDeps(async () => ({
    data: null,
    error: { code: "PT403", message: "CRM_FORBIDDEN" },
  }));
  const forbiddenGet = await handleGetCrmOffboarding(
    makeRequest("/api/crm/offboarding"),
    "true",
    agentForbidden.dependencies,
  );
  assert.equal(forbiddenGet.status, 403);
  assert.equal(forbiddenGet.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await forbiddenGet.json(), { ok: false, code: "CRM_FORBIDDEN" });

  const forbiddenPost = await handlePostCrmOffboardingEnqueue(
    makeRequest("/api/crm/offboarding/enqueue", {
      method: "POST",
      headers: { "idempotency-key": "idem-off-agent-forbidden" },
      body: { entry_ids: [ENTRY_ID], assign_to_self: false },
    }),
    "true",
    agentForbidden.dependencies,
  );
  assert.equal(forbiddenPost.status, 403);
  assert.equal(forbiddenPost.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await forbiddenPost.json(), { ok: false, code: "CRM_FORBIDDEN" });
});

test("/api/crm/notifications works for pure internal PM without CRM role, returns 0-PII empty for BOD-only, and enforces CSRF + validation", async () => {
  // 1. Pure internal PM (no CRM role in session capabilities; crm_resolve_actor_access MUST NOT be called)
  const pmNotification = {
    notification_id: NOTIF_ID,
    kind: "PROJECT_APPOINTMENT",
    care_cycle_id: CYCLE_ID,
    appointment_id: APPT_ID,
    dispute_id: null,
    project_id: "PRJ_01",
    title: "Lịch phỏng vấn mới: Trần Thị Bình",
    body: "NVTD A đặt lịch phỏng vấn dự án PRJ_01 lúc 09:00 ngày 11/12.",
    deep_link_path: "/direct-entry/workers",
    is_read: false,
    read_at: null,
    created_at: "2026-12-10T08:00:00.000000Z",
  };
  const pmSetup = makeDeps(
    async (fn) => {
      if (fn === "crm_resolve_actor_access") {
        throw new Error("crm_resolve_actor_access must NOT be called for /api/crm/notifications");
      }
      if (fn === "crm_list_notifications_v1") {
        return { data: { unread_count: 1, items: [pmNotification] }, error: null };
      }
      if (fn === "crm_mark_notifications_read_v1") {
        return { data: { updated_count: 1, unread_count: 0 }, error: null };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    { display_name: "QLDA Không Có Quyền CRM", capabilities: [], scopes: [] },
  );

  const pmGetRes = await handleGetCrmNotifications(
    makeRequest("/api/crm/notifications?limit=30"),
    "true",
    pmSetup.dependencies,
  );
  assert.equal(pmGetRes.status, 200);
  assert.equal(pmGetRes.headers.get("cache-control"), "private, no-store");
  const pmGetJson = await pmGetRes.json();
  assert.equal(pmGetJson.ok, true);
  assert.equal(crmNotificationsListResponseSchema.safeParse(pmGetJson.data).success, true);
  assert.equal(pmGetJson.data.unread_count, 1);
  assert.equal(pmGetJson.data.items[0].deep_link_path, "/direct-entry/workers");
  assert.deepEqual(pmSetup.calls[0], {
    fn: "crm_list_notifications_v1",
    args: { p_auth_subject: AUTH_SUBJECT, p_app_user_id: APP_USER_ID, p_limit: 30 },
  });

  // Default limit when omitted is 30
  const pmDefaultLimitRes = await handleGetCrmNotifications(
    makeRequest("/api/crm/notifications"),
    "true",
    pmSetup.dependencies,
  );
  assert.equal(pmDefaultLimitRes.status, 200);
  assert.equal(pmSetup.calls[1].args.p_limit, 30);

  // Mark single notification read (matches transfer-notifications-control.tsx payload, no Idempotency-Key)
  const pmMarkOne = await handlePostCrmNotificationsRead(
    makeRequest("/api/crm/notifications", {
      method: "POST",
      body: { notification_ids: [NOTIF_ID] },
    }),
    "true",
    pmSetup.dependencies,
  );
  assert.equal(pmMarkOne.status, 200);
  assert.equal(pmMarkOne.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await pmMarkOne.json(), {
    ok: true,
    data: { updated_count: 1, unread_count: 0 },
  });
  assert.deepEqual(pmSetup.calls[2], {
    fn: "crm_mark_notifications_read_v1",
    args: {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
      p_notification_ids: [NOTIF_ID],
      p_mark_all: false,
    },
  });

  // Mark all read
  const pmMarkAll = await handlePostCrmNotificationsRead(
    makeRequest("/api/crm/notifications", {
      method: "POST",
      body: { mark_all: true },
    }),
    "true",
    pmSetup.dependencies,
  );
  assert.equal(pmMarkAll.status, 200);
  assert.deepEqual(pmSetup.calls[3], {
    fn: "crm_mark_notifications_read_v1",
    args: {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
      p_notification_ids: null,
      p_mark_all: true,
    },
  });

  // 2. BOD-only internal user -> 200 with 0-PII empty payload (no 403 console noise)
  const bodSetup = makeDeps(async (fn) => {
    if (fn === "crm_list_notifications_v1") {
      return { data: { unread_count: 0, items: [] }, error: null };
    }
    if (fn === "crm_mark_notifications_read_v1") {
      return { data: { updated_count: 0, unread_count: 0 }, error: null };
    }
    throw new Error(`unexpected rpc ${fn}`);
  });
  const bodGet = await handleGetCrmNotifications(
    makeRequest("/api/crm/notifications?limit=30"),
    "true",
    bodSetup.dependencies,
  );
  assert.equal(bodGet.status, 200);
  assert.deepEqual(await bodGet.json(), { ok: true, data: { unread_count: 0, items: [] } });

  // 3. CSRF rejection, validation, unauthenticated, disabled/external actors
  const csrfRes = await handlePostCrmNotificationsRead(
    makeRequest("/api/crm/notifications", {
      method: "POST",
      headers: { origin: "https://evil.example", host: "bi.local" },
      body: { mark_all: true },
    }),
    "true",
    pmSetup.dependencies,
  );
  assert.equal(csrfRes.status, 403);
  assert.deepEqual(await csrfRes.json(), { ok: false, code: "CSRF_ORIGIN_MISMATCH" });

  for (const badQs of ["?limit=0", "?limit=101", "?limit=abc", "?foo=bar"]) {
    const res = await handleGetCrmNotifications(
      makeRequest(`/api/crm/notifications${badQs}`),
      "true",
      pmSetup.dependencies,
    );
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { ok: false, code: "INVALID_QUERY" });
  }

  for (const badBody of [{}, { mark_all: false }, { notification_ids: [] }, { notification_ids: ["bad"] }, { mark_all: true, extra: 1 }]) {
    const res = await handlePostCrmNotificationsRead(
      makeRequest("/api/crm/notifications", { method: "POST", body: badBody }),
      "true",
      pmSetup.dependencies,
    );
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { ok: false, code: "CRM_VALIDATION_ERROR" });
  }

  const unauthSetup = makeDeps(async () => ({ data: {}, error: null }));
  unauthSetup.dependencies.resolveSession = async () => ({
    actor: { ok: false, reason: "UNAUTHENTICATED" },
  });
  assert.equal(
    (await handleGetCrmNotifications(makeRequest("/api/crm/notifications"), "true", unauthSetup.dependencies)).status,
    401,
  );

  const extSetup = makeDeps(async () => ({ data: {}, error: null }), {
    partner_account: {
      partner_kind: "VENDOR",
      partner_id: "v1",
      account_state: "ACTIVE",
      must_change_password: false,
    },
  });
  assert.equal(
    (await handleGetCrmNotifications(makeRequest("/api/crm/notifications"), "true", extSetup.dependencies)).status,
    403,
  );
  assert.equal(extSetup.calls.length, 0);
});

test("Attribution disputes API handles lookup, list, create, resolve, OCC 409, validation 400, CSRF 403, and BOD 403", async () => {
  // Error code mapping checks
  assert.equal(mapCrmRpcError({ code: "P0002", message: "DISPUTE_NOT_FOUND" }), "DISPUTE_NOT_FOUND");
  assert.equal(mapCrmRpcError({ code: "PT409", message: "DISPUTE_ALREADY_OPEN" }), "DISPUTE_ALREADY_OPEN");
  assert.equal(mapCrmRpcError({ code: "PT409", message: "DISPUTE_NOT_OPEN" }), "DISPUTE_NOT_OPEN");
  assert.equal(
    mapCrmRpcError({ code: "PT409", message: "DISPUTE_REQUIRES_STEP4_HANDOFF" }),
    "DISPUTE_REQUIRES_STEP4_HANDOFF",
  );
  assert.equal(crmHttpStatusForError("DISPUTE_NOT_FOUND"), 404);
  assert.equal(crmHttpStatusForError("DISPUTE_ALREADY_OPEN"), 409);
  assert.equal(crmHttpStatusForError("DISPUTE_NOT_OPEN"), 409);
  assert.equal(crmHttpStatusForError("DISPUTE_REQUIRES_STEP4_HANDOFF"), 409);

  // Lookup key normalization (12-digit CCCD checked before +84 phone)
  assert.equal(normalizeCrmDisputeLookupKey("0012-0001-2345"), "001200012345");
  assert.equal(normalizeCrmDisputeLookupKey("840012345678"), "840012345678");
  assert.equal(normalizeCrmDisputeLookupKey("+84 912 345 678"), "0912345678");
  assert.equal(normalizeCrmDisputeLookupKey("0912"), null);
  assert.equal(normalizeCrmDisputeLookupKey("091234567%"), null);
  assert.equal(normalizeCrmDisputeLookupKey("091234567*"), null);
  assert.equal(normalizeCrmDisputeLookupKey("091234567_"), null);
  assert.equal(normalizeCrmDisputeLookupKey("000000000000"), null);

  const { calls, dependencies } = makeDeps(async (fn) => {
    if (fn === "crm_lookup_entries_for_dispute_v1") {
      return {
        data: {
          items: [
            {
              entry_id: ENTRY_ID,
              worker_code: "NL0001",
              employee_code: "EMP001",
              worker_name: "Nguyễn Văn An",
              project_id: "PRJ_01",
              project_name: "Dự án 01",
              first_work_date: "2026-12-05",
              entry_recruiter_id: CONTACT_ID,
              entry_recruiter_name: "NVTD B",
              crm_conversion_id: null,
              crm_conversion_status: null,
              crm_owner_app_user_id: null,
              crm_owner_name: null,
              has_open_dispute_by_me: false,
            },
          ],
        },
        error: null,
      };
    }
    if (fn === "crm_list_attribution_disputes_v1") {
      return { data: { page: 1, page_size: 20, total: 1, items: [] }, error: null };
    }
    if (fn === "crm_create_attribution_dispute_v1") {
      return {
        data: {
          dispute_id: DISPUTE_ID,
          entry_id: ENTRY_ID,
          care_cycle_id: CYCLE_ID,
          conversion_id: null,
          claimant_app_user_id: APP_USER_ID,
          current_entry_recruiter_id: CONTACT_ID,
          current_crm_owner_app_user_id: null,
          status: "OPEN",
          reason: "Ứng viên đã được tôi tư vấn và chốt phỏng vấn ngày 04/12",
          evidence_snapshot: { captured_at: "2026-12-10T08:00:00Z" },
          version: 1,
          created_at: "2026-12-10T08:00:00Z",
          replayed: false,
        },
        error: null,
      };
    }
    if (fn === "crm_resolve_attribution_dispute_v1") {
      return {
        data: {
          dispute_id: DISPUTE_ID,
          entry_id: ENTRY_ID,
          care_cycle_id: CYCLE_ID,
          conversion_id: APPT_ID,
          claimant_app_user_id: APP_USER_ID,
          previous_crm_owner_app_user_id: null,
          status: "APPROVED_FOR_CLAIMANT",
          resolution_note: "Xác nhận lịch sử cuộc gọi hợp lệ",
          resolved_by_app_user_id: APP_USER_ID,
          resolved_at: "2026-12-10T09:00:00Z",
          version: 2,
          replayed: false,
        },
        error: null,
      };
    }
    throw new Error(`unexpected rpc ${fn}`);
  });

  // 1. POST /api/crm/disputes/lookup (exact phone, exact CCCD, care_cycle_id)
  const lookupPhoneRes = await handlePostCrmDisputesLookup(
    makeRequest("/api/crm/disputes/lookup", {
      method: "POST",
      body: { phone_or_cccd: "+84 912 345 678" },
    }),
    "true",
    dependencies,
  );
  assert.equal(lookupPhoneRes.status, 200);
  assert.equal(lookupPhoneRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(calls[0], {
    fn: "crm_lookup_entries_for_dispute_v1",
    args: {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
      p_phone_or_cccd: "0912345678",
      p_care_cycle_id: null,
    },
  });

  const lookupCycleRes = await handlePostCrmDisputesLookup(
    makeRequest("/api/crm/disputes/lookup", {
      method: "POST",
      body: { care_cycle_id: CYCLE_ID },
    }),
    "true",
    dependencies,
  );
  assert.equal(lookupCycleRes.status, 200);
  assert.equal(calls[1].args.p_phone_or_cccd, null);
  assert.equal(calls[1].args.p_care_cycle_id, CYCLE_ID);

  for (const badLookup of [{}, { phone_or_cccd: "0912" }, { phone_or_cccd: "091234567%" }, { phone_or_cccd: "   " }]) {
    const res = await handlePostCrmDisputesLookup(
      makeRequest("/api/crm/disputes/lookup", { method: "POST", body: badLookup }),
      "true",
      dependencies,
    );
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { ok: false, code: "CRM_VALIDATION_ERROR" });
  }

  // 2. GET /api/crm/disputes
  const listRes = await handleGetCrmDisputes(
    makeRequest("/api/crm/disputes?status=open&page=2&page_size=25"),
    "true",
    dependencies,
  );
  assert.equal(listRes.status, 200);
  assert.equal(listRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(calls[2], {
    fn: "crm_list_attribution_disputes_v1",
    args: {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
      p_status: "OPEN",
      p_page: 2,
      p_page_size: 25,
    },
  });

  assert.equal(
    (await handleGetCrmDisputes(makeRequest("/api/crm/disputes?status=BAD"), "true", dependencies)).status,
    400,
  );

  // 3. POST /api/crm/disputes (201 created, 400 short reason / missing idempotency key)
  const createRes = await handlePostCrmDisputes(
    makeRequest("/api/crm/disputes", {
      method: "POST",
      headers: { "idempotency-key": "idem-disp-1" },
      body: {
        entry_id: ENTRY_ID,
        care_cycle_id: CYCLE_ID,
        reason: "  Ứng viên đã được tôi tư vấn và chốt phỏng vấn ngày 04/12  ",
      },
    }),
    "true",
    dependencies,
  );
  assert.equal(createRes.status, 201);
  assert.equal(createRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(calls[3], {
    fn: "crm_create_attribution_dispute_v1",
    args: {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
      p_entry_id: ENTRY_ID,
      p_reason: "Ứng viên đã được tôi tư vấn và chốt phỏng vấn ngày 04/12",
      p_care_cycle_id: CYCLE_ID,
      p_idempotency_key: "idem-disp-1",
    },
  });

  // Short reason (< 10 chars) -> 400
  const shortReasonRes = await handlePostCrmDisputes(
    makeRequest("/api/crm/disputes", {
      method: "POST",
      headers: { "idempotency-key": "idem-disp-short" },
      body: { entry_id: ENTRY_ID, reason: "Quá ngắn" },
    }),
    "true",
    dependencies,
  );
  assert.equal(shortReasonRes.status, 400);
  assert.deepEqual(await shortReasonRes.json(), { ok: false, code: "CRM_VALIDATION_ERROR" });

  // Missing Idempotency-Key -> 400 IDEMPOTENCY_KEY_INVALID
  const noIdemRes = await handlePostCrmDisputes(
    makeRequest("/api/crm/disputes", {
      method: "POST",
      body: {
        entry_id: ENTRY_ID,
        reason: "Lý do đủ dài để kiểm tra thiếu khóa idempotency",
      },
    }),
    "true",
    dependencies,
  );
  assert.equal(noIdemRes.status, 400);
  assert.deepEqual(await noIdemRes.json(), { ok: false, code: "IDEMPOTENCY_KEY_INVALID" });

  // 4. POST /api/crm/disputes/[disputeId]/resolve
  const resolveRes = await handlePostCrmResolveDispute(
    makeRequest(`/api/crm/disputes/${DISPUTE_ID}/resolve`, {
      method: "POST",
      headers: { "idempotency-key": "idem-resolve-1" },
      body: {
        expected_version: 1,
        decision: "APPROVE_CLAIMANT",
        resolution_note: "  Xác nhận lịch sử cuộc gọi hợp lệ  ",
      },
    }),
    DISPUTE_ID,
    "true",
    dependencies,
  );
  assert.equal(resolveRes.status, 200);
  assert.equal(resolveRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(calls[4], {
    fn: "crm_resolve_attribution_dispute_v1",
    args: {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
      p_dispute_id: DISPUTE_ID,
      p_expected_version: 1,
      p_decision: "APPROVE_CLAIMANT",
      p_resolution_note: "Xác nhận lịch sử cuộc gọi hợp lệ",
      p_idempotency_key: "idem-resolve-1",
    },
  });

  // Invalid decision / short resolution_note / bad disputeId -> 400
  assert.equal(
    (
      await handlePostCrmResolveDispute(
        makeRequest("/api/crm/disputes/not-a-uuid/resolve", {
          method: "POST",
          headers: { "idempotency-key": "idem-bad-1" },
          body: { expected_version: 1, decision: "REJECT", resolution_note: "Đủ dài" },
        }),
        "not-a-uuid",
        "true",
        dependencies,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await handlePostCrmResolveDispute(
        makeRequest(`/api/crm/disputes/${DISPUTE_ID}/resolve`, {
          method: "POST",
          headers: { "idempotency-key": "idem-bad-2" },
          body: { expected_version: 1, decision: "APPROVE", resolution_note: "Đủ dài" },
        }),
        DISPUTE_ID,
        "true",
        dependencies,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await handlePostCrmResolveDispute(
        makeRequest(`/api/crm/disputes/${DISPUTE_ID}/resolve`, {
          method: "POST",
          headers: { "idempotency-key": "idem-bad-3" },
          body: { expected_version: 1, decision: "REJECT", resolution_note: "no" },
        }),
        DISPUTE_ID,
        "true",
        dependencies,
      )
    ).status,
    400,
  );

  // 5. OCC 409 & duplicate open 409 & CSRF 403
  const occSetup = makeDeps(async () => ({
    data: null,
    error: { code: "PT409", message: "VERSION_CONFLICT" },
  }));
  const occRes = await handlePostCrmResolveDispute(
    makeRequest(`/api/crm/disputes/${DISPUTE_ID}/resolve`, {
      method: "POST",
      headers: { "idempotency-key": "idem-occ" },
      body: { expected_version: 1, decision: "REJECT", resolution_note: "Đã xử lý trước" },
    }),
    DISPUTE_ID,
    "true",
    occSetup.dependencies,
  );
  assert.equal(occRes.status, 409);
  assert.deepEqual(await occRes.json(), { ok: false, code: "VERSION_CONFLICT" });

  const dupSetup = makeDeps(async () => ({
    data: null,
    error: { code: "PT409", message: "DISPUTE_ALREADY_OPEN" },
  }));
  const dupRes = await handlePostCrmDisputes(
    makeRequest("/api/crm/disputes", {
      method: "POST",
      headers: { "idempotency-key": "idem-dup" },
      body: { entry_id: ENTRY_ID, reason: "Khiếu nại trùng khiếu nại đang mở" },
    }),
    "true",
    dupSetup.dependencies,
  );
  assert.equal(dupRes.status, 409);
  assert.deepEqual(await dupRes.json(), { ok: false, code: "DISPUTE_ALREADY_OPEN" });

  const step4Setup = makeDeps(async () => ({
    data: null,
    error: { code: "PT409", message: "DISPUTE_REQUIRES_STEP4_HANDOFF" },
  }));
  const step4Res = await handlePostCrmDisputes(
    makeRequest("/api/crm/disputes", {
      method: "POST",
      headers: { "idempotency-key": "idem-step4" },
      body: { entry_id: ENTRY_ID, reason: "Khiếu nại khi chưa lên Bước 4" },
    }),
    "true",
    step4Setup.dependencies,
  );
  assert.equal(step4Res.status, 409);
  assert.deepEqual(await step4Res.json(), { ok: false, code: "DISPUTE_REQUIRES_STEP4_HANDOFF" });

  const csrfDisputeRes = await handlePostCrmDisputes(
    makeRequest("/api/crm/disputes", {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        host: "bi.local",
        "idempotency-key": "idem-csrf",
      },
      body: { entry_id: ENTRY_ID, reason: "Yêu cầu khác nguồn bị chặn bởi CSRF" },
    }),
    "true",
    dependencies,
  );
  assert.equal(csrfDisputeRes.status, 403);
  assert.deepEqual(await csrfDisputeRes.json(), { ok: false, code: "CSRF_ORIGIN_MISMATCH" });

  // 6. CRM_BOD_VIEWER-only -> 403 on ALL 4 /api/crm/disputes/** endpoints
  const bodForbiddenSetup = makeDeps(async () => ({
    data: null,
    error: { code: "PT403", message: "CRM_FORBIDDEN" },
  }));
  const bodLookup = await handlePostCrmDisputesLookup(
    makeRequest("/api/crm/disputes/lookup", {
      method: "POST",
      body: { phone_or_cccd: "0912345678" },
    }),
    "true",
    bodForbiddenSetup.dependencies,
  );
  const bodList = await handleGetCrmDisputes(
    makeRequest("/api/crm/disputes"),
    "true",
    bodForbiddenSetup.dependencies,
  );
  const bodCreate = await handlePostCrmDisputes(
    makeRequest("/api/crm/disputes", {
      method: "POST",
      headers: { "idempotency-key": "idem-bod-1" },
      body: { entry_id: ENTRY_ID, reason: "BoD không được phép mở khiếu nại PII" },
    }),
    "true",
    bodForbiddenSetup.dependencies,
  );
  const bodResolve = await handlePostCrmResolveDispute(
    makeRequest(`/api/crm/disputes/${DISPUTE_ID}/resolve`, {
      method: "POST",
      headers: { "idempotency-key": "idem-bod-2" },
      body: { expected_version: 1, decision: "REJECT", resolution_note: "BoD không có quyền" },
    }),
    DISPUTE_ID,
    "true",
    bodForbiddenSetup.dependencies,
  );
  for (const res of [bodLookup, bodList, bodCreate, bodResolve]) {
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await res.json(), { ok: false, code: "CRM_FORBIDDEN" });
  }
});

test("Hotfix 2 route handlers declare nodejs/force-dynamic/server-only and zero console calls", () => {
  const libDir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  const apiRoot = path.resolve(libDir, "../../app/api/crm");
  const expectedRoutes = [
    ["leads/stop-care/route.ts", ["export async function POST"]],
    ["notifications/route.ts", ["export async function GET", "export async function POST"]],
    ["disputes/route.ts", ["export async function GET", "export async function POST"]],
    ["disputes/lookup/route.ts", ["export async function POST"]],
    ["disputes/[disputeId]/resolve/route.ts", ["export async function POST", "await context.params"]],
    ["handoffs/route.ts", ["export async function GET"]],
    ["handoffs/[conversionId]/reject/route.ts", ["export async function POST", "await context.params"]],
  ];
  for (const [rel, needles] of expectedRoutes) {
    const src = readFileSync(path.join(apiRoot, rel), "utf8");
    assert.match(src, /import "server-only";/, `${rel} must import server-only`);
    assert.match(src, /export const runtime = "nodejs";/, `${rel} must use nodejs runtime`);
    assert.match(src, /export const dynamic = "force-dynamic";/, `${rel} must be force-dynamic`);
    assert.doesNotMatch(src, /console\./, `${rel} must not log`);
    for (const needle of needles) {
      assert.equal(src.includes(needle), true, `${rel} missing ${needle}`);
    }
  }
});

test("Unified Pool & Stop-Care boundaries: CRM_BOD_VIEWER and non-manager forbidden actions map cleanly to 403 CRM_FORBIDDEN", async () => {
  const forbiddenDeps = makeDeps(async () => ({
    data: null,
    error: { code: "PT403", message: "CRM_FORBIDDEN" },
  }));

  const nonMgrMove = await handleManageStopCare(
    makeRequest("/api/crm/leads/stop-care", {
      method: "POST",
      headers: { "idempotency-key": "idem-forbid-move" },
      body: { action: "MOVE_TO_STOP_CARE", care_cycle_ids: [CYCLE_ID] },
    }),
    "true",
    forbiddenDeps.dependencies,
  );
  const nonMgrRestore = await handleManageStopCare(
    makeRequest("/api/crm/leads/stop-care", {
      method: "POST",
      headers: { "idempotency-key": "idem-forbid-restore" },
      body: { action: "RESTORE_TO_POOL", care_cycle_ids: [CYCLE_ID] },
    }),
    "true",
    forbiddenDeps.dependencies,
  );
  const bodPropose = await handleManageStopCare(
    makeRequest("/api/crm/leads/stop-care", {
      method: "POST",
      headers: { "idempotency-key": "idem-forbid-bod" },
      body: {
        action: "PROPOSE_STOP_CARE",
        care_cycle_ids: [CYCLE_ID],
        reason_code: "OTHER",
      },
    }),
    "true",
    forbiddenDeps.dependencies,
  );
  const agentCommonPool = await handleGetCrmLeads(
    makeRequest("/api/crm/leads?pool_view=COMMON_POOL"),
    "true",
    forbiddenDeps.dependencies,
  );
  const agentClaim = await handlePostCrmAssign(
    makeRequest("/api/crm/leads/assign", {
      method: "POST",
      headers: { "idempotency-key": "idem-forbid-claim" },
      body: { action: "CLAIM", claim_count: 1 },
    }),
    "true",
    forbiddenDeps.dependencies,
  );

  for (const res of [nonMgrMove, nonMgrRestore, bodPropose, agentCommonPool, agentClaim]) {
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await res.json(), { ok: false, code: "CRM_FORBIDDEN" });
  }
});

test("/api/crm/handoffs GET & POST reject support pure internal PM without CRM role, block BoD/external with 403, and enforce CSRF + validation + conflict", async () => {
  const CONVERSION_ID = "99999999-9999-4999-8999-999999999999";
  const WORKER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const pendingHandoffItem = {
    conversion_id: CONVERSION_ID,
    care_cycle_id: CYCLE_ID,
    worker_id: WORKER_ID,
    worker_code: "NLD-0002947",
    full_name: "Nguyễn Văn A",
    national_id: "001200012345",
    national_id_masked: "********2345",
    phone: "0912345678",
    target_project_id: "PRJ_B",
    target_project_name: "Dự án B",
    advisor_app_user_id: APP_USER_ID,
    advisor_display_name: "Nguyễn Thị Hoa",
    advisor_recruiter_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    handoff_note: "Ứng viên đi làm sáng mai",
    created_at: "2026-12-11T03:00:00.000Z",
    protection_expires_at: "2027-01-10T03:00:00.000Z",
  };

  // 1. Pure internal PM (no CRM role; crm_resolve_actor_access MUST NOT be called)
  const pmSetup = makeDeps(
    async (fn) => {
      if (fn === "crm_resolve_actor_access") {
        throw new Error("crm_resolve_actor_access must NOT be called for /api/crm/handoffs");
      }
      if (fn === "crm_list_pm_pending_handoffs_v1") {
        return { data: { total_count: 1, items: [pendingHandoffItem] }, error: null };
      }
      if (fn === "crm_reject_pm_handoff_v1") {
        return {
          data: {
            conversion_id: CONVERSION_ID,
            care_cycle_id: CYCLE_ID,
            status: "REJECTED",
            reason: "Ứng viên không đến nhận việc",
            cycle_stage: "CONTACTING",
            replayed: false,
          },
          error: null,
        };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    { display_name: "QLDA Không Có Quyền CRM", capabilities: [], scopes: [] },
  );

  const getAllRes = await handleGetCrmHandoffs(
    makeRequest("/api/crm/handoffs"),
    "true",
    pmSetup.dependencies,
  );
  assert.equal(getAllRes.status, 200);
  assert.equal(getAllRes.headers.get("cache-control"), "private, no-store");
  const getAllJson = await getAllRes.json();
  assert.equal(getAllJson.ok, true);
  assert.equal(crmPmPendingHandoffsListResponseSchema.safeParse(getAllJson.data).success, true);
  assert.equal(getAllJson.data.total_count, 1);
  assert.deepEqual(pmSetup.calls[0], {
    fn: "crm_list_pm_pending_handoffs_v1",
    args: {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
      p_project_id: null,
    },
  });

  const getProjRes = await handleGetCrmHandoffs(
    makeRequest("/api/crm/handoffs?project_id=PRJ_B"),
    "true",
    pmSetup.dependencies,
  );
  assert.equal(getProjRes.status, 200);
  assert.equal(pmSetup.calls[1].args.p_project_id, "PRJ_B");

  const rejectRes = await handlePostCrmRejectHandoff(
    makeRequest(`/api/crm/handoffs/${CONVERSION_ID}/reject`, {
      method: "POST",
      headers: { "idempotency-key": "idem-pm-reject-1" },
      body: { reason: "  Ứng viên không đến nhận việc  " },
    }),
    CONVERSION_ID,
    "true",
    pmSetup.dependencies,
  );
  assert.equal(rejectRes.status, 200);
  assert.equal(rejectRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await rejectRes.json(), {
    ok: true,
    data: {
      conversion_id: CONVERSION_ID,
      care_cycle_id: CYCLE_ID,
      status: "REJECTED",
      reason: "Ứng viên không đến nhận việc",
      cycle_stage: "CONTACTING",
      replayed: false,
    },
  });
  assert.deepEqual(pmSetup.calls[2], {
    fn: "crm_reject_pm_handoff_v1",
    args: {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
      p_conversion_id: CONVERSION_ID,
      p_reason: "Ứng viên không đến nhận việc",
      p_idempotency_key: "idem-pm-reject-1",
    },
  });

  // 2. BoD-only / wrong-project PM -> 403 CRM_FORBIDDEN; non-pending -> 409 HANDOFF_NOT_PENDING
  const bodSetup = makeDeps(async () => ({
    data: null,
    error: { code: "PT403", message: "CRM_FORBIDDEN" },
  }));
  const bodListRes = await handleGetCrmHandoffs(
    makeRequest("/api/crm/handoffs"),
    "true",
    bodSetup.dependencies,
  );
  assert.equal(bodListRes.status, 403);
  assert.equal(bodListRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await bodListRes.json(), { ok: false, code: "CRM_FORBIDDEN" });

  const bodRejectRes = await handlePostCrmRejectHandoff(
    makeRequest(`/api/crm/handoffs/${CONVERSION_ID}/reject`, {
      method: "POST",
      headers: { "idempotency-key": "idem-bod-reject" },
      body: { reason: "Không đủ điều kiện" },
    }),
    CONVERSION_ID,
    "true",
    bodSetup.dependencies,
  );
  assert.equal(bodRejectRes.status, 403);
  assert.deepEqual(await bodRejectRes.json(), { ok: false, code: "CRM_FORBIDDEN" });

  const conflictSetup = makeDeps(async () => ({
    data: null,
    error: { code: "PT409", message: "HANDOFF_NOT_PENDING" },
  }));
  const conflictRes = await handlePostCrmRejectHandoff(
    makeRequest(`/api/crm/handoffs/${CONVERSION_ID}/reject`, {
      method: "POST",
      headers: { "idempotency-key": "idem-dup-reject" },
      body: { reason: "Đã xử lý trước đó" },
    }),
    CONVERSION_ID,
    "true",
    conflictSetup.dependencies,
  );
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await conflictRes.json(), { ok: false, code: "HANDOFF_NOT_PENDING" });

  // 3. CSRF, query/body validation, missing idempotency key, unauthenticated, external actor
  const csrfRes = await handlePostCrmRejectHandoff(
    makeRequest(`/api/crm/handoffs/${CONVERSION_ID}/reject`, {
      method: "POST",
      headers: { origin: "https://evil.example", host: "bi.local", "idempotency-key": "idem-csrf" },
      body: { reason: "Không đến" },
    }),
    CONVERSION_ID,
    "true",
    pmSetup.dependencies,
  );
  assert.equal(csrfRes.status, 403);
  assert.deepEqual(await csrfRes.json(), { ok: false, code: "CSRF_ORIGIN_MISMATCH" });

  const badQuery = await handleGetCrmHandoffs(
    makeRequest("/api/crm/handoffs?unknown=1"),
    "true",
    pmSetup.dependencies,
  );
  assert.equal(badQuery.status, 400);
  assert.deepEqual(await badQuery.json(), { ok: false, code: "INVALID_QUERY" });

  const shortReason = await handlePostCrmRejectHandoff(
    makeRequest(`/api/crm/handoffs/${CONVERSION_ID}/reject`, {
      method: "POST",
      headers: { "idempotency-key": "idem-short" },
      body: { reason: "ok" },
    }),
    CONVERSION_ID,
    "true",
    pmSetup.dependencies,
  );
  assert.equal(shortReason.status, 400);
  assert.deepEqual(await shortReason.json(), { ok: false, code: "CRM_VALIDATION_ERROR" });

  const missingIdem = await handlePostCrmRejectHandoff(
    makeRequest(`/api/crm/handoffs/${CONVERSION_ID}/reject`, {
      method: "POST",
      body: { reason: "Không đến nhận việc" },
    }),
    CONVERSION_ID,
    "true",
    pmSetup.dependencies,
  );
  assert.equal(missingIdem.status, 400);
  assert.deepEqual(await missingIdem.json(), { ok: false, code: "IDEMPOTENCY_KEY_INVALID" });

  const unauthSetup = makeDeps(async () => ({ data: {}, error: null }));
  unauthSetup.dependencies.resolveSession = async () => ({
    actor: { ok: false, reason: "UNAUTHENTICATED" },
  });
  assert.equal(
    (await handleGetCrmHandoffs(makeRequest("/api/crm/handoffs"), "true", unauthSetup.dependencies)).status,
    401,
  );

  const extSetup = makeDeps(async () => ({ data: {}, error: null }), {
    partner_account: {
      partner_kind: "VENDOR",
      partner_id: "v1",
      account_state: "ACTIVE",
      must_change_password: false,
    },
  });
  assert.equal(
    (await handleGetCrmHandoffs(makeRequest("/api/crm/handoffs"), "true", extSetup.dependencies)).status,
    403,
  );

  // Notification schema accepts PROJECT_HANDOFF and PROJECT_HANDOFF_REJECTED
  assert.equal(
    crmNotificationsListResponseSchema.safeParse({
      unread_count: 2,
      items: [
        {
          notification_id: NOTIF_ID,
          kind: "PROJECT_HANDOFF",
          care_cycle_id: CYCLE_ID,
          appointment_id: null,
          dispute_id: null,
          project_id: "PRJ_B",
          title: "CRM bàn giao ứng viên nhận việc: Nguyễn Văn A (NLD-0002947)",
          body: "Nguyễn Thị Hoa bàn giao ứng viên sang Dự án B.",
          deep_link_path: "/workforce/workers?tab=crm-handoff",
          is_read: false,
          read_at: null,
          created_at: "2026-12-11T03:00:00.000Z",
        },
        {
          notification_id: DISPUTE_ID,
          kind: "PROJECT_HANDOFF_REJECTED",
          care_cycle_id: CYCLE_ID,
          appointment_id: null,
          dispute_id: null,
          project_id: "PRJ_B",
          title: "QLDA trả lại bàn giao: Nguyễn Văn A (NLD-0002947)",
          body: "QLDA đã trả lại hồ sơ bàn giao. Lý do: Ứng viên đổi ý",
          deep_link_path: "/crm/leads",
          is_read: false,
          read_at: null,
          created_at: "2026-12-11T03:05:00.000Z",
        },
        {
          notification_id: APPT_ID,
          kind: "INTAKE_MISMATCH_ALERT",
          care_cycle_id: CYCLE_ID,
          appointment_id: null,
          dispute_id: null,
          project_id: "PRJ_A",
          title: "Lệch tiếp nhận dự án: Hoàng Thị Dung (NLD-0001186)",
          body: "Ứng viên được ghi nhận khác nguồn tuyển CRM.",
          deep_link_path: `/crm/leads?open_cycle_id=${CYCLE_ID}`,
          is_read: false,
          read_at: null,
          created_at: "2026-12-11T03:10:00.000Z",
        },
      ],
    }).success,
    true,
  );
});

test("/api/crm/leads/[careCycleId]/acknowledge-mismatch confirms pending mismatch, enforces CSRF/idempotency, and maps PT409 MISMATCH_NOT_PENDING / DISPUTE_OPEN_CANNOT_ACKNOWLEDGE", async () => {
  const CONVERSION_ID = "99999999-9999-4999-8999-999999999999";
  const ackSetup = makeDeps(async (fn) => {
    if (fn === "crm_acknowledge_intake_mismatch_v1") {
      return {
        data: {
          care_cycle_id: CYCLE_ID,
          conversion_id: CONVERSION_ID,
          conversion_status: "CONFIRMED",
          cycle_queue_state: "CLOSED",
          cycle_stage: "CONVERTED",
          entry_id: ENTRY_ID,
          replayed: false,
        },
        error: null,
      };
    }
    throw new Error(`unexpected rpc ${fn}`);
  });

  const okRes = await handlePostCrmAcknowledgeIntakeMismatch(
    makeRequest(`/api/crm/leads/${CYCLE_ID}/acknowledge-mismatch`, {
      method: "POST",
      headers: { "idempotency-key": "idem-ack-mismatch-1" },
      body: { note: "  Đồng ý ghi công theo thực tế  " },
    }),
    CYCLE_ID,
    "true",
    ackSetup.dependencies,
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await okRes.json(), {
    ok: true,
    data: {
      care_cycle_id: CYCLE_ID,
      conversion_id: CONVERSION_ID,
      conversion_status: "CONFIRMED",
      cycle_queue_state: "CLOSED",
      cycle_stage: "CONVERTED",
      entry_id: ENTRY_ID,
      replayed: false,
    },
  });
  assert.deepEqual(ackSetup.calls[0], {
    fn: "crm_acknowledge_intake_mismatch_v1",
    args: {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
      p_care_cycle_id: CYCLE_ID,
      p_note: "Đồng ý ghi công theo thực tế",
      p_idempotency_key: "idem-ack-mismatch-1",
    },
  });

  for (const errToken of ["MISMATCH_NOT_PENDING", "DISPUTE_OPEN_CANNOT_ACKNOWLEDGE"]) {
    const conflictDeps = makeDeps(async () => ({
      data: null,
      error: { code: "PT409", message: errToken },
    }));
    const res = await handlePostCrmAcknowledgeIntakeMismatch(
      makeRequest(`/api/crm/leads/${CYCLE_ID}/acknowledge-mismatch`, {
        method: "POST",
        headers: { "idempotency-key": `idem-${errToken}` },
        body: {},
      }),
      CYCLE_ID,
      "true",
      conflictDeps.dependencies,
    );
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { ok: false, code: errToken });
  }

  const csrfRes = await handlePostCrmAcknowledgeIntakeMismatch(
    makeRequest(`/api/crm/leads/${CYCLE_ID}/acknowledge-mismatch`, {
      method: "POST",
      headers: { origin: "https://evil.example", host: "bi.local", "idempotency-key": "idem-csrf" },
      body: {},
    }),
    CYCLE_ID,
    "true",
    ackSetup.dependencies,
  );
  assert.equal(csrfRes.status, 403);
  assert.deepEqual(await csrfRes.json(), { ok: false, code: "CSRF_ORIGIN_MISMATCH" });

  const noIdemRes = await handlePostCrmAcknowledgeIntakeMismatch(
    makeRequest(`/api/crm/leads/${CYCLE_ID}/acknowledge-mismatch`, {
      method: "POST",
      body: {},
    }),
    CYCLE_ID,
    "true",
    ackSetup.dependencies,
  );
  assert.equal(noIdemRes.status, 400);
  assert.deepEqual(await noIdemRes.json(), { ok: false, code: "IDEMPOTENCY_KEY_INVALID" });
});

test("POST /api/crm/leads/[careCycleId]/recheck-dispute & POST /api/crm/disputes/[disputeId]/qlda-respond enforce CSRF, Idempotency-Key, validation, pure-QLDA bypass, and 409 error mapping", async () => {
  const CONVERSION_ID = "99999999-9999-4999-8999-999999999999";

  // 1. recheck-dispute calls crm_recheck_cycle_dispute_status_v1
  const recheckSetup = makeDeps(async (fn) => {
    if (fn === "crm_recheck_cycle_dispute_status_v1") {
      return {
        data: {
          settled: true,
          outcome: "CONFIRMED_FOR_ADVISOR",
          auto_fixed: true,
          care_cycle_id: CYCLE_ID,
          queue_state: "CLOSED",
          stage: "CONVERTED",
          intake_status: null,
          replayed: false,
        },
        error: null,
      };
    }
    throw new Error(`unexpected rpc ${fn}`);
  });

  const recheckOk = await handlePostCrmRecheckCycleDispute(
    makeRequest(`/api/crm/leads/${CYCLE_ID}/recheck-dispute`, {
      method: "POST",
      headers: { "idempotency-key": "idem-recheck-1" },
      body: {},
    }),
    CYCLE_ID,
    "true",
    recheckSetup.dependencies,
  );
  assert.equal(recheckOk.status, 200);
  const recheckJson = await recheckOk.json();
  assert.equal(recheckJson.ok, true);
  assert.equal(recheckJson.data.settled, true);
  assert.deepEqual(recheckSetup.calls[0], {
    fn: "crm_recheck_cycle_dispute_status_v1",
    args: {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
      p_care_cycle_id: CYCLE_ID,
      p_idempotency_key: "idem-recheck-1",
    },
  });

  // 2. qlda-respond skips crm_resolve_actor_access so pure internal QLDA without CRM role can respond
  const qldaSetup = makeDeps(
    async (fn) => {
      if (fn === "crm_resolve_actor_access") {
        throw new Error("crm_resolve_actor_access must NOT be called for /api/crm/disputes/[id]/qlda-respond");
      }
      if (fn === "crm_respond_qlda_attribution_dispute_v1") {
        return {
          data: {
            dispute_id: DISPUTE_ID,
            entry_id: ENTRY_ID,
            care_cycle_id: CYCLE_ID,
            conversion_id: CONVERSION_ID,
            status: "APPROVED_FOR_CLAIMANT",
            qlda_response_status: "HANDLED",
            qlda_response_note: null,
            qlda_responded_by_app_user_id: APP_USER_ID,
            qlda_responded_at: "2026-12-11T12:00:00.000Z",
            entry_recruiter_updated: true,
            updated_recruiter_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            version: 2,
            replayed: false,
          },
          error: null,
        };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    { display_name: "QLDA Thuần", capabilities: [], scopes: [] },
  );

  // DECLINED without >=3 char note fails validation 400 with 0 RPC calls
  const badDecline = await handlePostCrmRespondQldaDispute(
    makeRequest(`/api/crm/disputes/${DISPUTE_ID}/qlda-respond`, {
      method: "POST",
      headers: { "idempotency-key": "idem-qlda-bad" },
      body: { decision: "DECLINED", note: "ok" },
    }),
    DISPUTE_ID,
    "true",
    qldaSetup.dependencies,
  );
  assert.equal(badDecline.status, 400);
  assert.deepEqual(await badDecline.json(), { ok: false, code: "CRM_VALIDATION_ERROR" });
  assert.equal(qldaSetup.calls.length, 0);

  // HANDLED with empty note succeeds
  const handledRes = await handlePostCrmRespondQldaDispute(
    makeRequest(`/api/crm/disputes/${DISPUTE_ID}/qlda-respond`, {
      method: "POST",
      headers: { "idempotency-key": "idem-qlda-handled-1" },
      body: { decision: "HANDLED" },
    }),
    DISPUTE_ID,
    "true",
    qldaSetup.dependencies,
  );
  assert.equal(handledRes.status, 200);
  const handledJson = await handledRes.json();
  assert.equal(handledJson.ok, true);
  assert.equal(handledJson.data.entry_recruiter_updated, true);
  assert.deepEqual(qldaSetup.calls[0], {
    fn: "crm_respond_qlda_attribution_dispute_v1",
    args: {
      p_auth_subject: AUTH_SUBJECT,
      p_app_user_id: APP_USER_ID,
      p_dispute_id: DISPUTE_ID,
      p_decision: "HANDLED",
      p_note: null,
      p_idempotency_key: "idem-qlda-handled-1",
    },
  });

  // DISPUTE_QLDA_ALREADY_RESPONDED maps to 409
  const alreadySetup = makeDeps(async () => ({
    data: null,
    error: { code: "PT409", message: "DISPUTE_QLDA_ALREADY_RESPONDED" },
  }));
  const conflictRes = await handlePostCrmRespondQldaDispute(
    makeRequest(`/api/crm/disputes/${DISPUTE_ID}/qlda-respond`, {
      method: "POST",
      headers: { "idempotency-key": "idem-qlda-dup" },
      body: { decision: "DECLINED", note: "Đã xác nhận nguồn riêng tại cổng" },
    }),
    DISPUTE_ID,
    "true",
    alreadySetup.dependencies,
  );
  assert.equal(conflictRes.status, 409);
  assert.deepEqual(await conflictRes.json(), { ok: false, code: "DISPUTE_QLDA_ALREADY_RESPONDED" });
});

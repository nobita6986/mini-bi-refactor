import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CRM_AGENT_STOP_CARE_REASON_CODES,
  CRM_ASSIGNMENT_ORIGINS,
  CRM_ASSIGN_ACTIONS,
  CRM_NOTIFICATION_KINDS,
  CRM_OFFBOARDING_ORIGIN_KINDS,
  CRM_POOL_VIEWS,
  CRM_STOP_CARE_ACTIONS,
  CRM_STOP_CARE_REASON_CODES,
  CRM_STOP_CARE_REASON_LABELS,
  canActorMutateCycleTags,
  canActorQuickMoveCycleStage,
  crmAccessSchema,
  crmCareCycleDetailSchema,
  crmCatalogsSchema,
  crmHttpStatusForError,
  crmPmPendingHandoffsListResponseSchema,
  crmTodayWorkspaceSchema,
  formatCrmAssignmentOriginLabel,
  normalizeCrmCccd12,
  normalizeCrmPhone,
  parseAcknowledgeIntakeMismatchBody,
  parseAnalyticsSummaryQuery,
  parseAssignOrClaimCyclesBody,
  parseCleanupStandardPoolBody,
  parseConvertTier1ByCccdBody,
  parseCreateManualLeadBody,
  parseDeleteFilterPresetRequest,
  parseEnqueueOffboardingBody,
  parseListCampaignsQuery,
  parseListCareCyclesQuery,
  parseListOffboardingQuery,
  parseListPmPendingHandoffsQuery,
  parseListReconcileQuery,
  parseListTagsQuery,
  parseManageStopCareBody,
  parsePhoneCheckBody,
  parseRecordContactAttemptBody,
  parseRejectPmHandoffBody,
  parseResolveReconcileBody,
  parseSetCareCycleTagsBody,
  parseUpdatePolicyBody,
  parseUpsertAppointmentBody,
  parseUpsertCampaignBody,
  parseUpsertDispatchWeightBody,
  parseUpsertFilterPresetBody,
  parseUpsertTagBody,
  resolveIdempotencyKey,
} from "./crm-contract.ts";

const CYCLE_ID = "11111111-1111-4111-8111-111111111111";
const TAG_A = "22222222-2222-4222-8222-222222222222";
const TAG_B = "33333333-3333-4333-8333-333333333333";
const USER_ID = "44444444-4444-4444-8444-444444444444";
const PARK_ID = "55555555-5555-4555-8555-555555555555";
const CAMP_ID = "66666666-6666-4666-8666-666666666666";

test("normalizeCrmPhone & normalizeCrmCccd12 handle VN formats and reject invalid inputs", () => {
  assert.equal(normalizeCrmPhone("0912 345 678"), "0912345678");
  assert.equal(normalizeCrmPhone("+84 (912) 345-678"), "0912345678");
  assert.equal(normalizeCrmPhone("84912345678"), "0912345678");
  assert.equal(normalizeCrmPhone("12345"), null);
  assert.equal(normalizeCrmPhone("0912345678\n"), null);

  assert.equal(normalizeCrmCccd12("001200012345"), "001200012345");
  assert.equal(normalizeCrmCccd12("0012-0001-2345"), "001200012345");
  assert.equal(normalizeCrmCccd12("000000000000"), null);
  assert.equal(normalizeCrmCccd12("123456789"), null);
});

test("resolveIdempotencyKey accepts header or body, rejects mismatch/control/missing", () => {
  assert.deepEqual(resolveIdempotencyKey("key-1", undefined), { ok: true, data: "key-1" });
  assert.deepEqual(resolveIdempotencyKey(null, " key-2 "), { ok: true, data: "key-2" });
  assert.deepEqual(resolveIdempotencyKey("same", "same"), { ok: true, data: "same" });
  assert.equal(resolveIdempotencyKey("a", "b").ok, false);
  assert.equal(resolveIdempotencyKey(null, undefined).ok, false);
  assert.equal(resolveIdempotencyKey("bad\nkey", undefined).ok, false);
});

test("parseListCareCyclesQuery supports Gói 2 tag_ids (CSV + repeated) and schedule_filter", () => {
  const params = new URLSearchParams(
    `queue_state=assigned&stage=contacting&tag_ids=${TAG_A},${TAG_B}&tag_ids=${TAG_A}&schedule_filter=today&only_overdue=true&page=2&page_size=50`,
  );
  const parsed = parseListCareCyclesQuery(params);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.data.queue_state, "ASSIGNED");
  assert.equal(parsed.data.stage, "CONTACTING");
  assert.deepEqual(parsed.data.tag_ids, [TAG_A, TAG_B]);
  assert.equal(parsed.data.schedule_filter, "TODAY");
  assert.equal(parsed.data.only_overdue, true);
  assert.equal(parsed.data.page, 2);
  assert.equal(parsed.data.page_size, 50);

  assert.equal(parseListCareCyclesQuery(new URLSearchParams("unknown=1")).ok, false);
  assert.equal(parseListCareCyclesQuery(new URLSearchParams("schedule_filter=INVALID")).ok, false);
  assert.equal(parseListCareCyclesQuery(new URLSearchParams("tag_ids=not-a-uuid")).ok, false);
  assert.equal(parseListCareCyclesQuery(new URLSearchParams("page_size=101")).ok, false);
  const openQueue = parseListCareCyclesQuery(new URLSearchParams("queue_state=open&stage=pending_intake"));
  assert.equal(openQueue.ok, true);
  if (openQueue.ok) {
    assert.equal(openQueue.data.queue_state, "OPEN");
    assert.equal(openQueue.data.stage, "PENDING_INTAKE");
  }

  // JSON-array string tag_ids shim for mobile clients
  const jsonTagArray = parseListCareCyclesQuery(
    new URLSearchParams({ tag_ids: `  ${JSON.stringify([TAG_A, TAG_B, TAG_A])}  ` }),
  );
  assert.equal(jsonTagArray.ok, true);
  if (jsonTagArray.ok) {
    assert.deepEqual(jsonTagArray.data.tag_ids, [TAG_A, TAG_B]);
  }
  const emptyJsonTagArray = parseListCareCyclesQuery(new URLSearchParams({ tag_ids: " [ ] " }));
  assert.equal(emptyJsonTagArray.ok, true);
  if (emptyJsonTagArray.ok) {
    assert.equal(emptyJsonTagArray.data.tag_ids, null);
  }
  for (const invalidJsonTags of [
    "[invalid-json]",
    '["not-a-uuid"]',
    '[""]',
    "[123]",
    "[null]",
    '{"tag":1}',
  ]) {
    assert.deepEqual(
      parseListCareCyclesQuery(new URLSearchParams({ tag_ids: invalidJsonTags })),
      { ok: false, code: "INVALID_QUERY" },
      invalidJsonTags,
    );
  }
});

test("parsePhoneCheckBody normalizes phone and rejects invalid or extra keys", () => {
  assert.deepEqual(parsePhoneCheckBody({ phone: "+84 912 345 678" }), {
    ok: true,
    data: { phone: "0912345678" },
  });
  assert.equal(parsePhoneCheckBody({ phone: "abc" }).ok, false);
  assert.equal(parsePhoneCheckBody({ phone: "0912345678", extra: 1 }).ok, false);
});

test("lead creation, assign, tags, attempt, appointment, and tier1-cccd parsers validate strictly", () => {
  const lead = parseCreateManualLeadBody(
    {
      full_name: "  Nguyễn   Văn  An ",
      phone: "+84 912 345 678",
      desired_project_id: "PRJ_01",
      desired_industrial_park_id: PARK_ID,
      campaign_id: CAMP_ID,
      birth_year: 1995,
    },
    "idem-lead-1",
  );
  assert.equal(lead.ok, true);
  if (lead.ok) {
    assert.equal(lead.data.full_name, "Nguyễn Văn An");
    assert.equal(lead.data.phone, "0912345678");
    assert.equal(lead.data.source_channel, "MANUAL");
    assert.equal(lead.data.assign_to_self, true);
  }

  assert.equal(
    parseAssignOrClaimCyclesBody(
      { action: "ASSIGN", care_cycle_ids: [CYCLE_ID], target_app_user_id: USER_ID },
      "idem-assign-1",
    ).ok,
    true,
  );
  assert.equal(
    parseAssignOrClaimCyclesBody({ action: "ASSIGN", care_cycle_ids: [CYCLE_ID] }, "idem").ok,
    false,
  );

  assert.equal(
    parseSetCareCycleTagsBody(
      { care_cycle_ids: [CYCLE_ID], tag_ids: [], mode: "SET" },
      "idem-tags-1",
    ).ok,
    true,
  );
  assert.equal(
    parseSetCareCycleTagsBody(
      { care_cycle_ids: [], tag_ids: [TAG_A], mode: "ADD" },
      "idem-tags-2",
    ).ok,
    false,
  );

  assert.equal(
    parseRecordContactAttemptBody(
      CYCLE_ID,
      {
        expected_version: 1,
        channel: "CALL",
        outcome_code: "CONNECTED_CALLBACK",
        is_meaningful_two_way: true,
        next_action_due_at: "2026-12-10T08:00:00Z",
      },
      "idem-attempt-1",
    ).ok,
    true,
  );

  assert.equal(
    parseUpsertAppointmentBody(
      CYCLE_ID,
      {
        appointment_kind: "INTERVIEW",
        scheduled_at: "2026-12-12T08:00:00+07:00",
        handoff_phone: "0988777666",
      },
      "idem-appt-1",
    ).ok,
    true,
  );
  assert.equal(
    parseUpsertAppointmentBody(
      CYCLE_ID,
      {
        appointment_id: TAG_A,
        scheduled_at: "2026-12-12T08:00:00Z",
      },
      "idem-appt-2",
    ).ok,
    false,
  );

  const tier1 = parseConvertTier1ByCccdBody(
    CYCLE_ID,
    {
      cccd: "0012-0001-2345",
      display_name: "Trần Thị Bình",
      date_of_birth: "1998-05-20",
      phone: "0912345678",
      target_project_id: "PRJ_01",
    },
    "idem-cccd-1",
  );
  assert.equal(tier1.ok, true);
  if (tier1.ok) {
    assert.equal(tier1.data.cccd, "001200012345");
    assert.equal(tier1.data.date_of_birth, "1998-05-20");
    assert.equal(tier1.data.target_project_id, "PRJ_01");
  }
  const badDob = parseConvertTier1ByCccdBody(
    CYCLE_ID,
    {
      cccd: "001200012345",
      display_name: "Test",
      target_project_id: "PRJ_01",
      date_of_birth: "2026-02-31",
    },
    "idem-cccd-bad",
  );
  assert.equal(badDob.ok, false);
  if (!badDob.ok) assert.equal(badDob.code, "CRM_VALIDATION_ERROR");

  // Required target_project_id -> TARGET_PROJECT_REQUIRED (400)
  for (const raw of [
    { cccd: "001200012345", display_name: "Test" },
    { cccd: "001200012345", display_name: "Test", target_project_id: null },
    { cccd: "001200012345", display_name: "Test", target_project_id: "   " },
    { use_linked_worker_cccd: true, target_project_id: "" },
  ]) {
    const missingProj = parseConvertTier1ByCccdBody(CYCLE_ID, raw, "idem-no-proj");
    assert.equal(missingProj.ok, false);
    if (!missingProj.ok) assert.equal(missingProj.code, "TARGET_PROJECT_REQUIRED");
  }

  // Linked CCCD_12 profile: allow blank/omitted cccd & display_name
  const linkedOmit = parseConvertTier1ByCccdBody(
    CYCLE_ID,
    {
      use_linked_worker_cccd: true,
      target_project_id: "PRJ_B",
      note: "Ứng viên đi làm sáng mai",
    },
    "idem-linked-1",
  );
  assert.equal(linkedOmit.ok, true);
  if (linkedOmit.ok) {
    assert.equal(linkedOmit.data.cccd, null);
    assert.equal(linkedOmit.data.display_name, null);
    assert.equal(linkedOmit.data.target_project_id, "PRJ_B");
    assert.equal(linkedOmit.data.note, "Ứng viên đi làm sáng mai");
  }

  const linkedNull = parseConvertTier1ByCccdBody(
    CYCLE_ID,
    {
      cccd: null,
      display_name: null,
      target_project_id: "PRJ_B",
    },
    "idem-linked-2",
  );
  assert.equal(linkedNull.ok, true);
  if (linkedNull.ok) {
    assert.equal(linkedNull.data.cccd, null);
    assert.equal(linkedNull.data.display_name, null);
  }

  // If cccd IS provided (even with use_linked_worker_cccd: true), still enforce 12 digits + non-empty display_name
  assert.equal(
    parseConvertTier1ByCccdBody(
      CYCLE_ID,
      { use_linked_worker_cccd: true, cccd: "12345", display_name: "Test", target_project_id: "PRJ_B" },
      "idem-bad-cccd",
    ).ok,
    false,
  );
  assert.equal(
    parseConvertTier1ByCccdBody(
      CYCLE_ID,
      { use_linked_worker_cccd: true, cccd: "001200012345", display_name: "   ", target_project_id: "PRJ_B" },
      "idem-no-name",
    ).ok,
    false,
  );
  assert.equal(
    parseConvertTier1ByCccdBody(
      CYCLE_ID,
      { use_linked_worker_cccd: false, target_project_id: "PRJ_B" },
      "idem-explicit-false",
    ).ok,
    false,
  );
});

test("offboarding, reconcile, policy, presets, campaigns, tags, and analytics parsers work", () => {
  const offb = parseListOffboardingQuery(
    new URLSearchParams("min_off_days=0&excluded_keywords=sa thải,bỏ vị trí&page=1"),
  );
  assert.equal(offb.ok, true);
  if (offb.ok) {
    assert.equal(offb.data.min_off_days, 0);
    assert.equal(offb.data.only_with_phone, true);
    assert.deepEqual(offb.data.excluded_keywords, ["sa thải", "bỏ vị trí"]);
  }

  assert.equal(
    parseEnqueueOffboardingBody({ entry_ids: [CYCLE_ID], assign_to_self: true }, "idem-enq").ok,
    true,
  );
  assert.equal(
    parseListReconcileQuery(new URLSearchParams("status=confirmed&page=1&page_size=25")).ok,
    true,
  );
  assert.equal(
    parseResolveReconcileBody(
      CYCLE_ID,
      { expected_version: 2, decision: "APPROVE", reason: "Khớp hồ sơ nhận việc" },
      "idem-res",
    ).ok,
    true,
  );
  assert.equal(
    parseUpdatePolicyBody(
      {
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
      "idem-pol",
    ).ok,
    true,
  );
  assert.equal(
    parseUpsertFilterPresetBody(
      { name: "Quá hạn hôm nay", scope_kind: "PERSONAL", filter_payload: { only_overdue: true } },
      "idem-pre",
    ).ok,
    true,
  );
  assert.equal(
    parseDeleteFilterPresetRequest(
      CYCLE_ID,
      new URLSearchParams("expected_version=3"),
      undefined,
      "idem-del",
    ).ok,
    true,
  );
  assert.equal(
    parseListCampaignsQuery(new URLSearchParams("include_inactive=true&search=fb")).ok,
    true,
  );
  assert.equal(
    parseUpsertCampaignBody(
      { code: "FB_Q4_2026", name: "Chiến dịch Facebook Q4", channel_hint: "FACEBOOK" },
      "idem-cmp",
    ).ok,
    true,
  );
  assert.equal(parseListTagsQuery(new URLSearchParams("include_inactive=true")).ok, true);
  const tag = parseUpsertTagBody(
    { code: "moi_tiep_nhan", label: "Mới tiếp nhận", color_key: "sky", stage_hint: "NEW" },
    "idem-tag",
  );
  assert.equal(tag.ok, true);
  if (tag.ok) {
    assert.equal(tag.data.code, "MOI_TIEP_NHAN");
  }

  assert.equal(
    parseAnalyticsSummaryQuery(
      new URLSearchParams("date_from=2026-12-01&date_to=2026-12-09&source_channel=WEB_PORTAL"),
    ).ok,
    true,
  );
  assert.equal(
    parseAnalyticsSummaryQuery(
      new URLSearchParams("date_from=2026-12-10&date_to=2026-12-01"),
    ).ok,
    false,
  );
});

test("crmHttpStatusForError and crmAccessSchema enforce status codes and strict access shape", () => {
  assert.equal(crmHttpStatusForError("NOT_FOUND"), 404);
  assert.equal(crmHttpStatusForError("UNAUTHENTICATED"), 401);
  assert.equal(crmHttpStatusForError("CRM_FORBIDDEN"), 403);
  assert.equal(crmHttpStatusForError("CRM_SELF_RECLAIM_FORBIDDEN"), 403);
  assert.equal(crmHttpStatusForError("VERSION_CONFLICT"), 409);
  assert.equal(crmHttpStatusForError("CRM_VALIDATION_ERROR"), 400);
  assert.equal(crmHttpStatusForError("PAYLOAD_TOO_LARGE"), 413);
  assert.equal(crmHttpStatusForError("CRM_UNAVAILABLE"), 500);

  const valid = crmAccessSchema.safeParse({
    can_access: true,
    is_full_admin: false,
    roles: ["CRM_AGENT"],
    can_operate_leads: true,
    can_self_claim_queue: true,
    can_manage_crm: false,
    can_admin_crm: false,
    can_view_bod_analytics: false,
    actor_person_id: null,
  });
  assert.equal(valid.success, true);
});

test("runtime Zod contract schemas match exact SQL shapes of detail, today workspace, and catalogs RPCs", () => {
  const sampleTag = {
    tag_id: TAG_A,
    code: "MOI_TIEP_NHAN",
    label: "Mới tiếp nhận",
    color_key: "sky",
    stage_hint: "NEW",
  };

  const detailParsed = crmCareCycleDetailSchema.safeParse({
    cycle: {
      care_cycle_id: CYCLE_ID,
      contact_id: TAG_B,
      queue_state: "ASSIGNED",
      stage: "CONTACTING",
      phone_masked: false,
      tags: [sampleTag],
      assigned_app_user_id: USER_ID,
      assigned_display_name: "MKT Agent",
      assigned_person_id: null,
      assigned_at: "2026-12-09T10:00:00.000000Z",
      assignment_origin: "PRIORITY_WEB_PROJECT_PM",
      priority_reclaim_due_at: "2026-12-12T10:00:00.000000Z",
      previous_assigned_app_user_id: null,
      last_reclaim_reason: null,
      reclaimed_to_pool_count: 0,
      first_attempt_at: null,
      last_attempt_at: null,
      last_meaningful_touch_at: null,
      last_outcome_code: null,
      next_action_due_at: null,
      latest_source_channel: "MANUAL",
      latest_source_at: "2026-12-09T10:00:00.000000Z",
      target_project_id: "PRJ_01",
      target_project_name: "Dự án 01",
      target_industrial_park_id: PARK_ID,
      target_industrial_park_name: "KCN A",
      target_brief_id: null,
      has_new_inbound_touch: false,
      reapplied_after_dnc: false,
      close_reason_code: null,
      close_note: null,
      closed_at: null,
      version: 1,
      created_at: "2026-12-09T10:00:00.000000Z",
      updated_at: "2026-12-09T10:00:00.000000Z",
    },
    protection_expires_at: "2027-01-08T10:00:00.000000Z",
    contact: {
      contact_id: TAG_B,
      full_name: "Nguyễn Văn An",
      birth_year: 1995,
      gender: "Nam",
      desired_province_id: null,
      desired_industrial_park_id: PARK_ID,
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
    phones: [
      {
        contact_phone_id: CAMP_ID,
        phone_normalized: "0912345678",
        is_primary: true,
        is_shared_phone: false,
        active: true,
      },
    ],
    lead_sources: [],
    attempts: [],
    appointments: [],
    conversions: [],
  });
  assert.equal(detailParsed.success, true);

  const todayParsed = crmTodayWorkspaceSchema.safeParse({
    today_vn: "2026-12-09",
    counts: {
      overdue_callbacks: 1,
      due_today_callbacks: 2,
      new_inbound_touches: 0,
      today_interviews: 1,
      today_joinings: 0,
      my_assigned_open: 3,
      queued_available: 4,
      pending_reconcile: 0,
    },
    due_cycles: [
      {
        care_cycle_id: CYCLE_ID,
        contact_id: TAG_B,
        full_name: "Nguyễn Văn An",
        primary_phone: "0912345678",
        stage: "CONTACTING",
        assignment_origin: "PRIORITY_OFFBOARDING_RECRUITER",
        priority_reclaim_due_at: "2026-12-16T10:00:00.000000Z",
        previous_assigned_app_user_id: USER_ID,
        last_reclaim_reason: "Khách đổi khu vực",
        reclaimed_to_pool_count: 1,
        last_outcome_code: "CONNECTED_CALLBACK",
        next_action_due_at: "2026-12-09T15:00:00.000000Z",
        has_new_inbound_touch: false,
        reapplied_after_dnc: false,
        target_project_id: "PRJ_01",
        target_project_name: "Dự án 01",
        tags: [sampleTag],
        version: 2,
      },
    ],
    today_appointments: [],
  });
  assert.equal(todayParsed.success, true);

  const catalogsParsed = crmCatalogsSchema.safeParse({
    projects: [{ project_id: "PRJ_01", display_name: "Dự án 01" }],
    industrial_parks: [
      {
        industrial_park_id: PARK_ID,
        industrial_park_code: "KCN_A",
        province_id: TAG_B,
        province_name: "Bắc Ninh",
        display_name: "KCN A",
      },
    ],
    provinces: [
      { province_id: TAG_B, province_code: "BAC_NINH", display_name: "Bắc Ninh" },
    ],
    active_campaigns: [
      {
        campaign_id: CAMP_ID,
        code: "FB_Q4",
        name: "Facebook Q4",
        channel_hint: "FACEBOOK",
        target_project_id: "PRJ_01",
        target_industrial_park_id: PARK_ID,
      },
    ],
    tags: [
      {
        ...sampleTag,
        sort_order: 10,
        is_system_seed: true,
        active: true,
      },
    ],
    crm_assignees: [
      {
        app_user_id: USER_ID,
        display_name: "MKT Agent",
        roles: ["CRM_AGENT"],
      },
    ],
  });
  assert.equal(catalogsParsed.success, true);
});

test("canActorMutateCycleTags & canActorQuickMoveCycleStage lock unclaimed QUEUED controls for CRM_AGENT", () => {
  // CRM_AGENT on unclaimed QUEUED lead (phone_masked = true)
  assert.equal(
    canActorMutateCycleTags({ canManageCrm: false, queueState: "QUEUED", phoneMasked: true }),
    false,
  );
  assert.equal(
    canActorQuickMoveCycleStage({ canManageCrm: false, queueState: "QUEUED", phoneMasked: true }),
    false,
  );

  // CRM_AGENT after claiming lead (ASSIGNED, phone_masked = false)
  assert.equal(
    canActorMutateCycleTags({ canManageCrm: false, queueState: "ASSIGNED", phoneMasked: false }),
    true,
  );
  assert.equal(
    canActorQuickMoveCycleStage({ canManageCrm: false, queueState: "ASSIGNED", phoneMasked: false }),
    true,
  );

  // CRM_AGENT on CLOSED cycle
  assert.equal(
    canActorMutateCycleTags({ canManageCrm: false, queueState: "CLOSED", phoneMasked: false }),
    false,
  );
  assert.equal(
    canActorQuickMoveCycleStage({ canManageCrm: false, queueState: "CLOSED", phoneMasked: false }),
    false,
  );

  // CRM_MANAGER / CRM_ADMIN can tag QUEUED/ASSIGNED/CLOSED and move QUEUED/ASSIGNED
  assert.equal(
    canActorMutateCycleTags({ canManageCrm: true, queueState: "QUEUED", phoneMasked: false }),
    true,
  );
  assert.equal(
    canActorQuickMoveCycleStage({ canManageCrm: true, queueState: "QUEUED", phoneMasked: false }),
    true,
  );
  assert.equal(
    canActorQuickMoveCycleStage({ canManageCrm: true, queueState: "CLOSED", phoneMasked: false }),
    false,
  );
});

test("CrmAnalyticsSummary accepts additive 0-PII omnichannel summary fields", () => {
  /** @type {import("./crm-contract.ts").CrmAnalyticsSummary} */
  const summary = {
    date_from: "2026-12-01",
    date_to: "2026-12-10",
    funnel: {
      total_cycles: 10,
      queued_count: 2,
      assigned_count: 5,
      contacting_count: 3,
      interview_scheduled_count: 1,
      waiting_intake_count: 1,
      converted_count: 2,
      closed_no_convert_count: 1,
      pending_reconcile_count: 0,
      conversion_rate_pct: 20,
    },
    by_source_channel: [],
    by_campaign: [],
    by_mkt_staff: [],
    by_project: [],
    omnichannel: {
      total_conversations: 14,
      zalo_conversations: 9,
      facebook_conversations: 5,
      phone_captured_count: 6,
      sla_breached_open_count: 1,
      avg_first_response_seconds: 185,
    },
  };
  assert.equal(summary.omnichannel?.total_conversations, 14);
  assert.equal(summary.omnichannel?.avg_first_response_seconds, 185);
});

test("Phase 4 parsers validate 5 new policy fields, RELEASE_TO_QUEUE, AUTO_DISPATCH_WEIGHTED, and dispatch weights", () => {
  // Policy 5 new fields
  const polOk = parseUpdatePolicyBody(
    {
      expected_version: 2,
      lead_protection_window_days: 30,
      appointment_protection_grace_days: 7,
      handoff_auto_match_days: 7,
      unworked_reclaim_hours: 24,
      default_offboarding_cooldown_days: 14,
      recare_cooldown_after_closed_cycle_days: 30,
      excluded_leave_reason_keywords: ["sa thải"],
      allow_agent_self_claim_queue: true,
      auto_assign_offboarding_to_recruiter: false,
      recruiter_offboarding_priority_days: 14,
      auto_assign_web_lead_to_pm: true,
      web_lead_pm_priority_days: 5,
      auto_weighted_dispatch_enabled: true,
    },
    "idem-pol-p4",
  );
  assert.equal(polOk.ok, true);
  if (polOk.ok) {
    assert.equal(polOk.data.auto_assign_offboarding_to_recruiter, false);
    assert.equal(polOk.data.recruiter_offboarding_priority_days, 14);
    assert.equal(polOk.data.auto_assign_web_lead_to_pm, true);
    assert.equal(polOk.data.web_lead_pm_priority_days, 5);
    assert.equal(polOk.data.auto_weighted_dispatch_enabled, true);
    assert.equal(polOk.data.auto_assign_vendor_offboarding_to_pm, null);
    assert.equal(polOk.data.vendor_offboarding_pm_priority_days, null);
    assert.equal(polOk.data.vendor_offboarding_pm_daily_cap, null);
  }
  const polVendorPmOk = parseUpdatePolicyBody(
    {
      expected_version: 3,
      lead_protection_window_days: 30,
      appointment_protection_grace_days: 7,
      handoff_auto_match_days: 7,
      unworked_reclaim_hours: 24,
      default_offboarding_cooldown_days: 14,
      recare_cooldown_after_closed_cycle_days: 30,
      excluded_leave_reason_keywords: ["sa thải"],
      allow_agent_self_claim_queue: false,
      auto_assign_vendor_offboarding_to_pm: false,
      vendor_offboarding_pm_priority_days: 14,
      vendor_offboarding_pm_daily_cap: 25,
    },
    "idem-pol-vendor-pm",
  );
  assert.equal(polVendorPmOk.ok, true);
  if (polVendorPmOk.ok) {
    assert.equal(polVendorPmOk.data.auto_assign_vendor_offboarding_to_pm, false);
    assert.equal(polVendorPmOk.data.vendor_offboarding_pm_priority_days, 14);
    assert.equal(polVendorPmOk.data.vendor_offboarding_pm_daily_cap, 25);
  }
  for (const badOverride of [
    { vendor_offboarding_pm_priority_days: 0 },
    { vendor_offboarding_pm_priority_days: 91 },
    { vendor_offboarding_pm_daily_cap: 0 },
    { vendor_offboarding_pm_daily_cap: 201 },
  ]) {
    assert.equal(
      parseUpdatePolicyBody(
        {
          expected_version: 3,
          lead_protection_window_days: 30,
          appointment_protection_grace_days: 7,
          handoff_auto_match_days: 7,
          unworked_reclaim_hours: 24,
          default_offboarding_cooldown_days: 14,
          recare_cooldown_after_closed_cycle_days: 30,
          excluded_leave_reason_keywords: [],
          allow_agent_self_claim_queue: false,
          ...badOverride,
        },
        "idem-pol-vendor-pm-bad",
      ).ok,
      false,
    );
  }
  assert.ok(CRM_ASSIGNMENT_ORIGINS.includes("PRIORITY_OFFBOARDING_VENDOR_PM"));
  assert.equal(
    formatCrmAssignmentOriginLabel("PRIORITY_OFFBOARDING_VENDOR_PM"),
    "Ưu tiên QLDA dự án gần nhất (NLĐ Vendor nghỉ)",
  );
  assert.ok(CRM_ASSIGN_ACTIONS.includes("ASSIGN_TO_LAST_PROJECT_PM"));
  const assignLastPmDefault = parseAssignOrClaimCyclesBody(
    { action: "ASSIGN_TO_LAST_PROJECT_PM", offboarding_origin_kind: "VENDOR", project_id: "PRJ-01" },
    "idem-last-pm-1",
  );
  assert.equal(assignLastPmDefault.ok, true);
  if (assignLastPmDefault.ok) {
    assert.equal(assignLastPmDefault.data.action, "ASSIGN_TO_LAST_PROJECT_PM");
    assert.equal(assignLastPmDefault.data.claim_count, 20);
    assert.equal(assignLastPmDefault.data.only_with_phone, true);
    assert.equal(assignLastPmDefault.data.pool_bucket, "ALL");
    assert.equal(assignLastPmDefault.data.offboarding_origin_kind, "VENDOR");
    assert.equal(assignLastPmDefault.data.project_id, "PRJ-01");
  }
  assert.equal(
    parseAssignOrClaimCyclesBody(
      { action: "ASSIGN_TO_LAST_PROJECT_PM", care_cycle_ids: [CYCLE_ID], claim_count: 50 },
      "idem-last-pm-2",
    ).ok,
    true,
  );
  assert.equal(
    parseAssignOrClaimCyclesBody(
      { action: "ASSIGN_TO_LAST_PROJECT_PM", claim_count: 201 },
      "idem-last-pm-3",
    ).ok,
    false,
  );
  assert.equal(
    parseUpdatePolicyBody(
      {
        expected_version: 2,
        lead_protection_window_days: 30,
        appointment_protection_grace_days: 7,
        handoff_auto_match_days: 7,
        unworked_reclaim_hours: 24,
        default_offboarding_cooldown_days: 14,
        recare_cooldown_after_closed_cycle_days: 30,
        excluded_leave_reason_keywords: [],
        allow_agent_self_claim_queue: true,
        recruiter_offboarding_priority_days: 91,
      },
      "idem-pol-bad-x1",
    ).ok,
    false,
  );
  assert.equal(
    parseUpdatePolicyBody(
      {
        expected_version: 2,
        lead_protection_window_days: 30,
        appointment_protection_grace_days: 7,
        handoff_auto_match_days: 7,
        unworked_reclaim_hours: 24,
        default_offboarding_cooldown_days: 14,
        recare_cooldown_after_closed_cycle_days: 30,
        excluded_leave_reason_keywords: [],
        allow_agent_self_claim_queue: true,
        web_lead_pm_priority_days: 0,
      },
      "idem-pol-bad-x2",
    ).ok,
    false,
  );

  // RELEASE_TO_QUEUE
  const relOk = parseAssignOrClaimCyclesBody(
    { action: "RELEASE_TO_QUEUE", care_cycle_ids: [CYCLE_ID], reason: "  Khách cần tuyển tỉnh khác  " },
    "idem-rel-1",
  );
  assert.equal(relOk.ok, true);
  if (relOk.ok) {
    assert.equal(relOk.data.reason, "Khách cần tuyển tỉnh khác");
  }
  assert.equal(
    parseAssignOrClaimCyclesBody({ action: "RELEASE_TO_QUEUE", care_cycle_ids: [CYCLE_ID], reason: "  ab " }, "idem-rel-2").ok,
    false,
  );
  assert.equal(
    parseAssignOrClaimCyclesBody({ action: "RELEASE_TO_QUEUE", care_cycle_ids: [], reason: "Đủ dài" }, "idem-rel-3").ok,
    false,
  );

  // AUTO_DISPATCH_WEIGHTED
  const autoDefault = parseAssignOrClaimCyclesBody({ action: "AUTO_DISPATCH_WEIGHTED" }, "idem-auto-1");
  assert.equal(autoDefault.ok, true);
  if (autoDefault.ok) {
    assert.equal(autoDefault.data.claim_count, 20);
    assert.equal(autoDefault.data.only_with_phone, true);
    assert.equal(autoDefault.data.pool_bucket, "ALL");
  }
  const autoExplicit = parseAssignOrClaimCyclesBody(
    { action: "AUTO_DISPATCH_WEIGHTED", care_cycle_ids: [CYCLE_ID], claim_count: 200 },
    "idem-auto-2",
  );
  assert.equal(autoExplicit.ok, true);
  assert.equal(
    parseAssignOrClaimCyclesBody({ action: "AUTO_DISPATCH_WEIGHTED", claim_count: 201 }, "idem-auto-3").ok,
    false,
  );
  assert.equal(
    parseAssignOrClaimCyclesBody({ action: "CLAIM", claim_count: 21 }, "idem-claim-21").ok,
    false,
  );

  // Dispatch weights parser
  const weightOk = parseUpsertDispatchWeightBody(
    {
      target_app_user_id: USER_ID,
      allocation_weight: 1.15,
      auto_dispatch_enabled: true,
      max_open_assigned: 120,
      note: "  Top performer Q4  ",
      expected_version: 0,
    },
    "idem-w-1",
  );
  assert.equal(weightOk.ok, true);
  if (weightOk.ok) {
    assert.equal(weightOk.data.allocation_weight, 1.15);
    assert.equal(weightOk.data.max_open_assigned, 120);
    assert.equal(weightOk.data.note, "Top performer Q4");
    assert.equal(weightOk.data.expected_version, 0);
  }
  assert.equal(
    parseUpsertDispatchWeightBody(
      { target_app_user_id: USER_ID, allocation_weight: 1.234, auto_dispatch_enabled: true },
      "idem-w-bad-dec",
    ).ok,
    false,
  );
  assert.equal(
    parseUpsertDispatchWeightBody(
      { target_app_user_id: USER_ID, allocation_weight: 10.01, auto_dispatch_enabled: true },
      "idem-w-bad-max",
    ).ok,
    false,
  );
  assert.equal(
    parseUpsertDispatchWeightBody(
      { target_app_user_id: USER_ID, allocation_weight: 1, auto_dispatch_enabled: true, max_open_assigned: 5001 },
      "idem-w-bad-cap",
    ).ok,
    false,
  );
    assert.equal(
    parseUpsertDispatchWeightBody(
      { target_app_user_id: USER_ID, allocation_weight: 1, auto_dispatch_enabled: true, expected_version: -1 },
      "idem-w-bad-ver",
    ).ok,
    false,
  );
});

test("Offboarding origin & pool_bucket parsers validate list, assign, offboarding, presets, and additive schemas", () => {
  // 1. parseListCareCyclesQuery pool_bucket (Unified Pool v4 defaults to ALL)
  const defaultPool = parseListCareCyclesQuery(new URLSearchParams(""));
  assert.equal(defaultPool.ok, true);
  if (defaultPool.ok) assert.equal(defaultPool.data.pool_bucket, "ALL");

  const blankPool = parseListCareCyclesQuery(new URLSearchParams("pool_bucket=%20%20"));
  assert.equal(blankPool.ok, true);
  if (blankPool.ok) assert.equal(blankPool.data.pool_bucket, "ALL");

  const generalPool = parseListCareCyclesQuery(new URLSearchParams("pool_bucket=general"));
  assert.equal(generalPool.ok, true);
  if (generalPool.ok) assert.equal(generalPool.data.pool_bucket, "GENERAL");

  const vendorPool = parseListCareCyclesQuery(new URLSearchParams("pool_bucket=vendor_offboarding"));
  assert.equal(vendorPool.ok, true);
  if (vendorPool.ok) assert.equal(vendorPool.data.pool_bucket, "VENDOR_OFFBOARDING");

  const allPool = parseListCareCyclesQuery(new URLSearchParams("pool_bucket= all "));
  assert.equal(allPool.ok, true);
  if (allPool.ok) assert.equal(allPool.data.pool_bucket, "ALL");

  assert.deepEqual(parseListCareCyclesQuery(new URLSearchParams("pool_bucket=OTHER")), {
    ok: false,
    code: "INVALID_QUERY",
  });
  assert.deepEqual(
    parseListCareCyclesQuery(new URLSearchParams("pool_bucket=GENERAL&pool_bucket=ALL")),
    { ok: false, code: "INVALID_QUERY" },
  );

  // 2. parseAssignOrClaimCyclesBody pool_bucket (Unified Pool v3 defaults to ALL)
  const assignDefault = parseAssignOrClaimCyclesBody(
    { action: "CLAIM", claim_count: 2 },
    "idem-pool-1",
  );
  assert.equal(assignDefault.ok, true);
  if (assignDefault.ok) assert.equal(assignDefault.data.pool_bucket, "ALL");

  const assignVendor = parseAssignOrClaimCyclesBody(
    { action: "CLAIM", care_cycle_ids: [CYCLE_ID], pool_bucket: "VENDOR_OFFBOARDING" },
    "idem-pool-2",
  );
  assert.equal(assignVendor.ok, true);
  if (assignVendor.ok) assert.equal(assignVendor.data.pool_bucket, "VENDOR_OFFBOARDING");

  const assignAll = parseAssignOrClaimCyclesBody(
    { action: "CLAIM", pool_bucket: "ALL" },
    "idem-pool-all",
  );
  assert.equal(assignAll.ok, true);

  assert.deepEqual(
    parseAssignOrClaimCyclesBody({ action: "CLAIM", pool_bucket: "UNKNOWN" }, "idem-pool-bad"),
    { ok: false, code: "CRM_VALIDATION_ERROR" },
  );

  // 3. parseListOffboardingQuery origin_kind
  const offDefault = parseListOffboardingQuery(new URLSearchParams(""));
  assert.equal(offDefault.ok, true);
  if (offDefault.ok) assert.equal(offDefault.data.origin_kind, null);

  const offBlank = parseListOffboardingQuery(new URLSearchParams("origin_kind=%20"));
  assert.equal(offBlank.ok, true);
  if (offBlank.ok) assert.equal(offBlank.data.origin_kind, null);

  for (const [raw, expected] of [
    ["hrp_direct", "HRP_DIRECT"],
    ["HRP_CTV", "HRP_CTV"],
    [" vendor ", "VENDOR"],
  ]) {
    const res = parseListOffboardingQuery(new URLSearchParams(`origin_kind=${encodeURIComponent(raw)}`));
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.data.origin_kind, expected);
  }

  assert.deepEqual(parseListOffboardingQuery(new URLSearchParams("origin_kind=UNKNOWN")), {
    ok: false,
    code: "INVALID_QUERY",
  });

  // 4. Filter preset payload accepts origin_kind without breaking existing presets
  assert.equal(
    parseUpsertFilterPresetBody(
      {
        name: "NLĐ Vendor nghỉ",
        scope_kind: "PERSONAL",
        filter_payload: { kind: "OFFBOARDING_FILTER", origin_kind: "VENDOR" },
      },
      "idem-preset-origin",
    ).ok,
    true,
  );

  // 5. Additive Zod schema fields on detail & today workspace
  assert.equal(
    crmTodayWorkspaceSchema.safeParse({
      today_vn: "2026-12-10",
      counts: {
        overdue_callbacks: 0,
        due_today_callbacks: 0,
        new_inbound_touches: 0,
        today_interviews: 0,
        today_joinings: 0,
        my_assigned_open: 1,
        queued_available: 2,
        vendor_queued_available: 3,
        pending_reconcile: 0,
      },
      due_cycles: [
        {
          care_cycle_id: CYCLE_ID,
          contact_id: TAG_B,
          full_name: "Lê Văn C",
          primary_phone: "0912345678",
          stage: "NEW",
          assignment_origin: null,
          priority_reclaim_due_at: null,
          previous_assigned_app_user_id: null,
          last_reclaim_reason: null,
          reclaimed_to_pool_count: 0,
          last_outcome_code: null,
          next_action_due_at: null,
          has_new_inbound_touch: false,
          reapplied_after_dnc: false,
          target_project_id: null,
          target_project_name: null,
          offboarding_origin_kind: "VENDOR",
          offboarding_partner_name: "Vendor Alpha",
          tags: [],
          version: 1,
        },
      ],
      today_appointments: [],
    }).success,
    true,
  );
});

test("Unified Pool v4 list query, filter-aware AUTO_DISPATCH_WEIGHTED, stop-care parser, and additive schemas", () => {
  // 1. Exported stop-care & pool constants + Vietnamese labels
  assert.deepEqual(CRM_STOP_CARE_REASON_CODES, [
    "UNREACHABLE_OR_WRONG_NUMBER",
    "NO_LONGER_INTERESTED",
    "HAS_STABLE_JOB",
    "DISCIPLINARY_OR_INELIGIBLE",
    "OTHER",
  ]);
  assert.deepEqual(CRM_AGENT_STOP_CARE_REASON_CODES, [
    "UNREACHABLE_OR_WRONG_NUMBER",
    "NO_LONGER_INTERESTED",
    "HAS_STABLE_JOB",
    "OTHER",
  ]);
  assert.deepEqual(CRM_STOP_CARE_REASON_LABELS, {
    UNREACHABLE_OR_WRONG_NUMBER: "Không liên lạc được / Sai số",
    NO_LONGER_INTERESTED: "Không còn nhu cầu",
    HAS_STABLE_JOB: "Đã có việc ổn định",
    DISCIPLINARY_OR_INELIGIBLE: "Lý do nghỉ không tuyển lại",
    OTHER: "Khác",
  });
  assert.deepEqual(CRM_STOP_CARE_ACTIONS, [
    "PROPOSE_STOP_CARE",
    "CANCEL_STOP_CARE_PROPOSAL",
    "MOVE_TO_STOP_CARE",
    "REJECT_STOP_CARE_PROPOSAL",
    "RESTORE_TO_POOL",
  ]);
  assert.deepEqual(CRM_POOL_VIEWS, ["COMMON_POOL", "ASSIGNED", "STOP_CARE", "MINE"]);
  assert.deepEqual(CRM_OFFBOARDING_ORIGIN_KINDS, ["HRP_DIRECT", "HRP_CTV", "VENDOR"]);

  // 2. parseListCareCyclesQuery new v4 params
  const emptyList = parseListCareCyclesQuery(new URLSearchParams(""));
  assert.equal(emptyList.ok, true);
  if (emptyList.ok) {
    assert.equal(emptyList.data.pool_view, null);
    assert.equal(emptyList.data.offboarding_origin_kind, null);
    assert.equal(emptyList.data.min_off_days, null);
    assert.equal(emptyList.data.only_with_phone, null);
    assert.equal(emptyList.data.only_stop_care_proposed, false);
    assert.equal(emptyList.data.stop_care_reason_code, null);
    assert.equal(emptyList.data.pool_bucket, "ALL");
  }

  const fullList = parseListCareCyclesQuery(
    new URLSearchParams(
      "pool_view=common_pool&offboarding_origin_kind=vendor&min_off_days=30&only_with_phone=true&only_stop_care_proposed=true&stop_care_reason_code=has_stable_job",
    ),
  );
  assert.equal(fullList.ok, true);
  if (fullList.ok) {
    assert.equal(fullList.data.pool_view, "COMMON_POOL");
    assert.equal(fullList.data.offboarding_origin_kind, "VENDOR");
    assert.equal(fullList.data.min_off_days, 30);
    assert.equal(fullList.data.only_with_phone, true);
    assert.equal(fullList.data.only_stop_care_proposed, true);
    assert.equal(fullList.data.stop_care_reason_code, "HAS_STABLE_JOB");
  }

  const boundaryList = parseListCareCyclesQuery(
    new URLSearchParams("pool_view=STOP_CARE&min_off_days=0&only_with_phone=false"),
  );
  assert.equal(boundaryList.ok, true);
  if (boundaryList.ok) {
    assert.equal(boundaryList.data.pool_view, "STOP_CARE");
    assert.equal(boundaryList.data.min_off_days, 0);
    assert.equal(boundaryList.data.only_with_phone, false);
  }

  const maxOffDays = parseListCareCyclesQuery(new URLSearchParams("min_off_days=3650"));
  assert.equal(maxOffDays.ok, true);
  if (maxOffDays.ok) assert.equal(maxOffDays.data.min_off_days, 3650);

  for (const badQs of [
    "pool_view=INVALID",
    "offboarding_origin_kind=UNKNOWN",
    "min_off_days=-1",
    "min_off_days=3651",
    "min_off_days=abc",
    "only_with_phone=1",
    "only_with_phone=",
    "only_stop_care_proposed=yes",
    "stop_care_reason_code=BAD_REASON",
    "pool_view=MINE&pool_view=ASSIGNED",
  ]) {
    assert.deepEqual(
      parseListCareCyclesQuery(new URLSearchParams(badQs)),
      { ok: false, code: "INVALID_QUERY" },
      `expected INVALID_QUERY for ${badQs}`,
    );
  }

  // 3. parseAssignOrClaimCyclesBody filter-aware AUTO_DISPATCH_WEIGHTED
  const dispatchFiltered = parseAssignOrClaimCyclesBody(
    {
      action: "AUTO_DISPATCH_WEIGHTED",
      source_channel: "OFFBOARDING",
      offboarding_origin_kind: "VENDOR",
      project_id: "PRJ_01",
      industrial_park_id: PARK_ID,
      min_off_days: 14,
      only_with_phone: false,
      search: "  Nguyễn Văn An  ",
      claim_count: 50,
    },
    "idem-dispatch-filtered",
  );
  assert.equal(dispatchFiltered.ok, true);
  if (dispatchFiltered.ok) {
    assert.equal(dispatchFiltered.data.pool_bucket, "ALL");
    assert.equal(dispatchFiltered.data.source_channel, "OFFBOARDING");
    assert.equal(dispatchFiltered.data.offboarding_origin_kind, "VENDOR");
    assert.equal(dispatchFiltered.data.project_id, "PRJ_01");
    assert.equal(dispatchFiltered.data.industrial_park_id, PARK_ID);
    assert.equal(dispatchFiltered.data.min_off_days, 14);
    assert.equal(dispatchFiltered.data.only_with_phone, false);
    assert.equal(dispatchFiltered.data.search, "Nguyễn Văn An");
    assert.equal(dispatchFiltered.data.claim_count, 50);
  }

  for (const badDispatch of [
    { action: "AUTO_DISPATCH_WEIGHTED", claim_count: 0 },
    { action: "AUTO_DISPATCH_WEIGHTED", claim_count: 201 },
    { action: "AUTO_DISPATCH_WEIGHTED", min_off_days: -1 },
    { action: "AUTO_DISPATCH_WEIGHTED", min_off_days: 3651 },
    { action: "AUTO_DISPATCH_WEIGHTED", source_channel: "UNKNOWN" },
    { action: "AUTO_DISPATCH_WEIGHTED", offboarding_origin_kind: "UNKNOWN" },
    { action: "AUTO_DISPATCH_WEIGHTED", industrial_park_id: "not-uuid" },
    { action: "AUTO_DISPATCH_WEIGHTED", only_with_phone: "true" },
  ]) {
    assert.equal(
      parseAssignOrClaimCyclesBody(badDispatch, "idem-dispatch-bad").ok,
      false,
      `expected rejection for ${JSON.stringify(badDispatch)}`,
    );
  }

  // 4. parseManageStopCareBody (all 5 actions, validation, idempotency)
  const proposeOk = parseManageStopCareBody(
    {
      action: "PROPOSE_STOP_CARE",
      care_cycle_ids: [CYCLE_ID],
      reason_code: "UNREACHABLE_OR_WRONG_NUMBER",
      note: "  Gọi 3 lần không liên lạc được\nThuê bao khóa máy  ",
    },
    "idem-sc-propose",
  );
  assert.equal(proposeOk.ok, true);
  if (proposeOk.ok) {
    assert.equal(proposeOk.data.action, "PROPOSE_STOP_CARE");
    assert.deepEqual(proposeOk.data.care_cycle_ids, [CYCLE_ID]);
    assert.equal(proposeOk.data.reason_code, "UNREACHABLE_OR_WRONG_NUMBER");
    assert.equal(proposeOk.data.note, "Gọi 3 lần không liên lạc được\nThuê bao khóa máy");
    assert.equal(proposeOk.data.idempotency_key, "idem-sc-propose");
  }

  // Body idempotency_key supported without header
  const moveOk = parseManageStopCareBody({
    action: "MOVE_TO_STOP_CARE",
    care_cycle_ids: [CYCLE_ID, TAG_A],
    idempotency_key: "idem-sc-move-body",
  });
  assert.equal(moveOk.ok, true);
  if (moveOk.ok) {
    assert.equal(moveOk.data.reason_code, null);
    assert.equal(moveOk.data.note, null);
    assert.equal(moveOk.data.idempotency_key, "idem-sc-move-body");
  }

  for (const action of [
    "CANCEL_STOP_CARE_PROPOSAL",
    "REJECT_STOP_CARE_PROPOSAL",
    "RESTORE_TO_POOL",
  ]) {
    const res = parseManageStopCareBody({ action, care_cycle_ids: [CYCLE_ID] }, `idem-sc-${action}`);
    assert.equal(res.ok, true, `expected ok for ${action}`);
  }

  // Missing reason_code on PROPOSE_STOP_CARE -> error
  assert.deepEqual(
    parseManageStopCareBody({ action: "PROPOSE_STOP_CARE", care_cycle_ids: [CYCLE_ID] }, "idem-sc-no-reason"),
    { ok: false, code: "CRM_VALIDATION_ERROR" },
  );
  // >20 cycles on PROPOSE_STOP_CARE -> error
  assert.deepEqual(
    parseManageStopCareBody(
      {
        action: "PROPOSE_STOP_CARE",
        care_cycle_ids: Array.from({ length: 21 }, () => CYCLE_ID),
        reason_code: "OTHER",
      },
      "idem-sc-21",
    ),
    { ok: false, code: "CRM_VALIDATION_ERROR" },
  );
  // >100 cycles on MOVE_TO_STOP_CARE -> error
  assert.deepEqual(
    parseManageStopCareBody(
      {
        action: "MOVE_TO_STOP_CARE",
        care_cycle_ids: Array.from({ length: 101 }, () => CYCLE_ID),
      },
      "idem-sc-101",
    ),
    { ok: false, code: "CRM_VALIDATION_ERROR" },
  );
  // Empty care_cycle_ids / note > 500 chars / invalid action / missing idempotency key
  assert.deepEqual(
    parseManageStopCareBody({ action: "MOVE_TO_STOP_CARE", care_cycle_ids: [] }, "idem-sc-empty"),
    { ok: false, code: "CRM_VALIDATION_ERROR" },
  );
  assert.deepEqual(
    parseManageStopCareBody(
      {
        action: "MOVE_TO_STOP_CARE",
        care_cycle_ids: [CYCLE_ID],
        note: "a".repeat(501),
      },
      "idem-sc-note-long",
    ),
    { ok: false, code: "CRM_VALIDATION_ERROR" },
  );
  assert.deepEqual(
    parseManageStopCareBody({ action: "MOVE_TO_STOP_CARE", care_cycle_ids: [CYCLE_ID] }, null),
    { ok: false, code: "IDEMPOTENCY_KEY_INVALID" },
  );

  // 5. Additive Zod schema fields for offboarding_last_* & stop_care_* on detail + today
  assert.equal(
    crmCareCycleDetailSchema.safeParse({
      cycle: {
        care_cycle_id: CYCLE_ID,
        contact_id: TAG_B,
        queue_state: "CLOSED",
        stage: "CLOSED_NO_CONVERT",
        phone_masked: false,
        tags: [],
        assigned_app_user_id: null,
        assigned_display_name: null,
        assigned_person_id: null,
        assigned_at: null,
        assignment_origin: null,
        priority_reclaim_due_at: null,
        previous_assigned_app_user_id: USER_ID,
        last_reclaim_reason: null,
        reclaimed_to_pool_count: 0,
        first_attempt_at: null,
        last_attempt_at: null,
        last_meaningful_touch_at: null,
        last_outcome_code: null,
        next_action_due_at: null,
        latest_source_channel: "OFFBOARDING",
        latest_source_at: "2026-12-10T01:00:00Z",
        target_project_id: "PRJ_01",
        target_project_name: "Dự án 01",
        target_industrial_park_id: PARK_ID,
        target_industrial_park_name: "KCN A",
        target_brief_id: null,
        has_new_inbound_touch: false,
        reapplied_after_dnc: false,
        close_reason_code: "DISCIPLINARY_OR_INELIGIBLE",
        close_note: "Sa thải",
        closed_at: "2026-12-10T02:00:00Z",
        offboarding_origin_kind: "HRP_DIRECT",
        offboarding_partner_name: null,
        offboarding_last_project_id: "PRJ_01",
        offboarding_last_project_name: "Dự án 01",
        offboarding_last_off_date: "2026-11-20",
        days_since_off: 20,
        offboarding_leave_reason: "Sa thải kỷ luật",
        stop_care_proposed_at: null,
        stop_care_proposed_by_app_user_id: null,
        stop_care_proposed_by_display_name: null,
        stop_care_proposed_reason_code: null,
        stop_care_proposed_note: null,
        archived_to_stop_care: true,
        stop_care_at: "2026-12-10T02:00:00Z",
        stop_care_by_app_user_id: USER_ID,
        stop_care_by_display_name: "Quản lý CRM",
        stop_care_reason_code: "DISCIPLINARY_OR_INELIGIBLE",
        stop_care_note: "Sa thải",
        version: 2,
        created_at: "2026-12-10T01:00:00Z",
        updated_at: "2026-12-10T02:00:00Z",
      },
      protection_expires_at: null,
      contact: {
        contact_id: TAG_B,
        full_name: "Nguyễn Văn X",
        birth_year: null,
        gender: null,
        desired_province_id: null,
        desired_industrial_park_id: null,
        desired_project_id: null,
        area_text: null,
        demand_note: null,
        do_not_contact: true,
        dnc_reason: "Sa thải",
        dnc_marked_at: "2026-12-10T02:00:00Z",
        worker_id: null,
        worker_code: null,
        version: 2,
      },
      phones: [],
      lead_sources: [],
      attempts: [],
      appointments: [],
      conversions: [],
    }).success,
    true,
  );

  assert.equal(
    crmTodayWorkspaceSchema.safeParse({
      today_vn: "2026-12-10",
      counts: {
        overdue_callbacks: 0,
        due_today_callbacks: 0,
        new_inbound_touches: 0,
        today_interviews: 0,
        today_joinings: 0,
        my_assigned_open: 2,
        common_pool_queued: 15,
        queued_available: 15,
        vendor_queued_available: 4,
        stop_care_proposed_count: 3,
        stop_care_archived: 9,
        pending_reconcile: 0,
      },
      due_cycles: [
        {
          care_cycle_id: CYCLE_ID,
          contact_id: TAG_B,
          full_name: "Trần Văn B",
          primary_phone: "0912345678",
          stage: "CONTACTING",
          assignment_origin: "PRIORITY_OFFBOARDING_RECRUITER",
          priority_reclaim_due_at: null,
          previous_assigned_app_user_id: null,
          last_reclaim_reason: null,
          reclaimed_to_pool_count: 0,
          last_outcome_code: "UNREACHABLE",
          next_action_due_at: null,
          has_new_inbound_touch: false,
          reapplied_after_dnc: false,
          target_project_id: "PRJ_01",
          target_project_name: "Dự án 01",
          offboarding_origin_kind: "HRP_DIRECT",
          offboarding_partner_name: null,
          offboarding_last_project_id: "PRJ_01",
          offboarding_last_project_name: "Dự án 01",
          offboarding_last_off_date: "2026-11-25",
          offboarding_leave_reason: "Nghỉ việc gia đình",
          stop_care_proposed_at: "2026-12-10T03:00:00Z",
          stop_care_proposed_reason_code: "UNREACHABLE_OR_WRONG_NUMBER",
          tags: [],
          version: 3,
        },
      ],
      today_appointments: [],
    }).success,
    true,
  );
});

test("PM handoff contracts, notification kinds, error status codes, and linked_worker_profile schema work", () => {
  assert.equal(CRM_NOTIFICATION_KINDS.includes("PROJECT_HANDOFF"), true);
  assert.equal(CRM_NOTIFICATION_KINDS.includes("PROJECT_HANDOFF_REJECTED"), true);
  assert.equal(crmHttpStatusForError("TARGET_PROJECT_REQUIRED"), 400);
  assert.equal(crmHttpStatusForError("HANDOFF_NOT_PENDING"), 409);
  assert.equal(crmHttpStatusForError("DISPUTE_REQUIRES_STEP4_HANDOFF"), 409);

  // List PM pending handoffs query parser
  const emptyHandoffQuery = parseListPmPendingHandoffsQuery(new URLSearchParams(""));
  assert.deepEqual(emptyHandoffQuery, { ok: true, data: { project_id: null } });

  const filteredHandoffQuery = parseListPmPendingHandoffsQuery(
    new URLSearchParams("project_id=PRJ_B"),
  );
  assert.deepEqual(filteredHandoffQuery, { ok: true, data: { project_id: "PRJ_B" } });

  for (const badQs of ["foo=1", "project_id=PRJ_A&project_id=PRJ_B", "project_id=bad%20id"]) {
    const parsed = parseListPmPendingHandoffsQuery(new URLSearchParams(badQs));
    assert.equal(parsed.ok, false);
    if (!parsed.ok) assert.equal(parsed.code, "INVALID_QUERY");
  }

  // Reject PM handoff body parser
  const rejectHeader = parseRejectPmHandoffBody(
    CYCLE_ID,
    { reason: "  Ứng viên không đến nhận việc  " },
    "idem-reject-1",
  );
  assert.deepEqual(rejectHeader, {
    ok: true,
    data: {
      conversion_id: CYCLE_ID,
      reason: "Ứng viên không đến nhận việc",
      idempotency_key: "idem-reject-1",
    },
  });

  const rejectBodyKey = parseRejectPmHandoffBody(
    CYCLE_ID,
    { reason: "Đổi dự án khác", idempotency_key: "idem-reject-2" },
    null,
  );
  assert.equal(rejectBodyKey.ok, true);

  assert.equal(
    parseRejectPmHandoffBody("not-a-uuid", { reason: "Lý do hợp lệ" }, "idem-1").ok,
    false,
  );
  assert.equal(
    parseRejectPmHandoffBody(CYCLE_ID, { reason: "ab" }, "idem-1").ok,
    false,
  );
  assert.equal(
    parseRejectPmHandoffBody(CYCLE_ID, { reason: "a".repeat(501) }, "idem-1").ok,
    false,
  );
  assert.equal(
    parseRejectPmHandoffBody(CYCLE_ID, { reason: "Bad\u0007char" }, "idem-1").ok,
    false,
  );
  const noIdem = parseRejectPmHandoffBody(CYCLE_ID, { reason: "Không đạt yêu cầu" }, null);
  assert.deepEqual(noIdem, { ok: false, code: "IDEMPOTENCY_KEY_INVALID" });

  // Response schema validation
  assert.equal(
    crmPmPendingHandoffsListResponseSchema.safeParse({
      total_count: 1,
      items: [
        {
          conversion_id: CYCLE_ID,
          care_cycle_id: TAG_A,
          worker_id: TAG_B,
          worker_code: "NLD-0002947",
          full_name: "Nguyễn Văn A",
          national_id: "001200012345",
          national_id_masked: "********2345",
          phone: "0912345678",
          target_project_id: "PRJ_B",
          target_project_name: "Dự án B",
          advisor_app_user_id: USER_ID,
          advisor_display_name: "Nguyễn Thị Hoa",
          advisor_recruiter_id: TAG_A,
          handoff_note: "Ứng viên đi làm sáng mai",
          created_at: "2026-12-11T03:00:00.000Z",
          protection_expires_at: "2027-01-10T03:00:00.000Z",
        },
      ],
    }).success,
    true,
  );

  // Care cycle detail schema with linked_worker_profile + handoff_note
  assert.equal(
    crmCareCycleDetailSchema.safeParse({
      cycle: {
        care_cycle_id: CYCLE_ID,
        contact_id: TAG_A,
        queue_state: "ASSIGNED",
        stage: "CONTACTING",
        phone_masked: false,
        tags: [],
        assigned_app_user_id: USER_ID,
        assigned_display_name: "Nguyễn Thị Hoa",
        assigned_person_id: null,
        assigned_at: "2026-12-10T01:00:00Z",
        assignment_origin: "MANUAL_ASSIGN",
        priority_reclaim_due_at: null,
        previous_assigned_app_user_id: null,
        last_reclaim_reason: null,
        reclaimed_to_pool_count: 0,
        first_attempt_at: null,
        last_attempt_at: null,
        last_meaningful_touch_at: null,
        last_outcome_code: null,
        next_action_due_at: null,
        latest_source_channel: "OFFBOARDING",
        latest_source_at: "2026-12-10T01:00:00Z",
        target_project_id: "PRJ_B",
        target_project_name: "Dự án B",
        target_industrial_park_id: null,
        target_industrial_park_name: null,
        target_brief_id: null,
        has_new_inbound_touch: false,
        reapplied_after_dnc: false,
        close_reason_code: null,
        close_note: null,
        closed_at: null,
        version: 1,
        created_at: "2026-12-10T01:00:00Z",
        updated_at: "2026-12-10T01:00:00Z",
      },
      protection_expires_at: "2027-01-10T01:00:00Z",
      contact: {
        contact_id: TAG_A,
        full_name: "Nguyễn Văn A",
        birth_year: 1995,
        gender: "Nam",
        desired_province_id: null,
        desired_industrial_park_id: null,
        desired_project_id: "PRJ_B",
        area_text: null,
        demand_note: null,
        do_not_contact: false,
        dnc_reason: null,
        dnc_marked_at: null,
        worker_id: TAG_B,
        worker_code: "NLD-0002947",
        version: 1,
      },
      linked_worker_profile: {
        worker_id: TAG_B,
        worker_code: "NLD-0002947",
        has_cccd_12: true,
        national_id_12: "001200012345",
        display_name: "Nguyễn Văn A",
        date_of_birth: "1995-03-15",
        gender: "Nam",
        address: "Bắc Ninh",
      },
      phones: [],
      lead_sources: [],
      attempts: [],
      appointments: [],
      conversions: [
        {
          conversion_id: CAMP_ID,
          marketing_owner_app_user_id: USER_ID,
          marketing_owner_person_id: null,
          match_tier: "TIER1_WORKER_ID",
          status: "WAITING_ENTRY",
          protection_expires_at: "2027-01-10T01:00:00Z",
          worker_id: TAG_B,
          entry_id: null,
          candidate_entry_id: null,
          target_project_id: "PRJ_B",
          handoff_note: "Đi làm ca sáng",
          match_confidence_note: null,
          reconcile_reason: null,
          reconciled_at: null,
          confirmed_at: null,
          version: 1,
        },
      ],
    }).success,
    true,
  );

  // parseAcknowledgeIntakeMismatchBody & PENDING_INTAKE quick-move guard
  const ackOk = parseAcknowledgeIntakeMismatchBody(CYCLE_ID, { note: "  Đồng ý kết quả  " }, "idem-ack-1");
  assert.deepEqual(ackOk, {
    ok: true,
    data: {
      care_cycle_id: CYCLE_ID,
      note: "Đồng ý kết quả",
      idempotency_key: "idem-ack-1",
    },
  });
  assert.equal(parseAcknowledgeIntakeMismatchBody("bad-id", {}, "idem-ack-1").ok, false);
  assert.deepEqual(parseAcknowledgeIntakeMismatchBody(CYCLE_ID, {}, null), {
    ok: false,
    code: "IDEMPOTENCY_KEY_INVALID",
  });
  assert.equal(
    canActorQuickMoveCycleStage(
      { can_manage_crm: true, can_operate_leads: true },
      { queue_state: "ASSIGNED", stage: "PENDING_INTAKE" },
    ),
    false,
  );
  assert.equal(crmHttpStatusForError("MISMATCH_NOT_PENDING"), 409);
  assert.equal(crmHttpStatusForError("DISPUTE_OPEN_CANNOT_ACKNOWLEDGE"), 409);
  assert.ok(CRM_NOTIFICATION_KINDS.includes("INTAKE_MISMATCH_ALERT"));
});

test("Telesale & standard pool cleanup contract parsers validate strictly", () => {
  // is_telesale optional on dispatch weight upsert
  const wtWithTelesale = parseUpsertDispatchWeightBody(
    {
      target_app_user_id: USER_ID,
      allocation_weight: 2.5,
      auto_dispatch_enabled: true,
      is_telesale: true,
    },
    "idem-wt-telesale-1",
  );
  assert.equal(wtWithTelesale.ok, true);
  assert.equal(wtWithTelesale.data.is_telesale, true);

  const wtWithoutTelesale = parseUpsertDispatchWeightBody(
    {
      target_app_user_id: USER_ID,
      allocation_weight: 1,
      auto_dispatch_enabled: true,
    },
    "idem-wt-telesale-2",
  );
  assert.equal(wtWithoutTelesale.ok, true);
  assert.equal(wtWithoutTelesale.data.is_telesale, null);

  // auto_assign_ads_lead_to_telesale optional on policy patch
  const polRes = parseUpdatePolicyBody(
    {
      expected_version: 3,
      lead_protection_window_days: 30,
      appointment_protection_grace_days: 7,
      handoff_auto_match_days: 7,
      unworked_reclaim_hours: 24,
      default_offboarding_cooldown_days: 14,
      recare_cooldown_after_closed_cycle_days: 30,
      excluded_leave_reason_keywords: ["sa thải"],
      allow_agent_self_claim_queue: false,
      auto_assign_ads_lead_to_telesale: false,
    },
    "idem-pol-telesale-1",
  );
  assert.equal(polRes.ok, true);
  assert.equal(polRes.data.auto_assign_ads_lead_to_telesale, false);

  // parseCleanupStandardPoolBody: dry_run defaults to true, non-dry-run requires idempotency_key, batch_limit 1..1000
  const dryOk = parseCleanupStandardPoolBody({}, null);
  assert.equal(dryOk.ok, true);
  assert.equal(dryOk.data.dry_run, true);
  assert.equal(dryOk.data.dispatch_residual_to_telesale, true);
  assert.equal(dryOk.data.archive_no_phone, true);
  assert.equal(dryOk.data.batch_limit, 500);
  assert.equal(dryOk.data.idempotency_key, null);

  assert.deepEqual(parseCleanupStandardPoolBody({ dry_run: false }, null), {
    ok: false,
    code: "IDEMPOTENCY_KEY_INVALID",
  });
  assert.equal(parseCleanupStandardPoolBody({ dry_run: true, batch_limit: 1001 }, null).ok, false);
  assert.equal(parseCleanupStandardPoolBody({ dry_run: true, min_off_days: 4000 }, null).ok, false);
  assert.equal(parseCleanupStandardPoolBody({ dry_run: true, idempotency_key: null }, null).ok, true);

  const execOk = parseCleanupStandardPoolBody(
    {
      dry_run: false,
      dispatch_residual_to_telesale: false,
      archive_no_phone: true,
      batch_limit: 250,
      source_channel: "OFFBOARDING",
      offboarding_origin_kind: "VENDOR",
      project_id: "PRJ_01",
      min_off_days: 14,
    },
    "idem-clean-exec-1",
  );
  assert.equal(execOk.ok, true);
  assert.equal(execOk.data.dry_run, false);
  assert.equal(execOk.data.batch_limit, 250);
  assert.equal(execOk.data.idempotency_key, "idem-clean-exec-1");

  // crmAccessSchema accepts additive is_telesale
  assert.equal(
    crmAccessSchema.safeParse({
      can_access: true,
      is_full_admin: false,
      roles: [],
      is_telesale: true,
      can_operate_leads: true,
      can_self_claim_queue: false,
      can_manage_crm: false,
      can_admin_crm: false,
      can_view_bod_analytics: false,
      actor_person_id: null,
    }).success,
    true,
  );
});

test("parseAssignOrClaimCyclesBody validates RECALL_TO_POOL (selected & full-assignee modes)", () => {
  assert.ok(CRM_ASSIGN_ACTIONS.includes("RECALL_TO_POOL"));

  // Selected mode (1..200 IDs, no target_app_user_id)
  const selOk = parseAssignOrClaimCyclesBody(
    {
      action: "RECALL_TO_POOL",
      care_cycle_ids: [CYCLE_ID],
      reason: "  Thu hồi về Kho chung để chia lại  ",
    },
    "idem-recall-sel-1",
  );
  assert.equal(selOk.ok, true);
  if (selOk.ok) {
    assert.equal(selOk.data.action, "RECALL_TO_POOL");
    assert.deepEqual(selOk.data.care_cycle_ids, [CYCLE_ID]);
    assert.equal(selOk.data.target_app_user_id, null);
    assert.equal(selOk.data.reason, "Thu hồi về Kho chung để chia lại");
  }

  // Full-assignee mode (empty care_cycle_ids, target_app_user_id set)
  const assigneeOk = parseAssignOrClaimCyclesBody(
    {
      action: "RECALL_TO_POOL",
      care_cycle_ids: [],
      target_app_user_id: USER_ID,
      reason: "Nhân sự nghỉ phép 3 ngày",
    },
    "idem-recall-assignee-1",
  );
  assert.equal(assigneeOk.ok, true);
  if (assigneeOk.ok) {
    assert.equal(assigneeOk.data.action, "RECALL_TO_POOL");
    assert.deepEqual(assigneeOk.data.care_cycle_ids, []);
    assert.equal(assigneeOk.data.target_app_user_id, USER_ID);
    assert.equal(assigneeOk.data.reason, "Nhân sự nghỉ phép 3 ngày");
  }

  // Reject invalid combinations
  for (const badBody of [
    { action: "RECALL_TO_POOL", care_cycle_ids: [], reason: "Thiếu cả ID lẫn nhân sự" },
    { action: "RECALL_TO_POOL", care_cycle_ids: [CYCLE_ID], target_app_user_id: USER_ID, reason: "Không được truyền cả 2" },
    { action: "RECALL_TO_POOL", care_cycle_ids: [CYCLE_ID], reason: "ab" },
    { action: "RECALL_TO_POOL", target_app_user_id: USER_ID, reason: "  " },
    {
      action: "RECALL_TO_POOL",
      care_cycle_ids: Array.from({ length: 201 }, () => CYCLE_ID),
      reason: "Vượt quá 200 hồ sơ",
    },
  ]) {
    assert.equal(
      parseAssignOrClaimCyclesBody(badBody, "idem-recall-bad").ok,
      false,
      `expected rejection for ${JSON.stringify(badBody)}`,
    );
  }
});

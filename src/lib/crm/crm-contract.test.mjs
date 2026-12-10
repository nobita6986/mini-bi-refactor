import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canActorMutateCycleTags,
  canActorQuickMoveCycleStage,
  crmAccessSchema,
  crmCareCycleDetailSchema,
  crmCatalogsSchema,
  crmHttpStatusForError,
  crmTodayWorkspaceSchema,
  normalizeCrmCccd12,
  normalizeCrmPhone,
  parseAnalyticsSummaryQuery,
  parseAssignOrClaimCyclesBody,
  parseConvertTier1ByCccdBody,
  parseCreateManualLeadBody,
  parseDeleteFilterPresetRequest,
  parseEnqueueOffboardingBody,
  parseListCampaignsQuery,
  parseListCareCyclesQuery,
  parseListOffboardingQuery,
  parseListReconcileQuery,
  parseListTagsQuery,
  parsePhoneCheckBody,
  parseRecordContactAttemptBody,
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
  }
  assert.equal(
    parseConvertTier1ByCccdBody(
      CYCLE_ID,
      { cccd: "001200012345", display_name: "Test", date_of_birth: "2026-02-31" },
      "idem-cccd-bad",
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
  }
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
    assert.equal(autoDefault.data.claim_count, null);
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
  // 1. parseListCareCyclesQuery pool_bucket
  const defaultPool = parseListCareCyclesQuery(new URLSearchParams(""));
  assert.equal(defaultPool.ok, true);
  if (defaultPool.ok) assert.equal(defaultPool.data.pool_bucket, "GENERAL");

  const blankPool = parseListCareCyclesQuery(new URLSearchParams("pool_bucket=%20%20"));
  assert.equal(blankPool.ok, true);
  if (blankPool.ok) assert.equal(blankPool.data.pool_bucket, "GENERAL");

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

  // 2. parseAssignOrClaimCyclesBody pool_bucket
  const assignDefault = parseAssignOrClaimCyclesBody(
    { action: "CLAIM", claim_count: 2 },
    "idem-pool-1",
  );
  assert.equal(assignDefault.ok, true);
  if (assignDefault.ok) assert.equal(assignDefault.data.pool_bucket, "GENERAL");

  const assignVendor = parseAssignOrClaimCyclesBody(
    { action: "CLAIM", care_cycle_ids: [CYCLE_ID], pool_bucket: "VENDOR_OFFBOARDING" },
    "idem-pool-2",
  );
  assert.equal(assignVendor.ok, true);
  if (assignVendor.ok) assert.equal(assignVendor.data.pool_bucket, "VENDOR_OFFBOARDING");

  assert.deepEqual(
    parseAssignOrClaimCyclesBody({ action: "CLAIM", pool_bucket: "ALL" }, "idem-pool-bad"),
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

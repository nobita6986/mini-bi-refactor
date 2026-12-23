import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { postN8nCrmLeadIngest } from "./n8n-ingest-api.ts";
import {
  N8N_CRM_INGEST_MAX_BODY_BYTES,
  isValidN8nCrmIngestApiKey,
  parseN8nCrmIdempotencyKey,
  parseN8nCrmLeadPayload,
  projectN8nCrmLeadIngestResult,
} from "./n8n-ingest-contract.ts";

const VALID_API_KEY = "crm_n8n_secret_key_0123456789ABCDEF";
const VALID_IDEMPOTENCY_KEY = "zalo-oa:lead_20261209_0001";
const CONTACT_ID = "11111111-1111-4111-8111-111111111111";
const CARE_CYCLE_ID = "22222222-2222-4222-8222-222222222222";
const LEAD_SOURCE_ID = "33333333-3333-4333-8333-333333333333";
const PARK_ID = "44444444-4444-4444-8444-444444444444";
const PROVINCE_ID = "55555555-5555-4555-8555-555555555555";

const ENABLED_ENV = {
  N8N_CRM_INGEST_ENABLED: "true",
  N8N_CRM_INGEST_API_KEY: VALID_API_KEY,
};

function makeIngestRequest(options = {}) {
  const headers = {
    authorization: `Bearer ${VALID_API_KEY}`,
    "idempotency-key": VALID_IDEMPOTENCY_KEY,
    "content-type": "application/json",
    ...(options.headers ?? {}),
  };
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) delete headers[k];
  }
  const body =
    options.rawBody !== undefined
      ? options.rawBody
      : JSON.stringify(
          options.body ?? {
            source_channel: "ZALO_OA",
            full_name: "Nguyễn Văn An",
            phone: "+84 912 345 678",
          },
        );
  return new Request("https://bi.local/api/integrations/n8n/v1/crm/leads", {
    method: "POST",
    headers,
    body,
  });
}

function makeRpcResult(overrides = {}) {
  return {
    replayed: false,
    contact_id: CONTACT_ID,
    care_cycle_id: CARE_CYCLE_ID,
    lead_source_id: LEAD_SOURCE_ID,
    queue_state: "QUEUED",
    stage: "NEW",
    dedup_outcome: "NEW_CONTACT_AND_CYCLE",
    reapplied_after_dnc: false,
    ...overrides,
  };
}

test("route handler enforces server-only, nodejs runtime, force-dynamic, POST-only, and delegates to postN8nCrmLeadIngest", () => {
  const routeSource = readFileSync(
    new URL("../../app/api/integrations/n8n/v1/crm/leads/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(routeSource, /import "server-only";/);
  assert.match(routeSource, /export const runtime = "nodejs";/);
  assert.match(routeSource, /export const dynamic = "force-dynamic";/);
  assert.match(routeSource, /export async function POST\(/);
  assert.doesNotMatch(routeSource, /export async function (GET|PUT|PATCH|DELETE)\(/);
  assert.match(routeSource, /postN8nCrmLeadIngest\(/);
});

test("feature gate OFF returns 404 NOT_FOUND with private no-store and zero DB calls", async () => {
  let rpcCalled = 0;
  const rpc = async () => {
    rpcCalled += 1;
    return { data: makeRpcResult(), error: null };
  };

  for (const flag of [undefined, "", "false", "1", "TRUE"]) {
    const res = await postN8nCrmLeadIngest(makeIngestRequest(), {
      env: { N8N_CRM_INGEST_ENABLED: flag, N8N_CRM_INGEST_API_KEY: VALID_API_KEY },
      rpc,
    });
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await res.json(), { ok: false, code: "NOT_FOUND" });
  }
  assert.equal(rpcCalled, 0);
});

test("missing or invalid N8N_CRM_INGEST_API_KEY returns 503 SERVICE_UNAVAILABLE without leaking config details", async () => {
  let rpcCalled = 0;
  const rpc = async () => {
    rpcCalled += 1;
    return { data: makeRpcResult(), error: null };
  };

  assert.equal(isValidN8nCrmIngestApiKey(VALID_API_KEY), true);
  assert.equal(isValidN8nCrmIngestApiKey("too-short-31-chars-123456789012"), false);
  assert.equal(isValidN8nCrmIngestApiKey("has space inside 0123456789abcdef01234"), false);
  assert.equal(isValidN8nCrmIngestApiKey("non-ascii-é-0123456789abcdef0123456789"), false);

  for (const badKey of [undefined, "", "short-key", "a".repeat(31), `${"a".repeat(20)} ${"b".repeat(20)}`]) {
    const res = await postN8nCrmLeadIngest(makeIngestRequest(), {
      env: { N8N_CRM_INGEST_ENABLED: "true", N8N_CRM_INGEST_API_KEY: badKey },
      rpc,
    });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    const bodyText = await res.text();
    assert.deepEqual(JSON.parse(bodyText), { ok: false, code: "SERVICE_UNAVAILABLE" });
    assert.equal(bodyText.includes("N8N_CRM_INGEST_API_KEY"), false);
    if (badKey) assert.equal(bodyText.includes(badKey), false);
  }
  assert.equal(rpcCalled, 0);
});

test("missing, malformed, or wrong Bearer token returns 401 UNAUTHORIZED with private no-store and zero DB calls", async () => {
  let rpcCalled = 0;
  const rpc = async () => {
    rpcCalled += 1;
    return { data: makeRpcResult(), error: null };
  };

  const invalidAuthHeaders = [
    undefined,
    "",
    "Basic dXNlcjpwYXNz",
    "Bearer",
    "Bearer ",
    `Bearer ${"x".repeat(VALID_API_KEY.length)}`,
    `Bearer ${VALID_API_KEY}extra`,
    `Bearer ${VALID_API_KEY.slice(0, -1)}`,
    `Bearer ${VALID_API_KEY} ${VALID_API_KEY}`,
  ];

  for (const auth of invalidAuthHeaders) {
    const res = await postN8nCrmLeadIngest(
      makeIngestRequest({ headers: { authorization: auth } }),
      { env: ENABLED_ENV, rpc },
    );
    assert.equal(res.status, 401, `expected 401 for auth=${String(auth)}`);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await res.json(), { ok: false, code: "UNAUTHORIZED" });
  }
  assert.equal(rpcCalled, 0);
});

test("missing or invalid Idempotency-Key returns 400 IDEMPOTENCY_KEY_INVALID", async () => {
  let rpcCalled = 0;
  const rpc = async () => {
    rpcCalled += 1;
    return { data: makeRpcResult(), error: null };
  };

  assert.equal(parseN8nCrmIdempotencyKey(VALID_IDEMPOTENCY_KEY), VALID_IDEMPOTENCY_KEY);
  assert.equal(parseN8nCrmIdempotencyKey("a".repeat(16)), "a".repeat(16));
  assert.equal(parseN8nCrmIdempotencyKey("a".repeat(128)), "a".repeat(128));

  for (const badKey of [undefined, "", "too-short-15chr", "a".repeat(129), "invalid key with spaces!", "bad/slash/idempotency"]) {
    const res = await postN8nCrmLeadIngest(
      makeIngestRequest({ headers: { "idempotency-key": badKey } }),
      { env: ENABLED_ENV, rpc },
    );
    assert.equal(res.status, 400, `expected 400 for key=${String(badKey)}`);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await res.json(), { ok: false, code: "IDEMPOTENCY_KEY_INVALID" });
  }
  assert.equal(rpcCalled, 0);
});

test("rejects wrong Content-Type (415), oversized body (413), and invalid JSON (400)", async () => {
  let rpcCalled = 0;
  const rpc = async () => {
    rpcCalled += 1;
    return { data: makeRpcResult(), error: null };
  };

  // 415 wrong content-type
  for (const ct of [undefined, "text/plain", "application/x-www-form-urlencoded"]) {
    const res = await postN8nCrmLeadIngest(
      makeIngestRequest({ headers: { "content-type": ct } }),
      { env: ENABLED_ENV, rpc },
    );
    assert.equal(res.status, 415);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await res.json(), { ok: false, code: "CONTENT_TYPE_INVALID" });
  }

  // 413 oversized declared Content-Length
  const declaredTooLarge = await postN8nCrmLeadIngest(
    makeIngestRequest({
      headers: { "content-length": String(N8N_CRM_INGEST_MAX_BODY_BYTES + 1) },
      rawBody: "{}",
    }),
    { env: ENABLED_ENV, rpc },
  );
  assert.equal(declaredTooLarge.status, 413);
  assert.equal(declaredTooLarge.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await declaredTooLarge.json(), { ok: false, code: "BODY_TOO_LARGE" });

  // 413 oversized streamed body without Content-Length
  const oversizedJson = JSON.stringify({
    source_channel: "FACEBOOK",
    full_name: "Test",
    phone: "0912345678",
    raw_context: { blob: "x".repeat(N8N_CRM_INGEST_MAX_BODY_BYTES + 256) },
  });
  const streamedTooLarge = await postN8nCrmLeadIngest(
    makeIngestRequest({ rawBody: oversizedJson }),
    { env: ENABLED_ENV, rpc },
  );
  assert.equal(streamedTooLarge.status, 413);
  assert.equal(streamedTooLarge.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await streamedTooLarge.json(), { ok: false, code: "BODY_TOO_LARGE" });

  // 400 invalid JSON & empty body
  for (const badRaw of ["", "{not-json", "{\"a\":1"]) {
    const res = await postN8nCrmLeadIngest(makeIngestRequest({ rawBody: badRaw }), {
      env: ENABLED_ENV,
      rpc,
    });
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await res.json(), { ok: false, code: "INVALID_JSON" });
  }

  assert.equal(rpcCalled, 0);
});

test("validates and normalizes phone (+84, 84, spaces/dots/dashes), optional fields, and rejects unknown or invalid fields", () => {
  const phoneCases = [
    ["+84 912 345 678", "0912345678"],
    ["+84.912-345.678", "0912345678"],
    ["84 987.654-321", "0987654321"],
    ["0901-234.567", "0901234567"],
    ["0123 456 7890", "01234567890"],
  ];
  for (const [inputPhone, expectedPhone] of phoneCases) {
    const parsed = parseN8nCrmLeadPayload({
      source_channel: "ZALO_OA",
      full_name: "  Trần Thị Bình  ",
      phone: inputPhone,
    });
    assert.equal(parsed.ok, true, `expected valid phone for ${inputPhone}`);
    assert.equal(parsed.value.phone, expectedPhone);
    assert.equal(parsed.value.full_name, "Trần Thị Bình");
    assert.deepEqual(parsed.value.raw_context, {});
  }

  // Full optional payload with text desired_project_id & UUID province/industrial park
  const fullParsed = parseN8nCrmLeadPayload({
    source_channel: "FACEBOOK",
    full_name: "Lê Văn Cường",
    phone: "+84 934 567 890",
    campaign_code: " FB_Q4_2026 ",
    desired_project_id: " PRJ_FOXCONN_BN-01 ",
    desired_industrial_park_id: PARK_ID.toUpperCase(),
    desired_province_id: PROVINCE_ID.toUpperCase(),
    area_text: "  KCN Quế Võ, Bắc Ninh  ",
    demand_note: "Muốn đi làm ca ngày\nCó chỗ ở",
    birth_year: 1996,
    gender: "MALE",
    external_ref: "fb_lead_998877",
    raw_context: { form_id: "f123", utm: { source: "fb" } },
  });
  assert.equal(fullParsed.ok, true);
  assert.deepEqual(fullParsed.value, {
    source_channel: "FACEBOOK",
    full_name: "Lê Văn Cường",
    phone: "0934567890",
    campaign_code: "FB_Q4_2026",
    desired_project_id: "PRJ_FOXCONN_BN-01",
    desired_brief_id: null,
    desired_industrial_park_id: PARK_ID,
    desired_province_id: PROVINCE_ID,
    area_text: "KCN Quế Võ, Bắc Ninh",
    demand_note: "Muốn đi làm ca ngày\nCó chỗ ở",
    birth_year: 1996,
    gender: "MALE",
    external_ref: "fb_lead_998877",
    facebook_page_id: null,
    facebook_page_name: null,
    entry_type: null,
    psid: null,
    form_id: null,
    ad_id: null,
    ad_name: null,
    adset_id: null,
    adset_name: null,
    fb_campaign_id: null,
    fb_campaign_name: null,
    metadata_confidence: null,
    occurred_at: null,
    raw_context: { form_id: "f123", utm: { source: "fb" } },
  });

  // Phase 1 Multi-Fanpage Facebook Ads fields parse cleanly & validate enums/UUID/ISO date
  const BRIEF_ID = "55555555-5555-4555-8555-555555555555";
  const phase1Parsed = parseN8nCrmLeadPayload({
    source_channel: "FACEBOOK",
    full_name: "Nguyễn Thị Lan",
    phone: "0912345678",
    desired_brief_id: BRIEF_ID.toUpperCase(),
    facebook_page_id: "1232087196665410",
    facebook_page_name: "Việc Làm Vĩnh Phúc - HRPartner",
    entry_type: "LEAD_FORM",
    psid: null,
    form_id: "12312312312",
    ad_id: "12312312312",
    ad_name: "Tuyển CN Vĩnh Phúc - Tháng 12",
    adset_id: "111111111",
    adset_name: "VP - 18-35",
    fb_campaign_id: "222222222",
    fb_campaign_name: "Tuyển dụng VP Q4",
    metadata_confidence: "FULL",
    occurred_at: "2026-12-23T15:14:45+07:00",
    raw_context: { leadgen_id: "999" },
  });
  assert.equal(phase1Parsed.ok, true);
  assert.equal(phase1Parsed.value.desired_brief_id, BRIEF_ID);
  assert.equal(phase1Parsed.value.facebook_page_id, "1232087196665410");
  assert.equal(phase1Parsed.value.entry_type, "LEAD_FORM");
  assert.equal(phase1Parsed.value.metadata_confidence, "FULL");
  assert.equal(phase1Parsed.value.occurred_at, "2026-12-23T08:14:45.000Z");

  for (const badPhase1 of [
    { source_channel: "FACEBOOK", full_name: "An", phone: "0912345678", entry_type: "BAD_TYPE" },
    { source_channel: "FACEBOOK", full_name: "An", phone: "0912345678", metadata_confidence: "PARTIAL" },
    { source_channel: "FACEBOOK", full_name: "An", phone: "0912345678", desired_brief_id: "not-a-uuid" },
    { source_channel: "FACEBOOK", full_name: "An", phone: "0912345678", occurred_at: "not-a-date" },
  ]) {
    assert.equal(parseN8nCrmLeadPayload(badPhase1).ok, false);
  }

  // Invalid payloads
  const invalidPayloads = [
    null,
    [],
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", unknown_field: 1 },
    { source_channel: "WEB", full_name: "An", phone: "0912345678" },
    { source_channel: "zalo_oa", full_name: "An", phone: "0912345678" },
    { source_channel: "ZALO_OA", full_name: "   ", phone: "0912345678" },
    { source_channel: "ZALO_OA", full_name: "An\nBad", phone: "0912345678" },
    { source_channel: "ZALO_OA", full_name: "A".repeat(161), phone: "0912345678" },
    { source_channel: "ZALO_OA", full_name: "An", phone: "123456" },
    { source_channel: "ZALO_OA", full_name: "An", phone: "091234567" },
    { source_channel: "ZALO_OA", full_name: "An", phone: "+84abc123456" },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", campaign_code: "" },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", campaign_code: "C".repeat(65) },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", desired_project_id: "bad project id!" },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", desired_industrial_park_id: "not-a-uuid" },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", desired_province_id: "not-a-uuid" },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", birth_year: 1939 },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", birth_year: 2021 },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", birth_year: 1995.5 },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", birth_year: "1995" },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", area_text: "x".repeat(201) },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", demand_note: "x".repeat(1001) },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", gender: "x".repeat(33) },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", external_ref: "x".repeat(161) },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", raw_context: ["not-object"] },
    { source_channel: "ZALO_OA", full_name: "An", phone: "0912345678", raw_context: "not-object" },
  ];
  for (const bad of invalidPayloads) {
    assert.deepEqual(parseN8nCrmLeadPayload(bad), { ok: false, code: "CRM_VALIDATION_ERROR" });
  }

  // Response projection fails closed on malformed shape
  assert.equal(projectN8nCrmLeadIngestResult(null), null);
  assert.equal(projectN8nCrmLeadIngestResult({ ...makeRpcResult(), queue_state: "UNKNOWN" }), null);
  assert.equal(projectN8nCrmLeadIngestResult({ ...makeRpcResult(), contact_id: "bad-uuid" }), null);
});

test("happy path (200) and idempotent replay (200 replayed:true) invoke locked RPC with exact p_* args", async () => {
  const rpcCalls = [];
  const rpc = async (name, args) => {
    rpcCalls.push({ name, args });
    return {
      data: makeRpcResult({
        replayed: rpcCalls.length > 1,
        reapplied_after_dnc: rpcCalls.length === 1,
      }),
      error: null,
    };
  };

  const payload = {
    source_channel: "ZALO_OA",
    full_name: "  Phạm Minh Đức  ",
    phone: "+84 912-345.678",
    campaign_code: "ZALO_DEC",
    desired_project_id: "PRJ_VSIP_01",
    desired_industrial_park_id: PARK_ID,
    desired_province_id: PROVINCE_ID,
    area_text: "Bắc Ninh",
    demand_note: "Tìm việc lắp ráp",
    birth_year: 1998,
    gender: "MALE",
    external_ref: "zalo_uid_001",
    raw_context: { oa_id: "oa-1" },
  };

  // First call -> new lead
  const res1 = await postN8nCrmLeadIngest(
    makeIngestRequest({
      headers: { "content-type": "application/json; charset=utf-8" },
      body: payload,
    }),
    { env: ENABLED_ENV, rpc },
  );
  assert.equal(res1.status, 200);
  assert.equal(res1.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await res1.json(), {
    ok: true,
    data: makeRpcResult({ replayed: false, reapplied_after_dnc: true }),
  });

  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].name, "crm_ingest_external_lead_v1");
  assert.deepEqual(rpcCalls[0].args, {
    p_idempotency_key: VALID_IDEMPOTENCY_KEY,
    p_source_channel: "ZALO_OA",
    p_full_name: "Phạm Minh Đức",
    p_phone: "0912345678",
    p_campaign_code: "ZALO_DEC",
    p_desired_project_id: "PRJ_VSIP_01",
    p_desired_industrial_park_id: PARK_ID,
    p_desired_province_id: PROVINCE_ID,
    p_area_text: "Bắc Ninh",
    p_demand_note: "Tìm việc lắp ráp",
    p_birth_year: 1998,
    p_gender: "MALE",
    p_external_ref: "zalo_uid_001",
    p_raw_context: { oa_id: "oa-1" },
  });

  // Second call -> idempotent replay
  const res2 = await postN8nCrmLeadIngest(makeIngestRequest({ body: payload }), {
    env: ENABLED_ENV,
    rpc,
  });
  assert.equal(res2.status, 200);
  assert.equal(res2.headers.get("cache-control"), "private, no-store");
  const json2 = await res2.json();
  assert.equal(json2.ok, true);
  assert.equal(json2.data.replayed, true);
});

test("Phase 1 Multi-Fanpage ingest packs _bi_ingest_meta into p_raw_context and projects unconfigured_page=true as 200 OK", async () => {
  const BRIEF_ID = "55555555-5555-4555-8555-555555555555";
  const rpcCalls = [];
  const rpc = async (name, args) => {
    rpcCalls.push({ name, args });
    return {
      data: makeRpcResult({
        queue_state: "QUEUED",
        stage: "NEW",
        replayed: false,
        unconfigured_page: true,
        source_branch_id: null,
        channel_account_id: null,
      }),
      error: null,
    };
  };

  const res = await postN8nCrmLeadIngest(
    makeIngestRequest({
      body: {
        source_channel: "FACEBOOK",
        full_name: "Trần Thị Mai",
        phone: "0988777666",
        desired_brief_id: BRIEF_ID,
        facebook_page_id: "999000111222",
        facebook_page_name: "Page Mới Chưa Cấu Hình",
        entry_type: "CLICK_TO_MESSENGER",
        psid: "psid_12345",
        ad_id: "ad_778899",
        ad_name: "Tuyển CN Bắc Ninh",
        metadata_confidence: "FULL",
        occurred_at: "2026-12-23T15:14:45+07:00",
        raw_context: { referral: "BN-TS" },
      },
    }),
    { env: ENABLED_ENV, rpc },
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.data.unconfigured_page, true);
  assert.equal(body.data.queue_state, "QUEUED");
  assert.equal(rpcCalls.length, 1);
  assert.deepEqual(rpcCalls[0].args.p_raw_context, {
    referral: "BN-TS",
    _bi_ingest_meta: {
      desired_brief_id: BRIEF_ID,
      facebook_page_id: "999000111222",
      facebook_page_name: "Page Mới Chưa Cấu Hình",
      entry_type: "CLICK_TO_MESSENGER",
      psid: "psid_12345",
      ad_id: "ad_778899",
      ad_name: "Tuyển CN Bắc Ninh",
      metadata_confidence: "FULL",
      occurred_at: "2026-12-23T08:14:45.000Z",
    },
  });
});

test("maps RPC PT409/IDEMPOTENCY_CONFLICT -> 409, PT400 -> 400, and unexpected errors -> 500 without logging raw PII or token", async () => {
  // 409 IDEMPOTENCY_CONFLICT
  const conflictRes = await postN8nCrmLeadIngest(makeIngestRequest(), {
    env: ENABLED_ENV,
    rpc: async () => ({
      data: null,
      error: { code: "PT409", message: "IDEMPOTENCY_CONFLICT" },
    }),
  });
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await conflictRes.json(), { ok: false, code: "IDEMPOTENCY_CONFLICT" });

  // 400 PT400
  const pt400Res = await postN8nCrmLeadIngest(makeIngestRequest(), {
    env: ENABLED_ENV,
    rpc: async () => ({
      data: null,
      error: { code: "PT400", message: "CRM_VALIDATION_ERROR" },
    }),
  });
  assert.equal(pt400Res.status, 400);
  assert.equal(pt400Res.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await pt400Res.json(), { ok: false, code: "CRM_VALIDATION_ERROR" });

  // 500 unexpected RPC error & thrown exception must never log PII or secret token
  const loggedLines = [];
  const originalConsoleError = console.error;
  console.error = (...args) => {
    loggedLines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  };
  try {
    const piiBody = {
      source_channel: "OTHER",
      full_name: "Nguyễn Thị Bí Mật",
      phone: "0988777666",
    };

    const unexpectedErrRes = await postN8nCrmLeadIngest(makeIngestRequest({ body: piiBody }), {
      env: ENABLED_ENV,
      rpc: async () => ({
        data: null,
        error: { code: "XX000", message: "internal failure mentioning 0988777666 Nguyễn Thị Bí Mật" },
      }),
    });
    assert.equal(unexpectedErrRes.status, 500);
    assert.equal(unexpectedErrRes.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await unexpectedErrRes.json(), { ok: false, code: "CRM_INGEST_UNAVAILABLE" });

    const thrownRes = await postN8nCrmLeadIngest(makeIngestRequest({ body: piiBody }), {
      env: ENABLED_ENV,
      rpc: async () => {
        throw new Error(`db down for 0988777666 ${VALID_API_KEY}`);
      },
    });
    assert.equal(thrownRes.status, 500);
    assert.equal(thrownRes.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await thrownRes.json(), { ok: false, code: "CRM_INGEST_UNAVAILABLE" });
  } finally {
    console.error = originalConsoleError;
  }

  const combinedLogs = loggedLines.join("\n");
  assert.equal(combinedLogs.includes("0988777666"), false, "logs must never contain phone");
  assert.equal(combinedLogs.includes("Nguyễn Thị Bí Mật"), false, "logs must never contain full_name");
  assert.equal(combinedLogs.includes(VALID_API_KEY), false, "logs must never contain API key");
});

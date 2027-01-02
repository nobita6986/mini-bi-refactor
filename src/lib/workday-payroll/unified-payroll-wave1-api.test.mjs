import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  handleInspectWorkdayBatch,
  handleListBccProfiles,
  handleListProjectPayPeriods,
  handleListRecruiterAliases,
  handleUploadWorkdayBatch,
  handleUpsertBccProfile,
  handleUpsertProjectPayPeriodOrConfig,
  handleUpsertProjectPaySubperiods,
  handleUpsertRecruiterAlias,
} from "./api.ts";
import { classifyWorkdayError } from "./repository.ts";

const AUTH_SUBJECT = "11111111-1111-4111-8111-111111111111";
const MANAGER_APP_ID = "22222222-2222-4222-8222-222222222222";
const PA_APP_ID = "33333333-3333-4333-8333-333333333333";
const PERIOD_ID = "44444444-4444-4444-8444-444444444444";
const PAY_PERIOD_ID = "55555555-5555-4555-8555-555555555555";
const PROFILE_ID = "66666666-6666-4666-8666-666666666666";
const RECRUITER_HRP_ID = "77777777-7777-4777-8777-777777777771";
const RECRUITER_VENDOR_ID = "77777777-7777-4777-8777-777777777772";
const BATCH_ID = "88888888-8888-4888-8888-888888888888";

const HOST = "bi.example.test";
const ORIGIN = `https://${HOST}`;

function makeSession(appUserId = MANAGER_APP_ID) {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_SUBJECT,
        app_user_id: appUserId,
        enabled: true,
        partner_account: null,
        worker_account: null,
      },
    },
  });
}

function makeJsonRequest(path, method, body) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      host: HOST,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

async function buildFlatFactoryBccXlsx() {
  const excel = (await import("exceljs")).default;
  const wb = new excel.Workbook();
  const ws = wb.addWorksheet("BCC_T11");
  ws.addRow([
    "STT",
    "Mã NV",
    "Họ tên",
    "CCCD",
    "Người tuyển",
    "Ngày vào",
    "Tổng công",
    "Tổng giờ",
  ]);
  ws.addRow([
    1,
    "W22603520",
    "Nguyễn Văn Kiểm Thử",
    "001200012345",
    "Hải HR1",
    "2026-11-01",
    24,
    192,
  ]);
  ws.addRow([
    2,
    "W22603521",
    "Trần Thị Mẫu 038201098765",
    "",
    "ANH HR3",
    "2026-11-02",
    22,
    176,
  ]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

function createMemoryStorage() {
  const objects = new Map();
  return {
    objects,
    available: () => true,
    environment: () => "development",
    buildObjectKey: (periodId, batchRef, sha256, ext = "xlsx") =>
      `development/workday-payroll/${periodId}/${batchRef}_${sha256.slice(0, 12)}.${ext}`,
    async putWorkbook({ objectKey, bytes, sha256, contentType }) {
      objects.set(objectKey, { bytes, sha256, contentType });
    },
    async deleteWorkbook(objectKey) {
      objects.delete(objectKey);
    },
  };
}

function createMockWave1Repo(mode = "manager") {
  const calls = [];
  const isManager = mode === "manager";
  return {
    calls,
    async getActorAccess() {
      return {
        ok: true,
        data: {
          app_user_id: isManager ? MANAGER_APP_ID : PA_APP_ID,
          display_name: isManager ? "Kế toán Tổng" : "Kế toán Dự án",
          employee_code: isManager ? "KT-01" : "PA-01",
          is_full_admin: isManager,
          can_manage_payroll: isManager,
          can_manage_scoped_payroll: !isManager,
          can_read_all_projects: isManager,
          is_project_scoped_readonly: false,
          managed_project_ids: [],
          accountant_project_ids: isManager ? [] : ["PRJ_JAHWA"],
          manageable_project_ids: isManager ? [] : ["PRJ_JAHWA"],
          allowed_project_ids: isManager ? [] : ["PRJ_JAHWA"],
        },
      };
    },
    async listProjectPayPeriods(input) {
      calls.push({ fn: "listProjectPayPeriods", input });
      return {
        ok: true,
        data: {
          can_manage_scoped_payroll: true,
          periods: [
            {
              project_pay_period_id: PAY_PERIOD_ID,
              period_id: PERIOD_ID,
              period_code: "2026-11",
              project_id: input.project_id ?? "PRJ_JAHWA",
              project_name: "Jahwa Vina",
              labor_track: input.labor_track ?? "TEMPORARY",
              period_month: input.period_month ?? "2026-11",
              cycle_start_date: "2026-11-01",
              cycle_end_date: "2026-11-30",
              status: "OPEN",
              subperiods: [],
              project_cycle_config: null,
            },
          ],
        },
      };
    },
    async upsertProjectPayPeriod(input) {
      calls.push({ fn: "upsertProjectPayPeriod", input });
      return {
        ok: true,
        data: {
          project_pay_period_id: PAY_PERIOD_ID,
          period_id: PERIOD_ID,
          period_code: input.period_month,
          project_id: input.project_id,
          project_name: "Jahwa Vina",
          labor_track: input.labor_track,
          period_month: input.period_month,
          cycle_start_date: input.cycle_start_date ?? "2026-11-01",
          cycle_end_date: input.cycle_end_date ?? "2026-11-30",
          status: input.status ?? "OPEN",
          subperiods: input.auto_generate_subperiods
            ? [
                {
                  subperiod_id: "99999999-9999-4999-8999-999999999991",
                  project_pay_period_id: PAY_PERIOD_ID,
                  week_index: 1,
                  label: "Tháng 11/2026 · Tuần 1 (01/11–07/11)",
                  start_date: "2026-11-01",
                  end_date: "2026-11-07",
                  status: "OPEN",
                },
              ]
            : [],
          project_cycle_config: null,
        },
      };
    },
    async updateProjectPayCycleConfig(input) {
      calls.push({ fn: "updateProjectPayCycleConfig", input });
      return {
        ok: true,
        data: {
          project_id: input.project_id,
          version: input.expected_version + 1,
          temp_cycle_type: input.temp_cycle_type,
          temp_cycle_anchor_day: input.temp_cycle_anchor_day,
          perm_cycle_type: input.perm_cycle_type,
          perm_cycle_anchor_day: input.perm_cycle_anchor_day,
          perm_fee_duration_days: input.perm_fee_duration_days,
          weekly_payroll_enabled: input.weekly_payroll_enabled,
          weekly_holdback_workdays: input.weekly_holdback_workdays,
          advance_allowed_weekdays: input.advance_allowed_weekdays,
          weekly_payroll_allowed_weekdays: input.weekly_payroll_allowed_weekdays,
        },
      };
    },
    async upsertProjectPaySubperiods(input) {
      calls.push({ fn: "upsertProjectPaySubperiods", input });
      if (input.subperiods.some((s) => s.end_date > "2026-11-30")) {
        return { ok: false, code: "SUBPERIOD_OUT_OF_PARENT_BOUNDS" };
      }
      return {
        ok: true,
        data: {
          project_pay_period_id: input.project_pay_period_id,
          period_id: PERIOD_ID,
          period_code: "2026-11",
          project_id: "PRJ_JAHWA",
          project_name: "Jahwa Vina",
          labor_track: "TEMPORARY",
          period_month: "2026-11",
          cycle_start_date: "2026-11-01",
          cycle_end_date: "2026-11-30",
          status: "OPEN",
          subperiods: input.subperiods,
          project_cycle_config: null,
        },
      };
    },
    async listBccProfiles(input) {
      calls.push({ fn: "listBccProfiles", input });
      return {
        ok: true,
        data: [
          {
            profile_id: PROFILE_ID,
            project_id: input.project_id ?? "PRJ_JAHWA",
            labor_track: "TEMPORARY",
            profile_name: "Jahwa Ma trận 6 dòng",
            archetype: "MULTI_ROW_SHIFT_MATRIX",
            config_json: {
              archetype: "MULTI_ROW_SHIFT_MATRIX",
              header_row: 1,
              data_start_row: 2,
              columns: { worker_name_col: 3 },
            },
            is_default: true,
            active: true,
          },
        ],
      };
    },
    async upsertBccProfile(input) {
      calls.push({ fn: "upsertBccProfile", input });
      return {
        ok: true,
        data: {
          profile_id: input.profile_id ?? PROFILE_ID,
          project_id: input.project_id,
          labor_track: input.labor_track ?? "TEMPORARY",
          profile_name: input.profile_name,
          archetype: input.archetype,
          config_json: input.config_json,
          is_default: input.is_default ?? true,
          active: input.active ?? true,
        },
      };
    },
    async listRecruiterAliases(input) {
      calls.push({ fn: "listRecruiterAliases", input });
      return {
        ok: true,
        data: [
          {
            alias_id: "aa111111-1111-4111-8111-111111111111",
            normalized_alias: "anh hr3",
            raw_alias: "ANH HR3",
            app_user_id: null,
            target_recruiter_id: RECRUITER_HRP_ID,
            provider_type: "hrp",
            recruiter_display_name: "Đỗ Tuấn Anh 3",
            personnel_code: "anh3dt.td",
            alias_source: "SEED_EXACT",
            pool_code: null,
            active: true,
          },
        ],
      };
    },
    async resolveRecruiterAliases(input) {
      calls.push({ fn: "resolveRecruiterAliases", input });
      return {
        ok: true,
        data: {
          results: input.raw_aliases.map((raw) =>
            raw === "ANH HR3"
              ? {
                  raw_alias: raw,
                  normalized_alias: "anh hr3",
                  status: "MAPPED",
                  alias_id: "aa111111-1111-4111-8111-111111111111",
                  target_recruiter_id: RECRUITER_HRP_ID,
                  target_vendor_id: null,
                  app_user_id: null,
                  pool_code: null,
                  alias_source: "SEED_EXACT",
                  display_name: "Đỗ Tuấn Anh 3",
                  provider_type: "hrp",
                  personnel_code: "anh3dt.td",
                  vendor_display_name: null,
                  suggestions: [],
                }
              : {
                  raw_alias: raw,
                  normalized_alias: raw.toLowerCase(),
                  status: "UNMAPPED",
                  alias_id: null,
                  target_recruiter_id: null,
                  target_vendor_id: null,
                  app_user_id: null,
                  pool_code: null,
                  alias_source: null,
                  display_name: null,
                  provider_type: null,
                  personnel_code: null,
                  vendor_display_name: null,
                  suggestions: [
                    {
                      recruiter_id: RECRUITER_HRP_ID,
                      display_name: "Nguyễn Văn Hải",
                      recruiter_display_name: "Nguyễn Văn Hải",
                      personnel_code: "hainv.td",
                      provider_type: "hrp",
                      vendor_id: null,
                      vendor_display_name: null,
                      app_user_id: null,
                      project_entry_count: 14,
                      match_score: 85,
                      active: true,
                    },
                  ],
                },
          ),
          mapped_count: input.raw_aliases.includes("ANH HR3") ? 1 : 0,
          unmapped_count: input.raw_aliases.filter((r) => r !== "ANH HR3").length,
          recruiter_options: [
            {
              recruiter_id: RECRUITER_HRP_ID,
              display_name: "Đỗ Tuấn Anh 3",
              personnel_code: "anh3dt.td",
              provider_type: "hrp",
              vendor_id: null,
              vendor_display_name: null,
              app_user_id: null,
              active: true,
            },
            {
              recruiter_id: RECRUITER_VENDOR_ID,
              display_name: "Vendor Nhân Lực Bắc Ninh",
              personnel_code: null,
              provider_type: "vendor",
              vendor_id: "VND_BN_01",
              vendor_display_name: "Vendor Nhân Lực Bắc Ninh",
              app_user_id: null,
              active: true,
            },
          ],
        },
      };
    },
    async upsertRecruiterAliasV2(input) {
      calls.push({ fn: "upsertRecruiterAliasV2", input });
      return {
        ok: true,
        data: {
          alias_id: input.alias_id ?? "aa222222-2222-4222-8222-222222222222",
          raw_alias: input.raw_alias,
          normalized_alias: input.normalized_alias ?? input.raw_alias.toLowerCase(),
          app_user_id: input.target_app_user_id ?? null,
          target_recruiter_id: input.target_recruiter_id ?? null,
          target_vendor_id: input.target_vendor_id ?? null,
          pool_code: input.pool_code ?? null,
          alias_source: input.alias_source ?? "MANUAL",
          active: input.active ?? true,
        },
      };
    },
    async createBccBatchV2(input) {
      calls.push({ fn: "createBccBatchV2", input });
      return {
        ok: true,
        data: {
          batch: {
            batch_id: BATCH_ID,
            period_id: input.period_id ?? PERIOD_ID,
            project_pay_period_id: input.project_pay_period_id ?? null,
            bcc_profile_id: input.bcc_profile_id ?? null,
            source_file_ext: input.source_file_ext,
            invoice_split_label: input.invoice_split_label ?? null,
            scope_project_id: input.scope_project_id ?? null,
            revision: 1,
            file_name: input.file_name,
            file_sha256: input.file_sha256,
            r2_object_key: input.r2_object_key,
            file_size_bytes: input.file_size_bytes,
            schema_version: input.schema_version ?? "bcc_universal_v2",
            status: "NEEDS_REVIEW",
            is_stale: false,
            summary_json: input.summary_json,
            uploaded_by_app_user_id: MANAGER_APP_ID,
            published_by_app_user_id: null,
            published_at: null,
            rejected_by_app_user_id: null,
            rejected_at: null,
            rejection_reason: null,
            created_at: "2026-12-31T10:00:00.000Z",
            updated_at: "2026-12-31T10:00:00.000Z",
          },
          matching_summary: {
            total_rows: input.rows.length,
            auto_deterministic_count: 1,
            ambiguous_count: 0,
            unmatched_count: Math.max(0, input.rows.length - 1),
            recruiter_mismatch_count: 1,
            borrowed_cccd_match_count: 1,
          },
        },
      };
    },
  };
}

describe("Wave 1 API: Project Cycles, Subperiods, BCC Profiles & Error Classification", () => {
  it("lists/creates project pay periods with auto-split Tuần 1..5 and updates project cycle config", async () => {
    const repo = createMockWave1Repo("manager");
    const deps = { resolveSession: makeSession(), repository: repo };

    const listRes = await handleListProjectPayPeriods(
      new Request(
        `${ORIGIN}/api/workday-payroll/project-cycles?project_id=PRJ_JAHWA&labor_track=TEMPORARY&period_month=2026-11`,
      ),
      deps,
    );
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.ok, true);
    assert.equal(listBody.data.periods.length, 1);

    const createRes = await handleUpsertProjectPayPeriodOrConfig(
      makeJsonRequest("/api/workday-payroll/project-cycles", "POST", {
        project_id: "PRJ_JAHWA",
        labor_track: "TEMPORARY",
        period_month: "2026-11",
        auto_generate_subperiods: true,
      }),
      deps,
      "POST",
    );
    assert.equal(createRes.status, 201);
    const createBody = await createRes.json();
    assert.equal(createBody.data.period.subperiods.length, 1);

    const cfgRes = await handleUpsertProjectPayPeriodOrConfig(
      makeJsonRequest("/api/workday-payroll/project-cycles", "PATCH", {
        config_update: true,
        project_id: "PRJ_JAHWA",
        expected_version: 2,
        temp_cycle_type: "CALENDAR_MONTH",
        temp_cycle_anchor_day: 1,
        perm_cycle_type: "CUSTOM_ANCHOR_DAY",
        perm_cycle_anchor_day: 26,
        perm_fee_duration_days: 180,
        weekly_payroll_enabled: true,
        weekly_holdback_workdays: 3,
        advance_allowed_weekdays: [2, 4, 6],
        weekly_payroll_allowed_weekdays: [3, 5],
      }),
      deps,
      "PATCH",
    );
    assert.equal(cfgRes.status, 200);
    const cfgBody = await cfgRes.json();
    assert.equal(cfgBody.data.config.version, 3);
    assert.deepEqual(cfgBody.data.config.advance_allowed_weekdays, [2, 4, 6]);

    // Reject invalid weekdays (8 is out of 1..7)
    const badCfgRes = await handleUpsertProjectPayPeriodOrConfig(
      makeJsonRequest("/api/workday-payroll/project-cycles", "PATCH", {
        config_update: true,
        project_id: "PRJ_JAHWA",
        expected_version: 3,
        advance_allowed_weekdays: [8],
      }),
      deps,
      "PATCH",
    );
    assert.equal(badCfgRes.status, 400);
  });

  it("saves subperiods and propagates SUBPERIOD_OUT_OF_PARENT_BOUNDS / error tokens", async () => {
    const repo = createMockWave1Repo("manager");
    const deps = { resolveSession: makeSession(), repository: repo };

    const okRes = await handleUpsertProjectPaySubperiods(
      makeJsonRequest(
        `/api/workday-payroll/project-cycles/${PAY_PERIOD_ID}/subperiods`,
        "PUT",
        {
          subperiods: [
            {
              week_index: 1,
              label: "Tuần 1",
              start_date: "2026-11-01",
              end_date: "2026-11-07",
              status: "OPEN",
            },
          ],
        },
      ),
      deps,
      PAY_PERIOD_ID,
    );
    assert.equal(okRes.status, 200);

    const outOfBoundsRes = await handleUpsertProjectPaySubperiods(
      makeJsonRequest(
        `/api/workday-payroll/project-cycles/${PAY_PERIOD_ID}/subperiods`,
        "PUT",
        {
          subperiods: [
            {
              week_index: 1,
              label: "Tuần tràn biên",
              start_date: "2026-11-25",
              end_date: "2026-12-02",
            },
          ],
        },
      ),
      deps,
      PAY_PERIOD_ID,
    );
    assert.equal(outOfBoundsRes.status, 400);
    const outBody = await outOfBoundsRes.json();
    assert.equal(outBody.code, "SUBPERIOD_OUT_OF_PARENT_BOUNDS");

    assert.equal(
      classifyWorkdayError({ message: "SUBPERIOD_DATE_OVERLAP" }),
      "SUBPERIOD_DATE_OVERLAP",
    );
    assert.equal(
      classifyWorkdayError({ message: "VERSION_CONFLICT" }),
      "VERSION_CONFLICT",
    );
    assert.equal(
      classifyWorkdayError({ message: "WORKDAY_BCC_PROFILE_NOT_FOUND" }),
      "WORKDAY_BCC_PROFILE_NOT_FOUND",
    );
  });

  it("lists and upserts BCC factory profiles", async () => {
    const repo = createMockWave1Repo("manager");
    const deps = { resolveSession: makeSession(), repository: repo };

    const getRes = await handleListBccProfiles(
      new Request(`${ORIGIN}/api/workday-payroll/bcc-profiles?project_id=PRJ_JAHWA`),
      deps,
    );
    assert.equal(getRes.status, 200);
    const getBody = await getRes.json();
    assert.equal(getBody.data.profiles.length, 1);

    const postRes = await handleUpsertBccProfile(
      makeJsonRequest("/api/workday-payroll/bcc-profiles", "POST", {
        project_id: "PRJ_JAHWA",
        labor_track: "TEMPORARY",
        profile_name: "Jahwa 6 dòng",
        archetype: "MULTI_ROW_SHIFT_MATRIX",
        config_json: { archetype: "MULTI_ROW_SHIFT_MATRIX", header_row: 1, data_start_row: 2, columns: {} },
      }),
      deps,
      "POST",
    );
    assert.equal(postRes.status, 201);

    const badArchRes = await handleUpsertBccProfile(
      makeJsonRequest("/api/workday-payroll/bcc-profiles", "POST", {
        project_id: "PRJ_JAHWA",
        profile_name: "Bad",
        archetype: "UNKNOWN_TYPE",
        config_json: {},
      }),
      deps,
      "POST",
    );
    assert.equal(badArchRes.status, 400);
  });
});

describe("Wave 1 API: Read-Only BCC Inspect, Universal BCC Upload v2 & Recruiter Aliases v2", () => {
  it("inspects BCC workbook read-only, returns Top-3 recruiter suggestions, and leaks ZERO raw CCCD", async () => {
    const repo = createMockWave1Repo("manager");
    const deps = { resolveSession: makeSession(), repository: repo };
    const xlsxBytes = await buildFlatFactoryBccXlsx();

    const fd = new FormData();
    fd.append(
      "file",
      new File([xlsxBytes], "jahwa_t11.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    );
    fd.append("project_id", "PRJ_JAHWA");
    fd.append("labor_track", "TEMPORARY");
    fd.append("target_period_month", "2026-11");

    const res = await handleInspectWorkdayBatch(
      new Request(`${ORIGIN}/api/workday-payroll/batches/inspect`, {
        method: "POST",
        headers: { origin: ORIGIN, host: HOST },
        body: fd,
      }),
      deps,
    );
    assert.equal(res.status, 200);
    const rawText = await res.text();
    // Strict Zero-PII invariant: neither raw 12-digit CCCD may appear in inspect response!
    assert.equal(rawText.includes("001200012345"), false);
    assert.equal(rawText.includes("038201098765"), false);

    const body = JSON.parse(rawText);
    assert.equal(body.ok, true);
    assert.equal(body.data.inspection.file_ext, "xlsx");
    assert.equal(body.data.saved_profiles.length, 1);
    assert.equal(body.data.recruiter_resolution.recruiter_options.length, 2);
    assert.equal(
      repo.calls.some((c) => c.fn === "createBccBatchV2"),
      false,
      "Inspect must be strictly read-only",
    );
  });

  it("blocks Project Accountant from inspecting out-of-scope project", async () => {
    const repo = createMockWave1Repo("pa");
    const deps = { resolveSession: makeSession(PA_APP_ID), repository: repo };
    const xlsxBytes = await buildFlatFactoryBccXlsx();

    const fd = new FormData();
    fd.append("file", new File([xlsxBytes], "other.xlsx"));
    fd.append("project_id", "PRJ_OTHER");

    const res = await handleInspectWorkdayBatch(
      new Request(`${ORIGIN}/api/workday-payroll/batches/inspect`, {
        method: "POST",
        headers: { origin: ORIGIN, host: HOST },
        body: fd,
      }),
      deps,
    );
    assert.equal(res.status, 403);
  });

  it("uploads Universal BCC via createBccBatchV2 with shift buckets, strips r2_object_key & raw CCCD", async () => {
    const repo = createMockWave1Repo("manager");
    const storage = createMemoryStorage();
    const deps = { resolveSession: makeSession(), repository: repo, storage };
    const xlsxBytes = await buildFlatFactoryBccXlsx();

    const fd = new FormData();
    fd.append("file", new File([xlsxBytes], "jahwa_dot1.xlsx"));
    fd.append("mode", "universal_bcc");
    fd.append("period_id", PERIOD_ID);
    fd.append("project_pay_period_id", PAY_PERIOD_ID);
    fd.append("scope_project_id", "PRJ_JAHWA");
    fd.append("invoice_split_label", "Đợt 1 (01-27)");

    const res = await handleUploadWorkdayBatch(
      new Request(`${ORIGIN}/api/workday-payroll/batches`, {
        method: "POST",
        headers: { origin: ORIGIN, host: HOST },
        body: fd,
      }),
      deps,
    );
    assert.equal(res.status, 201);
    const rawText = await res.text();
    assert.equal(rawText.includes("001200012345"), false);
    assert.equal(rawText.includes("038201098765"), false);
    assert.equal(rawText.includes("r2_object_key"), false);

    const body = JSON.parse(rawText);
    assert.equal(body.data.batch.schema_version, "bcc_universal_v2");
    assert.equal(body.data.batch.invoice_split_label, "Đợt 1 (01-27)");
    assert.equal(body.data.matching_summary.recruiter_mismatch_count, 1);
    assert.equal(storage.objects.size, 1);

    const v2Call = repo.calls.find((c) => c.fn === "createBccBatchV2");
    assert.ok(v2Call, "Expected createBccBatchV2 to be called");
    assert.equal(v2Call.input.rows.length, 2);
    assert.equal(v2Call.input.rows[0].employee_code_raw, "W22603520");
    assert.equal(v2Call.input.rows[0].join_date, "2026-11-01");
    assert.match(v2Call.input.rows[0].extracted_cccd_hash, /^[0-9a-f]{64}$/);
  });

  it("supports target_recruiter_id (HRP & Vendor without app_user_id) and directory suggestions on recruiter-aliases", async () => {
    const repo = createMockWave1Repo("manager");
    const deps = { resolveSession: makeSession(), repository: repo };

    const getRes = await handleListRecruiterAliases(
      new Request(
        `${ORIGIN}/api/workday-payroll/recruiter-aliases?include_directory=true&raw_aliases=Hải%20HR1,ANH%20HR3`,
      ),
      deps,
    );
    assert.equal(getRes.status, 200);
    const getBody = await getRes.json();
    assert.equal(getBody.data.aliases.length, 1);
    assert.equal(getBody.data.recruiter_options.length, 2);
    assert.equal(getBody.data.suggestions.length, 2);

    const vendorMapRes = await handleUpsertRecruiterAlias(
      makeJsonRequest("/api/workday-payroll/recruiter-aliases", "POST", {
        raw_alias: "Vendor BN",
        target_recruiter_id: RECRUITER_VENDOR_ID,
        alias_source: "IMPORT_QUICK_MAP",
      }),
      deps,
    );
    assert.equal(vendorMapRes.status, 201);
    const vendorBody = await vendorMapRes.json();
    assert.equal(vendorBody.data.alias.target_recruiter_id, RECRUITER_VENDOR_ID);
    assert.equal(vendorBody.data.alias.alias_source, "IMPORT_QUICK_MAP");
  });
});

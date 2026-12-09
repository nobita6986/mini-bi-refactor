import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";
import {
  projectApplicationExportEnvelope,
  projectApplicationList,
  projectApplicationNotifications,
  projectApplicationOpen,
} from "../src/lib/recruitment-posts/applications-contract.ts";
import { AUTH_PROLOGUE } from "./lib/s04c-read-fixture.mjs";

const MIGRATION_DIR = path.resolve("supabase/migrations");

const PM_A = {
  auth: "10000000-0000-4000-8000-000000000301",
  app: "20000000-0000-4000-8000-000000000301",
  recruiter: "30000000-0000-4000-8000-000000000301",
  display_name: "PM Alpha",
};

const PM_B = {
  auth: "10000000-0000-4000-8000-000000000302",
  app: "20000000-0000-4000-8000-000000000302",
  recruiter: "30000000-0000-4000-8000-000000000302",
  display_name: "PM Beta",
};

const PROVINCE_ID = "40000000-0000-4000-8000-000000000301";
const PARK_ID = "50000000-0000-4000-8000-000000000301";
const TEAM_A_ID = "60000000-0000-4000-8000-000000000301";
const TEAM_B_ID = "60000000-0000-4000-8000-000000000302";

let keySeq = 1;
const KEY = () => `80000000-0000-4000-8000-${String(keySeq++).padStart(12, "0")}`;

function makeBriefPayload(projectId, customerName) {
  return {
    project_id: projectId,
    industrial_park_id: PARK_ID,
    general: {
      customer_name: customerName,
      investment_origin: "Nhật Bản",
      manufacturing_industry: "Linh kiện điện tử",
      job_description: "Lắp ráp linh kiện điện tử phòng sạch",
      environment_types: ["CLEAN_ROOM"],
      work_postures: ["SITTING"],
      shift_pattern: "TWO_SHIFTS",
      shift_details: null,
      manager_name: "Quản lý Mẫu",
      manager_phone: "0911222333",
      labor_type_keys: ["CHINH_THUC"],
      supply_schedule_text: null,
      expected_headcount: 30,
    },
    candidate: {
      age_min: 18,
      age_max: 40,
      gender_requirement: "ANY",
      education_requirement: "NONE",
      experience_required: false,
      experience_details: null,
      accept_former_customer_workers: true,
      entry_assessment_text: null,
      other_requirements_text: null,
    },
    compensation: {
      base_salary_vnd: "6000000",
      base_salary_conditions: null,
      attendance_bonus_vnd: null,
      attendance_bonus_conditions: null,
      living_allowance_vnd: null,
      living_allowance_conditions: null,
      seniority_allowance_vnd: null,
      seniority_allowance_conditions: null,
      eyesight_allowance_vnd: null,
      eyesight_allowance_conditions: null,
      other_allowance_text: null,
      average_income_min_vnd: "8500000",
      average_income_max_vnd: "11000000",
      salary_payment_schedule: null,
      salary_advance_available: true,
      salary_advance_amount_vnd: "2000000",
      salary_advance_schedule: null,
      weekly_salary_available: false,
      weekly_salary_payment_schedule: null,
      day_shift_8h_vnd: null,
      day_shift_11h_vnd: null,
      night_shift_8h_vnd: null,
      night_shift_11h_vnd: null,
      sunday_day_11h_vnd: null,
      sunday_night_11h_vnd: null,
      holiday_day_11h_vnd: null,
      holiday_night_11h_vnd: null,
      ppe_provided: false,
      ppe_details: null,
      other_benefits: null,
    },
    documents: {
      require_original_cccd_and_copy: true,
      require_certified_resume: false,
      require_health_certificate_within_6_months: false,
      require_photo_3x4: true,
      require_degree_or_certificate: false,
      require_social_insurance_book: false,
      require_other_documents: false,
      other_documents_text: null,
    },
  };
}

async function createDatabase() {
  const db = new PGlite();
  await db.exec(AUTH_PROLOGUE);
  const names = (await readdir(MIGRATION_DIR))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const name of names) {
    const sql = await readFile(path.join(MIGRATION_DIR, name), "utf8");
    await db.exec(sql);
  }
  return db;
}

async function rpc(db, sql, params = []) {
  const { rows } = await db.query(sql, params);
  return rows[0]?.result;
}

async function rpcError(db, sql, params = []) {
  try {
    await db.query(sql, params);
    return null;
  } catch (error) {
    return { code: error?.code, message: error?.message };
  }
}

async function seedFixture(db) {
  for (const pm of [PM_A, PM_B]) {
    await db.query("insert into auth.users (id) values ($1::uuid)", [pm.auth]);
    await db.query(
      "insert into public.direct_entry_app_users (app_user_id, auth_subject, enabled, display_name) values ($1::uuid, $2::uuid, true, $3)",
      [pm.app, pm.auth, pm.display_name],
    );
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, $2, true)",
      [pm.recruiter, pm.display_name],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)",
      [pm.recruiter],
    );
    await db.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
      [pm.app, pm.recruiter],
    );
  }

  await db.query(
    "insert into public.teams (team_id, code, display_name) values ($1::uuid, 'TEAM_A', 'Team Alpha'), ($2::uuid, 'TEAM_B', 'Team Beta')",
    [TEAM_A_ID, TEAM_B_ID],
  );
  await db.query(
    "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true), ($3::uuid, $4::uuid, '2020-01-01', true)",
    [PM_A.recruiter, TEAM_A_ID, PM_B.recruiter, TEAM_B_ID],
  );

  await db.query(
    "insert into public.direct_entry_projects (project_id, display_name, active) values ('PROJ_A', 'Dự án Alpha', true), ('PROJ_B', 'Dự án Beta', true)",
  );
  await db.query(
    "insert into public.direct_entry_labor_types (labor_type_key, display_name, reporting_key, sort_order, active) values ('CHINH_THUC', 'Chính thức', 'chinh_thuc', 10, true) on conflict (labor_type_key) do update set active = true",
  );
  await db.query(
    "insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current) values ('PROJ_A', $1::uuid, '2026-01-01', true), ('PROJ_B', $2::uuid, '2026-01-01', true)",
    [PM_A.recruiter, PM_B.recruiter],
  );

  const { rows: parkRows } = await db.query(
    "select industrial_park_id from public.industrial_parks where industrial_park_code = 'VP_BA_THIEN_2' limit 1",
  );
  const parkId = parkRows[0]?.industrial_park_id ?? PARK_ID;
  if (!parkRows[0]) {
    await db.query(
      "insert into public.administrative_provinces (province_id, province_code, display_name) values ($1::uuid, 'QA_PROV', 'Vĩnh Phúc')",
      [PROVINCE_ID],
    );
    await db.query(
      "insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, active) values ($1::uuid, 'QA_PARK', $2::uuid, 'KCN Bá Thiện 2', true)",
      [PARK_ID, PROVINCE_ID],
    );
  }

  const makePayload = (projectId, customerName) => ({
    ...makeBriefPayload(projectId, customerName),
    industrial_park_id: parkId,
  });

  const postA1 = await rpc(
    db,
    "select public.recruitment_post_create($1::uuid, $2::uuid, $3::jsonb, $4) as result",
    [PM_A.auth, PM_A.app, JSON.stringify(makePayload("PROJ_A", "Công ty Alpha 1")), KEY()],
  );
  const postA2 = await rpc(
    db,
    "select public.recruitment_post_create($1::uuid, $2::uuid, $3::jsonb, $4) as result",
    [PM_A.auth, PM_A.app, JSON.stringify(makePayload("PROJ_A", "Công ty Alpha 2")), KEY()],
  );
  const postB1 = await rpc(
    db,
    "select public.recruitment_post_create($1::uuid, $2::uuid, $3::jsonb, $4) as result",
    [PM_B.auth, PM_B.app, JSON.stringify(makePayload("PROJ_B", "Công ty Beta 1")), KEY()],
  );

  const { rows: slugs } = await db.query(
    "select brief_id::text, alias_slug from public.recruitment_project_brief_slug_aliases where is_canonical = true",
  );
  const slugByBriefId = new Map(slugs.map((row) => [row.brief_id, row.alias_slug]));

  return {
    briefA1: postA1.post.brief_id,
    slugA1: slugByBriefId.get(postA1.post.brief_id),
    briefA2: postA2.post.brief_id,
    slugA2: slugByBriefId.get(postA2.post.brief_id),
    briefB1: postB1.post.brief_id,
    slugB1: slugByBriefId.get(postB1.post.brief_id),
  };
}

test("public job applications lifecycle, idempotency, privacy, 2-account isolation, filters, export cap, and ACL", async () => {
  const db = await createDatabase();
  try {
    const { briefA1, slugA1, briefA2, slugA2, slugB1 } = await seedFixture(db);

    // 1. Apply to Post A1 via canonical slug with +84 phone & extra spaces in name
    const idem1 = "qa_idem_key_000001";
    const apply1 = await rpc(
      db,
      "select public.recruitment_post_public_portal_apply_v1($1, $2, $3, $4) as result",
      [slugA1, "  Nguyễn   Văn   An  ", "+84 912-345.678", idem1],
    );
    assert.deepEqual(Object.keys(apply1).sort(), [
      "application_id",
      "idempotent_replay",
      "status",
      "submitted_at",
    ]);
    assert.equal(apply1.status, "ACCEPTED");
    assert.equal(apply1.idempotent_replay, false);

    // Quick-apply marks read_at immediately (silencing publisher bell) and routes into CRM QUEUED pool
    const { rows: [app1Row] } = await db.query(
      "select read_at from public.recruitment_job_applications where application_id = $1::uuid",
      [apply1.application_id],
    );
    assert.ok(app1Row?.read_at, "quick-apply must set read_at IS NOT NULL immediately");

    const { rows: crm1Rows } = await db.query(
      `select c.care_cycle_id::text, c.contact_id::text, c.queue_state, c.stage,
              c.latest_source_channel, c.target_brief_id::text, c.target_project_id,
              ls.application_id::text
         from public.crm_lead_sources ls
         join public.crm_care_cycles c on c.care_cycle_id = ls.care_cycle_id
        where ls.application_id = $1::uuid`,
      [apply1.application_id],
    );
    assert.equal(crm1Rows.length, 1, "quick-apply must create 1 CRM lead_source & care cycle");
    assert.equal(crm1Rows[0].queue_state, "QUEUED");
    assert.equal(crm1Rows[0].stage, "NEW");
    assert.equal(crm1Rows[0].latest_source_channel, "WEB_PORTAL");
    assert.equal(crm1Rows[0].target_brief_id, briefA1);
    assert.equal(crm1Rows[0].target_project_id, "PROJ_A");

    // 2. Idempotent replay returns exact same application_id and idempotent_replay: true (no duplicate CRM rows)
    const replay1 = await rpc(
      db,
      "select public.recruitment_post_public_portal_apply_v1($1, $2, $3, $4) as result",
      [slugA1, "Nguyễn Văn An", "0912345678", idem1],
    );
    assert.equal(replay1.application_id, apply1.application_id);
    assert.equal(replay1.submitted_at, apply1.submitted_at);
    assert.equal(replay1.idempotent_replay, true);
    const { rows: [crm1CountAfterReplay] } = await db.query(
      "select count(*)::int as n from public.crm_lead_sources where care_cycle_id = $1::uuid",
      [crm1Rows[0].care_cycle_id],
    );
    assert.equal(crm1CountAfterReplay.n, 1, "idempotent replay must not duplicate CRM lead_source");

    // 3. Idempotency conflict when same key is reused with different payload
    const conflictErr = await rpcError(
      db,
      "select public.recruitment_post_public_portal_apply_v1($1, $2, $3, $4) as result",
      [slugA1, "Nguyễn Khác", "0912345678", idem1],
    );
    assert.equal(conflictErr?.code, "PT409");
    assert.match(conflictErr?.message ?? "", /APPLICATION_IDEMPOTENCY_CONFLICT/);

    // 4. Apply to Post A2 via bi-<uuid> with 84... phone & formula-like name, and apply to Post B1
    const apply2 = await rpc(
      db,
      "select public.recruitment_post_public_portal_apply_v1($1, $2, $3, $4) as result",
      [`bi-${briefA2}`, "=1+1 Test", "84987654321", "qa_idem_key_000002"],
    );
    assert.equal(apply2.status, "ACCEPTED");
    assert.equal(apply2.idempotent_replay, false);

    const applyB = await rpc(
      db,
      "select public.recruitment_post_public_portal_apply_v1($1, $2, $3, $4) as result",
      [slugB1, "Trần Thị Bê", "0933444555", "qa_idem_key_000003"],
    );
    assert.equal(applyB.status, "ACCEPTED");

    // 4b. Repeated apply by same phone (0912345678) to another brief (slugB1) merges into same QUEUED CRM care cycle
    const apply1Repeat = await rpc(
      db,
      "select public.recruitment_post_public_portal_apply_v1($1, $2, $3, $4) as result",
      [slugB1, "Nguyễn Văn An", "0912345678", "qa_idem_key_000009"],
    );
    assert.equal(apply1Repeat.status, "ACCEPTED");
    assert.equal(apply1Repeat.idempotent_replay, false);

    const { rows: [app1RepeatRow] } = await db.query(
      "select read_at from public.recruitment_job_applications where application_id = $1::uuid",
      [apply1Repeat.application_id],
    );
    assert.ok(app1RepeatRow?.read_at, "repeated quick-apply must also set read_at IS NOT NULL");

    const { rows: mergedCycles } = await db.query(
      `select c.care_cycle_id::text, c.queue_state, c.stage, c.target_project_id,
              (select count(*)::int from public.crm_lead_sources ls where ls.care_cycle_id = c.care_cycle_id) as source_count
         from public.crm_care_cycles c
        where c.contact_id = $1::uuid`,
      [crm1Rows[0].contact_id],
    );
    assert.equal(mergedCycles.length, 1, "repeated quick-apply must merge into the existing QUEUED care cycle");
    assert.equal(mergedCycles[0].care_cycle_id, crm1Rows[0].care_cycle_id);
    assert.equal(mergedCycles[0].queue_state, "QUEUED");
    assert.equal(mergedCycles[0].stage, "NEW");
    assert.equal(mergedCycles[0].target_project_id, "PROJ_B");
    assert.equal(mergedCycles[0].source_count, 2, "merged QUEUED cycle must hold both web applications");

    // 5. Validation failures
    for (const badArgs of [
      [slugA1, "A", "0912345678", "qa_idem_key_000004"], // name too short
      [slugA1, "Nguyễn\nAn", "0912345678", "qa_idem_key_000005"], // control char
      [slugA1, "Nguyễn An", "12345", "qa_idem_key_000006"], // invalid phone
      [slugA1, "Nguyễn An", "0912345678", "short"], // invalid idempotency key
    ]) {
      const err = await rpcError(
        db,
        "select public.recruitment_post_public_portal_apply_v1($1, $2, $3, $4) as result",
        badArgs,
      );
      assert.equal(err?.code, "22023", JSON.stringify(badArgs));
    }

    // 6. Withdraw Post A1 -> idempotent replay for idem1 STILL succeeds, new apply rejects with P0002
    await rpc(
      db,
      "select public.recruitment_post_withdraw($1::uuid, $2::uuid, $3::uuid, 1, $4) as result",
      [PM_A.auth, PM_A.app, briefA1, KEY()],
    );
    const replayAfterWithdraw = await rpc(
      db,
      "select public.recruitment_post_public_portal_apply_v1($1, $2, $3, $4) as result",
      [slugA1, "Nguyễn Văn An", "0912345678", idem1],
    );
    assert.equal(replayAfterWithdraw.application_id, apply1.application_id);
    assert.equal(replayAfterWithdraw.idempotent_replay, true);

    const newAfterWithdrawErr = await rpcError(
      db,
      "select public.recruitment_post_public_portal_apply_v1($1, $2, $3, $4) as result",
      [slugA1, "Người Mới", "0912345679", "qa_idem_key_000007"],
    );
    assert.equal(newAfterWithdrawErr?.code, "P0002");

    const unknownSlugErr = await rpcError(
      db,
      "select public.recruitment_post_public_portal_apply_v1($1, $2, $3, $4) as result",
      ["khong-ton-tai-slug", "Người Mới", "0912345679", "qa_idem_key_000008"],
    );
    assert.equal(unknownSlugErr?.code, "P0002");

    // 7. Publisher bell notifications are silenced under CRM routing ({ unread_count: 0, items: [] })
    const notifA = projectApplicationNotifications(
      await rpc(
        db,
        "select public.recruitment_job_application_notifications_v1($1::uuid, $2::uuid, 10) as result",
        [PM_A.auth, PM_A.app],
      ),
    );
    assert.deepEqual(notifA, { unread_count: 0, items: [] });

    const notifB = projectApplicationNotifications(
      await rpc(
        db,
        "select public.recruitment_job_application_notifications_v1($1::uuid, $2::uuid, 10) as result",
        [PM_B.auth, PM_B.app],
      ),
    );
    assert.deepEqual(notifB, { unread_count: 0, items: [] });

    // 8. List reflects read_at IS NOT NULL immediately on submit (unread_count = 0) while preserving recipient isolation
    const listABefore = projectApplicationList(
      await rpc(
        db,
        "select public.recruitment_job_application_list_v1($1::uuid, $2::uuid, null, null, null, 'ALL', 1, 20) as result",
        [PM_A.auth, PM_A.app],
      ),
    );
    assert.ok(listABefore);
    assert.equal(listABefore.unread_count, 0);
    assert.equal(listABefore.items.length, 2);
    assert.equal(listABefore.post_options.length, 2);
    assert.ok(
      listABefore.post_options.some(
        (po) => po.brief_id === briefA1 && po.status === "WITHDRAWN" && po.application_count === 1,
      ),
    );
    for (const item of listABefore.items) {
      assert.ok(item.read_at, "quick-apply items must have read_at set immediately");
      assert.ok(item.applicant_name);
      assert.ok(item.applicant_phone);
    }

    // 9. Cross-account open denied (P0002)
    const crossOpenErr = await rpcError(
      db,
      "select public.recruitment_job_application_open_v1($1::uuid, $2::uuid, $3::uuid) as result",
      [PM_B.auth, PM_B.app, apply1.application_id],
    );
    assert.equal(crossOpenErr?.code, "P0002");

    // 10. PM A opens apply1 -> preserves original read_at and unread_count = 0
    const opened1 = projectApplicationOpen(
      await rpc(
        db,
        "select public.recruitment_job_application_open_v1($1::uuid, $2::uuid, $3::uuid) as result",
        [PM_A.auth, PM_A.app, apply1.application_id],
      ),
    );
    assert.ok(opened1);
    assert.equal(opened1.unread_count, 0);
    assert.equal(opened1.application.applicant_name, "Nguyễn Văn An");
    assert.equal(opened1.application.applicant_phone, "0912345678");
    assert.equal(opened1.application.post_status, "WITHDRAWN");
    assert.ok(opened1.application.read_at);

    // Re-open keeps original read_at and unread_count = 0
    const reopened1 = projectApplicationOpen(
      await rpc(
        db,
        "select public.recruitment_job_application_open_v1($1::uuid, $2::uuid, $3::uuid) as result",
        [PM_A.auth, PM_A.app, apply1.application_id],
      ),
    );
    assert.ok(reopened1);
    assert.equal(reopened1.unread_count, 0);
    assert.equal(reopened1.application.read_at, opened1.application.read_at);

    // 11. List after open: both items are read with full PII
    const listAAfter = projectApplicationList(
      await rpc(
        db,
        "select public.recruitment_job_application_list_v1($1::uuid, $2::uuid, null, null, null, 'ALL', 1, 20) as result",
        [PM_A.auth, PM_A.app],
      ),
    );
    assert.ok(listAAfter);
    const readRow1 = listAAfter.items.find((it) => it.application_id === apply1.application_id);
    const readRow2 = listAAfter.items.find((it) => it.application_id === apply2.application_id);
    assert.equal(readRow1?.applicant_name, "Nguyễn Văn An");
    assert.equal(readRow1?.applicant_phone, "0912345678");
    assert.equal(readRow2?.applicant_name, "=1+1 Test");
    assert.equal(readRow2?.applicant_phone, "0987654321");

    // 12. Filters: withdrawn post brief_id, read_status = UNREAD / READ, VN timezone date range
    const filteredByWithdrawnPost = projectApplicationList(
      await rpc(
        db,
        "select public.recruitment_job_application_list_v1($1::uuid, $2::uuid, $3::uuid, null, null, 'ALL', 1, 20) as result",
        [PM_A.auth, PM_A.app, briefA1],
      ),
    );
    assert.equal(filteredByWithdrawnPost?.items.length, 1);
    assert.equal(filteredByWithdrawnPost?.items[0].application_id, apply1.application_id);

    const filteredUnread = projectApplicationList(
      await rpc(
        db,
        "select public.recruitment_job_application_list_v1($1::uuid, $2::uuid, null, null, null, 'UNREAD', 1, 20) as result",
        [PM_A.auth, PM_A.app],
      ),
    );
    assert.equal(filteredUnread?.items.length, 0);

    const filteredRead = projectApplicationList(
      await rpc(
        db,
        "select public.recruitment_job_application_list_v1($1::uuid, $2::uuid, null, null, null, 'READ', 1, 20) as result",
        [PM_A.auth, PM_A.app],
      ),
    );
    assert.equal(filteredRead?.items.length, 2);

    // Move apply2 submitted_at to 2026-11-20 18:00:00Z (= 2026-11-21 01:00:00 Asia/Ho_Chi_Minh)
    await db.query(
      "update public.recruitment_job_applications set submitted_at = '2026-11-20T18:00:00Z' where application_id = $1::uuid",
      [apply2.application_id],
    );
    const vnDateMatch = projectApplicationList(
      await rpc(
        db,
        "select public.recruitment_job_application_list_v1($1::uuid, $2::uuid, null, '2026-11-21'::date, '2026-11-21'::date, 'ALL', 1, 20) as result",
        [PM_A.auth, PM_A.app],
      ),
    );
    assert.equal(vnDateMatch?.items.length, 1);
    assert.equal(vnDateMatch?.items[0].application_id, apply2.application_id);

    // 13. Export isolation + filter parity
    const exportA = projectApplicationExportEnvelope(
      await rpc(
        db,
        "select public.recruitment_job_application_export_v1($1::uuid, $2::uuid, $3::uuid, null, null, 'ALL') as result",
        [PM_A.auth, PM_A.app, briefA2],
      ),
    );
    assert.equal(exportA?.status, "ok");
    if (exportA?.status === "ok") {
      assert.equal(exportA.rows.length, 1);
      assert.equal(exportA.rows[0].applicant_name, "=1+1 Test");
      assert.equal(exportA.rows[0].applicant_phone, "0987654321");
    }

    const exportB = projectApplicationExportEnvelope(
      await rpc(
        db,
        "select public.recruitment_job_application_export_v1($1::uuid, $2::uuid, $3::uuid, null, null, 'ALL') as result",
        [PM_B.auth, PM_B.app, briefA2],
      ),
    );
    assert.equal(exportB?.status, "ok");
    if (exportB?.status === "ok") {
      assert.equal(exportB.rows.length, 0);
    }

    // 14. Export 10,000-row hard cap in a rolled-back transaction
    await db.exec("begin");
    await db.query(
      `insert into public.recruitment_job_applications (
         brief_id, recipient_app_user_id, applicant_name, applicant_phone, idempotency_key, request_fingerprint
       )
       select $1::uuid, $2::uuid, 'Ung Vien ' || g, '091' || lpad(g::text, 7, '0'),
              'bulk_cap_key_' || lpad(g::text, 6, '0'),
              repeat('a', 64)
         from generate_series(1, 10000) g`,
      [briefA2, PM_A.app],
    );
    const overCap = projectApplicationExportEnvelope(
      await rpc(
        db,
        "select public.recruitment_job_application_export_v1($1::uuid, $2::uuid, null, null, null, 'ALL') as result",
        [PM_A.auth, PM_A.app],
      ),
    );
    assert.deepEqual(overCap, { status: "too_many_rows", limit: 10000 });
    await db.exec("rollback");

    // 15. ACL enforcement: anon/authenticated/PUBLIC denied on table & all 5 RPCs; actor mapping invalid -> 42501
    const badActorErr = await rpcError(
      db,
      "select public.recruitment_job_application_notifications_v1($1::uuid, $2::uuid, 10) as result",
      [PM_A.auth, PM_B.app],
    );
    assert.equal(badActorErr?.code, "42501");

    for (const role of ["anon", "authenticated"]) {
      await db.exec(`begin; set local role ${role};`);
      const tableErr = await rpcError(
        db,
        "select count(*) from public.recruitment_job_applications",
      );
      await db.exec("rollback;");
      assert.equal(tableErr?.code, "42501", `${role} table access must fail`);

      for (const [label, sql, params] of [
        [
          "apply_v1",
          "select public.recruitment_post_public_portal_apply_v1($1, 'Test', '0912345678', 'anon_denied_key_1234')",
          [slugA2],
        ],
        [
          "notifications_v1",
          "select public.recruitment_job_application_notifications_v1($1::uuid, $2::uuid, 10)",
          [PM_A.auth, PM_A.app],
        ],
        [
          "list_v1",
          "select public.recruitment_job_application_list_v1($1::uuid, $2::uuid, null, null, null, 'ALL', 1, 20)",
          [PM_A.auth, PM_A.app],
        ],
        [
          "open_v1",
          "select public.recruitment_job_application_open_v1($1::uuid, $2::uuid, $3::uuid)",
          [PM_A.auth, PM_A.app, apply1.application_id],
        ],
        [
          "export_v1",
          "select public.recruitment_job_application_export_v1($1::uuid, $2::uuid, null, null, null, 'ALL')",
          [PM_A.auth, PM_A.app],
        ],
      ]) {
        await db.exec(`begin; set local role ${role};`);
        const rpcDeny = await rpcError(db, sql, params);
        await db.exec("rollback;");
        assert.equal(rpcDeny?.code, "42501", `${role} ${label} RPC access must fail`);
      }
    }

    await db.exec("begin; set local role service_role;");
    const serviceTableErr = await rpcError(
      db,
      "select count(*) from public.recruitment_job_applications",
    );
    assert.equal(serviceTableErr?.code, "42501", "service_role must not query table directly");
    await db.exec("rollback;");
  } finally {
    await db.close();
  }
});

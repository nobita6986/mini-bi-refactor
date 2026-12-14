import assert from "node:assert/strict";
import test from "node:test";

import {
  handleRecruitmentJobApplicationExport,
  handleRecruitmentJobApplicationList,
  handleRecruitmentJobApplicationNotifications,
  handleRecruitmentJobApplicationOpen,
} from "./applications-api.ts";

const ACTOR = {
  auth_subject: "11111111-1111-4111-8111-111111111111",
  app_user_id: "22222222-2222-4222-8222-222222222222",
  display_name: "PM Alpha",
  enabled: true,
};
const APP_ID = "33333333-3333-4333-8333-333333333333";
const BRIEF_ID = "44444444-4444-4444-8444-444444444444";

function makeSession(ok = true, overrides = {}) {
  if (!ok) {
    return async () => ({
      actor: { ok: false, reason: "UNAUTHENTICATED" },
    });
  }
  return async () => ({
    actor: {
      ok: true,
      actor: { ...ACTOR, ...overrides },
    },
  });
}

function makeDeps(overrides = {}) {
  return {
    resolveSession: makeSession(true),
    repository: {
      async getNotifications() {
        return {
          ok: true,
          data: {
            unread_count: 1,
            items: [
              {
                application_id: APP_ID,
                brief_id: BRIEF_ID,
                customer_name: "Công ty A",
                industrial_park_name: "KCN Bá Thiện 2",
                province_name: "Vĩnh Phúc",
                post_status: "PUBLISHED",
                submitted_at: "2026-11-28T15:00:00.000000Z",
                read_at: null,
              },
            ],
          },
        };
      },
      async list() {
        return {
          ok: true,
          data: {
            items: [
              {
                application_id: APP_ID,
                brief_id: BRIEF_ID,
                customer_name: "Công ty A",
                industrial_park_name: "KCN Bá Thiện 2",
                province_name: "Vĩnh Phúc",
                post_status: "PUBLISHED",
                applicant_name: null,
                applicant_phone: null,
                submitted_at: "2026-11-28T15:00:00.000000Z",
                read_at: null,
              },
            ],
            pagination: { page: 1, page_size: 20, total_count: 1, total_pages: 1 },
            unread_count: 1,
            post_options: [
              {
                brief_id: BRIEF_ID,
                customer_name: "Công ty A",
                industrial_park_name: "KCN Bá Thiện 2",
                province_name: "Vĩnh Phúc",
                status: "PUBLISHED",
                application_count: 1,
              },
            ],
          },
        };
      },
      async open() {
        return {
          ok: true,
          data: {
            application: {
              application_id: APP_ID,
              brief_id: BRIEF_ID,
              customer_name: "Công ty A",
              industrial_park_name: "KCN Bá Thiện 2",
              province_name: "Vĩnh Phúc",
              post_status: "PUBLISHED",
              applicant_name: "Nguyễn Văn An",
              applicant_phone: "0912345678",
              submitted_at: "2026-11-28T15:00:00.000000Z",
              read_at: "2026-11-28T15:05:00.000000Z",
            },
            unread_count: 0,
          },
        };
      },
      async exportApplications() {
        return {
          ok: true,
          data: {
            status: "ok",
            rows: [
              {
                customer_name: "Công ty A",
                industrial_park_name: "KCN Bá Thiện 2",
                province_name: "Vĩnh Phúc",
                post_status: "PUBLISHED",
                applicant_name: "Nguyễn Văn An",
                applicant_phone: "0912345678",
                submitted_at: "2026-11-28T15:00:00.000000Z",
                read_at: "2026-11-28T15:05:00.000000Z",
              },
              {
                customer_name: "Công ty A",
                industrial_park_name: "KCN Bá Thiện 2",
                province_name: "Vĩnh Phúc",
                post_status: "PUBLISHED",
                applicant_name: null,
                applicant_phone: null,
                submitted_at: "2026-11-28T15:10:00.000000Z",
                read_at: null,
              },
            ],
          },
        };
      },
    },
    ...overrides,
  };
}

function sameOriginPost(url, body = undefined) {
  const headers = new Headers({
    host: "bi.hrpartner.vn",
    origin: "https://bi.hrpartner.vn",
    "x-forwarded-proto": "https",
    "sec-fetch-site": "same-origin",
  });
  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }
  return new Request(url, {
    method: "POST",
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

test("applications endpoints enforce feature gate, authority headers, session, and CSRF", async () => {
  const reqGet = new Request("https://bi.hrpartner.vn/api/recruitment-posts/applications");
  assert.equal(
    (await handleRecruitmentJobApplicationList(reqGet, "false", makeDeps())).status,
    404,
  );
  assert.equal(
    (await handleRecruitmentJobApplicationNotifications(
      new Request("https://bi.hrpartner.vn/api/recruitment-posts/applications/notifications", {
        headers: { "x-app-user-id": ACTOR.app_user_id },
      }),
      "true",
      makeDeps(),
    )).status,
    400,
  );
  assert.equal(
    (await handleRecruitmentJobApplicationList(
      reqGet,
      "true",
      makeDeps({ resolveSession: makeSession(false) }),
    )).status,
    401,
  );
  assert.equal(
    (await handleRecruitmentJobApplicationList(
      reqGet,
      "true",
      makeDeps({ resolveSession: makeSession(true, { enabled: false }) }),
    )).status,
    403,
  );
  assert.equal(
    (await handleRecruitmentJobApplicationOpen(
      new Request(`https://bi.hrpartner.vn/api/recruitment-posts/applications/${APP_ID}/open`, {
        method: "POST",
        headers: {
          host: "bi.hrpartner.vn",
          origin: "https://evil.example",
        },
      }),
      APP_ID,
      "true",
      makeDeps(),
    )).status,
    403,
  );
});

test("partner sessions cannot access internal job application notifications", async () => {
  for (const partner_kind of ["VENDOR", "COLLABORATOR"]) {
    const response = await handleRecruitmentJobApplicationNotifications(
      new Request("https://bi.hrpartner.vn/api/recruitment-posts/applications/notifications"),
      "true",
      makeDeps({
        resolveSession: makeSession(true, { partner_account: { partner_kind } }),
      }),
    );
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { ok: false, code: "ACTOR_NOT_AVAILABLE" });
  }
});

test("notifications, list, and open validate inputs and preserve privacy contracts", async () => {
  const notifRes = await handleRecruitmentJobApplicationNotifications(
    new Request("https://bi.hrpartner.vn/api/recruitment-posts/applications/notifications?limit=5"),
    "true",
    makeDeps(),
  );
  assert.equal(notifRes.status, 200);
  const notifJson = await notifRes.json();
  assert.equal(notifJson.ok, true);
  assert.equal(notifJson.data.unread_count, 1);

  const badNotif = await handleRecruitmentJobApplicationNotifications(
    new Request("https://bi.hrpartner.vn/api/recruitment-posts/applications/notifications?limit=99"),
    "true",
    makeDeps(),
  );
  assert.equal(badNotif.status, 400);

  const badList = await handleRecruitmentJobApplicationList(
    new Request(
      "https://bi.hrpartner.vn/api/recruitment-posts/applications?date_from=2026-11-28&date_to=2026-11-20",
    ),
    "true",
    makeDeps(),
  );
  assert.equal(badList.status, 400);

  const listRes = await handleRecruitmentJobApplicationList(
    new Request(
      `https://bi.hrpartner.vn/api/recruitment-posts/applications?brief_id=${BRIEF_ID}&read_status=UNREAD&page=1&page_size=20`,
    ),
    "true",
    makeDeps(),
  );
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.data.items[0].applicant_name, null);
  assert.equal(listJson.data.items[0].applicant_phone, null);

  const openRes = await handleRecruitmentJobApplicationOpen(
    sameOriginPost(`https://bi.hrpartner.vn/api/recruitment-posts/applications/${APP_ID}/open`),
    APP_ID,
    "true",
    makeDeps(),
  );
  assert.equal(openRes.status, 200);
  const openJson = await openRes.json();
  assert.equal(openJson.data.application.applicant_phone, "0912345678");
  assert.equal(openJson.data.unread_count, 0);

  const crossOpenRes = await handleRecruitmentJobApplicationOpen(
    sameOriginPost(`https://bi.hrpartner.vn/api/recruitment-posts/applications/${APP_ID}/open`),
    APP_ID,
    "true",
    makeDeps({
      repository: {
        ...makeDeps().repository,
        async open() {
          return { ok: false, code: "APPLICATION_NOT_FOUND" };
        },
      },
    }),
  );
  assert.equal(crossOpenRes.status, 404);
});

test("export endpoint enforces filters, 10k row limit, and returns safe XLSX attachment", async () => {
  const badAuthBody = await handleRecruitmentJobApplicationExport(
    sameOriginPost("https://bi.hrpartner.vn/api/recruitment-posts/applications/export", {
      app_user_id: ACTOR.app_user_id,
    }),
    "true",
    makeDeps(),
  );
  assert.equal(badAuthBody.status, 400);

  const tooManyRes = await handleRecruitmentJobApplicationExport(
    sameOriginPost("https://bi.hrpartner.vn/api/recruitment-posts/applications/export", {
      read_status: "ALL",
    }),
    "true",
    makeDeps({
      repository: {
        ...makeDeps().repository,
        async exportApplications() {
          return { ok: true, data: { status: "too_many_rows", limit: 10000 } };
        },
      },
    }),
  );
  assert.equal(tooManyRes.status, 422);
  const tooManyJson = await tooManyRes.json();
  assert.equal(tooManyJson.code, "APPLICATION_EXPORT_ROW_LIMIT_EXCEEDED");
  assert.equal(tooManyJson.limit, 10000);

  const okRes = await handleRecruitmentJobApplicationExport(
    sameOriginPost("https://bi.hrpartner.vn/api/recruitment-posts/applications/export", {
      brief_id: BRIEF_ID,
      date_from: "2026-11-01",
      date_to: "2026-11-28",
      read_status: "ALL",
    }),
    "true",
    makeDeps(),
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "private, no-store");
  assert.equal(okRes.headers.get("x-content-type-options"), "nosniff");
  assert.match(
    okRes.headers.get("content-disposition") ?? "",
    /^attachment; filename="don-ung-tuyen-\d{4}-\d{2}-\d{2}\.xlsx"$/,
  );

  const excel = (await import("exceljs")).default;
  const wb = new excel.Workbook();
  await wb.xlsx.load(Buffer.from(await okRes.arrayBuffer()));
  const sheet = wb.getWorksheet("Đơn ứng tuyển");
  assert.equal(sheet.getRow(2).getCell(2).value, "Nguyễn Văn An");
  assert.equal(sheet.getRow(2).getCell(3).value, "0912345678");
  assert.equal(sheet.getRow(2).getCell(5).value, "Đã đọc");
  assert.ok(sheet.getRow(3).getCell(2).value === "" || sheet.getRow(3).getCell(2).value === null);
  assert.ok(sheet.getRow(3).getCell(3).value === "" || sheet.getRow(3).getCell(3).value === null);
  assert.equal(sheet.getRow(3).getCell(5).value, "Chưa đọc");
});

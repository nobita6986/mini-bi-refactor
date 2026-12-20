import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  WORKDAY_TEMPLATE_COLUMNS,
  WORKDAY_TEMPLATE_FILENAME,
  WORKDAY_TEMPLATE_GUIDE_SHEET_NAME,
  WORKDAY_TEMPLATE_SHEET_NAME,
  normalizePayrollAliasKey,
} from "./contract.ts";
import { matchPayrollRowsTier1 } from "./matcher-tier1.ts";
import { parseWorkdayPayrollWorkbook } from "./parser.ts";
import {
  buildWorkdayTemplateDownloadHeaders,
  buildWorkdayPayrollTemplateXlsx,
} from "./template-xlsx.ts";

async function buildSyntheticXlsx(buildFn) {
  const excel = (await import("exceljs")).default;
  const wb = new excel.Workbook();
  buildFn(wb);
  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf);
}

const CANONICAL_HEADERS = WORKDAY_TEMPLATE_COLUMNS.map((c) => c.header);

const COMPANY_ALIASES = [
  { normalized_alias: "glitter", raw_alias: "Glitter", project_id: "PRJ-GLITTER" },
  { normalized_alias: "wesum tv", raw_alias: "WESUM TV", project_id: "PRJ-WESUM" },
  { normalized_alias: "shin shung bh", raw_alias: "Shin shung-BH", project_id: "PRJ-SHINSHUNG" },
  { normalized_alias: "jfs", raw_alias: "JFS", project_id: "PRJ-JFS" },
  { normalized_alias: "pwn", raw_alias: "PWN", project_id: "PRJ-PWN" },
  { normalized_alias: "sunway gia cong", raw_alias: "Sunway gia công", project_id: "PRJ-SUNWAY" },
];

const RECRUITER_ALIASES = [
  {
    normalized_alias: "hai hr1",
    raw_alias: "Hải HR1",
    app_user_id: "user-hai-1",
    recruiter_id: "rec-hai-1",
  },
  {
    normalized_alias: "hr ha",
    raw_alias: "HR-HÀ",
    app_user_id: "user-ha-2",
    recruiter_id: "rec-ha-2",
  },
  {
    normalized_alias: "maynt td",
    raw_alias: "maynt.td",
    app_user_id: "user-may-3",
    recruiter_id: "rec-may-3",
  },
];

test("template-xlsx generates exact 13 A:M columns (zero CCCD), guidance row/sheet, and neutralizes formula triggers", async () => {
  const bytes = await buildWorkdayPayrollTemplateXlsx({
    period_code: "2026-10",
    companies: ["=GlitterEvil", "WESUM TV"],
    recruiters: ["+Hải HR1"],
  });
  const headers = buildWorkdayTemplateDownloadHeaders(bytes.byteLength);
  assert.match(headers["Content-Disposition"], new RegExp(WORKDAY_TEMPLATE_FILENAME));
  assert.equal(headers["X-Content-Type-Options"], "nosniff");

  const excel = (await import("exceljs")).default;
  const wb = new excel.Workbook();
  await wb.xlsx.load(Buffer.from(bytes));

  const mainSheet = wb.getWorksheet(WORKDAY_TEMPLATE_SHEET_NAME);
  const guideSheet = wb.getWorksheet(WORKDAY_TEMPLATE_GUIDE_SHEET_NAME);
  assert.ok(mainSheet);
  assert.ok(guideSheet);

  const row1 = Array.from({ length: 13 }, (_, idx) => mainSheet.getRow(1).getCell(idx + 1).value);
  assert.deepEqual(row1, CANONICAL_HEADERS);
  assert.equal(mainSheet.getRow(1).getCell(14).value, null);
  assert.equal(
    row1.some((h) => String(h).toLowerCase().includes("cccd")),
    false,
    "Template must have zero CCCD column",
  );
  assert.equal(mainSheet.getRow(2).getCell(1).value, "HD");

  const guideText = guideSheet.getSheetValues().flat().join(" | ");
  assert.ok(guideText.includes("'=GlitterEvil"));
  assert.ok(guideText.includes("'+Hải HR1"));
});

test("parser rejects empty/corrupt workbooks (FILE-02) and flipped/missing/CCCD columns (FILE-03)", async () => {
  const emptyRes = await parseWorkdayPayrollWorkbook(new Uint8Array(0));
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.scenario_code, "FILE-02");

  const flippedBytes = await buildSyntheticXlsx((wb) => {
    const ws = wb.addWorksheet("Sheet1");
    const flipped = [...CANONICAL_HEADERS];
    [flipped[1], flipped[2]] = [flipped[2], flipped[1]];
    ws.addRow(flipped);
    ws.addRow([1, "Nguyễn Văn A", "Glitter", "01/10/2026", "ON", 0, 20, 0, 0, 20, 160, "HR", ""]);
  });
  const flippedRes = await parseWorkdayPayrollWorkbook(flippedBytes);
  assert.equal(flippedRes.ok, false);
  assert.equal(flippedRes.scenario_code, "FILE-03");

  const withCccdColBytes = await buildSyntheticXlsx((wb) => {
    const ws = wb.addWorksheet("Sheet1");
    ws.addRow([
      "STT",
      "Công ty",
      "CCCD",
      "HỌ TÊN CÔNG NHÂN",
      "NGÀY VÀO",
      "NGÀY NGHỈ",
      "CÔNG tháng trước",
      "CÔNG HC",
      "CÔNG CN",
      "Công lễ",
      "TỔNG CÔNG",
      "Tổng số giờ (thực tế)",
      "NHÂN VIÊN",
    ]);
  });
  const cccdColRes = await parseWorkdayPayrollWorkbook(withCccdColBytes);
  assert.equal(cccdColRes.ok, false);
  assert.equal(cccdColRes.scenario_code, "FILE-03");
});

test("parser cleans dirty names, hashes 12-digit CCCD silently, normalizes 7 date styles, checks PA 1A / FILE-05..08, and preserves duplicate rows", async () => {
  const fakeCccd = "036099001234";
  const expectedCccdHash = createHash("sha256").update(fakeCccd).digest("hex");
  const nfdName = "Nguyễn Văn An".normalize("NFD");

  const bytes = await buildSyntheticXlsx((wb) => {
    const ws = wb.addWorksheet(WORKDAY_TEMPLATE_SHEET_NAME);
    ws.addRow(CANONICAL_HEADERS);
    // Untouched guide row should be skipped cleanly
    ws.addRow(["HD", "VD: Glitter", "VD: Mẫu", "01/10/2026", "ON", 0, 24, 2, 0, 26, 208, "Hải HR1", ""]);

    // Row 1: NFD, leading worker code, Hanzi, supervisor after \n, embedded 12-digit CCCD, Date obj & "ON"
    ws.addRow([
      1,
      "WESUM TV",
      `18689 ${nfdName} 越南 (${fakeCccd})\nTổ trưởng: Trần B`,
      new Date(Date.UTC(2026, 9, 1)),
      "ON",
      0,
      22,
      2,
      0,
      24,
      192,
      "Hải HR1",
      "x1",
    ]);

    // Row 2: PA 1A formula multiplier =217*3 (>450h) + Excel serial 0 (1899-12-30) on leave_date
    ws.addRow([
      2,
      "Sunway gia công",
      "Lê Thị Bình - 2",
      46296, // 2026-10-01
      "30/12/1899",
      0,
      26,
      0,
      0,
      26,
      { formula: "217*3", result: 651 },
      "HR",
      "x3 nội bộ",
    ]);

    // Row 3: Note says x3, K is plain 217 (must NEVER multiply K), ambiguous DMY date 05/10/2026, short year 25/10/26
    ws.addRow([
      3,
      "Sunway gia công",
      "Phạm Văn Cường B",
      "05/10/2026",
      "25/10/26",
      0,
      20,
      1,
      0,
      21,
      217,
      "MKT",
      "x3",
    ]);

    // Row 4: Formula error #REF! + sum mismatch G+H+I != J (FILE-06) + invalid date 31/02/2026
    ws.addRow([
      4,
      "Glitter",
      "Hoàng Thị Dung",
      "31/02/2026",
      "2026-10-20",
      0,
      10,
      2,
      1,
      20,
      { formula: "A1/0", result: { error: "#REF!" } },
      "maynt.td",
      "",
    ]);

    // Row 5: 0 workdays & > 0 hours + ISO / dot dates + unmapped company & recruiter
    ws.addRow([
      5,
      "CongTyMoi-XYZ",
      "Đặng Văn Em",
      "01.10.2026",
      0,
      0,
      0,
      0,
      0,
      0,
      16,
      "NV-Moi-99",
      "",
    ]);

    // Rows 6 & 7: Duplicate rows for same worker in JFS (2 waves) & PWN (T9 + T10)
    ws.addRow([6, "JFS", "Vũ Thị F", "01-10-2026", "10-10-2026", 0, 8, 0, 0, 8, 64, "HR-HÀ", "Đợt 1"]);
    ws.addRow([7, "JFS", "Vũ Thị F", "15/10/2026", "ON", 0, 12, 1, 0, 13, 104, "HR-HÀ", "Đợt 2"]);
    ws.addRow([8, "PWN", "Ngô Văn G", "25/09/2026", "30/09/2026", 5, 5, 0, 0, 5, 40, "CTV", "T9.2026"]);
    ws.addRow([9, "PWN", "Ngô Văn G", "01/10/2026", "ON", 0, 22, 0, 0, 22, 176, "CTV", "T10.2026"]);

    // Trailing blank rows (FILE-07)
    ws.addRow([]);
    ws.addRow([null, "", null]);
  });

  const parsed = await parseWorkdayPayrollWorkbook(bytes, {
    companyAliases: COMPANY_ALIASES,
    recruiterAliases: RECRUITER_ALIASES,
  });

  assert.equal(parsed.ok, true);
  assert.equal(parsed.template_guide_rows_skipped, 1);
  assert.equal(parsed.total_data_rows, 9);
  assert.equal(parsed.trailing_blank_rows_stripped, 2);
  assert.ok(parsed.file_audit_flags.includes("FILE-04"));
  assert.ok(parsed.file_audit_flags.includes("FILE-05"));
  assert.ok(parsed.file_audit_flags.includes("FILE-06"));
  assert.ok(parsed.file_audit_flags.includes("FILE-07"));
  assert.ok(parsed.file_audit_flags.includes("FILE-08"));

  // Ensure raw 12-digit CCCD is NEVER exposed anywhere in parsed JSON
  assert.equal(JSON.stringify(parsed).includes(fakeCccd), false);

  const r1 = parsed.rows[0];
  assert.equal(r1.project_id, "PRJ-WESUM");
  assert.equal(r1.factory_worker_code_raw, "18689");
  assert.equal(r1.worker_name_clean, "Nguyễn Văn An");
  assert.equal(r1.worker_name_norm, normalizePayrollAliasKey("Nguyễn Văn An"));
  assert.equal(r1.team_leader_raw, "Tổ trưởng: Trần B");
  assert.equal(r1.has_embedded_cccd, true);
  assert.equal(r1.extracted_cccd_hash, expectedCccdHash);
  assert.equal(r1.join_date, "2026-10-01");
  assert.equal(r1.leave_date, null);
  assert.equal(r1.is_currently_working, true);
  assert.equal(r1.resolved_recruiter_user_id, "user-hai-1");

  const r2 = parsed.rows[1];
  assert.equal(r2.duplicate_marker, "2");
  assert.equal(r2.worker_name_clean, "Lê Thị Bình - 2");
  assert.equal(r2.join_date, "2026-10-01");
  assert.equal(r2.leave_date, null);
  assert.equal(r2.is_currently_working, true);
  assert.equal(r2.total_hours, 651);
  assert.ok(r2.parse_issues.some((i) => i.code === "HOURS_FORMULA_MULTIPLIER"));
  assert.ok(r2.parse_issues.some((i) => i.code === "HOURS_ANOMALY_OVER_450"));
  assert.equal(r2.recruiter_pool_code, "SYSTEM_POOL");

  const r3 = parsed.rows[2];
  assert.equal(r3.total_hours, 217, "Must NEVER multiply K by note x3");
  assert.equal(r3.duplicate_marker, "B");
  assert.equal(r3.join_date, "2026-10-05");
  assert.equal(r3.leave_date, "2026-10-25");
  assert.ok(r3.parse_issues.some((i) => i.code === "DATE_FORMAT_AMBIGUOUS"));

  const r4 = parsed.rows[3];
  assert.equal(r4.join_date, null);
  assert.equal(r4.leave_date, "2026-10-20");
  assert.equal(r4.total_hours, null, "Formula error must never coerce to 0");
  assert.ok(r4.parse_issues.some((i) => i.code === "DATE_INVALID"));
  assert.ok(r4.parse_issues.some((i) => i.code === "WORKDAY_SUM_MISMATCH"));
  assert.ok(r4.parse_issues.some((i) => i.code === "FORMULA_ERROR_CELL"));

  const r5 = parsed.rows[4];
  assert.equal(r5.join_date, "2026-10-01");
  assert.equal(r5.leave_date, null);
  assert.equal(r5.is_currently_working, true);
  assert.ok(r5.parse_issues.some((i) => i.code === "ZERO_WORKDAY_NONZERO_HOURS"));

  // Unmapped companies & recruiters tracked for preview click-mapping (HR/MKT/CTV excluded)
  assert.equal(parsed.unmapped_companies.length, 1);
  assert.equal(parsed.unmapped_companies[0].normalized_alias, "congtymoi xyz");
  assert.equal(parsed.unmapped_recruiters.length, 1);
  assert.equal(parsed.unmapped_recruiters[0].normalized_alias, "nv moi 99");

  // Duplicate rows preserved by row_index for JFS & PWN
  assert.equal(parsed.rows[5].row_index, 6);
  assert.equal(parsed.rows[6].row_index, 7);
  assert.ok(parsed.rows[5].parse_issues.some((i) => i.code === "DUPLICATE_NAME_IN_PROJECT_BATCH"));
  assert.ok(parsed.rows[6].parse_issues.some((i) => i.code === "DUPLICATE_NAME_IN_PROJECT_BATCH"));
  assert.ok(parsed.rows[7].parse_issues.some((i) => i.code === "DUPLICATE_NAME_IN_PROJECT_BATCH"));
  assert.ok(parsed.rows[8].parse_issues.some((i) => i.code === "DUPLICATE_NAME_IN_PROJECT_BATCH"));
});

test("matcher-tier1 disambiguates identical names via recruiter, matches TEMPORARY_LOAN, blocks ID-03 CCCD mismatch, and runs < 1s on 1000 rows", async () => {
  const cccdHash = createHash("sha256").update("036095009999").digest("hex");

  const bytes = await buildSyntheticXlsx((wb) => {
    const ws = wb.addWorksheet(WORKDAY_TEMPLATE_SHEET_NAME);
    ws.addRow(CANONICAL_HEADERS);
    // 1. Two identical names in PRJ-GLITTER disambiguated by recruiter
    ws.addRow([1, "Glitter", "Trần Thị Lan", "01/10/2026", "ON", 0, 24, 0, 0, 24, 192, "Hải HR1", ""]);
    // 2. Identical name with generic SYSTEM_POOL -> AMBIGUOUS
    ws.addRow([2, "Glitter", "Trần Thị Lan", "01/10/2026", "ON", 0, 22, 0, 0, 22, 176, "HR", ""]);
    // 3. TEMPORARY_LOAN worker appearing in borrowed project PRJ-JFS
    ws.addRow([3, "JFS", "Lê Văn Hùng", "05/10/2026", "ON", 0, 20, 0, 0, 20, 160, "maynt.td", ""]);
    // 4. ID-03: embedded CCCD hash belongs to another worker -> must NOT auto-match
    ws.addRow([4, "WESUM TV", "Người Khác Tên 036095009999", "01/10/2026", "ON", 0, 18, 0, 0, 18, 144, "HR", ""]);
  });

  const parsed = await parseWorkdayPayrollWorkbook(bytes, {
    companyAliases: COMPANY_ALIASES,
    recruiterAliases: RECRUITER_ALIASES,
  });
  assert.equal(parsed.ok, true);

  const candidates = [
    {
      worker_id: "w-lan-1",
      worker_code: "NLD-001",
      full_name: "Trần Thị Lan",
      masked_cccd: "***1111",
      episodes: [
        {
          episode_id: "ep-1",
          project_id: "PRJ-GLITTER",
          join_date: "2026-10-01",
          leave_date: null,
          recruiter_user_id: "user-hai-1",
        },
      ],
      attendance_dates: ["2026-10-01", "2026-10-02"],
    },
    {
      worker_id: "w-lan-2",
      worker_code: "NLD-002",
      full_name: "Trần Thị Lan",
      masked_cccd: "***2222",
      episodes: [
        {
          episode_id: "ep-2",
          project_id: "PRJ-GLITTER",
          join_date: "2026-10-01",
          leave_date: null,
          recruiter_user_id: "user-ha-2",
        },
      ],
      attendance_dates: ["2026-10-01", "2026-10-03"],
    },
    {
      worker_id: "w-hung-loan",
      worker_code: "NLD-003",
      full_name: "Lê Văn Hùng",
      episodes: [
        {
          episode_id: "ep-loan",
          project_id: "PRJ-GLITTER",
          home_project_id: "PRJ-GLITTER",
          loan_to_project_id: "PRJ-JFS",
          episode_type: "TEMPORARY_LOAN",
          join_date: "2026-10-06",
          leave_date: null,
          recruiter_user_id: "user-may-3",
        },
      ],
      checkin_dates_by_project: { "PRJ-JFS": ["2026-10-06"] },
    },
    {
      worker_id: "w-cccd-owner",
      worker_code: "NLD-004",
      full_name: "Phạm Minh Tuấn",
      national_id_hash: cccdHash,
      masked_cccd: "***9999",
      episodes: [
        {
          episode_id: "ep-4",
          project_id: "PRJ-WESUM",
          join_date: "2026-10-01",
          leave_date: null,
        },
      ],
    },
  ];

  const results = matchPayrollRowsTier1(parsed.rows, candidates);
  assert.equal(results.length, 4);

  assert.equal(results[0].match_tier, "AUTO_DETERMINISTIC");
  assert.equal(results[0].resolved_worker_id, "w-lan-1");
  assert.ok(results[0].candidates[0].signals.includes("RECRUITER_MATCH"));

  assert.equal(results[1].match_tier, "AMBIGUOUS");
  assert.equal(results[1].resolved_worker_id, null);
  assert.equal(results[1].candidates.length, 2);

  assert.equal(results[2].match_tier, "AUTO_DETERMINISTIC");
  assert.equal(results[2].resolved_worker_id, "w-hung-loan");
  assert.equal(results[2].matched_via_temporary_loan, true);

  assert.equal(results[3].match_tier, "AMBIGUOUS");
  assert.equal(results[3].resolved_worker_id, null);
  assert.equal(results[3].has_cccd_name_mismatch, true);

  // Latency check: 1,000 rows against 1,000 candidates must complete well under 1s
  const bigRows = Array.from({ length: 1000 }, (_, i) => ({
    ...parsed.rows[0],
    row_index: i + 1,
    project_id: `PRJ-${i % 10}`,
    worker_name_norm: `cong nhan ${i % 100}`,
  }));
  const bigCandidates = Array.from({ length: 1000 }, (_, i) => ({
    worker_id: `w-${i}`,
    worker_code: `NLD-${i}`,
    full_name: `Công Nhân ${i % 100}`,
    episodes: [
      {
        episode_id: `ep-${i}`,
        project_id: `PRJ-${i % 10}`,
        join_date: "2026-10-01",
        leave_date: null,
      },
    ],
  }));
  const t0 = performance.now();
  const bigRes = matchPayrollRowsTier1(bigRows, bigCandidates);
  const elapsedMs = performance.now() - t0;
  assert.equal(bigRes.length, 1000);
  assert.ok(elapsedMs < 1000, `Tier-1 matching took ${elapsedMs.toFixed(1)}ms (must be < 1000ms)`);
});

test("matcher-tier1 matches borrowed CCCD episodes via BORROWED_ID_MATCH without CCCD_NAME_MISMATCH or cross-project collision", async () => {
  const holderACccd = "036095001111";
  const holderACccdHash = createHash("sha256").update(holderACccd).digest("hex");

  const bytes = await buildSyntheticXlsx((wb) => {
    const ws = wb.addWorksheet(WORKDAY_TEMPLATE_SHEET_NAME);
    ws.addRow(CANONICAL_HEADERS);
    // 1. Factory row in PRJ-GLITTER carries Holder A's name + Holder A's embedded 12-digit CCCD
    ws.addRow([
      1,
      "Glitter",
      `Nguyễn Văn A (${holderACccd})`,
      "01/10/2026",
      "ON",
      0,
      24,
      0,
      0,
      24,
      192,
      "Hải HR1",
      "",
    ]);
    // 2. Factory row in PRJ-GLITTER carries Holder A's exact name WITHOUT CCCD (standard 13-col Excel)
    ws.addRow([2, "Glitter", "Nguyễn Văn A", "01/10/2026", "ON", 0, 22, 0, 0, 22, 176, "Hải HR1", ""]);
    // 3. Factory row in PRJ-WESUM carries Holder A's name + CCCD (Holder A's own real project)
    ws.addRow([
      3,
      "WESUM TV",
      `Nguyễn Văn A (${holderACccd})`,
      "01/10/2026",
      "ON",
      0,
      20,
      0,
      0,
      20,
      160,
      "HR-HÀ",
      "",
    ]);
    // 4. Factory row in PRJ-GLITTER carries unrelated name + Holder A's CCCD -> must still block ID-03
    ws.addRow([
      4,
      "Glitter",
      `Người Lạ Không Liên Quan (${holderACccd})`,
      "01/10/2026",
      "ON",
      0,
      18,
      0,
      0,
      18,
      144,
      "HR",
      "",
    ]);
  });

  const parsed = await parseWorkdayPayrollWorkbook(bytes, {
    companyAliases: COMPANY_ALIASES,
    recruiterAliases: RECRUITER_ALIASES,
  });
  assert.equal(parsed.ok, true);

  const candidates = [
    {
      // Worker B works at PRJ-GLITTER borrowing Holder A's CCCD
      worker_id: "w-worker-b",
      worker_code: "NLD-B01",
      full_name: "Trần Thị B",
      national_id_hash: null,
      masked_cccd: null,
      episodes: [
        {
          episode_id: "ep-b-glitter",
          project_id: "PRJ-GLITTER",
          join_date: "2026-10-01",
          leave_date: null,
          recruiter_user_id: "user-hai-1",
          is_borrowed_id: true,
          borrowed_holder_full_name: "Nguyễn Văn A",
          borrowed_holder_cccd_hash: holderACccdHash,
          borrowed_holder_cccd_masked: "***1111",
        },
      ],
      attendance_dates: ["2026-10-01", "2026-10-02"],
    },
    {
      // Holder A works independently at PRJ-WESUM using their own CCCD
      worker_id: "w-holder-a",
      worker_code: "NLD-A01",
      full_name: "Nguyễn Văn A",
      national_id_hash: holderACccdHash,
      masked_cccd: "***1111",
      episodes: [
        {
          episode_id: "ep-a-wesum",
          project_id: "PRJ-WESUM",
          join_date: "2026-10-01",
          leave_date: null,
          recruiter_user_id: "user-ha-2",
          is_borrowed_id: false,
        },
      ],
      attendance_dates: ["2026-10-01"],
    },
  ];

  const results = matchPayrollRowsTier1(parsed.rows, candidates);
  assert.equal(results.length, 4);

  // Row 1: Holder A name + CCCD hash in PRJ-GLITTER -> matches Worker B cleanly via BORROWED_ID_MATCH
  assert.equal(results[0].match_tier, "AUTO_DETERMINISTIC");
  assert.equal(results[0].resolved_worker_id, "w-worker-b");
  assert.equal(results[0].has_cccd_name_mismatch, false);
  assert.equal(results[0].matched_via_borrowed_id, true);
  assert.ok(results[0].candidates[0].signals.includes("BORROWED_ID_MATCH"));
  assert.ok(results[0].candidates[0].signals.includes("CCCD_HASH_MATCH"));
  assert.equal(results[0].candidates[0].signals.includes("CCCD_NAME_MISMATCH"), false);
  assert.equal(results[0].candidates[0].is_borrowed_id, true);
  assert.equal(results[0].candidates[0].borrowed_holder_full_name, "Nguyễn Văn A");
  assert.equal(results[0].candidates[0].borrowed_holder_cccd_masked, "***1111");
  assert.equal(JSON.stringify(results[0]).includes(holderACccd), false);
  assert.equal(JSON.stringify(results[0]).includes(holderACccdHash), false);

  // Row 2: Holder A name without CCCD in PRJ-GLITTER -> matches Worker B cleanly via BORROWED_ID_MATCH
  assert.equal(results[1].match_tier, "AUTO_DETERMINISTIC");
  assert.equal(results[1].resolved_worker_id, "w-worker-b");
  assert.equal(results[1].has_cccd_name_mismatch, false);
  assert.equal(results[1].matched_via_borrowed_id, true);
  assert.ok(results[1].candidates[0].signals.includes("BORROWED_ID_MATCH"));
  assert.ok(results[1].candidates[0].signals.includes("NAME_EXACT"));

  // Row 3: Holder A in PRJ-WESUM -> matches Holder A's own episode with ZERO cross-project collision
  assert.equal(results[2].match_tier, "AUTO_DETERMINISTIC");
  assert.equal(results[2].resolved_worker_id, "w-holder-a");
  assert.equal(results[2].has_cccd_name_mismatch, false);
  assert.equal(results[2].matched_via_borrowed_id, false);
  assert.equal(results[2].candidates[0].signals.includes("BORROWED_ID_MATCH"), false);

  // Row 4: Unrelated name + Holder A's CCCD in PRJ-GLITTER -> still flags CCCD_NAME_MISMATCH (AMBIGUOUS)
  assert.equal(results[3].match_tier, "AMBIGUOUS");
  assert.equal(results[3].resolved_worker_id, null);
  assert.equal(results[3].has_cccd_name_mismatch, true);
  assert.ok(results[3].candidates[0].signals.includes("CCCD_NAME_MISMATCH"));
});

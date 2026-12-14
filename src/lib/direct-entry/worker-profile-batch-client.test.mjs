import assert from "node:assert/strict";
import test from "node:test";

import {
  clearIntentKey,
  EMPTY_INTENT_KEY,
  resolveIntentKey,
} from "./submission-lifecycle.ts";
import { buildWorkerExportXlsx } from "./worker-export-xlsx.ts";
import { createWorkerProfileTemplate } from "./worker-profile-xlsx.ts";
import {
  applyServerBatchOverlay,
  batchPreviewInputKey,
  canCommitWorkerBatch,
  createWorkerBatchImportTemplate,
  evaluateWorkerBatchRows,
  parseWorkerBatchPasteText,
  parseWorkerBatchXlsxBuffer,
  postWorkerBatchCommit,
  postWorkerBatchPreview,
  shouldAutoRunBatchPreview,
  WORKER_BATCH_COMMIT_ENDPOINT,
  WORKER_BATCH_PREVIEW_ENDPOINT,
  WORKER_BATCH_TEMPLATE_CONTRACT,
  workerBatchErrorMessage,
  workerBatchIntentDigest,
} from "./worker-profile-batch-client.ts";

const RECRUITER_HRP_ID = "11111111-1111-4111-8111-111111111111";
const RECRUITER_VENDOR_ID = "22222222-2222-4222-8222-222222222222";
const TEAM_ID = "33333333-3333-4333-8333-333333333333";
const WORKER_ID_1 = "44444444-4444-4444-8444-444444444441";
const WORKER_ID_2 = "44444444-4444-4444-8444-444444444442";
const ENTRY_ID_1 = "55555555-5555-4555-8555-555555555551";
const ENTRY_ID_2 = "55555555-5555-4555-8555-555555555552";
const SUBMISSION_ID = "66666666-6666-4666-8666-666666666666";

const CATALOG = {
  effective_date: "2026-12-06",
  projects: [
    { project_id: "proj_alpha", display_name: "Dự án Alpha" },
    { project_id: "proj_beta", display_name: "Dự án Beta" },
  ],
  recruiters: [
    {
      recruiter_id: RECRUITER_HRP_ID,
      display_name: "Nguyễn Tuyển",
      personnel_code: "tuyen.hrp",
      provider_type: "hrp",
      vendor_id: null,
      team_id: TEAM_ID,
      team_display_name: "Team Bắc",
      label: "Nguyễn Tuyển · tuyen.hrp · Team Bắc",
    },
    {
      recruiter_id: RECRUITER_VENDOR_ID,
      display_name: "Vendor Sao Mai",
      personnel_code: null,
      provider_type: "vendor",
      vendor_id: "vend_saomai",
      team_id: null,
      team_display_name: null,
      label: "Vendor Sao Mai",
    },
  ],
  banks: [],
  labor_types: [
    { labor_type_key: "TEMPORARY", display_name: "Thời vụ", sort_order: 1 },
    { labor_type_key: "PERMANENT", display_name: "Chính thức", sort_order: 2 },
  ],
  collaborators: [
    { collaborator_id: "CTV001", display_name: "Lê CTV", active: true },
    { collaborator_id: "CTV_OFF", display_name: "CTV Ngừng", active: false },
  ],
};

const catalogFor = (date) => (date === "2026-12-06" ? CATALOG : undefined);

test("parseWorkerBatchPasteText parses separate Mã NLĐ & Mã đợt / Mã đợt cũ / Mã nhân viên, preserves leading-zero CCCD, and handles legacy headers", () => {
  const tsv = [
    "Mã NLĐ\tMã đợt\tCMT/CCCD\tHọ và tên\tDự án\tNgày bắt đầu làm việc\tNgười tuyển / Vendor\tLoại hình LĐ\tGiới tính\tNgày sinh\tCTV\tHRP/Vendor",
    "NLD-0000001\thrp-2026-300001\t001234567890\tNguyễn Văn An\tDự án Alpha\t06/12/2026\tNguyễn Tuyển\tThời vụ\tNam\t15/08/1995\tLê CTV\tCTV",
  ].join("\n");

  const parsed = parseWorkerBatchPasteText(tsv);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.unknownHeaders, []);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].sourceWorkerCode, "NLD-0000001");
  assert.equal(parsed.rows[0].sourceEmployeeCode, "hrp-2026-300001");
  assert.equal(parsed.rows[0].nationalId, "001234567890");
  assert.equal(parsed.rows[0].firstWorkDate, "2026-12-06");

  // Previous template ("Mã NLĐ" + "Mã đợt cũ")
  const prevTsv = [
    "Mã NLĐ\tMã đợt cũ\tCMT/CCCD\tHọ và tên\tDự án\tNgày bắt đầu làm việc\tNgười tuyển / Vendor\tLoại hình LĐ",
    "NLD-0000002\thrp-2026-300002\t001234567891\tLê Thị Bình\tDự án Alpha\t06/12/2026\tNguyễn Tuyển\tThời vụ",
  ].join("\n");
  const prevParsed = parseWorkerBatchPasteText(prevTsv);
  assert.equal(prevParsed.ok, true);
  assert.deepEqual(prevParsed.unknownHeaders, []);
  assert.equal(prevParsed.rows[0].sourceWorkerCode, "NLD-0000002");
  assert.equal(prevParsed.rows[0].sourceEmployeeCode, "hrp-2026-300002");

  // Export header pair ("Mã NLĐ" + "Mã nhân viên")
  const exportHeaderTsv = [
    "Mã NLĐ\tMã nhân viên\tCMT/CCCD\tHọ và tên\tDự án\tNgày bắt đầu làm việc\tNgười tuyển / Vendor\tLoại hình LĐ",
    "NLD-0000003\thrp-2026-300003\t001234567892\tPhạm Văn Cường\tDự án Alpha\t06/12/2026\tNguyễn Tuyển\tThời vụ",
  ].join("\n");
  const exportHeaderParsed = parseWorkerBatchPasteText(exportHeaderTsv);
  assert.equal(exportHeaderParsed.ok, true);
  assert.deepEqual(exportHeaderParsed.unknownHeaders, []);
  assert.equal(exportHeaderParsed.rows[0].sourceWorkerCode, "NLD-0000003");
  assert.equal(exportHeaderParsed.rows[0].sourceEmployeeCode, "hrp-2026-300003");

  // Legacy sheet putting hrp-YYYY-NNNNNN under "Mã NLĐ" maps cleanly to sourceEmployeeCode
  const legacyTsv = [
    "Mã NLĐ\tCMT/CCCD\tHọ và tên\tDự án\tNgày bắt đầu làm việc\tNgười tuyển\tLoại hình LĐ",
    "hrp-2026-300099\t001099000123\tTrần Thị Bình\tproj_beta\t2026-12-06\tVendor Sao Mai\tChính thức",
  ].join("\n");
  const legacyParsed = parseWorkerBatchPasteText(legacyTsv);
  assert.equal(legacyParsed.ok, true);
  assert.equal(legacyParsed.rows[0].sourceWorkerCode, "");
  assert.equal(legacyParsed.rows[0].sourceEmployeeCode, "hrp-2026-300099");
  assert.equal(legacyParsed.rows[0].nationalId, "001099000123");

  // Rejects empty, header-only, and >100 rows
  assert.equal(parseWorkerBatchPasteText("   ").ok, false);
  assert.equal(parseWorkerBatchPasteText("CMT/CCCD\tHọ và tên").code, "PARSE_NO_DATA_ROWS");
  const tooManyLines = [
    "CMT/CCCD\tHọ và tên\tDự án\tNgày bắt đầu làm việc",
    ...Array.from({ length: 101 }, (_, i) => `001234567${String(i).padStart(3, "0")}\tNLĐ ${i}\tproj_alpha\t2026-12-06`),
  ].join("\n");
  const overLimit = parseWorkerBatchPasteText(tooManyLines);
  assert.equal(overLimit.ok, false);
  assert.equal(overLimit.code, "PARSE_ROW_LIMIT_EXCEEDED");
});

test("export -> re-import .xlsx roundtrip preserves Mã NLĐ, Mã nhân viên, leading-zero CCCD, and resolves cleanly", async () => {
  const exportedBytes = await buildWorkerExportXlsx([
    {
      worker_code: "NLD-0000042",
      employee_code: "hrp-2026-300042",
      display_name: "Phạm Minh Châu",
      date_of_birth: "14/10/1992",
      national_id: "001234567890",
      national_id_issued_at: "01/05/2021",
      phone: "0901234567",
      address: "123 Phố Huế, Hà Nội",
      project_display: "Dự án Alpha",
      first_work_date: "2026-12-06",
      labor_type_display: "Thời vụ",
      recruiter_display: "Nguyễn Tuyển",
      provider_type: "CTV",
      collaborator_display_name: "Lê CTV",
      worker_login_account_status: "Đã có tài khoản",
      employment_status: "ON",
      leave_date: null,
      leave_reason: null,
      account_number: "000123456789",
      bank_name: "Vietcombank",
      account_holder_name: "PHAM MINH CHAU",
      payment_note: null,
      general_note: "Tái nhập từ file xuất",
      gender: "FEMALE",
    },
  ]);

  const parsed = await parseWorkerBatchXlsxBuffer(exportedBytes, "danh-sach-nguoi-lao-dong-2026-12-06.xlsx");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.sourceKind, "xlsx");
  assert.deepEqual(parsed.unknownHeaders, []);
  assert.equal(parsed.rows.length, 1);

  const row = parsed.rows[0];
  assert.equal(row.sourceWorkerCode, "NLD-0000042");
  assert.equal(row.sourceEmployeeCode, "hrp-2026-300042");
  assert.equal(row.nationalId, "001234567890");
  assert.equal(row.nationalIdNumericCell, false);
  assert.equal(row.accountNumber, "000123456789");

  const evaluated = evaluateWorkerBatchRows({ rows: parsed.rows, catalogFor });
  assert.equal(evaluated[0].localErrors.length, 0);
  assert.ok(evaluated[0].commitRowInput);
  assert.equal(evaluated[0].commitRowInput.national_id, "001234567890");
  assert.equal(evaluated[0].commitRowInput.date_of_birth, "1992-10-14");
  assert.equal(evaluated[0].commitRowInput.national_id_issued_at, "2021-05-01");
  assert.equal(evaluated[0].commitRowInput.gender, "FEMALE");
  assert.equal(evaluated[0].commitRowInput.provider_type, "ctv");
  assert.equal(evaluated[0].commitRowInput.collaborator_id, "CTV001");
  assert.deepEqual(evaluated[0].commitRowInput.payment, {
    state: "provided",
    account_number: "000123456789",
    bank_name: "Vietcombank",
    account_holder_name: "PHAM MINH CHAU",
  });
});

test("new Phase 5.2 template and legacy template .xlsx both roundtrip cleanly, and numeric CCCD cells are flagged", async () => {
  const excel = (await import("exceljs")).default;

  // 1) New Phase 5.2 template
  const templateBytes = await createWorkerBatchImportTemplate();
  const wb = new excel.Workbook();
  await wb.xlsx.load(Buffer.from(templateBytes));
  assert.equal(wb.getWorksheet("_meta").getCell("B1").value, WORKER_BATCH_TEMPLATE_CONTRACT);
  const sheet = wb.getWorksheet("Direct Entry");
  const cccdCol = sheet.getRow(1).values.indexOf("CMT/CCCD");
  assert.ok(cccdCol > 0);
  assert.equal(sheet.getColumn(cccdCol).numFmt, "@");
  assert.equal(sheet.getRow(1).getCell(1).value, "Mã NLĐ");
  assert.equal(sheet.getRow(1).getCell(2).value, "Mã đợt");
  const guideSheet = wb.getWorksheet("Hướng dẫn");
  const guideRow3 = guideSheet.getRow(3).values;
  assert.equal(guideRow3[1], "Mã NLĐ / Mã đợt");
  assert.match(String(guideRow3[2]), /hệ thống luôn đối chiếu hồ sơ NLĐ theo số CCCD/);

  sheet.addRow([
    "NLD-0000010",
    "hrp-2025-000010",
    "Dự án Alpha",
    "HRP",
    "Nguyễn Tuyển",
    "",
    "Thời vụ",
    "2026-12-06",
    "Lê Văn Cường",
    "Nam",
    "1990-02-03",
    "001090000111",
    "2020-01-01",
    "Hà Nội",
    "0912345678",
    "0011223344",
    "ACB",
    "LE VAN CUONG",
    "Đang làm",
    "",
    "",
    "Ghi chú mẫu",
  ]);
  const filledNew = new Uint8Array(await wb.xlsx.writeBuffer({ useSharedStrings: true }));
  const parsedNew = await parseWorkerBatchXlsxBuffer(filledNew, "mau-nhap.xlsx");
  assert.equal(parsedNew.ok, true);
  assert.deepEqual(parsedNew.unknownHeaders, []);
  assert.equal(parsedNew.rows[0].nationalId, "001090000111");
  assert.equal(parsedNew.rows[0].sourceWorkerCode, "NLD-0000010");
  assert.equal(parsedNew.rows[0].sourceEmployeeCode, "hrp-2025-000010");

  // 1b) Previous template .xlsx ("Mã NLĐ" + "Mã đợt cũ")
  const wbPrev = new excel.Workbook();
  const prevSheet = wbPrev.addWorksheet("Direct Entry");
  prevSheet.addRow(["Mã NLĐ", "Mã đợt cũ", "CMT/CCCD", "Họ và tên", "Dự án", "Ngày bắt đầu làm việc", "Người tuyển / Vendor", "Loại hình LĐ"]);
  prevSheet.addRow(["NLD-0000011", "hrp-2025-000011", "001090000112", "Trần Văn Đạt", "Dự án Alpha", "2026-12-06", "Nguyễn Tuyển", "Thời vụ"]);
  const prevBytes = new Uint8Array(await wbPrev.xlsx.writeBuffer({ useSharedStrings: true }));
  const parsedPrev = await parseWorkerBatchXlsxBuffer(prevBytes, "prev-template.xlsx");
  assert.equal(parsedPrev.ok, true);
  assert.deepEqual(parsedPrev.unknownHeaders, []);
  assert.equal(parsedPrev.rows[0].sourceWorkerCode, "NLD-0000011");
  assert.equal(parsedPrev.rows[0].sourceEmployeeCode, "hrp-2025-000011");

  // 1c) Export/legacy single-column .xlsx ("Mã NLĐ" containing hrp-YYYY-NNNNNN)
  const wbLegacySingle = new excel.Workbook();
  const legacySingleSheet = wbLegacySingle.addWorksheet("Direct Entry");
  legacySingleSheet.addRow(["Mã NLĐ", "CMT/CCCD", "Họ và tên", "Dự án", "Ngày bắt đầu làm việc", "Người tuyển", "Loại hình LĐ"]);
  legacySingleSheet.addRow(["hrp-2025-000012", "001090000113", "Hoàng Thị Em", "Dự án Alpha", "2026-12-06", "Nguyễn Tuyển", "Thời vụ"]);
  const legacySingleBytes = new Uint8Array(await wbLegacySingle.xlsx.writeBuffer({ useSharedStrings: true }));
  const parsedLegacySingle = await parseWorkerBatchXlsxBuffer(legacySingleBytes, "legacy-single.xlsx");
  assert.equal(parsedLegacySingle.ok, true);
  assert.deepEqual(parsedLegacySingle.unknownHeaders, []);
  assert.equal(parsedLegacySingle.rows[0].sourceWorkerCode, "");
  assert.equal(parsedLegacySingle.rows[0].sourceEmployeeCode, "hrp-2025-000012");

  // 2) Legacy locked template (read-only import from worker-profile-xlsx.ts)
  const legacyBytes = await createWorkerProfileTemplate();
  const wbLegacy = new excel.Workbook();
  await wbLegacy.xlsx.load(Buffer.from(legacyBytes));
  const legacySheet = wbLegacy.getWorksheet("Direct Entry");
  legacySheet.addRow([
    "proj_alpha",
    "HRP",
    RECRUITER_HRP_ID,
    "TEMPORARY",
    "2026-12-06",
    "Ngô Thị Dung",
    "Nữ",
    "1994-05-06",
    "001094000222",
    "2021-06-07",
    "Bắc Ninh",
    "0988777666",
    "0099887766",
    "BIDV",
    "NGO THI DUNG",
    "",
  ]);
  const filledLegacy = new Uint8Array(await wbLegacy.xlsx.writeBuffer({ useSharedStrings: true }));
  const parsedLegacy = await parseWorkerBatchXlsxBuffer(filledLegacy, "legacy.xlsx");
  assert.equal(parsedLegacy.ok, true);
  assert.equal(parsedLegacy.rows[0].nationalId, "001094000222");

  // 3) Numeric CCCD cell in Excel is flagged per row without breaking valid rows
  const wbNum = new excel.Workbook();
  const numSheet = wbNum.addWorksheet("Direct Entry");
  numSheet.addRow(["CMT/CCCD", "Họ và tên", "Dự án", "Ngày bắt đầu làm việc", "Người tuyển", "Loại hình LĐ"]);
  numSheet.addRow([1234567890, "Người Bị Mất Số 0", "proj_alpha", "2026-12-06", RECRUITER_HRP_ID, "TEMPORARY"]);
  numSheet.addRow(["001234567899", "Người Hợp Lệ", "proj_alpha", "2026-12-06", RECRUITER_HRP_ID, "TEMPORARY"]);
  const numBytes = new Uint8Array(await wbNum.xlsx.writeBuffer({ useSharedStrings: true }));
  const parsedNum = await parseWorkerBatchXlsxBuffer(numBytes, "num.xlsx");
  assert.equal(parsedNum.ok, true);
  assert.equal(parsedNum.rows[0].nationalIdNumericCell, true);
  assert.equal(parsedNum.rows[1].nationalIdNumericCell, false);
  const evalNum = evaluateWorkerBatchRows({ rows: parsedNum.rows, catalogFor });
  assert.ok(evalNum[0].localErrors.some((e) => e.code === "CCCD_NUMERIC_CELL"));
  assert.equal(evalNum[0].previewRowInput, null);
  assert.equal(evalNum[1].localErrors.length, 0);
  assert.equal(evalNum[1].previewRowInput?.national_id, "001234567899");

  // 4) Formula cell in .xlsx is rejected fail-closed
  const wbFormula = new excel.Workbook();
  const fSheet = wbFormula.addWorksheet("Direct Entry");
  fSheet.addRow(["CMT/CCCD", "Họ và tên"]);
  fSheet.addRow([{ formula: "SUM(1,2)" }, "Test"]);
  const formulaBytes = new Uint8Array(await wbFormula.xlsx.writeBuffer());
  const parsedFormula = await parseWorkerBatchXlsxBuffer(formulaBytes, "formula.xlsx");
  assert.equal(parsedFormula.ok, false);
  assert.equal(parsedFormula.code, "XLSX_CELL_UNSUPPORTED");
});

test("evaluateWorkerBatchRows + applyServerBatchOverlay map all AT-10 badges and gate partial commit cleanly", () => {
  const tsv = [
    "CMT/CCCD\tHọ và tên\tDự án\tNgày bắt đầu làm việc\tNgười tuyển\tLoại hình LĐ",
    "001095000001\tDùng Hồ Sơ Cũ\tproj_alpha\t2026-12-06\tNguyễn Tuyển\tThời vụ",
    "001095000002\tTạo Mới\tproj_alpha\t2026-12-06\tVendor Sao Mai\tChính thức",
    "001095000003\tCần Đối Chiếu\tproj_alpha\t2026-12-06\tNguyễn Tuyển\tThời vụ",
    "001095000004\tTrùng Đợt\tproj_alpha\t2026-12-06\tNguyễn Tuyển\tThời vụ",
    "12345\tCCCD Sai\tproj_alpha\t2026-12-06\tNguyễn Tuyển\tThời vụ",
  ].join("\n");

  const parsed = parseWorkerBatchPasteText(tsv);
  assert.equal(parsed.ok, true);
  const base = evaluateWorkerBatchRows({ rows: parsed.rows, catalogFor });

  // Before server preflight, nothing canCommit (fail-closed)
  assert.equal(base.some((r) => r.canCommit), false);

  const previewMap = new Map([
    [
      0,
      {
        row_index: 0,
        national_id_normalized: "001095000001",
        status: "USE_EXISTING",
        worker_id: WORKER_ID_1,
        worker_code: "NLD-0000101",
        display_name: "Dùng Hồ Sơ Cũ",
        existing_entry_id: null,
        existing_employee_code: null,
        existing_visible: false,
        will_pend_confirmation: true,
        conflicting_project_name: "Dự án Beta",
        in_batch_duplicate: false,
        reason_code: null,
      },
    ],
    [
      1,
      {
        row_index: 1,
        national_id_normalized: "001095000002",
        status: "CREATE_NEW",
        worker_id: null,
        worker_code: null,
        display_name: null,
        existing_entry_id: null,
        existing_employee_code: null,
        existing_visible: false,
        will_pend_confirmation: false,
        conflicting_project_name: null,
        in_batch_duplicate: false,
        reason_code: null,
      },
    ],
    [
      2,
      {
        row_index: 2,
        national_id_normalized: "001095000003",
        status: "NEEDS_RECONCILIATION",
        worker_id: null,
        worker_code: null,
        display_name: null,
        existing_entry_id: null,
        existing_employee_code: null,
        existing_visible: false,
        will_pend_confirmation: false,
        conflicting_project_name: null,
        in_batch_duplicate: false,
        reason_code: "HOLD_OPEN",
      },
    ],
    [
      3,
      {
        row_index: 3,
        national_id_normalized: "001095000004",
        status: "DUPLICATE_EPISODE",
        worker_id: WORKER_ID_2,
        worker_code: "NLD-0000104",
        display_name: "Trùng Đợt",
        existing_entry_id: ENTRY_ID_1,
        existing_employee_code: "hrp-2026-000104",
        existing_visible: true,
        will_pend_confirmation: false,
        conflicting_project_name: null,
        in_batch_duplicate: false,
        reason_code: "EXISTING_EPISODE",
      },
    ],
    [
      4,
      {
        row_index: 4,
        national_id_normalized: null,
        status: "INVALID_CCCD",
        worker_id: null,
        worker_code: null,
        display_name: null,
        existing_entry_id: null,
        existing_employee_code: null,
        existing_visible: false,
        will_pend_confirmation: false,
        conflicting_project_name: null,
        in_batch_duplicate: false,
        reason_code: "WORKER_NATIONAL_ID_INVALID",
      },
    ],
  ]);

  const overlaid = applyServerBatchOverlay(base, previewMap, new Map());

  assert.equal(overlaid[0].badge.label, "Dùng hồ sơ đã có");
  assert.equal(overlaid[0].badge.workerCode, "NLD-0000101");
  assert.equal(overlaid[0].badge.pendingConfirmation, true);
  assert.equal(overlaid[0].badge.conflictingProjectName, "Dự án Beta");
  assert.equal(overlaid[0].canCommit, true);

  assert.equal(overlaid[1].badge.label, "Tạo hồ sơ mới");
  assert.equal(overlaid[1].canCommit, true);

  assert.equal(overlaid[2].badge.label, "Cần đối chiếu");
  assert.equal(overlaid[2].canCommit, false);

  assert.equal(overlaid[3].badge.label, "Đã có đợt này");
  assert.equal(overlaid[3].badge.existingEmployeeCode, "hrp-2026-000104");
  assert.equal(overlaid[3].canCommit, false);

  assert.equal(overlaid[4].badge.label, "CCCD không hợp lệ");
  assert.equal(overlaid[4].canCommit, false);

  // Only valid committable rows (0 and 1) are eligible for atomic partial commit
  const committable = overlaid.filter((r) => r.canCommit).map((r) => r.commitRowInput);
  assert.equal(committable.length, 2);
  assert.deepEqual(committable.map((r) => r.row_index), [0, 1]);
});

test("postWorkerBatchPreview & postWorkerBatchCommit handle idempotent retry on dropped response, row_index errors, and 409 IDEMPOTENCY_CONFLICT", async () => {
  // Preview call
  const previewCalls = [];
  const previewOk = await postWorkerBatchPreview({
    rows: [
      { row_index: 0, national_id: "001095000001", project_id: "proj_alpha", first_work_date: "2026-12-06" },
    ],
    fetchImpl: async (url, init) => {
      previewCalls.push({ url, init });
      return new Response(
        JSON.stringify({
          ok: true,
          rows: [
            {
              row_index: 0,
              national_id_normalized: "001095000001",
              status: "CREATE_NEW",
              worker_id: null,
              worker_code: null,
              display_name: null,
              existing_entry_id: null,
              existing_employee_code: null,
              existing_visible: false,
              will_pend_confirmation: false,
              conflicting_project_name: null,
              in_batch_duplicate: false,
              reason_code: null,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.equal(previewOk.ok, true);
  assert.equal(previewCalls[0].url, WORKER_BATCH_PREVIEW_ENDPOINT);

  // Commit with dropped response -> retry reuses exact same Idempotency-Key -> replayed: true
  const commitRows = [
    {
      row_index: 0,
      national_id: "001095000001",
      display_name: "Nguyễn Văn An",
      date_of_birth: null,
      gender: null,
      phone: null,
      address: null,
      national_id_issued_at: null,
      national_id_issued_place: null,
      project_id: "proj_alpha",
      first_work_date: "2026-12-06",
      recruiter_id: RECRUITER_HRP_ID,
      labor_type: "TEMPORARY",
      employment_status: "ON",
    },
  ];

  const intentDraft = await workerBatchIntentDigest({ submissionState: "DRAFT", rows: commitRows });
  const intentSubmitted = await workerBatchIntentDigest({ submissionState: "SUBMITTED", rows: commitRows });
  assert.notEqual(intentDraft, intentSubmitted);

  let keyState = EMPTY_INTENT_KEY;
  const firstKey = resolveIntentKey(keyState, intentSubmitted, () => "idem-key-1");
  keyState = firstKey.state;

  const commitHeadersSeen = [];
  const dropped = await postWorkerBatchCommit({
    submissionState: "SUBMITTED",
    rows: commitRows,
    idempotencyKey: firstKey.key,
    fetchImpl: async (url, init) => {
      assert.equal(url, WORKER_BATCH_COMMIT_ENDPOINT);
      commitHeadersSeen.push(init.headers);
      throw new TypeError("network dropped");
    },
  });
  assert.deepEqual(dropped, { ok: false, kind: "retry", code: "NETWORK_ERROR" });

  // Same intent reuses identical Idempotency-Key
  const retryKey = resolveIntentKey(keyState, intentSubmitted, () => "should-not-generate");
  assert.equal(retryKey.reused, true);
  assert.equal(retryKey.key, "idem-key-1");

  const replayed = await postWorkerBatchCommit({
    submissionState: "SUBMITTED",
    rows: commitRows,
    idempotencyKey: retryKey.key,
    fetchImpl: async (_url, init) => {
      commitHeadersSeen.push(init.headers);
      return new Response(
        JSON.stringify({
          ok: true,
          replayed: true,
          submission_id: SUBMISSION_ID,
          state: "SUBMITTED",
          version: 1,
          items: [
            {
              row_index: 0,
              worker_id: WORKER_ID_1,
              worker_code: "NLD-0000001",
              entry_id: ENTRY_ID_2,
              employee_code: "hrp-2026-000001",
              created_profile: true,
              intake_confirmation_status: "CONFIRMED",
              transfer_source_entry_id: null,
              reconciliation_hold_id: null,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.equal(replayed.ok, true);
  assert.equal(replayed.data.replayed, true);
  assert.equal(commitHeadersSeen[0]["Idempotency-Key"], "idem-key-1");
  assert.equal(commitHeadersSeen[1]["Idempotency-Key"], "idem-key-1");
  keyState = clearIntentKey(keyState, intentSubmitted);
  assert.deepEqual(keyState, EMPTY_INTENT_KEY);

  // 409 IDEMPOTENCY_CONFLICT and per-row 403 PROJECT_SCOPE_DENIED with row_index
  const conflict = await postWorkerBatchCommit({
    submissionState: "DRAFT",
    rows: commitRows,
    idempotencyKey: "idem-conflict",
    fetchImpl: async () =>
      new Response(JSON.stringify({ ok: false, code: "IDEMPOTENCY_CONFLICT" }), { status: 409 }),
  });
  assert.deepEqual(conflict, { ok: false, kind: "conflict", code: "IDEMPOTENCY_CONFLICT" });
  assert.match(workerBatchErrorMessage(conflict.code), /Khóa chống gửi trùng/);

  const rowDenied = await postWorkerBatchCommit({
    submissionState: "DRAFT",
    rows: commitRows,
    idempotencyKey: "idem-row-denied",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ ok: false, code: "PROJECT_SCOPE_DENIED", row_index: 3 }),
        { status: 403 },
      ),
  });
  assert.deepEqual(rowDenied, {
    ok: false,
    kind: "denied",
    code: "PROJECT_SCOPE_DENIED",
    rowIndex: 3,
  });
  assert.match(workerBatchErrorMessage(rowDenied.code, rowDenied.rowIndex), /Dòng #4:/);

  // Capabilities helper
  assert.equal(canCommitWorkerBatch(["entry_create"]), true);
  assert.equal(canCommitWorkerBatch(["entry_admin"]), true);
  assert.equal(canCommitWorkerBatch(["document_view"]), false);
});

test("P1 #1 & P2 regressions: stable previewKey prevents post-commit/re-render preview storms and raw invalid dates stay preserved", () => {
  const tsv = [
    "CMT/CCCD\tHọ và tên\tDự án\tNgày bắt đầu làm việc\tNgười tuyển\tLoại hình LĐ\tTrạng thái làm việc\tNgày nghỉ\tLý do nghỉ",
    "001095000010\tNLĐ Ngày Hợp Lệ\tproj_alpha\t06/12/2026\tNguyễn Tuyển\tThời vụ\tĐang làm\t\t",
    "001095000011\tNLĐ Ngày Sai\tproj_alpha\t31/02/2026\tNguyễn Tuyển\tThời vụ\tĐã nghỉ\t31/02/2026\tNghỉ việc",
  ].join("\n");

  const parsed = parseWorkerBatchPasteText(tsv);
  assert.equal(parsed.ok, true);
  // Invalid raw dates are preserved verbatim in draft (never silently dropped)
  assert.equal(parsed.rows[1].firstWorkDateRaw, "31/02/2026");
  assert.equal(parsed.rows[1].firstWorkDate, "");
  assert.equal(parsed.rows[1].leaveDateRaw, "31/02/2026");

  // Two distinct catalogFor closures returning the same catalog create distinct previewableInputs arrays
  // whose batchPreviewInputKey MUST stay strictly equal so parent re-renders never re-fire batch-preview.
  const eval1 = evaluateWorkerBatchRows({
    rows: parsed.rows,
    catalogFor: (date) => (date === "2026-12-06" ? CATALOG : undefined),
  });
  const eval2 = evaluateWorkerBatchRows({
    rows: parsed.rows,
    catalogFor: (date) => (date === "2026-12-06" ? CATALOG : undefined),
  });
  const inputs1 = eval1.map((r) => r.previewRowInput).filter(Boolean);
  const inputs2 = eval2.map((r) => r.previewRowInput).filter(Boolean);
  assert.notEqual(inputs1, inputs2);
  const key1 = batchPreviewInputKey(inputs1);
  const key2 = batchPreviewInputKey(inputs2);
  assert.equal(key1, key2);
  assert.notEqual(key1, "");

  // Post-commit re-renders MUST NOT schedule auto-preview
  assert.equal(shouldAutoRunBatchPreview({ open: true, hasCommitResult: false, previewKey: key1 }), true);
  assert.equal(shouldAutoRunBatchPreview({ open: true, hasCommitResult: true, previewKey: key1 }), false);
  assert.equal(shouldAutoRunBatchPreview({ open: false, hasCommitResult: false, previewKey: key1 }), false);
  assert.equal(shouldAutoRunBatchPreview({ open: true, hasCommitResult: false, previewKey: "" }), false);

  // Fixing invalid date changes previewKey so auto-preview runs for the corrected row
  const fixedRows = parsed.rows.map((row, i) =>
    i === 1
      ? { ...row, firstWorkDateRaw: "06/12/2026", firstWorkDate: "2026-12-06", leaveDateRaw: "08/12/2026" }
      : row,
  );
  const evalFixed = evaluateWorkerBatchRows({ rows: fixedRows, catalogFor });
  assert.equal(evalFixed[1].localErrors.length, 0);
  assert.equal(evalFixed[1].commitRowInput?.leave_date, "2026-12-08");
  const fixedKey = batchPreviewInputKey(evalFixed.map((r) => r.previewRowInput).filter(Boolean));
  assert.notEqual(fixedKey, key1);
});

test("parseWorkerBatchPasteText ignores exported Nguồn Ads and Kênh Ads columns", () => {
  const tsv = [
    "Mã NLĐ\tMã nhân viên\tCMT/CCCD\tHọ và tên\tDự án\tNgày bắt đầu làm việc\tNgười tuyển / Vendor\tLoại hình LĐ\tNguồn Ads\tKênh Ads",
    "NLD-0000010\thrp-2026-300010\t001234567899\tTrần Văn Đạt\tDự án Alpha\t06/12/2026\tNguyễn Tuyển\tThời vụ\tCó\tZalo OA",
  ].join("\n");
  const parsed = parseWorkerBatchPasteText(tsv);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.unknownHeaders, []);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].displayName, "Trần Văn Đạt");
});

test("SEC-32: parseWorkerBatchXlsxBuffer handles sparse high-row-index sheets, aborts early at 100 rows, and caps scanned columns at 64", async () => {
  const excel = (await import("exceljs")).default;

  // 1) Sparse sheet with 1 row at row 50,000 + stray column at col 200 (beyond 64-col cap)
  const sparseWb = new excel.Workbook();
  const sparseSheet = sparseWb.addWorksheet("Direct Entry");
  sparseSheet.getRow(1).getCell(1).value = "CMT/CCCD";
  sparseSheet.getRow(1).getCell(2).value = "Họ và tên";
  sparseSheet.getRow(1).getCell(3).value = "Dự án";
  sparseSheet.getRow(1).getCell(4).value = "Ngày bắt đầu làm việc";
  sparseSheet.getRow(1).getCell(200).value = "Stray Far Column";
  const farRow = sparseSheet.getRow(50_000);
  farRow.getCell(1).value = "001234567890";
  farRow.getCell(2).value = "Nguyễn Sparse";
  farRow.getCell(3).value = "Dự án Alpha";
  farRow.getCell(4).value = "2026-12-06";
  const sparseBuf = new Uint8Array(await sparseWb.xlsx.writeBuffer({ useSharedStrings: true }));

  const parsedSparse = await parseWorkerBatchXlsxBuffer(sparseBuf, "sparse.xlsx");
  assert.equal(parsedSparse.ok, true);
  assert.equal(parsedSparse.rows.length, 1);
  assert.equal(parsedSparse.rows[0].sourceRow, 50_000);
  assert.equal(parsedSparse.rows[0].displayName, "Nguyễn Sparse");
  // Column 200 was ignored by the 64-column scan cap
  assert.equal(parsedSparse.unknownHeaders.includes("Stray Far Column"), false);

  // 2) Early abort at > 100 data rows returns PARSE_ROW_LIMIT_EXCEEDED
  const overWb = new excel.Workbook();
  const overSheet = overWb.addWorksheet("Direct Entry");
  overSheet.addRow(["CMT/CCCD", "Họ và tên", "Dự án", "Ngày bắt đầu làm việc"]);
  for (let i = 0; i < 101; i += 1) {
    overSheet.addRow([
      `001234567${String(i).padStart(3, "0")}`,
      `NLĐ ${i + 1}`,
      "Dự án Alpha",
      "2026-12-06",
    ]);
  }
  const overBuf = new Uint8Array(await overWb.xlsx.writeBuffer({ useSharedStrings: true }));
  const parsedOver = await parseWorkerBatchXlsxBuffer(overBuf, "over-limit.xlsx");
  assert.equal(parsedOver.ok, false);
  assert.equal(parsedOver.code, "PARSE_ROW_LIMIT_EXCEEDED");
});

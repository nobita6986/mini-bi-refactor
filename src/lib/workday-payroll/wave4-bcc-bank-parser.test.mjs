import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import ExcelJS from "exceljs";

import { buildBankPayoutOrderXlsx } from "./bank-payout-order-xlsx.ts";
import {
  BANK_STK_BACKFILL_MAX_FILE_BYTES,
  normalizeVietnamBankHint,
  parseBankStkBackfillWorkbook,
} from "./bank-stk-backfill-xlsx.ts";
import {
  inspectFactoryBccWorkbook,
  parseFactoryBccWorkbook,
} from "./factory-bcc-engine.ts";

function sha256(str) {
  return createHash("sha256").update(str, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// Synthetic Binary BIFF8 (.xls) CFB Builder (Test-only helper, 100% synthetic)
// ---------------------------------------------------------------------------

function makeBiffRecord(id, payload) {
  const out = new Uint8Array(4 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint16(0, id, true);
  view.setUint16(2, payload.length, true);
  out.set(payload, 4);
  return out;
}

function concatBytes(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function encodeXlUnicodeString(str) {
  let useUtf16 = false;
  for (let i = 0; i < str.length; i += 1) {
    if (str.charCodeAt(i) > 0xff) {
      useUtf16 = true;
      break;
    }
  }
  const byteLen = useUtf16 ? str.length * 2 : str.length;
  const out = new Uint8Array(3 + byteLen);
  const view = new DataView(out.buffer);
  view.setUint16(0, str.length, true);
  out[2] = useUtf16 ? 0x01 : 0x00;
  if (useUtf16) {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint16(3 + i * 2, str.charCodeAt(i), true);
    }
  } else {
    for (let i = 0; i < str.length; i += 1) {
      out[3 + i] = str.charCodeAt(i);
    }
  }
  return out;
}

function encodeShortBiffString(str) {
  let useUtf16 = false;
  for (let i = 0; i < str.length; i += 1) {
    if (str.charCodeAt(i) > 0xff) {
      useUtf16 = true;
      break;
    }
  }
  const byteLen = useUtf16 ? str.length * 2 : str.length;
  const out = new Uint8Array(2 + byteLen);
  const view = new DataView(out.buffer);
  out[0] = str.length;
  out[1] = useUtf16 ? 0x01 : 0x00;
  if (useUtf16) {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint16(2 + i * 2, str.charCodeAt(i), true);
    }
  } else {
    for (let i = 0; i < str.length; i += 1) {
      out[2 + i] = str.charCodeAt(i);
    }
  }
  return out;
}

function biffBof(substreamType) {
  const p = new Uint8Array(16);
  const v = new DataView(p.buffer);
  v.setUint16(0, 0x0600, true);
  v.setUint16(2, substreamType, true);
  return makeBiffRecord(0x0809, p);
}

function biffEof() {
  return makeBiffRecord(0x000a, new Uint8Array(0));
}

function biffLabel(row0, col0, text) {
  const strBytes = encodeXlUnicodeString(text);
  const p = new Uint8Array(6 + strBytes.length);
  const v = new DataView(p.buffer);
  v.setUint16(0, row0, true);
  v.setUint16(2, col0, true);
  v.setUint16(4, 0, true);
  p.set(strBytes, 6);
  return makeBiffRecord(0x0204, p);
}

function biffNumber(row0, col0, num) {
  const p = new Uint8Array(14);
  const v = new DataView(p.buffer);
  v.setUint16(0, row0, true);
  v.setUint16(2, col0, true);
  v.setUint16(4, 0, true);
  v.setFloat64(6, num, true);
  return makeBiffRecord(0x0203, p);
}

function biffBoundsheetPlaceholder(name) {
  const nameBytes = encodeShortBiffString(name);
  const p = new Uint8Array(6 + nameBytes.length);
  p.set(nameBytes, 6);
  return makeBiffRecord(0x0085, p);
}

function wrapWorkbookStreamInCfb(wbStream) {
  const sectorSize = 512;
  const paddedWbSize = Math.max(4096, Math.ceil(wbStream.length / sectorSize) * sectorSize);
  const wbSectors = paddedWbSize / sectorSize;
  const totalSectors = 2 + wbSectors;

  const header = new Uint8Array(512);
  const hv = new DataView(header.buffer);
  header.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  hv.setUint16(24, 0x003e, true);
  hv.setUint16(26, 0x0003, true);
  hv.setUint16(28, 0xfffe, true);
  hv.setUint16(30, 9, true);
  hv.setUint16(32, 6, true);
  hv.setUint32(44, 1, true);
  hv.setUint32(48, 1, true);
  hv.setUint32(56, 4096, true);
  hv.setUint32(60, 0xfffffffe, true);
  hv.setUint32(68, 0xfffffffe, true);
  for (let i = 0; i < 109; i += 1) {
    hv.setUint32(76 + i * 4, i === 0 ? 0 : 0xffffffff, true);
  }

  const fat = new Uint8Array(sectorSize);
  const fv = new DataView(fat.buffer);
  for (let i = 0; i < 128; i += 1) fv.setUint32(i * 4, 0xffffffff, true);
  fv.setUint32(0, 0xfffffffd, true);
  fv.setUint32(4, 0xfffffffe, true);
  for (let s = 0; s < wbSectors; s += 1) {
    const secIdx = 2 + s;
    fv.setUint32(secIdx * 4, s === wbSectors - 1 ? 0xfffffffe : secIdx + 1, true);
  }

  const dir = new Uint8Array(sectorSize);
  const dv = new DataView(dir.buffer);
  const writeDirName = (off, str) => {
    for (let i = 0; i < str.length; i += 1) dv.setUint16(off + i * 2, str.charCodeAt(i), true);
    dv.setUint16(off + 64, (str.length + 1) * 2, true);
  };
  writeDirName(0, "Root Entry");
  dir[66] = 5;
  dir[67] = 1;
  dv.setUint32(68, 0xffffffff, true);
  dv.setUint32(72, 0xffffffff, true);
  dv.setUint32(76, 1, true);
  dv.setUint32(116, 0xfffffffe, true);

  writeDirName(128, "Workbook");
  dir[128 + 66] = 2;
  dir[128 + 67] = 1;
  dv.setUint32(128 + 68, 0xffffffff, true);
  dv.setUint32(128 + 72, 0xffffffff, true);
  dv.setUint32(128 + 76, 0xffffffff, true);
  dv.setUint32(128 + 116, 2, true);
  dv.setUint32(128 + 120, wbStream.length, true);

  const wbPadded = new Uint8Array(paddedWbSize);
  wbPadded.set(wbStream, 0);

  const out = new Uint8Array(512 + totalSectors * sectorSize);
  out.set(header, 0);
  out.set(fat, 512);
  out.set(dir, 1024);
  out.set(wbPadded, 1536);
  return out;
}

function buildSingleSheetBiff8Xls(sheetName, cellRecords) {
  const sheetStream = concatBytes([biffBof(0x0010), ...cellRecords, biffEof()]);
  const bsRec = biffBoundsheetPlaceholder(sheetName);
  const globalsBefore = concatBytes([biffBof(0x0005)]);
  const globalsEnd = biffEof();
  const sheetOffset = globalsBefore.length + bsRec.length + globalsEnd.length;
  new DataView(bsRec.buffer).setUint32(4, sheetOffset, true);
  const wbStream = concatBytes([globalsBefore, bsRec, globalsEnd, sheetStream]);
  return wrapWorkbookStreamInCfb(wbStream);
}

// ---------------------------------------------------------------------------
// Item 1 Tests: factory-bcc-engine.ts Wave 4 CCCD, Borrowed-ID & Factory Codes
// ---------------------------------------------------------------------------

test("factory-bcc-engine parses Jahwa Korean ERP CCCD R02630-0006122 (column + embedded) with zero raw leak", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Jahwa_BCC");
  ws.addRow([
    "STT",
    "Mã NV",
    "Họ và tên",
    "주민등록번호 / CCCD",
    "Người tuyển",
    "Ngày nghỉ",
    "Giờ HC ngày",
    "Giờ TC ngày",
    "Tổng công",
    "Tổng giờ",
  ]);
  ws.addRow([1, "A26100141", "Nguyễn Thị Lan", "R02630-0006122", "HR Team A", "#N/A", 160, 16, 20, 176]);
  ws.addRow([2, "226090007", "Trần Văn Bình R02630-0006199", "", "HR Team B", "", 152, 8, 19, 160]);
  ws.addRow([3, "ARP07162", "Lê Thị Cẩm", "'R02630-0006188", "HR Team A", "", 160, 0, 20, 160]);

  const buf = await wb.xlsx.writeBuffer();
  const inspected = await inspectFactoryBccWorkbook(buf, "jahwa_bcc.xlsx");
  assert.equal(inspected.ok, true);
  const inspectJson = JSON.stringify(inspected);
  for (const raw of ["R02630-0006122", "026300006122", "R02630-0006199", "026300006199", "R02630-0006188", "026300006188"]) {
    assert.equal(inspectJson.includes(raw), false, `inspect leaked ${raw}`);
  }

  const parsed = await parseFactoryBccWorkbook(buf, "jahwa_bcc.xlsx", inspected.proposed_config);
  assert.equal(parsed.ok, true);
  const parseJson = JSON.stringify(parsed);
  for (const raw of ["R02630-0006122", "026300006122", "R02630-0006199", "026300006199", "R02630-0006188", "026300006188"]) {
    assert.equal(parseJson.includes(raw), false, `parse leaked ${raw}`);
  }

  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[0].employee_code_raw, "A26100141");
  assert.equal(parsed.rows[0].extracted_cccd_hash, sha256("026300006122"));
  assert.equal(parsed.rows[0].cccd_masked, "***6122");

  // 9-digit numeric factory code MUST stay intact (not masked as CMND!)
  assert.equal(parsed.rows[1].employee_code_raw, "226090007");
  assert.equal(parsed.rows[1].worker_name_raw, "Trần Văn Bình");
  assert.equal(parsed.rows[1].extracted_cccd_hash, sha256("026300006199"));
  assert.equal(parsed.rows[1].cccd_masked, "***6199");

  assert.equal(parsed.rows[2].employee_code_raw, "ARP07162");
  assert.equal(parsed.rows[2].extracted_cccd_hash, sha256("026300006188"));
  assert.equal(parsed.rows[2].cccd_masked, "***6188");
});

test("factory-bcc-engine handles Shinsung .xls embedded CCCD (with/without apostrophe, 9-12 digits) & borrowed-ID hyphen name", async () => {
  const synth12a = "026193003512";
  const synth12b = "026186001234";
  const synth9 = "026189001";

  const xlsBytes = buildSingleSheetBiff8Xls("Shinsung", [
    biffLabel(0, 0, "STT"),
    biffLabel(0, 1, "Mã NV"),
    biffLabel(0, 2, "Họ và tên"),
    biffLabel(0, 3, "Loại ca"),
    biffLabel(0, 4, "26/11"),
    biffLabel(0, 5, "27/11"),

    // Row 1: double-space embedded 12-digit CCCD
    biffNumber(1, 0, 1),
    biffLabel(1, 1, "W22603520"),
    biffLabel(1, 2, `Phùng Thị Sang  ${synth12a}`),
    biffLabel(1, 3, "Ca ngày"),
    biffNumber(1, 4, 8),
    biffNumber(1, 5, 8),

    // Row 2: apostrophe + 12-digit embedded CCCD
    biffNumber(2, 0, 2),
    biffLabel(2, 1, "VST00015162"),
    biffLabel(2, 2, `Bùi Thị Hồng '${synth12b}`),
    biffLabel(2, 3, "Ca ngày"),
    biffNumber(2, 4, 8),
    biffNumber(2, 5, 8),

    // Row 3: apostrophe + 9-digit CMND embedded in name
    biffNumber(3, 0, 3),
    biffLabel(3, 1, "26090132"),
    biffLabel(3, 2, `Đỗ Thị Mai '${synth9}`),
    biffLabel(3, 3, "Ca ngày"),
    biffNumber(3, 4, 8),
    biffNumber(3, 5, 8),

    // Row 4: Shinsung borrowed-ID hyphen name + embedded CCCD, no employee code
    biffNumber(4, 0, 4),
    biffLabel(4, 1, "0"),
    biffLabel(4, 2, `Phùng Thị Sang -Loan ${synth12b}`),
    biffLabel(4, 3, "Ca ngày"),
    biffNumber(4, 4, 8),
    biffNumber(4, 5, 8),

    // Row 5: Real worker Phùng Thị Sang right after -Loan (no employee code -> must NOT merge!)
    biffNumber(5, 0, 5),
    biffLabel(5, 1, "-"),
    biffLabel(5, 2, "Phùng Thị Sang"),
    biffLabel(5, 3, "Ca ngày"),
    biffNumber(5, 4, 8),
    biffNumber(5, 5, 8),

    // Row 6: noise codes #N/A / #REF! + leading-zero text code
    biffNumber(6, 0, 6),
    biffLabel(6, 1, "#REF!"),
    biffLabel(6, 2, "Nguyễn Văn Noise"),
    biffLabel(6, 3, "Ca ngày"),
    biffNumber(6, 4, 8),
    biffNumber(6, 5, 0),

    biffNumber(7, 0, 7),
    biffLabel(7, 1, "'00015162"),
    biffLabel(7, 2, "Hoàng Văn Zero"),
    biffLabel(7, 3, "Ca ngày"),
    biffNumber(7, 4, 8),
    biffNumber(7, 5, 8),
  ]);

  const inspected = await inspectFactoryBccWorkbook(xlsBytes, "shinsung.xls", {
    target_period_month: "2026-12",
  });
  assert.equal(inspected.ok, true);
  const inspectJson = JSON.stringify(inspected);
  for (const secret of [synth12a, synth12b, synth9]) {
    assert.equal(inspectJson.includes(secret), false, `inspect leaked ${secret}`);
  }

  const parsed = await parseFactoryBccWorkbook(xlsBytes, "shinsung.xls", inspected.proposed_config, {
    target_period_month: "2026-12",
  });
  assert.equal(parsed.ok, true);
  const parseJson = JSON.stringify(parsed);
  for (const secret of [synth12a, synth12b, synth9]) {
    assert.equal(parseJson.includes(secret), false, `parse leaked ${secret}`);
  }

  assert.equal(parsed.rows.length, 7);

  assert.equal(parsed.rows[0].employee_code_raw, "W22603520");
  assert.equal(parsed.rows[0].worker_name_raw, "Phùng Thị Sang");
  assert.equal(parsed.rows[0].worker_name_norm, "phung thi sang");
  assert.equal(parsed.rows[0].extracted_cccd_hash, sha256(synth12a));
  assert.equal(parsed.rows[0].cccd_masked, "***3512");

  assert.equal(parsed.rows[1].employee_code_raw, "VST00015162");
  assert.equal(parsed.rows[1].worker_name_raw, "Bùi Thị Hồng");
  assert.equal(parsed.rows[1].worker_name_norm, "bui thi hong");
  assert.equal(parsed.rows[1].extracted_cccd_hash, sha256(synth12b));
  assert.equal(parsed.rows[1].cccd_masked, "***1234");

  assert.equal(parsed.rows[2].employee_code_raw, "26090132");
  assert.equal(parsed.rows[2].worker_name_raw, "Đỗ Thị Mai");
  assert.equal(parsed.rows[2].worker_name_norm, "do thi mai");
  assert.equal(parsed.rows[2].extracted_cccd_hash, sha256(synth9));
  assert.equal(parsed.rows[2].cccd_masked, "***9001");

  // Borrowed-ID hyphen name keeps readable raw label & normalizes clean primary name
  assert.equal(parsed.rows[3].employee_code_raw, null);
  assert.equal(parsed.rows[3].worker_name_raw, "Phùng Thị Sang -Loan");
  assert.equal(parsed.rows[3].worker_name_norm, "phung thi sang");
  assert.equal(parsed.rows[3].extracted_cccd_hash, sha256(synth12b));

  // Subsequent plain `Phùng Thị Sang` stays a separate row
  assert.equal(parsed.rows[4].employee_code_raw, null);
  assert.equal(parsed.rows[4].worker_name_raw, "Phùng Thị Sang");
  assert.equal(parsed.rows[4].worker_name_norm, "phung thi sang");

  // Noise codes ignored; leading-zero text code preserved
  assert.equal(parsed.rows[5].employee_code_raw, null);
  assert.equal(parsed.rows[6].employee_code_raw, "00015162");
});

// ---------------------------------------------------------------------------
// Item 3 Tests: bank-stk-backfill-xlsx.ts
// ---------------------------------------------------------------------------

test("normalizeVietnamBankHint resolves full Vietnamese legal names, short aliases, branch names, and keeps unknown null", () => {
  const cases = [
    ["Ngân hàng TMCP Kỹ thương Việt Nam", "TCB", "Techcombank"],
    ["Techcombank", "TCB", "Techcombank"],
    ["Ngân hàng TMCP Ngoại thương Việt Nam", "VCB", "Vietcombank"],
    ["Vietcombank - CN Vĩnh Phúc", "VCB", "Vietcombank"],
    ["Ngân hàng TMCP Công thương Việt Nam", "ICB", "VietinBank"],
    ["Vietinbank", "ICB", "VietinBank"],
    ["Ngân hàng TMCP Đầu tư và Phát triển Việt Nam", "BIDV", "BIDV"],
    ["Ngân hàng Nông nghiệp và Phát triển Nông thôn Việt Nam", "VBA", "Agribank"],
    ["Ngân hàng TMCP Quân đội", "MB", "MBBank"],
    ["MB Bank", "MB", "MBBank"],
    ["Ngân hàng TMCP Sài Gòn Thương Tín", "STB", "Sacombank"],
    ["Ngân hàng TMCP Sài Gòn - Hà Nội", "SHB", "SHB"],
    ["Ngân hàng TNHH MTV Shinhan Việt Nam", "SHBVN", "ShinhanBank"],
    ["Ngân hàng TMCP Việt Nam Thịnh Vượng", "VPB", "VPBank"],
    ["Ngân hàng TMCP Tiên Phong", "TPB", "TPBank"],
    ["Ngân hàng TMCP Á Châu", "ACB", "ACB"],
    ["MBV", "MBV", "MBV"],
    ["Ngân hàng TMCP Đại Chúng Việt Nam", "PVCB", "PVcomBank"],
    ["Ngân hàng TMCP Bưu điện Liên Việt", "LPB", "LPBank"],
    ["Ngân hàng Lộc Phát Việt Nam", "LPB", "LPBank"],
  ];

  for (const [input, expectedId, expectedDisplay] of cases) {
    const res = normalizeVietnamBankHint(input);
    assert.equal(res.bank_id, expectedId, `Expected bank_id=${expectedId} for "${input}", got ${res.bank_id}`);
    assert.equal(
      res.display_name,
      expectedDisplay,
      `Expected display_name=${expectedDisplay} for "${input}", got ${res.display_name}`,
    );
  }

  const unknown = normalizeVietnamBankHint("Ngân hàng Vũ Trụ Không Tồn Tại");
  assert.equal(unknown.bank_id, null);
  assert.equal(unknown.display_name, null);
  assert.equal(unknown.raw_clean, "Ngân hàng Vũ Trụ Không Tồn Tại");
});

test("parseBankStkBackfillWorkbook auto-detects bank sheet, handles adjacent short bank col, leading zeros, CCCD stripping & formula safety", async () => {
  const synthCccd = "R02630-0006122";
  const synthDigits = "026300006122";

  const wb = new ExcelJS.Workbook();
  const guide = wb.addWorksheet("Huong_Dan");
  guide.addRow(["Hướng dẫn sử dụng file đi lệnh"]);

  const warn = wb.addWorksheet("Canh_Bao_Thieu_STK");
  warn.addRow(["STT", "Họ và tên", "Số tài khoản"]);
  warn.addRow([1, "Người thiếu STK", ""]);

  const ws = wb.addWorksheet("Lệnh đi lương ngân hàng");
  ws.addRow(["LỆNH ĐI LƯƠNG NGÂN HÀNG THÁNG 12/2026"]);
  ws.addRow([]);
  ws.addRow([
    "STT",
    "Mã NV",
    "Họ và tên",
    "Số tài khoản",
    "Ngân hàng",
    "",
    "Chủ tài khoản",
    "CCCD",
  ]);
  ws.addRow([
    1,
    "W22603520",
    "Nguyễn Văn An",
    "'0969 261 911",
    "Ngân hàng TMCP Kỹ thương Việt Nam",
    "Techcombank",
    "NGUYEN VAN AN",
    synthCccd,
  ]);
  ws.addRow([
    2,
    "VST00015162",
    "Bùi Thị Hồng '026186001234",
    "0012-3456-7890",
    "Ngân hàng TMCP Ngoại thương Việt Nam",
    "Vietcombank",
    "BUI THI HONG",
    "",
  ]);
  ws.addRow([
    3,
    "A26100141",
    "Phùng Thị Sang -Loan",
    987654321,
    "MBBank",
    "MBBank",
    "PHUNG THI SANG",
    "",
  ]);
  ws.getCell("D6").numFmt = "000000000000";
  // Row with formula-injection attempt in name + valid STK
  ws.addRow([
    4,
    "ARP07162",
    "=CMD|'/C calc'!A0",
    "0123456789",
    "Ngân hàng TMCP Quân đội",
    "MB",
    "TEST FORMULA",
    "",
  ]);
  // Row with formula-trigger STK (must be skipped!)
  ws.addRow([5, "ARP07163", "Trần Formula STK", "=1+1", "ACB", "ACB", "TRAN FORMULA", ""]);
  // Footer row (stops scanning)
  ws.addRow(["", "", "Tổng cộng", "", "", "", "", ""]);
  ws.addRow([6, "AFTER", "Không Được Đọc", "0999888777", "ACB", "ACB", "AFTER", ""]);

  const buf = await wb.xlsx.writeBuffer();
  const parsed = await parseBankStkBackfillWorkbook(buf, "lenh_di_luong_t12.xlsx");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.selected_sheet_name, "Lệnh đi lương ngân hàng");
  assert.equal(parsed.sheets.length, 3);

  const json = JSON.stringify(parsed);
  assert.equal(json.includes(synthCccd), false);
  assert.equal(json.includes(synthDigits), false);
  assert.equal(json.includes("026186001234"), false);
  assert.equal(json.includes("Không Được Đọc"), false);

  assert.equal(parsed.rows.length, 4);

  // Row 1: leading zero preserved + spaces stripped + adjacent short bank col wins
  assert.equal(parsed.rows[0].worker_name_raw, "Nguyễn Văn An");
  assert.equal(parsed.rows[0].worker_name_norm, "nguyen van an");
  assert.equal(parsed.rows[0].bank_account_number, "0969261911");
  assert.equal(parsed.rows[0].bank_name_raw, "Techcombank");
  assert.equal(parsed.rows[0].bank_name_normalized, "Techcombank");
  assert.equal(parsed.rows[0].bank_code_hint, "TCB");
  assert.equal(parsed.rows[0].employee_code_raw, "W22603520");
  assert.equal(parsed.rows[0].extracted_cccd_hash, sha256(synthDigits));
  assert.equal(parsed.rows[0].cccd_masked, "***6122");

  // Row 2: hyphen trimmed, leading zero preserved, embedded apostrophe CCCD stripped
  assert.equal(parsed.rows[1].worker_name_raw, "Bùi Thị Hồng");
  assert.equal(parsed.rows[1].worker_name_norm, "bui thi hong");
  assert.equal(parsed.rows[1].bank_account_number, "001234567890");
  assert.equal(parsed.rows[1].bank_code_hint, "VCB");
  assert.equal(parsed.rows[1].extracted_cccd_hash, sha256("026186001234"));

  // Row 3: numeric STK with custom zero-padded numFmt + borrowed-ID `-Loan`
  assert.equal(parsed.rows[2].worker_name_raw, "Phùng Thị Sang -Loan");
  assert.equal(parsed.rows[2].worker_name_norm, "phung thi sang");
  assert.equal(parsed.rows[2].bank_account_number, "000987654321");
  assert.equal(parsed.rows[2].bank_code_hint, "MB");

  // Row 4: formula injection neutralized with leading apostrophe
  assert.equal(parsed.rows[3].worker_name_raw.startsWith("'="), true);

  // Skipped row: formula STK rejected
  assert.equal(parsed.skipped_rows.length, 1);
  assert.equal(parsed.skipped_rows[0].reason, "FORMULA_TRIGGER_REJECTED");
});

test("parseBankStkBackfillWorkbook supports Value layout (col 5 = Ghi chú), Jahwa LCN, and Wave 3 Lenh_Chuyen_Khoan round-trip", async () => {
  // 1. Value layout where col 5 is `Ghi chú` and col 6 is short bank name (unlabeled)
  const valueWb = new ExcelJS.Workbook();
  const valueWs = valueWb.addWorksheet("File đi lệnh ngân hàng");
  valueWs.addRow(["STT", "Họ và tên", "Số tài khoản", "Số tiền", "Ghi chú", ""]);
  valueWs.addRow([1, "Nguyễn Văn Value", "0969261911", 5000000, "Thanh toán đợt 1", "Techcombank"]);
  valueWs.addRow([2, "Trần Thị Value", "0011223344", 6000000, "Thanh toán đợt 1", "BIDV"]);
  const valueBuf = await valueWb.xlsx.writeBuffer();
  const valueParsed = await parseBankStkBackfillWorkbook(valueBuf, "value_bank.xlsx");
  assert.equal(valueParsed.ok, true);
  assert.equal(valueParsed.rows.length, 2);
  assert.equal(valueParsed.rows[0].bank_account_number, "0969261911");
  assert.equal(valueParsed.rows[0].bank_code_hint, "TCB");
  assert.equal(valueParsed.rows[1].bank_code_hint, "BIDV");

  // 2. Jahwa LCN sheet with optional Mã NLĐ
  const jahwaWb = new ExcelJS.Workbook();
  jahwaWb.addWorksheet("Summary").addRow(["Tổng hợp"]);
  const jahwaWs = jahwaWb.addWorksheet("Lệnh ngân hàng LCN");
  jahwaWs.addRow(["STT", "Mã NLĐ", "Họ và tên", "Số tài khoản", "Tên ngân hàng"]);
  jahwaWs.addRow([1, "NLD-0001", "Lê Văn Jahwa", "0888777666", "Ngân hàng TMCP Quân đội"]);
  const jahwaBuf = await jahwaWb.xlsx.writeBuffer();
  const jahwaParsed = await parseBankStkBackfillWorkbook(jahwaBuf, "jahwa_lcn.xlsx");
  assert.equal(jahwaParsed.ok, true);
  assert.equal(jahwaParsed.selected_sheet_name, "Lệnh ngân hàng LCN");
  assert.equal(jahwaParsed.rows[0].worker_code_raw, "NLD-0001");
  assert.equal(jahwaParsed.rows[0].bank_code_hint, "MB");

  // 3. Wave 3 6-col Lenh_Chuyen_Khoan export round-trip
  const wave3Buf = await buildBankPayoutOrderXlsx({
    project_id: "proj-test",
    project_name: "Test Factory",
    period_month: "2026-12",
    rows: [
      {
        worker_code: "NLD-1001",
        worker_name: "Phạm Minh Đức",
        bank_account_number: "0969261911",
        bank_name: "Techcombank",
        net_pay_vnd: 7500000,
        net_disposition: "PAYABLE",
      },
      {
        worker_code: "NLD-1002",
        worker_name: "Vũ Thị Lan",
        bank_account_number: "",
        bank_name: "",
        net_pay_vnd: 4200000,
        net_disposition: "PAYABLE",
      },
    ],
  });
  const wave3Parsed = await parseBankStkBackfillWorkbook(wave3Buf, "lenh_chuyen_khoan_luong.xlsx");
  assert.equal(wave3Parsed.ok, true);
  assert.equal(wave3Parsed.selected_sheet_name, "Lenh_Chuyen_Khoan");
  assert.equal(wave3Parsed.rows.length, 1);
  assert.equal(wave3Parsed.rows[0].worker_name_raw, "Phạm Minh Đức");
  assert.equal(wave3Parsed.rows[0].bank_account_number, "0969261911");
  assert.equal(wave3Parsed.rows[0].bank_code_hint, "TCB");
});

test("parseBankStkBackfillWorkbook reads binary .xls BIFF8 Shinsung sheet and enforces guardrails", async () => {
  const synthCccd = "026193009999";
  const xlsBytes = buildSingleSheetBiff8Xls("Shinsung", [
    biffLabel(0, 0, "STT"),
    biffLabel(0, 1, "Họ và tên"),
    biffLabel(0, 2, "Số tài khoản"),
    biffLabel(0, 3, "Ngân hàng"),
    biffNumber(1, 0, 1),
    biffLabel(1, 1, `Nguyễn Thị Shinsung '${synthCccd}`),
    biffLabel(1, 2, "0969261911"),
    biffLabel(1, 3, "VietinBank"),
  ]);

  const parsed = await parseBankStkBackfillWorkbook(xlsBytes, "shinsung_bank.xls");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.file_ext, "xls");
  assert.equal(parsed.selected_sheet_name, "Shinsung");
  assert.equal(JSON.stringify(parsed).includes(synthCccd), false);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].worker_name_raw, "Nguyễn Thị Shinsung");
  assert.equal(parsed.rows[0].bank_account_number, "0969261911");
  assert.equal(parsed.rows[0].bank_code_hint, "ICB");
  assert.equal(parsed.rows[0].extracted_cccd_hash, sha256(synthCccd));

  // Guardrails
  const emptyRes = await parseBankStkBackfillWorkbook(new Uint8Array(0), "empty.xlsx");
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.error_code, "FILE_EMPTY");

  const hugeRes = await parseBankStkBackfillWorkbook(
    new Uint8Array(BANK_STK_BACKFILL_MAX_FILE_BYTES + 1),
    "huge.xlsx",
  );
  assert.equal(hugeRes.ok, false);
  assert.equal(hugeRes.error_code, "FILE_TOO_LARGE");

  const badFmt = await parseBankStkBackfillWorkbook(new TextEncoder().encode("not excel"), "bad.csv");
  assert.equal(badFmt.ok, false);
  assert.equal(badFmt.error_code, "UNSUPPORTED_FORMAT");
});

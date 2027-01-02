import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { PassThrough } from "node:stream";
import test from "node:test";
import ExcelJS from "exceljs";

import {
  decodeRkNumber,
  isOle2CfbMagic,
  readBiff8XlsWorkbook,
} from "./biff8-xls-reader.ts";
import {
  classifyShiftLabel,
  FACTORY_BCC_MAX_FILE_BYTES,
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

function encodeXlUnicodeString(str, forceUtf16 = false) {
  let useUtf16 = forceUtf16;
  if (!useUtf16) {
    for (let i = 0; i < str.length; i += 1) {
      if (str.charCodeAt(i) > 0xff) {
        useUtf16 = true;
        break;
      }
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

function wrapWorkbookStreamInCfb(wbStream) {
  const sectorSize = 512;
  const wbSectors = Math.max(1, Math.ceil(wbStream.length / sectorSize));
  // Layout:
  // Sector 0: FAT
  // Sector 1: Directory (Root Entry + Workbook stream)
  // Sectors 2 .. 2+wbSectors-1: Workbook stream (pad to >= 4096 bytes so regular stream, not ministream)
  const paddedWbSize = Math.max(4096, wbSectors * sectorSize);
  const actualWbSectors = paddedWbSize / sectorSize;
  const totalSectors = 2 + actualWbSectors;

  const file = new Uint8Array((1 + totalSectors) * sectorSize);
  const view = new DataView(file.buffer);

  // Header (512 bytes)
  file.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  view.setUint16(24, 0x003e, true); // minor version
  view.setUint16(26, 0x0003, true); // major version 3
  view.setUint16(28, 0xfffe, true); // little-endian
  view.setUint16(30, 9, true); // sectorShift = 512
  view.setUint16(32, 6, true); // miniSectorShift = 64
  view.setUint32(44, 1, true); // numFatSectors = 1
  view.setUint32(48, 1, true); // firstDirSector = 1
  view.setUint32(56, 4096, true); // miniStreamCutoff = 4096
  view.setUint32(60, 0xfffffffe, true); // firstMiniFatSector = ENDOFCHAIN
  view.setUint32(64, 0, true); // numMiniFatSectors = 0
  view.setUint32(68, 0xfffffffe, true); // firstDifatSector = ENDOFCHAIN
  view.setUint32(72, 0, true); // numDifatSectors = 0

  // DIFAT[0] = sector 0 (FAT), rest FREESECT
  view.setUint32(76, 0, true);
  for (let i = 1; i < 109; i += 1) {
    view.setUint32(76 + i * 4, 0xffffffff, true);
  }

  // Sector 0: FAT
  const fatOff = sectorSize;
  for (let i = 0; i < sectorSize / 4; i += 1) {
    view.setUint32(fatOff + i * 4, 0xffffffff, true);
  }
  view.setUint32(fatOff + 0 * 4, 0xfffffffd, true); // FATSECT
  view.setUint32(fatOff + 1 * 4, 0xfffffffe, true); // Directory ENDOFCHAIN
  for (let s = 0; s < actualWbSectors; s += 1) {
    const secId = 2 + s;
    const next = s + 1 < actualWbSectors ? secId + 1 : 0xfffffffe;
    view.setUint32(fatOff + secId * 4, next, true);
  }

  // Sector 1: Directory
  const dirOff = 2 * sectorSize;
  const writeDirEntry = (idx, name, objType, startSec, size, childIdx = 0xffffffff) => {
    const base = dirOff + idx * 128;
    for (let i = 0; i < name.length; i += 1) {
      view.setUint16(base + i * 2, name.charCodeAt(i), true);
    }
    view.setUint16(base + name.length * 2, 0, true);
    view.setUint16(base + 64, (name.length + 1) * 2, true);
    file[base + 66] = objType;
    file[base + 67] = 1; // black
    view.setUint32(base + 68, 0xffffffff, true); // left
    view.setUint32(base + 72, 0xffffffff, true); // right
    view.setUint32(base + 76, childIdx, true); // child
    view.setUint32(base + 116, startSec, true);
    view.setUint32(base + 120, size, true);
  };
  writeDirEntry(0, "Root Entry", 5, 0xfffffffe, 0, 1);
  writeDirEntry(1, "Workbook", 2, 2, wbStream.length, 0xffffffff);

  // Sectors 2..: Workbook stream
  file.set(wbStream, 3 * sectorSize);
  return file;
}

function buildSyntheticBiff8Xls({ date1904 = false, sstChunks, sheets }) {
  // Build Globals prefix
  const bofGlobals = makeBiffRecord(0x0809, new Uint8Array([0x00, 0x06, 0x05, 0x00, 0, 0, 0, 0]));
  const codepageRec = makeBiffRecord(0x0042, new Uint8Array([0xb0, 0x04])); // 1200 UTF-16LE
  const dateModeRec = makeBiffRecord(0x0022, new Uint8Array([date1904 ? 1 : 0, 0]));
  // XF[0] = general (numFmt 0), XF[1] = built-in date (numFmt 14)
  const xf0 = makeBiffRecord(0x00e0, new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0]));
  const xf1 = makeBiffRecord(0x00e0, new Uint8Array([0, 0, 14, 0, 0, 0, 0, 0]));

  const sstRecs = sstChunks ?? [];
  const eofRec = makeBiffRecord(0x000a, new Uint8Array(0));

  // Build placeholder BOUNDSHEET records first to compute exact byte offsets
  const makeBoundsheetRec = (name, offset, state = 0) => {
    const nameBytes = encodeShortBiffString(name);
    const payload = new Uint8Array(6 + nameBytes.length);
    const dv = new DataView(payload.buffer);
    dv.setUint32(0, offset, true);
    dv.setUint16(4, state, true);
    payload.set(nameBytes, 6);
    return makeBiffRecord(0x0085, payload);
  };

  const sheetBodies = sheets.map((s) => {
    const bofWs = makeBiffRecord(0x0809, new Uint8Array([0x00, 0x06, 0x10, 0x00, 0, 0, 0, 0]));
    return concatBytes([bofWs, ...s.records, eofRec]);
  });

  // Compute exact globals byte length
  const placeholderBs = sheets.map((s) => makeBoundsheetRec(s.name, 0, s.state ?? 0));
  const globalsHeaderLen = concatBytes([
    bofGlobals,
    codepageRec,
    dateModeRec,
    xf0,
    xf1,
    ...placeholderBs,
    ...sstRecs,
    eofRec,
  ]).length;

  let curOff = globalsHeaderLen;
  const realBs = sheets.map((s, idx) => {
    const rec = makeBoundsheetRec(s.name, curOff, s.state ?? 0);
    curOff += sheetBodies[idx].length;
    return rec;
  });

  const wbStream = concatBytes([
    bofGlobals,
    codepageRec,
    dateModeRec,
    xf0,
    xf1,
    ...realBs,
    ...sstRecs,
    eofRec,
    ...sheetBodies,
  ]);
  return wrapWorkbookStreamInCfb(wbStream);
}

function biffLabelSst(r0, c0, sstIdx) {
  const p = new Uint8Array(10);
  const dv = new DataView(p.buffer);
  dv.setUint16(0, r0, true);
  dv.setUint16(2, c0, true);
  dv.setUint16(4, 0, true);
  dv.setUint32(6, sstIdx, true);
  return makeBiffRecord(0x00fd, p);
}

function biffLabel(r0, c0, str) {
  const strBytes = encodeXlUnicodeString(str);
  const p = new Uint8Array(6 + strBytes.length);
  const dv = new DataView(p.buffer);
  dv.setUint16(0, r0, true);
  dv.setUint16(2, c0, true);
  dv.setUint16(4, 0, true);
  p.set(strBytes, 6);
  return makeBiffRecord(0x0204, p);
}

function biffNumber(r0, c0, val, xfIdx = 0) {
  const p = new Uint8Array(14);
  const dv = new DataView(p.buffer);
  dv.setUint16(0, r0, true);
  dv.setUint16(2, c0, true);
  dv.setUint16(4, xfIdx, true);
  dv.setFloat64(6, val, true);
  return makeBiffRecord(0x0203, p);
}

function biffRk(r0, c0, rkVal, xfIdx = 0) {
  const p = new Uint8Array(10);
  const dv = new DataView(p.buffer);
  dv.setUint16(0, r0, true);
  dv.setUint16(2, c0, true);
  dv.setUint16(4, xfIdx, true);
  dv.setInt32(6, rkVal, true);
  return makeBiffRecord(0x027e, p);
}

function biffMulRk(r0, firstCol, entries) {
  const p = new Uint8Array(6 + entries.length * 6);
  const dv = new DataView(p.buffer);
  dv.setUint16(0, r0, true);
  dv.setUint16(2, firstCol, true);
  for (let i = 0; i < entries.length; i += 1) {
    dv.setUint16(4 + i * 6, entries[i].xf ?? 0, true);
    dv.setInt32(6 + i * 6, entries[i].rk, true);
  }
  dv.setUint16(4 + entries.length * 6, firstCol + entries.length - 1, true);
  return makeBiffRecord(0x00bd, p);
}

function biffBoolErr(r0, c0, valByte, isError) {
  const p = new Uint8Array(8);
  const dv = new DataView(p.buffer);
  dv.setUint16(0, r0, true);
  dv.setUint16(2, c0, true);
  dv.setUint16(4, 0, true);
  p[6] = valByte;
  p[7] = isError ? 1 : 0;
  return makeBiffRecord(0x0205, p);
}

function biffFormulaString(r0, c0, cachedStr) {
  const fPayload = new Uint8Array(22);
  const dv = new DataView(fPayload.buffer);
  dv.setUint16(0, r0, true);
  dv.setUint16(2, c0, true);
  dv.setUint16(4, 0, true);
  fPayload[6] = 0x00; // string result follows in STRING record
  dv.setUint16(12, 0xffff, true);
  return [
    makeBiffRecord(0x0006, fPayload),
    makeBiffRecord(0x0207, encodeXlUnicodeString(cachedStr)),
  ];
}

function biffFormulaNum(r0, c0, cachedNum, xfIdx = 0) {
  const fPayload = new Uint8Array(22);
  const dv = new DataView(fPayload.buffer);
  dv.setUint16(0, r0, true);
  dv.setUint16(2, c0, true);
  dv.setUint16(4, xfIdx, true);
  dv.setFloat64(6, cachedNum, true);
  return makeBiffRecord(0x0006, fPayload);
}

function biffFormulaError(r0, c0, errCode) {
  const fPayload = new Uint8Array(22);
  const dv = new DataView(fPayload.buffer);
  dv.setUint16(0, r0, true);
  dv.setUint16(2, c0, true);
  dv.setUint16(4, 0, true);
  fPayload[6] = 0x02; // error result
  fPayload[8] = errCode;
  dv.setUint16(12, 0xffff, true);
  return makeBiffRecord(0x0006, fPayload);
}

function biffMergedCells(ranges) {
  const p = new Uint8Array(2 + ranges.length * 8);
  const dv = new DataView(p.buffer);
  dv.setUint16(0, ranges.length, true);
  for (let i = 0; i < ranges.length; i += 1) {
    const r = ranges[i];
    dv.setUint16(2 + i * 8, r.r1, true);
    dv.setUint16(4 + i * 8, r.r2, true);
    dv.setUint16(6 + i * 8, r.c1, true);
    dv.setUint16(8 + i * 8, r.c2, true);
  }
  return makeBiffRecord(0x00e5, p);
}

async function workbookToBytes(wb) {
  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf);
}

// ---------------------------------------------------------------------------
// Test 1: Pure BIFF8 (.xls) Reader Unit Tests
// ---------------------------------------------------------------------------

test("biff8-xls-reader decodes SST+CONTINUE flag switch, LABELSST, LABEL, RK, MULRK, NUMBER, BOOLERR, FORMULA+STRING, DATE1904, MERGEDCELLS", () => {
  // Verify RK decoder directly
  assert.equal(decodeRkNumber((42 << 2) | 0x02), 42);
  assert.equal(decodeRkNumber(((-15) << 2) | 0x02), -15);
  assert.equal(decodeRkNumber((1250 << 2) | 0x03), 12.5);

  // Build an SST where string #0 ("Hello " in Latin-1 + "Việt" in UTF-16LE) splits across a CONTINUE record!
  const part1Str = "Hello ";
  const part2Str = "Việt";
  const sstHeader = new Uint8Array(8 + 3 + part1Str.length);
  const sstDv = new DataView(sstHeader.buffer);
  sstDv.setUint32(0, 2, true); // cstTotal
  sstDv.setUint32(4, 1, true); // cstUnique = 1
  sstDv.setUint16(8, part1Str.length + part2Str.length, true); // total char count = 10
  sstHeader[10] = 0x00; // starts as compressed Latin-1
  for (let i = 0; i < part1Str.length; i += 1) {
    sstHeader[11 + i] = part1Str.charCodeAt(i);
  }

  // CONTINUE record switches compression flag to 0x01 (UTF-16LE) for remaining 4 chars "Việt"
  const contPayload = new Uint8Array(1 + part2Str.length * 2);
  const contDv = new DataView(contPayload.buffer);
  contPayload[0] = 0x01; // UTF-16LE flag!
  for (let i = 0; i < part2Str.length; i += 1) {
    contDv.setUint16(1 + i * 2, part2Str.charCodeAt(i), true);
  }

  const xlsBytes = buildSyntheticBiff8Xls({
    date1904: true,
    sstChunks: [makeBiffRecord(0x00fc, sstHeader), makeBiffRecord(0x003c, contPayload)],
    sheets: [
      {
        name: "BiffTest",
        records: [
          biffLabelSst(0, 0, 0),
          biffLabel(0, 1, "Tiêu đề"),
          biffRk(1, 0, (850 << 2) | 0x03), // 8.5
          biffMulRk(1, 1, [
            { rk: (8 << 2) | 0x02 }, // 8
            { rk: (250 << 2) | 0x03 }, // 2.5
          ]),
          biffNumber(2, 0, 44890, 1), // XF[1] = date format
          biffBoolErr(2, 1, 1, false), // true
          biffBoolErr(2, 2, 0x2a, true), // #N/A
          ...biffFormulaString(3, 0, "CachedFormulaText"),
          biffFormulaNum(3, 1, 16.5),
          biffFormulaError(3, 2, 0x2a), // #N/A
          biffMergedCells([{ r1: 0, r2: 2, c1: 0, c2: 0 }]),
        ],
      },
      {
        name: "HiddenRef",
        state: 1,
        records: [biffLabel(0, 0, "HiddenData")],
      },
    ],
  });

  assert.equal(isOle2CfbMagic(xlsBytes), true);
  const wb = readBiff8XlsWorkbook(xlsBytes);
  assert.equal(wb.date1904, true);
  assert.equal(wb.sheets.length, 2);
  assert.equal(wb.sheets[0].name, "BiffTest");
  assert.equal(wb.sheets[1].state, "hidden");

  const r1 = wb.sheets[0].rows.get(1);
  assert.deepEqual(r1.get(1), { kind: "string", value: "Hello Việt" });
  assert.deepEqual(r1.get(2), { kind: "string", value: "Tiêu đề" });

  const r2 = wb.sheets[0].rows.get(2);
  assert.equal(r2.get(1).value, 8.5);
  assert.equal(r2.get(2).value, 8);
  assert.equal(r2.get(3).value, 2.5);

  const r3 = wb.sheets[0].rows.get(3);
  assert.equal(r3.get(1).isDateFmt, true);
  assert.equal(r3.get(1).value, 44890);
  assert.deepEqual(r3.get(2), { kind: "boolean", value: true });
  assert.deepEqual(r3.get(3), { kind: "error", error: "#N/A" });

  const r4 = wb.sheets[0].rows.get(4);
  assert.deepEqual(r4.get(1), { kind: "string", value: "CachedFormulaText" });
  assert.equal(r4.get(2).value, 16.5);
  assert.deepEqual(r4.get(3), { kind: "error", error: "#N/A" });

  assert.deepEqual(wb.sheets[0].mergedCells, [{ startRow: 1, endRow: 3, startCol: 1, endCol: 1 }]);
});

// ---------------------------------------------------------------------------
// Test 2: Archetype 1A - MULTI_ROW_SHIFT_MATRIX (Value 4-row bilingual CN-VN,
// external link formula, #N/A leave date, Hanzi recruiter noise, ghost col 200)
// ---------------------------------------------------------------------------

test("MULTI_ROW_SHIFT_MATRIX handles 4-row Value bilingual CN-VN, external formula cached results, #N/A/0/ON leave dates, and ignores aux/ghost columns", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Value_T11");

  // Header row (Row 2) with 6 days: 2026-11-01..2026-11-06 + right-side aux table + ghost col 200
  const headerRow = ws.getRow(2);
  headerRow.getCell(1).value = "STT";
  headerRow.getCell(2).value = "工号 / Mã NV";
  headerRow.getCell(3).value = "姓名 / Họ tên";
  headerRow.getCell(4).value = "招聘 / Người tuyển";
  headerRow.getCell(5).value = "入职 / Ngày vào";
  headerRow.getCell(6).value = "离职 / Ngày nghỉ";
  headerRow.getCell(7).value = "项目 / Loại công";
  for (let d = 1; d <= 6; d += 1) {
    headerRow.getCell(7 + d).value = new Date(Date.UTC(2026, 10, d));
  }
  // Auxiliary lookup table to the right of date columns (cols 16..18) + ghost col 200
  headerRow.getCell(16).value = "Bảng tra hệ số";
  headerRow.getCell(17).value = "999";
  headerRow.getCell(200).value = "GhostColBeyond160";

  // Worker 1 (4-row block: rows 3..6), leave_date = #N/A formula error, external link formula in day 1
  const w1 = [
    [1, "'VST00015169", "'Nguyen Van Test A 张三", "ANH HR1", "01/10/2026", { formula: "VLOOKUP(B3,Aux!A:B,2,0)", result: { error: "#N/A" } }, "白班 / Ca ngày 100%", { formula: "+[1]DLNS!A1", result: 8 }, 8, 8, 8, 8, 0],
    ["", "", "", "正式工", "", "", "夜班 / Ca đêm 130%", 0, 0, 0, 0, 0, 8],
    ["", "", "", "", "", "", "平时加班 / TC ngày 150%", 2, 2, 0, 0, 0, 0],
    ["", "", "", "", "", "", "餐补 / Suất ăn", 1, 1, 1, 1, 1, 1],
  ];
  w1.forEach((vals, idx) => {
    const r = ws.getRow(3 + idx);
    vals.forEach((v, cIdx) => {
      r.getCell(cIdx + 1).value = v;
    });
    // Put deceptive huge number in aux table col 17 & ghost col 200 to verify they are ignored!
    r.getCell(17).value = 9999;
    r.getCell(200).value = 8888;
  });

  // Worker 2 (4-row block: rows 7..10), leave_date = "ON", recruiter = "Hải HR1", leave code "P" on day 5
  const w2 = [
    [2, "VST00015170", "Tran Thi Test B", "Hải HR1", new Date(Date.UTC(2026, 9, 15)), "ON", "Ca ngày 100%", 8, 8, 8, 8, "P", 0],
    ["", "", "", "离职", "", "", "TC đêm 200%", 0, 0, 0, 0, 0, 4],
    ["", "", "", "", "", "", "CN ngày 200%", 0, 0, 0, 0, 0, 8],
    ["", "", "", "", "", "", "Suất ăn", 1, 1, 1, 1, 0, 1],
  ];
  w2.forEach((vals, idx) => {
    const r = ws.getRow(7 + idx);
    vals.forEach((v, cIdx) => {
      r.getCell(cIdx + 1).value = v;
    });
  });

  // Footer row
  ws.getRow(11).getCell(3).value = "Tổng cộng";
  ws.getRow(11).getCell(8).value = 999;

  const bytes = await workbookToBytes(wb);

  const inspected = await inspectFactoryBccWorkbook(bytes, "Value_T11.xlsx", {
    target_period_month: "2026-11",
  });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.detected_archetype, "MULTI_ROW_SHIFT_MATRIX");
  assert.equal(inspected.proposed_config.columns.date_col_start, 8);
  assert.equal(inspected.proposed_config.columns.date_col_end, 13);
  assert.deepEqual(inspected.detected_date_range, {
    start_date: "2026-11-01",
    end_date: "2026-11-06",
  });
  // Hanzi noise ("正式工", "离职") MUST be filtered out of distinct_recruiters!
  const recLabels = inspected.distinct_recruiters.map((r) => r.raw_label).sort();
  assert.deepEqual(recLabels, ["ANH HR1", "Hải HR1"]);

  const parsed = await parseFactoryBccWorkbook(bytes, "Value_T11.xlsx", inspected.proposed_config, {
    target_period_month: "2026-11",
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.total_workers, 2);

  const r1 = parsed.rows[0];
  assert.equal(r1.employee_code_raw, "VST00015169");
  assert.equal(r1.worker_name_raw, "Nguyen Van Test A"); // stripped leading ' and Hanzi 张三
  assert.equal(r1.recruiter_raw, "ANH HR1");
  assert.equal(r1.join_date_iso, "2026-10-01");
  assert.equal(r1.leave_date_iso, null); // #N/A treated as active without error!
  assert.equal(r1.is_currently_working, true);
  assert.equal(r1.regular_day_100_h, 40);
  assert.equal(r1.regular_night_130_h, 8);
  assert.equal(r1.ot_day_150_h, 4);
  assert.equal(r1.meal_count, 6);
  assert.equal(r1.total_hours, 52);
  assert.equal(r1.total_workdays, 6);
  assert.equal(r1.daily_breakdown_json["2026-11-01"].regular_day, 8);
  assert.equal(r1.daily_breakdown_json["2026-11-01"].ot_150, 2);

  const r2 = parsed.rows[1];
  assert.equal(r2.leave_date_iso, null); // "ON" treated as active
  assert.equal(r2.regular_day_100_h, 32);
  assert.equal(r2.ot_night_200_h, 4);
  assert.equal(r2.sunday_day_200_h, 8);
  assert.equal(r2.meal_count, 5);
  assert.equal(r2.daily_breakdown_json["2026-11-05"].leave_code, "P");
});

// ---------------------------------------------------------------------------
// Test 3: Archetype 1B - Shinsung 9-row binary .xls (BIFF8) + cross-month
// 26/11..26/12 + CCCD embedded in worker_name -> SHA-256 ZERO raw leak!
// ---------------------------------------------------------------------------

test("Binary .xls BIFF8 Shinsung 9-row matrix with cross-month 26/11..26/12, meal_count, and zero-leak CCCD-in-name hashing", async () => {
  const syntheticCccd = "034099000123";
  const expectedHash = sha256(syntheticCccd);

  // Build synthetic Shinsung 9-row .xls (5 cross-month dates: 26/11, 27/11, 28/11, 01/12, 26/12)
  const records = [
    // Header row 0 (Excel row 1)
    biffLabel(0, 0, "STT"),
    biffLabel(0, 1, "Mã NV"),
    biffLabel(0, 2, "Họ tên"),
    biffLabel(0, 3, "Người tuyển"),
    biffLabel(0, 4, "Ngày nghỉ"),
    biffLabel(0, 5, "Loại công"),
    biffLabel(0, 6, "26/11"),
    biffLabel(0, 7, "27/11"),
    biffLabel(0, 8, "28/11"),
    biffLabel(0, 9, "01/12"),
    biffLabel(0, 10, "26/12"),
  ];

  // Worker 1 occupies 9 rows (rows 1..9 -> Excel rows 2..10), with embedded synthetic CCCD in worker_name!
  const shinsungShiftRows = [
    ["Ca ngày 100%", [8, 8, 8, 8, 8]],
    ["Ca đêm 130%", [0, 0, 0, 0, 0]],
    ["TC ngày 150%", [2, 2, 0, 1.5, 0]],
    ["TC đêm 200%", [0, 0, 0, 0, 2]],
    ["CN ngày 200%", [0, 0, 8, 0, 0]],
    ["CN đêm 270%", [0, 0, 0, 0, 0]],
    ["Lễ ngày 300%", [0, 0, 0, 0, 0]],
    ["PC đêm 30%", [0, 0, 0, 0, 4]],
    ["Suất ăn", [1, 1, 1, 1, 1]],
  ];

  records.push(
    biffRk(1, 0, (1 << 2) | 0x02),
    biffLabel(1, 1, "W22603520"),
    biffLabel(1, 2, `Le Van Synthetic (${syntheticCccd})`),
    biffLabel(1, 3, "Thủy HR"),
    biffRk(1, 4, (0 << 2) | 0x02), // leave_date = 0 -> active!
    biffMergedCells([
      { r1: 1, r2: 9, c1: 0, c2: 0 },
      { r1: 1, r2: 9, c1: 1, c2: 1 },
      { r1: 1, r2: 9, c1: 2, c2: 2 },
    ]),
  );

  shinsungShiftRows.forEach(([label, vals], idx) => {
    const r0 = 1 + idx;
    records.push(biffLabel(r0, 5, label));
    vals.forEach((v, dIdx) => {
      if (v > 0) records.push(biffNumber(r0, 6 + dIdx, v));
    });
  });

  const xlsBytes = buildSyntheticBiff8Xls({
    date1904: false,
    sheets: [{ name: "Shinsung_T12", records }],
  });

  const inspected = await inspectFactoryBccWorkbook(xlsBytes, "Shinsung_BHflex.xls", {
    target_period_month: "2026-12",
  });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.file_ext, "xls");
  assert.equal(inspected.detected_archetype, "MULTI_ROW_SHIFT_MATRIX");
  assert.deepEqual(inspected.detected_date_range, {
    start_date: "2026-11-26",
    end_date: "2026-12-26",
  });

  // ZERO-LEAK ASSERTION on inspect output!
  const inspectJson = JSON.stringify(inspected);
  assert.equal(inspectJson.includes(syntheticCccd), false, "Raw CCCD MUST NEVER appear in inspect output!");
  assert.equal(inspectJson.includes("***0123"), true);

  const parsed = await parseFactoryBccWorkbook(xlsBytes, "Shinsung_BHflex.xls", inspected.proposed_config, {
    target_period_month: "2026-12",
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.file_ext, "xls");
  assert.equal(parsed.total_workers, 1);

  // ZERO-LEAK ASSERTION on full parse output!
  const parseJson = JSON.stringify(parsed);
  assert.equal(parseJson.includes(syntheticCccd), false, "Raw CCCD MUST NEVER appear in parse output!");

  const w = parsed.rows[0];
  assert.equal(w.employee_code_raw, "W22603520");
  assert.equal(w.worker_name_raw, "Le Van Synthetic");
  assert.equal(w.extracted_cccd_hash, expectedHash);
  assert.equal(w.cccd_masked, "***0123");
  assert.equal(w.leave_date_iso, null);
  assert.equal(w.is_currently_working, true);
  assert.equal(w.regular_day_100_h, 40);
  assert.equal(w.ot_day_150_h, 5.5);
  assert.equal(w.ot_night_200_h, 2);
  assert.equal(w.sunday_day_200_h, 8);
  assert.equal(w.night_allowance_30_h, 4);
  assert.equal(w.meal_count, 5);
  assert.equal(w.total_hours, 55.5);
  assert.equal(w.daily_breakdown_json["2026-11-26"].regular_day, 8);
  assert.equal(w.daily_breakdown_json["2026-12-26"].ot_200, 2);
});

// ---------------------------------------------------------------------------
// Test 4: Excel Year-1900 Date Bug Recovery (1900-01-26..1900-02-02)
// ---------------------------------------------------------------------------

test("Repairs Excel year-1900 date bug (1900-01-26..1900-02-02) using target_period_month", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("ARP_T12");

  const hdr = ws.getRow(1);
  hdr.getCell(1).value = "Mã NV";
  hdr.getCell(2).value = "Họ tên";
  hdr.getCell(3).value = "Loại công";
  // Classic Excel bug: cell formatted as date from integer 26, then =prev+1 across month boundary!
  const buggyDates = [
    new Date(Date.UTC(1900, 0, 26)), // 1900-01-26 -> 2026-11-26
    new Date(Date.UTC(1900, 0, 27)), // 1900-01-27 -> 2026-11-27
    new Date(Date.UTC(1900, 0, 28)), // 1900-01-28 -> 2026-11-28
    new Date(Date.UTC(1900, 0, 29)), // 1900-01-29 -> 2026-11-29
    new Date(Date.UTC(1900, 0, 30)), // 1900-01-30 -> 2026-11-30
    new Date(Date.UTC(1900, 1, 1)),  // 1900-02-01 -> 2026-12-01
    new Date(Date.UTC(1900, 1, 2)),  // 1900-02-02 -> 2026-12-02
  ];
  buggyDates.forEach((dt, i) => {
    hdr.getCell(4 + i).value = dt;
  });

  ws.addRow(["ARP001", "Pham Van BugFix", "Ca ngày 100%", 8, 8, 8, 8, 8, 8, 8]);
  ws.addRow(["", "", "TC ngày 150%", 2, 0, 0, 0, 0, 2, 0]);

  const bytes = await workbookToBytes(wb);
  const inspected = await inspectFactoryBccWorkbook(bytes, "ARP_1900_bug.xlsx", {
    target_period_month: "2026-12",
  });
  assert.equal(inspected.ok, true);
  assert.deepEqual(inspected.detected_date_range, {
    start_date: "2026-11-26",
    end_date: "2026-12-02",
  });

  const parsed = await parseFactoryBccWorkbook(bytes, "ARP_1900_bug.xlsx", inspected.proposed_config, {
    target_period_month: "2026-12",
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.rows.length, 1);
  assert.deepEqual(Object.keys(parsed.rows[0].daily_breakdown_json), [
    "2026-11-26",
    "2026-11-27",
    "2026-11-28",
    "2026-11-29",
    "2026-11-30",
    "2026-12-01",
    "2026-12-02",
  ]);
  assert.equal(parsed.rows[0].regular_day_100_h, 56);
  assert.equal(parsed.rows[0].ot_day_150_h, 4);
});

// ---------------------------------------------------------------------------
// Test 5: Archetype 3 - DAILY_TRIPLE_COL_MATRIX (Partron 20/10..19/11, 3 cols/date)
// ---------------------------------------------------------------------------

test("DAILY_TRIPLE_COL_MATRIX (Partron 20/10..19/11) auto-detects 3 cols/date, splits regular/OT/night/Sunday, and tracks leave codes", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Partron_T11");

  const r1 = ws.getRow(1);
  const r2 = ws.getRow(2);
  r1.getCell(1).value = "STT";
  r1.getCell(2).value = "Mã NV";
  r1.getCell(3).value = "Họ tên";
  r1.getCell(4).value = "Người tuyển";

  // 4 dates across cycle 20/10..19/11 (note: 2026-10-25 is a Sunday!)
  const dates = ["20/10", "25/10", "01/11", "19/11"];
  dates.forEach((dStr, idx) => {
    const baseCol = 5 + idx * 3;
    r1.getCell(baseCol).value = dStr;
    r2.getCell(baseCol).value = "Giờ vào";
    r2.getCell(baseCol + 1).value = "Giờ về";
    r2.getCell(baseCol + 2).value = "Giờ làm việc";
  });

  // Worker 1:
  // - 20/10 (Tue): 08:00-19:00, 10h -> 8h regular_day + 2h ot_day
  // - 25/10 (Sun): 08:00-17:00, 8h -> 8h sunday_day_200_h
  // - 01/11 (Sun): P (leave)
  // - 19/11 (Thu): 20:00-07:00, 10h -> 8h regular_night + 2h ot_night_200_h
  ws.addRow([
    1,
    "PT26001",
    "Hoang Thi Partron",
    "LONG HR1",
    "08:00", "19:00", 10,
    "08:00", "17:00", 8,
    "P", "", "P",
    "20:00", "07:00", 10,
  ]);

  const bytes = await workbookToBytes(wb);
  const inspected = await inspectFactoryBccWorkbook(bytes, "Partron_T11.xlsx", {
    target_period_month: "2026-11",
  });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.detected_archetype, "DAILY_TRIPLE_COL_MATRIX");
  assert.equal(inspected.proposed_config.columns.cols_per_date, 3);
  assert.deepEqual(inspected.detected_date_range, {
    start_date: "2026-10-20",
    end_date: "2026-11-19",
  });

  const parsed = await parseFactoryBccWorkbook(bytes, "Partron_T11.xlsx", inspected.proposed_config, {
    target_period_month: "2026-11",
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.total_workers, 1);

  const w = parsed.rows[0];
  assert.equal(w.employee_code_raw, "PT26001");
  assert.equal(w.regular_day_100_h, 8);
  assert.equal(w.ot_day_150_h, 2);
  assert.equal(w.sunday_day_200_h, 8);
  assert.equal(w.regular_night_130_h, 8);
  assert.equal(w.ot_night_200_h, 2);
  assert.equal(w.total_hours, 28);
  assert.equal(w.daily_breakdown_json["2026-11-01"].leave_code, "P");
});

// ---------------------------------------------------------------------------
// Test 6: Archetype 4 - FLAT_SUMMARY_ROW (Haesung 2-row header + schema_v1 13 cols)
// ---------------------------------------------------------------------------

test("FLAT_SUMMARY_ROW parses Haesung 2-row header with dedicated CCCD column (zero leak)", async () => {
  const synthCccd = "001098000456";
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Haesung_T11");

  // 2-row header (Row 1 parent groups, Row 2 subheaders)
  ws.getRow(1).values = [
    ,
    "STT",
    "Mã NV",
    "Họ tên",
    "CCCD",
    "Người tuyển",
    "Ngày nghỉ",
    "Giờ làm việc",
    "",
    "Tăng ca",
    "",
    "Chủ nhật",
    "",
    "Suất ăn",
  ];
  ws.getRow(2).values = [
    ,
    "",
    "",
    "",
    "",
    "",
    "",
    "100%",
    "130%",
    "150%",
    "TC đêm 200%",
    "200%",
    "270%",
    "",
  ];
  ws.addRow([1, "HS1001", "Vu Van Haesung", `'${synthCccd}`, "NAM HR1", "#N/A", 160, 16, 24, 8, 16, 8, 22]);

  const bytes = await workbookToBytes(wb);
  const inspected = await inspectFactoryBccWorkbook(bytes, "Haesung_T11.xlsx");
  assert.equal(inspected.ok, true);
  assert.equal(inspected.detected_archetype, "FLAT_SUMMARY_ROW");
  assert.equal(JSON.stringify(inspected).includes(synthCccd), false);

  const parsed = await parseFactoryBccWorkbook(bytes, "Haesung_T11.xlsx", inspected.proposed_config);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.total_workers, 1);
  assert.equal(JSON.stringify(parsed).includes(synthCccd), false);

  const w = parsed.rows[0];
  assert.equal(w.extracted_cccd_hash, sha256(synthCccd));
  assert.equal(w.cccd_masked, "***0456");
  assert.equal(w.leave_date_iso, null);
  assert.equal(w.regular_day_100_h, 160);
  assert.equal(w.regular_night_130_h, 16);
  assert.equal(w.ot_day_150_h, 24);
  assert.equal(w.ot_night_200_h, 8);
  assert.equal(w.sunday_day_200_h, 16);
  assert.equal(w.sunday_night_270_h, 8);
  assert.equal(w.meal_count, 22);
  assert.equal(w.total_hours, 232);
});

test("FLAT_SUMMARY_ROW stays 100% backward-compatible with schema_v1 13 columns and skips Huong_Dan / HD guide / footer", async () => {
  const wb = new ExcelJS.Workbook();
  const guide = wb.addWorksheet("Huong_Dan");
  guide.addRow(["Hướng dẫn nhập file mẫu"]);

  const ws = wb.addWorksheet("Bang_Cong_Chuan");
  ws.addRow([
    "STT",
    "Công ty",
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
    "Ghi chú / Hệ số quy đổi",
  ]);
  ws.addRow(["HD", "VD: Jahwa", "VD: Nguyễn Văn A", "01/10/2026", "ON", 0, 22, 2, 0, 24, 192, "ANH HR1", "Mẫu"]);
  ws.addRow([1, "Jahwa", "Do Van SchemaV1", "05/10/2026", "ON", 2, 20, 2, 1, 23, 184, "Toàn HR1", "OK"]);
  ws.addRow(["", "", "Tổng cộng", "", "", "", "", "", "", 23, 184, "", ""]);

  const bytes = await workbookToBytes(wb);
  const inspected = await inspectFactoryBccWorkbook(bytes, "schema_v1.xlsx");
  assert.equal(inspected.ok, true);
  assert.equal(inspected.selected_sheet_name, "Bang_Cong_Chuan");
  assert.equal(inspected.detected_archetype, "FLAT_SUMMARY_ROW");

  const parsed = await parseFactoryBccWorkbook(bytes, "schema_v1.xlsx", inspected.proposed_config);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.total_workers, 1);
  const w = parsed.rows[0];
  assert.equal(w.worker_name_raw, "Do Van SchemaV1");
  assert.equal(w.company_raw, "Jahwa");
  assert.equal(w.recruiter_raw, "Toàn HR1");
  assert.equal(w.join_date_iso, "2026-10-05");
  assert.equal(w.leave_date_iso, null);
  assert.equal(w.total_workdays, 23);
  assert.equal(w.total_hours, 184);
});

// ---------------------------------------------------------------------------
// Test 7: Archetype 2 - DAILY_PUNCH_LOG Streaming Benchmark (25,000 rows < 3s!)
// ---------------------------------------------------------------------------

test("DAILY_PUNCH_LOG streaming benchmark aggregates 25,000 punch rows (1,000 workers × 25 days) in < 3s", async () => {
  // Build 25,000-row .xlsx using streaming WorkbookWriter so fixture generation is also fast
  const chunks = [];
  const sink = new PassThrough();
  sink.on("data", (chunk) => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    sink.on("end", resolve);
    sink.on("error", reject);
  });

  const writer = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: sink,
    useSharedStrings: true,
    useStyles: false,
  });
  const ws = writer.addWorksheet("DKT_PunchLog");
  ws.addRow(["Mã NV", "Họ tên", "Người tuyển", "Ngày làm việc", "Ca làm việc", "Giờ làm việc", "Tăng ca"]).commit();

  const workerCount = 1_000;
  const daysCount = 25;
  for (let w = 1; w <= workerCount; w += 1) {
    const empCode = `DKT${String(w).padStart(5, "0")}`;
    const name = `Worker Synth ${w}`;
    const rec = w % 2 === 0 ? "ANH HR1" : "ANH HR3";
    for (let d = 1; d <= daysCount; d += 1) {
      const dateStr = `2026-11-${String(d).padStart(2, "0")}`;
      ws.addRow([empCode, name, rec, dateStr, d % 5 === 0 ? "Ca đêm" : "Ca ngày", 8, 1]).commit();
    }
  }
  await writer.commit();
  await finished;
  const bytes = new Uint8Array(Buffer.concat(chunks));

  // Inspect first ~25 rows
  const inspected = await inspectFactoryBccWorkbook(bytes, "DKT_25k.xlsx", {
    target_period_month: "2026-11",
  });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.detected_archetype, "DAILY_PUNCH_LOG");

  // Full streaming parse + benchmark
  const t0 = performance.now();
  const parsed = await parseFactoryBccWorkbook(bytes, "DKT_25k.xlsx", inspected.proposed_config, {
    target_period_month: "2026-11",
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(parsed.ok, true);
  assert.equal(parsed.total_source_rows_scanned, workerCount * daysCount + 1);
  assert.equal(parsed.total_workers, workerCount);
  assert.deepEqual(parsed.detected_date_range, {
    start_date: "2026-11-01",
    end_date: "2026-11-25",
  });
  // Each worker worked 25 days × (8h regular/sunday + 1h OT/sunday) = 225h
  assert.equal(parsed.rows[0].total_hours, 225);
  assert.equal(parsed.rows[0].total_workdays, 25);
  assert.ok(
    elapsedMs < 3000,
    `Expected streaming 25,000 rows to finish in < 3000ms, actual: ${elapsedMs.toFixed(1)}ms`,
  );
});

// ---------------------------------------------------------------------------
// Test 8: Shift Label Classifier + Validation / Size Guardrails
// ---------------------------------------------------------------------------

test("classifyShiftLabel & file guardrails (0-byte, >15MB, invalid format)", async () => {
  assert.equal(classifyShiftLabel("白班 / Ca ngày 100%"), "regular_day_100_h");
  assert.equal(classifyShiftLabel("夜班 / Ca đêm 130%"), "regular_night_130_h");
  assert.equal(classifyShiftLabel("TC ngày 150%"), "ot_day_150_h");
  assert.equal(classifyShiftLabel("TC đêm 150%"), "ot_night_150_h");
  assert.equal(classifyShiftLabel("TC đêm 200%"), "ot_night_200_h");
  assert.equal(classifyShiftLabel("CN ngày 200%"), "sunday_day_200_h");
  assert.equal(classifyShiftLabel("CN đêm 270%"), "sunday_night_270_h");
  assert.equal(classifyShiftLabel("Lễ ngày 300%"), "holiday_day_300_h");
  assert.equal(classifyShiftLabel("Lễ đêm 390%"), "holiday_night_390_h");
  assert.equal(classifyShiftLabel("PC đêm 30%"), "night_allowance_30_h");
  assert.equal(classifyShiftLabel("Suất ăn"), "meal_count");

  const emptyRes = await inspectFactoryBccWorkbook(new Uint8Array(0), "empty.xlsx");
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.error_code, "FILE_EMPTY");

  const oversized = new Uint8Array(FACTORY_BCC_MAX_FILE_BYTES + 1);
  const bigRes = await inspectFactoryBccWorkbook(oversized, "too-big.xlsx");
  assert.equal(bigRes.ok, false);
  assert.equal(bigRes.error_code, "FILE_TOO_LARGE");

  const bogus = await inspectFactoryBccWorkbook(new TextEncoder().encode("not an excel file"), "bad.xlsx");
  assert.equal(bogus.ok, false);
  assert.equal(bogus.error_code, "UNSUPPORTED_FORMAT");
});

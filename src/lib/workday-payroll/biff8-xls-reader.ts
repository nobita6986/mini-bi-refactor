/**
 * Pure TypeScript, zero-dependency, memory-bounded CFB (OLE2) + BIFF8 (.xls) binary workbook reader.
 *
 * Security & safety invariants:
 * - Zero extra npm packages; zero formula evaluation; zero prototype pollution (uses Map everywhere).
 * - Hard caps on file bytes, FAT/MiniFAT chain length (cycle-safe), rows, columns, and sheets.
 * - Supports: BOUNDSHEET, CODEPAGE, DATE1904, FORMAT, XF, SST + CONTINUE (with BIFF8 mid-string
 *   compression flag switching), LABELSST, LABEL, RSTRING, RK, MULRK, NUMBER, BOOLERR,
 *   FORMULA + STRING cached results, and MERGEDCELLS.
 */

export const BIFF8_DEFAULT_MAX_FILE_BYTES = 15 * 1024 * 1024;
export const BIFF8_DEFAULT_MAX_ROWS = 250_000;
export const BIFF8_DEFAULT_MAX_COLS = 160;
export const BIFF8_DEFAULT_MAX_SHEETS = 64;

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;

// Special CFB sector markers
const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;

// BIFF8 record IDs
const REC_BOF = 0x0809;
const REC_EOF = 0x000a;
const REC_DATEMODE = 0x0022;
const REC_CONTINUE = 0x003c;
const REC_CODEPAGE = 0x0042;
const REC_BOUNDSHEET = 0x0085;
const REC_MULRK = 0x00bd;
const REC_RSTRING = 0x00d6;
const REC_XF = 0x00e0;
const REC_MERGEDCELLS = 0x00e5;
const REC_SST = 0x00fc;
const REC_LABELSST = 0x00fd;
const REC_FORMULA = 0x0006;
const REC_NUMBER = 0x0203;
const REC_LABEL = 0x0204;
const REC_BOOLERR = 0x0205;
const REC_STRING = 0x0207;
const REC_RK = 0x027e;
const REC_FORMAT = 0x041e;

const BUILTIN_DATE_FMT_IDS = new Set<number>([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51,
  52, 53, 54, 55, 56, 57, 58,
]);

const EXCEL_ERROR_MAP = new Map<number, string>([
  [0x00, "#NULL!"],
  [0x07, "#DIV/0!"],
  [0x0f, "#VALUE!"],
  [0x17, "#REF!"],
  [0x1d, "#NAME?"],
  [0x24, "#NUM!"],
  [0x2a, "#N/A"],
  [0x2b, "#GETTING_DATA"],
]);

export type Biff8CellValue =
  | { kind: "string"; value: string }
  | { kind: "number"; value: number; isDateFmt: boolean; numFmtId: number }
  | { kind: "boolean"; value: boolean }
  | { kind: "error"; error: string };

export type Biff8MergedRange = {
  startRow: number; // 1-based inclusive
  endRow: number; // 1-based inclusive
  startCol: number; // 1-based inclusive
  endCol: number; // 1-based inclusive
};

export type Biff8Sheet = {
  index: number; // 0-based
  name: string;
  state: "visible" | "hidden" | "veryHidden";
  rowCount: number;
  maxRow: number;
  maxCol: number;
  /** Sparse map: 1-based row number -> Map<1-based col number, Biff8CellValue> */
  rows: Map<number, Map<number, Biff8CellValue>>;
  mergedCells: Biff8MergedRange[];
};

export type Biff8Workbook = {
  date1904: boolean;
  codepage: number;
  sheets: Biff8Sheet[];
  truncatedRows: boolean;
  truncatedCols: boolean;
};

export type Biff8ReadOptions = {
  maxFileBytes?: number;
  maxRows?: number;
  maxCols?: number;
  maxSheets?: number;
  /** Optional 1-based row limit per sheet (useful for fast preview/inspection). */
  previewMaxRows?: number;
  /** Optional target sheet name; if set, other sheets are skipped (metadata still listed). */
  targetSheetName?: string | null;
};

export function isOle2CfbMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < OLE2_MAGIC.length) return false;
  for (let i = 0; i < OLE2_MAGIC.length; i += 1) {
    if (bytes[i] !== OLE2_MAGIC[i]) return false;
  }
  return true;
}

export function decodeRkNumber(rk: number): number {
  const isDiv100 = (rk & 0x01) !== 0;
  const isInt = (rk & 0x02) !== 0;
  let value: number;
  if (isInt) {
    // Arithmetic right shift preserves sign for 30-bit signed int
    value = rk >> 2;
  } else {
    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setUint32(0, 0, true);
    view.setUint32(4, (rk & 0xfffffffc) >>> 0, true);
    value = view.getFloat64(0, true);
  }
  return isDiv100 ? value / 100 : value;
}

export function isDateNumberFormat(numFmtId: number, customFormats: Map<number, string>): boolean {
  if (BUILTIN_DATE_FMT_IDS.has(numFmtId)) return true;
  const fmt = customFormats.get(numFmtId);
  if (!fmt) return false;
  // Strip quoted literals, escaped chars, and bracketed locale/color tokens like [$-42A] or [Red]
  const stripped = fmt
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[[^\]]*\]/g, "")
    .toLowerCase();
  return /[ymdhs]/.test(stripped);
}

// ---------------------------------------------------------------------------
// CFB / OLE2 Container Extractor
// ---------------------------------------------------------------------------

type CfbDirectoryEntry = {
  name: string;
  objectType: number; // 0=unknown, 1=storage, 2=stream, 5=root
  startSector: number;
  streamSize: number;
};

function extractWorkbookStreamFromCfb(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < 512) {
    throw new Error("Invalid .xls CFB container: file shorter than 512-byte header.");
  }
  if (!isOle2CfbMagic(bytes)) {
    throw new Error("Invalid .xls CFB container: missing OLE2 magic signature.");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const byteOrder = view.getUint16(28, true);
  if (byteOrder !== 0xfffe) {
    throw new Error("Invalid .xls CFB container: unexpected byte order marker.");
  }

  const sectorShift = view.getUint16(30, true);
  if (sectorShift !== 9 && sectorShift !== 12) {
    throw new Error(`Unsupported .xls CFB sector shift: ${sectorShift}.`);
  }
  const sectorSize = 1 << sectorShift;

  const miniSectorShift = view.getUint16(32, true);
  if (miniSectorShift < 4 || miniSectorShift > sectorShift) {
    throw new Error(`Unsupported .xls CFB mini-sector shift: ${miniSectorShift}.`);
  }
  const miniSectorSize = 1 << miniSectorShift;

  const firstDirSector = view.getUint32(48, true);
  const miniStreamCutoff = view.getUint32(56, true);
  const firstMiniFatSector = view.getUint32(60, true);
  const numMiniFatSectors = view.getUint32(64, true);
  const firstDifatSector = view.getUint32(68, true);
  const numDifatSectors = view.getUint32(72, true);

  const totalSectors = Math.floor((bytes.byteLength - sectorSize) / sectorSize);
  if (totalSectors <= 0) {
    throw new Error("Invalid .xls CFB container: no data sectors.");
  }

  const sectorOffset = (sectorId: number): number => {
    const off = (sectorId + 1) * sectorSize;
    if (sectorId < 0 || off < sectorSize || off + sectorSize > bytes.byteLength) {
      throw new Error(`Invalid .xls CFB sector index: ${sectorId}.`);
    }
    return off;
  };

  // 1. Collect FAT sector indices from 109 inline DIFAT entries + DIFAT chain
  const fatSectorIds: number[] = [];
  for (let i = 0; i < 109; i += 1) {
    const sid = view.getUint32(76 + i * 4, true);
    if (sid !== FREESECT && sid !== ENDOFCHAIN && sid < totalSectors) {
      fatSectorIds.push(sid);
    }
  }

  let difatSec = firstDifatSector;
  const visitedDifat = new Set<number>();
  const maxDifatHops = Math.min(numDifatSectors + 2, 1024);
  const entriesPerDifat = sectorSize / 4 - 1;
  while (
    difatSec !== ENDOFCHAIN &&
    difatSec !== FREESECT &&
    visitedDifat.size < maxDifatHops
  ) {
    if (visitedDifat.has(difatSec) || difatSec >= totalSectors) break;
    visitedDifat.add(difatSec);
    const off = sectorOffset(difatSec);
    for (let i = 0; i < entriesPerDifat; i += 1) {
      const sid = view.getUint32(off + i * 4, true);
      if (sid !== FREESECT && sid !== ENDOFCHAIN && sid < totalSectors) {
        fatSectorIds.push(sid);
      }
    }
    difatSec = view.getUint32(off + entriesPerDifat * 4, true);
  }

  if (fatSectorIds.length === 0) {
    throw new Error("Invalid .xls CFB container: empty FAT table.");
  }

  // 2. Assemble FAT array
  const entriesPerSector = sectorSize / 4;
  const fat = new Uint32Array(fatSectorIds.length * entriesPerSector);
  for (let f = 0; f < fatSectorIds.length; f += 1) {
    const off = sectorOffset(fatSectorIds[f]);
    for (let i = 0; i < entriesPerSector; i += 1) {
      fat[f * entriesPerSector + i] = view.getUint32(off + i * 4, true);
    }
  }

  const readRegularChain = (startSector: number, expectedSize?: number): Uint8Array => {
    const sectors: number[] = [];
    const seen = new Set<number>();
    let cur = startSector;
    const maxSectors =
      expectedSize !== undefined
        ? Math.min(Math.ceil(expectedSize / sectorSize) + 2, totalSectors + 1)
        : totalSectors + 1;

    while (
      cur !== ENDOFCHAIN &&
      cur !== FREESECT &&
      cur !== FATSECT &&
      cur !== DIFSECT &&
      sectors.length < maxSectors
    ) {
      if (seen.has(cur) || cur >= totalSectors) {
        throw new Error(`Invalid or cyclic FAT chain at sector ${cur}.`);
      }
      seen.add(cur);
      sectors.push(cur);
      cur = cur < fat.length ? fat[cur] : ENDOFCHAIN;
    }

    const rawLen = sectors.length * sectorSize;
    const outLen = expectedSize !== undefined ? Math.min(expectedSize, rawLen) : rawLen;
    const out = new Uint8Array(outLen);
    let written = 0;
    for (const sid of sectors) {
      if (written >= outLen) break;
      const off = sectorOffset(sid);
      const copyLen = Math.min(sectorSize, outLen - written);
      out.set(bytes.subarray(off, off + copyLen), written);
      written += copyLen;
    }
    return out;
  };

  // 3. Parse Directory Entries
  const dirBytes = readRegularChain(firstDirSector);
  const dirView = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
  const dirCount = Math.floor(dirBytes.byteLength / 128);
  const entries: CfbDirectoryEntry[] = [];

  for (let i = 0; i < dirCount; i += 1) {
    const base = i * 128;
    const objectType = dirBytes[base + 66];
    if (objectType === 0) continue;
    const nameByteLen = dirView.getUint16(base + 64, true);
    const charCount = Math.min(Math.max(0, Math.floor(nameByteLen / 2) - 1), 31);
    let name = "";
    for (let c = 0; c < charCount; c += 1) {
      const code = dirView.getUint16(base + c * 2, true);
      if (code === 0) break;
      name += String.fromCharCode(code);
    }
    const startSector = dirView.getUint32(base + 116, true);
    const sizeLow = dirView.getUint32(base + 120, true);
    const sizeHigh = sectorShift === 12 ? dirView.getUint32(base + 124, true) : 0;
    const streamSize = sizeHigh * 0x100000000 + sizeLow;
    entries.push({ name, objectType, startSector, streamSize });
  }

  const rootEntry = entries.find((e) => e.objectType === 5) ?? null;
  const workbookEntry =
    entries.find(
      (e) =>
        e.objectType === 2 &&
        (e.name.toLowerCase() === "workbook" || e.name.toLowerCase() === "book"),
    ) ?? null;

  if (!workbookEntry) {
    throw new Error("Invalid .xls CFB container: missing 'Workbook' or 'Book' stream.");
  }
  if (workbookEntry.streamSize === 0 || workbookEntry.streamSize > bytes.byteLength * 2) {
    throw new Error("Invalid .xls CFB container: workbook stream size out of bounds.");
  }

  // 4. Read from MiniStream if smaller than miniStreamCutoff
  if (workbookEntry.streamSize < miniStreamCutoff && rootEntry && rootEntry.streamSize > 0) {
    const miniStream = readRegularChain(rootEntry.startSector, rootEntry.streamSize);
    const miniFatBytes =
      firstMiniFatSector !== ENDOFCHAIN && numMiniFatSectors > 0
        ? readRegularChain(firstMiniFatSector, numMiniFatSectors * sectorSize)
        : new Uint8Array(0);
    const miniFatView = new DataView(
      miniFatBytes.buffer,
      miniFatBytes.byteOffset,
      miniFatBytes.byteLength,
    );
    const miniFatCount = Math.floor(miniFatBytes.byteLength / 4);
    const miniFat = new Uint32Array(miniFatCount);
    for (let i = 0; i < miniFatCount; i += 1) {
      miniFat[i] = miniFatView.getUint32(i * 4, true);
    }

    const totalMiniSectors = Math.floor(miniStream.byteLength / miniSectorSize);
    const out = new Uint8Array(workbookEntry.streamSize);
    const seen = new Set<number>();
    let cur = workbookEntry.startSector;
    let written = 0;
    const maxMini = Math.ceil(workbookEntry.streamSize / miniSectorSize) + 2;

    while (
      cur !== ENDOFCHAIN &&
      cur !== FREESECT &&
      written < workbookEntry.streamSize &&
      seen.size < maxMini
    ) {
      if (seen.has(cur) || cur >= totalMiniSectors) {
        throw new Error(`Invalid or cyclic MiniFAT chain at mini-sector ${cur}.`);
      }
      seen.add(cur);
      const off = cur * miniSectorSize;
      const copyLen = Math.min(miniSectorSize, workbookEntry.streamSize - written);
      out.set(miniStream.subarray(off, off + copyLen), written);
      written += copyLen;
      cur = cur < miniFat.length ? miniFat[cur] : ENDOFCHAIN;
    }
    return out;
  }

  return readRegularChain(workbookEntry.startSector, workbookEntry.streamSize);
}

// ---------------------------------------------------------------------------
// BIFF8 Record Stream & String Decoders
// ---------------------------------------------------------------------------

type BiffRecord = {
  id: number;
  offset: number;
  length: number;
};

function scanBiffRecords(stream: Uint8Array, startOffset = 0): BiffRecord[] {
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  const records: BiffRecord[] = [];
  let pos = startOffset;
  const maxRecords = 2_000_000;

  while (pos + 4 <= stream.byteLength && records.length < maxRecords) {
    const id = view.getUint16(pos, true);
    const length = view.getUint16(pos + 2, true);
    const dataOffset = pos + 4;
    if (dataOffset + length > stream.byteLength) break;
    records.push({ id, offset: dataOffset, length });
    pos = dataOffset + length;
  }
  return records;
}

function decodeCompressedLatin1(bytes: Uint8Array, offset: number, charCount: number): string {
  let out = "";
  const end = Math.min(bytes.byteLength, offset + charCount);
  for (let i = offset; i < end; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function decodeUtf16Le(bytes: Uint8Array, offset: number, charCount: number): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let out = "";
  const maxChars = Math.min(charCount, Math.floor((bytes.byteLength - offset) / 2));
  for (let i = 0; i < maxChars; i += 1) {
    out += String.fromCharCode(view.getUint16(offset + i * 2, true));
  }
  return out;
}

function decodeBiff8ShortString(bytes: Uint8Array, offset: number, endOffset: number): string {
  if (offset + 2 > endOffset) return "";
  const charCount = bytes[offset];
  const flags = bytes[offset + 1];
  const isUtf16 = (flags & 0x01) !== 0;
  const dataStart = offset + 2;
  if (isUtf16) {
    const available = Math.floor((endOffset - dataStart) / 2);
    return decodeUtf16Le(bytes, dataStart, Math.min(charCount, available));
  }
  const available = endOffset - dataStart;
  return decodeCompressedLatin1(bytes, dataStart, Math.min(charCount, available));
}

/**
 * Multi-record cursor for BIFF8 SST / STRING records spanning CONTINUE (0x003C) boundaries.
 * Handles the BIFF8 rule that when character data crosses a CONTINUE boundary, the first byte
 * of the CONTINUE payload is a new option/compression byte (0=Latin1, 1=UTF-16LE).
 */
class BiffContinueCursor {
  private readonly stream: Uint8Array;
  private readonly segments: BiffRecord[];
  private segIdx = 0;
  private posInSeg = 0;

  constructor(stream: Uint8Array, segments: BiffRecord[]) {
    this.stream = stream;
    this.segments = segments;
  }

  private remainingInSegment(): number {
    if (this.segIdx >= this.segments.length) return 0;
    return this.segments[this.segIdx].length - this.posInSeg;
  }

  private advanceIfAtBoundary(): boolean {
    while (this.segIdx < this.segments.length && this.posInSeg >= this.segments[this.segIdx].length) {
      this.segIdx += 1;
      this.posInSeg = 0;
    }
    return this.segIdx < this.segments.length;
  }

  hasMore(): boolean {
    return this.advanceIfAtBoundary();
  }

  readU8(): number {
    if (!this.advanceIfAtBoundary()) return 0;
    const seg = this.segments[this.segIdx];
    const val = this.stream[seg.offset + this.posInSeg];
    this.posInSeg += 1;
    return val;
  }

  readU16(): number {
    const lo = this.readU8();
    const hi = this.readU8();
    return lo | (hi << 8);
  }

  readU32(): number {
    const b0 = this.readU8();
    const b1 = this.readU8();
    const b2 = this.readU8();
    const b3 = this.readU8();
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  }

  skipBytes(count: number): void {
    let left = count;
    while (left > 0 && this.advanceIfAtBoundary()) {
      const avail = this.remainingInSegment();
      const step = Math.min(avail, left);
      this.posInSeg += step;
      left -= step;
    }
  }

  readXlUnicodeString(): string {
    if (!this.advanceIfAtBoundary()) return "";
    const charCount = this.readU16();
    const flags = this.readU8();
    let isUtf16 = (flags & 0x01) !== 0;
    const hasExt = (flags & 0x04) !== 0;
    const hasRichText = (flags & 0x08) !== 0;

    const rtRuns = hasRichText ? this.readU16() : 0;
    const extSize = hasExt ? this.readU32() : 0;

    let charsLeft = charCount;
    const chunks: string[] = [];

    while (charsLeft > 0) {
      if (this.segIdx >= this.segments.length) break;
      const availBytes = this.remainingInSegment();
      if (availBytes === 0) {
        // Cross into next CONTINUE record: first byte is the new compression flag!
        this.segIdx += 1;
        this.posInSeg = 0;
        if (this.segIdx >= this.segments.length) break;
        const contFlags = this.readU8();
        isUtf16 = (contFlags & 0x01) !== 0;
        continue;
      }

      const seg = this.segments[this.segIdx];
      const absOff = seg.offset + this.posInSeg;
      if (isUtf16) {
        const availChars = Math.floor(availBytes / 2);
        if (availChars === 0) {
          // Malformed odd trailing byte before CONTINUE; skip to next segment
          this.posInSeg = seg.length;
          continue;
        }
        const take = Math.min(charsLeft, availChars);
        chunks.push(decodeUtf16Le(this.stream, absOff, take));
        this.posInSeg += take * 2;
        charsLeft -= take;
      } else {
        const take = Math.min(charsLeft, availBytes);
        chunks.push(decodeCompressedLatin1(this.stream, absOff, take));
        this.posInSeg += take;
        charsLeft -= take;
      }
    }

    if (rtRuns > 0) {
      this.skipBytes(rtRuns * 4);
    }
    if (extSize > 0) {
      this.skipBytes(extSize);
    }

    return chunks.join("");
  }
}

function parseSstRecords(stream: Uint8Array, segments: BiffRecord[]): string[] {
  const cursor = new BiffContinueCursor(stream, segments);
  cursor.readU32(); // cstTotal (total string references)
  const uniqueCount = Math.min(cursor.readU32(), 500_000);
  const sst: string[] = [];
  for (let i = 0; i < uniqueCount && cursor.hasMore(); i += 1) {
    sst.push(cursor.readXlUnicodeString());
  }
  return sst;
}

// ---------------------------------------------------------------------------
// Main Public Entrypoint
// ---------------------------------------------------------------------------

type BoundSheetMeta = {
  offset: number;
  name: string;
  state: "visible" | "hidden" | "veryHidden";
  sheetType: number;
};

export function readBiff8XlsWorkbook(
  bytes: Uint8Array,
  options: Biff8ReadOptions = {},
): Biff8Workbook {
  const maxFileBytes = options.maxFileBytes ?? BIFF8_DEFAULT_MAX_FILE_BYTES;
  const maxRows = options.maxRows ?? BIFF8_DEFAULT_MAX_ROWS;
  const maxCols = options.maxCols ?? BIFF8_DEFAULT_MAX_COLS;
  const maxSheets = options.maxSheets ?? BIFF8_DEFAULT_MAX_SHEETS;
  const rowCap =
    options.previewMaxRows !== undefined
      ? Math.min(maxRows, Math.max(1, options.previewMaxRows))
      : maxRows;

  if (bytes.byteLength === 0) {
    throw new Error("Empty .xls file (0 bytes).");
  }
  if (bytes.byteLength > maxFileBytes) {
    throw new Error(`File exceeds maximum allowed size of ${maxFileBytes} bytes.`);
  }

  const wbStream = extractWorkbookStreamFromCfb(bytes);
  const wbView = new DataView(wbStream.buffer, wbStream.byteOffset, wbStream.byteLength);
  const allRecords = scanBiffRecords(wbStream, 0);

  let date1904 = false;
  let codepage = 1200;
  let sst: string[] = [];
  const customFormats = new Map<number, string>();
  const xfNumFmtIds: number[] = [];
  const boundSheets: BoundSheetMeta[] = [];

  // 1. Parse Workbook Globals substream (first BOF .. first EOF)
  let inGlobals = false;
  for (let i = 0; i < allRecords.length; i += 1) {
    const rec = allRecords[i];
    if (rec.id === REC_BOF) {
      if (rec.length >= 4) {
        const substreamType = wbView.getUint16(rec.offset + 2, true);
        if (substreamType === 0x0005) {
          inGlobals = true;
        }
      } else if (!inGlobals) {
        inGlobals = true;
      }
      continue;
    }
    if (!inGlobals) continue;
    if (rec.id === REC_EOF) break;

    switch (rec.id) {
      case REC_DATEMODE:
        if (rec.length >= 2) {
          date1904 = wbView.getUint16(rec.offset, true) === 1;
        }
        break;
      case REC_CODEPAGE:
        if (rec.length >= 2) {
          codepage = wbView.getUint16(rec.offset, true);
        }
        break;
      case REC_FORMAT:
        if (rec.length >= 5) {
          const fmtId = wbView.getUint16(rec.offset, true);
          const cursor = new BiffContinueCursor(wbStream, [
            { id: rec.id, offset: rec.offset + 2, length: rec.length - 2 },
          ]);
          const fmtStr = cursor.readXlUnicodeString();
          customFormats.set(fmtId, fmtStr);
        }
        break;
      case REC_XF:
        if (rec.length >= 4) {
          const numFmtId = wbView.getUint16(rec.offset + 2, true);
          xfNumFmtIds.push(numFmtId);
        }
        break;
      case REC_BOUNDSHEET:
        if (rec.length >= 8 && boundSheets.length < maxSheets) {
          const sheetOffset = wbView.getUint32(rec.offset, true);
          const grbit = wbView.getUint16(rec.offset + 4, true);
          const visBits = grbit & 0x03;
          const state: BoundSheetMeta["state"] =
            visBits === 1 ? "hidden" : visBits === 2 ? "veryHidden" : "visible";
          const sheetType = (grbit >> 8) & 0xff;
          const name = decodeBiff8ShortString(wbStream, rec.offset + 6, rec.offset + rec.length);
          boundSheets.push({
            offset: sheetOffset,
            name: name || `Sheet${boundSheets.length + 1}`,
            state,
            sheetType,
          });
        }
        break;
      case REC_SST: {
        const segments: BiffRecord[] = [rec];
        while (i + 1 < allRecords.length && allRecords[i + 1].id === REC_CONTINUE) {
          i += 1;
          segments.push(allRecords[i]);
        }
        sst = parseSstRecords(wbStream, segments);
        break;
      }
      default:
        break;
    }
  }

  // Precompute xfIndex -> isDateFmt lookup
  const xfIsDateCache: boolean[] = xfNumFmtIds.map((id) => isDateNumberFormat(id, customFormats));

  let truncatedRows = false;
  let truncatedCols = false;
  const sheets: Biff8Sheet[] = [];

  // 2. Parse each Worksheet substream at its BOUNDSHEET offset
  for (let sIdx = 0; sIdx < boundSheets.length; sIdx += 1) {
    const meta = boundSheets[sIdx];
    // sheetType 0x00 = worksheet; skip chart/macro/VB sheets
    if (meta.sheetType !== 0x00) continue;

    const rows = new Map<number, Map<number, Biff8CellValue>>();
    const mergedCells: Biff8MergedRange[] = [];
    let maxRow = 0;
    let maxCol = 0;

    const shouldSkipBody =
      options.targetSheetName !== undefined &&
      options.targetSheetName !== null &&
      options.targetSheetName !== "" &&
      meta.name !== options.targetSheetName;

    if (!shouldSkipBody && meta.offset < wbStream.byteLength) {
      const sheetRecords = scanBiffRecords(wbStream, meta.offset);
      let pendingFormulaPos: { row1: number; col1: number } | null = null;
      let started = false;

      const setCell = (row0: number, col0: number, cell: Biff8CellValue): void => {
        const row1 = row0 + 1;
        const col1 = col0 + 1;
        if (row1 > rowCap) {
          if (row1 > maxRows) truncatedRows = true;
          return;
        }
        if (col1 > maxCols) {
          truncatedCols = true;
          return;
        }
        let rowMap = rows.get(row1);
        if (!rowMap) {
          rowMap = new Map<number, Biff8CellValue>();
          rows.set(row1, rowMap);
        }
        rowMap.set(col1, cell);
        if (row1 > maxRow) maxRow = row1;
        if (col1 > maxCol) maxCol = col1;
      };

      const makeNumCell = (val: number, xfIdx: number): Biff8CellValue => {
        const numFmtId = xfIdx < xfNumFmtIds.length ? xfNumFmtIds[xfIdx] : 0;
        const isDateFmt = xfIdx < xfIsDateCache.length ? xfIsDateCache[xfIdx] : false;
        return { kind: "number", value: val, isDateFmt, numFmtId };
      };

      for (let i = 0; i < sheetRecords.length; i += 1) {
        const rec = sheetRecords[i];
        if (rec.id === REC_BOF) {
          if (!started) {
            started = true;
            continue;
          }
          // Nested substream (embedded chart/object) — skip until its EOF
          let depth = 1;
          while (i + 1 < sheetRecords.length && depth > 0) {
            i += 1;
            if (sheetRecords[i].id === REC_BOF) depth += 1;
            else if (sheetRecords[i].id === REC_EOF) depth -= 1;
          }
          continue;
        }
        if (!started) continue;
        if (rec.id === REC_EOF) break;

        if (rec.id !== REC_STRING) {
          pendingFormulaPos = null;
        }

        switch (rec.id) {
          case REC_LABELSST:
            if (rec.length >= 10) {
              const row0 = wbView.getUint16(rec.offset, true);
              const col0 = wbView.getUint16(rec.offset + 2, true);
              const sstIdx = wbView.getUint32(rec.offset + 6, true);
              const text = sstIdx < sst.length ? sst[sstIdx] : "";
              setCell(row0, col0, { kind: "string", value: text });
            }
            break;

          case REC_LABEL:
          case REC_RSTRING:
            if (rec.length >= 9) {
              const row0 = wbView.getUint16(rec.offset, true);
              const col0 = wbView.getUint16(rec.offset + 2, true);
              const cursor = new BiffContinueCursor(wbStream, [
                { id: rec.id, offset: rec.offset + 6, length: rec.length - 6 },
              ]);
              const text = cursor.readXlUnicodeString();
              setCell(row0, col0, { kind: "string", value: text });
            }
            break;

          case REC_RK:
            if (rec.length >= 10) {
              const row0 = wbView.getUint16(rec.offset, true);
              const col0 = wbView.getUint16(rec.offset + 2, true);
              const xfIdx = wbView.getUint16(rec.offset + 4, true);
              const rk = wbView.getInt32(rec.offset + 6, true);
              setCell(row0, col0, makeNumCell(decodeRkNumber(rk), xfIdx));
            }
            break;

          case REC_MULRK:
            if (rec.length >= 12) {
              const row0 = wbView.getUint16(rec.offset, true);
              const firstCol = wbView.getUint16(rec.offset + 2, true);
              const lastCol = wbView.getUint16(rec.offset + rec.length - 2, true);
              const count = Math.min(
                lastCol - firstCol + 1,
                Math.floor((rec.length - 6) / 6),
              );
              for (let k = 0; k < count; k += 1) {
                const col0 = firstCol + k;
                if (col0 + 1 > maxCols) {
                  truncatedCols = true;
                  break;
                }
                const entryOff = rec.offset + 4 + k * 6;
                const xfIdx = wbView.getUint16(entryOff, true);
                const rk = wbView.getInt32(entryOff + 2, true);
                setCell(row0, col0, makeNumCell(decodeRkNumber(rk), xfIdx));
              }
            }
            break;

          case REC_NUMBER:
            if (rec.length >= 14) {
              const row0 = wbView.getUint16(rec.offset, true);
              const col0 = wbView.getUint16(rec.offset + 2, true);
              const xfIdx = wbView.getUint16(rec.offset + 4, true);
              const num = wbView.getFloat64(rec.offset + 6, true);
              if (Number.isFinite(num)) {
                setCell(row0, col0, makeNumCell(num, xfIdx));
              }
            }
            break;

          case REC_BOOLERR:
            if (rec.length >= 8) {
              const row0 = wbView.getUint16(rec.offset, true);
              const col0 = wbView.getUint16(rec.offset + 2, true);
              const valByte = wbStream[rec.offset + 6];
              const isError = wbStream[rec.offset + 7] === 1;
              if (isError) {
                setCell(row0, col0, {
                  kind: "error",
                  error: EXCEL_ERROR_MAP.get(valByte) ?? "#ERROR!",
                });
              } else {
                setCell(row0, col0, { kind: "boolean", value: valByte !== 0 });
              }
            }
            break;

          case REC_FORMULA:
            if (rec.length >= 14) {
              const row0 = wbView.getUint16(rec.offset, true);
              const col0 = wbView.getUint16(rec.offset + 2, true);
              const xfIdx = wbView.getUint16(rec.offset + 4, true);
              const resTag = wbView.getUint16(rec.offset + 12, true);
              if (resTag === 0xffff) {
                const kindByte = wbStream[rec.offset + 6];
                const valByte = wbStream[rec.offset + 8];
                if (kindByte === 0x00) {
                  // Cached string result follows in next STRING (0x0207) record
                  pendingFormulaPos = { row1: row0 + 1, col1: col0 + 1 };
                } else if (kindByte === 0x01) {
                  setCell(row0, col0, { kind: "boolean", value: valByte !== 0 });
                } else if (kindByte === 0x02) {
                  setCell(row0, col0, {
                    kind: "error",
                    error: EXCEL_ERROR_MAP.get(valByte) ?? "#ERROR!",
                  });
                } else if (kindByte === 0x03) {
                  setCell(row0, col0, { kind: "string", value: "" });
                }
              } else {
                const cachedNum = wbView.getFloat64(rec.offset + 6, true);
                if (Number.isFinite(cachedNum)) {
                  setCell(row0, col0, makeNumCell(cachedNum, xfIdx));
                }
              }
            }
            break;

          case REC_STRING:
            if (pendingFormulaPos) {
              const segments: BiffRecord[] = [rec];
              while (i + 1 < sheetRecords.length && sheetRecords[i + 1].id === REC_CONTINUE) {
                i += 1;
                segments.push(sheetRecords[i]);
              }
              const cursor = new BiffContinueCursor(wbStream, segments);
              const cachedStr = cursor.readXlUnicodeString();
              setCell(pendingFormulaPos.row1 - 1, pendingFormulaPos.col1 - 1, {
                kind: "string",
                value: cachedStr,
              });
              pendingFormulaPos = null;
            }
            break;

          case REC_MERGEDCELLS:
            if (rec.length >= 2) {
              const count = wbView.getUint16(rec.offset, true);
              const maxRanges = Math.min(count, Math.floor((rec.length - 2) / 8));
              for (let m = 0; m < maxRanges; m += 1) {
                const base = rec.offset + 2 + m * 8;
                const firstRow = wbView.getUint16(base, true) + 1;
                const lastRow = wbView.getUint16(base + 2, true) + 1;
                const firstCol = wbView.getUint16(base + 4, true) + 1;
                const lastCol = wbView.getUint16(base + 6, true) + 1;
                if (firstRow <= rowCap && firstCol <= maxCols) {
                  mergedCells.push({
                    startRow: firstRow,
                    endRow: Math.min(lastRow, rowCap),
                    startCol: firstCol,
                    endCol: Math.min(lastCol, maxCols),
                  });
                }
              }
            }
            break;

          default:
            break;
        }
      }
    }

    sheets.push({
      index: sheets.length,
      name: meta.name,
      state: meta.state,
      rowCount: rows.size,
      maxRow,
      maxCol,
      rows,
      mergedCells,
    });
  }

  return {
    date1904,
    codepage,
    sheets,
    truncatedRows,
    truncatedCols,
  };
}

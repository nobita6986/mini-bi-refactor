import "server-only";

import { createHash } from "node:crypto";
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  finalObjectKey,
  type DocumentEnvironment,
} from "../direct-entry/document-r2-contract.ts";
import {
  createR2S3Client,
  loadR2Config,
  type R2Dependencies,
  type SignedDocumentUrl,
} from "../direct-entry/r2-document-storage.ts";
import {
  SALARY_ADVANCE_EVIDENCE_MAX_BYTES,
  SALARY_ADVANCE_EVIDENCE_UPLOAD_URL_TTL_SECONDS,
  type SalaryAdvanceEvidenceMimeType,
} from "./salary-advance-contract.ts";

const SALARY_ADVANCE_EVIDENCE_STORAGE_KEY_REGEX = new RegExp(
  "^salary-advance/requests/" +
    "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/evidence/" +
    "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
  "i",
);

const WORKER_PORTRAIT_STORAGE_KEY_REGEX = new RegExp(
  "^p1\\.6/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/" +
    "WORKER_PORTRAIT/[1-9]\\d*/" +
    "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
  "i",
);

const WORKER_BANK_QR_STORAGE_KEY_REGEX = new RegExp(
  "^p1\\.6/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/" +
    "BANK_QR/[1-9]\\d*/" +
    "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
  "i",
);

const SALARY_ADVANCE_BATCH_BILL_STORAGE_KEY_REGEX = new RegExp(
  "^salary-advance/disbursement-batches/" +
    "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/bill/" +
    "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
  "i",
);

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const PNG_IEND_TRAILER = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82] as const;
const EMBEDDED_MARKUP_NEEDLES = [
  "<script",
  "<html",
  "<?php",
  "<svg",
  "<!doctype",
] as const;

export function buildSalaryAdvanceEvidenceStorageKey(
  requestId: string,
  uploadId: string,
): string {
  const key = `salary-advance/requests/${requestId.trim().toLowerCase()}/evidence/${uploadId.trim().toLowerCase()}`;
  if (!isOpaqueSalaryAdvanceEvidenceStorageKey(key)) {
    throw new Error("salary advance evidence storage key invalid");
  }
  return key;
}

export function isOpaqueSalaryAdvanceEvidenceStorageKey(
  value: unknown,
): value is string {
  return (
    typeof value === "string" &&
    SALARY_ADVANCE_EVIDENCE_STORAGE_KEY_REGEX.test(value)
  );
}

export function isOpaqueWorkerPortraitStorageKey(
  value: unknown,
): value is string {
  return (
    typeof value === "string" && WORKER_PORTRAIT_STORAGE_KEY_REGEX.test(value)
  );
}

export function isOpaqueWorkerBankQrStorageKey(
  value: unknown,
): value is string {
  return (
    typeof value === "string" && WORKER_BANK_QR_STORAGE_KEY_REGEX.test(value)
  );
}

export function buildSalaryAdvanceBatchBillStorageKey(
  batchId: string,
  uploadId: string,
): string {
  const key = `salary-advance/disbursement-batches/${batchId.trim().toLowerCase()}/bill/${uploadId.trim().toLowerCase()}`;
  if (!isOpaqueSalaryAdvanceBatchBillStorageKey(key)) {
    throw new Error("salary advance batch bill storage key invalid");
  }
  return key;
}

export function isOpaqueSalaryAdvanceBatchBillStorageKey(
  value: unknown,
): value is string {
  return (
    typeof value === "string" &&
    SALARY_ADVANCE_BATCH_BILL_STORAGE_KEY_REGEX.test(value)
  );
}

export function salaryAdvanceBatchBillFinalObjectKey(
  environment: DocumentEnvironment,
  storageKey: string,
): string {
  if (!isOpaqueSalaryAdvanceBatchBillStorageKey(storageKey)) {
    throw new Error("salary advance batch bill storage key invalid");
  }
  return `${environment}/final/${storageKey}`;
}

export function salaryAdvanceStagingObjectKey(
  environment: DocumentEnvironment,
  storageKey: string,
): string {
  if (!isOpaqueSalaryAdvanceEvidenceStorageKey(storageKey)) {
    throw new Error("salary advance evidence storage key invalid");
  }
  return `${environment}/staging/${storageKey}`;
}

export function salaryAdvanceFinalObjectKey(
  environment: DocumentEnvironment,
  storageKey: string,
): string {
  if (!isOpaqueSalaryAdvanceEvidenceStorageKey(storageKey)) {
    throw new Error("salary advance evidence storage key invalid");
  }
  return `${environment}/final/${storageKey}`;
}

const ACTIVE_SCRIPT_NEEDLES = ["<script", "<?php"] as const;

function containsEmbeddedMarkup(bytes: Uint8Array): boolean {
  const lowered = Buffer.from(bytes).toString("latin1").toLowerCase();
  return EMBEDDED_MARKUP_NEEDLES.some((needle) => lowered.includes(needle));
}

function containsActiveScript(bytes: Uint8Array): boolean {
  const lowered = Buffer.from(bytes).toString("latin1").toLowerCase();
  return ACTIVE_SCRIPT_NEEDLES.some((needle) => lowered.includes(needle));
}

function isAsciiLetter(byte: number): boolean {
  return (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a);
}

/**
 * Walks a real PNG container chunk-by-chunk (`IHDR` .. `IEND`) to verify structural
 * integrity without false-positiving on legitimate compressed/binary/metadata chunks
 * (`IDAT`, `iCCP`, `zTXt`, `iTXt` XMP, `eXIf`, `caBX` C2PA Content Credentials).
 * Only rejects active script injection (`<script`, `<?php`) in plain `tEXt` chunks or
 * unexpected trailing bytes after `IEND`.
 * Returns `null` if chunk framing is synthetic (caller falls back to full-buffer scan).
 */
function inspectPngChunksForMarkup(
  bytes: Uint8Array,
  effectiveEnd: number,
): boolean | null {
  if (effectiveEnd < PNG_MAGIC.length + 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, effectiveEnd);
  const firstType = String.fromCharCode(
    bytes[12],
    bytes[13],
    bytes[14],
    bytes[15],
  );
  if (firstType !== "IHDR") return null;

  let offset: number = PNG_MAGIC.length;
  let sawIend = false;
  while (offset + 12 <= effectiveEnd) {
    const chunkLen = view.getUint32(offset, false);
    const t0 = bytes[offset + 4];
    const t1 = bytes[offset + 5];
    const t2 = bytes[offset + 6];
    const t3 = bytes[offset + 7];
    if (
      !isAsciiLetter(t0) ||
      !isAsciiLetter(t1) ||
      !isAsciiLetter(t2) ||
      !isAsciiLetter(t3)
    ) {
      return null;
    }
    const chunkType = String.fromCharCode(t0, t1, t2, t3);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLen;
    const nextOffset = dataEnd + 4; // + 4-byte CRC
    if (nextOffset > effectiveEnd) {
      return null;
    }
    if (chunkType === "tEXt" && chunkLen > 0) {
      if (containsActiveScript(bytes.subarray(dataStart, dataEnd))) {
        return true;
      }
    }
    offset = nextOffset;
    if (chunkType === "IEND") {
      sawIend = chunkLen === 0;
      break;
    }
  }
  if (!sawIend) return null;
  if (offset < effectiveEnd) {
    if (containsEmbeddedMarkup(bytes.subarray(offset, effectiveEnd))) {
      return true;
    }
  }
  return false;
}

/**
 * Walks real JPEG markers up to `SOS` (`0xFF 0xDA`) and inspects only plain `COM` (`0xFF 0xFE`)
 * comments for active script payloads (`<script`, `<?php`), avoiding false positives on
 * standard `APP` EXIF/XMP/C2PA/ICC metadata and compressed Huffman scan bytes.
 * Returns `null` for synthetic JPEGs without a `SOS` marker (caller falls back to full scan).
 */
function inspectJpegSegmentsForMarkup(
  bytes: Uint8Array,
  eoiOffset: number,
): boolean | null {
  let offset = 2; // right after SOI (FF D8)
  while (offset + 2 <= eoiOffset) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < eoiOffset && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= eoiOffset) return null;
    const marker = bytes[offset];
    offset += 1;
    if (
      marker === 0x00 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd9)
    ) {
      if (marker === 0xd9) return null;
      continue;
    }
    if (offset + 2 > eoiOffset) return null;
    const segLen = (bytes[offset] << 8) | bytes[offset + 1];
    if (segLen < 2 || offset + segLen > eoiOffset) return null;
    if (marker === 0xfe && segLen > 2) {
      if (containsActiveScript(bytes.subarray(offset + 2, offset + segLen))) {
        return true;
      }
    }
    offset += segLen;
    if (marker === 0xda) {
      return containsActiveScript(bytes.subarray(offset, eoiOffset));
    }
  }
  return null;
}

export type SalaryAdvanceEvidenceInspectionResult =
  | { ok: true; checksum_sha256: string }
  | {
      ok: false;
      code:
        | "SALARY_ADVANCE_EVIDENCE_MIME_INVALID"
        | "SALARY_ADVANCE_EVIDENCE_SIZE_INVALID"
        | "SALARY_ADVANCE_EVIDENCE_CONTENT_INVALID"
        | "SALARY_ADVANCE_EVIDENCE_CHECKSUM_INVALID";
      reason?: string;
    };

/**
 * Inspects salary advance evidence or portrait bytes:
 *  - Only JPEG (`image/jpeg`) and PNG (`image/png`) allowed.
 *  - Exact byte length match (`1..10_485_760`).
 *  - Magic header + structural trailer (`FFD9` for JPEG, `IEND`+CRC for PNG, allowing trailing 0x00 padding).
 *  - Rejects polyglot files containing HTML/SVG/script/PHP markup in headers/metadata without
 *    false-positiving on random compressed image pixel streams (`IDAT` / JPEG entropy scan).
 *  - Exact lowercase SHA-256 hex match against expected `checksum_sha256`.
 */
export function inspectSalaryAdvanceEvidenceContent(input: {
  mime_type: string;
  expected_size_bytes: number;
  expected_checksum_sha256: string;
  bytes: Uint8Array;
}): SalaryAdvanceEvidenceInspectionResult {
  if (input.mime_type !== "image/jpeg" && input.mime_type !== "image/png") {
    return { ok: false, code: "SALARY_ADVANCE_EVIDENCE_MIME_INVALID" };
  }

  if (
    !Number.isSafeInteger(input.expected_size_bytes) ||
    input.expected_size_bytes < 1 ||
    input.expected_size_bytes > SALARY_ADVANCE_EVIDENCE_MAX_BYTES ||
    input.bytes.byteLength < 1 ||
    input.bytes.byteLength > SALARY_ADVANCE_EVIDENCE_MAX_BYTES ||
    input.bytes.byteLength !== input.expected_size_bytes
  ) {
    return { ok: false, code: "SALARY_ADVANCE_EVIDENCE_SIZE_INVALID" };
  }

  const { bytes } = input;

  if (input.mime_type === "image/png") {
    if (
      bytes.byteLength < PNG_MAGIC.length + PNG_IEND_TRAILER.length ||
      !PNG_MAGIC.every((b, idx) => bytes[idx] === b)
    ) {
      return {
        ok: false,
        code: "SALARY_ADVANCE_EVIDENCE_CONTENT_INVALID",
        reason: "png_magic_mismatch",
      };
    }
    let effectiveEnd = bytes.byteLength;
    while (
      effectiveEnd > PNG_MAGIC.length + PNG_IEND_TRAILER.length &&
      bytes[effectiveEnd - 1] === 0x00
    ) {
      effectiveEnd -= 1;
    }
    const trailerOffset = effectiveEnd - PNG_IEND_TRAILER.length;
    if (!PNG_IEND_TRAILER.every((b, idx) => bytes[trailerOffset + idx] === b)) {
      return {
        ok: false,
        code: "SALARY_ADVANCE_EVIDENCE_CONTENT_INVALID",
        reason: "png_iend_missing",
      };
    }
    const chunkMarkup = inspectPngChunksForMarkup(bytes, effectiveEnd);
    const hasMarkup =
      chunkMarkup !== null ? chunkMarkup : containsEmbeddedMarkup(bytes);
    if (hasMarkup) {
      return {
        ok: false,
        code: "SALARY_ADVANCE_EVIDENCE_CONTENT_INVALID",
        reason: "png_embedded_markup",
      };
    }
  } else {
    if (
      bytes.byteLength < 4 ||
      bytes[0] !== 0xff ||
      bytes[1] !== 0xd8 ||
      bytes[2] !== 0xff
    ) {
      return {
        ok: false,
        code: "SALARY_ADVANCE_EVIDENCE_CONTENT_INVALID",
        reason: "jpeg_magic_mismatch",
      };
    }
    let last = bytes.byteLength - 1;
    while (last > 0 && bytes[last] === 0x00) {
      last -= 1;
    }
    if (last < 3 || bytes[last - 1] !== 0xff || bytes[last] !== 0xd9) {
      return {
        ok: false,
        code: "SALARY_ADVANCE_EVIDENCE_CONTENT_INVALID",
        reason: "jpeg_eoi_missing",
      };
    }
    const eoiOffset = last - 1;
    const segMarkup = inspectJpegSegmentsForMarkup(bytes, eoiOffset);
    const hasMarkup =
      segMarkup !== null ? segMarkup : containsEmbeddedMarkup(bytes);
    if (hasMarkup) {
      return {
        ok: false,
        code: "SALARY_ADVANCE_EVIDENCE_CONTENT_INVALID",
        reason: "jpeg_embedded_markup",
      };
    }
  }

  const actualSha256 = createHash("sha256").update(bytes).digest("hex");
  if (actualSha256 !== input.expected_checksum_sha256.trim().toLowerCase()) {
    return { ok: false, code: "SALARY_ADVANCE_EVIDENCE_CHECKSUM_INVALID" };
  }

  return { ok: true, checksum_sha256: actualSha256 };
}

export type BoundedObjectReadResult =
  | { kind: "missing" }
  | { kind: "too-large" }
  | { kind: "found"; bytes: Uint8Array };

/**
 * Private R2 storage adapter for Salary Advance evidence and worker portrait streaming.
 * Note: Intentionally omits any `deleteFinal` method so committed evidence objects
 * in `${environment}/final/...` can never be deleted by race/cleanup paths.
 */
export type SalaryAdvanceEvidenceStorage = {
  available(): boolean;
  createUploadUrl(input: {
    storage_key: string;
    mime_type: SalaryAdvanceEvidenceMimeType;
    size_bytes: number;
  }): Promise<SignedDocumentUrl>;
  readStagedBounded(storageKey: string): Promise<BoundedObjectReadResult>;
  promoteStagedToFinal(input: {
    storage_key: string;
    mime_type: SalaryAdvanceEvidenceMimeType;
  }): Promise<void>;
  deleteStaged(storageKey: string): Promise<void>;
  readFinalBounded(storageKey: string): Promise<BoundedObjectReadResult>;
  readWorkerPortraitFinalBounded(
    storageKey: string,
  ): Promise<BoundedObjectReadResult>;
  readWorkerBankQrFinalBounded?(
    storageKey: string,
  ): Promise<BoundedObjectReadResult>;
  putBatchBillFinal?(input: {
    storage_key: string;
    mime_type: SalaryAdvanceEvidenceMimeType;
    bytes: Uint8Array;
  }): Promise<void>;
  readBatchBillFinalBounded?(
    storageKey: string,
  ): Promise<BoundedObjectReadResult>;
};

export const unavailableSalaryAdvanceEvidenceStorage: SalaryAdvanceEvidenceStorage =
  {
    available: () => false,
    async createUploadUrl() {
      throw new Error("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    },
    async readStagedBounded() {
      throw new Error("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    },
    async promoteStagedToFinal() {
      throw new Error("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    },
    async deleteStaged() {
      throw new Error("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    },
    async readFinalBounded() {
      throw new Error("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    },
    async readWorkerPortraitFinalBounded() {
      throw new Error("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    },
    async readWorkerBankQrFinalBounded() {
      throw new Error("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    },
    async putBatchBillFinal() {
      throw new Error("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    },
    async readBatchBillFinalBounded() {
      throw new Error("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    },
  };

type Send = { send(command: unknown): Promise<unknown> };

function isNotFoundError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as {
    name?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  return (
    candidate.name === "NotFound" ||
    candidate.name === "NoSuchKey" ||
    candidate.$metadata?.httpStatusCode === 404
  );
}

async function readSdkBodyBounded(
  body: {
    transformToWebStream?: () => ReadableStream<Uint8Array>;
    transformToByteArray?: () => Promise<Uint8Array>;
  },
  maxBytes: number,
): Promise<{ kind: "too-large" } | { kind: "found"; bytes: Uint8Array }> {
  if (typeof body.transformToWebStream === "function") {
    const stream = body.transformToWebStream();
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          return { kind: "too-large" };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { kind: "found", bytes: combined };
  }

  if (typeof body.transformToByteArray === "function") {
    const bytes = await body.transformToByteArray();
    if (bytes.byteLength > maxBytes) {
      return { kind: "too-large" };
    }
    return { kind: "found", bytes };
  }

  throw new Error("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
}

async function readKeyBounded(
  client: Send,
  bucket: string,
  objectKey: string,
): Promise<BoundedObjectReadResult> {
  try {
    const result = (await client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: objectKey,
      }),
    )) as {
      ContentLength?: number;
      Body?: {
        transformToWebStream?: () => ReadableStream<Uint8Array>;
        transformToByteArray?: () => Promise<Uint8Array>;
        destroy?: () => void;
      };
    };

    if (!result.Body || typeof result.ContentLength !== "number") {
      throw new Error("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    }
    if (result.ContentLength > SALARY_ADVANCE_EVIDENCE_MAX_BYTES) {
      if (typeof result.Body.destroy === "function") {
        result.Body.destroy();
      }
      return { kind: "too-large" };
    }

    const bounded = await readSdkBodyBounded(
      result.Body,
      SALARY_ADVANCE_EVIDENCE_MAX_BYTES,
    );
    if (bounded.kind === "too-large") {
      return bounded;
    }
    if (bounded.bytes.byteLength !== result.ContentLength) {
      throw new Error("SALARY_ADVANCE_STORAGE_UNAVAILABLE");
    }
    return bounded;
  } catch (error) {
    if (isNotFoundError(error)) {
      return { kind: "missing" };
    }
    throw error;
  }
}

export function createR2SalaryAdvanceEvidenceStorage(
  env: Record<string, string | undefined> = process.env,
  dependencies: R2Dependencies = {},
): SalaryAdvanceEvidenceStorage {
  const config = loadR2Config(env);
  if (!config) {
    return unavailableSalaryAdvanceEvidenceStorage;
  }

  const now = dependencies.now ?? Date.now;
  let client: Send | undefined = dependencies.client;
  const presign =
    dependencies.presign ??
    ((signer, command, options) =>
      getSignedUrl(signer as S3Client, command as never, options));

  const getClient = (): Send => {
    client ??= createR2S3Client(config) as unknown as Send;
    return client;
  };

  const expiryIso = (ttlSeconds: number) =>
    new Date(now() + ttlSeconds * 1000).toISOString();

  return {
    available: () => true,

    async createUploadUrl(input) {
      if (
        !Number.isSafeInteger(input.size_bytes) ||
        input.size_bytes < 1 ||
        input.size_bytes > SALARY_ADVANCE_EVIDENCE_MAX_BYTES
      ) {
        throw new Error("SALARY_ADVANCE_EVIDENCE_SIZE_INVALID");
      }
      const url = await presign(
        getClient(),
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: salaryAdvanceStagingObjectKey(
            config.environment,
            input.storage_key,
          ),
          ContentType: input.mime_type,
          ContentLength: input.size_bytes,
        }),
        {
          expiresIn: SALARY_ADVANCE_EVIDENCE_UPLOAD_URL_TTL_SECONDS,
          signableHeaders: new Set(["content-type", "content-length"]),
        },
      );
      return {
        url,
        expires_at: expiryIso(SALARY_ADVANCE_EVIDENCE_UPLOAD_URL_TTL_SECONDS),
        headers: { "Content-Type": input.mime_type },
      };
    },

    async readStagedBounded(storageKey) {
      return readKeyBounded(
        getClient(),
        config.bucket,
        salaryAdvanceStagingObjectKey(config.environment, storageKey),
      );
    },

    async promoteStagedToFinal(input) {
      const stagedKey = salaryAdvanceStagingObjectKey(
        config.environment,
        input.storage_key,
      );
      const finalKey = salaryAdvanceFinalObjectKey(
        config.environment,
        input.storage_key,
      );
      await getClient().send(
        new CopyObjectCommand({
          Bucket: config.bucket,
          Key: finalKey,
          CopySource: `${config.bucket}/${stagedKey}`,
          ContentType: input.mime_type,
          MetadataDirective: "REPLACE",
        }),
      );
    },

    async deleteStaged(storageKey) {
      try {
        await getClient().send(
          new DeleteObjectCommand({
            Bucket: config.bucket,
            Key: salaryAdvanceStagingObjectKey(config.environment, storageKey),
          }),
        );
      } catch (error) {
        if (isNotFoundError(error)) return;
        throw error;
      }
    },

    async readFinalBounded(storageKey) {
      return readKeyBounded(
        getClient(),
        config.bucket,
        salaryAdvanceFinalObjectKey(config.environment, storageKey),
      );
    },

    async readWorkerPortraitFinalBounded(storageKey) {
      if (!isOpaqueWorkerPortraitStorageKey(storageKey)) {
        throw new Error("worker portrait storage key invalid");
      }
      return readKeyBounded(
        getClient(),
        config.bucket,
        finalObjectKey(config.environment, storageKey),
      );
    },

    async readWorkerBankQrFinalBounded(storageKey) {
      if (!isOpaqueWorkerBankQrStorageKey(storageKey)) {
        throw new Error("worker bank qr storage key invalid");
      }
      return readKeyBounded(
        getClient(),
        config.bucket,
        finalObjectKey(config.environment, storageKey),
      );
    },

    async putBatchBillFinal(input) {
      if (
        input.bytes.byteLength < 1 ||
        input.bytes.byteLength > SALARY_ADVANCE_EVIDENCE_MAX_BYTES
      ) {
        throw new Error("SALARY_ADVANCE_EVIDENCE_SIZE_INVALID");
      }
      const finalKey = salaryAdvanceBatchBillFinalObjectKey(
        config.environment,
        input.storage_key,
      );
      await getClient().send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: finalKey,
          Body: input.bytes,
          ContentType: input.mime_type,
          ContentLength: input.bytes.byteLength,
        }),
      );
    },

    async readBatchBillFinalBounded(storageKey) {
      return readKeyBounded(
        getClient(),
        config.bucket,
        salaryAdvanceBatchBillFinalObjectKey(config.environment, storageKey),
      );
    },
  };
}

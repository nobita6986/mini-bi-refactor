import "server-only";

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import sharp from "sharp";
import type { DocumentEnvironment } from "../direct-entry/document-r2-contract.ts";
import {
  createR2S3Client,
  loadR2Config,
  type R2Config,
} from "../direct-entry/r2-document-storage.ts";
import { isUuid } from "../http/direct-entry-api-guard.ts";
import { WORKER_COMPLAINT_PHOTO_MAX_BYTES } from "./contract.ts";

export const WORKER_COMPLAINT_PHOTO_MAX_INPUT_PIXELS = 40_000_000;

export const WORKER_COMPLAINT_PHOTO_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type WorkerComplaintPhotoMimeType =
  (typeof WORKER_COMPLAINT_PHOTO_MIME_TYPES)[number];

const MIME_EXTENSIONS: Record<WorkerComplaintPhotoMimeType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const UUID_SEG =
  "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const COMPLAINT_KEY_RE = new RegExp(
  `^(?:preview|production)/worker-complaints/${UUID_SEG}/${UUID_SEG}/${UUID_SEG}\\.(?:jpg|png|webp)$`,
);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export type SanitizedComplaintPhoto = {
  bytes: Uint8Array;
  mimeType: WorkerComplaintPhotoMimeType;
  ext: string;
  sizeBytes: number;
  sha256: string;
};

export type WorkerComplaintPhotoStorage = {
  bucket(): string | null;
  environment(): DocumentEnvironment | null;
  buildObjectKey(input: {
    workerAccountId: string;
    complaintId: string;
    photoId: string;
    mimeType: WorkerComplaintPhotoMimeType;
  }): string;
  putPhoto(input: {
    key: string;
    bytes: Uint8Array;
    mimeType: WorkerComplaintPhotoMimeType;
  }): Promise<void>;
  readPhoto(key: string): Promise<Uint8Array | null>;
  deletePhoto(key: string): Promise<void>;
};

type S3CommandSender = { send(command: unknown): Promise<unknown> };

export function buildWorkerComplaintPhotoObjectKey(
  environment: DocumentEnvironment,
  workerAccountId: string,
  complaintId: string,
  photoId: string,
  mimeType: WorkerComplaintPhotoMimeType,
): string {
  const wa = workerAccountId.trim().toLowerCase();
  const cid = complaintId.trim().toLowerCase();
  const pid = photoId.trim().toLowerCase();
  if (!isUuid(wa) || !isUuid(cid) || !isUuid(pid)) {
    throw new Error("WORKER_COMPLAINT_PHOTO_INVALID");
  }
  const ext = MIME_EXTENSIONS[mimeType];
  return `${environment}/worker-complaints/${wa}/${cid}/${pid}.${ext}`;
}

export function isValidWorkerComplaintPhotoKey(value: unknown): value is string {
  return typeof value === "string" && COMPLAINT_KEY_RE.test(value);
}

function detectImageMagic(bytes: Uint8Array): WorkerComplaintPhotoMimeType | null {
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function normalizeDeclaredMime(raw: string | null | undefined): string {
  const normalized = raw?.split(";")[0]?.trim().toLowerCase() ?? "";
  return normalized === "image/jpg" ? "image/jpeg" : normalized;
}

function isAsciiLetter(byte: number): boolean {
  return (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a);
}

/**
 * Walks PNG chunks from offset 8 and ensures a valid `IEND` (length 0) terminates
 * the exact byte buffer with zero trailing polyglot bytes.
 */
function hasCleanPngStructure(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 20) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  while (offset + 12 <= bytes.byteLength) {
    const chunkLen = view.getUint32(offset, false);
    if (chunkLen > bytes.byteLength - offset - 12) return false;
    const t0 = bytes[offset + 4];
    const t1 = bytes[offset + 5];
    const t2 = bytes[offset + 6];
    const t3 = bytes[offset + 7];
    if (!isAsciiLetter(t0) || !isAsciiLetter(t1) || !isAsciiLetter(t2) || !isAsciiLetter(t3)) {
      return false;
    }
    const nextOffset = offset + 12 + chunkLen;
    if (t0 === 0x49 && t1 === 0x45 && t2 === 0x4e && t3 === 0x44) {
      return chunkLen === 0 && nextOffset === bytes.byteLength;
    }
    offset = nextOffset;
  }
  return false;
}

/**
 * Walks JPEG markers (ITU-T T.81), properly skipping APP/EXIF segments by declared length
 * and entropy-coded SOS scans (with byte-stuffing 0xFF 0x00 and RST0..RST7), and rejects
 * any trailing polyglot bytes after the final EOI (0xFF 0xD9) marker.
 */
function hasCleanJpegStructure(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let pos = 2;
  while (pos < bytes.byteLength) {
    if (bytes[pos] !== 0xff) return false;
    while (pos < bytes.byteLength && bytes[pos] === 0xff) pos += 1;
    if (pos >= bytes.byteLength) return false;
    const marker = bytes[pos++];

    if (marker === 0xd9) {
      return pos === bytes.byteLength;
    }
    if (marker === 0x00 || marker === 0xd8) {
      return false;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (pos + 2 > bytes.byteLength) return false;
    const segLen = (bytes[pos] << 8) | bytes[pos + 1];
    if (segLen < 2 || pos + segLen > bytes.byteLength) return false;
    pos += segLen;

    if (marker === 0xda) {
      // Entropy-coded scan data until next unstuffed non-RST marker
      let foundNextMarker = false;
      while (pos < bytes.byteLength - 1) {
        if (bytes[pos] !== 0xff) {
          pos += 1;
          continue;
        }
        let next = pos + 1;
        while (next < bytes.byteLength && bytes[next] === 0xff) next += 1;
        if (next >= bytes.byteLength) return false;
        const code = bytes[next];
        if (code === 0x00 || (code >= 0xd0 && code <= 0xd7)) {
          pos = next + 1;
          continue;
        }
        pos = next - 1;
        foundNextMarker = true;
        break;
      }
      if (!foundNextMarker) return false;
    }
  }
  return false;
}

/**
 * Validates WebP RIFF container length so no trailing polyglot bytes exist past declared RIFF size.
 */
function hasCleanWebpStructure(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffPayloadSize = view.getUint32(4, true);
  if (riffPayloadSize < 4) return false;
  const declaredTotal = 8 + riffPayloadSize;
  return bytes.byteLength === declaredTotal;
}

function hasCleanImageContainer(bytes: Uint8Array, mime: WorkerComplaintPhotoMimeType): boolean {
  if (mime === "image/png") return hasCleanPngStructure(bytes);
  if (mime === "image/jpeg") return hasCleanJpegStructure(bytes);
  return hasCleanWebpStructure(bytes);
}

export async function sanitizeWorkerComplaintPhoto(input: {
  bytes: Uint8Array;
  declaredMimeType?: string | null;
}): Promise<
  | { ok: true; photo: SanitizedComplaintPhoto }
  | { ok: false; code: "WORKER_COMPLAINT_PHOTO_INVALID" }
> {
  const { bytes } = input;
  if (bytes.byteLength < 1 || bytes.byteLength > WORKER_COMPLAINT_PHOTO_MAX_BYTES) {
    return { ok: false, code: "WORKER_COMPLAINT_PHOTO_INVALID" };
  }

  const detectedMime = detectImageMagic(bytes);
  if (!detectedMime) {
    return { ok: false, code: "WORKER_COMPLAINT_PHOTO_INVALID" };
  }
  if (!hasCleanImageContainer(bytes, detectedMime)) {
    return { ok: false, code: "WORKER_COMPLAINT_PHOTO_INVALID" };
  }

  const declared = normalizeDeclaredMime(input.declaredMimeType);
  if (declared !== "" && declared !== "application/octet-stream" && declared !== detectedMime) {
    return { ok: false, code: "WORKER_COMPLAINT_PHOTO_INVALID" };
  }

  const expectedSharpFormat =
    detectedMime === "image/jpeg"
      ? "jpeg"
      : detectedMime === "image/png"
        ? "png"
        : "webp";

  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  try {
    const metadata = await sharp(buf, {
      failOn: "error",
      limitInputPixels: WORKER_COMPLAINT_PHOTO_MAX_INPUT_PIXELS,
    }).metadata();

    if (
      metadata.format !== expectedSharpFormat ||
      typeof metadata.width !== "number" ||
      !Number.isSafeInteger(metadata.width) ||
      metadata.width < 1 ||
      typeof metadata.height !== "number" ||
      !Number.isSafeInteger(metadata.height) ||
      metadata.height < 1
    ) {
      return { ok: false, code: "WORKER_COMPLAINT_PHOTO_INVALID" };
    }

    // Re-encode without .withMetadata() to strip EXIF and polyglot payloads
    const pipeline = sharp(buf, {
      failOn: "error",
      limitInputPixels: WORKER_COMPLAINT_PHOTO_MAX_INPUT_PIXELS,
    }).rotate();

    const encoded =
      detectedMime === "image/jpeg"
        ? await pipeline.jpeg({ quality: 85 }).toBuffer()
        : detectedMime === "image/png"
          ? await pipeline.png().toBuffer()
          : await pipeline.webp({ quality: 85 }).toBuffer();

    if (encoded.byteLength < 1 || encoded.byteLength > WORKER_COMPLAINT_PHOTO_MAX_BYTES) {
      return { ok: false, code: "WORKER_COMPLAINT_PHOTO_INVALID" };
    }

    const sanitizedBytes = new Uint8Array(encoded);
    const sha256 = createHash("sha256").update(sanitizedBytes).digest("hex");
    return {
      ok: true,
      photo: {
        bytes: sanitizedBytes,
        mimeType: detectedMime,
        ext: MIME_EXTENSIONS[detectedMime],
        sizeBytes: sanitizedBytes.byteLength,
        sha256,
      },
    };
  } catch {
    return { ok: false, code: "WORKER_COMPLAINT_PHOTO_INVALID" };
  }
}

export function verifyStoredComplaintPhotoBytes(input: {
  bytes: Uint8Array;
  mimeType: WorkerComplaintPhotoMimeType;
  expectedSizeBytes: number;
  expectedSha256: string;
}): boolean {
  if (
    input.bytes.byteLength < 1 ||
    input.bytes.byteLength > WORKER_COMPLAINT_PHOTO_MAX_BYTES ||
    input.bytes.byteLength !== input.expectedSizeBytes
  ) {
    return false;
  }
  if (detectImageMagic(input.bytes) !== input.mimeType) {
    return false;
  }
  if (!SHA256_HEX_RE.test(input.expectedSha256)) {
    return false;
  }
  const actualSha = createHash("sha256").update(input.bytes).digest("hex");
  return actualSha === input.expectedSha256;
}

function isS3NotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const rec = error as {
    name?: unknown;
    Code?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  return (
    rec.name === "NotFound" ||
    rec.name === "NoSuchKey" ||
    rec.Code === "NoSuchKey" ||
    rec.$metadata?.httpStatusCode === 404
  );
}

async function readS3Body(body: unknown): Promise<Uint8Array | null> {
  if (!body || typeof body !== "object") return null;
  const candidate = body as {
    transformToByteArray?: () => Promise<Uint8Array>;
    [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array>;
  };
  if (typeof candidate.transformToByteArray === "function") {
    return candidate.transformToByteArray();
  }
  if (typeof candidate[Symbol.asyncIterator] === "function") {
    const chunks: Uint8Array[] = [];
    for await (const chunk of candidate as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  return null;
}

const unavailableStorage: WorkerComplaintPhotoStorage = {
  bucket: () => null,
  environment: () => null,
  buildObjectKey() {
    throw new Error("WORKER_COMPLAINT_STORAGE_UNAVAILABLE");
  },
  async putPhoto() {
    throw new Error("WORKER_COMPLAINT_STORAGE_UNAVAILABLE");
  },
  async readPhoto() {
    throw new Error("WORKER_COMPLAINT_STORAGE_UNAVAILABLE");
  },
  async deletePhoto() {
    throw new Error("WORKER_COMPLAINT_STORAGE_UNAVAILABLE");
  },
};

export function createWorkerComplaintPhotoStorage(
  env: Record<string, string | undefined> = process.env,
  deps: { client?: S3CommandSender; config?: R2Config | null } = {},
): WorkerComplaintPhotoStorage {
  const config = deps.config !== undefined ? deps.config : loadR2Config(env);
  if (!config) return unavailableStorage;

  const { bucket, environment } = config;
  let client = deps.client;
  const getClient = (): S3CommandSender => {
    client ??= createR2S3Client(config) as unknown as S3Client as unknown as S3CommandSender;
    return client;
  };

  function validateKey(key: string) {
    if (!isValidWorkerComplaintPhotoKey(key) || !key.startsWith(`${environment}/`)) {
      throw new Error("WORKER_COMPLAINT_PHOTO_INVALID");
    }
    return { Bucket: bucket, Key: key };
  }

  return {
    bucket: () => bucket,
    environment: () => environment,
    buildObjectKey({ workerAccountId, complaintId, photoId, mimeType }) {
      return buildWorkerComplaintPhotoObjectKey(
        environment,
        workerAccountId,
        complaintId,
        photoId,
        mimeType,
      );
    },
    async putPhoto({ key, bytes, mimeType }) {
      await getClient().send(
        new PutObjectCommand({
          ...validateKey(key),
          Body: Buffer.from(bytes),
          ContentLength: bytes.byteLength,
          ContentType: mimeType,
          CacheControl: "private, no-store",
        }),
      );
    },
    async readPhoto(key) {
      try {
        const result = (await getClient().send(new GetObjectCommand(validateKey(key)))) as {
          Body?: unknown;
          ContentLength?: number;
        };
        if (
          typeof result.ContentLength === "number" &&
          (result.ContentLength < 1 || result.ContentLength > WORKER_COMPLAINT_PHOTO_MAX_BYTES)
        ) {
          return null;
        }
        return await readS3Body(result.Body);
      } catch (error) {
        if (isS3NotFound(error)) return null;
        throw error;
      }
    },
    async deletePhoto(key) {
      await getClient().send(new DeleteObjectCommand(validateKey(key)));
    },
  };
}

import "server-only";

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import sharp from "sharp";
import {
  DOCUMENT_BUCKETS,
  type DocumentEnvironment,
} from "../direct-entry/document-r2-contract.ts";
import {
  createR2S3Client,
  parseForcePathStyle,
  parseHttpsEndpoint,
  resolveDocumentEnvironment,
  resolveDocumentStorageProvider,
  resolveExplicitDocumentEnvironment,
  type R2Config,
} from "../direct-entry/r2-document-storage.ts";
import { isUuid } from "../http/direct-entry-api-guard.ts";

export const WORKER_ATTENDANCE_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const WORKER_ATTENDANCE_PHOTO_MAX_INPUT_PIXELS = 40_000_000;

export const WORKER_ATTENDANCE_PHOTO_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type WorkerAttendancePhotoMimeType =
  (typeof WORKER_ATTENDANCE_PHOTO_MIME_TYPES)[number];

const MIME_EXTENSIONS: Record<WorkerAttendancePhotoMimeType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const UUID_SEGMENT_RE =
  "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const ACTIVE_KEY_RE = new RegExp(
  `^(?:preview|production)/active/${UUID_SEGMENT_RE}/${UUID_SEGMENT_RE}\\.(?:jpg|png|webp)$`,
);
const ALLOWED_BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const ACCOUNT_ID_RE = /^[a-f0-9]{32}$/i;
const R2_ACCESS_KEY_RE = /^[A-Za-z0-9]{16,128}$/;
const R2_SECRET_KEY_RE = /^[A-Za-z0-9/+=_-]{16,256}$/;
const VPSTTT_REGION_RE = /^[a-z0-9][a-z0-9-]{0,62}$/i;
const VPSTTT_ACCESS_KEY_RE = /^[A-Za-z0-9._-]{5,128}$/;
const VPSTTT_SECRET_KEY_RE = /^[\x21-\x7e]{16,256}$/;
const IPV4_HOST_RE = /^\d+\.\d+\.\d+\.\d+$/;

export type WorkerAttendanceStorage = {
  bucket(): string | null;
  environment(): DocumentEnvironment | null;
  putPhoto(input: {
    key: string;
    bytes: Uint8Array;
    mimeType: WorkerAttendancePhotoMimeType;
  }): Promise<void>;
  readObject(key: string): Promise<Uint8Array | null>;
  deleteObject(key: string): Promise<void>;
};

type S3CommandSender = { send(command: unknown): Promise<unknown> };

export function extensionForWorkerAttendanceMime(
  mimeType: WorkerAttendancePhotoMimeType,
): string {
  return MIME_EXTENSIONS[mimeType];
}

export function isActiveAttendancePhotoKey(value: unknown): value is string {
  return typeof value === "string" && ACTIVE_KEY_RE.test(value);
}

export function activePhotoObjectKey(
  environment: DocumentEnvironment,
  workerAccountId: string,
  clientRequestId: string,
  mimeType: WorkerAttendancePhotoMimeType = "image/jpeg",
): string {
  const worker = workerAccountId.trim().toLowerCase();
  const reqId = clientRequestId.trim().toLowerCase();
  if (!isUuid(worker) || !isUuid(reqId)) {
    throw new Error("WORKER_ATTENDANCE_STORAGE_KEY_INVALID");
  }
  const ext = extensionForWorkerAttendanceMime(mimeType);
  return `${environment}/active/${worker}/${reqId}.${ext}`;
}

export function verifyAttendancePhotoBytes(input: {
  bytes: Uint8Array;
  mime_type: WorkerAttendancePhotoMimeType;
  expected_size_bytes?: number;
  expected_sha256?: string;
}):
  | { ok: true; size_bytes: number; sha256: string }
  | {
      ok: false;
      code:
        | "WORKER_ATTENDANCE_PHOTO_SIZE_MISMATCH"
        | "WORKER_ATTENDANCE_PHOTO_SHA256_MISMATCH"
        | "WORKER_ATTENDANCE_PHOTO_CONTENT_INVALID";
    } {
  const { bytes, mime_type } = input;
  if (
    bytes.byteLength < 1 ||
    bytes.byteLength > WORKER_ATTENDANCE_PHOTO_MAX_BYTES ||
    (input.expected_size_bytes !== undefined &&
      bytes.byteLength !== input.expected_size_bytes)
  ) {
    return { ok: false, code: "WORKER_ATTENDANCE_PHOTO_SIZE_MISMATCH" };
  }

  let validMagic = false;
  if (mime_type === "image/jpeg") {
    validMagic =
      bytes.byteLength >= 3 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff;
  } else if (mime_type === "image/png") {
    validMagic =
      bytes.byteLength >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a;
  } else if (mime_type === "image/webp") {
    validMagic =
      bytes.byteLength >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50;
  }

  if (!validMagic) {
    return { ok: false, code: "WORKER_ATTENDANCE_PHOTO_CONTENT_INVALID" };
  }

  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (
    input.expected_sha256 !== undefined &&
    (!SHA256_HEX_RE.test(input.expected_sha256) || sha256 !== input.expected_sha256)
  ) {
    return { ok: false, code: "WORKER_ATTENDANCE_PHOTO_SHA256_MISMATCH" };
  }

  return { ok: true, size_bytes: bytes.byteLength, sha256 };
}

export async function sanitizeWorkerAttendancePhoto(input: {
  bytes: Uint8Array;
  mime_type: WorkerAttendancePhotoMimeType;
  expected_size_bytes?: number;
  expected_sha256?: string;
}): Promise<
  | {
      ok: true;
      bytes: Uint8Array;
      size_bytes: number;
      sha256: string;
      mime_type: WorkerAttendancePhotoMimeType;
    }
  | {
      ok: false;
      code:
        | "WORKER_ATTENDANCE_PHOTO_SIZE_MISMATCH"
        | "WORKER_ATTENDANCE_PHOTO_SHA256_MISMATCH"
        | "WORKER_ATTENDANCE_PHOTO_CONTENT_INVALID";
    }
> {
  const verified = verifyAttendancePhotoBytes(input);
  if (!verified.ok) return verified;

  const expectedSharpFormat =
    input.mime_type === "image/jpeg"
      ? "jpeg"
      : input.mime_type === "image/png"
        ? "png"
        : "webp";

  const buf = Buffer.isBuffer(input.bytes) ? input.bytes : Buffer.from(input.bytes);
  try {
    const metadata = await sharp(buf, {
      failOn: "error",
      limitInputPixels: WORKER_ATTENDANCE_PHOTO_MAX_INPUT_PIXELS,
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
      return { ok: false, code: "WORKER_ATTENDANCE_PHOTO_CONTENT_INVALID" };
    }

    const pipeline = sharp(buf, {
      failOn: "error",
      limitInputPixels: WORKER_ATTENDANCE_PHOTO_MAX_INPUT_PIXELS,
    }).rotate();

    const encoded =
      input.mime_type === "image/jpeg"
        ? await pipeline.jpeg({ quality: 85 }).toBuffer()
        : input.mime_type === "image/png"
          ? await pipeline.png().toBuffer()
          : await pipeline.webp({ quality: 85 }).toBuffer();

    if (encoded.byteLength < 1 || encoded.byteLength > WORKER_ATTENDANCE_PHOTO_MAX_BYTES) {
      return { ok: false, code: "WORKER_ATTENDANCE_PHOTO_SIZE_MISMATCH" };
    }

    const sanitizedBytes = new Uint8Array(encoded);
    const sha256 = createHash("sha256").update(sanitizedBytes).digest("hex");
    return {
      ok: true,
      bytes: sanitizedBytes,
      size_bytes: sanitizedBytes.byteLength,
      sha256,
      mime_type: input.mime_type,
    };
  } catch {
    return { ok: false, code: "WORKER_ATTENDANCE_PHOTO_CONTENT_INVALID" };
  }
}

export function loadWorkerAttendanceStorageConfig(
  env: Record<string, string | undefined>,
): R2Config | null {
  const workerVpsttt =
    env.WORKER_ATTENDANCE_VPSTTT_ENDPOINT !== undefined ||
    env.WORKER_ATTENDANCE_VPSTTT_REGION !== undefined ||
    env.WORKER_ATTENDANCE_VPSTTT_ACCESS_KEY_ID !== undefined ||
    env.WORKER_ATTENDANCE_VPSTTT_SECRET_ACCESS_KEY !== undefined;
  const workerR2 =
    env.WORKER_ATTENDANCE_R2_ACCOUNT_ID !== undefined ||
    env.WORKER_ATTENDANCE_R2_ACCESS_KEY_ID !== undefined ||
    env.WORKER_ATTENDANCE_R2_SECRET_ACCESS_KEY !== undefined;
  if (workerVpsttt && workerR2) return null;

  const provider = workerVpsttt
    ? "vpsttt"
    : workerR2
      ? "cloudflare_r2"
      : resolveDocumentStorageProvider(env);
  if (!provider) return null;

  const storageEnv = {
    ...env,
    DOCUMENT_STORAGE_ENVIRONMENT:
      env.WORKER_ATTENDANCE_STORAGE_ENVIRONMENT ?? env.DOCUMENT_STORAGE_ENVIRONMENT,
  };
  const explicitWorkerBucket = env.WORKER_ATTENDANCE_STORAGE_BUCKET?.trim() ?? "";
  const bucket = (
    env.WORKER_ATTENDANCE_STORAGE_BUCKET ??
    env.R2_WORKER_ATTENDANCE_BUCKET_NAME ??
    ""
  ).trim();
  if (
    !bucket ||
    !ALLOWED_BUCKET_RE.test(bucket) ||
    bucket.includes("..") ||
    IPV4_HOST_RE.test(bucket)
  ) {
    return null;
  }

  const isSharedDocumentBucket =
    bucket === DOCUMENT_BUCKETS.preview || bucket === DOCUMENT_BUCKETS.production;
  const environment =
    provider === "vpsttt" || workerR2
      ? resolveExplicitDocumentEnvironment(storageEnv)
      : resolveDocumentEnvironment(storageEnv);
  if (!environment) {
    return null;
  }

  if (isSharedDocumentBucket) {
    const sharedPreviewAllowed =
      environment === "preview" &&
      env.WORKER_ATTENDANCE_ALLOW_SHARED_PREVIEW_BUCKET === "true" &&
      explicitWorkerBucket === bucket;
    if (!sharedPreviewAllowed) {
      return null;
    }
  }

  if (provider === "vpsttt") {
    const endpoint = parseHttpsEndpoint(
      workerVpsttt ? env.WORKER_ATTENDANCE_VPSTTT_ENDPOINT : env.VPSTTT_STORAGE_ENDPOINT,
    );
    const region = (workerVpsttt ? env.WORKER_ATTENDANCE_VPSTTT_REGION : env.VPSTTT_STORAGE_REGION)?.trim();
    const rawAccess = workerVpsttt
      ? env.WORKER_ATTENDANCE_VPSTTT_ACCESS_KEY_ID : env.VPSTTT_STORAGE_ACCESS_KEY_ID;
    const rawSecret = workerVpsttt
      ? env.WORKER_ATTENDANCE_VPSTTT_SECRET_ACCESS_KEY : env.VPSTTT_STORAGE_SECRET_ACCESS_KEY;
    const accessKeyId = rawAccess?.trim();
    const secretAccessKey = rawSecret?.trim();
    const forcePathStyle = parseForcePathStyle(
      workerVpsttt ? undefined : env.VPSTTT_STORAGE_FORCE_PATH_STYLE,
      true,
    );
    if (
      !endpoint ||
      !region ||
      !VPSTTT_REGION_RE.test(region) ||
      !rawAccess ||
      !accessKeyId ||
      rawAccess.includes("<") ||
      rawAccess.includes(">") ||
      !VPSTTT_ACCESS_KEY_RE.test(accessKeyId) ||
      !rawSecret ||
      !secretAccessKey ||
      rawSecret.includes("<") ||
      rawSecret.includes(">") ||
      !VPSTTT_SECRET_KEY_RE.test(secretAccessKey) ||
      forcePathStyle === null
    ) {
      return null;
    }
    return {
      provider: "vpsttt",
      accountId: null,
      endpoint,
      region,
      forcePathStyle,
      bucket,
      accessKeyId,
      secretAccessKey,
      environment,
    };
  }

  const accountId = (
    workerR2 ? env.WORKER_ATTENDANCE_R2_ACCOUNT_ID : env.R2_ACCOUNT_ID
  )?.trim();
  const accessKeyId = (
    workerR2 ? env.WORKER_ATTENDANCE_R2_ACCESS_KEY_ID : env.R2_ACCESS_KEY_ID
  )?.trim();
  const secretAccessKey = (
    workerR2 ? env.WORKER_ATTENDANCE_R2_SECRET_ACCESS_KEY : env.R2_SECRET_ACCESS_KEY
  )?.trim();
  if (
    !accountId ||
    !accessKeyId ||
    !secretAccessKey ||
    !ACCOUNT_ID_RE.test(accountId) ||
    !R2_ACCESS_KEY_RE.test(accessKeyId) ||
    !R2_SECRET_KEY_RE.test(secretAccessKey)
  ) {
    return null;
  }

  return {
    provider: "cloudflare_r2",
    accountId,
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    region: "auto",
    forcePathStyle: false,
    bucket,
    accessKeyId,
    secretAccessKey,
    environment,
  };
}

function isS3NotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const record = error as {
    name?: unknown;
    Code?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  return (
    record.name === "NotFound" ||
    record.name === "NoSuchKey" ||
    record.Code === "NoSuchKey" ||
    record.$metadata?.httpStatusCode === 404
  );
}

async function readBodyBytes(body: unknown): Promise<Uint8Array | null> {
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

const unavailableWorkerAttendanceStorage: WorkerAttendanceStorage = {
  bucket: () => null,
  environment: () => null,
  async putPhoto() { throw new Error("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE"); },
  async readObject() { throw new Error("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE"); },
  async deleteObject() { throw new Error("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE"); },
};

export function createWorkerAttendanceStorage(
  env: Record<string, string | undefined> = process.env,
  deps: { client?: S3CommandSender } = {},
): WorkerAttendanceStorage {
  const config = loadWorkerAttendanceStorageConfig(env);
  if (!config) return unavailableWorkerAttendanceStorage;

  const { bucket, environment } = config;
  let client = deps.client;
  const getClient = () => client ??= createR2S3Client(config);
  function object(key: string) {
    if (!isActiveAttendancePhotoKey(key) || !key.startsWith(environment + "/")) {
      throw new Error("WORKER_ATTENDANCE_STORAGE_KEY_INVALID");
    }
    return { Bucket: bucket, Key: `worker-attendance/${key}` };
  }

  return {
    bucket: () => config.bucket,
    environment: () => config.environment,
    async putPhoto({ key, bytes, mimeType }) {
      await getClient().send(new PutObjectCommand({
        ...object(key),
        Body: bytes,
        ContentLength: bytes.byteLength,
        ContentType: mimeType,
      }));
    },
    async readObject(key) {
      try {
        const result = (await getClient().send(new GetObjectCommand(object(key)))) as {
          Body?: unknown; ContentLength?: number;
        };
        if (!result.ContentLength || result.ContentLength > WORKER_ATTENDANCE_PHOTO_MAX_BYTES) return null;
        return await readBodyBytes(result.Body);
      } catch (error) {
        if (isS3NotFound(error)) return null;
        throw error;
      }
    },
    async deleteObject(key) {
      await getClient().send(new DeleteObjectCommand(object(key)));
    },
  };
}

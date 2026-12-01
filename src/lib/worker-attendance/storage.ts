import "server-only";

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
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
export const WORKER_ATTENDANCE_UPLOAD_URL_TTL_SECONDS = 300;
export const WORKER_ATTENDANCE_DOWNLOAD_URL_TTL_SECONDS = 120;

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
const STAGING_KEY_RE = new RegExp(
  `^(?:preview|production)/staging/${UUID_SEGMENT_RE}/${UUID_SEGMENT_RE}\\.(?:jpg|png|webp)$`,
);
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

export type WorkerAttendanceHeadResult =
  | { kind: "missing" }
  | { kind: "found"; size_bytes: number; content_type: string | null };

export type WorkerAttendanceSignedUrl = {
  method: "PUT" | "GET";
  url: string;
  headers: Record<string, string>;
  expires_at: string;
};

export type WorkerAttendanceStorage = {
  available(): boolean;
  bucket(): string | null;
  environment(): DocumentEnvironment | null;
  createStagingUploadUrl(input: {
    storage_key: string;
    mime_type: WorkerAttendancePhotoMimeType;
    size_bytes: number;
  }): Promise<WorkerAttendanceSignedUrl>;
  headObject(storageKey: string): Promise<WorkerAttendanceHeadResult>;
  readObject(storageKey: string): Promise<Uint8Array | null>;
  copyStagingToActive(input: {
    staging_key: string;
    active_key: string;
    mime_type: WorkerAttendancePhotoMimeType;
  }): Promise<void>;
  deleteObject(storageKey: string): Promise<void>;
  createActiveDownloadUrl(input: {
    storage_key: string;
    mime_type: WorkerAttendancePhotoMimeType;
  }): Promise<WorkerAttendanceSignedUrl>;
};

export type S3CommandSender = { send(command: unknown): Promise<unknown> };
export type PresignFn = (
  client: S3CommandSender,
  command: unknown,
  options: { expiresIn: number; signableHeaders?: Set<string> },
) => Promise<string>;

export type WorkerAttendanceStorageDeps = {
  client?: S3CommandSender;
  presign?: PresignFn;
  now?: () => number;
};

export function extensionForWorkerAttendanceMime(
  mimeType: WorkerAttendancePhotoMimeType,
): string {
  return MIME_EXTENSIONS[mimeType];
}

export function isStagingAttendancePhotoKey(value: unknown): value is string {
  return typeof value === "string" && STAGING_KEY_RE.test(value);
}

export function isActiveAttendancePhotoKey(value: unknown): value is string {
  return typeof value === "string" && ACTIVE_KEY_RE.test(value);
}

export function stagingPhotoObjectKey(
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
  return `${environment}/staging/${worker}/${reqId}.${ext}`;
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

export function loadWorkerAttendanceStorageConfig(
  env: Record<string, string | undefined>,
): R2Config | null {
  const provider = resolveDocumentStorageProvider(env);
  if (!provider) return null;

  const bucket = (
    env.WORKER_ATTENDANCE_STORAGE_BUCKET ??
    env.R2_WORKER_ATTENDANCE_BUCKET_NAME ??
    ""
  ).trim();
  if (
    !bucket ||
    !ALLOWED_BUCKET_RE.test(bucket) ||
    bucket.includes("..") ||
    IPV4_HOST_RE.test(bucket) ||
    bucket === DOCUMENT_BUCKETS.preview ||
    bucket === DOCUMENT_BUCKETS.production
  ) {
    return null;
  }

  if (provider === "vpsttt") {
    const environment = resolveExplicitDocumentEnvironment(env);
    const endpoint = parseHttpsEndpoint(env.VPSTTT_STORAGE_ENDPOINT);
    const region = env.VPSTTT_STORAGE_REGION?.trim();
    const rawAccess = env.VPSTTT_STORAGE_ACCESS_KEY_ID;
    const rawSecret = env.VPSTTT_STORAGE_SECRET_ACCESS_KEY;
    const accessKeyId = rawAccess?.trim();
    const secretAccessKey = rawSecret?.trim();
    const forcePathStyle = parseForcePathStyle(
      env.VPSTTT_STORAGE_FORCE_PATH_STYLE,
      true,
    );
    if (
      !environment ||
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

  const environment = resolveDocumentEnvironment(env);
  const accountId = env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
  if (
    !environment ||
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

export const unavailableWorkerAttendanceStorage: WorkerAttendanceStorage = {
  available: () => false,
  bucket: () => null,
  environment: () => null,
  async createStagingUploadUrl() {
    throw new Error("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE");
  },
  async headObject() {
    throw new Error("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE");
  },
  async readObject() {
    throw new Error("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE");
  },
  async copyStagingToActive() {
    throw new Error("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE");
  },
  async deleteObject() {
    throw new Error("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE");
  },
  async createActiveDownloadUrl() {
    throw new Error("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE");
  },
};

export function createWorkerAttendanceStorage(
  env: Record<string, string | undefined> = process.env,
  dependencies: WorkerAttendanceStorageDeps = {},
): WorkerAttendanceStorage {
  const config = loadWorkerAttendanceStorageConfig(env);
  if (!config) return unavailableWorkerAttendanceStorage;

  const now = dependencies.now ?? Date.now;
  let client: S3CommandSender | undefined = dependencies.client;
  const presign: PresignFn =
    dependencies.presign ??
    ((signer, command, options) =>
      getSignedUrl(signer as S3Client, command as never, options));

  const getClient = (): S3CommandSender => {
    client ??= createR2S3Client(config) as unknown as S3CommandSender;
    return client;
  };

  return {
    available: () => true,
    bucket: () => config.bucket,
    environment: () => config.environment,
    async createStagingUploadUrl(input) {
      if (!isStagingAttendancePhotoKey(input.storage_key)) {
        throw new Error("WORKER_ATTENDANCE_STAGING_KEY_REQUIRED");
      }
      if (
        !Number.isSafeInteger(input.size_bytes) ||
        input.size_bytes < 1 ||
        input.size_bytes > WORKER_ATTENDANCE_PHOTO_MAX_BYTES
      ) {
        throw new Error("WORKER_ATTENDANCE_PHOTO_SIZE_INVALID");
      }
      const command = new PutObjectCommand({
        Bucket: config.bucket,
        Key: input.storage_key,
        ContentType: input.mime_type,
        ContentLength: input.size_bytes,
      });
      const url = await presign(getClient(), command, {
        expiresIn: WORKER_ATTENDANCE_UPLOAD_URL_TTL_SECONDS,
        signableHeaders: new Set(["content-type", "content-length"]),
      });
      return {
        method: "PUT",
        url,
        headers: {
          "content-type": input.mime_type,
          "content-length": String(input.size_bytes),
        },
        expires_at: new Date(
          now() + WORKER_ATTENDANCE_UPLOAD_URL_TTL_SECONDS * 1000,
        ).toISOString(),
      };
    },
    async headObject(storageKey) {
      try {
        const res = (await getClient().send(
          new HeadObjectCommand({
            Bucket: config.bucket,
            Key: storageKey,
          }),
        )) as { ContentLength?: number; ContentType?: string };
        return {
          kind: "found",
          size_bytes:
            typeof res.ContentLength === "number" ? res.ContentLength : 0,
          content_type:
            typeof res.ContentType === "string" ? res.ContentType : null,
        };
      } catch (error) {
        if (isS3NotFound(error)) {
          return { kind: "missing" };
        }
        throw error;
      }
    },
    async readObject(storageKey) {
      try {
        const res = (await getClient().send(
          new GetObjectCommand({
            Bucket: config.bucket,
            Key: storageKey,
          }),
        )) as { Body?: unknown };
        return await readBodyBytes(res.Body);
      } catch (error) {
        if (isS3NotFound(error)) {
          return null;
        }
        throw error;
      }
    },
    async copyStagingToActive(input) {
      if (
        !isStagingAttendancePhotoKey(input.staging_key) ||
        !isActiveAttendancePhotoKey(input.active_key)
      ) {
        throw new Error("WORKER_ATTENDANCE_PROMOTE_KEY_INVALID");
      }
      const ext = extensionForWorkerAttendanceMime(input.mime_type);
      await getClient().send(
        new CopyObjectCommand({
          Bucket: config.bucket,
          Key: input.active_key,
          CopySource: `${config.bucket}/${input.staging_key}`,
          MetadataDirective: "REPLACE",
          ContentType: input.mime_type,
          ContentDisposition: `attachment; filename="worker-attendance.${ext}"`,
        }),
      );
    },
    async deleteObject(storageKey) {
      try {
        await getClient().send(
          new DeleteObjectCommand({
            Bucket: config.bucket,
            Key: storageKey,
          }),
        );
      } catch (error) {
        if (isS3NotFound(error)) {
          return;
        }
        throw error;
      }
    },
    async createActiveDownloadUrl(input) {
      if (!isActiveAttendancePhotoKey(input.storage_key)) {
        throw new Error("WORKER_ATTENDANCE_ACTIVE_KEY_REQUIRED");
      }
      const ext = extensionForWorkerAttendanceMime(input.mime_type);
      const command = new GetObjectCommand({
        Bucket: config.bucket,
        Key: input.storage_key,
        ResponseContentType: input.mime_type,
        ResponseContentDisposition: `attachment; filename="worker-attendance.${ext}"`,
      });
      const url = await presign(getClient(), command, {
        expiresIn: WORKER_ATTENDANCE_DOWNLOAD_URL_TTL_SECONDS,
      });
      return {
        method: "GET",
        url,
        headers: {},
        expires_at: new Date(
          now() + WORKER_ATTENDANCE_DOWNLOAD_URL_TTL_SECONDS * 1000,
        ).toISOString(),
      };
    },
  };
}

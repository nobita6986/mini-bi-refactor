import "server-only";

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

export const APPROVAL_ATTACHMENT_MAX_BYTES = 15 * 1024 * 1024;
export const APPROVAL_IMAGE_MAX_INPUT_PIXELS = 40_000_000;
export const APPROVAL_IMAGE_MAX_DIMENSION = 2400;
export const APPROVAL_IMAGE_WEBP_QUALITY = 85;

export type ApprovalAttachmentAllowedMime =
  | "image/jpeg"
  | "image/png"
  | "image/webp"
  | "application/pdf";

export type SanitizedApprovalAttachment = {
  mimeType: "image/webp" | "application/pdf";
  ext: "webp" | "pdf";
  bytes: Uint8Array;
  byteSize: number;
  sha256: string;
};

export type StoredApprovalAttachmentObject = {
  bytes: Uint8Array;
  contentType: string | null;
  contentLength: number;
};

export type ApprovalAttachmentStorage = {
  available(): boolean;
  environment(): DocumentEnvironment | null;
  buildObjectKey(requestId: string, attachmentId: string, ext: "webp" | "pdf"): string;
  putAttachment(input: {
    objectKey: string;
    bytes: Uint8Array;
    mimeType: string;
  }): Promise<void>;
  getAttachment(objectKey: string): Promise<StoredApprovalAttachmentObject | null>;
  deleteAttachment(objectKey: string): Promise<void>;
};

type S3Send = { send(command: unknown): Promise<unknown> };

export type ApprovalAttachmentStorageDependencies = {
  client?: S3Send;
  config?: R2Config | null;
};

export type ApprovalAttachmentStorageErrorCode =
  | "APPROVAL_ATTACHMENT_INVALID"
  | "APPROVAL_STORAGE_UNAVAILABLE";

export class ApprovalAttachmentStorageError extends Error {
  readonly code: ApprovalAttachmentStorageErrorCode;

  constructor(code: ApprovalAttachmentStorageErrorCode, message?: string) {
    super(message ?? code);
    this.name = "ApprovalAttachmentStorageError";
    this.code = code;
  }
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMBEDDED_MARKUP_NEEDLES = [
  "<script",
  "<svg",
  "<html",
  "<?php",
  "<!doctype",
] as const;

function isJpegMagic(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isPngMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function isWebpMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

function isPdfMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

function detectMagicMimeType(bytes: Uint8Array): ApprovalAttachmentAllowedMime | null {
  if (isPdfMagic(bytes)) return "application/pdf";
  if (isJpegMagic(bytes)) return "image/jpeg";
  if (isPngMagic(bytes)) return "image/png";
  if (isWebpMagic(bytes)) return "image/webp";
  return null;
}

function containsEmbeddedMarkup(bytes: Uint8Array): boolean {
  const sample = Buffer.from(bytes).toString("latin1").toLowerCase();
  return EMBEDDED_MARKUP_NEEDLES.some((needle) => sample.includes(needle));
}

function normalizeDeclaredMimeType(raw: string | null | undefined): string {
  const normalized = raw?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalized === "image/jpg") return "image/jpeg";
  return normalized;
}

function assertSafeObjectKey(objectKey: string): string {
  if (
    typeof objectKey !== "string" ||
    objectKey.trim() === "" ||
    objectKey.startsWith("/") ||
    objectKey.includes("..") ||
    objectKey.includes("\\")
  ) {
    throw new ApprovalAttachmentStorageError("APPROVAL_ATTACHMENT_INVALID", "Invalid storage key");
  }
  return objectKey;
}

export function buildApprovalAttachmentObjectKey(
  environment: DocumentEnvironment,
  requestId: string,
  attachmentId: string,
  ext: "webp" | "pdf",
): string {
  if (!UUID_PATTERN.test(requestId) || !UUID_PATTERN.test(attachmentId)) {
    throw new ApprovalAttachmentStorageError("APPROVAL_ATTACHMENT_INVALID", "Invalid attachment key UUID");
  }
  return `${environment}/approvals/${requestId.toLowerCase()}/${attachmentId.toLowerCase()}.${ext}`;
}

export async function sanitizeApprovalAttachment(input: {
  bytes: Uint8Array;
  declaredMimeType?: string | null;
}): Promise<SanitizedApprovalAttachment> {
  const buf = Buffer.isBuffer(input.bytes) ? input.bytes : Buffer.from(input.bytes);
  if (buf.byteLength === 0 || buf.byteLength > APPROVAL_ATTACHMENT_MAX_BYTES) {
    throw new ApprovalAttachmentStorageError("APPROVAL_ATTACHMENT_INVALID", "File size out of bounds");
  }

  if (containsEmbeddedMarkup(buf)) {
    throw new ApprovalAttachmentStorageError(
      "APPROVAL_ATTACHMENT_INVALID",
      "Embedded markup or SVG/script is not allowed",
    );
  }

  const detectedMime = detectMagicMimeType(buf);
  if (!detectedMime) {
    throw new ApprovalAttachmentStorageError(
      "APPROVAL_ATTACHMENT_INVALID",
      "Unsupported file signature",
    );
  }

  const declared = normalizeDeclaredMimeType(input.declaredMimeType);
  if (
    declared !== "" &&
    declared !== "application/octet-stream" &&
    declared !== detectedMime
  ) {
    throw new ApprovalAttachmentStorageError(
      "APPROVAL_ATTACHMENT_INVALID",
      "Declared MIME type mismatch",
    );
  }

  if (detectedMime === "application/pdf") {
    const tail = buf.subarray(Math.max(0, buf.byteLength - 1024)).toString("latin1");
    if (!tail.includes("%%EOF")) {
      throw new ApprovalAttachmentStorageError("APPROVAL_ATTACHMENT_INVALID", "Malformed PDF trailer");
    }
    const sha256 = createHash("sha256").update(buf).digest("hex");
    return {
      mimeType: "application/pdf",
      ext: "pdf",
      bytes: buf,
      byteSize: buf.byteLength,
      sha256,
    };
  }

  const expectedSharpFormat =
    detectedMime === "image/jpeg"
      ? "jpeg"
      : detectedMime === "image/png"
        ? "png"
        : "webp";

  let outputBuffer: Buffer;
  try {
    const metadata = await sharp(buf, {
      failOn: "error",
      limitInputPixels: APPROVAL_IMAGE_MAX_INPUT_PIXELS,
    }).metadata();

    if (metadata.format !== expectedSharpFormat) {
      throw new ApprovalAttachmentStorageError("APPROVAL_ATTACHMENT_INVALID", "Image format mismatch");
    }

    outputBuffer = await sharp(buf, {
      failOn: "error",
      limitInputPixels: APPROVAL_IMAGE_MAX_INPUT_PIXELS,
    })
      .rotate()
      .resize({
        width: APPROVAL_IMAGE_MAX_DIMENSION,
        height: APPROVAL_IMAGE_MAX_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: APPROVAL_IMAGE_WEBP_QUALITY })
      .toBuffer();
  } catch (error) {
    if (error instanceof ApprovalAttachmentStorageError) throw error;
    throw new ApprovalAttachmentStorageError("APPROVAL_ATTACHMENT_INVALID", "Corrupted image");
  }

  if (outputBuffer.byteLength === 0 || outputBuffer.byteLength > APPROVAL_ATTACHMENT_MAX_BYTES) {
    throw new ApprovalAttachmentStorageError("APPROVAL_ATTACHMENT_INVALID", "Processed image out of bounds");
  }

  const sha256 = createHash("sha256").update(outputBuffer).digest("hex");
  return {
    mimeType: "image/webp",
    ext: "webp",
    bytes: outputBuffer,
    byteSize: outputBuffer.byteLength,
    sha256,
  };
}

function isS3NotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const value = error as {
    name?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  return (
    value.name === "NotFound" ||
    value.name === "NoSuchKey" ||
    value.$metadata?.httpStatusCode === 404
  );
}

export const unavailableApprovalAttachmentStorage: ApprovalAttachmentStorage = {
  available: () => false,
  environment: () => null,
  buildObjectKey() {
    throw new ApprovalAttachmentStorageError("APPROVAL_STORAGE_UNAVAILABLE");
  },
  async putAttachment() {
    throw new ApprovalAttachmentStorageError("APPROVAL_STORAGE_UNAVAILABLE");
  },
  async getAttachment() {
    throw new ApprovalAttachmentStorageError("APPROVAL_STORAGE_UNAVAILABLE");
  },
  async deleteAttachment() {
    throw new ApprovalAttachmentStorageError("APPROVAL_STORAGE_UNAVAILABLE");
  },
};

export function createApprovalAttachmentStorage(
  env: Record<string, string | undefined> = process.env,
  dependencies: ApprovalAttachmentStorageDependencies = {},
): ApprovalAttachmentStorage {
  const config =
    dependencies.config !== undefined ? dependencies.config : loadR2Config(env);
  if (!config) {
    return unavailableApprovalAttachmentStorage;
  }

  let client: S3Send | undefined = dependencies.client;
  const getClient = (): S3Send => {
    client ??= createR2S3Client(config) as unknown as S3Client as unknown as S3Send;
    return client;
  };

  return {
    available: () => true,
    environment: () => config.environment,
    buildObjectKey(requestId, attachmentId, ext) {
      return buildApprovalAttachmentObjectKey(config.environment, requestId, attachmentId, ext);
    },
    async putAttachment(input) {
      const key = assertSafeObjectKey(input.objectKey);
      try {
        await getClient().send(
          new PutObjectCommand({
            Bucket: config.bucket,
            Key: key,
            Body: Buffer.from(input.bytes),
            ContentType: input.mimeType,
            ContentLength: input.bytes.byteLength,
            CacheControl: "private, no-store",
          }),
        );
      } catch {
        throw new ApprovalAttachmentStorageError("APPROVAL_STORAGE_UNAVAILABLE");
      }
    },
    async getAttachment(objectKey) {
      const key = assertSafeObjectKey(objectKey);
      try {
        const result = (await getClient().send(
          new GetObjectCommand({
            Bucket: config.bucket,
            Key: key,
          }),
        )) as {
          ContentLength?: number;
          ContentType?: string;
          Body?: { transformToByteArray(): Promise<Uint8Array> };
        };

        if (!result.Body) {
          throw new ApprovalAttachmentStorageError("APPROVAL_STORAGE_UNAVAILABLE");
        }
        if (
          typeof result.ContentLength === "number" &&
          (result.ContentLength < 1 || result.ContentLength > APPROVAL_ATTACHMENT_MAX_BYTES)
        ) {
          throw new ApprovalAttachmentStorageError("APPROVAL_STORAGE_UNAVAILABLE");
        }
        const bytes = await result.Body.transformToByteArray();
        if (
          bytes.byteLength < 1 ||
          bytes.byteLength > APPROVAL_ATTACHMENT_MAX_BYTES ||
          (typeof result.ContentLength === "number" && bytes.byteLength !== result.ContentLength)
        ) {
          throw new ApprovalAttachmentStorageError("APPROVAL_STORAGE_UNAVAILABLE");
        }
        return {
          bytes,
          contentType: typeof result.ContentType === "string" ? result.ContentType : null,
          contentLength: bytes.byteLength,
        };
      } catch (error) {
        if (isS3NotFound(error)) return null;
        if (error instanceof ApprovalAttachmentStorageError) throw error;
        throw new ApprovalAttachmentStorageError("APPROVAL_STORAGE_UNAVAILABLE");
      }
    },
    async deleteAttachment(objectKey) {
      const key = assertSafeObjectKey(objectKey);
      try {
        await getClient().send(
          new DeleteObjectCommand({
            Bucket: config.bucket,
            Key: key,
          }),
        );
      } catch {
        throw new ApprovalAttachmentStorageError("APPROVAL_STORAGE_UNAVAILABLE");
      }
    },
  };
}

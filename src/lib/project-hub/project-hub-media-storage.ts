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
import { PROJECT_HUB_PROJECT_ID_PATTERN } from "./project-hub-contract.ts";
import {
  PROJECT_MEDIA_MAX_DIMENSION,
  PROJECT_MEDIA_MAX_FILE_BYTES,
  PROJECT_MEDIA_MAX_INPUT_PIXELS,
  PROJECT_MEDIA_MIN_DIMENSION,
  PROJECT_MEDIA_WEBP_QUALITY,
  isMediaUuid,
  type ProjectMediaErrorCode,
} from "./project-hub-media-contract.ts";

export type ProjectMediaInputMimeType = "image/jpeg" | "image/png" | "image/webp";

export type SanitizedProjectPhoto = {
  mimeType: "image/webp";
  bytes: Uint8Array;
  byteSize: number;
  width: number;
  height: number;
  sha256: string;
};

export type StoredProjectPhotoObject = {
  bytes: Uint8Array;
  contentType: string | null;
  contentLength: number;
};

export type ProjectMediaStorage = {
  available(): boolean;
  environment(): DocumentEnvironment | null;
  buildObjectKey(projectId: string, photoId: string): string;
  putPhoto(input: {
    objectKey: string;
    bytes: Uint8Array;
    mimeType?: string;
  }): Promise<void>;
  getPhoto(objectKey: string): Promise<StoredProjectPhotoObject | null>;
  deletePhoto(objectKey: string): Promise<void>;
};

type S3Send = { send(command: unknown): Promise<unknown> };

export type ProjectMediaStorageDependencies = {
  client?: S3Send;
  config?: R2Config | null;
};

export class ProjectMediaStorageError extends Error {
  readonly code: ProjectMediaErrorCode;

  constructor(code: ProjectMediaErrorCode, message?: string) {
    super(message ?? code);
    this.name = "ProjectMediaStorageError";
    this.code = code;
  }
}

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

function detectMagicMimeType(bytes: Uint8Array): ProjectMediaInputMimeType | null {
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

function assertSafeProjectId(projectId: string): string {
  if (
    typeof projectId !== "string" ||
    projectId.includes("..") ||
    projectId.includes("/") ||
    projectId.includes("\\") ||
    !PROJECT_HUB_PROJECT_ID_PATTERN.test(projectId)
  ) {
    throw new ProjectMediaStorageError("PROJECT_INPUT_INVALID", "Invalid project_id for storage key");
  }
  return projectId;
}

function assertSafeObjectKey(objectKey: string): string {
  if (
    typeof objectKey !== "string" ||
    objectKey.trim() === "" ||
    objectKey.startsWith("/") ||
    objectKey.includes("..") ||
    objectKey.includes("\\")
  ) {
    throw new ProjectMediaStorageError("PROJECT_INPUT_INVALID", "Invalid media storage key");
  }
  return objectKey;
}

export function buildProjectMediaObjectKey(
  environment: DocumentEnvironment,
  projectId: string,
  photoId: string,
): string {
  const safeProjectId = assertSafeProjectId(projectId);
  if (!isMediaUuid(photoId)) {
    throw new ProjectMediaStorageError("PROJECT_INPUT_INVALID", "Invalid photo_id for storage key");
  }
  return `${environment}/project-media/${safeProjectId}/${photoId.trim().toLowerCase()}.webp`;
}

export async function sanitizeProjectPhoto(input: {
  bytes: Uint8Array;
  declaredMimeType?: string | null;
}): Promise<SanitizedProjectPhoto> {
  const buf = Buffer.isBuffer(input.bytes) ? input.bytes : Buffer.from(input.bytes);
  if (buf.byteLength === 0 || buf.byteLength > PROJECT_MEDIA_MAX_FILE_BYTES) {
    throw new ProjectMediaStorageError("PROJECT_MEDIA_FILE_INVALID", "Invalid photo file size");
  }

  if (containsEmbeddedMarkup(buf)) {
    throw new ProjectMediaStorageError(
      "PROJECT_MEDIA_FILE_INVALID",
      "Embedded markup or SVG is not allowed",
    );
  }

  const detectedMime = detectMagicMimeType(buf);
  if (!detectedMime) {
    throw new ProjectMediaStorageError(
      "PROJECT_MEDIA_FILE_INVALID",
      "Unsupported or unrecognized image format",
    );
  }

  const declared = normalizeDeclaredMimeType(input.declaredMimeType);
  if (
    declared !== "" &&
    declared !== "application/octet-stream" &&
    declared !== detectedMime
  ) {
    throw new ProjectMediaStorageError(
      "PROJECT_MEDIA_FILE_INVALID",
      "Declared MIME type does not match file content",
    );
  }

  const expectedSharpFormat =
    detectedMime === "image/jpeg"
      ? "jpeg"
      : detectedMime === "image/png"
        ? "png"
        : "webp";

  let outputBuffer: Buffer;
  let width: number;
  let height: number;

  try {
    const metadata = await sharp(buf, {
      failOn: "error",
      limitInputPixels: PROJECT_MEDIA_MAX_INPUT_PIXELS,
    }).metadata();

    if (metadata.format !== expectedSharpFormat) {
      throw new ProjectMediaStorageError("PROJECT_MEDIA_FILE_INVALID", "Image format mismatch");
    }

    const encoded = await sharp(buf, {
      failOn: "error",
      limitInputPixels: PROJECT_MEDIA_MAX_INPUT_PIXELS,
    })
      .rotate()
      .resize({
        width: PROJECT_MEDIA_MAX_DIMENSION,
        height: PROJECT_MEDIA_MAX_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: PROJECT_MEDIA_WEBP_QUALITY })
      .toBuffer({ resolveWithObject: true });

    outputBuffer = encoded.data;
    width = encoded.info.width;
    height = encoded.info.height;
  } catch (error) {
    if (error instanceof ProjectMediaStorageError) throw error;
    throw new ProjectMediaStorageError("PROJECT_MEDIA_FILE_INVALID", "Invalid or corrupted image");
  }

  if (
    outputBuffer.byteLength === 0 ||
    outputBuffer.byteLength > PROJECT_MEDIA_MAX_FILE_BYTES ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < PROJECT_MEDIA_MIN_DIMENSION ||
    height < PROJECT_MEDIA_MIN_DIMENSION
  ) {
    throw new ProjectMediaStorageError("PROJECT_MEDIA_FILE_INVALID", "Processed image out of bounds");
  }

  const sha256 = createHash("sha256").update(outputBuffer).digest("hex");
  return {
    mimeType: "image/webp",
    bytes: outputBuffer,
    byteSize: outputBuffer.byteLength,
    width,
    height,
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

export const unavailableProjectMediaStorage: ProjectMediaStorage = {
  available: () => false,
  environment: () => null,
  buildObjectKey() {
    throw new ProjectMediaStorageError("PROJECT_MEDIA_STORAGE_UNAVAILABLE");
  },
  async putPhoto() {
    throw new ProjectMediaStorageError("PROJECT_MEDIA_STORAGE_UNAVAILABLE");
  },
  async getPhoto() {
    throw new ProjectMediaStorageError("PROJECT_MEDIA_STORAGE_UNAVAILABLE");
  },
  async deletePhoto() {
    throw new ProjectMediaStorageError("PROJECT_MEDIA_STORAGE_UNAVAILABLE");
  },
};

export function createProjectMediaStorage(
  env: Record<string, string | undefined> = process.env,
  dependencies: ProjectMediaStorageDependencies = {},
): ProjectMediaStorage {
  const config =
    dependencies.config !== undefined ? dependencies.config : loadR2Config(env);
  if (!config) {
    return unavailableProjectMediaStorage;
  }

  let client: S3Send | undefined = dependencies.client;
  const getClient = (): S3Send => {
    client ??= createR2S3Client(config) as unknown as S3Client as unknown as S3Send;
    return client;
  };

  return {
    available: () => true,
    environment: () => config.environment,
    buildObjectKey(projectId, photoId) {
      return buildProjectMediaObjectKey(config.environment, projectId, photoId);
    },
    async putPhoto(input) {
      const key = assertSafeObjectKey(input.objectKey);
      try {
        await getClient().send(
          new PutObjectCommand({
            Bucket: config.bucket,
            Key: key,
            Body: Buffer.from(input.bytes),
            ContentType: input.mimeType ?? "image/webp",
            ContentLength: input.bytes.byteLength,
            CacheControl: "public, max-age=31536000, immutable",
          }),
        );
      } catch {
        throw new ProjectMediaStorageError("PROJECT_MEDIA_STORAGE_UNAVAILABLE");
      }
    },
    async getPhoto(objectKey) {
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
          throw new ProjectMediaStorageError("PROJECT_MEDIA_STORAGE_UNAVAILABLE");
        }
        if (
          typeof result.ContentLength === "number" &&
          (result.ContentLength < 1 || result.ContentLength > PROJECT_MEDIA_MAX_FILE_BYTES)
        ) {
          throw new ProjectMediaStorageError("PROJECT_MEDIA_STORAGE_UNAVAILABLE");
        }
        const bytes = await result.Body.transformToByteArray();
        if (
          bytes.byteLength < 1 ||
          bytes.byteLength > PROJECT_MEDIA_MAX_FILE_BYTES ||
          (typeof result.ContentLength === "number" &&
            bytes.byteLength !== result.ContentLength)
        ) {
          throw new ProjectMediaStorageError("PROJECT_MEDIA_STORAGE_UNAVAILABLE");
        }
        return {
          bytes,
          contentType: typeof result.ContentType === "string" ? result.ContentType : null,
          contentLength: bytes.byteLength,
        };
      } catch (error) {
        if (isS3NotFound(error)) return null;
        if (error instanceof ProjectMediaStorageError) throw error;
        throw new ProjectMediaStorageError("PROJECT_MEDIA_STORAGE_UNAVAILABLE");
      }
    },
    async deletePhoto(objectKey) {
      const key = assertSafeObjectKey(objectKey);
      try {
        await getClient().send(
          new DeleteObjectCommand({
            Bucket: config.bucket,
            Key: key,
          }),
        );
      } catch {
        throw new ProjectMediaStorageError("PROJECT_MEDIA_STORAGE_UNAVAILABLE");
      }
    },
  };
}

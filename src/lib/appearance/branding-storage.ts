import "server-only";

import { createHash } from "node:crypto";
import path from "node:path";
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
import {
  AppearanceValidationError,
  FAVICON_ICO_MAX_DIMENSION,
  FAVICON_ICO_MAX_IMAGES,
  FAVICON_ICO_MIN_DIMENSION,
  FAVICON_MAX_BYTES,
  FAVICON_PNG_MAX_DIMENSION,
  FAVICON_PNG_MIN_DIMENSION,
  LOGO_MAX_BYTES,
  LOGO_MAX_DIMENSION,
  LOGO_MIN_DIMENSION,
  PORTAL_LOGO_MAX_BYTES,
  PORTAL_LOGO_MAX_DIMENSION,
  PORTAL_LOGO_MIN_DIMENSION,
  SKIN_RASTER_MAX_BYTES,
  SKIN_RASTER_MAX_DIMENSION,
  SKIN_RASTER_MIN_DIMENSION,
  isAppearanceUuid,
  type BrandingAssetKind,
  type BrandingAssetMimeType,
} from "./contract.ts";

export type SanitizedBrandingAsset = {
  kind: BrandingAssetKind;
  mimeType: BrandingAssetMimeType;
  ext: "png" | "webp" | "ico";
  bytes: Uint8Array;
  byteSize: number;
  width: number;
  height: number;
  sha256: string;
};

export type StoredBrandingObject = {
  bytes: Uint8Array;
  contentType: string | null;
  contentLength: number;
};

export type BrandingStorage = {
  available(): boolean;
  environment(): DocumentEnvironment | null;
  buildObjectKey(
    kind: BrandingAssetKind,
    assetId: string,
    mimeType: BrandingAssetMimeType,
  ): string;
  putAsset(input: {
    objectKey: string;
    mimeType: BrandingAssetMimeType;
    bytes: Uint8Array;
  }): Promise<void>;
  getAsset(objectKey: string): Promise<StoredBrandingObject | null>;
  deleteAsset(objectKey: string): Promise<void>;
};

type S3Send = { send(command: unknown): Promise<unknown> };

export type BrandingStorageDependencies = {
  client?: S3Send;
  config?: R2Config | null;
};

const EMBEDDED_MARKUP_NEEDLES = [
  "<script",
  "<html",
  "<?php",
  "<svg",
  "<!doctype",
] as const;

const MIME_TO_EXT: Readonly<Record<BrandingAssetMimeType, "png" | "webp" | "ico">> = {
  "image/png": "png",
  "image/webp": "webp",
  "image/x-icon": "ico",
};

const EXT_TO_MIME: Readonly<Record<string, BrandingAssetMimeType>> = {
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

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

function isIcoMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x01 &&
    bytes[3] === 0x00
  );
}

function detectMagicMimeType(bytes: Uint8Array): BrandingAssetMimeType | null {
  if (isPngMagic(bytes)) return "image/png";
  if (isWebpMagic(bytes)) return "image/webp";
  if (isIcoMagic(bytes)) return "image/x-icon";
  return null;
}

function containsEmbeddedMarkup(bytes: Uint8Array): boolean {
  const sample = Buffer.from(bytes).toString("latin1").toLowerCase();
  return EMBEDDED_MARKUP_NEEDLES.some((needle) => sample.includes(needle));
}

function normalizeDeclaredMimeType(raw: string | null | undefined): string {
  const normalized = raw?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalized === "image/vnd.microsoft.icon") {
    return "image/x-icon";
  }
  return normalized;
}

function validateAndMeasureIco(buf: Buffer): { width: number; height: number } {
  if (buf.byteLength < 6 + 16) {
    throw new AppearanceValidationError(
      "BRANDING_ASSET_INVALID",
      "Invalid ICO header",
    );
  }
  const imageCount = buf.readUInt16LE(4);
  if (imageCount < 1 || imageCount > FAVICON_ICO_MAX_IMAGES) {
    throw new AppearanceValidationError(
      "BRANDING_ASSET_INVALID",
      "Invalid ICO image count",
    );
  }
  const directoryEnd = 6 + imageCount * 16;
  if (buf.byteLength < directoryEnd) {
    throw new AppearanceValidationError(
      "BRANDING_ASSET_INVALID",
      "Truncated ICO directory",
    );
  }

  let maxWidth = 0;
  let maxHeight = 0;

  for (let i = 0; i < imageCount; i += 1) {
    const offset = 6 + i * 16;
    const rawW = buf[offset];
    const rawH = buf[offset + 1];
    const width = rawW === 0 ? 256 : rawW;
    const height = rawH === 0 ? 256 : rawH;

    if (
      width < FAVICON_ICO_MIN_DIMENSION ||
      width > FAVICON_ICO_MAX_DIMENSION ||
      height < FAVICON_ICO_MIN_DIMENSION ||
      height > FAVICON_ICO_MAX_DIMENSION
    ) {
      throw new AppearanceValidationError(
        "BRANDING_ASSET_INVALID",
        "ICO icon dimensions out of bounds (16..256)",
      );
    }

    const bytesInRes = buf.readUInt32LE(offset + 8);
    const imageOffset = buf.readUInt32LE(offset + 12);
    if (
      bytesInRes < 8 ||
      imageOffset < directoryEnd ||
      imageOffset + bytesInRes > buf.byteLength
    ) {
      throw new AppearanceValidationError(
        "BRANDING_ASSET_INVALID",
        "Invalid ICO entry offset or size",
      );
    }

    const slice = buf.subarray(imageOffset, imageOffset + bytesInRes);
    const isEmbeddedPng = isPngMagic(slice);
    const isDibHeader =
      slice.byteLength >= 40 && slice.readUInt32LE(0) === 40;
    if (!isEmbeddedPng && !isDibHeader) {
      throw new AppearanceValidationError(
        "BRANDING_ASSET_INVALID",
        "Unsupported ICO payload image format",
      );
    }

    maxWidth = Math.max(maxWidth, width);
    maxHeight = Math.max(maxHeight, height);
  }

  return { width: maxWidth, height: maxHeight };
}

export async function sanitizeBrandingAsset(input: {
  kind: BrandingAssetKind;
  bytes: Uint8Array;
  fileName?: string | null;
  declaredMimeType?: string | null;
}): Promise<SanitizedBrandingAsset> {
  if (
    input.kind !== "logo" &&
    input.kind !== "favicon" &&
    input.kind !== "skin_raster" &&
    input.kind !== "portal_logo"
  ) {
    throw new AppearanceValidationError(
      "BRANDING_ASSET_INVALID",
      "Invalid branding asset kind",
    );
  }

  const buf = Buffer.isBuffer(input.bytes)
    ? input.bytes
    : Buffer.from(input.bytes);

  if (buf.byteLength === 0) {
    throw new AppearanceValidationError(
      "BRANDING_ASSET_INVALID",
      "Branding asset cannot be empty",
    );
  }

  const maxBytes =
    input.kind === "favicon"
      ? FAVICON_MAX_BYTES
      : input.kind === "skin_raster"
        ? SKIN_RASTER_MAX_BYTES
        : input.kind === "portal_logo"
          ? PORTAL_LOGO_MAX_BYTES
          : LOGO_MAX_BYTES;
  if (buf.byteLength > maxBytes) {
    throw new AppearanceValidationError(
      "BRANDING_ASSET_TOO_LARGE",
      input.kind === "favicon"
        ? "Favicon exceeds 512 KB limit"
        : input.kind === "skin_raster"
          ? "Skin raster exceeds 2 MB limit"
          : input.kind === "portal_logo"
            ? "Portal logo exceeds 2 MB limit"
            : "Logo exceeds 2 MB limit",
    );
  }

  if (containsEmbeddedMarkup(buf)) {
    throw new AppearanceValidationError(
      "BRANDING_ASSET_INVALID",
      "Embedded markup or SVG is not allowed",
    );
  }

  const detectedMime = detectMagicMimeType(buf);
  if (!detectedMime) {
    throw new AppearanceValidationError(
      "BRANDING_ASSET_INVALID",
      "Unsupported or unrecognized image format",
    );
  }

  if (
    (input.kind === "logo" ||
      input.kind === "skin_raster" ||
      input.kind === "portal_logo") &&
    detectedMime !== "image/png" &&
    detectedMime !== "image/webp"
  ) {
    throw new AppearanceValidationError(
      "BRANDING_ASSET_INVALID",
      input.kind === "skin_raster"
        ? "Skin raster must be PNG or WebP"
        : input.kind === "portal_logo"
          ? "Portal logo must be PNG or WebP"
          : "Logo must be PNG or WebP",
    );
  }

  if (
    input.kind === "favicon" &&
    detectedMime !== "image/png" &&
    detectedMime !== "image/x-icon"
  ) {
    throw new AppearanceValidationError(
      "BRANDING_ASSET_INVALID",
      "Favicon must be PNG or ICO",
    );
  }

  const declared = normalizeDeclaredMimeType(input.declaredMimeType);
  if (declared !== "" && declared !== detectedMime) {
    throw new AppearanceValidationError(
      "BRANDING_ASSET_INVALID",
      "Declared MIME type does not match file content",
    );
  }

  if (input.fileName) {
    const ext = path.posix.extname(input.fileName.trim()).toLowerCase();
    if (ext !== "") {
      const mapped = EXT_TO_MIME[ext];
      if (!mapped || mapped !== detectedMime) {
        throw new AppearanceValidationError(
          "BRANDING_ASSET_INVALID",
          "File extension does not match file content",
        );
      }
    }
  }

  if (detectedMime === "image/x-icon") {
    const dims = validateAndMeasureIco(buf);
    const sha256 = createHash("sha256").update(buf).digest("hex");
    return {
      kind: input.kind,
      mimeType: "image/x-icon",
      ext: "ico",
      bytes: buf,
      byteSize: buf.byteLength,
      width: dims.width,
      height: dims.height,
      sha256,
    };
  }

  const minDim =
    input.kind === "favicon"
      ? FAVICON_PNG_MIN_DIMENSION
      : input.kind === "skin_raster"
        ? SKIN_RASTER_MIN_DIMENSION
        : input.kind === "portal_logo"
          ? PORTAL_LOGO_MIN_DIMENSION
          : LOGO_MIN_DIMENSION;
  const maxDim =
    input.kind === "favicon"
      ? FAVICON_PNG_MAX_DIMENSION
      : input.kind === "skin_raster"
        ? SKIN_RASTER_MAX_DIMENSION
        : input.kind === "portal_logo"
          ? PORTAL_LOGO_MAX_DIMENSION
          : LOGO_MAX_DIMENSION;
  const expectedSharpFormat = detectedMime === "image/png" ? "png" : "webp";

  let sanitizedBuffer: Buffer;
  let finalWidth: number;
  let finalHeight: number;

  try {
    const metadata = await sharp(buf, {
      failOn: "error",
      limitInputPixels: 25_000_000,
    }).metadata();

    if (metadata.format !== expectedSharpFormat) {
      throw new AppearanceValidationError(
        "BRANDING_ASSET_INVALID",
        "Image format mismatch",
      );
    }

    if (
      typeof metadata.width !== "number" ||
      typeof metadata.height !== "number" ||
      !Number.isSafeInteger(metadata.width) ||
      !Number.isSafeInteger(metadata.height) ||
      metadata.width < minDim ||
      metadata.width > maxDim ||
      metadata.height < minDim ||
      metadata.height > maxDim
    ) {
      throw new AppearanceValidationError(
        "BRANDING_ASSET_INVALID",
        `Image dimensions must be between ${minDim} and ${maxDim} px`,
      );
    }

    const pipeline = sharp(buf, {
      failOn: "error",
      limitInputPixels: 25_000_000,
    }).rotate();

    const encoded =
      detectedMime === "image/png"
        ? await pipeline.png().toBuffer({ resolveWithObject: true })
        : await pipeline.webp({ quality: 92 }).toBuffer({ resolveWithObject: true });

    sanitizedBuffer = encoded.data;
    finalWidth = encoded.info.width;
    finalHeight = encoded.info.height;
  } catch (error) {
    if (error instanceof AppearanceValidationError) {
      throw error;
    }
    throw new AppearanceValidationError(
      "BRANDING_ASSET_INVALID",
      "Invalid or corrupted image file",
    );
  }

  if (
    sanitizedBuffer.byteLength === 0 ||
    sanitizedBuffer.byteLength > maxBytes
  ) {
    throw new AppearanceValidationError(
      "BRANDING_ASSET_TOO_LARGE",
      "Sanitized image exceeds size limit",
    );
  }

  if (
    finalWidth < minDim ||
    finalWidth > maxDim ||
    finalHeight < minDim ||
    finalHeight > maxDim
  ) {
    throw new AppearanceValidationError(
      "BRANDING_ASSET_INVALID",
      "Image dimensions out of bounds",
    );
  }

  const sha256 = createHash("sha256").update(sanitizedBuffer).digest("hex");

  return {
    kind: input.kind,
    mimeType: detectedMime,
    ext: MIME_TO_EXT[detectedMime],
    bytes: sanitizedBuffer,
    byteSize: sanitizedBuffer.byteLength,
    width: finalWidth,
    height: finalHeight,
    sha256,
  };
}

export function buildBrandingObjectKey(
  environment: DocumentEnvironment,
  kind: BrandingAssetKind,
  assetId: string,
  mimeType: BrandingAssetMimeType,
): string {
  if (!isAppearanceUuid(assetId)) {
    throw new AppearanceValidationError(
      "BRANDING_ASSET_INVALID",
      "Invalid asset UUID for storage key",
    );
  }
  const ext = MIME_TO_EXT[mimeType];
  const normalizedId = assetId.trim().toLowerCase();
  if (kind === "portal_logo") {
    return `branding/${environment}/portal-logos/${normalizedId}.${ext}`;
  }
  return `${environment}/org-branding/${kind}/${normalizedId}.${ext}`;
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

export const unavailableBrandingStorage: BrandingStorage = {
  available: () => false,
  environment: () => null,
  buildObjectKey() {
    throw new AppearanceValidationError("BRANDING_STORAGE_UNAVAILABLE");
  },
  async putAsset() {
    throw new AppearanceValidationError("BRANDING_STORAGE_UNAVAILABLE");
  },
  async getAsset() {
    throw new AppearanceValidationError("BRANDING_STORAGE_UNAVAILABLE");
  },
  async deleteAsset() {
    throw new AppearanceValidationError("BRANDING_STORAGE_UNAVAILABLE");
  },
};

export function createBrandingStorage(
  env: Record<string, string | undefined> = process.env,
  dependencies: BrandingStorageDependencies = {},
): BrandingStorage {
  const config =
    dependencies.config !== undefined ? dependencies.config : loadR2Config(env);
  if (!config) {
    return unavailableBrandingStorage;
  }

  let client: S3Send | undefined = dependencies.client;
  const getClient = (): S3Send => {
    client ??= createR2S3Client(config) as unknown as S3Client as unknown as S3Send;
    return client;
  };

  return {
    available: () => true,
    environment: () => config.environment,
    buildObjectKey(kind, assetId, mimeType) {
      return buildBrandingObjectKey(
        config.environment,
        kind,
        assetId,
        mimeType,
      );
    },
    async putAsset(input) {
      try {
        await getClient().send(
          new PutObjectCommand({
            Bucket: config.bucket,
            Key: input.objectKey,
            Body: Buffer.from(input.bytes),
            ContentType: input.mimeType,
            ContentLength: input.bytes.byteLength,
            CacheControl: "public, max-age=31536000, immutable",
          }),
        );
      } catch {
        throw new AppearanceValidationError("BRANDING_STORAGE_UNAVAILABLE");
      }
    },
    async getAsset(objectKey) {
      try {
        const result = (await getClient().send(
          new GetObjectCommand({
            Bucket: config.bucket,
            Key: objectKey,
          }),
        )) as {
          ContentLength?: number;
          ContentType?: string;
          Body?: { transformToByteArray(): Promise<Uint8Array> };
        };

        if (!result.Body) {
          throw new AppearanceValidationError("BRANDING_STORAGE_UNAVAILABLE");
        }
        if (
          typeof result.ContentLength === "number" &&
          (result.ContentLength < 1 || result.ContentLength > LOGO_MAX_BYTES)
        ) {
          throw new AppearanceValidationError("BRANDING_STORAGE_UNAVAILABLE");
        }
        const bytes = await result.Body.transformToByteArray();
        if (
          bytes.byteLength < 1 ||
          bytes.byteLength > LOGO_MAX_BYTES ||
          (typeof result.ContentLength === "number" &&
            bytes.byteLength !== result.ContentLength)
        ) {
          throw new AppearanceValidationError("BRANDING_STORAGE_UNAVAILABLE");
        }
        return {
          bytes,
          contentType:
            typeof result.ContentType === "string" ? result.ContentType : null,
          contentLength: bytes.byteLength,
        };
      } catch (error) {
        if (isS3NotFound(error)) return null;
        if (error instanceof AppearanceValidationError) throw error;
        throw new AppearanceValidationError("BRANDING_STORAGE_UNAVAILABLE");
      }
    },
    async deleteAsset(objectKey) {
      try {
        await getClient().send(
          new DeleteObjectCommand({
            Bucket: config.bucket,
            Key: objectKey,
          }),
        );
      } catch {
        throw new AppearanceValidationError("BRANDING_STORAGE_UNAVAILABLE");
      }
    },
  };
}

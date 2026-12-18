import "server-only";

import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import {
  APPROVAL_ATTACHMENT_MAX_BYTES,
  ApprovalAttachmentStorageError,
  sanitizeApprovalAttachment,
  type SanitizedApprovalAttachment,
  type StoredApprovalAttachmentObject,
} from "../approvals/attachment-storage.ts";
import type { DocumentEnvironment } from "../direct-entry/document-r2-contract.ts";
import {
  createR2S3Client,
  loadR2Config,
  type R2Config,
} from "../direct-entry/r2-document-storage.ts";
import { BRANCH_UUID_PATTERN } from "./branch-contract.ts";

export const BRANCH_ATTACHMENT_MAX_BYTES = APPROVAL_ATTACHMENT_MAX_BYTES;

export type SanitizedBranchAttachment = SanitizedApprovalAttachment;
export type StoredBranchAttachmentObject = StoredApprovalAttachmentObject;

export type BranchAttachmentStorageErrorCode =
  | "BRANCH_ATTACHMENT_INVALID"
  | "BRANCH_STORAGE_UNAVAILABLE";

export class BranchAttachmentStorageError extends Error {
  readonly code: BranchAttachmentStorageErrorCode;

  constructor(code: BranchAttachmentStorageErrorCode, message?: string) {
    super(message ?? code);
    this.name = "BranchAttachmentStorageError";
    this.code = code;
  }
}

export type BranchAttachmentStorage = {
  available(): boolean;
  environment(): DocumentEnvironment | null;
  buildObjectKey(branchId: string, attachmentId: string, ext: "webp" | "pdf"): string;
  putAttachment(input: {
    objectKey: string;
    bytes: Uint8Array;
    mimeType: string;
  }): Promise<void>;
  getAttachment(objectKey: string): Promise<StoredBranchAttachmentObject | null>;
  deleteAttachment(objectKey: string): Promise<void>;
};

type S3Send = { send(command: unknown): Promise<unknown> };

export type BranchAttachmentStorageDependencies = {
  client?: S3Send;
  config?: R2Config | null;
};

function assertSafeObjectKey(objectKey: string): string {
  if (
    typeof objectKey !== "string" ||
    objectKey.trim() === "" ||
    objectKey.startsWith("/") ||
    objectKey.includes("..") ||
    objectKey.includes("\\")
  ) {
    throw new BranchAttachmentStorageError("BRANCH_ATTACHMENT_INVALID", "Invalid storage key");
  }
  return objectKey;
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

export function buildBranchAttachmentObjectKey(
  environment: DocumentEnvironment,
  branchId: string,
  attachmentId: string,
  ext: "webp" | "pdf",
): string {
  if (!BRANCH_UUID_PATTERN.test(branchId) || !BRANCH_UUID_PATTERN.test(attachmentId)) {
    throw new BranchAttachmentStorageError("BRANCH_ATTACHMENT_INVALID", "Invalid attachment UUID");
  }
  return `${environment}/company-attachments/branch/${branchId.toLowerCase()}/${attachmentId.toLowerCase()}.${ext}`;
}

export function buildAssetAttachmentObjectKey(
  environment: DocumentEnvironment,
  assetId: string,
  attachmentId: string,
  ext: "webp" | "pdf",
): string {
  if (!BRANCH_UUID_PATTERN.test(assetId) || !BRANCH_UUID_PATTERN.test(attachmentId)) {
    throw new BranchAttachmentStorageError("BRANCH_ATTACHMENT_INVALID", "Invalid attachment UUID");
  }
  return `${environment}/company-attachments/asset/${assetId.toLowerCase()}/${attachmentId.toLowerCase()}.${ext}`;
}

export async function sanitizeBranchAttachment(input: {
  bytes: Uint8Array;
  declaredMimeType?: string | null;
}): Promise<SanitizedBranchAttachment> {
  try {
    return await sanitizeApprovalAttachment(input);
  } catch (error) {
    if (error instanceof ApprovalAttachmentStorageError) {
      throw new BranchAttachmentStorageError(
        error.code === "APPROVAL_STORAGE_UNAVAILABLE"
          ? "BRANCH_STORAGE_UNAVAILABLE"
          : "BRANCH_ATTACHMENT_INVALID",
        error.message,
      );
    }
    throw new BranchAttachmentStorageError("BRANCH_ATTACHMENT_INVALID");
  }
}

export const unavailableBranchAttachmentStorage: BranchAttachmentStorage = {
  available: () => false,
  environment: () => null,
  buildObjectKey() {
    throw new BranchAttachmentStorageError("BRANCH_STORAGE_UNAVAILABLE");
  },
  async putAttachment() {
    throw new BranchAttachmentStorageError("BRANCH_STORAGE_UNAVAILABLE");
  },
  async getAttachment() {
    throw new BranchAttachmentStorageError("BRANCH_STORAGE_UNAVAILABLE");
  },
  async deleteAttachment() {
    throw new BranchAttachmentStorageError("BRANCH_STORAGE_UNAVAILABLE");
  },
};

export function createBranchAttachmentStorage(
  env: Record<string, string | undefined> = process.env,
  dependencies: BranchAttachmentStorageDependencies = {},
): BranchAttachmentStorage {
  const config =
    dependencies.config !== undefined ? dependencies.config : loadR2Config(env);
  if (!config) {
    return unavailableBranchAttachmentStorage;
  }

  let client: S3Send | undefined = dependencies.client;
  const getClient = (): S3Send => {
    client ??= createR2S3Client(config) as unknown as S3Client as unknown as S3Send;
    return client;
  };

  return {
    available: () => true,
    environment: () => config.environment,
    buildObjectKey(branchId, attachmentId, ext) {
      return buildBranchAttachmentObjectKey(config.environment, branchId, attachmentId, ext);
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
        throw new BranchAttachmentStorageError("BRANCH_STORAGE_UNAVAILABLE");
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
          throw new BranchAttachmentStorageError("BRANCH_STORAGE_UNAVAILABLE");
        }
        if (
          typeof result.ContentLength === "number" &&
          (result.ContentLength < 1 || result.ContentLength > BRANCH_ATTACHMENT_MAX_BYTES)
        ) {
          throw new BranchAttachmentStorageError("BRANCH_STORAGE_UNAVAILABLE");
        }
        const bytes = await result.Body.transformToByteArray();
        if (
          bytes.byteLength < 1 ||
          bytes.byteLength > BRANCH_ATTACHMENT_MAX_BYTES ||
          (typeof result.ContentLength === "number" && bytes.byteLength !== result.ContentLength)
        ) {
          throw new BranchAttachmentStorageError("BRANCH_STORAGE_UNAVAILABLE");
        }
        return {
          bytes,
          contentType: typeof result.ContentType === "string" ? result.ContentType : null,
          contentLength: bytes.byteLength,
        };
      } catch (error) {
        if (isS3NotFound(error)) return null;
        if (error instanceof BranchAttachmentStorageError) throw error;
        throw new BranchAttachmentStorageError("BRANCH_STORAGE_UNAVAILABLE");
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
        throw new BranchAttachmentStorageError("BRANCH_STORAGE_UNAVAILABLE");
      }
    },
  };
}

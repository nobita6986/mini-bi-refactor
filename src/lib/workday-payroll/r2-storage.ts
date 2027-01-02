import "server-only";

import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import type { DocumentEnvironment } from "../direct-entry/document-r2-contract.ts";
import {
  createR2S3Client,
  loadR2Config,
  type R2Config,
} from "../direct-entry/r2-document-storage.ts";
import { XLSX_CONTENT_TYPE } from "../export/spreadsheet-security.ts";

export type WorkdayPayrollStorage = {
  available(): boolean;
  environment(): DocumentEnvironment | null;
  buildObjectKey(
    periodId: string,
    batchRef: string,
    sha256: string,
    ext?: "xlsx" | "xls",
  ): string;
  putWorkbook(input: {
    objectKey: string;
    bytes: Uint8Array;
    sha256: string;
    contentType?: string;
  }): Promise<void>;
  deleteWorkbook(objectKey: string): Promise<void>;
  buildPayslipEvidenceKey?(
    payslipBatchId: string,
    uploadId: string,
    ext: string,
  ): string;
  buildWeeklyTimesheetKey?(
    subperiodId: string,
    uploadId: string,
    ext: string,
  ): string;
  putObject?(input: {
    objectKey: string;
    bytes: Uint8Array;
    contentType: string;
    sha256: string;
  }): Promise<void>;
  getObjectBounded?(
    objectKey: string,
    maxBytes: number,
  ): Promise<Uint8Array | null>;
};

export class WorkdayStorageError extends Error {
  readonly code = "WORKDAY_STORAGE_UNAVAILABLE" as const;

  constructor(message = "Workday payroll object storage unavailable") {
    super(message);
    this.name = "WorkdayStorageError";
  }
}

type S3Send = { send(command: unknown): Promise<unknown> };

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_RE = /^[0-9a-f]{64}$/;

function assertSafeKey(objectKey: string): string {
  if (
    typeof objectKey !== "string" ||
    objectKey.trim() === "" ||
    objectKey.startsWith("/") ||
    objectKey.includes("..") ||
    objectKey.includes("\\")
  ) {
    throw new WorkdayStorageError("Invalid workday object key");
  }
  return objectKey;
}

export function createR2WorkdayPayrollStorage(dependencies: {
  client?: S3Send;
  config?: R2Config | null;
} = {}): WorkdayPayrollStorage {
  const hasExplicitConfig = Object.prototype.hasOwnProperty.call(dependencies, "config");
  let cachedConfig: R2Config | null | undefined = hasExplicitConfig
    ? (dependencies.config ?? null)
    : undefined;
  let cachedClient: S3Send | null = dependencies.client ?? null;

  function resolveConfig(): R2Config | null {
    if (cachedConfig !== undefined) return cachedConfig;
    try {
      cachedConfig = loadR2Config(process.env);
    } catch {
      cachedConfig = null;
    }
    return cachedConfig;
  }

  function requireReady(): { config: R2Config; client: S3Send } {
    const config = resolveConfig();
    if (!config) {
      throw new WorkdayStorageError("R2 storage is not configured");
    }
    if (!cachedClient) {
      cachedClient = createR2S3Client(config);
    }
    return { config, client: cachedClient };
  }

  return {
    available() {
      return resolveConfig() !== null;
    },
    environment() {
      return resolveConfig()?.environment ?? null;
    },
    buildObjectKey(periodId, batchRef, sha256, ext = "xlsx") {
      const env = resolveConfig()?.environment;
      if (!env) {
        throw new WorkdayStorageError("R2 storage is not configured");
      }
      if (!UUID_RE.test(periodId) || !UUID_RE.test(batchRef) || !SHA256_RE.test(sha256)) {
        throw new WorkdayStorageError("Invalid parameters for workday object key");
      }
      const safeExt = ext === "xls" ? "xls" : "xlsx";
      return `${env}/workday-payroll/${periodId.toLowerCase()}/${batchRef.toLowerCase()}_${sha256.slice(0, 12)}.${safeExt}`;
    },
    async putWorkbook({ objectKey, bytes, sha256, contentType }) {
      const { config, client } = requireReady();
      const key = assertSafeKey(objectKey);
      if (!SHA256_RE.test(sha256) || bytes.byteLength === 0) {
        throw new WorkdayStorageError("Invalid workbook payload");
      }
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: config.bucket,
            Key: key,
            Body: Buffer.from(bytes),
            ContentType: contentType || XLSX_CONTENT_TYPE,
            ContentLength: bytes.byteLength,
            Metadata: { sha256 },
          }),
        );
      } catch {
        throw new WorkdayStorageError("Failed to upload workday workbook to R2");
      }
    },
    async deleteWorkbook(objectKey) {
      const { config, client } = requireReady();
      const key = assertSafeKey(objectKey);
      try {
        await client.send(
          new DeleteObjectCommand({
            Bucket: config.bucket,
            Key: key,
          }),
        );
      } catch {
        throw new WorkdayStorageError("Failed to delete workday workbook from R2");
      }
    },
    buildPayslipEvidenceKey(payslipBatchId, uploadId, ext) {
      const env = resolveConfig()?.environment;
      if (!env) {
        throw new WorkdayStorageError("R2 storage is not configured");
      }
      const cleanExt = ext.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!UUID_RE.test(payslipBatchId) || !UUID_RE.test(uploadId) || !cleanExt) {
        throw new WorkdayStorageError("Invalid parameters for payslip evidence key");
      }
      return `${env}/workday-payroll/payslip-evidence/${payslipBatchId.toLowerCase()}/${uploadId.toLowerCase()}.${cleanExt}`;
    },
    buildWeeklyTimesheetKey(subperiodId, uploadId, ext) {
      const env = resolveConfig()?.environment;
      if (!env) {
        throw new WorkdayStorageError("R2 storage is not configured");
      }
      const cleanExt = ext.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!UUID_RE.test(subperiodId) || !UUID_RE.test(uploadId) || !cleanExt) {
        throw new WorkdayStorageError("Invalid parameters for weekly timesheet key");
      }
      return `${env}/workday-payroll/weekly-timesheets/${subperiodId.toLowerCase()}/${uploadId.toLowerCase()}.${cleanExt}`;
    },
    async putObject({ objectKey, bytes, contentType, sha256 }) {
      const { config, client } = requireReady();
      const key = assertSafeKey(objectKey);
      if (!SHA256_RE.test(sha256) || bytes.byteLength === 0) {
        throw new WorkdayStorageError("Invalid object payload");
      }
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: config.bucket,
            Key: key,
            Body: Buffer.from(bytes),
            ContentType: contentType,
            ContentLength: bytes.byteLength,
            Metadata: { sha256 },
          }),
        );
      } catch {
        throw new WorkdayStorageError("Failed to upload payslip evidence to R2");
      }
    },
    async getObjectBounded(objectKey, maxBytes) {
      const { config, client } = requireReady();
      const key = assertSafeKey(objectKey);
      try {
        const res = (await client.send(
          new GetObjectCommand({
            Bucket: config.bucket,
            Key: key,
          }),
        )) as { Body?: { transformToByteArray?: () => Promise<Uint8Array>; [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array> } };
        if (!res?.Body) return null;
        if (typeof res.Body[Symbol.asyncIterator] === "function") {
          const chunks: Uint8Array[] = [];
          let total = 0;
          for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
            const buf = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
            total += buf.byteLength;
            if (total > maxBytes) return null;
            chunks.push(buf);
          }
          const out = new Uint8Array(total);
          let offset = 0;
          for (const c of chunks) {
            out.set(c, offset);
            offset += c.byteLength;
          }
          return out;
        }
        if (typeof res.Body.transformToByteArray === "function") {
          const bytes = await res.Body.transformToByteArray();
          return bytes.byteLength <= maxBytes ? bytes : null;
        }
        return null;
      } catch {
        return null;
      }
    },
  };
}

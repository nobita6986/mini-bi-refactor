import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const CRM_TOKEN_CRYPTO_FORMAT_VERSION = "v1";

export type CrmTokenCryptoErrorCode =
  | "CRM_TOKEN_CRYPTO_NOT_CONFIGURED"
  | "CRM_TOKEN_DECRYPT_FAILED";

export class CrmTokenCryptoError extends Error {
  readonly code: CrmTokenCryptoErrorCode;

  constructor(code: CrmTokenCryptoErrorCode, message: string) {
    super(message);
    this.name = "CrmTokenCryptoError";
    this.code = code;
  }
}

const AES_256_KEY_BYTES = 32;
const GCM_IV_BYTES = 12;
const GCM_AUTH_TAG_BYTES = 16;

const HEX_32_BYTE_KEY_RE = /^[0-9a-fA-F]{64}$/;
const BASE64_32_BYTE_KEY_RE = /^[A-Za-z0-9+/]{43}=?$/;
const BASE64URL_32_BYTE_KEY_RE = /^[A-Za-z0-9_-]{43}=?$/;
const BASE64URL_NON_EMPTY_RE = /^[A-Za-z0-9_-]+$/;
const BASE64URL_OPTIONAL_RE = /^[A-Za-z0-9_-]*$/;

function decodeChannelTokenKey(rawKey: string | undefined): Buffer | null {
  if (typeof rawKey !== "string") return null;
  const trimmed = rawKey.trim();
  if (!trimmed) return null;

  if (HEX_32_BYTE_KEY_RE.test(trimmed)) {
    const key = Buffer.from(trimmed, "hex");
    return key.length === AES_256_KEY_BYTES ? key : null;
  }

  if (BASE64_32_BYTE_KEY_RE.test(trimmed)) {
    const padded = trimmed.length === 43 ? `${trimmed}=` : trimmed;
    const key = Buffer.from(padded, "base64");
    return key.length === AES_256_KEY_BYTES && key.toString("base64") === padded ? key : null;
  }

  if (BASE64URL_32_BYTE_KEY_RE.test(trimmed)) {
    const unpadded = trimmed.endsWith("=") ? trimmed.slice(0, -1) : trimmed;
    const key = Buffer.from(unpadded, "base64url");
    return key.length === AES_256_KEY_BYTES && key.toString("base64url") === unpadded ? key : null;
  }

  return null;
}

function requireChannelTokenKey(rawKey?: string): Buffer {
  const resolved = decodeChannelTokenKey(rawKey ?? process.env.CRM_CHANNEL_TOKEN_ENCRYPTION_KEY);
  if (!resolved) {
    throw new CrmTokenCryptoError(
      "CRM_TOKEN_CRYPTO_NOT_CONFIGURED",
      "CRM channel token encryption key is missing or invalid.",
    );
  }
  return resolved;
}

export function isChannelTokenCryptoConfigured(rawKey?: string): boolean {
  return decodeChannelTokenKey(rawKey ?? process.env.CRM_CHANNEL_TOKEN_ENCRYPTION_KEY) !== null;
}

export function encryptChannelToken(plaintext: string, rawKey?: string): string {
  const key = requireChannelTokenKey(rawKey);
  if (typeof plaintext !== "string") {
    throw new TypeError("Channel token plaintext must be a string.");
  }

  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: GCM_AUTH_TAG_BYTES,
  });
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    CRM_TOKEN_CRYPTO_FORMAT_VERSION,
    iv.toString("base64url"),
    authTag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");
}

export function decryptChannelToken(ciphertext: string, rawKey?: string): string {
  const key = requireChannelTokenKey(rawKey);
  if (typeof ciphertext !== "string") {
    throw new CrmTokenCryptoError(
      "CRM_TOKEN_DECRYPT_FAILED",
      "Failed to decrypt CRM channel token.",
    );
  }

  const parts = ciphertext.split(":");
  if (parts.length !== 4) {
    throw new CrmTokenCryptoError(
      "CRM_TOKEN_DECRYPT_FAILED",
      "Failed to decrypt CRM channel token.",
    );
  }

  const [version, ivPart, tagPart, cipherPart] = parts;
  if (
    version !== CRM_TOKEN_CRYPTO_FORMAT_VERSION ||
    !BASE64URL_NON_EMPTY_RE.test(ivPart) ||
    !BASE64URL_NON_EMPTY_RE.test(tagPart) ||
    !BASE64URL_OPTIONAL_RE.test(cipherPart)
  ) {
    throw new CrmTokenCryptoError(
      "CRM_TOKEN_DECRYPT_FAILED",
      "Failed to decrypt CRM channel token.",
    );
  }

  const iv = Buffer.from(ivPart, "base64url");
  const authTag = Buffer.from(tagPart, "base64url");
  const encrypted = Buffer.from(cipherPart, "base64url");

  if (
    iv.length !== GCM_IV_BYTES ||
    authTag.length !== GCM_AUTH_TAG_BYTES ||
    iv.toString("base64url") !== ivPart ||
    authTag.toString("base64url") !== tagPart ||
    encrypted.toString("base64url") !== cipherPart
  ) {
    throw new CrmTokenCryptoError(
      "CRM_TOKEN_DECRYPT_FAILED",
      "Failed to decrypt CRM channel token.",
    );
  }

  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv, {
      authTagLength: GCM_AUTH_TAG_BYTES,
    });
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  } catch {
    throw new CrmTokenCryptoError(
      "CRM_TOKEN_DECRYPT_FAILED",
      "Failed to decrypt CRM channel token.",
    );
  }
}

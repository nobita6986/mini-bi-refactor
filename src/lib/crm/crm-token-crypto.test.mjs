import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  CRM_TOKEN_CRYPTO_FORMAT_VERSION,
  CrmTokenCryptoError,
  decryptChannelToken,
  encryptChannelToken,
  isChannelTokenCryptoConfigured,
} from "./crm-token-crypto.ts";

const KEY_BYTES = Buffer.from(
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "hex",
);
const KEY_HEX = KEY_BYTES.toString("hex");
const KEY_BASE64 = KEY_BYTES.toString("base64");
const KEY_BASE64_UNPADDED = KEY_BASE64.replace(/=+$/, "");
const KEY_BASE64URL = KEY_BYTES.toString("base64url");
const OTHER_KEY_HEX = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

test("crm-token-crypto enforces server-only and contains no console logging", () => {
  const src = readFileSync(new URL("./crm-token-crypto.ts", import.meta.url), "utf8");
  assert.match(src, /import "server-only";/);
  assert.doesNotMatch(src, /console\.(log|info|warn|error|debug)/);
});

test("isChannelTokenCryptoConfigured accepts 32-byte hex, standard base64, and base64url keys and rejects malformed keys", () => {
  assert.equal(isChannelTokenCryptoConfigured(KEY_HEX), true);
  assert.equal(isChannelTokenCryptoConfigured(KEY_HEX.toUpperCase()), true);
  assert.equal(isChannelTokenCryptoConfigured(`  ${KEY_HEX}\n`), true);
  assert.equal(isChannelTokenCryptoConfigured(KEY_BASE64), true);
  assert.equal(isChannelTokenCryptoConfigured(KEY_BASE64_UNPADDED), true);
  assert.equal(isChannelTokenCryptoConfigured(KEY_BASE64URL), true);
  assert.equal(isChannelTokenCryptoConfigured(`${KEY_BASE64URL}=`), true);

  // Key containing + / in base64 and - _ in base64url
  const specialBytes = Buffer.from(Array.from({ length: 32 }, (_, i) => (i === 0 ? 0xfb : i === 1 ? 0xff : i)));
  assert.equal(isChannelTokenCryptoConfigured(specialBytes.toString("base64")), true);
  assert.equal(isChannelTokenCryptoConfigured(specialBytes.toString("base64url")), true);

  // Reject missing, empty, wrong byte length, non-hex, non-base64, mixed alphabets
  for (const invalid of [
    "",
    "   ",
    "short",
    "0".repeat(62),
    "0".repeat(66),
    "g".repeat(64),
    randomBytes(16).toString("base64"),
    randomBytes(31).toString("base64"),
    randomBytes(33).toString("base64"),
    `${KEY_BASE64.slice(0, 42)}!`,
    // Non-canonical trailing bits in 43rd base64 char
    `${KEY_BASE64.slice(0, 42)}B=`,
  ]) {
    assert.equal(isChannelTokenCryptoConfigured(invalid), false, `expected invalid: ${invalid}`);
  }
});

test("encryptChannelToken and decryptChannelToken round-trip with v1 format, random 12-byte IV, and cross-encoding key equivalence", () => {
  const token = "EAAGm0PX4ZCps_zalo_and_meta_secret_token_việt_nam_🚀";
  const ct1 = encryptChannelToken(token, KEY_HEX);
  const ct2 = encryptChannelToken(token, KEY_HEX);

  assert.notEqual(ct1, ct2, "random IV must produce unique ciphertexts");
  const parts = ct1.split(":");
  assert.equal(parts.length, 4);
  assert.equal(parts[0], CRM_TOKEN_CRYPTO_FORMAT_VERSION);
  assert.equal(Buffer.from(parts[1], "base64url").length, 12);
  assert.equal(Buffer.from(parts[2], "base64url").length, 16);

  assert.equal(decryptChannelToken(ct1, KEY_HEX), token);
  assert.equal(decryptChannelToken(ct1, KEY_BASE64), token);
  assert.equal(decryptChannelToken(ct1, KEY_BASE64URL), token);
  assert.equal(decryptChannelToken(ct2, KEY_BASE64_UNPADDED), token);

  // Empty string round-trip
  const emptyCt = encryptChannelToken("", KEY_HEX);
  assert.equal(decryptChannelToken(emptyCt, KEY_HEX), "");
});

test("reads CRM_CHANNEL_TOKEN_ENCRYPTION_KEY from process.env when rawKey is omitted and fails closed when absent", () => {
  const previous = process.env.CRM_CHANNEL_TOKEN_ENCRYPTION_KEY;
  try {
    delete process.env.CRM_CHANNEL_TOKEN_ENCRYPTION_KEY;
    assert.equal(isChannelTokenCryptoConfigured(), false);
    assert.throws(
      () => encryptChannelToken("secret-token"),
      (err) => err instanceof CrmTokenCryptoError && err.code === "CRM_TOKEN_CRYPTO_NOT_CONFIGURED",
    );
    assert.throws(
      () => decryptChannelToken("v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA:AA"),
      (err) => err instanceof CrmTokenCryptoError && err.code === "CRM_TOKEN_CRYPTO_NOT_CONFIGURED",
    );

    process.env.CRM_CHANNEL_TOKEN_ENCRYPTION_KEY = KEY_BASE64URL;
    assert.equal(isChannelTokenCryptoConfigured(), true);
    const ct = encryptChannelToken("env-secret-token");
    assert.equal(decryptChannelToken(ct), "env-secret-token");

    // Explicit empty rawKey overrides env and fails closed
    assert.equal(isChannelTokenCryptoConfigured(""), false);
    assert.throws(
      () => encryptChannelToken("env-secret-token", ""),
      (err) => err instanceof CrmTokenCryptoError && err.code === "CRM_TOKEN_CRYPTO_NOT_CONFIGURED",
    );
  } finally {
    if (previous === undefined) {
      delete process.env.CRM_CHANNEL_TOKEN_ENCRYPTION_KEY;
    } else {
      process.env.CRM_CHANNEL_TOKEN_ENCRYPTION_KEY = previous;
    }
  }
});

test("decryptChannelToken fails closed with CRM_TOKEN_DECRYPT_FAILED on tampered, malformed, or wrong-key ciphertext without leaking secret", () => {
  const secret = "super-sensitive-zalo-access-token-999999";
  const ct = encryptChannelToken(secret, KEY_HEX);
  const [version, ivPart, tagPart, cipherPart] = ct.split(":");

  const flipChar = (str) => `${str[0] === "A" ? "B" : "A"}${str.slice(1)}`;

  const badInputs = [
    "",
    "not-a-ciphertext",
    `v2:${ivPart}:${tagPart}:${cipherPart}`,
    `${version}:${ivPart}:${tagPart}`,
    `${version}:${ivPart}:${tagPart}:${cipherPart}:extra`,
    `${version}:${flipChar(ivPart)}:${tagPart}:${cipherPart}`,
    `${version}:${ivPart}:${flipChar(tagPart)}:${cipherPart}`,
    `${version}:${ivPart}:${tagPart}:${flipChar(cipherPart)}`,
    `${version}:${Buffer.alloc(11).toString("base64url")}:${tagPart}:${cipherPart}`,
    `${version}:${ivPart}:${Buffer.alloc(15).toString("base64url")}:${cipherPart}`,
    `${version}:${ivPart}:${tagPart}:${cipherPart}==`,
  ];

  for (const bad of badInputs) {
    assert.throws(
      () => decryptChannelToken(bad, KEY_HEX),
      (err) => {
        assert.ok(err instanceof CrmTokenCryptoError);
        assert.equal(err.code, "CRM_TOKEN_DECRYPT_FAILED");
        assert.doesNotMatch(err.message, new RegExp(secret));
        assert.doesNotMatch(err.message, new RegExp(KEY_HEX));
        return true;
      },
      `expected decrypt failure for: ${bad}`,
    );
  }

  // Wrong key fails closed
  assert.throws(
    () => decryptChannelToken(ct, OTHER_KEY_HEX),
    (err) => err instanceof CrmTokenCryptoError && err.code === "CRM_TOKEN_DECRYPT_FAILED",
  );
});

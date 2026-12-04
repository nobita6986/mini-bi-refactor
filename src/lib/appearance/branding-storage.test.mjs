import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import sharp from "sharp";

import {
  FAVICON_MAX_BYTES,
  LOGO_MAX_BYTES,
} from "./contract.ts";
import {
  buildBrandingObjectKey,
  createBrandingStorage,
  sanitizeBrandingAsset,
  unavailableBrandingStorage,
} from "./branding-storage.ts";

async function makePngBuffer(width, height) {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 194, g: 65, b: 12, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

async function makeWebpBuffer(width, height) {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 7, g: 56, b: 205, alpha: 1 },
    },
  })
    .webp()
    .toBuffer();
}

function makeIcoWithPng(pngBytes, width = 32, height = 32) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(1, 4); // count = 1

  const entry = Buffer.alloc(16);
  entry[0] = width === 256 ? 0 : width;
  entry[1] = height === 256 ? 0 : height;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4); // planes
  entry.writeUInt16LE(32, 6); // bpp
  entry.writeUInt32LE(pngBytes.byteLength, 8);
  entry.writeUInt32LE(6 + 16, 12);

  return Buffer.concat([header, entry, pngBytes]);
}

function makeInMemoryS3Client() {
  const objects = new Map();
  return {
    objects,
    client: {
      async send(command) {
        const name = command?.constructor?.name;
        if (name === "PutObjectCommand") {
          objects.set(command.input.Key, {
            bytes: Buffer.from(command.input.Body),
            contentType: command.input.ContentType,
            contentLength: command.input.ContentLength,
          });
          return {};
        }
        if (name === "GetObjectCommand") {
          const item = objects.get(command.input.Key);
          if (!item) {
            const err = new Error("NoSuchKey");
            err.name = "NoSuchKey";
            throw err;
          }
          return {
            ContentType: item.contentType,
            ContentLength: item.contentLength,
            Body: {
              async transformToByteArray() {
                return new Uint8Array(item.bytes);
              },
            },
          };
        }
        if (name === "DeleteObjectCommand") {
          objects.delete(command.input.Key);
          return {};
        }
        throw new Error(`Unexpected command: ${name}`);
      },
    },
  };
}

test("sanitizeBrandingAsset re-encodes valid PNG/WebP logos and computes sha256 on sanitized bytes", async () => {
  const png = await makePngBuffer(128, 48);
  const resPng = await sanitizeBrandingAsset({
    kind: "logo",
    bytes: png,
    fileName: "brand-logo.png",
    declaredMimeType: "image/png",
  });
  assert.equal(resPng.kind, "logo");
  assert.equal(resPng.mimeType, "image/png");
  assert.equal(resPng.ext, "png");
  assert.equal(resPng.width, 128);
  assert.equal(resPng.height, 48);
  assert.equal(
    resPng.sha256,
    createHash("sha256").update(resPng.bytes).digest("hex"),
  );

  const webp = await makeWebpBuffer(96, 32);
  const resWebp = await sanitizeBrandingAsset({
    kind: "logo",
    bytes: webp,
    fileName: "brand-logo.webp",
    declaredMimeType: "image/webp",
  });
  assert.equal(resWebp.mimeType, "image/webp");
  assert.equal(resWebp.ext, "webp");
  assert.equal(resWebp.width, 96);
  assert.equal(resWebp.height, 32);
});

test("sanitizeBrandingAsset accepts valid PNG and ICO favicons", async () => {
  const png32 = await makePngBuffer(32, 32);
  const resPng = await sanitizeBrandingAsset({
    kind: "favicon",
    bytes: png32,
    fileName: "favicon.png",
    declaredMimeType: "image/png",
  });
  assert.equal(resPng.mimeType, "image/png");
  assert.equal(resPng.width, 32);
  assert.equal(resPng.height, 32);

  const ico32 = makeIcoWithPng(png32, 32, 32);
  const resIco = await sanitizeBrandingAsset({
    kind: "favicon",
    bytes: ico32,
    fileName: "favicon.ico",
    declaredMimeType: "image/vnd.microsoft.icon",
  });
  assert.equal(resIco.mimeType, "image/x-icon");
  assert.equal(resIco.ext, "ico");
  assert.equal(resIco.width, 32);
  assert.equal(resIco.height, 32);

  // ICO width/height byte 0 means 256px
  const png256 = await makePngBuffer(256, 256);
  const ico256 = makeIcoWithPng(png256, 256, 256);
  const resIco256 = await sanitizeBrandingAsset({
    kind: "favicon",
    bytes: ico256,
    fileName: "favicon.ico",
    declaredMimeType: "image/x-icon",
  });
  assert.equal(resIco256.width, 256);
  assert.equal(resIco256.height, 256);
});

test("sanitizeBrandingAsset rejects empty, oversized, SVG/markup polyglots, wrong kind, and MIME mismatches", async () => {
  await assert.rejects(
    sanitizeBrandingAsset({ kind: "logo", bytes: Buffer.alloc(0) }),
    (err) => err.code === "BRANDING_ASSET_INVALID",
  );

  await assert.rejects(
    sanitizeBrandingAsset({
      kind: "logo",
      bytes: Buffer.alloc(LOGO_MAX_BYTES + 1, 0x41),
    }),
    (err) => err.code === "BRANDING_ASSET_TOO_LARGE",
  );

  await assert.rejects(
    sanitizeBrandingAsset({
      kind: "favicon",
      bytes: Buffer.alloc(FAVICON_MAX_BYTES + 1, 0x41),
    }),
    (err) => err.code === "BRANDING_ASSET_TOO_LARGE",
  );

  await assert.rejects(
    sanitizeBrandingAsset({
      kind: "logo",
      bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      fileName: "evil.svg",
      declaredMimeType: "image/svg+xml",
    }),
    (err) => err.code === "BRANDING_ASSET_INVALID",
  );

  const png = await makePngBuffer(32, 32);
  const polyglot = Buffer.concat([png, Buffer.from("<script>alert(1)</script>")]);
  await assert.rejects(
    sanitizeBrandingAsset({
      kind: "logo",
      bytes: polyglot,
      fileName: "polyglot.png",
      declaredMimeType: "image/png",
    }),
    (err) => err.code === "BRANDING_ASSET_INVALID",
  );

  // Extension / MIME mismatch
  await assert.rejects(
    sanitizeBrandingAsset({
      kind: "logo",
      bytes: png,
      fileName: "fake.webp",
      declaredMimeType: "image/png",
    }),
    (err) => err.code === "BRANDING_ASSET_INVALID",
  );

  // Dimensions out of bounds
  const tinyPng = await makePngBuffer(8, 8);
  await assert.rejects(
    sanitizeBrandingAsset({
      kind: "logo",
      bytes: tinyPng,
      fileName: "tiny.png",
      declaredMimeType: "image/png",
    }),
    (err) => err.code === "BRANDING_ASSET_INVALID",
  );

  const largeFaviconPng = await makePngBuffer(600, 600);
  await assert.rejects(
    sanitizeBrandingAsset({
      kind: "favicon",
      bytes: largeFaviconPng,
      fileName: "big-fav.png",
      declaredMimeType: "image/png",
    }),
    (err) => err.code === "BRANDING_ASSET_INVALID",
  );

  // ICO rejected for logo; WebP rejected for favicon
  const ico = makeIcoWithPng(png, 32, 32);
  await assert.rejects(
    sanitizeBrandingAsset({ kind: "logo", bytes: ico, fileName: "a.ico" }),
    (err) => err.code === "BRANDING_ASSET_INVALID",
  );
  const webp = await makeWebpBuffer(32, 32);
  await assert.rejects(
    sanitizeBrandingAsset({ kind: "favicon", bytes: webp, fileName: "a.webp" }),
    (err) => err.code === "BRANDING_ASSET_INVALID",
  );
});

test("branding storage builds immutable keys and reads/writes/deletes via S3 client", async () => {
  const assetId = "11111111-1111-4111-8111-111111111111";
  assert.equal(
    buildBrandingObjectKey("production", "logo", assetId, "image/webp"),
    `production/org-branding/logo/${assetId}.webp`,
  );

  assert.equal(unavailableBrandingStorage.available(), false);
  await assert.rejects(
    unavailableBrandingStorage.getAsset("any"),
    (err) => err.code === "BRANDING_STORAGE_UNAVAILABLE",
  );

  const s3 = makeInMemoryS3Client();
  const storage = createBrandingStorage(
    {},
    {
      config: {
        provider: "cloudflare_r2",
        accountId: "a".repeat(32),
        endpoint: "https://example.r2.cloudflarestorage.com",
        region: "auto",
        forcePathStyle: false,
        bucket: "hrp-bi-preview",
        accessKeyId: "testaccesskey1234",
        secretAccessKey: "testsecretkey123456",
        environment: "preview",
      },
      client: s3.client,
    },
  );

  assert.equal(storage.available(), true);
  const key = storage.buildObjectKey("favicon", assetId, "image/x-icon");
  assert.equal(key, `preview/org-branding/favicon/${assetId}.ico`);

  await storage.putAsset({
    objectKey: key,
    mimeType: "image/x-icon",
    bytes: Uint8Array.from([0, 0, 1, 0, 1, 0]),
  });

  const got = await storage.getAsset(key);
  assert.ok(got);
  assert.equal(got.contentType, "image/x-icon");
  assert.equal(got.contentLength, 6);

  await storage.deleteAsset(key);
  const missing = await storage.getAsset(key);
  assert.equal(missing, null);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import sharp from "sharp";

import {
  SKIN_RASTER_MAX_BYTES,
  computeContrastRatio,
  isThemeCompatibleWithLayout,
  resolveSafeLayoutAndTheme,
  validateSkinPackageManifest,
} from "./contract.ts";
import { sanitizeBrandingAsset } from "./branding-storage.ts";

function makeValidManifest(overrides = {}) {
  return {
    schemaVersion: 1,
    id: "ocean-custom",
    name: "Ocean Custom",
    supportedLayouts: ["topnav", "sidebar"],
    tokens: {
      light: {
        bg: "#f8fafc",
        fg: "#0f172a",
        surface: "#ffffff",
        muted: "#475569",
        border: "#cbd5e1",
        primary: "#0369a1",
        secondary: "#0f766e",
        accent: "#2563eb",
        ring: "#0369a1",
        tooltip: "#ffffff",
        onPrimary: "#ffffff",
        chart: [
          "#0369a1",
          "#0891b2",
          "#0f766e",
          "#2563eb",
          "#65a30d",
          "#9333ea",
          "#d97706",
          "#475569",
        ],
      },
      dark: {
        bg: "#0b1220",
        fg: "#e2e8f0",
        surface: "#0f172a",
        muted: "#94a3b8",
        border: "#1e293b",
        primary: "#38bdf8",
        secondary: "#2dd4bf",
        accent: "#60a5fa",
        ring: "#38bdf8",
        tooltip: "#1e293b",
        onPrimary: "#0f172a",
        chart: [
          "#38bdf8",
          "#22d3ee",
          "#2dd4bf",
          "#60a5fa",
          "#a3e635",
          "#c084fc",
          "#fbbf24",
          "#94a3b8",
        ],
      },
    },
    ...overrides,
  };
}

test("the shipped HRPartner Glass skin is valid and readable in both BI layouts", () => {
  const raw = JSON.parse(readFileSync(new URL("./skins/hrpartner-glass.json", import.meta.url), "utf8"));
  const validated = validateSkinPackageManifest(raw);
  assert.equal(validated.id, "hrpartner-glass");
  assert.deepEqual(validated.supportedLayouts, ["topnav", "sidebar"]);

  for (const tokens of [validated.tokens.light, validated.tokens.dark]) {
    assert.equal(tokens.chart.length, 8);
    assert.ok(computeContrastRatio(tokens.muted, tokens.surface) >= 4.5);
    assert.ok(computeContrastRatio(tokens.primary, tokens.surface) >= 4.5);
  }
});

test("computeContrastRatio calculates WCAG 2.1 contrast accurately", () => {
  const bw = computeContrastRatio("#000000", "#ffffff");
  assert.ok(Math.abs(bw - 21) < 0.01);
  assert.equal(computeContrastRatio("#ffffff", "#ffffff"), 1);
  assert.ok(computeContrastRatio("#0f172a", "#ffffff") >= 4.5);
  assert.ok(computeContrastRatio("#94a3b8", "#ffffff") < 4.5);
});

test("validateSkinPackageManifest accepts valid manifest and normalizes hex + asset UUID", () => {
  const assetId = "11111111-1111-4111-8111-111111111111";
  const raw = makeValidManifest({
    name: "  Ocean Custom  ",
    supportedLayouts: ["sidebar", "sidebar", "topnav"],
    assets: { backgroundAssetId: assetId.toUpperCase() },
  });
  const validated = validateSkinPackageManifest(raw);
  assert.equal(validated.id, "ocean-custom");
  assert.equal(validated.name, "Ocean Custom");
  assert.deepEqual(validated.supportedLayouts, ["sidebar", "topnav"]);
  assert.equal(validated.backgroundAssetId, assetId);
  assert.equal(validated.tokens.light.bg, "#f8fafc");
  assert.equal(validated.manifestJson.assets?.backgroundAssetId, assetId);
});

test("validateSkinPackageManifest rejects built-in IDs, bad schemas, unsupported layouts, and low contrast", () => {
  // Built-in collision
  assert.throws(
    () => validateSkinPackageManifest(makeValidManifest({ id: "hr-partner" })),
    (err) => err.code === "SKIN_PACKAGE_BUILTIN_ID_FORBIDDEN",
  );
  assert.throws(
    () => validateSkinPackageManifest(makeValidManifest({ id: "executive-gold" })),
    (err) => err.code === "SKIN_PACKAGE_BUILTIN_ID_FORBIDDEN",
  );

  // Bad IDs & schemaVersion & extra keys
  for (const badManifest of [
    null,
    [],
    makeValidManifest({ schemaVersion: 2 }),
    makeValidManifest({ id: "A" }),
    makeValidManifest({ id: "UpperCase" }),
    makeValidManifest({ id: "-leading-dash" }),
    makeValidManifest({ extraField: true }),
    makeValidManifest({ name: "   " }),
    makeValidManifest({ assets: { backgroundAssetId: "not-a-uuid" } }),
    makeValidManifest({ assets: { extraAsset: "x" } }),
  ]) {
    assert.throws(
      () => validateSkinPackageManifest(badManifest),
      (err) => err.code === "SKIN_PACKAGE_SCHEMA_INVALID",
    );
  }

  // Client authority field injection
  assert.throws(
    () =>
      validateSkinPackageManifest(
        makeValidManifest({ created_by: "11111111-1111-4111-8111-111111111111" }),
      ),
    (err) => err.code === "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  );

  // Bad chart length or short hex
  const badChart = makeValidManifest();
  badChart.tokens.light.chart = badChart.tokens.light.chart.slice(0, 7);
  assert.throws(
    () => validateSkinPackageManifest(badChart),
    (err) => err.code === "SKIN_PACKAGE_SCHEMA_INVALID",
  );

  const shortHex = makeValidManifest();
  shortHex.tokens.dark.bg = "#000";
  assert.throws(
    () => validateSkinPackageManifest(shortHex),
    (err) => err.code === "SKIN_PACKAGE_SCHEMA_INVALID",
  );

  // Unsupported layouts
  assert.throws(
    () => validateSkinPackageManifest(makeValidManifest({ supportedLayouts: [] })),
    (err) => err.code === "SKIN_PACKAGE_UNSUPPORTED_LAYOUT",
  );
  assert.throws(
    () =>
      validateSkinPackageManifest(
        makeValidManifest({ supportedLayouts: ["drawer"] }),
      ),
    (err) => err.code === "SKIN_PACKAGE_UNSUPPORTED_LAYOUT",
  );

  // Low contrast (light fg/bg, light onPrimary/primary, dark fg/surface)
  const lowFgBg = makeValidManifest();
  lowFgBg.tokens.light.fg = "#94a3b8";
  assert.throws(
    () => validateSkinPackageManifest(lowFgBg),
    (err) => err.code === "SKIN_PACKAGE_CONTRAST_TOO_LOW",
  );

  const lowOnPrimary = makeValidManifest();
  lowOnPrimary.tokens.light.onPrimary = "#0284c7";
  assert.throws(
    () => validateSkinPackageManifest(lowOnPrimary),
    (err) => err.code === "SKIN_PACKAGE_CONTRAST_TOO_LOW",
  );

  const lowDarkFgSurface = makeValidManifest();
  lowDarkFgSurface.tokens.dark.fg = "#1e293b";
  assert.throws(
    () => validateSkinPackageManifest(lowDarkFgSurface),
    (err) => err.code === "SKIN_PACKAGE_CONTRAST_TOO_LOW",
  );
});

test("isThemeCompatibleWithLayout & resolveSafeLayoutAndTheme enforce layout compatibility fallbacks", () => {
  const valid = validateSkinPackageManifest(
    makeValidManifest({
      id: "sidebar-only-skin",
      supportedLayouts: ["sidebar"],
    }),
  );
  const skins = [
    {
      skinId: valid.id,
      schemaVersion: 1,
      name: valid.name,
      supportedLayouts: valid.supportedLayouts,
      tokens: valid.tokens,
      backgroundAssetId: null,
      backgroundUrl: null,
      enabled: true,
      createdAt: "2026-12-04T00:00:00Z",
    },
  ];

  assert.equal(isThemeCompatibleWithLayout("hr-partner", "topnav", skins), true);
  assert.equal(isThemeCompatibleWithLayout("hr-partner", "sidebar", skins), true);
  assert.equal(isThemeCompatibleWithLayout("sidebar-only-skin", "sidebar", skins), true);
  assert.equal(isThemeCompatibleWithLayout("sidebar-only-skin", "topnav", skins), false);

  // Compatible pair kept
  assert.deepEqual(
    resolveSafeLayoutAndTheme(
      {
        layoutId: "sidebar",
        defaultThemeId: "sidebar-only-skin",
        enabledThemeIds: ["sidebar-only-skin", "royal-navy"],
      },
      skins,
    ),
    { layoutId: "sidebar", defaultThemeId: "sidebar-only-skin" },
  );

  // Incompatible default falls back to first compatible enabled theme
  assert.deepEqual(
    resolveSafeLayoutAndTheme(
      {
        layoutId: "topnav",
        defaultThemeId: "sidebar-only-skin",
        enabledThemeIds: ["sidebar-only-skin", "royal-navy"],
      },
      skins,
    ),
    { layoutId: "topnav", defaultThemeId: "royal-navy" },
  );

  // No compatible enabled theme falls back to hr-partner + topnav
  assert.deepEqual(
    resolveSafeLayoutAndTheme(
      {
        layoutId: "topnav",
        defaultThemeId: "sidebar-only-skin",
        enabledThemeIds: ["sidebar-only-skin"],
      },
      skins,
    ),
    { layoutId: "topnav", defaultThemeId: "hr-partner" },
  );
});

test("sanitizeBrandingAsset supports skin_raster PNG/WebP and rejects invalid formats/oversized", async () => {
  const png = await sharp({
    create: {
      width: 64,
      height: 64,
      channels: 4,
      background: { r: 15, g: 23, b: 42, alpha: 1 },
    },
  })
    .png()
    .toBuffer();

  const res = await sanitizeBrandingAsset({
    kind: "skin_raster",
    bytes: png,
    fileName: "bg.png",
    declaredMimeType: "image/png",
  });
  assert.equal(res.kind, "skin_raster");
  assert.equal(res.mimeType, "image/png");
  assert.equal(res.width, 64);

  const webp = await sharp({
    create: {
      width: 64,
      height: 64,
      channels: 4,
      background: { r: 15, g: 23, b: 42, alpha: 1 },
    },
  })
    .webp()
    .toBuffer();
  const resWebp = await sanitizeBrandingAsset({
    kind: "skin_raster",
    bytes: webp,
    fileName: "bg.webp",
    declaredMimeType: "image/webp",
  });
  assert.equal(resWebp.mimeType, "image/webp");

  await assert.rejects(
    sanitizeBrandingAsset({
      kind: "skin_raster",
      bytes: Buffer.alloc(SKIN_RASTER_MAX_BYTES + 1, 0x41),
    }),
    (err) => err.code === "BRANDING_ASSET_TOO_LARGE",
  );
});

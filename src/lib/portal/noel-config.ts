export type PortalNoelHatPresetId = "head" | "corner";

export type PortalNoelHatConfig = {
  preset: PortalNoelHatPresetId;
  left: number;
  top: number;
  width: number;
  rotate: number;
  flipX: boolean;
  sway: boolean;
};

export type PortalNoelSnowConfig = {
  density: number;
  speed: number;
  wind: number;
};

export type PortalNoelConfig = {
  enabled: boolean;
  hat: PortalNoelHatConfig;
  snow: PortalNoelSnowConfig;
};

export const PORTAL_NOEL_STORAGE_KEY = "hrp-portal-noel-v1";

/**
 * Presets calibrated for `public/brand/hrpartner-logo.png` (2166x1706, transparent,
 * center navy head circle centered at x=24.31%, top_y=0.06%, diameter_w=10.02%).
 */
export const PORTAL_NOEL_HAT_PRESETS: Readonly<
  Record<
    PortalNoelHatPresetId,
    Pick<PortalNoelHatConfig, "left" | "top" | "width" | "rotate" | "flipX">
  >
> = {
  head: {
    left: 24.3,
    top: 3.0,
    width: 32.0,
    rotate: -16,
    flipX: false,
  },
  corner: {
    left: 6.0,
    top: 2.0,
    width: 34.0,
    rotate: -24,
    flipX: false,
  },
};

export const PORTAL_NOEL_BOUNDS = {
  hatLeft: { min: 0, max: 100 },
  hatTop: { min: -25, max: 50 },
  hatWidth: { min: 14, max: 56 },
  hatRotate: { min: -45, max: 45 },
  snowDensity: { min: 15, max: 140 },
  snowSpeed: { min: 0.4, max: 2.4 },
  snowWind: { min: -1.5, max: 1.5 },
} as const;

export const DEFAULT_PORTAL_NOEL_CONFIG: PortalNoelConfig = {
  enabled: true,
  hat: {
    preset: "head",
    ...PORTAL_NOEL_HAT_PRESETS.head,
    sway: true,
  },
  snow: {
    density: 62,
    speed: 1.0,
    wind: 0.35,
  },
};

function clampNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  decimals = 1,
): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  const factor = Math.pow(10, decimals);
  return Math.round(clamped * factor) / factor;
}

export function sanitizePortalNoelConfig(raw: unknown): PortalNoelConfig {
  if (!raw || typeof raw !== "object") {
    return {
      enabled: DEFAULT_PORTAL_NOEL_CONFIG.enabled,
      hat: { ...DEFAULT_PORTAL_NOEL_CONFIG.hat },
      snow: { ...DEFAULT_PORTAL_NOEL_CONFIG.snow },
    };
  }

  const obj = raw as Record<string, unknown>;
  const rawHat =
    obj.hat && typeof obj.hat === "object"
      ? (obj.hat as Record<string, unknown>)
      : {};
  const rawSnow =
    obj.snow && typeof obj.snow === "object"
      ? (obj.snow as Record<string, unknown>)
      : {};

  const preset: PortalNoelHatPresetId =
    rawHat.preset === "corner" ? "corner" : "head";

  return {
    enabled:
      typeof obj.enabled === "boolean"
        ? obj.enabled
        : DEFAULT_PORTAL_NOEL_CONFIG.enabled,
    hat: {
      preset,
      left: clampNumber(
        rawHat.left,
        DEFAULT_PORTAL_NOEL_CONFIG.hat.left,
        PORTAL_NOEL_BOUNDS.hatLeft.min,
        PORTAL_NOEL_BOUNDS.hatLeft.max,
        1,
      ),
      top: clampNumber(
        rawHat.top,
        DEFAULT_PORTAL_NOEL_CONFIG.hat.top,
        PORTAL_NOEL_BOUNDS.hatTop.min,
        PORTAL_NOEL_BOUNDS.hatTop.max,
        1,
      ),
      width: clampNumber(
        rawHat.width,
        DEFAULT_PORTAL_NOEL_CONFIG.hat.width,
        PORTAL_NOEL_BOUNDS.hatWidth.min,
        PORTAL_NOEL_BOUNDS.hatWidth.max,
        1,
      ),
      rotate: clampNumber(
        rawHat.rotate,
        DEFAULT_PORTAL_NOEL_CONFIG.hat.rotate,
        PORTAL_NOEL_BOUNDS.hatRotate.min,
        PORTAL_NOEL_BOUNDS.hatRotate.max,
        0,
      ),
      flipX:
        typeof rawHat.flipX === "boolean"
          ? rawHat.flipX
          : DEFAULT_PORTAL_NOEL_CONFIG.hat.flipX,
      sway:
        typeof rawHat.sway === "boolean"
          ? rawHat.sway
          : DEFAULT_PORTAL_NOEL_CONFIG.hat.sway,
    },
    snow: {
      density: clampNumber(
        rawSnow.density,
        DEFAULT_PORTAL_NOEL_CONFIG.snow.density,
        PORTAL_NOEL_BOUNDS.snowDensity.min,
        PORTAL_NOEL_BOUNDS.snowDensity.max,
        0,
      ),
      speed: clampNumber(
        rawSnow.speed,
        DEFAULT_PORTAL_NOEL_CONFIG.snow.speed,
        PORTAL_NOEL_BOUNDS.snowSpeed.min,
        PORTAL_NOEL_BOUNDS.snowSpeed.max,
        1,
      ),
      wind: clampNumber(
        rawSnow.wind,
        DEFAULT_PORTAL_NOEL_CONFIG.snow.wind,
        PORTAL_NOEL_BOUNDS.snowWind.min,
        PORTAL_NOEL_BOUNDS.snowWind.max,
        2,
      ),
    },
  };
}

export function readPortalNoelConfig(): PortalNoelConfig {
  if (typeof window === "undefined") {
    return sanitizePortalNoelConfig(null);
  }
  try {
    const stored = window.localStorage.getItem(PORTAL_NOEL_STORAGE_KEY);
    if (!stored) return sanitizePortalNoelConfig(null);
    return sanitizePortalNoelConfig(JSON.parse(stored));
  } catch {
    return sanitizePortalNoelConfig(null);
  }
}

export function writePortalNoelConfig(config: PortalNoelConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PORTAL_NOEL_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

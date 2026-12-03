export type PortalNoelHatConfig = {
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

/**
 * Calibrated defaults for `public/brand/hrpartner-logo.png` (2166x1706)
 * and jobs-web snowfall ambiance. Always starts enabled on page load.
 */
export const DEFAULT_PORTAL_NOEL_CONFIG: Readonly<PortalNoelConfig> = {
  enabled: true,
  hat: {
    left: 24.3,
    top: 2.0,
    width: 34,
    rotate: -31,
    flipX: false,
    sway: true,
  },
  snow: {
    density: 89,
    speed: 1.2,
    wind: 1.5,
  },
};

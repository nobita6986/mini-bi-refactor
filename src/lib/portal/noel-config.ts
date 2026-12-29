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
 * Master seasonal switch for Jobs Portal Noel ambiance (falling snow, Santa hat,
 * snow caps, and the header Snowflake toggle button).
 * Flip to `true` next Christmas season to re-enable Noel mode & its toggle button.
 */
export const PORTAL_NOEL_SEASON_ACTIVE = false;

/**
 * Calibrated defaults for `public/brand/hrpartner-logo.png` (2166x1706)
 * and jobs-web snowfall ambiance. Follows `PORTAL_NOEL_SEASON_ACTIVE`.
 */
export const DEFAULT_PORTAL_NOEL_CONFIG: Readonly<PortalNoelConfig> = {
  enabled: PORTAL_NOEL_SEASON_ACTIVE,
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

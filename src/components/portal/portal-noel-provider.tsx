"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  DEFAULT_PORTAL_NOEL_CONFIG,
  PORTAL_NOEL_HAT_PRESETS,
  readPortalNoelConfig,
  sanitizePortalNoelConfig,
  writePortalNoelConfig,
  type PortalNoelConfig,
  type PortalNoelHatConfig,
  type PortalNoelHatPresetId,
  type PortalNoelSnowConfig,
} from "@/lib/portal/noel-config";

export type PortalNoelContextValue = {
  config: PortalNoelConfig;
  setEnabled: (enabled: boolean) => void;
  updateHat: (partial: Partial<PortalNoelHatConfig>) => void;
  applyHatPreset: (preset: PortalNoelHatPresetId) => void;
  updateSnow: (partial: Partial<PortalNoelSnowConfig>) => void;
  resetConfig: () => void;
};

const PortalNoelContext = createContext<PortalNoelContextValue | null>(null);

export function useOptionalPortalNoel(): PortalNoelContextValue | null {
  return useContext(PortalNoelContext);
}

type Snowflake = {
  x: number;
  y: number;
  r: number;
  depth: number;
  vy: number;
  vxBase: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  alpha: number;
  isCrystal: boolean;
  spin: number;
  spinSpeed: number;
};

function createFlake(width: number, height: number, randomY: boolean): Snowflake {
  const depth = Math.random();
  const isCrystal = depth > 0.78 && Math.random() > 0.45;
  const r = isCrystal ? 3.0 + depth * 2.5 : 1.3 + depth * 2.6;
  return {
    x: Math.random() * width,
    y: randomY ? Math.random() * height : -12 - Math.random() * 40,
    r,
    depth,
    vy: 24 + depth * 44,
    vxBase: (Math.random() - 0.5) * 14,
    swayAmp: 10 + Math.random() * 22,
    swayFreq: 0.5 + Math.random() * 1.1,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.46 + depth * 0.46,
    isCrystal,
    spin: Math.random() * Math.PI * 2,
    spinSpeed: (Math.random() - 0.5) * 1.1,
  };
}

function drawCrystal(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  angle: number,
  haloColor: string,
  coreColor: string,
  alpha: number,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.globalAlpha = alpha;
  ctx.lineCap = "round";

  ctx.strokeStyle = haloColor;
  ctx.lineWidth = Math.max(1.4, r * 0.34);
  for (let i = 0; i < 3; i += 1) {
    ctx.beginPath();
    ctx.moveTo(-r, 0);
    ctx.lineTo(r, 0);
    ctx.stroke();
    ctx.rotate(Math.PI / 3);
  }

  ctx.strokeStyle = coreColor;
  ctx.lineWidth = Math.max(0.85, r * 0.18);
  for (let j = 0; j < 3; j += 1) {
    ctx.beginPath();
    ctx.moveTo(-r * 0.92, 0);
    ctx.lineTo(r * 0.92, 0);
    ctx.stroke();
    ctx.rotate(Math.PI / 3);
  }
  ctx.restore();
}

function PortalSnowfallCanvas({ snow }: { snow: PortalNoelSnowConfig }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const snowRef = useRef(snow);

  useEffect(() => {
    snowRef.current = snow;
  }, [snow]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const flakes: Snowflake[] = [];
    let rafId: number | null = null;
    let lastTs = 0;
    let running = false;

    const mediaQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;

    const syncCount = () => {
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;
      const areaScale = Math.max(0.45, Math.min(1.15, (vw * vh) / (1280 * 720)));
      const target = Math.max(8, Math.round(snowRef.current.density * areaScale));
      while (flakes.length < target) {
        flakes.push(createFlake(vw, vh, true));
      }
      if (flakes.length > target) {
        flakes.length = target;
      }
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;
      canvas.width = Math.floor(vw * dpr);
      canvas.height = Math.floor(vh * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      syncCount();
    };

    const stopLoop = (clear: boolean) => {
      running = false;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (clear) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    };

    const renderFrame = (ts: number) => {
      if (!running) return;
      if (!lastTs) lastTs = ts;
      const dt = Math.min((ts - lastTs) / 1000, 0.05);
      lastTs = ts;

      syncCount();

      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;
      const { speed, wind } = snowRef.current;
      const windPx = wind * 32;
      const isNight = Boolean(
        document.querySelector('.spatial-shell[data-lighting="night"]'),
      );
      const haloColor = isNight
        ? "rgba(224, 242, 254, 0.42)"
        : "rgba(96, 165, 250, 0.36)";
      const coreColor = "#ffffff";

      ctx.clearRect(0, 0, vw, vh);
      const t = ts * 0.001;

      for (let i = 0; i < flakes.length; i += 1) {
        const f = flakes[i];
        const drift = Math.sin(t * f.swayFreq + f.phase) * f.swayAmp;

        f.y += f.vy * speed * dt;
        f.x += (f.vxBase + windPx * (0.45 + f.depth * 0.85) + drift * 0.35) * dt;
        f.spin += f.spinSpeed * dt;

        if (f.y > vh + 18) {
          f.y = -12 - Math.random() * 18;
          f.x = Math.random() * vw;
        }
        if (f.x > vw + 20) f.x = -16;
        if (f.x < -20) f.x = vw + 16;

        if (f.isCrystal) {
          drawCrystal(ctx, f.x, f.y, f.r * 1.15, f.spin, haloColor, coreColor, f.alpha);
        } else {
          ctx.globalAlpha = f.alpha;
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r * 1.38, 0, Math.PI * 2);
          ctx.fillStyle = haloColor;
          ctx.fill();

          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
          ctx.fillStyle = coreColor;
          ctx.fill();
        }
      }

      ctx.globalAlpha = 1;
      rafId = window.requestAnimationFrame(renderFrame);
    };

    const startLoop = () => {
      if (running || document.hidden || mediaQuery?.matches) return;
      running = true;
      lastTs = 0;
      rafId = window.requestAnimationFrame(renderFrame);
    };

    const onVisibility = () => {
      if (document.hidden) {
        stopLoop(false);
      } else {
        startLoop();
      }
    };

    const onReducedMotionChange = (ev: MediaQueryListEvent) => {
      if (ev.matches) {
        stopLoop(true);
      } else {
        startLoop();
      }
    };

    resize();
    startLoop();

    window.addEventListener("resize", resize, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    mediaQuery?.addEventListener?.("change", onReducedMotionChange);

    return () => {
      stopLoop(true);
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibility);
      mediaQuery?.removeEventListener?.("change", onReducedMotionChange);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      id="portal-noel-snow-canvas"
      className="portal-noel-snow-canvas"
      aria-hidden="true"
    />
  );
}

let cachedClientConfig: PortalNoelConfig | null = null;
const storeListeners = new Set<() => void>();

function notifyNoelStoreListeners() {
  for (const listener of storeListeners) {
    listener();
  }
}

function getClientNoelSnapshot(): PortalNoelConfig {
  if (cachedClientConfig === null) {
    cachedClientConfig = readPortalNoelConfig();
  }
  return cachedClientConfig;
}

function getServerNoelSnapshot(): PortalNoelConfig {
  return DEFAULT_PORTAL_NOEL_CONFIG;
}

function subscribeNoelStore(listener: () => void): () => void {
  storeListeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      storeListeners.delete(listener);
    };
  }
  const onStorage = () => {
    cachedClientConfig = readPortalNoelConfig();
    notifyNoelStoreListeners();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    storeListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function commitNoelConfig(
  updater: (prev: PortalNoelConfig) => PortalNoelConfig,
): void {
  const next = sanitizePortalNoelConfig(updater(getClientNoelSnapshot()));
  cachedClientConfig = next;
  writePortalNoelConfig(next);
  notifyNoelStoreListeners();
}

export function PortalNoelProvider({ children }: { children: ReactNode }) {
  const config = useSyncExternalStore(
    subscribeNoelStore,
    getClientNoelSnapshot,
    getServerNoelSnapshot,
  );

  const setEnabled = useCallback((enabled: boolean) => {
    commitNoelConfig((prev) => ({ ...prev, enabled }));
  }, []);

  const updateHat = useCallback((partial: Partial<PortalNoelHatConfig>) => {
    commitNoelConfig((prev) => ({
      ...prev,
      hat: { ...prev.hat, ...partial },
    }));
  }, []);

  const applyHatPreset = useCallback((preset: PortalNoelHatPresetId) => {
    const presetGeom = PORTAL_NOEL_HAT_PRESETS[preset];
    commitNoelConfig((prev) => ({
      ...prev,
      hat: {
        ...prev.hat,
        preset,
        ...presetGeom,
      },
    }));
  }, []);

  const updateSnow = useCallback((partial: Partial<PortalNoelSnowConfig>) => {
    commitNoelConfig((prev) => ({
      ...prev,
      snow: { ...prev.snow, ...partial },
    }));
  }, []);

  const resetConfig = useCallback(() => {
    commitNoelConfig(() => DEFAULT_PORTAL_NOEL_CONFIG);
  }, []);

  const value = useMemo<PortalNoelContextValue>(
    () => ({
      config,
      setEnabled,
      updateHat,
      applyHatPreset,
      updateSnow,
      resetConfig,
    }),
    [config, setEnabled, updateHat, applyHatPreset, updateSnow, resetConfig],
  );

  const portalStyle = {
    "--noel-hat-left": `${config.hat.left}%`,
    "--noel-hat-top": `${config.hat.top}%`,
    "--noel-hat-width": `${config.hat.width}%`,
    "--noel-hat-rotate": `${config.hat.rotate}deg`,
    "--noel-hat-flip": config.hat.flipX ? "-1" : "1",
  } as CSSProperties;

  return (
    <PortalNoelContext.Provider value={value}>
      <div
        className="jobs-portal"
        data-noel={config.enabled ? "on" : "off"}
        style={portalStyle}
      >
        {children}
        {config.enabled ? <PortalSnowfallCanvas snow={config.snow} /> : null}
      </div>
    </PortalNoelContext.Provider>
  );
}

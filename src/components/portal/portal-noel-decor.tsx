"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { RotateCcw, Snowflake } from "lucide-react";
import { PORTAL_NOEL_BOUNDS } from "@/lib/portal/noel-config";
import { useOptionalPortalNoel } from "./portal-noel-provider";

function SantaHatSvg({ uid }: { uid: string }) {
  const safeId = uid.replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      viewBox="0 0 128 108"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient
          id={`noelRed_${safeId}`}
          x1="28"
          y1="14"
          x2="96"
          y2="82"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#f43f5e" />
          <stop offset="38%" stopColor="#dc2626" />
          <stop offset="100%" stopColor="#991b1b" />
        </linearGradient>
        <linearGradient
          id={`noelFold_${safeId}`}
          x1="22"
          y1="30"
          x2="62"
          y2="62"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#b91c1c" />
          <stop offset="100%" stopColor="#7f1d1d" stopOpacity="0.85" />
        </linearGradient>
        <linearGradient
          id={`noelFur_${safeId}`}
          x1="72"
          y1="68"
          x2="72"
          y2="96"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="72%" stopColor="#f8fafc" />
          <stop offset="100%" stopColor="#cbd5e1" />
        </linearGradient>
        <radialGradient id={`noelPom_${safeId}`} cx="38%" cy="32%" r="65%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="75%" stopColor="#f1f5f9" />
          <stop offset="100%" stopColor="#cbd5e1" />
        </radialGradient>
        <filter
          id={`noelShadow_${safeId}`}
          x="-15%"
          y="-15%"
          width="135%"
          height="145%"
        >
          <feDropShadow
            dx="0"
            dy="2.5"
            stdDeviation="2.2"
            floodColor="#0f172a"
            floodOpacity="0.24"
          />
        </filter>
      </defs>
      <g filter={`url(#noelShadow_${safeId})`}>
        <ellipse
          cx="73"
          cy="87"
          rx="31"
          ry="6.5"
          fill="#0f172a"
          fillOpacity="0.16"
        />
        <path
          d="M55 24 C34 24, 21 36, 17 51 C24 53, 33 50, 41 42 C47 36, 53 31, 59 29 Z"
          fill={`url(#noelFold_${safeId})`}
        />
        <path
          d="M40 77 C41 46, 52 17, 74 15 C92 13, 102 39, 104 77 Z"
          fill={`url(#noelRed_${safeId})`}
        />
        <path
          d="M75 15 C56 12, 31 23, 18 47 C27 48, 39 42, 48 34 C57 27, 66 25, 76 26 Z"
          fill={`url(#noelRed_${safeId})`}
        />
        <path
          d="M63 23 C73 19, 85 27, 90 48 C83 34, 73 27, 62 28 Z"
          fill="#ffffff"
          fillOpacity="0.22"
        />
        <circle
          cx="17"
          cy="52"
          r="11.5"
          fill={`url(#noelPom_${safeId})`}
          stroke="#cbd5e1"
          strokeWidth="1.2"
        />
        <circle cx="13.5" cy="48.5" r="3.4" fill="#ffffff" fillOpacity="0.9" />
        <path
          d="M36 78 C36 70, 44 67, 51 70 C57 65, 67 65, 73 69 C79 65, 89 65, 95 70 C102 68, 109 72, 109 79 C109 87, 102 92, 94 90 C88 94, 79 94, 73 91 C67 94, 57 94, 51 90 C43 92, 36 86, 36 78 Z"
          fill={`url(#noelFur_${safeId})`}
          stroke="#cbd5e1"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
        <path
          d="M47 74 C58 70, 86 70, 98 75"
          stroke="#ffffff"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeOpacity="0.85"
        />
      </g>
    </svg>
  );
}

/**
 * Wraps the portal brand logo `<Image>` and overlays the tilted Santa hat when
 * mounted inside `PortalNoelProvider` and Noel effects are enabled.
 */
export function PortalNoelLogoBadge({ children }: { children: ReactNode }) {
  const noel = useOptionalPortalNoel();
  const uid = useId();

  if (!noel) {
    return <>{children}</>;
  }

  return (
    <span className="portal-noel-logo-wrap">
      {children}
      {noel.config.enabled ? (
        <span
          className="portal-noel-santa-hat"
          data-sway={noel.config.hat.sway ? "true" : "false"}
          aria-hidden="true"
        >
          <SantaHatSvg uid={uid} />
        </span>
      ) : null}
    </span>
  );
}

/**
 * Decorative accumulated snow ridge resting smoothly along the top edge of the
 * spatial footer menu bar (`.bottom-carousel-shell`). Hidden when Noel is off.
 */
export function PortalNoelFooterSnowOverlay() {
  const noel = useOptionalPortalNoel();
  if (!noel || !noel.config.enabled) return null;

  return (
    <span className="portal-noel-footer-snow" aria-hidden="true">
      <svg
        className="portal-noel-footer-snow-svg"
        viewBox="0 0 1200 22"
        preserveAspectRatio="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <path
          d="M14,12 C34,2 58,2 82,9 C104,15 124,4 156,5 C186,6 208,14 236,8 C266,2 292,3 320,10 C350,17 374,4 408,5 C442,6 462,15 496,9 C526,3 558,2 590,10 C620,16 648,4 682,5 C714,6 738,15 772,9 C804,3 836,3 868,10 C898,16 926,4 960,5 C994,6 1018,14 1052,8 C1084,2 1114,3 1144,10 C1162,14 1178,9 1188,12 L1188,17 C1160,18 1134,15 1106,17 C1070,19 1038,15 1002,18 C966,20 932,15 896,17 C860,19 824,15 788,18 C750,20 716,15 680,17 C642,19 608,15 570,18 C532,20 498,15 462,17 C426,19 390,15 354,18 C318,20 282,15 246,17 C210,19 174,15 138,18 C102,20 68,15 34,17 L14,16 Z"
          fill="#ffffff"
          stroke="rgba(148, 187, 233, 0.65)"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      </svg>
      <span className="portal-noel-footer-flake portal-noel-footer-flake-1">❄</span>
      <span className="portal-noel-footer-flake portal-noel-footer-flake-2">❅</span>
      <span className="portal-noel-footer-flake portal-noel-footer-flake-3">❄</span>
      <span className="portal-noel-footer-flake portal-noel-footer-flake-4">✦</span>
    </span>
  );
}

/**
 * Compact circular trigger button (placed next to Skin & 2D/3D controls) that
 * opens the Noel adjustment panel. Includes the single master toggle to turn
 * OFF all Noel effects (falling snow + Santa hat + accumulated snow caps).
 */
export function PortalNoelControlButton({
  variant = "spatial",
}: {
  variant?: "spatial" | "subpage";
}) {
  const noel = useOptionalPortalNoel();
  const [isOpen, setIsOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen]);

  if (!noel) return null;

  const { config, setEnabled, updateHat, applyHatPreset, updateSnow, resetConfig } =
    noel;
  const isDisabled = !config.enabled;

  return (
    <div
      className={`noel-control-wrap ${variant === "subpage" ? "is-subpage" : ""}`}
      ref={wrapRef}
    >
      <button
        ref={triggerRef}
        type="button"
        id={variant === "spatial" ? "noel-control-btn" : undefined}
        className={`action-pill noel-trigger-btn ${config.enabled ? "is-active" : "is-off"}`}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={panelId}
        aria-label="Điều chỉnh hiệu ứng Noel (Mũ ông già Noel & Tuyết rơi)"
        title="Hiệu ứng Noel — Mũ & Tuyết rơi"
        onClick={() => {
          setIsOpen((v) => !v);
        }}
      >
        <Snowflake className="noel-trigger-icon" aria-hidden="true" />
      </button>

      <div
        id={panelId}
        className="noel-panel-popover"
        role="dialog"
        aria-label="Điều chỉnh hiệu ứng Noel"
        hidden={!isOpen}
      >
        <div className="noel-panel-header">
          <div className="noel-panel-title-group">
            <span className="noel-panel-title">Hiệu ứng Noel</span>
            <span className="noel-panel-subtitle">
              Tuyết rơi, mũ logo &amp; tuyết đọng
            </span>
          </div>
          <div className="noel-panel-header-actions">
            <button
              type="button"
              className="noel-reset-btn"
              title="Đặt về mặc định"
              aria-label="Đặt hiệu ứng Noel về mặc định"
              onClick={resetConfig}
            >
              <RotateCcw size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={config.enabled}
              aria-label={
                config.enabled ? "Tắt toàn bộ hiệu ứng Noel" : "Bật hiệu ứng Noel"
              }
              className={`noel-master-switch ${config.enabled ? "is-on" : ""}`}
              onClick={() => setEnabled(!config.enabled)}
            >
              <span className="noel-switch-thumb" aria-hidden="true" />
              <span className="noel-switch-label">
                {config.enabled ? "Bật" : "Tắt"}
              </span>
            </button>
          </div>
        </div>

        <div className={`noel-panel-body ${isDisabled ? "is-disabled" : ""}`}>
          <div className="noel-section">
            <div className="noel-section-head">
              <span>Mũ ông già Noel</span>
              <div className="noel-preset-row">
                <button
                  type="button"
                  disabled={isDisabled}
                  className={`noel-chip ${config.hat.preset === "head" ? "is-active" : ""}`}
                  onClick={() => applyHatPreset("head")}
                >
                  Đầu nhân vật
                </button>
                <button
                  type="button"
                  disabled={isDisabled}
                  className={`noel-chip ${config.hat.preset === "corner" ? "is-active" : ""}`}
                  onClick={() => applyHatPreset("corner")}
                >
                  Góc trái
                </button>
              </div>
            </div>

            <label className="noel-slider-row">
              <span className="noel-slider-label">
                <span>Góc đội lệch</span>
                <span className="noel-slider-val">{config.hat.rotate}°</span>
              </span>
              <input
                type="range"
                disabled={isDisabled}
                min={PORTAL_NOEL_BOUNDS.hatRotate.min}
                max={PORTAL_NOEL_BOUNDS.hatRotate.max}
                step={1}
                value={config.hat.rotate}
                onChange={(e) => updateHat({ rotate: Number(e.target.value) })}
              />
            </label>

            <label className="noel-slider-row">
              <span className="noel-slider-label">
                <span>Vị trí ngang</span>
                <span className="noel-slider-val">
                  {config.hat.left.toFixed(1)}%
                </span>
              </span>
              <input
                type="range"
                disabled={isDisabled}
                min={PORTAL_NOEL_BOUNDS.hatLeft.min}
                max={PORTAL_NOEL_BOUNDS.hatLeft.max}
                step={0.5}
                value={config.hat.left}
                onChange={(e) => updateHat({ left: Number(e.target.value) })}
              />
            </label>

            <label className="noel-slider-row">
              <span className="noel-slider-label">
                <span>Vị trí dọc</span>
                <span className="noel-slider-val">
                  {config.hat.top.toFixed(1)}%
                </span>
              </span>
              <input
                type="range"
                disabled={isDisabled}
                min={PORTAL_NOEL_BOUNDS.hatTop.min}
                max={PORTAL_NOEL_BOUNDS.hatTop.max}
                step={0.5}
                value={config.hat.top}
                onChange={(e) => updateHat({ top: Number(e.target.value) })}
              />
            </label>

            <label className="noel-slider-row">
              <span className="noel-slider-label">
                <span>Kích thước mũ</span>
                <span className="noel-slider-val">
                  {config.hat.width.toFixed(0)}%
                </span>
              </span>
              <input
                type="range"
                disabled={isDisabled}
                min={PORTAL_NOEL_BOUNDS.hatWidth.min}
                max={PORTAL_NOEL_BOUNDS.hatWidth.max}
                step={1}
                value={config.hat.width}
                onChange={(e) => updateHat({ width: Number(e.target.value) })}
              />
            </label>

            <div className="noel-check-row">
              <label>
                <input
                  type="checkbox"
                  disabled={isDisabled}
                  checked={config.hat.flipX}
                  onChange={(e) => updateHat({ flipX: e.target.checked })}
                />
                <span>Lật đuôi mũ</span>
              </label>
              <label>
                <input
                  type="checkbox"
                  disabled={isDisabled}
                  checked={config.hat.sway}
                  onChange={(e) => updateHat({ sway: e.target.checked })}
                />
                <span>Đung đưa nhẹ</span>
              </label>
            </div>
          </div>

          <div className="noel-section">
            <div className="noel-section-head">
              <span>Tuyết rơi</span>
            </div>

            <label className="noel-slider-row">
              <span className="noel-slider-label">
                <span>Mật độ tuyết</span>
                <span className="noel-slider-val">{config.snow.density}</span>
              </span>
              <input
                type="range"
                disabled={isDisabled}
                min={PORTAL_NOEL_BOUNDS.snowDensity.min}
                max={PORTAL_NOEL_BOUNDS.snowDensity.max}
                step={1}
                value={config.snow.density}
                onChange={(e) => updateSnow({ density: Number(e.target.value) })}
              />
            </label>

            <label className="noel-slider-row">
              <span className="noel-slider-label">
                <span>Tốc độ rơi</span>
                <span className="noel-slider-val">
                  {config.snow.speed.toFixed(1)}x
                </span>
              </span>
              <input
                type="range"
                disabled={isDisabled}
                min={PORTAL_NOEL_BOUNDS.snowSpeed.min}
                max={PORTAL_NOEL_BOUNDS.snowSpeed.max}
                step={0.1}
                value={config.snow.speed}
                onChange={(e) => updateSnow({ speed: Number(e.target.value) })}
              />
            </label>

            <label className="noel-slider-row">
              <span className="noel-slider-label">
                <span>Gió ngang</span>
                <span className="noel-slider-val">
                  {config.snow.wind.toFixed(2)}
                </span>
              </span>
              <input
                type="range"
                disabled={isDisabled}
                min={PORTAL_NOEL_BOUNDS.snowWind.min}
                max={PORTAL_NOEL_BOUNDS.snowWind.max}
                step={0.05}
                value={config.snow.wind}
                onChange={(e) => updateSnow({ wind: Number(e.target.value) })}
              />
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}

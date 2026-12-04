"use client";

import { useId, useState } from "react";

type SegOption<T extends string> = {
  value: T;
  label: string;
};

export function SegmentedControl<T extends string>({
  options,
  value,
  ariaLabel,
  onChange,
}: {
  options: readonly SegOption<T>[];
  value: T;
  ariaLabel: string;
  onChange: (next: T) => void;
}) {
  const activeIdx = Math.max(
    0,
    options.findIndex((opt) => opt.value === value),
  );
  const count = Math.max(1, options.length);

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="relative inline-grid rounded-full p-[3px]"
      style={{
        gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))`,
        background: "var(--tile)",
        border: "1px solid var(--tile-rim)",
      }}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-[3px] bottom-[3px] left-[3px] rounded-full shadow-sm transition-transform duration-300"
        style={{
          width: `calc((100% - 6px) / ${count})`,
          transform: `translateX(${activeIdx * 100}%)`,
          background: "var(--ink)",
        }}
      />
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className="relative z-10 cursor-pointer rounded-full px-3 py-1 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            style={{
              color: active ? "var(--pill-ink)" : "var(--muted)",
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function SplineAreaChart({
  points,
  minLabel,
  maxLabel,
}: {
  points: readonly { label: string; value: number }[];
  minLabel: string;
  maxLabel: string;
}) {
  const gradId = useId().replace(/:/g, "");
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const w = 660;
  const h = 186;
  const padX = 14;
  const padY = 18;
  const minVal = Math.min(...points.map((p) => p.value)) - 22;
  const maxVal = Math.max(...points.map((p) => p.value)) + 16;
  const span = Math.max(1, maxVal - minVal);

  const coords = points.map((p, idx) => {
    const x =
      points.length === 1
        ? w / 2
        : padX + (idx / (points.length - 1)) * (w - padX * 2);
    const y = h - padY - ((p.value - minVal) / span) * (h - padY * 2);
    return { x, y, ...p };
  });

  const buildSmoothPath = (pts: typeof coords) => {
    if (pts.length === 0) return "";
    if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
    let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const cx = ((p0.x + p1.x) / 2).toFixed(1);
      d += ` C ${cx} ${p0.y.toFixed(1)}, ${cx} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
    }
    return d;
  };

  const linePath = buildSmoothPath(coords);
  const last = coords[coords.length - 1];
  const first = coords[0];
  const areaPath =
    coords.length > 0
      ? `${linePath} L ${last.x.toFixed(1)} ${(h - padY).toFixed(1)} L ${first.x.toFixed(1)} ${(h - padY).toFixed(1)} Z`
      : "";

  const activePoint = hoveredIdx !== null ? coords[hoveredIdx] : last;

  return (
    <div className="relative select-none">
      <div className="mb-1 flex items-center justify-between text-[11px]" style={{ color: "var(--muted)" }}>
        <span>{maxLabel}</span>
        {activePoint ? (
          <span
            className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
            style={{ background: "var(--accent-soft)", color: "var(--accent-text)" }}
          >
            {activePoint.label}: {(activePoint.value / 1000).toFixed(2).replace(".", ",")} tỷ ₫
          </span>
        ) : null}
      </div>

      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-[172px] w-full overflow-visible"
        role="img"
        aria-label="Biểu đồ xu hướng giá trị sản lượng"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.34" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {[0.2, 0.55, 0.88].map((t) => (
          <line
            key={t}
            x1={padX}
            x2={w - padX}
            y1={h * t}
            y2={h * t}
            stroke="var(--line)"
            strokeDasharray="3 4"
            strokeWidth="1"
          />
        ))}

        {areaPath ? <path d={areaPath} fill={`url(#${gradId})`} /> : null}
        {linePath ? (
          <path
            d={linePath}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        ) : null}

        {coords.map((pt, idx) => {
          const isActive = idx === (hoveredIdx ?? coords.length - 1);
          return (
            <g key={pt.label}>
              <circle
                cx={pt.x}
                cy={pt.y}
                r={isActive ? 5.5 : 3}
                fill={isActive ? "var(--accent)" : "var(--ink)"}
                fillOpacity={isActive ? 1 : 0.45}
                stroke="var(--bg)"
                strokeWidth="2"
              />
              <circle
                cx={pt.x}
                cy={pt.y}
                r="16"
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
              />
            </g>
          );
        })}
      </svg>

      <div className="mt-1 flex items-center justify-between text-[11px]" style={{ color: "var(--muted)" }}>
        <span>{minLabel}</span>
        <div className="flex flex-1 justify-between pl-4">
          {points
            .filter((_, idx) => idx === 0 || idx === Math.floor(points.length / 2) || idx === points.length - 1)
            .map((p) => (
              <span key={p.label}>{p.label}</span>
            ))}
        </div>
      </div>
    </div>
  );
}

export function DualBarChart({
  rows,
}: {
  rows: readonly { month: string; total: number; cleared: number; current?: boolean }[];
}) {
  const maxVal = Math.max(...rows.map((r) => r.total), 1);

  return (
    <div className="flex h-[168px] items-end gap-2.5 pt-4">
      {rows.map((row) => {
        const totalPct = Math.round((row.total / maxVal) * 100);
        const clearedPct = Math.round((row.cleared / maxVal) * 100);
        return (
          <div key={row.month} className="flex flex-1 flex-col items-center gap-2">
            <div className="relative flex h-[126px] w-full items-end justify-center">
              <div
                className="ardena-bar-scale w-full max-w-[30px] rounded-t-lg"
                style={{
                  height: `${totalPct}%`,
                  background: "var(--wash-bar)",
                }}
                title={`${row.month}: Tổng ${row.total} tr · Đã tất toán ${row.cleared} tr`}
              />
              <div
                className="ardena-bar-scale absolute bottom-0 w-full max-w-[30px] rounded-t-lg"
                style={{
                  height: `${clearedPct}%`,
                  background: row.current ? "var(--green)" : "var(--ink)",
                  opacity: row.current ? 0.92 : 0.72,
                }}
              />
            </div>
            <span
              className="text-[11px] font-semibold"
              style={{ color: row.current ? "var(--good)" : "var(--muted)" }}
            >
              {row.month}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function WeeklyBarChart({
  rows,
}: {
  rows: readonly { label: string; shifts: number; peak?: boolean }[];
}) {
  const maxVal = Math.max(...rows.map((r) => r.shifts), 1);
  const [hovered, setHovered] = useState<string | null>(null);

  return (
    <div className="space-y-2">
      <div className="flex h-[138px] items-end gap-2 pt-3">
        {rows.map((row) => {
          const pct = Math.max(12, Math.round((row.shifts / maxVal) * 100));
          const isHovered = hovered === row.label;
          return (
            <button
              key={row.label}
              type="button"
              onMouseEnter={() => setHovered(row.label)}
              onMouseLeave={() => setHovered(null)}
              onFocus={() => setHovered(row.label)}
              onBlur={() => setHovered(null)}
              aria-label={`Tuần ${row.label}: ${row.shifts} nghìn lượt chấm công`}
              className="group flex flex-1 cursor-pointer flex-col items-center gap-1.5 focus-visible:outline-none"
            >
              <span
                className="text-[10.5px] font-semibold transition-opacity"
                style={{
                  opacity: row.peak || isHovered ? 1 : 0,
                  color: row.peak ? "var(--warn)" : "var(--ink)",
                }}
              >
                {row.shifts}k
              </span>
              <div className="flex h-[96px] w-full items-end justify-center">
                <div
                  className="ardena-bar-scale w-full max-w-[26px] rounded-t-lg transition-opacity"
                  style={{
                    height: `${pct}%`,
                    background: row.peak
                      ? "var(--amber)"
                      : isHovered
                        ? "var(--accent)"
                        : "var(--wash-bar)",
                  }}
                />
              </div>
              <span
                className="text-[10.5px] font-medium"
                style={{ color: row.peak ? "var(--warn)" : "var(--muted)" }}
              >
                {row.label}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

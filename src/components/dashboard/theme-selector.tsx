"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Eye, EyeOff, Monitor, Moon, RotateCcw, Sun } from "lucide-react";

import { useAppShellChromePlacement } from "@/components/app-shell/chrome-placement-context";
import { useTheme } from "@/lib/theme/theme-provider";
import {
  type ColorModePreference,
  type CustomThemeDef,
  type LayoutPreference,
  type ThemeDef,
} from "@/lib/theme/theme-registry";

const LAYOUT_OPTIONS: ReadonlyArray<{ value: LayoutPreference; label: string }> = [
  { value: "system", label: "Mặc định hệ thống" },
  { value: "topnav", label: "Menu ngang" },
  { value: "sidebar", label: "Menu dọc" },
];

const COLOR_MODE_OPTIONS: ReadonlyArray<{
  value: ColorModePreference;
  label: string;
  Icon: typeof Monitor;
}> = [
  { value: "system", label: "Theo thiết bị", Icon: Monitor },
  { value: "light", label: "Sáng", Icon: Sun },
  { value: "dark", label: "Tối", Icon: Moon },
];

function Swatches({ theme }: { theme: ThemeDef }) {
  const colors = [theme.light.primary, theme.light.secondary, theme.light.accent];
  return (
    <span className="flex items-center gap-0.5" aria-hidden>
      {colors.map((c, i) => (
        <span key={i} className="h-3 w-3 rounded-full border border-black/10" style={{ background: c }} />
      ))}
    </span>
  );
}

// Trigger swatch dùng CSS var (SSR/client giống nhau — không hydration mismatch): 1 ô tròn màu chủ đạo (--primary).
function CurrentSwatches() {
  return (
    <span className="flex items-center justify-center" aria-hidden>
      <span
        className="h-4 w-4 rounded-full border border-black/10 shadow-[0_0_0_3px_color-mix(in_srgb,var(--primary)_18%,transparent)]"
        style={{ background: "var(--primary)" }}
      />
    </span>
  );
}

export function ThemeSelector({
  compact = false,
  portalContainer,
  onOpenChange,
}: {
  compact?: boolean;
  portalContainer?: HTMLElement | null;
  onOpenChange?: (open: boolean) => void;
}) {
  const {
    themeId,
    setTheme,
    enabledThemes,
    visibleThemes,
    hiddenThemeIds,
    canUserSelectTheme,
    layoutPreference,
    setLayoutPreference,
    canUserSelectLayout,
    isBiInternal,
    colorModePreference,
    setColorModePreference,
    systemMode,
    toggleThemeVisibility,
    resetPersonalPreferences,
  } = useTheme();
  const isSidebarFooter = useAppShellChromePlacement() === "sidebar-footer";
  const menuId = useId();
  const layoutGroupName = useId();
  const colorModeGroupName = useId();
  const paletteListId = useId();
  const [open, setOpen] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const changeOpen = useCallback(
    (next: boolean) => {
      setOpen(next);
      if (!next) setCustomizing(false);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );

  useEffect(() => {
    if (!open) return;
    const positionMenu = () => {
      const trigger = btnRef.current?.getBoundingClientRect();
      const menu = listRef.current;
      if (!trigger || !menu) return;
      const gutter = isSidebarFooter ? 12 : 8;
      const left = Math.max(
        gutter,
        Math.min(trigger.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - gutter),
      );
      const above = trigger.top - gutter;
      const below = window.innerHeight - trigger.bottom - gutter;
      const openUpward = isSidebarFooter
        ? above >= menu.offsetHeight || above >= below
        : below < menu.offsetHeight && above > below;
      const top = openUpward
        ? Math.max(gutter, trigger.top - menu.offsetHeight - gutter)
        : Math.min(trigger.bottom + gutter, Math.max(gutter, window.innerHeight - menu.offsetHeight - gutter));
      setMenuPosition({ top, left });
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!btnRef.current?.contains(target) && !listRef.current?.contains(target)) changeOpen(false);
    };
    positionMenu();
    document.addEventListener("mousedown", onDown);
    window.addEventListener("resize", positionMenu);
    window.addEventListener("scroll", positionMenu, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", positionMenu);
      window.removeEventListener("scroll", positionMenu, true);
    };
  }, [changeOpen, open, isSidebarFooter, customizing, visibleThemes.length]);

  useEffect(() => {
    if (!open) return;
    const initialFocus =
      listRef.current?.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]') ??
      listRef.current?.querySelector<HTMLElement>('input:checked:not(:disabled), button:not(:disabled)');
    initialFocus?.focus();
  }, [open]);

  function focusIndex(i: number) {
    const nodes = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    if (!nodes || nodes.length === 0) return;
    const idx = ((i % nodes.length) + nodes.length) % nodes.length;
    nodes[idx].focus();
  }

  function onListKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      changeOpen(false);
      btnRef.current?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const active = document.activeElement as HTMLElement | null;
    if (!active || active.getAttribute("role") !== "radio") return;
    e.preventDefault();
    const nodes = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    if (!nodes || nodes.length === 0) return;
    const idx = Array.from(nodes).indexOf(active as HTMLButtonElement);
    const next = e.key === "ArrowDown" ? idx + 1 : idx - 1;
    focusIndex(next);
  }

  function handleSelectTheme(t: ThemeDef, event: React.MouseEvent<HTMLButtonElement>) {
    const anchorRect =
      event.currentTarget.getBoundingClientRect() ?? btnRef.current?.getBoundingClientRect();
    const applySelection = () => {
      setTheme(t.id);
      changeOpen(false);
      btnRef.current?.focus();
    };
    const docWithVt = document as Document & {
      startViewTransition?: (cb: () => void) => { ready: Promise<void> };
    };
    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (
      t.id !== themeId &&
      typeof docWithVt.startViewTransition === "function" &&
      !reducedMotion &&
      anchorRect
    ) {
      const cx = anchorRect.left + anchorRect.width / 2;
      const cy = anchorRect.top + anchorRect.height / 2;
      const maxR = Math.hypot(
        Math.max(cx, window.innerWidth - cx),
        Math.max(cy, window.innerHeight - cy),
      );
      try {
        docWithVt
          .startViewTransition(applySelection)
          .ready.then(() => {
            document.documentElement.animate(
              {
                clipPath: [
                  `circle(0px at ${cx}px ${cy}px)`,
                  `circle(${maxR}px at ${cx}px ${cy}px)`,
                ],
              },
              {
                duration: 450,
                easing: "cubic-bezier(0.65, 0, 0.35, 1)",
                pseudoElement: "::view-transition-new(root)",
              },
            );
          })
          .catch(() => {});
        return;
      } catch {
        // Fallback to immediate theme switch
      }
    }
    applySelection();
  }

  const hiddenSet = new Set(hiddenThemeIds);
  const systemModeHint = systemMode === "dark" ? "Đang tối" : "Đang sáng";
  const panelWidth = 288;

  return (
    <div className="relative">
      <button
        ref={btnRef}
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label="Chọn màu giao diện"
        title={compact ? undefined : "Màu giao diện"}
        onClick={() => {
          if (open) {
            changeOpen(false);
            return;
          }
          const trigger = btnRef.current?.getBoundingClientRect();
          if (trigger) {
            const gutter = isSidebarFooter ? 12 : 8;
            const estimatedHeight = Math.min(window.innerHeight - gutter * 2, 420);
            const preferUpward =
              isSidebarFooter || window.innerHeight - trigger.bottom - gutter < estimatedHeight;
            setMenuPosition({
              top: preferUpward
                ? Math.max(gutter, trigger.top - estimatedHeight - gutter)
                : trigger.bottom + gutter,
              left: Math.max(
                gutter,
                Math.min(trigger.right - panelWidth, window.innerWidth - panelWidth - gutter),
              ),
            });
          }
          changeOpen(true);
        }}
        className={
          compact
            ? "inline-flex h-11 w-11 items-center justify-center rounded-full border border-border/80 bg-surface p-0 text-foreground shadow-[var(--shadow-card)] hover:bg-surface-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            : "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border/80 bg-surface p-0 text-sm font-medium text-foreground shadow-[var(--shadow-card)] transition-colors hover:bg-surface-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 lg:h-9 lg:w-9 xl:h-10 xl:w-10"
        }
      >
        <CurrentSwatches />
      </button>

      {open
        ? createPortal(
            <div
              id={menuId}
              ref={listRef}
              aria-label="Cá nhân hóa giao diện"
              data-bi-overlay="true"
              data-ui-popover-motion="true"
              onKeyDown={onListKeyDown}
              style={{ top: menuPosition.top, left: menuPosition.left }}
              className={
                "fixed max-h-[calc(100dvh-1rem)] w-72 max-w-[calc(100vw-1rem)] space-y-3 overflow-y-auto rounded-[20px] border border-border/80 bg-surface p-3 shadow-[var(--shadow-card-hover)] " +
                (compact ? "z-[50]" : "z-[100]")
              }
            >
              {isBiInternal ? (
                <fieldset className="space-y-1.5 border-0 p-0" disabled={!canUserSelectLayout}>
                  <legend className="flex w-full items-center justify-between gap-2 text-xs font-semibold text-muted">
                    <span>Bố cục menu</span>
                    {!canUserSelectLayout ? (
                      <span
                        data-testid="layout-locked-badge"
                        className="rounded-full border border-border/80 bg-surface-muted px-2 py-0.5 text-[10px] font-medium text-muted"
                      >
                        Quản trị khóa
                      </span>
                    ) : null}
                  </legend>
                  <div className="grid grid-cols-3 gap-1">
                    {LAYOUT_OPTIONS.map((option) => {
                      const checked =
                        (canUserSelectLayout ? layoutPreference : "system") === option.value;
                      return (
                        <label
                          key={option.value}
                          className={
                            "flex min-h-9 items-center justify-center rounded-xl border px-1.5 py-1.5 text-center text-[11px] font-medium leading-tight transition-colors focus-within:ring-2 focus-within:ring-ring/40 " +
                            (checked
                              ? "border-primary/50 bg-primary/10 text-primary"
                              : "border-border/70 bg-surface text-foreground hover:bg-surface-muted/60") +
                            (!canUserSelectLayout ? " cursor-not-allowed opacity-60" : " cursor-pointer")
                          }
                        >
                          <input
                            type="radio"
                            name={layoutGroupName}
                            value={option.value}
                            checked={checked}
                            disabled={!canUserSelectLayout}
                            onChange={() => setLayoutPreference(option.value)}
                            className="sr-only"
                          />
                          <span>{option.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              ) : null}

              <fieldset className="space-y-1.5 border-0 p-0">
                <legend className="w-full text-xs font-semibold text-muted">
                  Chế độ hiển thị
                </legend>
                <div className="grid grid-cols-3 gap-1">
                  {COLOR_MODE_OPTIONS.map(({ value, label, Icon }) => {
                    const checked = colorModePreference === value;
                    return (
                      <label
                        key={value}
                        title={value === "system" ? `${label} (${systemModeHint})` : label}
                        className={
                          "flex min-h-9 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl border px-1.5 py-1.5 text-center text-[11px] font-medium leading-tight transition-colors focus-within:ring-2 focus-within:ring-ring/40 " +
                          (checked
                            ? "border-primary/50 bg-primary/10 text-primary"
                            : "border-border/70 bg-surface text-foreground hover:bg-surface-muted/60")
                        }
                      >
                        <input
                          type="radio"
                          name={colorModeGroupName}
                          value={value}
                          checked={checked}
                          onChange={() => setColorModePreference(value)}
                          className="sr-only"
                        />
                        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{label}</span>
                        {value === "system" && checked ? (
                          <span className="sr-only">({systemModeHint})</span>
                        ) : null}
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              {canUserSelectTheme ? (
                <fieldset className="space-y-1.5 border-0 p-0">
                  <legend className="flex w-full items-center justify-between gap-2 text-xs font-semibold text-muted">
                    <span>Bảng màu cá nhân</span>
                    {enabledThemes.length > 1 ? (
                      <button
                        type="button"
                        aria-expanded={customizing}
                        aria-controls={paletteListId}
                        onClick={() => setCustomizing((prev) => !prev)}
                        className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      >
                        {customizing ? "Xong" : "Tùy chỉnh danh sách"}
                      </button>
                    ) : null}
                  </legend>

                  {customizing ? (
                    <div id={paletteListId} className="space-y-0.5">
                      {enabledThemes.map((t) => {
                        const isVisible = !hiddenSet.has(t.id);
                        const isActive = t.id === themeId;
                        const isLastVisible = isVisible && visibleThemes.length <= 1;
                        const disabled = isVisible && (isActive || isLastVisible);
                        const reason = isActive
                          ? "Đang sử dụng — không thể ẩn"
                          : isLastVisible
                            ? "Cần giữ ít nhất một bảng màu hiển thị"
                            : undefined;
                        return (
                          <label
                            key={t.id}
                            title={reason}
                            className={
                              "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm text-foreground " +
                              (disabled
                                ? "cursor-not-allowed opacity-65"
                                : "cursor-pointer hover:bg-surface-muted/70")
                            }
                          >
                            <input
                              type="checkbox"
                              checked={isVisible}
                              disabled={disabled}
                              aria-label={
                                reason
                                  ? `Hiển thị bảng màu ${t.name} (${reason})`
                                  : `Hiển thị bảng màu ${t.name}`
                              }
                              onChange={() => toggleThemeVisibility(t.id)}
                              className="h-4 w-4 shrink-0 rounded border-border accent-[var(--primary)]"
                            />
                            <Swatches theme={t} />
                            <span className="min-w-0 flex-1 truncate text-xs font-medium" title={t.name}>
                              {t.name}
                            </span>
                            {isVisible ? (
                              <Eye className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                            ) : (
                              <EyeOff className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                            )}
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <div id={paletteListId} role="radiogroup" aria-label="Bảng màu cá nhân" className="space-y-0.5">
                      {visibleThemes.map((t) => {
                        const selected = t.id === themeId;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={(event) => handleSelectTheme(t, event)}
                            className={
                              "flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 " +
                              (selected ? "bg-primary/10" : "hover:bg-muted/10")
                            }
                          >
                            <Swatches theme={t} />
                            <span className="min-w-0 flex-1 truncate" title={t.name}>
                              {t.name}
                            </span>
                            {(t as CustomThemeDef).isCustom ? (
                              <span className="shrink-0 rounded-full border border-border/70 bg-surface-muted px-1.5 py-0.5 text-[10px] font-medium text-muted">
                                Skin
                              </span>
                            ) : null}
                            {selected ? <span aria-hidden className="shrink-0 text-primary">✓</span> : null}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </fieldset>
              ) : null}

              <div className="border-t border-border/70 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    resetPersonalPreferences();
                  }}
                  className="inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-border/70 bg-surface-muted/40 px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Khôi phục mặc định</span>
                </button>
              </div>
            </div>,
            portalContainer ?? document.body,
          )
        : null}
    </div>
  );
}

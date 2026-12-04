"use client";

import "./ardena-tokens.css";

import { useEffect, useRef, useState } from "react";
import {
  BarChart3,
  Bell,
  Building2,
  Calculator,
  Calendar,
  Check,
  ChevronRight,
  Compass,
  FileDown,
  HelpCircle,
  LayoutDashboard,
  Menu,
  MessageSquare,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Sun,
  Users,
} from "lucide-react";

import { DualBarChart, SegmentedControl, SplineAreaChart, WeeklyBarChart } from "./ardena-charts";
import {
  AddProjectDrawer,
  ArdenaToastStack,
  CommandPaletteDialog,
  MobileMenuSheet,
  ProjectDetailDrawer,
} from "./ardena-overlays";
import {
  COORDINATOR_INFO,
  HERO_RANGES,
  HERO_TILES,
  INITIAL_PROJECTS,
  MONTHLY_SETTLEMENTS,
  NAV_ITEMS,
  TODAY_TASKS_INITIAL,
  WEEKLY_ATTENDANCE_12W,
  ZONE_ALLOCATION,
  type ArdenaNavId,
  type DeskRangeKey,
  type ProjectSummary,
  type WeeklyRangeKey,
} from "./hrp-desk-data";

const NAV_ICONS: Record<ArdenaNavId, typeof LayoutDashboard> = {
  desk: LayoutDashboard,
  projects: Building2,
  zones: Users,
  analytics: BarChart3,
  calculator: Calculator,
  coordinator: Compass,
  settings: Settings,
  help: HelpCircle,
};

const TONE_COLORS: Record<"warn" | "accent" | "info" | "neutral" | "good", string> = {
  warn: "var(--warn)",
  accent: "var(--accent-text)",
  info: "var(--info)",
  neutral: "var(--muted)",
  good: "var(--good)",
};

export function ArdenaDeskPreview() {
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [activeNav, setActiveNav] = useState<ArdenaNavId>("desk");
  const [heroRange, setHeroRange] = useState<DeskRangeKey>("1N");
  const [weeklyRange, setWeeklyRange] = useState<WeeklyRangeKey>("12w");
  const [projects, setProjects] = useState<readonly ProjectSummary[]>(INITIAL_PROJECTS);
  const [doneTaskIds, setDoneTaskIds] = useState<string[]>([]);
  const [selectedProject, setSelectedProject] = useState<ProjectSummary | null>(null);
  const [finderOpen, setFinderOpen] = useState(false);
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);

  const toastSeqRef = useRef(0);
  const projectSeqRef = useRef(0);

  const pushToast = (text: string) => {
    toastSeqRef.current += 1;
    const id = toastSeqRef.current;
    setToasts((cur) => [...cur.slice(-2), { id, text }]);
    window.setTimeout(() => {
      setToasts((cur) => cur.filter((t) => t.id !== id));
    }, 3200);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setFinderOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const heroData = HERO_RANGES[heroRange];
  const weeklyData =
    weeklyRange === "6w" ? WEEKLY_ATTENDANCE_12W.slice(-6) : WEEKLY_ATTENDANCE_12W;
  const weeklyShiftsTotal = weeklyData.reduce((sum, item) => sum + item.shifts, 0);

  const toggleTask = (id: string, title: string) => {
    setDoneTaskIds((cur) => {
      const exists = cur.includes(id);
      if (exists) return cur.filter((x) => x !== id);
      pushToast(`Đã đánh dấu xử lý: ${title}`);
      return [...cur, id];
    });
  };

  const handleNavSelect = (id: ArdenaNavId) => {
    setActiveNav(id);
    if (id === "coordinator") {
      document.getElementById("ardena-coordinator-card")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (id !== "desk") {
      const label = NAV_ITEMS.find((n) => n.id === id)?.label ?? "Mục khác";
      pushToast(`Bản preview chỉ dựng hoàn chỉnh màn Bàn điều hành (${label} minh họa điều hướng).`);
    }
  };

  const navGroups: readonly ("Vận hành" | "Kế hoạch" | "Hệ thống")[] = [
    "Vận hành",
    "Kế hoạch",
    "Hệ thống",
  ];

  return (
    <div
      className={`ardena-root ${railCollapsed ? "is-rail" : ""}`}
      data-ardena-theme={theme}
    >
      <div className="ardena-backdrop" aria-hidden="true" />

      {/* Desktop Left Glass Rail / Sidebar */}
      <aside className="ardena-glass ardena-side" aria-label="Điều hướng chính">
        <div
          className={`flex px-1 ${
            railCollapsed ? "flex-col items-center gap-2" : "items-center justify-between gap-2"
          }`}
        >
          <div className="flex items-center gap-2.5 overflow-hidden">
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white"
              style={{ background: "var(--accent-fill)" }}
            >
              HR
            </div>
            {!railCollapsed ? (
              <div className="min-w-0">
                <p className="truncate text-sm font-bold tracking-tight">HRP BI</p>
                <p className="truncate text-[11px]" style={{ color: "var(--muted)" }}>
                  Glass Desk Preview
                </p>
              </div>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => setRailCollapsed((v) => !v)}
            aria-label={railCollapsed ? "Mở rộng thanh bên" : "Thu gọn thanh bên"}
            title={railCollapsed ? "Mở rộng" : "Thu gọn"}
            className="hidden h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg xl:inline-flex"
            style={{ background: "var(--tile)", border: "1px solid var(--tile-rim)", color: "var(--muted)" }}
          >
            {railCollapsed ? (
              <PanelLeftOpen className="h-4 w-4" aria-hidden />
            ) : (
              <PanelLeftClose className="h-4 w-4" aria-hidden />
            )}
          </button>
        </div>

        <nav className="flex-1 space-y-4 overflow-y-auto px-0.5 py-1">
          {navGroups.map((group) => (
            <div key={group} className="space-y-1">
              {!railCollapsed ? (
                <p
                  className="px-2.5 pb-0.5 text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--muted)" }}
                >
                  {group}
                </p>
              ) : (
                <div className="mx-2 my-1 h-px" style={{ background: "var(--line)" }} />
              )}
              {NAV_ITEMS.filter((item) => item.group === group).map((item) => {
                const Icon = NAV_ICONS[item.id];
                const active = activeNav === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavSelect(item.id)}
                    aria-current={active ? "page" : undefined}
                    title={railCollapsed ? item.label : undefined}
                    className="flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-[13.5px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    style={{
                      background: active ? "var(--ink)" : "transparent",
                      color: active ? "var(--pill-ink)" : "var(--ink-2)",
                    }}
                  >
                    <span className={`flex items-center gap-2.5 min-w-0 ${railCollapsed ? "mx-auto" : ""}`}>
                      <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden />
                      {!railCollapsed ? <span className="truncate">{item.label}</span> : null}
                    </span>
                    {!railCollapsed && item.badge ? (
                      <span
                        className="rounded-full px-1.5 py-0.5 text-[11px] font-semibold"
                        style={{
                          background: active ? "var(--accent-fill)" : "var(--tile-2)",
                          color: active ? "#ffffff" : "var(--ink)",
                        }}
                      >
                        {projects.length}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="space-y-2.5">
          {!railCollapsed ? (
            <div className="ardena-tile p-3">
              <p className="text-[11px] font-medium" style={{ color: "var(--muted)" }}>
                Giá trị ròng đang quản lý
              </p>
              <p className="mt-0.5 text-lg font-bold">2,68 tỷ ₫</p>
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => setTheme((cur) => (cur === "dark" ? "light" : "dark"))}
            data-testid="ardena-theme-toggle"
            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition-colors"
            style={{ background: "var(--tile)", border: "1px solid var(--tile-rim)", color: "var(--ink)" }}
          >
            <span className={`flex items-center gap-2 ${railCollapsed ? "mx-auto" : ""}`}>
              {theme === "dark" ? <Moon className="h-4 w-4" aria-hidden /> : <Sun className="h-4 w-4" aria-hidden />}
              {!railCollapsed ? (
                <span>{theme === "dark" ? "Kính tối (Dark)" : "Kính sáng (Light)"}</span>
              ) : null}
            </span>
          </button>

          <div
            className="flex items-center gap-2.5 rounded-xl px-2.5 py-2"
            style={{ background: "var(--tile)", border: "1px solid var(--tile-rim)" }}
          >
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold"
              style={{ background: "var(--accent-soft)", color: "var(--accent-text)" }}
            >
              HT
            </span>
            {!railCollapsed ? (
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold">Nguyễn Hữu Tuấn</p>
                <p className="truncate text-[11px]" style={{ color: "var(--muted)" }}>
                  Quản trị vận hành
                </p>
              </div>
            ) : null}
          </div>
        </div>
      </aside>

      {/* Main Content Container */}
      <main className="ardena-main">
        <div className="ardena-view">
          {/* Sticky Top Bar */}
          <header className="ardena-top">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Mở menu điều hướng"
                className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full md:hidden"
                style={{ background: "var(--tile)", border: "1px solid var(--tile-rim)", color: "var(--ink)" }}
              >
                <Menu className="h-4 w-4" aria-hidden />
              </button>
              <div className="flex items-center gap-1.5 text-xs font-medium min-w-0">
                <span className="hidden sm:inline" style={{ color: "var(--muted)" }}>
                  Tổng quan
                </span>
                <ChevronRight className="hidden h-3.5 w-3.5 sm:inline" style={{ color: "var(--muted)" }} aria-hidden />
                <span className="truncate text-sm font-semibold">Bàn điều hành</span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setFinderOpen(true)}
              className="ardena-glass hidden flex-[0_1_380px] cursor-pointer items-center justify-between gap-3 rounded-full px-4 py-2 text-[13.5px] md:flex"
              style={{ color: "var(--ink)" }}
            >
              <span className="flex items-center gap-2 truncate" style={{ color: "var(--muted)" }}>
                <Search className="h-4 w-4 shrink-0" aria-hidden />
                <span className="truncate">Tìm dự án, KCN, đối tác…</span>
              </span>
              <kbd
                className="rounded-md px-1.5 py-0.5 text-[11px] font-semibold"
                style={{ background: "var(--tile-2)", color: "var(--ink)" }}
              >
                ⌘K
              </kbd>
            </button>

            <div className="relative flex items-center gap-2">
              <button
                type="button"
                onClick={() => setFinderOpen(true)}
                aria-label="Tìm kiếm nhanh"
                className="ardena-glass inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full md:hidden"
                style={{ color: "var(--ink)" }}
              >
                <Search className="h-4 w-4" aria-hidden />
              </button>

              <button
                type="button"
                onClick={() => setNotifOpen((v) => !v)}
                aria-label="Thông báo vận hành"
                aria-expanded={notifOpen}
                className="ardena-glass relative inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full"
                style={{ color: "var(--ink)" }}
              >
                <Bell className="h-4 w-4" aria-hidden />
                <span
                  className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold text-white"
                  style={{ background: "var(--accent-fill)" }}
                >
                  3
                </span>
              </button>

              {notifOpen ? (
                <div
                  className="ardena-glass absolute right-0 top-12 z-40 w-72 rounded-2xl p-3 shadow-xl"
                  style={{ background: "var(--glass-strong)" }}
                >
                  <p className="pb-2 text-xs font-bold">Thông báo gần đây</p>
                  <div className="space-y-2 text-xs">
                    <div className="ardena-tile p-2.5">
                      <p className="font-semibold">3 phiếu ứng lương chờ duyệt</p>
                      <p style={{ color: "var(--muted)" }}>KCN Quế Võ · 5 phút trước</p>
                    </div>
                    <div className="ardena-tile p-2.5">
                      <p className="font-semibold">Đã chốt đối chiếu công tuần 47</p>
                      <p style={{ color: "var(--muted)" }}>KCN Quang Châu · 1 giờ trước</p>
                    </div>
                  </div>
                </div>
              ) : null}

              <button
                type="button"
                onClick={() => setAddProjectOpen(true)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-2 text-[13.5px] font-semibold text-white transition-opacity hover:opacity-95"
                style={{ background: "var(--accent-fill)" }}
              >
                <Plus className="h-4 w-4" aria-hidden />
                <span className="hidden lg:inline">Thêm mới</span>
              </button>
            </div>
          </header>

          {/* Hero Title Banner */}
          <section className="mb-5 flex flex-wrap items-end justify-between gap-4 pt-1">
            <div className="space-y-1.5">
              <h1 className="ardena-h1">Bàn điều hành</h1>
              <p className="text-sm" style={{ color: "var(--muted)" }}>
                {projects.length} dự án tại 6 KCN · 14/15 phân xưởng hoạt động · 50% tỷ lệ tạm ứng
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => pushToast("Đã chuẩn bị bảng sao kê vận hành mẫu (bản preview).")}
                className="ardena-glass inline-flex cursor-pointer items-center gap-2 rounded-full px-4 py-2 text-[13.5px] font-semibold transition-opacity hover:opacity-90"
                style={{ color: "var(--ink)" }}
              >
                <FileDown className="h-4 w-4" aria-hidden />
                Bảng kê
              </button>
              <button
                type="button"
                onClick={() => setAddProjectOpen(true)}
                className="inline-flex cursor-pointer items-center gap-2 rounded-full px-4 py-2 text-[13.5px] font-semibold text-white transition-opacity hover:opacity-95"
                style={{ background: "var(--accent-fill)" }}
              >
                <Plus className="h-4 w-4" aria-hidden />
                Thêm dự án
              </button>
            </div>
          </section>

          {/* 6-Card Bento Grid */}
          <div className="ardena-grid">
            {/* Left Main Column */}
            <div className="ardena-main-col">
              {/* Card 1: Portfolio Value Hero Card */}
              <section
                aria-label="Giá trị sản lượng vận hành"
                className="ardena-glass ardena-card ardena-order-hero space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-[15px] font-semibold leading-tight">Giá trị sản lượng</h2>
                    <p className="mt-0.5 text-[12.5px]" style={{ color: "var(--muted)" }}>
                      Tổng hợp toàn bộ dự án đang chạy theo giá trị đối soát
                    </p>
                  </div>
                  <SegmentedControl
                    ariaLabel="Khoảng thời gian biểu đồ chính"
                    value={heroRange}
                    onChange={setHeroRange}
                    options={[
                      { value: "6T", label: "6T" },
                      { value: "1N", label: "1N" },
                      { value: "2N", label: "2N" },
                    ]}
                  />
                </div>

                <div className="flex flex-wrap items-baseline gap-3">
                  <p className="ardena-big">{heroData.headline}</p>
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                    style={{ background: "rgba(99,217,133,0.14)", color: "var(--good)" }}
                  >
                    {heroData.delta}
                  </span>
                  <span className="text-[12.5px]" style={{ color: "var(--muted)" }}>
                    {heroData.sinceLabel}
                  </span>
                </div>

                <SplineAreaChart
                  points={heroData.points}
                  minLabel={heroData.minLabel}
                  maxLabel={heroData.maxLabel}
                />

                <div className="ardena-hero-tiles">
                  {HERO_TILES.map((tile) => (
                    <div key={tile.label} className="ardena-tile p-3.5">
                      <p className="text-xs font-medium" style={{ color: "var(--muted)" }}>
                        {tile.label}
                      </p>
                      <p className="mt-1 text-[20px] font-semibold leading-tight sm:text-[22px]">
                        {tile.value}
                      </p>
                      <p className="mt-1 text-[11.5px]" style={{ color: "var(--muted)" }}>
                        {tile.note}
                      </p>
                    </div>
                  ))}
                </div>
              </section>

              {/* Card 2 + 3: Mid Pair Row */}
              <div className="ardena-pair ardena-order-pair">
                <section className="ardena-glass ardena-card flex flex-col justify-between space-y-3">
                  <div>
                    <h2 className="text-[15px] font-semibold">Thanh toán &amp; Đối trừ tháng</h2>
                    <p className="mt-0.5 text-[12.5px]" style={{ color: "var(--muted)" }}>
                      194 triệu tháng này · 135 triệu đã tất toán đối tác
                    </p>
                  </div>
                  <DualBarChart rows={MONTHLY_SETTLEMENTS} />
                </section>

                <section className="ardena-glass ardena-card space-y-3.5">
                  <div>
                    <h2 className="text-[15px] font-semibold">Phân bổ theo khu vực</h2>
                    <p className="mt-0.5 text-[12.5px]" style={{ color: "var(--muted)" }}>
                      6 khu công nghiệp trọng điểm miền Bắc
                    </p>
                  </div>

                  {/* Stacked proportion bar */}
                  <div className="flex h-2.5 w-full overflow-hidden rounded-full" style={{ background: "var(--tile-2)" }}>
                    {ZONE_ALLOCATION.map((z) => (
                      <div
                        key={z.id}
                        style={{ width: `${z.ratio * 100}%`, background: z.color }}
                        title={`${z.name}: ${z.share}`}
                      />
                    ))}
                  </div>

                  <div className="space-y-2">
                    {ZONE_ALLOCATION.map((zone) => (
                      <div key={zone.id} className="flex items-center justify-between gap-2 text-xs">
                        <span className="flex items-center gap-2 min-w-0 font-medium">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ background: zone.color }}
                          />
                          <span className="truncate">{zone.name}</span>
                        </span>
                        <span className="flex items-center gap-3 shrink-0">
                          <span style={{ color: "var(--muted)" }}>{zone.share}</span>
                          <span className="w-16 text-right font-semibold">{zone.amount}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              </div>

              {/* Card 4: Weekly Activity Card */}
              <section className="ardena-glass ardena-card ardena-order-weekly space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-[15px] font-semibold">Sản lượng chấm công theo tuần</h2>
                    <p className="mt-0.5 text-[12.5px]" style={{ color: "var(--muted)" }}>
                      Tuần cao điểm nổi màu hổ phách · {weeklyShiftsTotal}k lượt trong{" "}
                      {weeklyRange === "6w" ? "6 tuần" : "12 tuần"}
                    </p>
                  </div>
                  <SegmentedControl
                    ariaLabel="Chu kỳ biểu đồ chấm công theo tuần"
                    value={weeklyRange}
                    onChange={setWeeklyRange}
                    options={[
                      { value: "6w", label: "6 tuần" },
                      { value: "12w", label: "12 tuần" },
                    ]}
                  />
                </div>
                <WeeklyBarChart rows={weeklyData} />
              </section>
            </div>

            {/* Right Aside Column */}
            <aside className="ardena-side-col">
              {/* Card 5: Needs You Today */}
              <section className="ardena-glass ardena-card ardena-order-today space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[15px] font-semibold">Cần xử lý hôm nay</h2>
                  <span
                    className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                    style={{ background: "var(--accent-soft)", color: "var(--accent-text)" }}
                  >
                    {TODAY_TASKS_INITIAL.length - doneTaskIds.length} việc mở
                  </span>
                </div>

                <div className="ardena-tile space-y-2 p-3.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium" style={{ color: "var(--muted)" }}>
                      Công đã chốt tháng 11
                    </span>
                    <span className="font-semibold">2,25 / 2,64 tỷ</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full" style={{ background: "var(--tile-2)" }}>
                    <div
                      className="h-full rounded-full"
                      style={{ width: "85.2%", background: "var(--good)" }}
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  {TODAY_TASKS_INITIAL.map((task) => {
                    const done = doneTaskIds.includes(task.id);
                    return (
                      <div
                        key={task.id}
                        className="flex items-center justify-between gap-2.5 rounded-xl px-3 py-2.5"
                        style={{
                          background: "var(--tile)",
                          border: "1px solid var(--tile-rim)",
                          opacity: done ? 0.55 : 1,
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <p
                            className={`truncate text-xs font-semibold ${done ? "line-through" : ""}`}
                          >
                            {task.title}
                          </p>
                          <p className="truncate text-[11.5px]" style={{ color: "var(--muted)" }}>
                            {task.meta}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => toggleTask(task.id, task.title)}
                          className="shrink-0 cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors"
                          style={{
                            background: "var(--tile-2)",
                            color: done ? "var(--good)" : TONE_COLORS[task.tone],
                          }}
                        >
                          {done ? (
                            <span className="inline-flex items-center gap-1">
                              <Check className="h-3 w-3" aria-hidden />
                              Xong
                            </span>
                          ) : (
                            task.action
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Card 6: Key Projects */}
              <section className="ardena-glass ardena-card ardena-props-card ardena-order-props space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[15px] font-semibold">Dự án trọng điểm</h2>
                  <button
                    type="button"
                    onClick={() => setAddProjectOpen(true)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold"
                    style={{ background: "var(--tile)", border: "1px solid var(--tile-rim)", color: "var(--ink)" }}
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden />
                    Thêm
                  </button>
                </div>

                <div className="space-y-2">
                  {projects.map((project) => (
                    <button
                      key={project.id}
                      type="button"
                      onClick={() => setSelectedProject(project)}
                      className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-2xl p-2.5 text-left transition-colors hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      style={{ background: "var(--tile)", border: "1px solid var(--tile-rim)", color: "var(--ink)" }}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className="flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-xl text-sm font-bold"
                          style={{ background: `${project.tint}24`, color: project.tint }}
                        >
                          {project.code}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-[13.5px] font-semibold">{project.name}</p>
                          <p className="truncate text-xs" style={{ color: "var(--muted)" }}>
                            {project.zone} · {project.headcount} NLĐ
                          </p>
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <span
                          className="inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold"
                          style={{ background: "rgba(99,217,133,0.14)", color: "var(--good)" }}
                        >
                          {project.growth}
                        </span>
                        <p className="mt-1 text-xs font-semibold">{project.billingMonthly}</p>
                      </div>
                    </button>
                  ))}
                </div>
              </section>

              {/* Card 7: Coordinator */}
              <section
                id="ardena-coordinator-card"
                className="ardena-glass ardena-card ardena-order-advisor space-y-3.5"
              >
                <div className="flex items-center gap-3">
                  <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-bold"
                    style={{ background: "var(--accent-soft)", color: "var(--accent-text)" }}
                  >
                    {COORDINATOR_INFO.initials}
                    <span
                      className="ardena-live-dot absolute bottom-0 right-0 h-3 w-3 rounded-full border-2"
                      style={{ background: "var(--green)", borderColor: "var(--bg)" }}
                    />
                  </div>
                  <div className="min-w-0">
                    <h2 className="truncate text-[15px] font-semibold">{COORDINATOR_INFO.name}</h2>
                    <p className="text-xs" style={{ color: "var(--muted)" }}>
                      {COORDINATOR_INFO.rating}
                    </p>
                  </div>
                </div>

                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                  <div>
                    <dt style={{ color: "var(--muted)" }}>Điện thoại</dt>
                    <dd className="font-semibold">{COORDINATOR_INFO.phone}</dd>
                  </div>
                  <div>
                    <dt style={{ color: "var(--muted)" }}>Văn phòng</dt>
                    <dd className="font-semibold">{COORDINATOR_INFO.office}</dd>
                  </div>
                  <div>
                    <dt style={{ color: "var(--muted)" }}>Phụ trách</dt>
                    <dd className="font-semibold">{COORDINATOR_INFO.since}</dd>
                  </div>
                  <div>
                    <dt style={{ color: "var(--muted)" }}>Mục tiêu</dt>
                    <dd className="font-semibold" style={{ color: "var(--good)" }}>
                      {COORDINATOR_INFO.target}
                    </dd>
                  </div>
                </dl>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => pushToast(`Đã mở khung trao đổi nội bộ với ${COORDINATOR_INFO.name}.`)}
                    className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
                    style={{ background: "var(--tile)", border: "1px solid var(--tile-rim)", color: "var(--ink)" }}
                  >
                    <MessageSquare className="h-3.5 w-3.5" aria-hidden />
                    Nhắn tin
                  </button>
                  <button
                    type="button"
                    onClick={() => pushToast(`Đã ghi nhận lịch họp điều phối cùng ${COORDINATOR_INFO.name}.`)}
                    className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-white"
                    style={{ background: "var(--accent-fill)" }}
                  >
                    <Calendar className="h-3.5 w-3.5" aria-hidden />
                    Đặt lịch
                  </button>
                </div>
              </section>
            </aside>
          </div>
        </div>
      </main>

      {/* Mobile Floating 5-Tab Bottom Bar (<=760px) */}
      <nav
        aria-label="Điều hướng di động"
        className="ardena-glass fixed bottom-2.5 left-2.5 right-2.5 z-40 grid grid-cols-5 rounded-[26px] p-1.5 md:hidden"
        style={{ background: "var(--glass-strong)" }}
      >
        {(
          [
            { id: "desk" as const, label: "Tổng quan", icon: LayoutDashboard },
            { id: "projects" as const, label: "Dự án", icon: Building2 },
            { id: "zones" as const, label: "Đối tác", icon: Users },
            { id: "coordinator" as const, label: "Điều phối", icon: Compass },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeNav === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleNavSelect(tab.id)}
              className="flex cursor-pointer flex-col items-center justify-center gap-0.5 rounded-2xl py-1.5 text-[11px] font-semibold"
              style={{
                background: active ? "var(--accent-soft)" : "transparent",
                color: active ? "var(--accent-text)" : "var(--muted)",
              }}
            >
              <Icon className="h-4 w-4" aria-hidden />
              <span>{tab.label}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          className="flex cursor-pointer flex-col items-center justify-center gap-0.5 rounded-2xl py-1.5 text-[11px] font-semibold"
          style={{ color: "var(--muted)" }}
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden />
          <span>Thêm</span>
        </button>
      </nav>

      {/* Overlays */}
      <CommandPaletteDialog
        open={finderOpen}
        onClose={() => setFinderOpen(false)}
        projects={projects}
        onSelectProject={(project) => setSelectedProject(project)}
        onOpenAddProject={() => setAddProjectOpen(true)}
      />

      <ProjectDetailDrawer
        project={selectedProject}
        onClose={() => setSelectedProject(null)}
        onNotify={pushToast}
      />

      <AddProjectDrawer
        open={addProjectOpen}
        onClose={() => setAddProjectOpen(false)}
        onAdd={(created) => {
          projectSeqRef.current += 1;
          const next = { ...created, id: `prj-custom-${projectSeqRef.current}` };
          setProjects((cur) => [next, ...cur]);
          pushToast(`Đã thêm dự án mẫu "${next.name}".`);
        }}
      />

      <MobileMenuSheet
        open={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        activeNav={activeNav}
        onSelectNav={handleNavSelect}
        theme={theme}
        onToggleTheme={() => setTheme((cur) => (cur === "dark" ? "light" : "dark"))}
        onOpenAddProject={() => setAddProjectOpen(true)}
      />

      <ArdenaToastStack toasts={toasts} />
    </div>
  );
}

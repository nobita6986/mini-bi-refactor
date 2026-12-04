"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Building2, Check, Moon, Plus, Search, Sun, X } from "lucide-react";

import { NAV_ITEMS, ZONE_ALLOCATION, type ArdenaNavId, type ProjectSummary } from "./hrp-desk-data";

/**
 * Attaches native showModal()/close(), progressive closedby="any" + pointer light-dismiss fallback.
 */
function useNativeModalDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    // Set closedby="any" progressively via attribute so React/TS stays strictly typed without casts.
    dialog.setAttribute("closedby", "any");

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = "";
      onClose();
    };
    dialog.addEventListener("close", handleClose);

    // Fallback light dismiss when native <dialog closedby> is unsupported (Safari).
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          dialog.close();
        }
      };
      dialog.addEventListener("pointerdown", onDown);
      dialog.addEventListener("pointerup", onUp);
      return () => {
        dialog.removeEventListener("close", handleClose);
        dialog.removeEventListener("pointerdown", onDown);
        dialog.removeEventListener("pointerup", onUp);
      };
    }

    return () => {
      dialog.removeEventListener("close", handleClose);
    };
  }, [onClose]);

  return ref;
}

function ModalShell({
  open,
  onClose,
  title,
  variant = "modal",
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  variant?: "modal" | "drawer";
  children: ReactNode;
}) {
  const titleId = useId();
  const ref = useNativeModalDialog(open, onClose);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className={`ardena-dialog ${
        variant === "drawer" ? "ardena-drawer" : "ardena-modal-pop"
      }`}
    >
      <div
        className="ardena-glass flex h-full w-full flex-col overflow-hidden rounded-[24px]"
        style={{ background: "var(--glass-strong)" }}
      >
        <div
          className="flex items-center justify-between gap-3 px-5 py-4"
          style={{ borderBottom: "1px solid var(--line)" }}
        >
          <h2 id={titleId} className="text-[19px] font-bold tracking-tight">
            {title}
          </h2>
          <button
            type="button"
            onClick={() => ref.current?.close()}
            aria-label="Đóng cửa sổ"
            className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            style={{ background: "var(--tile)", border: "1px solid var(--tile-rim)", color: "var(--ink)" }}
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">{children}</div>
      </div>
    </dialog>
  );
}

export function CommandPaletteDialog({
  open,
  onClose,
  projects,
  onSelectProject,
  onOpenAddProject,
}: {
  open: boolean;
  onClose: () => void;
  projects: readonly ProjectSummary[];
  onSelectProject: (project: ProjectSummary) => void;
  onOpenAddProject: () => void;
}) {
  const [query, setQuery] = useState("");
  const norm = query.trim().toLowerCase();

  const matchedProjects = projects.filter(
    (p) =>
      !norm ||
      p.name.toLowerCase().includes(norm) ||
      p.zone.toLowerCase().includes(norm) ||
      p.code.toLowerCase().includes(norm),
  );
  const matchedZones = ZONE_ALLOCATION.filter(
    (z) => !norm || z.name.toLowerCase().includes(norm),
  );

  return (
    <ModalShell open={open} onClose={onClose} title="Tìm kiếm nhanh (⌘K)" variant="modal">
      <div className="space-y-4">
        <div
          className="flex items-center gap-2.5 rounded-2xl px-3.5 py-2.5"
          style={{ background: "var(--tile)", border: "1px solid var(--line-2)" }}
        >
          <Search className="h-4 w-4 shrink-0" style={{ color: "var(--muted)" }} aria-hidden />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Nhập tên dự án, KCN hoặc loại đối tác…"
            aria-label="Tìm kiếm dự án hoặc khu công nghiệp"
            className="w-full bg-transparent text-sm outline-none placeholder:text-[var(--muted)]"
            style={{ backgroundColor: "transparent", color: "var(--ink)" }}
          />
        </div>

        <div className="space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--muted)" }}>
            Dự án trọng điểm ({matchedProjects.length})
          </p>
          <div className="space-y-1.5">
            {matchedProjects.map((project) => (
              <button
                key={project.id}
                type="button"
                onClick={() => {
                  onClose();
                  onSelectProject(project);
                }}
                className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:opacity-95"
                style={{ background: "var(--tile)", border: "1px solid var(--tile-rim)", color: "var(--ink)" }}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold"
                    style={{ background: `${project.tint}24`, color: project.tint }}
                  >
                    {project.code}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold">{project.name}</p>
                    <p className="truncate text-xs" style={{ color: "var(--muted)" }}>
                      {project.zone} · {project.partnerType}
                    </p>
                  </div>
                </div>
                <span className="shrink-0 text-xs font-semibold" style={{ color: "var(--good)" }}>
                  {project.billingMonthly}
                </span>
              </button>
            ))}
          </div>
        </div>

        {matchedZones.length > 0 ? (
          <div className="space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--muted)" }}>
              Khu công nghiệp ({matchedZones.length})
            </p>
            <div className="grid grid-cols-2 gap-2">
              {matchedZones.map((zone) => (
                <div
                  key={zone.id}
                  className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs"
                  style={{ background: "var(--tile)", border: "1px solid var(--tile-rim)", color: "var(--ink)" }}
                >
                  <span className="flex min-w-0 items-center gap-2 font-medium">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: zone.color }} />
                    <span className="truncate">{zone.name}</span>
                  </span>
                  <span className="shrink-0" style={{ color: "var(--muted)" }}>{zone.share}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenAddProject();
          }}
          className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-95"
          style={{ background: "var(--accent-fill)" }}
        >
          <Plus className="h-4 w-4" aria-hidden />
          Tạo dự án mẫu mới
        </button>
      </div>
    </ModalShell>
  );
}

export function ProjectDetailDrawer({
  project,
  onClose,
  onNotify,
}: {
  project: ProjectSummary | null;
  onClose: () => void;
  onNotify: (message: string) => void;
}) {
  return (
    <ModalShell
      open={project !== null}
      onClose={onClose}
      title={project ? project.name : "Chi tiết dự án"}
      variant="drawer"
    >
      {project ? (
        <div className="space-y-4">
          <div
            className="flex items-center gap-3.5 rounded-2xl p-4"
            style={{ background: "var(--tile)", border: "1px solid var(--tile-rim)" }}
          >
            <div
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-base font-bold"
              style={{ background: `${project.tint}29`, color: project.tint }}
            >
              {project.code}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-base font-semibold">{project.zone}</p>
              <p className="text-xs" style={{ color: "var(--muted)" }}>
                Phân loại hợp đồng: {project.partnerType}
              </p>
            </div>
            <span
              className="rounded-full px-2.5 py-1 text-xs font-semibold"
              style={{ background: "rgba(99,217,133,0.14)", color: "var(--good)" }}
            >
              {project.growth}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="ardena-tile p-3.5">
              <p className="text-xs" style={{ color: "var(--muted)" }}>Quân số hiện tại</p>
              <p className="mt-1 text-2xl font-semibold">{project.headcount} NLĐ</p>
            </div>
            <div className="ardena-tile p-3.5">
              <p className="text-xs" style={{ color: "var(--muted)" }}>Quỹ công tháng</p>
              <p className="mt-1 text-2xl font-semibold">{project.billingMonthly}</p>
            </div>
            <div className="ardena-tile p-3.5">
              <p className="text-xs" style={{ color: "var(--muted)" }}>Tỷ lệ chuyên cần</p>
              <p className="mt-1 text-xl font-semibold">{project.attendanceRate}</p>
            </div>
            <div className="ardena-tile p-3.5">
              <p className="text-xs" style={{ color: "var(--muted)" }}>Trạng thái kỳ công</p>
              <p className="mt-1 text-xl font-semibold" style={{ color: "var(--good)" }}>Đang mở</p>
            </div>
          </div>

          <div className="ardena-tile space-y-2 p-4 text-xs">
            <p className="text-sm font-semibold">Thao tác nhanh trên cấu trúc preview</p>
            <p style={{ color: "var(--muted)" }}>
              Khung chi tiết dạng drawer trượt phải trên desktop và bottom sheet trên mobile (&lt;=760px), dùng phần tử &lt;dialog&gt; chuẩn trình duyệt.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => {
                onNotify(`Đã đánh dấu ưu tiên đối soát cho ${project.name}.`);
                onClose();
              }}
              className="cursor-pointer rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors"
              style={{ background: "var(--tile)", border: "1px solid var(--tile-rim)", color: "var(--ink)" }}
            >
              Đối soát kỳ này
            </button>
            <button
              type="button"
              onClick={() => {
                onNotify(`Đã xuất bảng kê mẫu cho ${project.name}.`);
                onClose();
              }}
              className="cursor-pointer rounded-xl px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-95"
              style={{ background: "var(--accent-fill)" }}
            >
              Xuất bảng kê
            </button>
          </div>
        </div>
      ) : null}
    </ModalShell>
  );
}

export function AddProjectDrawer({
  open,
  onClose,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (project: ProjectSummary) => void;
}) {
  const [name, setName] = useState("");
  const [zone, setZone] = useState("KCN Bắc Ninh");
  const [headcount, setHeadcount] = useState("60");
  const [billing, setBilling] = useState("280 tr / th");

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) return;
    const words = cleanName.split(/\s+/);
    const code =
      words.length >= 2
        ? `${words[0][0] ?? "H"}${words[1][0] ?? "R"}`.toUpperCase()
        : cleanName.slice(0, 2).toUpperCase();
    onAdd({
      id: "prj-custom",
      code,
      name: cleanName,
      zone,
      growth: "+12% ↗",
      headcount: Math.max(1, Number.parseInt(headcount, 10) || 50),
      billingMonthly: billing.trim() || "250 tr / th",
      attendanceRate: "95%",
      partnerType: "Thời vụ · VAT",
      tint: "#ff6a3d",
    });
    setName("");
    onClose();
  };

  return (
    <ModalShell open={open} onClose={onClose} title="Thêm dự án mẫu vào danh sách" variant="drawer">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <label className="block text-xs font-semibold" style={{ color: "var(--muted)" }}>
            Tên dự án *
          </label>
          <input
            type="text"
            required
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ví dụ: Xưởng lắp ráp Tiên Sơn"
            className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            style={{ background: "var(--tile)", border: "1px solid var(--line-2)", color: "var(--ink)" }}
          />
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-semibold" style={{ color: "var(--muted)" }}>
            Khu công nghiệp
          </label>
          <select
            value={zone}
            onChange={(e) => setZone(e.target.value)}
            className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            style={{ background: "var(--glass-strong)", border: "1px solid var(--line-2)", color: "var(--ink)" }}
          >
            {ZONE_ALLOCATION.map((z) => (
              <option key={z.id} value={z.name}>
                {z.name}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold" style={{ color: "var(--muted)" }}>
              Quân số dự kiến
            </label>
            <input
              type="number"
              min={1}
              max={5000}
              value={headcount}
              onChange={(e) => setHeadcount(e.target.value)}
              className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              style={{ background: "var(--tile)", border: "1px solid var(--line-2)", color: "var(--ink)" }}
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold" style={{ color: "var(--muted)" }}>
              Quỹ công dự kiến
            </label>
            <input
              type="text"
              value={billing}
              onChange={(e) => setBilling(e.target.value)}
              className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              style={{ background: "var(--tile)", border: "1px solid var(--line-2)", color: "var(--ink)" }}
            />
          </div>
        </div>

        <div className="flex gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 cursor-pointer rounded-xl px-4 py-2.5 text-sm font-semibold"
            style={{ background: "var(--tile)", border: "1px solid var(--tile-rim)", color: "var(--ink)" }}
          >
            Hủy
          </button>
          <button
            type="submit"
            className="flex-1 cursor-pointer rounded-xl px-4 py-2.5 text-sm font-semibold text-white"
            style={{ background: "var(--accent-fill)" }}
          >
            Thêm dự án
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

export function MobileMenuSheet({
  open,
  onClose,
  activeNav,
  onSelectNav,
  theme,
  onToggleTheme,
  onOpenAddProject,
}: {
  open: boolean;
  onClose: () => void;
  activeNav: ArdenaNavId;
  onSelectNav: (id: ArdenaNavId) => void;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onOpenAddProject: () => void;
}) {
  return (
    <ModalShell open={open} onClose={onClose} title="Danh mục điều hướng" variant="drawer">
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenAddProject();
            }}
            className="flex cursor-pointer items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-xs font-semibold text-white"
            style={{ background: "var(--accent-fill)" }}
          >
            <Building2 className="h-4 w-4" aria-hidden />
            Thêm dự án
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            className="flex cursor-pointer items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-xs font-semibold"
            style={{ background: "var(--tile)", border: "1px solid var(--tile-rim)", color: "var(--ink)" }}
          >
            {theme === "dark" ? <Sun className="h-4 w-4" aria-hidden /> : <Moon className="h-4 w-4" aria-hidden />}
            {theme === "dark" ? "Kính sáng" : "Kính tối"}
          </button>
        </div>

        <div className="space-y-1.5">
          {NAV_ITEMS.map((item) => {
            const active = item.id === activeNav;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelectNav(item.id);
                  onClose();
                }}
                className="flex w-full cursor-pointer items-center justify-between rounded-xl px-3.5 py-2.5 text-left text-sm font-semibold"
                style={{
                  background: active ? "var(--accent-soft)" : "var(--tile)",
                  border: "1px solid var(--tile-rim)",
                  color: active ? "var(--accent-text)" : "var(--ink)",
                }}
              >
                <span>{item.label}</span>
                {active ? <Check className="h-4 w-4" aria-hidden /> : null}
              </button>
            );
          })}
        </div>
      </div>
    </ModalShell>
  );
}

export function ArdenaToastStack({ toasts }: { toasts: readonly { id: number; text: string }[] }) {
  if (toasts.length === 0) return null;
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed bottom-20 right-5 z-50 flex flex-col gap-2 sm:bottom-6"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="ardena-glass rounded-2xl px-4 py-2.5 text-xs font-semibold shadow-lg"
          style={{ background: "var(--glass-strong)", color: "var(--ink)" }}
        >
          {toast.text}
        </div>
      ))}
    </div>
  );
}

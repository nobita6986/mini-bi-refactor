"use client";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { THEMES } from "@/lib/theme/theme-registry";
import { useTheme } from "@/lib/theme/theme-provider";
import {
  PublicWorkerMenu,
  type PublicWorkerMenuUser,
} from "@/components/worker-portal/public-worker-nav";

export function PortalHeader({
  workerLoginEnabled = false,
  attendanceEnabled = false,
  worker = null,
}: {
  workerLoginEnabled?: boolean;
  attendanceEnabled?: boolean;
  worker?: PublicWorkerMenuUser | null;
}) {
  const pathname = usePathname();
  const normalized = pathname?.replace(/\/+$/, "") || "/";
  if (
    normalized === "/" ||
    normalized === "/viec-lam" ||
    normalized === "/portal" ||
    normalized === "/portal/viec-lam"
  ) {
    return null;
  }

  return (
    <PortalHeaderInner
      workerLoginEnabled={workerLoginEnabled}
      attendanceEnabled={attendanceEnabled}
      worker={worker}
    />
  );
}

function PortalHeaderInner({
  workerLoginEnabled,
  attendanceEnabled,
  worker,
}: {
  workerLoginEnabled: boolean;
  attendanceEnabled: boolean;
  worker: PublicWorkerMenuUser | null;
}) {
  const { themeId, setTheme } = useTheme();
  return (
    <header className="jobs-header">
      <Link prefetch={false} className="jobs-brand" href="/">
        <Image
          unoptimized
          src="/brand/hrpartner-logo.png"
          alt=""
          width={52}
          height={36}
        />
        Việc làm miền Bắc
      </Link>
      <nav aria-label="Điều hướng">
        <a href="/viec-lam">Việc làm</a>
        <a href="/gioi-thieu">Giới thiệu</a>
        <a href="/lien-he">Liên hệ</a>
        <PublicWorkerMenu
          worker={worker}
          workerLoginEnabled={workerLoginEnabled}
          attendanceEnabled={attendanceEnabled}
        />
      </nav>
      <details className="jobs-skins">
        <summary aria-label="Chọn màu giao diện">
          <i style={{ background: "var(--hud-primary)" }} aria-hidden="true" />
        </summary>
        <div>
          {THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={themeId === t.id}
              onClick={(e) => {
                setTheme(t.id);
                e.currentTarget.closest("details")?.removeAttribute("open");
              }}
            >
              {[t.light.primary, t.light.secondary, t.light.accent].map(
                (c, i) => (
                  <i key={i} style={{ background: c }} aria-hidden="true" />
                ),
              )}
              {t.name} {themeId === t.id && <span aria-hidden="true">✓</span>}
            </button>
          ))}
        </div>
      </details>
    </header>
  );
}

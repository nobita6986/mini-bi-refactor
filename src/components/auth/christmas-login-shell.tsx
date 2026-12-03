import type { ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { JOB_PORTAL_NAME } from "@/lib/portal/brand";
import "./christmas-2006.css";

export function ChristmasLoginShell({
  portalKind,
  subtitle,
  backHref,
  backLabel = "Về trang chủ",
  children,
}: {
  portalKind: "bi" | "jobs";
  subtitle: string;
  backHref?: string;
  backLabel?: string;
  children: ReactNode;
}) {
  const isJobs = portalKind === "jobs";
  const brandName = isJobs ? JOB_PORTAL_NAME : "HRPartner";

  return (
    <main className="xmas-login-shell">
      <div className="xmas-snow-veil" aria-hidden="true" />
      <div className="xmas-layout">
        <aside className="xmas-banner" aria-label={brandName}>
          <div className="xmas-brand">
            <div className="xmas-brand-pill">
              <Image
                unoptimized
                src="/brand/hrpartner-logo.png"
                alt="HRPartner"
                width={2166}
                height={1706}
                className="xmas-brand-logo"
              />
              <div className="xmas-brand-text">
                <span className="xmas-brand-name">{brandName}</span>
                {!isJobs ? (
                  <span className="xmas-brand-tag">Hệ thống điều hành</span>
                ) : null}
              </div>
            </div>
          </div>

          <div className="xmas-window" aria-hidden="true">
            <div className="xmas-window-scene">
              <Image
                unoptimized
                src="/skins/christmas-2006/christmas-festive-garden-day-v1-2x.jpg"
                alt=""
                width={1536}
                height={1024}
              />
            </div>
            <Image
              unoptimized
              src="/skins/christmas-2006/window-frame-desktop.svg"
              alt=""
              width={680}
              height={600}
              className="xmas-window-frame xmas-window-frame--desktop"
            />
            <Image
              unoptimized
              src="/skins/christmas-2006/window-frame-mobile.svg"
              alt=""
              width={680}
              height={360}
              className="xmas-window-frame xmas-window-frame--mobile"
            />
          </div>

          <div className="xmas-banner-copy">
            <h2>
              Chào mừng
              <br />
              <em>bạn trở lại.</em>
            </h2>
            <p>{subtitle}</p>
          </div>

          <span className="xmas-wave-wing" aria-hidden="true">
            <svg viewBox="0 0 80 800" preserveAspectRatio="none">
              <path d="M0 0C0 160 72 302 72 466C72 615 18 735 18 800H0Z" />
            </svg>
          </span>
        </aside>

        <section className="xmas-auth-card" aria-labelledby="login-title">
          <div className="xmas-form-heading">
            <h1 id="login-title">Đăng nhập</h1>
            <p className="xmas-desktop-subtitle">Đăng nhập để tiếp tục.</p>
            <p className="xmas-mobile-subtitle">{subtitle}</p>
          </div>

          {children}

          {backHref ? (
            <div className="xmas-back-wrap">
              {backHref.startsWith("http") ? (
                <a href={backHref} className="xmas-back-link">
                  <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{backLabel}</span>
                </a>
              ) : (
                <Link href={backHref} className="xmas-back-link">
                  <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{backLabel}</span>
                </Link>
              )}
            </div>
          ) : null}
        </section>
      </div>

      <footer className="xmas-footer">
        <span>© 2026 HRPartner</span>
        <span>{isJobs ? JOB_PORTAL_NAME : "Hệ thống điều hành"}</span>
      </footer>
    </main>
  );
}

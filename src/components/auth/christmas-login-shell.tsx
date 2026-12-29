import type { ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { BiBrandLogo, BiBrandName } from "@/components/appearance/bi-brand-logo";
import { PortalBrandLogo } from "@/components/portal/portal-brand-logo";
import {
  DEFAULT_BI_BRAND_NAME,
  DEFAULT_BI_COMPANY_LEGAL_NAME,
  DEFAULT_BI_LOGO_SRC,
  formatHotlineHref,
} from "@/lib/appearance/contract";
import {
  DEFAULT_PORTAL_BRAND_NAME,
  DEFAULT_PORTAL_LOGO_SRC,
} from "@/lib/portal/portal-branding-contract";
import {
  PORTAL_DATA_DELETION_PATH,
  PORTAL_PRIVACY_PATH,
} from "@/lib/portal/legal-policy";
import "./christmas-2006.css";

export function ChristmasLoginShell({
  portalKind,
  subtitle,
  backHref,
  backLabel = "Về trang chủ",
  brandName,
  companyLegalName,
  supportHotline,
  logoSrc,
  fallbackLogoSrc = DEFAULT_BI_LOGO_SRC,
  children,
}: {
  portalKind: "bi" | "jobs";
  subtitle: string;
  backHref?: string;
  backLabel?: string;
  brandName?: string;
  companyLegalName?: string;
  supportHotline?: string;
  logoSrc?: string;
  fallbackLogoSrc?: string;
  children: ReactNode;
}) {
  const isJobs = portalKind === "jobs";
  const trimmedBrand = brandName?.trim() || "";
  const resolvedBrandName = isJobs
    ? trimmedBrand || DEFAULT_PORTAL_BRAND_NAME
    : trimmedBrand || DEFAULT_BI_BRAND_NAME;
  const resolvedLogoSrc = isJobs
    ? logoSrc?.trim() || DEFAULT_PORTAL_LOGO_SRC
    : logoSrc?.trim() || DEFAULT_BI_LOGO_SRC;
  const isDefaultBrand =
    !trimmedBrand ||
    trimmedBrand === DEFAULT_BI_BRAND_NAME ||
    trimmedBrand === DEFAULT_PORTAL_BRAND_NAME;
  const resolvedCompanyLegalName =
    companyLegalName?.trim() ||
    (!isDefaultBrand ? trimmedBrand : DEFAULT_BI_COMPANY_LEGAL_NAME);
  const resolvedHotline = supportHotline?.trim() || "";
  const hotlineHref = resolvedHotline ? formatHotlineHref(resolvedHotline) : "";
  const copyrightYear = new Date().getFullYear();

  return (
    <main className="xmas-login-shell">
      <div className="xmas-snow-veil" aria-hidden="true" />
      <div className="xmas-layout">
        <aside className="xmas-banner" aria-label={resolvedBrandName}>
          <div className="xmas-brand">
            <div className="xmas-brand-pill">
              {isJobs ? (
                <>
                  <PortalBrandLogo
                    src={resolvedLogoSrc}
                    fallbackSrc={fallbackLogoSrc}
                    alt={resolvedBrandName}
                    className="xmas-brand-logo"
                  />
                  <div className="xmas-brand-text">
                    <span className="xmas-brand-name">{resolvedBrandName}</span>
                  </div>
                </>
              ) : (
                <>
                  <BiBrandLogo
                    defaultName={resolvedBrandName}
                    defaultLogoSrc={resolvedLogoSrc}
                    fallbackLogoSrc={fallbackLogoSrc}
                    logoAlt={resolvedBrandName}
                    logoWidth={2166}
                    logoHeight={1706}
                    className="xmas-brand-logo"
                    allowPreview
                    showName={false}
                  />
                  <div className="xmas-brand-text">
                    <BiBrandName
                      defaultName={resolvedBrandName}
                      className="xmas-brand-name"
                      allowPreview
                    />
                    <span className="xmas-brand-tag">Hệ thống điều hành</span>
                  </div>
                </>
              )}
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
        <span>© {copyrightYear} {resolvedCompanyLegalName}</span>
        {hotlineHref ? (
          <a href={hotlineHref} className="underline-offset-2 hover:underline">
            Hotline: {resolvedHotline}
          </a>
        ) : null}
        {isJobs ? (
          <>
            <a
              href={PORTAL_PRIVACY_PATH}
              className="underline-offset-2 hover:underline"
            >
              Chính sách bảo mật
            </a>
            <a
              href={PORTAL_DATA_DELETION_PATH}
              className="underline-offset-2 hover:underline"
            >
              Xóa dữ liệu
            </a>
          </>
        ) : null}
        <span>{isJobs ? resolvedBrandName : "Hệ thống điều hành"}</span>
      </footer>
    </main>
  );
}

"use client";

import Link from "next/link";
import {
  Briefcase,
  Cpu,
  Package,
  PackageOpen,
  Phone,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useOptionalOrgBranding } from "@/lib/appearance/branding-context";
import {
  DEFAULT_BI_BRAND_NAME,
  DEFAULT_BI_SHORT_NAME,
  DEFAULT_BI_SUPPORT_HOTLINE,
  formatHotlineHref,
} from "@/lib/appearance/contract";
import {
  HRP_COMPANY_PROFILE,
  HRP_SERVICES,
  type HrpServiceId,
} from "@/lib/portal/company-profile";
import {
  PORTAL_DATA_DELETION_PATH,
  PORTAL_PRIVACY_PATH,
} from "@/lib/portal/legal-policy";
import {
  DEFAULT_PORTAL_BRAND_NAME,
  DEFAULT_PORTAL_SUPPORT_HOTLINE,
} from "@/lib/portal/portal-branding-contract";

const SERVICE_ICONS: Record<HrpServiceId, LucideIcon> = {
  staffing: Briefcase,
  electronics: Cpu,
  placement: Users,
  loading: PackageOpen,
  packaging: Package,
};

export type PortalDisplayHotline = {
  display: string;
  href: string;
};

export function usePortalDisplayBranding(): {
  isCustom: boolean;
  isHotlineHidden: boolean;
  isCustomHotline: boolean;
  brandName: string;
  portalName: string;
  legalName: string;
  shortName: string;
  hotlines: readonly PortalDisplayHotline[];
} {
  const branding = useOptionalOrgBranding();
  const rawBrand = branding?.brandName?.trim() ?? "";
  const isCustom = Boolean(
    rawBrand &&
      rawBrand !== DEFAULT_BI_BRAND_NAME &&
      rawBrand !== DEFAULT_PORTAL_BRAND_NAME,
  );
  const rawHotline = branding?.supportHotline?.trim() ?? "";
  const isHotlineHidden = branding !== null && rawHotline === "";
  const isCustomHotline =
    branding !== null &&
    rawHotline !== "" &&
    rawHotline !== DEFAULT_BI_SUPPORT_HOTLINE &&
    rawHotline !== DEFAULT_PORTAL_SUPPORT_HOTLINE;

  const hotlines: PortalDisplayHotline[] = isHotlineHidden
    ? []
    : isCustomHotline
      ? [{ display: rawHotline, href: formatHotlineHref(rawHotline) }]
      : HRP_COMPANY_PROFILE.hotlines.map((item) => ({
          display: item.display,
          href: `tel:${item.tel}`,
        }));

  return {
    isCustom,
    isHotlineHidden,
    isCustomHotline,
    brandName: isCustom ? rawBrand : HRP_COMPANY_PROFILE.brandName,
    portalName: isCustom ? rawBrand : DEFAULT_PORTAL_BRAND_NAME,
    legalName: isCustom
      ? branding?.companyLegalName?.trim() || rawBrand
      : HRP_COMPANY_PROFILE.legalName,
    shortName: isCustom
      ? rawBrand
      : branding?.shortName?.trim() || DEFAULT_BI_SHORT_NAME,
    hotlines,
  };
}

export function PortalBrandText({
  field,
  fallback,
  prefix = "",
  suffix = "",
}: {
  field: "brandName" | "portalName" | "legalName";
  fallback: string;
  prefix?: string;
  suffix?: string;
}) {
  const display = usePortalDisplayBranding();
  const value = display.isCustom ? display[field] : fallback;
  return (
    <>
      {prefix}
      {value}
      {suffix}
    </>
  );
}

export function PortalContactHotlines({ extraTel }: { extraTel: string | null }) {
  const display = usePortalDisplayBranding();
  const showExtraTel =
    !display.isCustom && !display.isHotlineHidden && !display.isCustomHotline && Boolean(extraTel);
  if (display.hotlines.length === 0 && !showExtraTel) return null;
  return (
    <div className="portal-contact-links">
      {display.hotlines.map((hotline) =>
        hotline.href ? (
          <a key={hotline.href} href={hotline.href}>
            {hotline.display}
          </a>
        ) : (
          <span key={hotline.display}>{hotline.display}</span>
        ),
      )}
      {showExtraTel && extraTel ? <a href={`tel:${extraTel}`}>{extraTel}</a> : null}
    </div>
  );
}

export function PortalContactHotlineRow({ extraTel }: { extraTel: string | null }) {
  const display = usePortalDisplayBranding();
  const showExtraTel =
    !display.isCustom && !display.isHotlineHidden && !display.isCustomHotline && Boolean(extraTel);
  if (display.hotlines.length === 0 && !showExtraTel) return null;
  return (
    <li className="portal-contact-row">
      <span className="portal-contact-icon" aria-hidden="true">
        <Phone size={16} />
      </span>
      <div>
        <strong>Hotline</strong>
        <PortalContactHotlines extraTel={extraTel} />
      </div>
    </li>
  );
}

export function HrpServicesSection() {
  return (
    <section className="portal-info-card" aria-labelledby="hrp-services-heading">
      <h2 id="hrp-services-heading">Danh mục dịch vụ</h2>
      <ul className="portal-services-grid">
        {HRP_SERVICES.map((service) => {
          const Icon = SERVICE_ICONS[service.id];
          return (
            <li key={service.id} className="portal-service-item">
              <span className="portal-service-icon" aria-hidden="true">
                <Icon size={18} />
              </span>
              <span>{service.label}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function PortalInfoFooter() {
  const year = new Date().getFullYear();
  const display = usePortalDisplayBranding();
  return (
    <footer className="portal-info-footer">
      <nav aria-label="Thông tin pháp lý" className="portal-footer-legal-links">
        <Link prefetch={false} href={PORTAL_PRIVACY_PATH}>
          Chính sách bảo mật
        </Link>
        <span aria-hidden="true">·</span>
        <Link prefetch={false} href={PORTAL_DATA_DELETION_PATH}>
          Xóa tài khoản &amp; dữ liệu
        </Link>
        <span aria-hidden="true">·</span>
        <Link prefetch={false} href="/lien-he">
          Liên hệ
        </Link>
      </nav>
      <p>
        &copy; {year} {display.brandName}. {HRP_COMPANY_PROFILE.tagline}
      </p>
    </footer>
  );
}

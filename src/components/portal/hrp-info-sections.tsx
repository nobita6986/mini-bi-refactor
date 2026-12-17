"use client";

import {
  Briefcase,
  Cpu,
  Package,
  PackageOpen,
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
  const customHotlineHref =
    rawHotline &&
    rawHotline !== DEFAULT_BI_SUPPORT_HOTLINE &&
    rawHotline !== DEFAULT_PORTAL_SUPPORT_HOTLINE
      ? formatHotlineHref(rawHotline)
      : "";

  const hotlines: PortalDisplayHotline[] = customHotlineHref
    ? [{ display: rawHotline, href: customHotlineHref }]
    : HRP_COMPANY_PROFILE.hotlines.map((item) => ({
        display: item.display,
        href: `tel:${item.tel}`,
      }));

  return {
    isCustom,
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
  return (
    <div className="portal-contact-links">
      {display.hotlines.map((hotline) => (
        <a key={hotline.href} href={hotline.href}>
          {hotline.display}
        </a>
      ))}
      {!display.isCustom && extraTel ? <a href={`tel:${extraTel}`}>{extraTel}</a> : null}
    </div>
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
      <p>
        &copy; {year} {display.brandName}. {HRP_COMPANY_PROFILE.tagline}
      </p>
    </footer>
  );
}

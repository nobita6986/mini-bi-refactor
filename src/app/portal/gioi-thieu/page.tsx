import type { Metadata } from "next";
import { AboutShowcase } from "@/components/portal/about-showcase";
import { HRP_COMPANY_PROFILE } from "@/lib/portal/company-profile";
import { DEFAULT_PORTAL_BRANDING } from "@/lib/portal/portal-branding-contract";
import { getPublicPortalBranding } from "@/lib/portal/server-portal-branding";

export async function generateMetadata(): Promise<Metadata> {
  const portalBranding = await getPublicPortalBranding().catch(
    () => DEFAULT_PORTAL_BRANDING,
  );
  const name = portalBranding.isDefault
    ? HRP_COMPANY_PROFILE.brandName
    : portalBranding.brandName;
  const portalName = portalBranding.brandName;
  return {
    title: `Giới thiệu — ${name}`,
    description: `${name} — cung ứng, tuyển dụng, đào tạo và quản lý nhân sự. ${portalName} — nền tảng kết nối tuyển dụng.`,
    alternates: { canonical: "/gioi-thieu" },
  };
}

export default function About() {
  return <AboutShowcase />;
}

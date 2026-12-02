import type { Metadata } from "next";
import Link from "next/link";
import {
  HrpServicesSection,
  PortalInfoFooter,
} from "@/components/portal/hrp-info-sections";
import { JOB_PORTAL_NAME } from "@/lib/portal/brand";
import { HRP_ABOUT_SECTIONS } from "@/lib/portal/company-profile";

export const metadata: Metadata = {
  title: "Giới thiệu — HRP Việt Nam",
  description:
    `Công ty TNHH HRP Việt Nam — cung ứng, tuyển dụng, đào tạo và quản lý nhân sự. ${JOB_PORTAL_NAME} — nền tảng kết nối tuyển dụng.`,
  alternates: { canonical: "/gioi-thieu" },
};

export default function About() {
  return (
    <main className="jobs-info portal-info-page">
      <section className="portal-info-hero">
        <p className="portal-info-eyebrow">Giới thiệu</p>
        <h1>HRP Việt Nam — Kết nối doanh nghiệp và người lao động</h1>
        <p className="portal-info-lead">
          Cung ứng, tuyển dụng, đào tạo và quản lý nhân sự cho doanh nghiệp tại
          khu vực phía Bắc.
        </p>
      </section>

      {HRP_ABOUT_SECTIONS.map((section) => (
        <section
          key={section.id}
          className="portal-info-card"
          aria-labelledby={`about-heading-${section.id}`}
        >
          <h2 id={`about-heading-${section.id}`}>{section.title}</h2>
          <div className="portal-info-paragraphs">
            {section.paragraphs.map((paragraph, index) => (
              <p key={index}>{paragraph}</p>
            ))}
          </div>
        </section>
      ))}

      <HrpServicesSection />

      <div className="portal-info-actions">
        <Link
          prefetch={false}
          href="/viec-lam"
          className="portal-info-btn-primary"
        >
          Xem việc đang tuyển
        </Link>
        <Link
          prefetch={false}
          href="/lien-he"
          className="portal-info-btn-secondary"
        >
          Liên hệ tuyển dụng
        </Link>
      </div>

      <PortalInfoFooter />
    </main>
  );
}

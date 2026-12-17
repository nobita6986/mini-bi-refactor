import type { Metadata } from "next";
import Link from "next/link";
import {
  FileText,
  Globe,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
} from "lucide-react";
import {
  HrpServicesSection,
  PortalBrandText,
  PortalContactHotlines,
  PortalInfoFooter,
} from "@/components/portal/hrp-info-sections";
import { HRP_COMPANY_PROFILE } from "@/lib/portal/company-profile";
import { getPortalContactSettings } from "@/lib/portal/contact-settings";
import { DEFAULT_PORTAL_BRANDING } from "@/lib/portal/portal-branding-contract";
import { getPublicPortalBranding } from "@/lib/portal/server-portal-branding";

export async function generateMetadata(): Promise<Metadata> {
  const portalBranding = await getPublicPortalBranding().catch(
    () => DEFAULT_PORTAL_BRANDING,
  );
  const name = portalBranding.isDefault
    ? HRP_COMPANY_PROFILE.brandName
    : portalBranding.brandName;
  return {
    title: `Liên hệ — ${name}`,
    description: `Thông tin liên hệ ${name} — địa chỉ, hotline tuyển dụng, email và bản đồ văn phòng.`,
    alternates: { canonical: "/lien-he" },
  };
}

export default function Contact() {
  const { tel, zalo: zaloLink } = getPortalContactSettings();
  const extraTel = !HRP_COMPANY_PROFILE.hotlines.some(
    (item) => item.tel === tel.replace(/^\+/, ""),
  )
    ? tel
    : null;

  return (
    <main className="jobs-info portal-info-page">
      <section className="portal-info-hero">
        <p className="portal-info-eyebrow">Liên hệ tuyển dụng</p>
        <h1>
          <PortalBrandText
            field="legalName"
            fallback={`Công ty TNHH ${HRP_COMPANY_PROFILE.brandName}`}
            prefix="Liên hệ "
          />
        </h1>
        <p className="portal-info-lead">
          Hỗ trợ người lao động tìm việc làm tại các khu công nghiệp phía Bắc và
          tư vấn giải pháp nhân sự cho doanh nghiệp.
        </p>
      </section>

      <div className="portal-contact-grid">
        <section
          className="portal-info-card"
          aria-labelledby="contact-company-heading"
        >
          <h2 id="contact-company-heading">
            <PortalBrandText field="legalName" fallback={HRP_COMPANY_PROFILE.legalName} />
          </h2>
          <p className="portal-contact-subtitle">
            {HRP_COMPANY_PROFILE.englishName}
          </p>

          <ul className="portal-contact-list">
            <li className="portal-contact-row">
              <span className="portal-contact-icon" aria-hidden="true">
                <MapPin size={16} />
              </span>
              <div>
                <strong>Địa chỉ</strong>
                <p>{HRP_COMPANY_PROFILE.address}</p>
              </div>
            </li>

            <li className="portal-contact-row">
              <span className="portal-contact-icon" aria-hidden="true">
                <FileText size={16} />
              </span>
              <div>
                <strong>Mã số thuế</strong>
                <p>MST: {HRP_COMPANY_PROFILE.taxCode}</p>
              </div>
            </li>

            <li className="portal-contact-row">
              <span className="portal-contact-icon" aria-hidden="true">
                <Phone size={16} />
              </span>
              <div>
                <strong>Hotline</strong>
                <PortalContactHotlines extraTel={extraTel} />
              </div>
            </li>

            {zaloLink && (
              <li className="portal-contact-row">
                <span className="portal-contact-icon" aria-hidden="true">
                  <MessageCircle size={16} />
                </span>
                <div>
                  <strong>Zalo tuyển dụng</strong>
                  <p>
                    <a
                      href={zaloLink}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Liên hệ qua Zalo
                    </a>
                  </p>
                </div>
              </li>
            )}

            <li className="portal-contact-row">
              <span className="portal-contact-icon" aria-hidden="true">
                <Mail size={16} />
              </span>
              <div>
                <strong>Email</strong>
                <p>
                  <a href={`mailto:${HRP_COMPANY_PROFILE.email}`}>
                    {HRP_COMPANY_PROFILE.email}
                  </a>
                </p>
              </div>
            </li>

            <li className="portal-contact-row">
              <span className="portal-contact-icon" aria-hidden="true">
                <Globe size={16} />
              </span>
              <div>
                <strong>Website</strong>
                <p>
                  <a
                    href={HRP_COMPANY_PROFILE.website}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {HRP_COMPANY_PROFILE.website}
                  </a>
                </p>
              </div>
            </li>
          </ul>
        </section>

        <section
          className="portal-info-card portal-map-card"
          aria-labelledby="contact-map-heading"
        >
          <h2 id="contact-map-heading">Bản đồ văn phòng</h2>
          <div className="portal-map-frame">
            <iframe
              title="Bản đồ văn phòng"
              loading="lazy"
              referrerPolicy="no-referrer-when-downgrade"
              src={HRP_COMPANY_PROFILE.mapEmbedUrl}
            />
          </div>
          <p className="portal-map-link-wrap">
            <a
              href={HRP_COMPANY_PROFILE.mapExternalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="portal-map-link"
            >
              Mở trên Google Maps ↗
            </a>
          </p>
        </section>
      </div>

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
          href="/gioi-thieu"
          className="portal-info-btn-secondary"
        >
          <PortalBrandText
            field="brandName"
            fallback={HRP_COMPANY_PROFILE.brandName}
            prefix="Giới thiệu về "
          />
        </Link>
      </div>

      <PortalInfoFooter />
    </main>
  );
}

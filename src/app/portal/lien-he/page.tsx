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
  PortalInfoFooter,
} from "@/components/portal/hrp-info-sections";
import { HRP_COMPANY_PROFILE } from "@/lib/portal/company-profile";

export const metadata: Metadata = {
  title: "Liên hệ — HRP Việt Nam",
  description:
    "Thông tin liên hệ Công ty TNHH HRP Việt Nam — địa chỉ, hotline tuyển dụng, email và bản đồ văn phòng tại Phú Thọ.",
};

export default function Contact() {
  const envPhone = process.env.PUBLIC_JOBS_APPROVED_HOTLINE;
  const envZalo = process.env.PUBLIC_JOBS_APPROVED_ZALO;

  const extraTel =
    envPhone &&
    /^\+?[0-9]{9,15}$/.test(envPhone) &&
    !HRP_COMPANY_PROFILE.hotlines.some(
      (item) => item.tel === envPhone.replace(/^\+/, ""),
    )
      ? envPhone
      : null;

  const zaloLink =
    envZalo && /^https:\/\/zalo\.me\/[0-9]{9,15}$/.test(envZalo)
      ? envZalo
      : null;

  return (
    <main className="jobs-info portal-info-page">
      <section className="portal-info-hero">
        <p className="portal-info-eyebrow">Liên hệ tuyển dụng</p>
        <h1>Liên hệ Công ty TNHH HRP Việt Nam</h1>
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
          <h2 id="contact-company-heading">{HRP_COMPANY_PROFILE.legalName}</h2>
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
                <div className="portal-contact-links">
                  {HRP_COMPANY_PROFILE.hotlines.map((hotline) => (
                    <a key={hotline.tel} href={`tel:${hotline.tel}`}>
                      {hotline.display}
                    </a>
                  ))}
                  {extraTel && <a href={`tel:${extraTel}`}>{extraTel}</a>}
                </div>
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
              title="HRP Việt Nam - Bản đồ"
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
          Giới thiệu về HRP Việt Nam
        </Link>
      </div>

      <PortalInfoFooter />
    </main>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, ShieldAlert, Trash2 } from "lucide-react";
import {
  PortalBrandText,
  PortalInfoFooter,
} from "@/components/portal/hrp-info-sections";
import { HRP_COMPANY_PROFILE } from "@/lib/portal/company-profile";
import {
  DATA_DELETION_PAGE_COPY,
  DATA_DELETION_REMOVED_ITEMS,
  DATA_DELETION_RETAINED_ITEMS,
  DATA_DELETION_STEPS,
  LEGAL_OPERATOR_ENTITIES,
  LEGAL_POLICY_LAST_UPDATED,
  LEGAL_PRIVACY_CONTACT,
  PORTAL_DATA_DELETION_PATH,
  PORTAL_PRIVACY_PATH,
} from "@/lib/portal/legal-policy";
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
    title: `Yêu cầu xóa tài khoản và dữ liệu — ${name}`,
    description: DATA_DELETION_PAGE_COPY.metaDescription,
    alternates: { canonical: PORTAL_DATA_DELETION_PATH },
  };
}

export default function DataDeletionPage() {
  return (
    <main className="jobs-info portal-info-page portal-legal-page">
      <section className="portal-info-hero">
        <p className="portal-info-eyebrow">
          <Trash2
            size={14}
            aria-hidden="true"
            style={{
              display: "inline",
              verticalAlign: "-2px",
              marginRight: "6px",
            }}
          />
          Quyền xóa dữ liệu cá nhân
        </p>
        <h1>
          Yêu cầu xóa tài khoản &amp; dữ liệu —{" "}
          <PortalBrandText
            field="brandName"
            fallback={HRP_COMPANY_PROFILE.brandName}
          />
        </h1>
        <p className="portal-info-lead">{DATA_DELETION_PAGE_COPY.heroLead}</p>
        <div className="portal-legal-meta">
          <span>
            <strong>Cập nhật lần cuối:</strong> {LEGAL_POLICY_LAST_UPDATED}
          </span>
          <Link
            prefetch={false}
            href={PORTAL_PRIVACY_PATH}
            className="portal-legal-quick-link"
          >
            ← Quay lại Chính sách bảo mật
          </Link>
        </div>
      </section>

      <section className="portal-info-card">
        <h2>1. Phạm vi áp dụng</h2>
        <ul className="portal-legal-list">
          {DATA_DELETION_PAGE_COPY.scopeItems.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>

      <section className="portal-info-card">
        <h2>2. Quy trình 3 bước gửi yêu cầu xóa dữ liệu</h2>
        <ol className="portal-legal-steps">
          {DATA_DELETION_STEPS.map((item) => (
            <li key={item.step}>
              <strong>{item.step}</strong>
              <p>{item.detail}</p>
            </li>
          ))}
        </ol>

        <div
          className="portal-legal-callout portal-legal-callout-warn"
          role="note"
        >
          <AlertTriangle
            size={16}
            aria-hidden="true"
            style={{ flexShrink: 0, marginTop: "2px" }}
          />
          <div>
            <strong>Lưu ý bảo mật quan trọng:</strong> Tuyệt đối{" "}
            <strong>không gửi mật khẩu, mã OTP hoặc số CCCD đầy đủ</strong>{" "}
            trong nội dung email yêu cầu xóa dữ liệu. Bộ phận bảo vệ dữ liệu sẽ
            chủ động xác minh chủ thể qua số điện thoại/kênh đã đăng ký.
          </div>
        </div>
      </section>

      <section className="portal-info-card">
        <h2>3. Thời gian xử lý &amp; Phạm vi dữ liệu</h2>
        <p className="portal-legal-intro">
          Yêu cầu xóa dữ liệu hợp lệ sẽ được xử lý trong vòng{" "}
          <strong>7–15 ngày làm việc</strong> kể từ khi hoàn tất xác minh chính
          chủ (trường hợp pháp luật hiện hành quy định thời hạn ngắn hơn, chúng
          tôi áp dụng theo thời hạn ngắn hơn).
        </p>

        <div className="portal-legal-compare-grid">
          <div className="portal-legal-compare-box">
            <h3>
              <CheckCircle2 size={16} aria-hidden="true" />
              Dữ liệu được xóa / ẩn danh
            </h3>
            <ul className="portal-legal-list">
              {DATA_DELETION_REMOVED_ITEMS.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>

          <div className="portal-legal-compare-box">
            <h3>
              <ShieldAlert size={16} aria-hidden="true" />
              Dữ liệu phải lưu giữ theo quy định pháp luật
            </h3>
            <ul className="portal-legal-list">
              {DATA_DELETION_RETAINED_ITEMS.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="portal-info-card">
        <h2>4. Đơn vị tiếp nhận yêu cầu</h2>
        <div className="portal-legal-entity-grid">
          {LEGAL_OPERATOR_ENTITIES.map((entity) => (
            <div key={entity.id} className="portal-legal-entity-box">
              <h3>{entity.legalName}</h3>
              <p className="portal-legal-entity-en">{entity.englishName}</p>
              <dl className="portal-legal-dl">
                <div>
                  <dt>MST</dt>
                  <dd>{entity.taxCode}</dd>
                </div>
                <div>
                  <dt>Địa chỉ</dt>
                  <dd>{entity.address}</dd>
                </div>
                <div>
                  <dt>Email tiếp nhận</dt>
                  <dd>
                    <a href={`mailto:${entity.email}`}>{entity.email}</a>
                  </dd>
                </div>
                {entity.hotlines && entity.hotlines.length > 0 && (
                  <div>
                    <dt>Hotline</dt>
                    <dd>
                      {entity.hotlines.map((item, idx) => (
                        <span key={item.tel}>
                          {idx > 0 ? " · " : ""}
                          <a href={`tel:${item.tel}`}>{item.display}</a>
                        </span>
                      ))}
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          ))}
        </div>
      </section>

      <section className="portal-info-card" lang="en">
        <h2>{DATA_DELETION_PAGE_COPY.englishHeading}</h2>
        <div className="portal-info-paragraphs">
          <p>{DATA_DELETION_PAGE_COPY.englishIntro}</p>
        </div>
        <ol className="portal-legal-sublist">
          {DATA_DELETION_PAGE_COPY.englishSteps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <p className="portal-legal-note">
          Canonical URL:{" "}
          <code>
            {LEGAL_PRIVACY_CONTACT.canonicalOrigin}
            {PORTAL_DATA_DELETION_PATH}
          </code>{" "}
          · Privacy Policy:{" "}
          <Link prefetch={false} href={PORTAL_PRIVACY_PATH}>
            {LEGAL_PRIVACY_CONTACT.canonicalOrigin}
            {PORTAL_PRIVACY_PATH}
          </Link>
        </p>
      </section>

      <div className="portal-info-actions">
        <Link
          prefetch={false}
          href={PORTAL_PRIVACY_PATH}
          className="portal-info-btn-primary"
        >
          Xem Chính sách bảo mật
        </Link>
        <Link
          prefetch={false}
          href="/viec-lam"
          className="portal-info-btn-secondary"
        >
          Quay lại danh sách việc làm
        </Link>
      </div>

      <PortalInfoFooter />
    </main>
  );
}

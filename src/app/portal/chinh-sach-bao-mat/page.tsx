import type { Metadata } from "next";
import Link from "next/link";
import { ShieldCheck, Trash2 } from "lucide-react";
import {
  PortalBrandText,
  PortalInfoFooter,
} from "@/components/portal/hrp-info-sections";
import { HRP_COMPANY_PROFILE } from "@/lib/portal/company-profile";
import {
  LEGAL_OPERATOR_ENTITIES,
  LEGAL_POLICY_EFFECTIVE_DATE,
  LEGAL_POLICY_LAST_UPDATED,
  LEGAL_PRIVACY_CONTACT,
  PORTAL_DATA_DELETION_ALIAS_PATH,
  PORTAL_DATA_DELETION_PATH,
  PORTAL_PRIVACY_PATH,
  PRIVACY_BASIC_DATA_ITEMS,
  PRIVACY_PAGE_COPY,
  PRIVACY_POLICY_TOC,
  PRIVACY_PROCESSING_PURPOSES,
  PRIVACY_RETENTION_ITEMS,
  PRIVACY_SENSITIVE_DATA_ITEMS,
  PRIVACY_SHARING_RECIPIENTS,
  PRIVACY_SUBJECT_RIGHTS,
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
    title: `Chính sách bảo mật — ${name}`,
    description: PRIVACY_PAGE_COPY.metaDescription,
    alternates: { canonical: PORTAL_PRIVACY_PATH },
  };
}

export default function PrivacyPolicyPage() {
  return (
    <main className="jobs-info portal-info-page portal-legal-page">
      <section className="portal-info-hero">
        <p className="portal-info-eyebrow">
          <ShieldCheck
            size={14}
            aria-hidden="true"
            style={{
              display: "inline",
              verticalAlign: "-2px",
              marginRight: "6px",
            }}
          />
          Bảo vệ dữ liệu cá nhân
        </p>
        <h1>
          Chính sách bảo mật —{" "}
          <PortalBrandText
            field="brandName"
            fallback={HRP_COMPANY_PROFILE.brandName}
          />
        </h1>
        <p className="portal-info-lead">{PRIVACY_PAGE_COPY.heroLead}</p>

        <div className="portal-legal-meta">
          <span>
            <strong>Hiệu lực từ:</strong> {LEGAL_POLICY_EFFECTIVE_DATE}
          </span>
          <span>
            <strong>Cập nhật lần cuối:</strong> {LEGAL_POLICY_LAST_UPDATED}
          </span>
          <Link
            prefetch={false}
            href={PORTAL_DATA_DELETION_PATH}
            className="portal-legal-quick-link"
          >
            <Trash2 size={14} aria-hidden="true" />
            Hướng dẫn xóa tài khoản &amp; dữ liệu
          </Link>
        </div>
      </section>

      <nav
        className="portal-info-card portal-legal-toc"
        aria-label="Mục lục chính sách bảo mật"
      >
        <p className="portal-legal-toc-title">Mục lục nhanh</p>
        <ul>
          {PRIVACY_POLICY_TOC.map((item) => (
            <li key={item.id}>
              <a href={`#${item.id}`}>{item.label}</a>
            </li>
          ))}
        </ul>
      </nav>

      <section id="pham-vi" className="portal-info-card">
        <h2>1. Phạm vi áp dụng</h2>
        <div className="portal-info-paragraphs">
          <p>{PRIVACY_PAGE_COPY.scopeIntro}</p>
        </div>
        <ul className="portal-legal-list">
          {PRIVACY_PAGE_COPY.scopeItems.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <p className="portal-legal-note">{PRIVACY_PAGE_COPY.nonEcommerceNote}</p>
      </section>

      <section id="ben-van-hanh" className="portal-info-card">
        <h2>2. Đơn vị kiểm soát &amp; xử lý dữ liệu và đầu mối bảo vệ dữ liệu</h2>
        <p className="portal-legal-intro">{PRIVACY_PAGE_COPY.operatorsIntro}</p>
        <div className="portal-legal-entity-grid">
          {LEGAL_OPERATOR_ENTITIES.map((entity) => (
            <div key={entity.id} className="portal-legal-entity-box">
              <h3>{entity.legalName}</h3>
              <p className="portal-legal-entity-en">{entity.englishName}</p>
              <dl className="portal-legal-dl">
                <div>
                  <dt>Mã số doanh nghiệp / MST</dt>
                  <dd>{entity.taxCode}</dd>
                </div>
                <div>
                  <dt>Địa chỉ</dt>
                  <dd>{entity.address}</dd>
                </div>
                <div>
                  <dt>Email</dt>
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
                {entity.website && (
                  <div>
                    <dt>Website</dt>
                    <dd>
                      <a href={entity.website}>{entity.website}</a>
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          ))}
        </div>
        <div className="portal-legal-callout">
          <strong>Đầu mối tiếp nhận yêu cầu về bảo vệ dữ liệu cá nhân:</strong>{" "}
          Email{" "}
          {LEGAL_PRIVACY_CONTACT.emails.map((email, idx) => (
            <span key={email}>
              {idx > 0 ? " hoặc " : ""}
              <a href={`mailto:${email}`}>{email}</a>
            </span>
          ))}{" "}
          · Hotline <a href="tel:0964984866">0964 984 866</a>.
        </div>
      </section>

      <section id="du-lieu-thu-thap" className="portal-info-card">
        <h2>3. Phân loại dữ liệu thu thập &amp; Mục đích xử lý</h2>
        <p className="portal-legal-intro">
          Chúng tôi chỉ thu thập dữ liệu cần thiết tương ứng với từng nhu cầu sử
          dụng, phân tách rõ 02 nhóm theo quy định pháp luật:
        </p>

        <h3 className="portal-legal-subheading">
          <span className="portal-legal-badge">Nhóm A</span> Dữ liệu cá nhân cơ
          bản
        </h3>
        <ul className="portal-legal-list">
          {PRIVACY_BASIC_DATA_ITEMS.map((item) => (
            <li key={item.title}>
              <strong>{item.title}:</strong> {item.detail}
            </li>
          ))}
        </ul>

        <h3 className="portal-legal-subheading">
          <span className="portal-legal-badge portal-legal-badge-warn">
            Nhóm B
          </span>{" "}
          Dữ liệu cá nhân nhạy cảm (chỉ thu thập khi phát sinh nghiệp vụ tương
          ứng)
        </h3>
        <ul className="portal-legal-list">
          {PRIVACY_SENSITIVE_DATA_ITEMS.map((item) => (
            <li key={item.title}>
              <strong>{item.title}:</strong> {item.detail}
            </li>
          ))}
        </ul>

        <h3 className="portal-legal-subheading">Mục đích xử lý dữ liệu</h3>
        <ul className="portal-legal-list">
          {PRIVACY_PROCESSING_PURPOSES.map((purpose) => (
            <li key={purpose}>{purpose}</li>
          ))}
        </ul>
      </section>

      <section id="bao-mat-chia-se" className="portal-info-card">
        <h2>4. Cách thức xử lý, bảo mật &amp; chia sẻ dữ liệu</h2>
        <ul className="portal-legal-list">
          <li>
            <strong>Bảo vệ kỹ thuật:</strong> Toàn bộ kết nối được mã hóa qua
            HTTPS/TLS; hệ thống áp dụng phân quyền truy cập tối thiểu theo vai
            trò công việc và che (mask) thông tin nhạy cảm trên giao diện khi
            ngoài phạm vi quản lý.
          </li>
          <li>
            <strong>Cam kết không bán dữ liệu:</strong> Chúng tôi{" "}
            <strong>không bán dữ liệu cá nhân</strong> và{" "}
            <strong>không chia sẻ cho bên thứ ba vì mục đích quảng cáo</strong>.
          </li>
          <li>
            <strong>
              Phạm vi các bên có thể tiếp nhận dữ liệu khi cần thiết:
            </strong>
            <ol className="portal-legal-sublist">
              {PRIVACY_SHARING_RECIPIENTS.map((recipient) => (
                <li key={recipient}>{recipient}</li>
              ))}
            </ol>
          </li>
          <li>
            <strong>Xử lý sự cố dữ liệu:</strong> Trường hợp phát sinh sự cố vi
            phạm bảo vệ dữ liệu cá nhân, chúng tôi thực hiện biện pháp khắc phục
            khẩn cấp và thông báo tới cơ quan có thẩm quyền cùng chủ thể dữ liệu
            theo đúng thời hạn của pháp luật hiện hành.
          </li>
        </ul>
      </section>

      <section id="thoi-gian-luu-tru" className="portal-info-card">
        <h2>5. Thời gian lưu trữ dữ liệu</h2>
        <ul className="portal-legal-list">
          {PRIVACY_RETENTION_ITEMS.map((item) => (
            <li key={item.label}>
              <strong>{item.label}:</strong> {item.period}
            </li>
          ))}
        </ul>
      </section>

      <section id="quyen-chu-the" className="portal-info-card">
        <h2>6. Quyền của chủ thể dữ liệu &amp; Cách thực hiện</h2>
        <p className="portal-legal-intro">
          Theo Luật Bảo vệ dữ liệu cá nhân 91/2025/QH15, bạn có đầy đủ các quyền
          sau đối với dữ liệu cá nhân của mình:
        </p>
        <ul className="portal-legal-list">
          {PRIVACY_SUBJECT_RIGHTS.map((right) => (
            <li key={right}>{right}</li>
          ))}
        </ul>
        <div className="portal-legal-callout">
          <strong>Thời hạn tiếp nhận &amp; xử lý yêu cầu:</strong> Yêu cầu truy
          cập, chỉnh sửa, rút lại sự đồng ý hoặc xóa dữ liệu được tiếp nhận qua{" "}
          {LEGAL_PRIVACY_CONTACT.emails.map((email, idx) => (
            <span key={email}>
              {idx > 0 ? " / " : ""}
              <a href={`mailto:${email}`}>{email}</a>
            </span>
          ))}{" "}
          và xử lý trong <strong>7–15 ngày làm việc</strong> sau khi xác minh
          chính chủ (hoặc áp dụng thời hạn ngắn hơn nếu pháp luật hiện hành quy
          định mốc ngắn hơn).
        </div>
        <div className="portal-info-actions" style={{ marginTop: "1rem" }}>
          <Link
            prefetch={false}
            href={PORTAL_DATA_DELETION_PATH}
            className="portal-info-btn-primary"
          >
            Xem hướng dẫn xóa tài khoản &amp; dữ liệu
          </Link>
          <Link
            prefetch={false}
            href="/lien-he"
            className="portal-info-btn-secondary"
          >
            Liên hệ trực tiếp
          </Link>
        </div>
      </section>

      <section id="cap-nhat" className="portal-info-card">
        <h2>7. Cập nhật chính sách</h2>
        <p className="portal-legal-intro">
          Chính sách này có thể được điều chỉnh khi quy định pháp luật hoặc tính
          năng nền tảng thay đổi. Mọi phiên bản cập nhật sẽ được công bố công
          khai tại{" "}
          <strong>
            {LEGAL_PRIVACY_CONTACT.canonicalOrigin}
            {PORTAL_PRIVACY_PATH}
          </strong>{" "}
          kèm ngày cập nhật mới nhất ở đầu trang.
        </p>
      </section>

      <section id="english-summary" className="portal-info-card" lang="en">
        <h2>{PRIVACY_PAGE_COPY.englishHeading}</h2>
        <div className="portal-info-paragraphs">
          {PRIVACY_PAGE_COPY.englishParagraphs.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
          <p>{PRIVACY_PAGE_COPY.englishDeletionNote}</p>
          <p className="portal-legal-note">
            Data Deletion URL:{" "}
            <Link prefetch={false} href={PORTAL_DATA_DELETION_PATH}>
              {LEGAL_PRIVACY_CONTACT.canonicalOrigin}
              {PORTAL_DATA_DELETION_PATH}
            </Link>{" "}
            (alias:{" "}
            <code>
              {LEGAL_PRIVACY_CONTACT.canonicalOrigin}
              {PORTAL_DATA_DELETION_ALIAS_PATH}
            </code>
            )
          </p>
        </div>
      </section>

      <PortalInfoFooter />
    </main>
  );
}

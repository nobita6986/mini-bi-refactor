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
  LEGAL_POLICY_LAW_REFERENCE,
  LEGAL_PRIVACY_CONTACT,
  PORTAL_DATA_DELETION_ALIAS_PATH,
  PORTAL_DATA_DELETION_PATH,
  PORTAL_PRIVACY_PATH,
  PRIVACY_BASIC_DATA_ITEMS,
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
    description: `Chính sách bảo vệ dữ liệu cá nhân áp dụng cho Cổng việc làm hrpartner.vn, ứng dụng Việc làm HRPartner (vn.com.vieclammienbac.app) và kênh tư vấn HRP BI CRM Bot (Facebook/Zalo) theo ${LEGAL_POLICY_LAW_REFERENCE}.`,
    alternates: { canonical: PORTAL_PRIVACY_PATH },
  };
}

export default function PrivacyPolicyPage() {
  return (
    <main className="jobs-info portal-info-page portal-legal-page">
      <section className="portal-info-hero">
        <p className="portal-info-eyebrow">
          <ShieldCheck size={14} aria-hidden="true" style={{ display: "inline", verticalAlign: "-2px", marginRight: "6px" }} />
          Bảo vệ dữ liệu cá nhân
        </p>
        <h1>
          Chính sách bảo mật —{" "}
          <PortalBrandText
            field="brandName"
            fallback={HRP_COMPANY_PROFILE.brandName}
          />
        </h1>
        <p className="portal-info-lead">
          Công bố minh bạch về việc thu thập, xử lý, lưu trữ và bảo vệ dữ liệu
          cá nhân trên Cổng việc làm <strong>hrpartner.vn</strong>, ứng dụng{" "}
          <strong>Việc làm HRPartner</strong> (<code>vn.com.vieclammienbac.app</code>),
          hệ thống <strong>HRP BI</strong> và các kênh tư vấn tuyển dụng chính thức
          (<strong>HRP BI CRM Bot</strong> trên Facebook &amp; Zalo OA) theo{" "}
          <strong>{LEGAL_POLICY_LAW_REFERENCE}</strong>.
        </p>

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

      <nav className="portal-info-card portal-legal-toc" aria-label="Mục lục chính sách bảo mật">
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
          <p>
            Chính sách bảo mật này áp dụng cho toàn bộ người tìm việc, ứng viên,
            người lao động, cộng tác viên tuyển dụng và đối tác nhân sự khi truy
            cập hoặc sử dụng các nền tảng thuộc hệ sinh thái tuyển dụng của
            HRPartner:
          </p>
        </div>
        <ul className="portal-legal-list">
          <li>
            Cổng thông tin việc làm trực tuyến{" "}
            <strong>https://hrpartner.vn/</strong> (xem tin tuyển dụng, gửi đơn
            ứng tuyển nhanh, đăng nhập Cổng NLĐ và Cổng Đối tác).
          </li>
          <li>
            Ứng dụng di động Android / iOS{" "}
            <strong>Việc làm HRPartner</strong> (mã gói{" "}
            <code>vn.com.vieclammienbac.app</code>).
          </li>
          <li>
            Hệ thống quản trị nhân sự nội bộ <strong>HRP BI</strong> phục vụ quản
            lý hồ sơ lao động, chấm công, bảng công/lương và hỗ trợ người lao động.
          </li>
          <li>
            Các kênh tư vấn tuyển dụng chính thức trên{" "}
            <strong>Facebook (Messenger, bình luận, Lead Ads — HRP BI CRM Bot)</strong>{" "}
            và <strong>Zalo OA</strong>.
          </li>
        </ul>
        <p className="portal-legal-note">
          Cổng <strong>hrpartner.vn</strong> là nền tảng thông tin việc làm và kết
          nối tuyển dụng nhân sự miễn phí cho người lao động, không thực hiện hoạt
          động mua bán hàng hóa trực tuyến.
        </p>
      </section>

      <section id="ben-van-hanh" className="portal-info-card">
        <h2>2. Đơn vị kiểm soát &amp; xử lý dữ liệu và đầu mối bảo vệ dữ liệu</h2>
        <p className="portal-legal-intro">
          Hệ sinh thái tuyển dụng HRPartner được đồng vận hành bởi 02 pháp nhân tại
          Việt Nam dưới đây:
        </p>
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
          · Hotline{" "}
          <a href="tel:0964984866">0964 984 866</a>.
        </div>
      </section>

      <section id="du-lieu-thu-thap" className="portal-info-card">
        <h2>3. Phân loại dữ liệu thu thập &amp; Mục đích xử lý</h2>
        <p className="portal-legal-intro">
          Chúng tôi chỉ thu thập dữ liệu cần thiết tương ứng với từng nhu cầu sử
          dụng, phân tách rõ 02 nhóm theo quy định pháp luật:
        </p>

        <h3 className="portal-legal-subheading">
          <span className="portal-legal-badge">Nhóm A</span> Dữ liệu cá nhân cơ bản
        </h3>
        <ul className="portal-legal-list">
          {PRIVACY_BASIC_DATA_ITEMS.map((item) => (
            <li key={item.title}>
              <strong>{item.title}:</strong> {item.detail}
            </li>
          ))}
        </ul>

        <h3 className="portal-legal-subheading">
          <span className="portal-legal-badge portal-legal-badge-warn">Nhóm B</span>{" "}
          Dữ liệu cá nhân nhạy cảm (chỉ thu thập khi phát sinh nghiệp vụ tương ứng)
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
            trò công việc và che (mask) thông tin nhạy cảm trên giao diện khi ngoài
            phạm vi quản lý.
          </li>
          <li>
            <strong>Cam kết không bán dữ liệu:</strong> Chúng tôi{" "}
            <strong>không bán dữ liệu cá nhân</strong> và{" "}
            <strong>không chia sẻ cho bên thứ ba vì mục đích quảng cáo</strong>.
          </li>
          <li>
            <strong>Phạm vi các bên có thể tiếp nhận dữ liệu khi cần thiết:</strong>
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
          <a href="mailto:hr.partnervn@gmail.com">hr.partnervn@gmail.com</a> /{" "}
          <a href={`mailto:${HRP_COMPANY_PROFILE.email}`}>
            {HRP_COMPANY_PROFILE.email}
          </a>{" "}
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
          năng nền tảng thay đổi. Mọi phiên bản cập nhật sẽ được công bố công khai
          tại{" "}
          <strong>
            {LEGAL_PRIVACY_CONTACT.canonicalOrigin}
            {PORTAL_PRIVACY_PATH}
          </strong>{" "}
          kèm ngày cập nhật mới nhất ở đầu trang.
        </p>
      </section>

      <section
        id="english-summary"
        className="portal-info-card"
        lang="en"
      >
        <h2>8. Privacy Policy Summary (English — Meta / Facebook &amp; App Stores)</h2>
        <div className="portal-info-paragraphs">
          <p>
            <strong>Scope &amp; Operators:</strong> This Privacy Policy governs
            personal data processed across the <strong>hrpartner.vn</strong> job
            portal, the <strong>Việc làm HRPartner</strong> mobile application (
            <code>vn.com.vieclammienbac.app</code>), the internal{" "}
            <strong>HRP BI</strong> workforce system, and official recruitment
            messaging channels including <strong>HRP BI CRM Bot</strong> on
            Facebook (Messenger, page comments, Lead Ads) and Zalo OA. The service
            is jointly operated by{" "}
            <strong>HR PARTNER VIETNAM COMPANY LIMITED</strong> (Tax ID:{" "}
            <code>0901113506</code>) and{" "}
            <strong>HRP VIET NAM COMPANY LIMITED</strong> (Tax ID:{" "}
            <code>2500754513</code>) in compliance with Vietnam&apos;s Personal
            Data Protection Law No. 91/2025/QH15 and Decree 356/2025/ND-CP.
          </p>
          <p>
            <strong>Data Collected &amp; Use:</strong> We collect only data
            necessary for recruitment counseling, job placement, attendance
            verification, and payroll administration: basic contact details (full
            name, phone number, Messenger PSID / Zalo User ID, job inquiry
            details) and, only when required for employment onboarding or
            attendance, sensitive data (national ID, payroll bank details,
            foreground-only location during clock-in, and clock-in camera photos
            retained for up to 60 days for worker lookup). We{" "}
            <strong>never sell personal data</strong> and do not share data with
            third parties for advertising.
          </p>
          <p>
            <strong>User Data Deletion &amp; Contact:</strong> Users may request
            access, correction, consent withdrawal, or deletion of their account
            and personal data at any time by following{" "}
            <Link prefetch={false} href={PORTAL_DATA_DELETION_PATH}>
              {LEGAL_PRIVACY_CONTACT.canonicalOrigin}
              {PORTAL_DATA_DELETION_PATH}
            </Link>{" "}
            (alias:{" "}
            <code>
              {LEGAL_PRIVACY_CONTACT.canonicalOrigin}
              {PORTAL_DATA_DELETION_ALIAS_PATH}
            </code>
            ) or emailing{" "}
            <a href="mailto:hr.partnervn@gmail.com">hr.partnervn@gmail.com</a> /{" "}
            <a href={`mailto:${HRP_COMPANY_PROFILE.email}`}>
              {HRP_COMPANY_PROFILE.email}
            </a>
            . Verified deletion requests are fulfilled within 7–15 business days
            (or shorter where mandated by law), excluding records legally required
            to be retained under Vietnam labor, tax, and accounting regulations.
          </p>
        </div>
      </section>

      <PortalInfoFooter />
    </main>
  );
}

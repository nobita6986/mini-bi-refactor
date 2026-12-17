import { Phone } from "lucide-react";
import { formatHotlineHref } from "@/lib/appearance/contract";
import { HRP_COMPANY_PROFILE } from "@/lib/portal/company-profile";
import { getPortalContactSettings } from "@/lib/portal/contact-settings";

export function FloatingContactActions({
  brandName,
  supportHotline,
}: {
  brandName?: string;
  supportHotline?: string;
} = {}) {
  const { tel, zalo, facebook } = getPortalContactSettings();
  const resolvedBrandName = brandName?.trim() || HRP_COMPANY_PROFILE.brandName;
  const trimmedHotline = typeof supportHotline === "string" ? supportHotline.trim() : null;
  const phoneHref =
    trimmedHotline !== null
      ? trimmedHotline
        ? formatHotlineHref(trimmedHotline)
        : ""
      : `tel:${tel}`;

  return (
    <aside className="portal-floating-contact" aria-label="Liên hệ tuyển dụng">
      {phoneHref && (
        <a
          className="portal-floating-contact-phone"
          href={phoneHref}
          aria-label="Gọi hotline tuyển dụng"
          title="Gọi hotline tuyển dụng"
        >
          <Phone aria-hidden="true" />
        </a>
      )}
      {zalo && (
        <a
          className="portal-floating-contact-zalo"
          href={zalo}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Nhắn tin với ${resolvedBrandName} qua Zalo (mở trong thẻ mới)`}
          title="Nhắn tin qua Zalo"
        >
          <svg viewBox="0 0 48 48" aria-hidden="true">
            <rect width="48" height="48" rx="12" fill="white" />
            <path d="M9 13h21.5c5.25 0 9.5 4.25 9.5 9.5v3c0 5.25-4.25 9.5-9.5 9.5H23l-6.5 5v-5H9V13Z" fill="#0A68FE" />
            <text x="12" y="28.5" fill="white" fontSize="11" fontWeight="700" fontFamily="Arial, sans-serif">Zalo</text>
          </svg>
        </a>
      )}
      {facebook && (
        <a
          className="portal-floating-contact-facebook"
          href={facebook}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Mở Facebook Fanpage tuyển dụng (mở trong thẻ mới)"
          title="Facebook Fanpage"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path fill="currentColor" d="M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z" />
          </svg>
        </a>
      )}
    </aside>
  );
}

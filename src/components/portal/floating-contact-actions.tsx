import { Phone } from "lucide-react";
import { getPortalContactSettings } from "@/lib/portal/contact-settings";

export function FloatingContactActions() {
  const { tel, zalo, facebook } = getPortalContactSettings();

  return (
    <aside className="portal-floating-contact" aria-label="Liên hệ tuyển dụng">
      <a
        className="portal-floating-contact-phone"
        href={`tel:${tel}`}
        aria-label="Gọi hotline tuyển dụng"
        title="Gọi hotline tuyển dụng"
      >
        <Phone aria-hidden="true" />
      </a>
      {zalo && (
        <a
          className="portal-floating-contact-zalo"
          href={zalo}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Mở Zalo OA tuyển dụng (mở trong thẻ mới)"
          title="Zalo OA"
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
            <path fill="currentColor" d="M14 21v-8h3l.5-3H14V8c0-1 .3-2 2-2h1.5V3.3c-.7-.2-1.6-.3-2.4-.3C12.3 3 11 4.7 11 7.5V10H8v3h3v8h3Z" />
          </svg>
        </a>
      )}
    </aside>
  );
}

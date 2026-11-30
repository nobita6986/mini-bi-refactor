import { Phone } from "lucide-react";
import { getPortalContactSettings } from "@/lib/portal/contact-settings";

export function FloatingContactActions() {
  const { tel, zalo, messenger } = getPortalContactSettings();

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
          aria-label="Liên hệ qua Zalo (mở trong thẻ mới)"
          title="Liên hệ qua Zalo"
        >
          <svg viewBox="0 0 48 48" aria-hidden="true">
            <rect width="48" height="48" rx="12" fill="white" />
            <path d="M9 13h21.5c5.25 0 9.5 4.25 9.5 9.5v3c0 5.25-4.25 9.5-9.5 9.5H23l-6.5 5v-5H9V13Z" fill="#0A68FE" />
            <text x="12" y="28.5" fill="white" fontSize="11" fontWeight="700" fontFamily="Arial, sans-serif">Zalo</text>
          </svg>
        </a>
      )}
      {messenger && (
        <a
          className="portal-floating-contact-messenger"
          href={messenger}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Liên hệ qua Messenger (mở trong thẻ mới)"
          title="Liên hệ qua Messenger"
        >
          <svg viewBox="0 0 48 48" aria-hidden="true">
            <path fill="white" d="M24 7C14.06 7 6 14.46 6 23.67c0 5.25 2.62 9.93 6.72 12.99V43l6.15-3.38c1.64.45 3.36.71 5.13.71 9.94 0 18-7.46 18-16.66S33.94 7 24 7Zm1.79 22.44-4.58-4.89-8.94 4.89 9.83-10.43 4.69 4.89 8.83-4.89-9.83 10.43Z" />
          </svg>
        </a>
      )}
    </aside>
  );
}

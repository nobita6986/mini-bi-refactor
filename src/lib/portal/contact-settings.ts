import "server-only";

import { HRP_COMPANY_PROFILE } from "./company-profile";

function approvedSocialUrl(value: string | undefined, hosts: string[]): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      hosts.includes(url.hostname) &&
      !url.port &&
      !url.username &&
      !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}

function approvedZaloChatUrl(value: string | undefined): string | null {
  const url = approvedSocialUrl(value, ["zalo.me"]);
  if (!url || !/^\/[a-z\d][a-z\d._-]*\/?$/i.test(url.pathname)) return null;
  url.searchParams.set("openChat", "true");
  return url.href;
}

export function getPortalContactSettings() {
  const phone = process.env.PUBLIC_JOBS_APPROVED_HOTLINE?.trim() ?? "";
  const facebook = approvedSocialUrl(process.env.PUBLIC_JOBS_APPROVED_FACEBOOK_PAGE, [
    "facebook.com", "www.facebook.com", "m.facebook.com",
  ]);
  const facebookIsPage = facebook && (
    (/^\/(?:p\/)?[a-z\d][a-z\d._-]*\/?$/i.test(facebook.pathname) &&
      !/\.php\/?$/i.test(facebook.pathname)) ||
    (facebook.pathname === "/profile.php" && /^\d+$/.test(facebook.searchParams.get("id") ?? ""))
  );

  return {
    tel: /^\+?[0-9]{9,15}$/.test(phone) ? phone : HRP_COMPANY_PROFILE.hotlines[1].tel,
    zalo: approvedZaloChatUrl(process.env.PUBLIC_JOBS_APPROVED_ZALO),
    facebook: facebookIsPage ? facebook.href : null,
  };
}

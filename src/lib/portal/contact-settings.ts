import "server-only";

import { HRP_COMPANY_PROFILE } from "./company-profile";

function approvedSocialUrl(value: string | undefined, hosts: string[]): URL | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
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

function approvedFacebookPageUrl(value: string | undefined): string | null {
  const url = approvedSocialUrl(value, [
    "facebook.com", "www.facebook.com", "m.facebook.com",
  ]);
  if (!url) return null;
  const isPage =
    (/^\/(?:p\/)?[a-z\d][a-z\d._-]*\/?$/i.test(url.pathname) &&
      !/\.php\/?$/i.test(url.pathname)) ||
    (url.pathname === "/profile.php" && /^\d+$/.test(url.searchParams.get("id") ?? ""));
  return isPage ? url.href : null;
}

export function getPortalContactSettings() {
  const phone = process.env.PUBLIC_JOBS_APPROVED_HOTLINE?.trim() ?? "";

  return {
    tel: /^\+?[0-9]{9,15}$/.test(phone) ? phone : HRP_COMPANY_PROFILE.hotlines[0].tel,
    zalo:
      approvedZaloChatUrl(process.env.PUBLIC_JOBS_APPROVED_ZALO) ??
      approvedZaloChatUrl(HRP_COMPANY_PROFILE.zaloOaUrl),
    facebook:
      approvedFacebookPageUrl(process.env.PUBLIC_JOBS_APPROVED_FACEBOOK_PAGE) ??
      approvedFacebookPageUrl(HRP_COMPANY_PROFILE.facebookUrl),
  };
}

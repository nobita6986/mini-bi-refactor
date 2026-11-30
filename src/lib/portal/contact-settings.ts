import "server-only";

import { HRP_COMPANY_PROFILE } from "./company-profile";

function approvedMessengerUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const allowedHosts = ["m.me", "messenger.com", "www.messenger.com"];
    return url.protocol === "https:" &&
      allowedHosts.includes(url.hostname) &&
      !url.port &&
      !url.username &&
      !url.password &&
      url.pathname !== "/"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function getPortalContactSettings() {
  const phone = process.env.PUBLIC_JOBS_APPROVED_HOTLINE?.trim() ?? "";
  const zalo = process.env.PUBLIC_JOBS_APPROVED_ZALO?.trim() ?? "";

  return {
    tel: /^\+?[0-9]{9,15}$/.test(phone) ? phone : HRP_COMPANY_PROFILE.hotlines[1].tel,
    zalo: /^https:\/\/zalo\.me\/[0-9]{9,15}$/.test(zalo) ? zalo : null,
    messenger: approvedMessengerUrl(process.env.PUBLIC_JOBS_APPROVED_MESSENGER),
  };
}

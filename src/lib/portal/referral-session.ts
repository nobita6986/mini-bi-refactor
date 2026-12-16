import { normalizeReferralCodeParam } from "../worker-referrals/ui-model.ts";

export const PORTAL_REFERRAL_STORAGE_KEY = "hrp_portal_ref_code";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function getDefaultSessionStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

export function readStoredReferralCode(storage?: StorageLike | null): string | null {
  const target = storage === undefined ? getDefaultSessionStorage() : storage;
  if (!target) return null;
  try {
    return normalizeReferralCodeParam(target.getItem(PORTAL_REFERRAL_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function persistReferralCode(
  raw: string | null | undefined,
  storage?: StorageLike | null,
): string | null {
  const valid = normalizeReferralCodeParam(raw);
  if (!valid) return null;
  const target = storage === undefined ? getDefaultSessionStorage() : storage;
  if (target) {
    try {
      target.setItem(PORTAL_REFERRAL_STORAGE_KEY, valid);
    } catch {
      // Ignore storage quota/private-browsing errors and fail open.
    }
  }
  return valid;
}

export function captureReferralCodeFromSearch(
  search: string | null | undefined,
  storage?: StorageLike | null,
): string | null {
  if (typeof search === "string" && search.trim() !== "") {
    const cleaned = search.startsWith("?") ? search.slice(1) : search;
    const params = new URLSearchParams(cleaned);
    const fromQuery = normalizeReferralCodeParam(params.get("ref"));
    if (fromQuery) {
      return persistReferralCode(fromQuery, storage);
    }
  }
  return readStoredReferralCode(storage);
}

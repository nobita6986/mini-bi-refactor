import { createHash } from "node:crypto";

export function computeAppearanceAccountScopeKey(appUserId: string): string {
  return createHash("sha256")
    .update(`bi-user-appearance:${appUserId.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 16);
}

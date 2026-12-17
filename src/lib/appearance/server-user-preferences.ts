import "server-only";

import { cache } from "react";

import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";
import { computeAppearanceAccountScopeKey } from "./account-scope.ts";
import {
  isAppearanceUuid,
  type UserAppearancePreferences,
} from "./contract.ts";
import { createServiceAppearanceRepository } from "./repository.ts";

export { computeAppearanceAccountScopeKey };

export type ServerUserAppearanceResolution = {
  accountScopeKey: string | null;
  preferences: UserAppearancePreferences | null;
};

function hasSupabaseAuthEnv(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const publishableKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
  return /^https?:\/\/[^\s]+$/.test(url) && publishableKey.length > 0;
}

export const resolveServerUserAppearancePreferences = cache(
  async (): Promise<ServerUserAppearanceResolution> => {
    try {
      if (!hasSupabaseAuthEnv()) {
        return { accountScopeKey: null, preferences: null };
      }
      const actorRes = await resolveActorForRequest();
      if (!actorRes.ok) {
        return { accountScopeKey: null, preferences: null };
      }
      const actor = actorRes.actor;
      if (
        !actor ||
        actor.enabled !== true ||
        actor.partner_account !== undefined ||
        actor.worker_account !== undefined ||
        !isAppearanceUuid(actor.auth_subject) ||
        !isAppearanceUuid(actor.app_user_id)
      ) {
        return { accountScopeKey: null, preferences: null };
      }

      const authSubject = actor.auth_subject.trim().toLowerCase();
      const appUserId = actor.app_user_id.trim().toLowerCase();
      const accountScopeKey = computeAppearanceAccountScopeKey(appUserId);

      const secretKey = process.env.SUPABASE_SECRET_KEY?.trim() ?? "";
      if (!secretKey) {
        return { accountScopeKey, preferences: null };
      }

      const repo = createServiceAppearanceRepository();
      const prefRes = await repo.getUserPreferences({
        authSubject,
        appUserId,
      });
      return {
        accountScopeKey,
        preferences: prefRes.ok ? prefRes.data : null,
      };
    } catch {
      return { accountScopeKey: null, preferences: null };
    }
  },
);

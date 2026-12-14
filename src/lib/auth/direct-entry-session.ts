import "server-only";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

import { getServerEnv } from "@/lib/env";
import {
  createAbortAwareFetch,
  runWithSupabaseAbortSignal,
} from "@/lib/supabase/server";
import {
  resolveDirectEntrySession,
  type DirectEntrySessionResult,
} from "./direct-entry-session-core";
import { resolveActor, type ActorRepository } from "./direct-entry-v2";
import {
  getHardenedAuthCookieOptions,
  scopeAuthCookieStore,
  type AuthCookieWriteMode,
} from "./supabase-cookie-adapter";

export async function getDirectEntryActor(
  repository: ActorRepository | null | undefined,
  options: {
    cookieWriteMode?: AuthCookieWriteMode;
    signal?: AbortSignal;
  } = {},
): Promise<DirectEntrySessionResult> {
  const env = getServerEnv();
  const cookieStore = await cookies();
  const abortAwareFetch = createAbortAwareFetch(options.signal);
  const run = () =>
    resolveDirectEntrySession({
      createClient: (url, publishableKey, clientOptions) =>
        createServerClient(url, publishableKey, {
          ...clientOptions,
          cookieOptions: getHardenedAuthCookieOptions(),
          global: {
            fetch: abortAwareFetch,
          },
        }),
      resolveActor,
      supabaseUrl: env.supabaseUrl,
      publishableKey: env.supabasePublishableKey,
      cookieStore: scopeAuthCookieStore(
        {
          getAll: () => cookieStore.getAll(),
          set: (name, value, cookieOptions) => cookieStore.set(name, value, cookieOptions),
        },
        options.cookieWriteMode,
        { supabaseUrl: env.supabaseUrl },
      ),
      repository,
      at: new Date().toISOString(),
    });

  if (options.signal) {
    return await runWithSupabaseAbortSignal(options.signal, run);
  }
  return run();
}

import type { CookieOptions } from "@supabase/ssr";

import type {
  ActorRepository,
  ActorResolution,
  SessionIdentity,
} from "./direct-entry-v2";

type SessionCookie = { name: string; value: string };
type RefreshedCookie = SessionCookie & { options: CookieOptions };

export type SessionCookieStore = {
  getAll(): SessionCookie[];
  set(name: string, value: string, options: CookieOptions): void;
};

const SESSION_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type SupabaseClaimsClient = {
  auth: {
    getClaims?(jwt?: string): Promise<{
      data: { claims?: Record<string, unknown> | null } | null;
      error: unknown;
    }>;
  };
};

export async function readVerifiedSupabaseSessionId(
  client: SupabaseClaimsClient,
  expectedAuthSubject: string,
  jwt?: string,
): Promise<string | null> {
  if (typeof client.auth.getClaims !== "function") {
    return null;
  }
  try {
    const result = jwt
      ? await client.auth.getClaims(jwt)
      : await client.auth.getClaims();
    if (result.error || !result.data?.claims) {
      return null;
    }
    const claims = result.data.claims;
    if (
      typeof claims.sub !== "string" ||
      claims.sub.toLowerCase() !== expectedAuthSubject.toLowerCase()
    ) {
      return null;
    }
    const sessionId = claims.session_id;
    return typeof sessionId === "string" && SESSION_UUID_PATTERN.test(sessionId)
      ? sessionId
      : null;
  } catch {
    return null;
  }
}

export type SupabaseSessionClient = {
  auth: {
    getUser(): Promise<{
      data: { user: { id: string; last_sign_in_at?: string | null } | null };
      error: unknown;
    }>;
    getClaims?(jwt?: string): Promise<{
      data: { claims?: Record<string, unknown> | null } | null;
      error: unknown;
    }>;
  };
};

export type SupabaseSessionClientFactory = (
  url: string,
  publishableKey: string,
  options: {
    cookies: {
      getAll(): SessionCookie[];
      setAll(
        cookies: RefreshedCookie[],
        headers: Record<string, string>,
      ): void;
    };
  },
) => SupabaseSessionClient;

export type DirectEntryActorResolver = (input: {
  session: SessionIdentity | null;
  repository: ActorRepository | null | undefined;
  at: string;
}) => Promise<ActorResolution>;

export type DirectEntrySessionResult = {
  actor: ActorResolution;
  response_headers: Readonly<Record<string, string>>;
};

const AUTH_REFRESH_HEADERS = new Set(["cache-control", "expires", "pragma"]);

export async function resolveDirectEntrySession(input: {
  createClient: SupabaseSessionClientFactory;
  resolveActor: DirectEntryActorResolver;
  supabaseUrl: string;
  publishableKey: string;
  cookieStore: SessionCookieStore;
  repository: ActorRepository | null | undefined;
  at: string;
}): Promise<DirectEntrySessionResult> {
  const responseHeaders: Record<string, string> = {};
  const client = input.createClient(input.supabaseUrl, input.publishableKey, {
    cookies: {
      getAll: () => input.cookieStore.getAll(),
      setAll: (cookiesToSet, headers) => {
        for (const { name, value, options } of cookiesToSet) {
          input.cookieStore.set(name, value, options);
        }
        for (const [name, value] of Object.entries(headers)) {
          const normalizedName = name.toLowerCase();
          if (AUTH_REFRESH_HEADERS.has(normalizedName)) {
            responseHeaders[normalizedName] = value;
          }
        }
      },
    },
  });

  const { data, error } = await client.auth.getUser();
  if (error || !data.user?.id) {
    return {
      actor: { ok: false, reason: "UNAUTHENTICATED" },
      response_headers: responseHeaders,
    };
  }

  const authenticatedAt =
    typeof data.user.last_sign_in_at === "string" &&
    data.user.last_sign_in_at.trim() !== ""
      ? data.user.last_sign_in_at
      : null;
  const authSubject = data.user.id;

  return {
    actor: await input.resolveActor({
      session: {
        auth_subject: authSubject,
        provider: "supabase",
        authenticated_at: authenticatedAt,
        read_session_id: () => readVerifiedSupabaseSessionId(client, authSubject),
      },
      repository: input.repository,
      at: input.at,
    }),
    response_headers: responseHeaders,
  };
}

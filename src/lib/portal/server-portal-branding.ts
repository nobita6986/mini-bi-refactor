import {
  DEFAULT_PORTAL_BRANDING,
  type PublicPortalBranding,
} from "./portal-branding-contract.ts";
import { createServicePortalBrandingRepository } from "./portal-branding-repository.ts";

const PORTAL_BRANDING_CACHE_TTL_MS = 5_000;
const PORTAL_BRANDING_CACHE_SYMBOL = Symbol.for("mini-bi.portal-branding-cache.v1");

type CacheEntry = {
  value: PublicPortalBranding;
  expiresAt: number;
};

type PortalBrandingCacheStore = {
  cachedEntry: CacheEntry | null;
  inflightLoad: Promise<PublicPortalBranding> | null;
  cacheGeneration: number;
};

function getPortalBrandingCacheStore(): PortalBrandingCacheStore {
  const globalStore = globalThis as Record<PropertyKey, unknown>;
  let store = globalStore[PORTAL_BRANDING_CACHE_SYMBOL] as
    | PortalBrandingCacheStore
    | undefined;
  if (!store) {
    store = {
      cachedEntry: null,
      inflightLoad: null,
      cacheGeneration: 0,
    };
    globalStore[PORTAL_BRANDING_CACHE_SYMBOL] = store;
  }
  return store;
}

function hasServiceSupabaseEnv(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const publishableKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim() ?? "";
  return (
    /^https?:\/\/[^\s]+$/.test(url) &&
    publishableKey.length > 0 &&
    secretKey.length > 0
  );
}

export function invalidatePortalBrandingCache(): void {
  const store = getPortalBrandingCacheStore();
  store.cacheGeneration += 1;
  store.cachedEntry = null;
  store.inflightLoad = null;
}

export type ServerPortalBrandingOptions = {
  now?: () => number;
  loadFromRepository?: () => Promise<PublicPortalBranding>;
};

export async function getPublicPortalBranding(
  options: ServerPortalBrandingOptions = {},
): Promise<PublicPortalBranding> {
  const store = getPortalBrandingCacheStore();
  const now = options.now ?? Date.now;
  const currentTime = now();

  if (store.cachedEntry && currentTime < store.cachedEntry.expiresAt) {
    return store.cachedEntry.value;
  }

  if (store.inflightLoad && !options.loadFromRepository) {
    return store.inflightLoad;
  }

  const generationAtStart = store.cacheGeneration;

  const runLoad = async (): Promise<PublicPortalBranding> => {
    try {
      if (options.loadFromRepository) {
        const loaded = await options.loadFromRepository();
        if (generationAtStart === store.cacheGeneration) {
          store.cachedEntry = {
            value: loaded,
            expiresAt: now() + PORTAL_BRANDING_CACHE_TTL_MS,
          };
        }
        return loaded;
      }

      if (!hasServiceSupabaseEnv()) {
        return DEFAULT_PORTAL_BRANDING;
      }

      const repo = createServicePortalBrandingRepository();
      const result = await repo.getPublicPortalBranding();
      const resolved = result.ok ? result.data : DEFAULT_PORTAL_BRANDING;

      if (generationAtStart === store.cacheGeneration) {
        store.cachedEntry = {
          value: resolved,
          expiresAt: now() + PORTAL_BRANDING_CACHE_TTL_MS,
        };
      }
      return resolved;
    } catch {
      return DEFAULT_PORTAL_BRANDING;
    } finally {
      if (generationAtStart === store.cacheGeneration) {
        store.inflightLoad = null;
      }
    }
  };

  const promise = runLoad();
  if (!options.loadFromRepository) {
    store.inflightLoad = promise;
  }
  return promise;
}

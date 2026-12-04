import {
  DEFAULT_PUBLIC_ORG_APPEARANCE,
  type PublicOrgAppearance,
} from "./contract.ts";
import { createServiceAppearanceRepository } from "./repository.ts";

const APPEARANCE_CACHE_TTL_MS = 5_000;
const ORG_APPEARANCE_CACHE_SYMBOL = Symbol.for("mini-bi.org-appearance-cache.v1");

type CacheEntry = {
  value: PublicOrgAppearance;
  expiresAt: number;
};

type OrgAppearanceCacheStore = {
  cachedEntry: CacheEntry | null;
  inflightLoad: Promise<PublicOrgAppearance> | null;
  cacheGeneration: number;
};

function getOrgAppearanceCacheStore(): OrgAppearanceCacheStore {
  const globalStore = globalThis as Record<PropertyKey, unknown>;
  let store = globalStore[ORG_APPEARANCE_CACHE_SYMBOL] as
    | OrgAppearanceCacheStore
    | undefined;
  if (!store) {
    store = {
      cachedEntry: null,
      inflightLoad: null,
      cacheGeneration: 0,
    };
    globalStore[ORG_APPEARANCE_CACHE_SYMBOL] = store;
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

export function invalidateOrgAppearanceCache(): void {
  const store = getOrgAppearanceCacheStore();
  store.cacheGeneration += 1;
  store.cachedEntry = null;
  store.inflightLoad = null;
}

export type ServerAppearanceOptions = {
  now?: () => number;
  loadFromRepository?: () => Promise<PublicOrgAppearance>;
};

export async function getPublicOrgAppearance(
  options: ServerAppearanceOptions = {},
): Promise<PublicOrgAppearance> {
  const store = getOrgAppearanceCacheStore();
  const now = options.now ?? Date.now;
  const currentTime = now();

  if (store.cachedEntry && currentTime < store.cachedEntry.expiresAt) {
    return store.cachedEntry.value;
  }

  if (store.inflightLoad && !options.loadFromRepository) {
    return store.inflightLoad;
  }

  const generationAtStart = store.cacheGeneration;

  const runLoad = async (): Promise<PublicOrgAppearance> => {
    try {
      if (options.loadFromRepository) {
        const loaded = await options.loadFromRepository();
        if (generationAtStart === store.cacheGeneration) {
          store.cachedEntry = {
            value: loaded,
            expiresAt: now() + APPEARANCE_CACHE_TTL_MS,
          };
        }
        return loaded;
      }

      if (!hasServiceSupabaseEnv()) {
        return DEFAULT_PUBLIC_ORG_APPEARANCE;
      }

      const repo = createServiceAppearanceRepository();
      const result = await repo.getPublicAppearance();
      const resolved = result.ok ? result.data : DEFAULT_PUBLIC_ORG_APPEARANCE;

      if (generationAtStart === store.cacheGeneration) {
        store.cachedEntry = {
          value: resolved,
          expiresAt: now() + APPEARANCE_CACHE_TTL_MS,
        };
      }
      return resolved;
    } catch {
      return DEFAULT_PUBLIC_ORG_APPEARANCE;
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

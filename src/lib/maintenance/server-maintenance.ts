import {
  DEFAULT_ORG_MAINTENANCE_STATE,
  type OrgMaintenanceState,
} from "./contract.ts";
import { createServiceMaintenanceRepository } from "./repository.ts";

export const MAINTENANCE_CACHE_TTL_MS = 1_500;
const ORG_MAINTENANCE_CACHE_SYMBOL = Symbol.for(
  "mini-bi.org-maintenance-cache.v1",
);

type CacheEntry = {
  value: OrgMaintenanceState;
  expiresAt: number;
};

type OrgMaintenanceCacheStore = {
  cachedEntry: CacheEntry | null;
  inflightLoad: Promise<OrgMaintenanceState> | null;
  cacheGeneration: number;
};

function getOrgMaintenanceCacheStore(): OrgMaintenanceCacheStore {
  const globalStore = globalThis as Record<PropertyKey, unknown>;
  let store = globalStore[ORG_MAINTENANCE_CACHE_SYMBOL] as
    | OrgMaintenanceCacheStore
    | undefined;
  if (!store) {
    store = {
      cachedEntry: null,
      inflightLoad: null,
      cacheGeneration: 0,
    };
    globalStore[ORG_MAINTENANCE_CACHE_SYMBOL] = store;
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

export function invalidateMaintenanceModeCache(): void {
  const store = getOrgMaintenanceCacheStore();
  store.cacheGeneration += 1;
  store.cachedEntry = null;
  store.inflightLoad = null;
}

export type ServerMaintenanceOptions = {
  now?: () => number;
  loadFromRepository?: () => Promise<OrgMaintenanceState>;
};

export async function getServerMaintenanceState(
  options: ServerMaintenanceOptions = {},
): Promise<OrgMaintenanceState> {
  const store = getOrgMaintenanceCacheStore();
  const now = options.now ?? Date.now;
  const currentTime = now();

  if (store.cachedEntry && currentTime < store.cachedEntry.expiresAt) {
    return store.cachedEntry.value;
  }

  if (store.inflightLoad && !options.loadFromRepository) {
    return store.inflightLoad;
  }

  const generationAtStart = store.cacheGeneration;

  const runLoad = async (): Promise<OrgMaintenanceState> => {
    try {
      if (options.loadFromRepository) {
        const loaded = await options.loadFromRepository();
        if (generationAtStart === store.cacheGeneration) {
          store.cachedEntry = {
            value: loaded,
            expiresAt: now() + MAINTENANCE_CACHE_TTL_MS,
          };
        }
        return loaded;
      }

      if (!hasServiceSupabaseEnv()) {
        return DEFAULT_ORG_MAINTENANCE_STATE;
      }

      const repo = createServiceMaintenanceRepository();
      const result = await repo.getPublicState();
      if (result.ok) {
        if (generationAtStart === store.cacheGeneration) {
          store.cachedEntry = {
            value: result.data,
            expiresAt: now() + MAINTENANCE_CACHE_TTL_MS,
          };
        }
        return result.data;
      }

      if (result.schemaAbsent) {
        return DEFAULT_ORG_MAINTENANCE_STATE;
      }

      // Preserve previously known active maintenance state across transient DB blips,
      // while failing safe to disabled on cold boot before any state has been read.
      return store.cachedEntry?.value ?? DEFAULT_ORG_MAINTENANCE_STATE;
    } catch {
      return store.cachedEntry?.value ?? DEFAULT_ORG_MAINTENANCE_STATE;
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

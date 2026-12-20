// src/modules/featureAccess/featureCache.ts
import { EffectiveFeatures, getEffectiveFeatures } from "./effectiveFeatures.service";

const TTL_MS = 60_000;
const MAX_ENTRIES = 5000;

interface CacheEntry {
  data: EffectiveFeatures;
  expiresAt: number;
}

class LRUCache {
  private map = new Map<string, CacheEntry>();

  get(key: string): CacheEntry | null {
    const entry = this.map.get(key);
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      this.map.delete(key);
      return null;
    }
    // Refresh LRU position
    this.map.delete(key);
    this.map.set(key, entry);
    return entry;
  }

  set(key: string, data: EffectiveFeatures) {
    if (this.map.size >= MAX_ENTRIES) {
      const oldest = this.map.keys().next().value;
      if (oldest) this.map.delete(oldest);
    }
    this.map.set(key, { data, expiresAt: Date.now() + TTL_MS });
  }

  invalidate(key: string) {
    this.map.delete(key);
  }

  clear() {
    this.map.clear();
  }
}

const cache = new LRUCache();

/**
 * Cached wrapper around getEffectiveFeatures.
 * Cache is per-process; use Redis later if scaling beyond 1 instance.
 */
export async function getCachedFeatures(userId: string): Promise<EffectiveFeatures> {
  const cached = cache.get(userId);
  if (cached) return cached.data;
  const fresh = await getEffectiveFeatures(userId);
  cache.set(userId, fresh);
  return fresh;
}

/**
 * Call this whenever a user's plan, addons, or overrides change.
 */
export function invalidateUserCache(userId: string) {
  cache.invalidate(userId);
}
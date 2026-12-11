// Server-only caching helpers wrapping Vercel Runtime Cache (`@vercel/functions`)
// and Astro 7 Route Cache invalidation. Node-test compatible (no `@/` aliases).

export const RUNTIME_CACHE_NAMESPACE = "knekro-hub";

export const CACHE_TAGS = {
  streamsLive: "streams:live",
  streamsMonth: (yearMonth: string) => `streams:month:${yearMonth}`,
  stream: (streamId: number | string) => `stream:${streamId}`,
  gamesFilters: "games:filters",
  gamesCatalog: "games:catalog",
  game: (gameId: number | string) => `game:${gameId}`,
  clipsCatalog: "clips:catalog",
  twitchCategories: "twitch:categories",
  rankingCategories: "ranking:categories",
  vodBackfillCooldown: "vod:backfill-cooldown",
} as const;

export interface RouteCacheHandle {
  readonly enabled?: boolean;
  invalidate: (options: {
    tags?: string | string[];
    path?: string;
  }) => Promise<void>;
}

export interface RuntimeCacheOptions {
  ttl: number;
  tags: string[];
  name?: string;
}

const VERCEL_REQ_CONTEXT_SYMBOL = Symbol.for("@vercel/request-context");

/**
 * Returns `true` only when running inside a Vercel Functions / Build runtime
 * with an active Runtime Cache context, preventing local in-memory fallback
 * side effects and noisy warnings during `astro dev`, `astro preview`, or `node --test`.
 */
export function isVercelRuntimeCacheAvailable(): boolean {
  if (typeof window !== "undefined") return false;

  const requestContext = (
    globalThis as Record<
      symbol,
      { get?: () => { cache?: unknown } } | undefined
    >
  )[VERCEL_REQ_CONTEXT_SYMBOL]?.get?.();

  if (requestContext?.cache) {
    return true;
  }

  return (
    typeof process !== "undefined" &&
    Boolean(
      process.env?.RUNTIME_CACHE_ENDPOINT && process.env?.RUNTIME_CACHE_HEADERS,
    )
  );
}

async function getRuntimeCache() {
  const { getCache } = await import("@vercel/functions");
  return getCache({ namespace: RUNTIME_CACHE_NAMESPACE });
}

/**
 * Reads a single key from Vercel Runtime Cache (`knekro-hub` namespace).
 * Returns `null` when unavailable or on error.
 */
export async function getRuntimeCacheValue<T>(key: string): Promise<T | null> {
  if (!isVercelRuntimeCacheAvailable()) return null;

  try {
    const cache = await getRuntimeCache();
    const cached = await cache.get(key);
    return cached !== null && cached !== undefined ? (cached as T) : null;
  } catch (err) {
    console.error(`[server-cache] Failed reading key "${key}":`, err);
    return null;
  }
}

/**
 * Writes a single key to Vercel Runtime Cache (`knekro-hub` namespace).
 * No-ops gracefully outside Vercel or if the cache write fails.
 */
export async function setRuntimeCacheValue(
  key: string,
  value: unknown,
  opts: RuntimeCacheOptions,
): Promise<void> {
  if (!isVercelRuntimeCacheAvailable()) return;

  try {
    const cache = await getRuntimeCache();
    await cache.set(key, value, {
      ttl: opts.ttl,
      tags: opts.tags,
      name: opts.name ?? key,
    });
  } catch (err) {
    console.error(`[server-cache] Failed writing key "${key}":`, err);
  }
}

/**
 * Deletes a single key from Vercel Runtime Cache (`knekro-hub` namespace).
 * No-ops gracefully outside Vercel or if deletion fails.
 */
export async function deleteRuntimeCacheValue(key: string): Promise<void> {
  if (!isVercelRuntimeCacheAvailable()) return;

  try {
    const cache = await getRuntimeCache();
    await cache.delete(key);
  } catch (err) {
    console.error(`[server-cache] Failed deleting key "${key}":`, err);
  }
}

/**
 * Reads/writes shared public data in Vercel Runtime Cache (namespaced to `knekro-hub`).
 * Falls back transparently to `loader()` outside Vercel or if cache operations fail.
 * Errors thrown by `loader()` are propagated so transient DB failures are never cached.
 */
export async function withRuntimeCache<T>(
  key: string,
  opts: RuntimeCacheOptions,
  loader: () => Promise<T>,
): Promise<T> {
  if (!isVercelRuntimeCacheAvailable()) {
    return loader();
  }

  let cache: Awaited<ReturnType<typeof getRuntimeCache>> | null = null;
  try {
    cache = await getRuntimeCache();
    const cached = await cache.get(key);
    if (cached !== null && cached !== undefined) {
      return cached as T;
    }
  } catch (err) {
    console.error(`[server-cache] Failed reading key "${key}":`, err);
  }

  const fresh = await loader();

  if (cache) {
    try {
      await cache.set(key, fresh, {
        ttl: opts.ttl,
        tags: opts.tags,
        name: opts.name ?? key,
      });
    } catch (err) {
      console.error(`[server-cache] Failed writing key "${key}":`, err);
    }
  }

  return fresh;
}

/**
 * Invalidates both Astro CDN route cache tags (when enabled) and Vercel Runtime Cache tags.
 * Never throws so mutations/webhooks are not failed by transient cache-purge errors.
 */
export async function invalidateCacheTags(
  tags: string[],
  routeCache?: RouteCacheHandle,
): Promise<void> {
  const uniqueTags = Array.from(
    new Set(tags.map((tag) => tag.trim()).filter(Boolean)),
  );
  if (uniqueTags.length === 0) return;

  const tasks: Array<Promise<unknown>> = [];

  if (routeCache?.enabled) {
    tasks.push(routeCache.invalidate({ tags: uniqueTags }));
  }

  if (isVercelRuntimeCacheAvailable()) {
    tasks.push(getRuntimeCache().then((cache) => cache.expireTag(uniqueTags)));
  }

  if (tasks.length === 0) return;

  const results = await Promise.allSettled(tasks);
  for (const result of results) {
    if (result.status === "rejected") {
      console.error(
        "[server-cache] Failed invalidating cache tags:",
        uniqueTags,
        result.reason,
      );
    }
  }
}

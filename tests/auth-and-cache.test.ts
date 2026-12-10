import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  hasSupabaseAuthCookie,
  resolveSafeReturnPath,
} from "../src/lib/createSupabaseServerClient.ts";
import {
  CACHE_TAGS,
  deleteRuntimeCacheValue,
  getRuntimeCacheValue,
  invalidateCacheTags,
  isVercelRuntimeCacheAvailable,
  setRuntimeCacheValue,
  withRuntimeCache,
} from "../src/lib/server-cache.ts";

const VERCEL_REQ_CONTEXT_SYMBOL = Symbol.for("@vercel/request-context");

function withMockVercelCache(
  mockCache: {
    get: (key: string) => Promise<unknown | null>;
    set: (key: string, value: unknown, options?: unknown) => Promise<void>;
    delete: (key: string) => Promise<void>;
    expireTag: (tag: string | string[]) => Promise<void>;
  },
  fn: () => Promise<void>,
) {
  const g = globalThis as Record<symbol, unknown>;
  const previous = g[VERCEL_REQ_CONTEXT_SYMBOL];
  g[VERCEL_REQ_CONTEXT_SYMBOL] = {
    get: () => ({ cache: mockCache }),
  };
  return fn().finally(() => {
    if (previous === undefined) {
      delete g[VERCEL_REQ_CONTEXT_SYMBOL];
    } else {
      g[VERCEL_REQ_CONTEXT_SYMBOL] = previous;
    }
  });
}

describe("hasSupabaseAuthCookie", () => {
  it("returns false for missing, empty, or non-auth cookies", () => {
    assert.equal(hasSupabaseAuthCookie(null), false);
    assert.equal(hasSupabaseAuthCookie(""), false);
    assert.equal(
      hasSupabaseAuthCookie(
        "knk_games_preferences=%7B%22sort%22%3A%22name_asc%22%7D",
      ),
      false,
    );
    assert.equal(hasSupabaseAuthCookie("sb-auth-next=/games"), false);
    assert.equal(
      hasSupabaseAuthCookie("sb-xyzabc-auth-token-code-verifier=abc123"),
      false,
    );
    assert.equal(hasSupabaseAuthCookie("sb-xyzabc-auth-token="), false);
  });

  it("returns true for single and chunked Supabase auth token cookies", () => {
    assert.equal(
      hasSupabaseAuthCookie("sb-xyzabc-auth-token=jwt.payload"),
      true,
    );
    assert.equal(
      hasSupabaseAuthCookie(
        "foo=bar; sb-xyz123-auth-token.0=chunk0; sb-xyz123-auth-token.1=chunk1",
      ),
      true,
    );
    assert.equal(hasSupabaseAuthCookie("SB-Project1-AUTH-TOKEN=token"), true);
  });
});

describe("resolveSafeReturnPath", () => {
  it("returns same-origin pathname and rejects unsafe or internal referers", () => {
    assert.equal(
      resolveSafeReturnPath(
        "https://knekro.vercel.app/clips?year=2026",
        "https://knekro.vercel.app",
      ),
      "/clips",
    );
    assert.equal(
      resolveSafeReturnPath(
        "https://evil.example/clips",
        "https://knekro.vercel.app",
      ),
      "/",
    );
    assert.equal(
      resolveSafeReturnPath(
        "https://knekro.vercel.app//evil.com",
        "https://knekro.vercel.app",
      ),
      "/",
    );
    assert.equal(
      resolveSafeReturnPath(
        "https://knekro.vercel.app/auth/session-expired",
        "https://knekro.vercel.app",
      ),
      "/",
    );
    assert.equal(
      resolveSafeReturnPath(
        "https://knekro.vercel.app/_server-islands/AuthNav",
        "https://knekro.vercel.app",
      ),
      "/",
    );
    assert.equal(resolveSafeReturnPath(null, "https://knekro.vercel.app"), "/");
    assert.equal(
      resolveSafeReturnPath("not a url", "https://knekro.vercel.app"),
      "/",
    );
  });
});

describe("server-cache helpers", () => {
  it("builds deterministic granular cache tags", () => {
    assert.equal(CACHE_TAGS.streamsLive, "streams:live");
    assert.equal(CACHE_TAGS.streamsMonth("2026-12"), "streams:month:2026-12");
    assert.equal(CACHE_TAGS.stream(42), "stream:42");
    assert.equal(CACHE_TAGS.gamesFilters, "games:filters");
    assert.equal(CACHE_TAGS.gamesCatalog, "games:catalog");
    assert.equal(CACHE_TAGS.game(7), "game:7");
    assert.equal(CACHE_TAGS.clipsCatalog, "clips:catalog");
    assert.equal(CACHE_TAGS.rankingCategories, "ranking:categories");
  });

  it("passes through cleanly when Vercel Runtime Cache is unavailable", async () => {
    assert.equal(isVercelRuntimeCacheAvailable(), false);
    let calls = 0;
    const value = await withRuntimeCache(
      "test:key",
      { ttl: 60, tags: ["test"] },
      async () => {
        calls += 1;
        return { ok: true };
      },
    );
    assert.deepEqual(value, { ok: true });
    assert.equal(calls, 1);
  });

  it("reads from and writes to Vercel Runtime Cache when context is available", async () => {
    const store = new Map<string, unknown>();
    const setCalls: Array<{ key: string; options: unknown }> = [];
    let loaderCalls = 0;

    await withMockVercelCache(
      {
        async get(key) {
          return store.get(key) ?? null;
        },
        async set(key, value, options) {
          setCalls.push({ key, options });
          store.set(key, value);
        },
        async delete(key) {
          store.delete(key);
        },
        async expireTag() {},
      },
      async () => {
        assert.equal(isVercelRuntimeCacheAvailable(), true);
        const first = await withRuntimeCache(
          "ranking:categories",
          {
            ttl: 600,
            tags: [CACHE_TAGS.rankingCategories],
            name: "ranking-categories",
          },
          async () => {
            loaderCalls += 1;
            return [{ id: 1, name: "GOTY" }];
          },
        );
        const second = await withRuntimeCache(
          "ranking:categories",
          {
            ttl: 600,
            tags: [CACHE_TAGS.rankingCategories],
            name: "ranking-categories",
          },
          async () => {
            loaderCalls += 1;
            return [{ id: 2, name: "Should not run" }];
          },
        );
        assert.deepEqual(first, [{ id: 1, name: "GOTY" }]);
        assert.deepEqual(second, [{ id: 1, name: "GOTY" }]);
        assert.equal(loaderCalls, 1);
        assert.equal(setCalls.length, 1);
      },
    );
  });

  it("falls back to loader if Runtime Cache get/set throws and propagates loader errors", async () => {
    await withMockVercelCache(
      {
        async get() {
          throw new Error("cache read unavailable");
        },
        async set() {
          throw new Error("cache write unavailable");
        },
        async delete() {},
        async expireTag() {},
      },
      async () => {
        const res = await withRuntimeCache(
          "games:filter-options:all",
          { ttl: 300, tags: [CACHE_TAGS.gamesFilters] },
          async () => ({ statuses: [], tags: [] }),
        );
        assert.deepEqual(res, { statuses: [], tags: [] });

        await assert.rejects(
          () =>
            withRuntimeCache(
              "streams:home:5",
              { ttl: 30, tags: [CACHE_TAGS.streamsLive] },
              async () => {
                throw new Error("supabase timeout");
              },
            ),
          /supabase timeout/,
        );
      },
    );
  });

  it("invalidates deduplicated tags across enabled route cache and runtime cache without throwing", async () => {
    const expiredTags: Array<string | string[]> = [];
    const routeInvalidated: Array<{ tags?: string | string[] }> = [];

    await withMockVercelCache(
      {
        async get() {
          return null;
        },
        async set() {},
        async delete() {},
        async expireTag(tag) {
          expiredTags.push(tag);
        },
      },
      async () => {
        await invalidateCacheTags(
          ["streams:live", "streams:live", " ", "stream:10"],
          {
            enabled: true,
            async invalidate(options) {
              routeInvalidated.push(options);
              throw new Error("simulated route cache error");
            },
          },
        );

        assert.deepEqual(routeInvalidated, [
          { tags: ["streams:live", "stream:10"] },
        ]);
        assert.deepEqual(expiredTags, [["streams:live", "stream:10"]]);
      },
    );

    await invalidateCacheTags(["clips:catalog"], {
      enabled: false,
      async invalidate() {
        throw new Error("should not run when disabled");
      },
    });
  });

  it("reads, writes, and deletes single runtime cache values gracefully", async () => {
    assert.equal(await getRuntimeCacheValue("vod:retry:123"), null);
    await setRuntimeCacheValue("vod:retry:123", 999999, {
      ttl: 60,
      tags: [CACHE_TAGS.vodBackfillCooldown],
    });
    await deleteRuntimeCacheValue("vod:retry:123");

    const store = new Map<string, unknown>();
    await withMockVercelCache(
      {
        async get(key) {
          return store.get(key) ?? null;
        },
        async set(key, value) {
          store.set(key, value);
        },
        async delete(key) {
          store.delete(key);
        },
        async expireTag() {},
      },
      async () => {
        await setRuntimeCacheValue("vod:retry:456", 123456789, {
          ttl: 900,
          tags: [CACHE_TAGS.vodBackfillCooldown],
          name: "vod-backfill-cooldown",
        });
        assert.equal(
          await getRuntimeCacheValue<number>("vod:retry:456"),
          123456789,
        );
        await deleteRuntimeCacheValue("vod:retry:456");
        assert.equal(await getRuntimeCacheValue<number>("vod:retry:456"), null);
      },
    );
  });
});

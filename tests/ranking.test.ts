import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CURRENT_RANKING_YEAR,
  getRankingGameCategoryScope,
  PAST_RANKING_YEARS,
  parseRankingYear,
  RANKING_GAME_CATEGORY_SCOPES,
  RANKING_YEARS,
} from "../src/lib/ranking/categories-config.ts";
import {
  clipLocalPodiumStore,
  createLocalPodiumStore,
  gameLocalPodiumStore,
  RANKING_CLIPS_LOCAL_STORAGE_KEY,
  RANKING_LOCAL_STORAGE_KEY,
} from "../src/lib/ranking/local-podium-store.ts";

function withMockWindowStorage(
  initial: Record<string, string>,
  fn: (backing: Map<string, string>) => void,
) {
  const backing = new Map<string, string>(Object.entries(initial));
  const g = globalThis as { window?: unknown };
  const previousWindow = g.window;

  g.window = {
    localStorage: {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        backing.set(key, value);
      },
      removeItem: (key: string) => {
        backing.delete(key);
      },
    },
  };

  try {
    fn(backing);
  } finally {
    if (previousWindow === undefined) {
      delete g.window;
    } else {
      g.window = previousWindow;
    }
  }
}

describe("ranking categories-config", () => {
  it("exposes current and past ranking years consistently", () => {
    assert.equal(CURRENT_RANKING_YEAR, RANKING_YEARS[0]);
    assert.deepEqual(PAST_RANKING_YEARS, RANKING_YEARS.slice(1));
  });

  it("parses valid ranking years and rejects invalid inputs", () => {
    assert.equal(parseRankingYear("2026"), 2026);
    assert.equal(parseRankingYear(" 2026 "), 2026);
    assert.equal(parseRankingYear("1999"), null);
    assert.equal(parseRankingYear("20260"), null);
    assert.equal(parseRankingYear("goty"), null);
    assert.equal(parseRankingYear(""), null);
    assert.equal(parseRankingYear(null), null);
    assert.equal(parseRankingYear(undefined), null);
  });

  it("resolves all 7 game category scopes and rejects unknown or prototype keys", () => {
    assert.deepEqual(Object.keys(RANKING_GAME_CATEGORY_SCOPES), [
      "goty",
      "completados",
      "vuela-alto",
      "roguelike",
      "terror",
      "incremental",
      "ad",
    ]);

    assert.deepEqual(getRankingGameCategoryScope("goty"), {
      showStatusFilters: true,
      showTagFilters: true,
    });
    assert.deepEqual(getRankingGameCategoryScope("completados"), {
      scopeStatusIds: [1],
      showStatusFilters: false,
      showTagFilters: true,
    });
    assert.deepEqual(getRankingGameCategoryScope("roguelike"), {
      scopeTagIds: [68, 250, 251, 252],
      scopeTagMode: "any",
      showStatusFilters: true,
      showTagFilters: true,
    });

    assert.equal(getRankingGameCategoryScope("clips"), null);
    assert.equal(getRankingGameCategoryScope("unknown"), null);
    assert.equal(getRankingGameCategoryScope("toString"), null);
    assert.equal(getRankingGameCategoryScope("constructor"), null);
    assert.equal(getRankingGameCategoryScope("__proto__"), null);
    assert.equal(getRankingGameCategoryScope(null), null);
    assert.equal(getRankingGameCategoryScope(undefined), null);
  });
});

describe("local-podium-store", () => {
  it("preserves exact localStorage keys for games and clips", () => {
    assert.equal(gameLocalPodiumStore.storageKey, RANKING_LOCAL_STORAGE_KEY);
    assert.equal(gameLocalPodiumStore.storageKey, "knk_ranking_podiums");
    assert.equal(
      clipLocalPodiumStore.storageKey,
      RANKING_CLIPS_LOCAL_STORAGE_KEY,
    );
    assert.equal(clipLocalPodiumStore.storageKey, "knk_ranking_clip_podiums");
  });

  it("assigns, moves, swaps, replaces, and removes items cleanly", () => {
    withMockWindowStorage({}, (backing) => {
      assert.deepEqual(gameLocalPodiumStore.getItems(1, 2026), []);

      assert.deepEqual(gameLocalPodiumStore.assign(1, 2026, 101, 1), [
        { rank: 1, gameId: 101 },
      ]);
      assert.deepEqual(gameLocalPodiumStore.assign(1, 2026, 202, 2), [
        { rank: 1, gameId: 101 },
        { rank: 2, gameId: 202 },
      ]);

      // Swap existing rank 1 and rank 2
      assert.deepEqual(gameLocalPodiumStore.assign(1, 2026, 202, 1), [
        { rank: 1, gameId: 202 },
        { rank: 2, gameId: 101 },
      ]);

      // Move rank 2 item to empty rank 3
      assert.deepEqual(gameLocalPodiumStore.assign(1, 2026, 101, 3), [
        { rank: 1, gameId: 202 },
        { rank: 3, gameId: 101 },
      ]);

      // Replace rank 1 with a new item
      assert.deepEqual(gameLocalPodiumStore.assign(1, 2026, 303, 1), [
        { rank: 1, gameId: 303 },
        { rank: 3, gameId: 101 },
      ]);

      // Remove items and ensure empty storage key is cleaned up
      assert.deepEqual(gameLocalPodiumStore.remove(1, 2026, 1), [
        { rank: 3, gameId: 101 },
      ]);
      assert.deepEqual(gameLocalPodiumStore.remove(1, 2026, 3), []);
      assert.equal(backing.has(RANKING_LOCAL_STORAGE_KEY), false);
    });
  });

  it("supports clipId field and sanitizes invalid/corrupted localStorage entries", () => {
    withMockWindowStorage(
      {
        [RANKING_CLIPS_LOCAL_STORAGE_KEY]: JSON.stringify({
          "2026:8": { "1": 55, "2": 55, "3": -4, "9": 99 },
          bad: "not-an-object",
        }),
      },
      () => {
        assert.deepEqual(clipLocalPodiumStore.getItems(8, 2026), [
          { rank: 1, clipId: 55 },
        ]);
        assert.deepEqual(clipLocalPodiumStore.assign(8, 2026, 77, 2), [
          { rank: 1, clipId: 55 },
          { rank: 2, clipId: 77 },
        ]);
        // Invalid rank or id leaves state unchanged
        assert.deepEqual(clipLocalPodiumStore.assign(8, 2026, 0, 1), [
          { rank: 1, clipId: 55 },
          { rank: 2, clipId: 77 },
        ]);
        assert.deepEqual(clipLocalPodiumStore.assign(8, 2026, 88, 4), [
          { rank: 1, clipId: 55 },
          { rank: 2, clipId: 77 },
        ]);
      },
    );

    withMockWindowStorage(
      {
        custom_key: "{corrupt json",
      },
      () => {
        const customStore = createLocalPodiumStore({
          storageKey: "custom_key",
          idField: "customId",
          label: "custom",
        });
        assert.deepEqual(customStore.getItems(1, 2026), []);
      },
    );
  });
});

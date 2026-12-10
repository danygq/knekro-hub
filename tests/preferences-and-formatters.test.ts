import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatAvg,
  normalizeGameStatuses,
  parseIdList,
} from "../src/lib/games/formatters.ts";
import {
  parseGamesPreferences,
  resolveGameSortOption,
} from "../src/lib/preferences.ts";
import { extractTwitchClipId } from "../src/lib/rankingClips.ts";

describe("resolveGameSortOption", () => {
  it("allows public sort options regardless of auth state", () => {
    const publicSorts = [
      "name_asc",
      "name_desc",
      "last_played_desc",
      "community_desc",
      "community_asc",
    ] as const;

    for (const sort of publicSorts) {
      assert.equal(resolveGameSortOption(sort, false), sort);
      assert.equal(resolveGameSortOption(sort, true), sort);
    }
  });

  it("blocks user_vote_* sorts for guests and allows them when logged in", () => {
    assert.equal(resolveGameSortOption("user_vote_desc", false), "name_asc");
    assert.equal(resolveGameSortOption("user_vote_asc", false), "name_asc");
    assert.equal(
      resolveGameSortOption("user_vote_desc", true),
      "user_vote_desc",
    );
    assert.equal(resolveGameSortOption("user_vote_asc", true), "user_vote_asc");
  });

  it("falls back to name_asc for invalid or non-string values", () => {
    assert.equal(resolveGameSortOption("unknown_sort", true), "name_asc");
    assert.equal(resolveGameSortOption("", true), "name_asc");
    assert.equal(resolveGameSortOption(null, true), "name_asc");
    assert.equal(resolveGameSortOption(undefined, false), "name_asc");
    assert.equal(resolveGameSortOption(42, true), "name_asc");
  });
});

describe("parseGamesPreferences", () => {
  it("parses plain JSON and URI-encoded cookie JSON payloads", () => {
    assert.deepEqual(
      parseGamesPreferences('{"sort":"community_desc","layout":"compact"}'),
      { sort: "community_desc", layout: "compact" },
    );

    const encoded = encodeURIComponent(
      JSON.stringify({ sort: "last_played_desc" }),
    );
    assert.deepEqual(parseGamesPreferences(encoded), {
      sort: "last_played_desc",
    });
  });

  it("returns an empty object for invalid, empty, or non-object inputs", () => {
    assert.deepEqual(parseGamesPreferences(undefined), {});
    assert.deepEqual(parseGamesPreferences(null), {});
    assert.deepEqual(parseGamesPreferences(""), {});
    assert.deepEqual(parseGamesPreferences("{not-json"), {});
    assert.deepEqual(parseGamesPreferences("%E0%A4%A"), {});
    assert.deepEqual(parseGamesPreferences("[1,2,3]"), {});
    assert.deepEqual(parseGamesPreferences("null"), {});
    assert.deepEqual(parseGamesPreferences("42"), {});
  });
});

describe("formatAvg", () => {
  it("formats whole numbers without decimals and fractional values to 1 decimal", () => {
    assert.equal(formatAvg(0), "0");
    assert.equal(formatAvg(8), "8");
    assert.equal(formatAvg(10), "10");
    assert.equal(formatAvg(7.5), "7.5");
    assert.equal(formatAvg(8.26), "8.3");
    assert.equal(formatAvg(7.04), "7.0");
  });
});

describe("normalizeGameStatuses", () => {
  it("deduplicates, trims, filters invalid entries, and sorts alphabetically in Spanish", () => {
    const normalized = normalizeGameStatuses([
      { id: 2, name: "  Vuela alto  " },
      { id: 1, name: "Completado" },
      { id: 2, name: "Duplicado" },
      { id: 0, name: "Inválido" },
      { id: -3, name: "Negativo" },
      { id: 1.5, name: "Decimal" },
      { id: 3, name: "   " },
      null,
      "bad-entry",
      { id: 4, name: "Ánimo" },
    ]);

    assert.deepEqual(normalized, [
      { id: 4, name: "Ánimo" },
      { id: 1, name: "Completado" },
      { id: 2, name: "Vuela alto" },
    ]);
  });

  it("parses JSON strings and returns [] for invalid payloads", () => {
    assert.deepEqual(
      normalizeGameStatuses('[{"id":11,"name":"En progreso"}]'),
      [{ id: 11, name: "En progreso" }],
    );
    assert.deepEqual(normalizeGameStatuses("not-json"), []);
    assert.deepEqual(normalizeGameStatuses(null), []);
    assert.deepEqual(normalizeGameStatuses({ id: 1, name: "Completado" }), []);
  });
});

describe("parseIdList", () => {
  it("parses comma-separated strings and string arrays into deduplicated positive integers", () => {
    assert.deepEqual(parseIdList("1, 2,2, 3 ,0,-4,abc,1.5,,7"), [1, 2, 3, 7]);
    assert.deepEqual(parseIdList(["10,11", "11, 12"]), [10, 11, 12]);
    assert.deepEqual(parseIdList(""), []);
    assert.deepEqual(parseIdList(null), []);
    assert.deepEqual(parseIdList(undefined), []);
  });
});

describe("extractTwitchClipId", () => {
  it("extracts valid clip IDs from raw slugs and Twitch clip URLs", () => {
    const slug = "FunClipSlug123_abc-DEF";
    assert.equal(extractTwitchClipId(slug), slug);
    assert.equal(
      extractTwitchClipId(
        `  https://clips.twitch.tv/${slug}?tt_medium=clips  `,
      ),
      slug,
    );
    assert.equal(
      extractTwitchClipId(
        `https://www.twitch.tv/knekro/clip/${slug}?filter=clips`,
      ),
      slug,
    );
    assert.equal(
      extractTwitchClipId(`https://twitch.tv/knekro/CLIP/${slug}`),
      slug,
    );
    assert.equal(
      extractTwitchClipId(
        `https://clips.twitch.tv/embed?clip=${slug}&parent=knekro-hub.vercel.app`,
      ),
      slug,
    );
  });

  it("returns null for invalid, too-short, or non-clip inputs", () => {
    assert.equal(extractTwitchClipId(""), null);
    assert.equal(extractTwitchClipId("   "), null);
    assert.equal(extractTwitchClipId("short"), null);
    assert.equal(extractTwitchClipId("https://www.twitch.tv/knekro"), null);
    assert.equal(
      extractTwitchClipId("https://www.twitch.tv/videos/1234567890"),
      null,
    );
    assert.equal(extractTwitchClipId("https://example.com/not-a-clip"), null);
  });
});

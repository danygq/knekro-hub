import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getIgdbCoverVariant } from "../src/lib/images.ts";

describe("getIgdbCoverVariant", () => {
  it("converts t_cover_big IGDB URLs to t_cover_small", () => {
    assert.equal(
      getIgdbCoverVariant(
        "https://images.igdb.com/igdb/image/upload/t_cover_big/co1234.webp",
        "small",
      ),
      "https://images.igdb.com/igdb/image/upload/t_cover_small/co1234.webp",
    );
  });

  it("converts t_cover_small and t_cover_big_2x IGDB URLs cleanly", () => {
    assert.equal(
      getIgdbCoverVariant(
        "https://images.igdb.com/igdb/image/upload/t_cover_small/co1234.jpg",
        "big",
      ),
      "https://images.igdb.com/igdb/image/upload/t_cover_big/co1234.jpg",
    );

    assert.equal(
      getIgdbCoverVariant(
        "http://images.igdb.com/igdb/image/upload/t_cover_big_2x/co9999.png?v=1",
        "small",
      ),
      "http://images.igdb.com/igdb/image/upload/t_cover_small/co9999.png?v=1",
    );
  });

  it("passes non-IGDB and unrecognized IGDB URLs through unchanged", () => {
    const steamCover = "https://cdn2.steamgriddb.com/thumb/abc123.jpg";
    assert.equal(getIgdbCoverVariant(steamCover, "small"), steamCover);

    const unrecognizedIgdb =
      "https://images.igdb.com/igdb/image/upload/t_screenshot_med/sc1234.jpg";
    assert.equal(
      getIgdbCoverVariant(unrecognizedIgdb, "small"),
      unrecognizedIgdb,
    );
  });

  it("handles null, undefined, and empty strings safely", () => {
    assert.equal(getIgdbCoverVariant(null, "small"), null);
    assert.equal(getIgdbCoverVariant(undefined, "small"), null);
    assert.equal(getIgdbCoverVariant("", "small"), "");
    assert.equal(getIgdbCoverVariant("   ", "big"), "");
  });
});

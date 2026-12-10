import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseVoteValue } from "../src/lib/games/formatters.ts";
import { toMadridDateTimeString } from "../src/lib/time.ts";
import {
  computeVodBackfillMaxPages,
  scheduleMissingStreamVodsBackfill,
} from "../src/lib/twitch/vods.ts";

const VERCEL_REQ_CONTEXT_SYMBOL = Symbol.for("@vercel/request-context");

describe("parseVoteValue", () => {
  it("accepts null, undefined, 'null', and integer ratings 1..10", () => {
    assert.deepEqual(parseVoteValue(null), { valid: true, vote: null });
    assert.deepEqual(parseVoteValue(undefined), { valid: true, vote: null });
    assert.deepEqual(parseVoteValue("null"), { valid: true, vote: null });
    assert.deepEqual(parseVoteValue("1"), { valid: true, vote: 1 });
    assert.deepEqual(parseVoteValue("10"), { valid: true, vote: 10 });
    assert.deepEqual(parseVoteValue(" 7 "), { valid: true, vote: 7 });
    assert.deepEqual(parseVoteValue(8), { valid: true, vote: 8 });
  });

  it("rejects out-of-range, decimal, empty, and non-numeric inputs", () => {
    assert.deepEqual(parseVoteValue(""), { valid: false });
    assert.deepEqual(parseVoteValue("   "), { valid: false });
    assert.deepEqual(parseVoteValue("0"), { valid: false });
    assert.deepEqual(parseVoteValue("11"), { valid: false });
    assert.deepEqual(parseVoteValue("-3"), { valid: false });
    assert.deepEqual(parseVoteValue("8.5"), { valid: false });
    assert.deepEqual(parseVoteValue("abc"), { valid: false });
    assert.deepEqual(parseVoteValue(0), { valid: false });
    assert.deepEqual(parseVoteValue(11), { valid: false });
    assert.deepEqual(parseVoteValue(7.5), { valid: false });
  });
});

describe("computeVodBackfillMaxPages", () => {
  it("returns 1 when all candidates are live or younger than 14 days", () => {
    const now = Date.UTC(2026, 8, 20, 12, 0, 0);
    const fiveDaysAgo = toMadridDateTimeString(now - 5 * 24 * 60 * 60 * 1000);
    const twentyDaysAgo = toMadridDateTimeString(
      now - 20 * 24 * 60 * 60 * 1000,
    );

    assert.equal(
      computeVodBackfillMaxPages(
        [
          {
            id: 1,
            started_at: twentyDaysAgo,
            ended_at: null,
            twitch_id: "tw-live",
          },
          {
            id: 2,
            started_at: fiveDaysAgo,
            ended_at: toMadridDateTimeString(now - 4 * 24 * 60 * 60 * 1000),
            twitch_id: "tw-recent",
          },
        ],
        now,
      ),
      1,
    );
  });

  it("returns 3 when any finished candidate is 14 days old or older", () => {
    const now = Date.UTC(2026, 8, 20, 12, 0, 0);
    const fifteenDaysAgo = toMadridDateTimeString(
      now - 15 * 24 * 60 * 60 * 1000,
    );

    assert.equal(
      computeVodBackfillMaxPages(
        [
          {
            id: 1,
            started_at: fifteenDaysAgo,
            ended_at: toMadridDateTimeString(now - 14 * 24 * 60 * 60 * 1000),
            twitch_id: "tw-old",
          },
        ],
        now,
      ),
      3,
    );
  });
});

describe("scheduleMissingStreamVodsBackfill", () => {
  it("does not invoke waitUntil when no streams are eligible", () => {
    const g = globalThis as Record<symbol, unknown>;
    const previous = g[VERCEL_REQ_CONTEXT_SYMBOL];
    let waitUntilCalls = 0;

    g[VERCEL_REQ_CONTEXT_SYMBOL] = {
      get: () => ({
        waitUntil: () => {
          waitUntilCalls += 1;
        },
      }),
    };

    try {
      scheduleMissingStreamVodsBackfill([
        {
          id: 1,
          started_at: "2026-09-15 17:00:00",
          ended_at: "2026-09-15 20:00:00",
          twitch_id: "tw-1",
          vod_id: "existing-vod",
        },
        {
          id: 2,
          started_at: "2020-01-01 17:00:00",
          ended_at: "2020-01-01 20:00:00",
          twitch_id: "tw-expired",
          vod_id: null,
        },
      ]);
      assert.equal(waitUntilCalls, 0);
    } finally {
      if (previous === undefined) {
        delete g[VERCEL_REQ_CONTEXT_SYMBOL];
      } else {
        g[VERCEL_REQ_CONTEXT_SYMBOL] = previous;
      }
    }
  });

  it("schedules eligible streams via waitUntil without blocking", async () => {
    const g = globalThis as Record<symbol, unknown>;
    const previous = g[VERCEL_REQ_CONTEXT_SYMBOL];
    const scheduled: Promise<unknown>[] = [];

    g[VERCEL_REQ_CONTEXT_SYMBOL] = {
      get: () => ({
        waitUntil: (promise: Promise<unknown>) => {
          scheduled.push(promise);
        },
      }),
    };

    try {
      scheduleMissingStreamVodsBackfill([
        {
          id: 99,
          started_at: toMadridDateTimeString(),
          ended_at: null,
          twitch_id: "tw-eligible-live",
          vod_id: null,
        },
      ]);
      assert.equal(scheduled.length, 1);
      await scheduled[0];
    } finally {
      if (previous === undefined) {
        delete g[VERCEL_REQ_CONTEXT_SYMBOL];
      } else {
        g[VERCEL_REQ_CONTEXT_SYMBOL] = previous;
      }
    }
  });
});

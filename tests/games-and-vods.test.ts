import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseVoteValue } from "../src/lib/games/formatters.ts";
import { toMadridDateTimeString } from "../src/lib/time.ts";
import {
  collectVodIdsToVerify,
  computeVodBackfillMaxPages,
  isStreamVodWatchable,
  planVodAvailabilitySync,
  resolveWatchableVodId,
  scheduleMissingStreamVodsBackfill,
  type StreamVodSyncRow,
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

describe("VOD availability guards", () => {
  it("enforces vod_id, vodAvailable flag, and 60-day boundary on finished streams", () => {
    const nowMs = Date.UTC(2026, 11, 11, 12, 0, 0);
    const exactly60DaysAgo = toMadridDateTimeString(
      nowMs - 60 * 24 * 60 * 60 * 1000,
    );
    const over60DaysAgo = toMadridDateTimeString(
      nowMs - (60 * 24 * 60 * 60 * 1000 + 60 * 1000),
    );

    assert.equal(
      isStreamVodWatchable({
        vodId: "vod-ok",
        vodAvailable: true,
        startedAt: exactly60DaysAgo,
        endedAt: toMadridDateTimeString(nowMs - 59 * 24 * 60 * 60 * 1000),
        nowMs,
      }),
      true,
    );
    assert.equal(
      resolveWatchableVodId({
        vodId: "vod-ok",
        vodAvailable: true,
        startedAt: exactly60DaysAgo,
        endedAt: toMadridDateTimeString(nowMs - 59 * 24 * 60 * 60 * 1000),
        nowMs,
      }),
      "vod-ok",
    );

    assert.equal(
      isStreamVodWatchable({
        vodId: "vod-expired",
        vodAvailable: true,
        startedAt: over60DaysAgo,
        endedAt: toMadridDateTimeString(nowMs - 60 * 24 * 60 * 60 * 1000),
        nowMs,
      }),
      false,
    );
    assert.equal(
      resolveWatchableVodId({
        vodId: "vod-dmca",
        vodAvailable: false,
        startedAt: toMadridDateTimeString(nowMs - 2 * 24 * 60 * 60 * 1000),
        endedAt: toMadridDateTimeString(nowMs - 2 * 24 * 60 * 60 * 1000),
        nowMs,
      }),
      null,
    );
    assert.equal(
      isStreamVodWatchable({
        vodId: "vod-live",
        vodAvailable: true,
        startedAt: over60DaysAgo,
        endedAt: null,
        isLive: true,
        nowMs,
      }),
      true,
    );
  });
});

describe("VOD sync planners", () => {
  it("collectVodIdsToVerify checks missing available VODs and recent unavailable VODs (or all with recheckAllUnavailable)", () => {
    const nowMs = Date.UTC(2026, 11, 11, 12, 0, 0);
    const recentDate = toMadridDateTimeString(nowMs - 10 * 24 * 60 * 60 * 1000);
    const oldDate = toMadridDateTimeString(nowMs - 90 * 24 * 60 * 60 * 1000);

    const streams: StreamVodSyncRow[] = [
      {
        id: 1,
        started_at: recentDate,
        ended_at: recentDate,
        twitch_id: "tw-1",
        vod_id: "vod-in-archive",
        vod_available: true,
      },
      {
        id: 2,
        started_at: recentDate,
        ended_at: recentDate,
        twitch_id: "tw-2",
        vod_id: "vod-missing-archive",
        vod_available: true,
      },
      {
        id: 3,
        started_at: recentDate,
        ended_at: null,
        twitch_id: "tw-3",
        vod_id: "vod-live-not-archived-yet",
        vod_available: true,
      },
      {
        id: 4,
        started_at: recentDate,
        ended_at: recentDate,
        twitch_id: "tw-4",
        vod_id: "vod-recent-unavailable",
        vod_available: false,
      },
      {
        id: 5,
        started_at: oldDate,
        ended_at: oldDate,
        twitch_id: "tw-5",
        vod_id: "vod-old-unavailable",
        vod_available: false,
      },
    ];

    const activeArchiveIds = new Set(["vod-in-archive"]);

    assert.deepEqual(
      collectVodIdsToVerify(streams, activeArchiveIds, { nowMs }),
      ["vod-missing-archive", "vod-recent-unavailable"],
    );
    assert.deepEqual(
      collectVodIdsToVerify(streams, activeArchiveIds, {
        recheckAllUnavailable: true,
        nowMs,
      }),
      ["vod-missing-archive", "vod-recent-unavailable", "vod-old-unavailable"],
    );
  });

  it("planVodAvailabilitySync marks deleted VODs unavailable, skips live streams, restores re-enabled VODs, and backfills missing vod_ids", () => {
    const streams: StreamVodSyncRow[] = [
      {
        id: 1,
        started_at: "2026-10-02 17:00:00",
        ended_at: "2026-10-02 20:00:00",
        twitch_id: "tw-1",
        vod_id: "vod-deleted",
        vod_available: true,
      },
      {
        id: 2,
        started_at: "2026-12-11 11:00:00",
        ended_at: null,
        twitch_id: "tw-2",
        vod_id: "vod-live",
        vod_available: true,
      },
      {
        id: 3,
        started_at: "2026-12-05 17:00:00",
        ended_at: "2026-12-05 20:00:00",
        twitch_id: "tw-3",
        vod_id: "vod-restored",
        vod_available: false,
      },
      {
        id: 4,
        started_at: "2026-12-10 17:00:00",
        ended_at: "2026-12-10 20:00:00",
        twitch_id: "tw-4",
        vod_id: null,
        vod_available: true,
      },
    ];

    const plan = planVodAvailabilitySync(
      streams,
      [{ id: "vod-4", stream_id: "tw-4" }],
      new Set(["vod-restored", "vod-4"]),
    );

    assert.deepEqual(plan.toMarkUnavailable, [1]);
    assert.deepEqual(plan.toMarkAvailable, [3]);
    assert.deepEqual(plan.toBackfill, [{ id: 4, vodId: "vod-4" }]);
  });
});

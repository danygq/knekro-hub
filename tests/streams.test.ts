import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  calculateActivitySegments,
  calculateMonthlyGameRankings,
  mapRawStream,
} from "../src/lib/streams.ts";
import { isIgnoredTwitchCategory } from "../src/lib/twitch/constants.ts";
import { toMadridDateTimeString } from "../src/lib/time.ts";
import type {
  CalendarMonthData,
  RawStreamActivity,
  StreamWithActivities,
} from "../src/types/streams.ts";

function makeActivity(
  overrides: Partial<RawStreamActivity> = {},
): RawStreamActivity {
  return {
    id: 1,
    event_timestamp: "2026-09-15 17:00:00",
    category_id: "512953",
    category_name: "ELDEN RING",
    game_id: 101,
    game_name: "Elden Ring",
    cover_url: "https://example.com/elden.webp",
    avg_vote: 9.2,
    status_names: ["Completado"],
    ...overrides,
  };
}

function makeStream(
  overrides: Partial<StreamWithActivities> = {},
): StreamWithActivities {
  return {
    id: 1,
    started_at: "2026-09-15 17:00:00",
    ended_at: "2026-09-15 20:00:00",
    twitch_id: "tw-1",
    vod_id: "999001",
    vod_available: true,
    twitch_url: "https://www.twitch.tv/videos/999001",
    start_time_text: "17:00",
    end_time_text: "20:00",
    spans_next_day: false,
    total_duration_text: "3 h",
    is_live: false,
    segments: [],
    ...overrides,
  };
}

describe("calculateActivitySegments", () => {
  it("returns a single fallback segment for an ended stream with no activities", () => {
    const segments = calculateActivitySegments(
      "2026-09-15 17:00:00",
      "2026-09-15 19:30:00",
      [],
      "123456",
      { nowMs: Date.UTC(2026, 8, 20, 12, 0, 0) },
    );

    assert.equal(segments.length, 1);
    assert.deepEqual(segments[0], {
      id: 0,
      category_id: "0",
      category_name: "Directo en Twitch",
      start_time: "17:00",
      end_time: "19:30",
      duration_text: "2 h 30 min",
      duration_seconds: 9000,
      offset_seconds: 0,
      twitch_url: "https://www.twitch.tv/videos/123456",
      is_current: false,
      game_id: null,
      game_name: null,
      cover_url: null,
      avg_vote: null,
      status_names: [],
    });
  });

  it("handles an empty live stream using Madrid wall-clock time", () => {
    const startedAt = toMadridDateTimeString(Date.now() - 30 * 60 * 1000);
    const segments = calculateActivitySegments(startedAt, null, [], null);

    assert.equal(segments.length, 1);
    assert.equal(segments[0].category_name, "Directo en Twitch");
    assert.equal(segments[0].end_time, "En curso");
    assert.equal(segments[0].is_current, true);
    assert.equal(segments[0].offset_seconds, 0);
    assert.equal(segments[0].twitch_url, "https://www.twitch.tv/knekro");
    assert.ok(
      segments[0].duration_seconds >= 1790 &&
        segments[0].duration_seconds <= 1810,
      `expected ~1800s, got ${segments[0].duration_seconds}`,
    );
  });

  it("computes consecutive offsets, VOD ?t= URLs, and status normalization", () => {
    const activities: RawStreamActivity[] = [
      makeActivity({
        id: 10,
        event_timestamp: "2026-09-15 17:00:00",
        category_id: "509658",
        category_name: "Just Chatting",
        game_id: null,
        game_name: null,
        cover_url: null,
        avg_vote: null,
        status_names: null,
      }),
      makeActivity({
        id: 11,
        event_timestamp: "2026-09-15 18:30:00",
        category_id: "512953",
        category_name: "ELDEN RING",
        game_id: 42,
        game_name: "Elden Ring",
        avg_vote: 9.5,
        status_names: undefined,
        status_name: "En progreso",
      }),
    ];

    const segments = calculateActivitySegments(
      "2026-09-15 17:00:00",
      "2026-09-15 21:00:00",
      activities,
      "555777",
      { nowMs: Date.UTC(2026, 8, 20, 12, 0, 0) },
    );

    assert.equal(segments.length, 2);

    assert.equal(segments[0].start_time, "17:00");
    assert.equal(segments[0].end_time, "18:30");
    assert.equal(segments[0].duration_seconds, 5400);
    assert.equal(segments[0].offset_seconds, 0);
    assert.equal(segments[0].twitch_url, "https://www.twitch.tv/videos/555777");
    assert.equal(segments[0].is_current, false);
    assert.deepEqual(segments[0].status_names, []);

    assert.equal(segments[1].start_time, "18:30");
    assert.equal(segments[1].end_time, "21:00");
    assert.equal(segments[1].duration_seconds, 9000);
    assert.equal(segments[1].offset_seconds, 5400);
    assert.equal(
      segments[1].twitch_url,
      "https://www.twitch.tv/videos/555777?t=1h30m0s",
    );
    assert.equal(segments[1].game_id, 42);
    assert.equal(segments[1].avg_vote, 9.5);
    assert.deepEqual(segments[1].status_names, ["En progreso"]);
  });

  it("computes offsets and durations accurately across midnight (overnight streams)", () => {
    const activities: RawStreamActivity[] = [
      makeActivity({
        id: 20,
        event_timestamp: "2026-09-15 22:00:00",
        game_id: 1,
      }),
      makeActivity({
        id: 21,
        event_timestamp: "2026-09-16 00:30:00",
        game_id: 2,
      }),
    ];

    const segments = calculateActivitySegments(
      "2026-09-15 22:00:00",
      "2026-09-16 02:00:00",
      activities,
      null,
    );

    assert.equal(segments[0].duration_seconds, 9000);
    assert.equal(segments[0].offset_seconds, 0);
    assert.equal(segments[0].twitch_url, null);

    assert.equal(segments[1].start_time, "00:30");
    assert.equal(segments[1].end_time, "02:00");
    assert.equal(segments[1].duration_seconds, 5400);
    assert.equal(segments[1].offset_seconds, 9000);
  });

  it("marks only the final segment as current on a live multi-activity stream", () => {
    const startMs = Date.now() - 20 * 60 * 1000;
    const switchMs = Date.now() - 5 * 60 * 1000;
    const startedAt = toMadridDateTimeString(startMs);
    const switchedAt = toMadridDateTimeString(switchMs);

    const segments = calculateActivitySegments(
      startedAt,
      null,
      [
        makeActivity({ id: 30, event_timestamp: startedAt, game_id: 1 }),
        makeActivity({ id: 31, event_timestamp: switchedAt, game_id: 2 }),
      ],
      null,
    );

    assert.equal(segments[0].is_current, false);
    assert.equal(segments[0].twitch_url, null);
    assert.ok(
      segments[0].duration_seconds >= 890 &&
        segments[0].duration_seconds <= 910,
    );

    assert.equal(segments[1].is_current, true);
    assert.equal(segments[1].end_time, "En curso");
    assert.equal(segments[1].twitch_url, "https://www.twitch.tv/knekro");
    assert.ok(
      segments[1].duration_seconds >= 290 &&
        segments[1].duration_seconds <= 310,
    );
  });

  it("hides segment twitch_url when vodAvailable is false or finished stream exceeds 60 days", () => {
    const hiddenByFlag = calculateActivitySegments(
      "2026-09-15 17:00:00",
      "2026-09-15 19:00:00",
      [makeActivity()],
      "555777",
      { vodAvailable: false, nowMs: Date.UTC(2026, 8, 20, 12, 0, 0) },
    );
    assert.equal(hiddenByFlag[0].twitch_url, null);

    const hiddenByAge = calculateActivitySegments(
      "2026-10-02 16:54:02",
      "2026-10-02 21:00:00",
      [makeActivity({ event_timestamp: "2026-10-02 16:54:02" })],
      "2889821215",
      { vodAvailable: true, nowMs: Date.UTC(2026, 11, 11, 12, 0, 0) },
    );
    assert.equal(hiddenByAge[0].twitch_url, null);
  });
});

describe("mapRawStream", () => {
  it("hides twitch_url on stream and segments when vod_available is false while preserving vod_id", () => {
    const nowMs = Date.UTC(2026, 11, 11, 12, 0, 0);
    const stream = mapRawStream(
      {
        id: 50,
        started_at: "2026-12-08 17:00:00",
        ended_at: "2026-12-08 20:00:00",
        twitch_id: "tw-50",
        vod_id: "2950000001",
        vod_available: false,
        activities: [
          makeActivity({ event_timestamp: "2026-12-08 17:00:00" }),
          makeActivity({ id: 2, event_timestamp: "2026-12-08 18:30:00" }),
        ],
      },
      nowMs,
    );

    assert.equal(stream.vod_id, "2950000001");
    assert.equal(stream.vod_available, false);
    assert.equal(stream.twitch_url, null);
    assert.equal(stream.segments[0].twitch_url, null);
    assert.equal(stream.segments[1].twitch_url, null);
  });

  it("hides twitch_url on stream and segments when finished stream is older than 60 days even if vod_available is true", () => {
    const nowMs = Date.UTC(2026, 11, 11, 12, 0, 0);
    const stream = mapRawStream(
      {
        id: 21,
        started_at: "2026-10-02 16:54:02",
        ended_at: "2026-10-02 20:30:00",
        twitch_id: "tw-21",
        vod_id: "2889821215",
        vod_available: true,
        activities: [makeActivity({ event_timestamp: "2026-10-02 16:54:02" })],
      },
      nowMs,
    );

    assert.equal(stream.vod_id, "2889821215");
    assert.equal(stream.twitch_url, null);
    assert.equal(stream.segments[0].twitch_url, null);
  });

  it("keeps live channel fallback URL when a live stream has vod_available false", () => {
    const nowMs = Date.UTC(2026, 11, 11, 12, 0, 0);
    const startedAt = toMadridDateTimeString(nowMs - 15 * 60 * 1000);
    const stream = mapRawStream(
      {
        id: 99,
        started_at: startedAt,
        ended_at: null,
        twitch_id: "tw-99",
        vod_id: "2999999999",
        vod_available: false,
        activities: [makeActivity({ event_timestamp: startedAt })],
      },
      nowMs,
    );

    assert.equal(stream.is_live, true);
    assert.equal(stream.twitch_url, "https://www.twitch.tv/knekro");
    assert.equal(stream.segments[0].twitch_url, "https://www.twitch.tv/knekro");
  });
});

describe("calculateMonthlyGameRankings", () => {
  it("excludes calendar padding days, unlinked segments, and ignored Twitch categories", () => {
    const monthData: CalendarMonthData = {
      year: 2026,
      month: 9,
      monthName: "Septiembre 2026",
      prevMonth: "2026-08",
      nextMonth: "2026-10",
      currentMonthStr: "2026-09",
      days: [
        {
          dateStr: "2026-08-31",
          dayNumber: 31,
          isCurrentMonth: false,
          isToday: false,
          isFuture: false,
          streams: [
            makeStream({
              id: 1,
              segments: [
                {
                  id: 1,
                  category_id: "100",
                  category_name: "Padding Game",
                  start_time: "17:00",
                  end_time: "22:00",
                  duration_text: "5 h",
                  duration_seconds: 18000,
                  offset_seconds: 0,
                  twitch_url: null,
                  is_current: false,
                  game_id: 999,
                  game_name: "Padding Game",
                  cover_url: null,
                  avg_vote: null,
                  status_names: [],
                },
              ],
            }),
          ],
        },
        {
          dateStr: "2026-09-01",
          dayNumber: 1,
          isCurrentMonth: true,
          isToday: false,
          isFuture: false,
          streams: [
            makeStream({
              id: 2,
              segments: [
                {
                  id: 2,
                  category_id: "509658", // Just Chatting (ignored even if game_id exists)
                  category_name: "Just Chatting",
                  start_time: "17:00",
                  end_time: "19:00",
                  duration_text: "2 h",
                  duration_seconds: 7200,
                  offset_seconds: 0,
                  twitch_url: null,
                  is_current: false,
                  game_id: 500,
                  game_name: "Just Chatting",
                  cover_url: null,
                  avg_vote: null,
                  status_names: [],
                },
                {
                  id: 3,
                  category_id: "777",
                  category_name: "Unknown",
                  start_time: "19:00",
                  end_time: "20:00",
                  duration_text: "1 h",
                  duration_seconds: 3600,
                  offset_seconds: 7200,
                  twitch_url: null,
                  is_current: false,
                  game_id: null,
                  game_name: null,
                  cover_url: null,
                  avg_vote: null,
                  status_names: [],
                },
                {
                  id: 4,
                  category_id: "111",
                  category_name: "Alpha Game",
                  start_time: "20:00",
                  end_time: "21:00",
                  duration_text: "1 h",
                  duration_seconds: 3600,
                  offset_seconds: 10800,
                  twitch_url: null,
                  is_current: false,
                  game_id: 10,
                  game_name: "Alpha Game",
                  cover_url: null,
                  avg_vote: null,
                  status_names: [],
                },
                {
                  id: 5,
                  category_id: "111",
                  category_name: "Alpha Game",
                  start_time: "21:00",
                  end_time: "22:00",
                  duration_text: "1 h",
                  duration_seconds: 3600,
                  offset_seconds: 14400,
                  twitch_url: null,
                  is_current: false,
                  game_id: 10,
                  game_name: "Alpha Game",
                  cover_url: "https://example.com/alpha.webp",
                  avg_vote: 8.5,
                  status_names: ["Completado"],
                },
              ],
            }),
          ],
        },
        {
          dateStr: "2026-09-02",
          dayNumber: 2,
          isCurrentMonth: true,
          isToday: false,
          isFuture: false,
          streams: [
            makeStream({
              id: 3,
              segments: [
                {
                  id: 6,
                  category_id: "222",
                  category_name: "Beta Game",
                  start_time: "17:00",
                  end_time: "19:00",
                  duration_text: "2 h",
                  duration_seconds: 7200,
                  offset_seconds: 0,
                  twitch_url: null,
                  is_current: false,
                  game_id: 20,
                  game_name: "Beta Game",
                  cover_url: null,
                  avg_vote: 7,
                  status_names: [],
                },
              ],
            }),
            makeStream({
              id: 4,
              segments: [
                {
                  id: 7,
                  category_id: "333",
                  category_name: "Gamma Game",
                  start_time: "20:00",
                  end_time: "21:00",
                  duration_text: "1 h",
                  duration_seconds: 3600,
                  offset_seconds: 0,
                  twitch_url: null,
                  is_current: false,
                  game_id: 30,
                  game_name: "Gamma Game",
                  cover_url: null,
                  avg_vote: null,
                  status_names: [],
                },
              ],
            }),
            makeStream({
              id: 5,
              segments: [
                {
                  id: 8,
                  category_id: "333",
                  category_name: "Gamma Game",
                  start_time: "22:00",
                  end_time: "23:00",
                  duration_text: "1 h",
                  duration_seconds: 3600,
                  offset_seconds: 0,
                  twitch_url: null,
                  is_current: false,
                  game_id: 30,
                  game_name: "Gamma Game",
                  cover_url: null,
                  avg_vote: null,
                  status_names: [],
                },
              ],
            }),
          ],
        },
      ],
    };

    const rankings = calculateMonthlyGameRankings(monthData);

    assert.equal(rankings.length, 3);
    // All 3 played 7200s total; Gamma has 2 streams (rank 1), Alpha & Beta have 1 stream -> sorted alphabetically
    assert.deepEqual(
      rankings.map((r) => ({
        game_id: r.game_id,
        rank: r.rank,
        stream_count: r.stream_count,
        total_duration_seconds: r.total_duration_seconds,
      })),
      [
        {
          game_id: 30,
          rank: 1,
          stream_count: 2,
          total_duration_seconds: 7200,
        },
        {
          game_id: 10,
          rank: 2,
          stream_count: 1,
          total_duration_seconds: 7200,
        },
        {
          game_id: 20,
          rank: 3,
          stream_count: 1,
          total_duration_seconds: 7200,
        },
      ],
    );

    // Alpha Game backfilled metadata from its second segment in the same stream
    assert.equal(rankings[1].cover_url, "https://example.com/alpha.webp");
    assert.equal(rankings[1].avg_vote, 8.5);
    assert.deepEqual(rankings[1].status_names, ["Completado"]);
    assert.equal(rankings[1].total_duration_text, "2 h");
  });

  it("also excludes custom excludedCategoryIds passed from twitch_categories", () => {
    const monthData: CalendarMonthData = {
      year: 2026,
      month: 9,
      monthName: "Septiembre 2026",
      prevMonth: "2026-08",
      nextMonth: "2026-10",
      currentMonthStr: "2026-09",
      days: [
        {
          dateStr: "2026-09-01",
          dayNumber: 1,
          isCurrentMonth: true,
          isToday: false,
          isFuture: false,
          streams: [
            makeStream({
              id: 1,
              segments: [
                {
                  id: 1,
                  category_id: "999888777",
                  category_name: "Dynamic Event",
                  start_time: "17:00",
                  end_time: "19:00",
                  duration_text: "2 h",
                  duration_seconds: 7200,
                  offset_seconds: 0,
                  twitch_url: null,
                  is_current: false,
                  game_id: 501,
                  game_name: "Dynamic Event",
                  cover_url: null,
                  avg_vote: null,
                  status_names: [],
                },
                {
                  id: 2,
                  category_id: "512953",
                  category_name: "ELDEN RING",
                  start_time: "19:00",
                  end_time: "20:00",
                  duration_text: "1 h",
                  duration_seconds: 3600,
                  offset_seconds: 7200,
                  twitch_url: null,
                  is_current: false,
                  game_id: 101,
                  game_name: "Elden Ring",
                  cover_url: null,
                  avg_vote: null,
                  status_names: [],
                },
              ],
            }),
          ],
        },
      ],
    };

    const rankings = calculateMonthlyGameRankings(
      monthData,
      new Set(["999888777"]),
    );
    assert.equal(rankings.length, 1);
    assert.equal(rankings[0].game_id, 101);
  });

  it("returns an empty array when monthData has no days", () => {
    const emptyMonth: CalendarMonthData = {
      year: 2026,
      month: 9,
      monthName: "Septiembre 2026",
      prevMonth: "2026-08",
      nextMonth: "2026-10",
      currentMonthStr: "2026-09",
      days: [],
    };
    assert.deepEqual(calculateMonthlyGameRankings(emptyMonth), []);
  });
});

describe("isIgnoredTwitchCategory", () => {
  it("identifies excluded categories including The Game Awards, Summer Game Fest, La Velada, and Just Chatting", () => {
    assert.equal(isIgnoredTwitchCategory("1879354110"), true);
    assert.equal(isIgnoredTwitchCategory(" 1879354110 "), true);
    assert.equal(isIgnoredTwitchCategory("2091334386"), true);
    assert.equal(isIgnoredTwitchCategory("940764735"), true);
    assert.equal(isIgnoredTwitchCategory("509658"), true);
  });

  it("returns false for real games and empty values", () => {
    assert.equal(isIgnoredTwitchCategory("512953"), false);
    assert.equal(isIgnoredTwitchCategory(""), false);
    assert.equal(isIgnoredTwitchCategory(null), false);
    assert.equal(isIgnoredTwitchCategory(undefined), false);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatStreamDuration,
  formatTwitchVodTimestamp,
  formatVodOffsetClock,
  getCalendarMonthBounds,
  getStreamMadridEpoch,
  madridDateTimeToUtcIso,
  toMadridDateTimeString,
} from "../src/lib/time.ts";

describe("toMadridDateTimeString", () => {
  it("formats UTC timestamps in winter CET (+01:00)", () => {
    assert.equal(
      toMadridDateTimeString("2026-01-15T16:30:00Z"),
      "2026-01-15 17:30:00",
    );
  });

  it("formats UTC timestamps in summer CEST (+02:00)", () => {
    assert.equal(
      toMadridDateTimeString("2026-07-15T16:30:00Z"),
      "2026-07-15 18:30:00",
    );
  });

  it("handles midnight rollovers across CET and CEST", () => {
    assert.equal(
      toMadridDateTimeString("2026-01-14T23:00:00Z"),
      "2026-01-15 00:00:00",
    );
    assert.equal(
      toMadridDateTimeString("2026-07-14T22:00:00Z"),
      "2026-07-15 00:00:00",
    );
  });

  it("accepts Date instances and epoch milliseconds", () => {
    const utcMs = Date.UTC(2026, 0, 15, 16, 30, 0);
    assert.equal(
      toMadridDateTimeString(new Date(utcMs)),
      "2026-01-15 17:30:00",
    );
    assert.equal(toMadridDateTimeString(utcMs), "2026-01-15 17:30:00");
  });
});

describe("getStreamMadridEpoch", () => {
  it("parses space-separated and ISO Madrid timestamp strings", () => {
    const expected = Date.UTC(2026, 8, 15, 17, 36, 45);
    assert.equal(getStreamMadridEpoch("2026-09-15 17:36:45"), expected);
    assert.equal(getStreamMadridEpoch("2026-09-15T17:36:45"), expected);
    assert.equal(getStreamMadridEpoch("  2026-09-15 17:36:45  "), expected);
  });

  it("defaults omitted seconds to 00", () => {
    assert.equal(
      getStreamMadridEpoch("2026-09-15 17:36"),
      Date.UTC(2026, 8, 15, 17, 36, 0),
    );
  });

  it("converts Date instances using Europe/Madrid wall-clock time", () => {
    const summerDate = new Date("2026-07-15T16:30:00Z");
    assert.equal(
      getStreamMadridEpoch(summerDate),
      Date.UTC(2026, 6, 15, 18, 30, 0),
    );
  });

  it("returns null for empty, invalid, or unparseable inputs", () => {
    assert.equal(getStreamMadridEpoch(null), null);
    assert.equal(getStreamMadridEpoch(undefined), null);
    assert.equal(getStreamMadridEpoch(""), null);
    assert.equal(getStreamMadridEpoch("not-a-date"), null);
    assert.equal(getStreamMadridEpoch(new Date("invalid")), null);
  });
});

describe("formatStreamDuration", () => {
  it("formats hours and minutes, exact hours, minutes only, and seconds only", () => {
    assert.equal(
      formatStreamDuration("2026-09-15 17:00:00", "2026-09-16 00:01:00"),
      "7 h 1 min",
    );
    assert.equal(
      formatStreamDuration("2026-09-15 17:00:00", "2026-09-15 19:00:00"),
      "2 h",
    );
    assert.equal(
      formatStreamDuration("2026-09-15 17:00:00", "2026-09-15 17:45:00"),
      "45 min",
    );
    assert.equal(
      formatStreamDuration("2026-09-15 17:00:00", "2026-09-15 17:00:30"),
      "30 secs",
    );
    assert.equal(
      formatStreamDuration("2026-09-15 17:00:00", "2026-09-15 17:00:00"),
      "0 min",
    );
  });

  it("returns '--' when startedAt is missing or endedAt precedes startedAt", () => {
    assert.equal(formatStreamDuration(null, "2026-09-15 18:00:00"), "--");
    assert.equal(formatStreamDuration(undefined, "2026-09-15 18:00:00"), "--");
    assert.equal(
      formatStreamDuration("2026-09-15 19:00:00", "2026-09-15 18:00:00"),
      "--",
    );
  });
});

describe("formatTwitchVodTimestamp", () => {
  it("returns null for zero, negative, or non-finite values", () => {
    assert.equal(formatTwitchVodTimestamp(0), null);
    assert.equal(formatTwitchVodTimestamp(-15), null);
    assert.equal(formatTwitchVodTimestamp(Number.NaN), null);
    assert.equal(formatTwitchVodTimestamp(Number.POSITIVE_INFINITY), null);
  });

  it("formats seconds, minutes, and hours in Twitch ?t= format", () => {
    assert.equal(formatTwitchVodTimestamp(45), "45s");
    assert.equal(formatTwitchVodTimestamp(45.9), "45s");
    assert.equal(formatTwitchVodTimestamp(90), "1m30s");
    assert.equal(formatTwitchVodTimestamp(3600), "1h0m0s");
    assert.equal(formatTwitchVodTimestamp(5025), "1h23m45s");
  });
});

describe("formatVodOffsetClock", () => {
  it("returns 00:00 for zero, negative, or non-finite values", () => {
    assert.equal(formatVodOffsetClock(0), "00:00");
    assert.equal(formatVodOffsetClock(-1), "00:00");
    assert.equal(formatVodOffsetClock(Number.NaN), "00:00");
    assert.equal(formatVodOffsetClock(Number.POSITIVE_INFINITY), "00:00");
  });

  it("formats MM:SS under an hour and H:MM:SS for one hour or more", () => {
    assert.equal(formatVodOffsetClock(45), "00:45");
    assert.equal(formatVodOffsetClock(2502), "41:42");
    assert.equal(formatVodOffsetClock(3600), "1:00:00");
    assert.equal(formatVodOffsetClock(12483), "3:28:03");
  });
});

describe("getCalendarMonthBounds", () => {
  it("computes Monday-aligned bounds for a month starting on Monday", () => {
    assert.deepEqual(getCalendarMonthBounds(2026, 6), {
      startDateStr: "2026-06-01",
      endDateStr: "2026-07-05",
      firstDayOfMonthStr: "2026-06-01",
      lastDayOfMonthStr: "2026-06-30",
    });
  });

  it("computes Monday-aligned bounds when the 1st falls on Sunday", () => {
    assert.deepEqual(getCalendarMonthBounds(2026, 2), {
      startDateStr: "2026-01-26",
      endDateStr: "2026-03-01",
      firstDayOfMonthStr: "2026-02-01",
      lastDayOfMonthStr: "2026-02-28",
    });
  });

  it("handles leap-year February and December year boundaries", () => {
    assert.deepEqual(getCalendarMonthBounds(2024, 2), {
      startDateStr: "2024-01-29",
      endDateStr: "2024-03-03",
      firstDayOfMonthStr: "2024-02-01",
      lastDayOfMonthStr: "2024-02-29",
    });
    assert.deepEqual(getCalendarMonthBounds(2026, 12), {
      startDateStr: "2026-11-30",
      endDateStr: "2027-01-03",
      firstDayOfMonthStr: "2026-12-01",
      lastDayOfMonthStr: "2026-12-31",
    });
  });
});

describe("madridDateTimeToUtcIso", () => {
  it("converts winter CET (+01:00) naive wall-clock timestamps to UTC ISO", () => {
    assert.equal(
      madridDateTimeToUtcIso("2026-01-15 17:30:00"),
      "2026-01-15T16:30:00.000Z",
    );
    assert.equal(
      madridDateTimeToUtcIso("2026-01-15 00:00:00"),
      "2026-01-14T23:00:00.000Z",
    );
  });

  it("converts summer CEST (+02:00) naive wall-clock timestamps to UTC ISO", () => {
    assert.equal(
      madridDateTimeToUtcIso("2026-07-15 18:30:00"),
      "2026-07-15T16:30:00.000Z",
    );
    assert.equal(
      madridDateTimeToUtcIso("2026-07-15 00:00:00"),
      "2026-07-14T22:00:00.000Z",
    );
  });

  it("handles spring-forward and fall-back DST transitions accurately", () => {
    assert.equal(
      madridDateTimeToUtcIso("2026-03-29 01:30:00"),
      "2026-03-29T00:30:00.000Z",
    );
    assert.equal(
      madridDateTimeToUtcIso("2026-03-29 03:30:00"),
      "2026-03-29T01:30:00.000Z",
    );
    assert.equal(
      madridDateTimeToUtcIso("2026-10-25 01:30:00"),
      "2026-10-24T23:30:00.000Z",
    );
    assert.equal(
      madridDateTimeToUtcIso("2026-10-25 03:30:00"),
      "2026-10-25T02:30:00.000Z",
    );
  });

  it("normalizes already timezone-aware timestamptz strings without double-shifting", () => {
    assert.equal(
      madridDateTimeToUtcIso("2026-09-15T15:30:00.123456+00:00"),
      "2026-09-15T15:30:00.123Z",
    );
    assert.equal(
      madridDateTimeToUtcIso("2026-09-15 15:30:00+00"),
      "2026-09-15T15:30:00.000Z",
    );
    assert.equal(
      madridDateTimeToUtcIso("2026-09-15T17:30:00+02:00"),
      "2026-09-15T15:30:00.000Z",
    );
  });

  it("returns null for empty, invalid, or overflowing dates", () => {
    assert.equal(madridDateTimeToUtcIso(null), null);
    assert.equal(madridDateTimeToUtcIso(undefined), null);
    assert.equal(madridDateTimeToUtcIso(""), null);
    assert.equal(madridDateTimeToUtcIso("2026-02-30 12:00:00"), null);
    assert.equal(madridDateTimeToUtcIso("not-a-date"), null);
  });
});

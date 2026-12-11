import crypto from "node:crypto";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CLIP_COOLDOWN_HOURS,
  buildClipUpsertPayload,
  computeClipEligibility,
  computeVodDuplicateAssignments,
  type ClipClusterInput,
  type ClipEligibilityInput,
} from "../src/lib/twitch/clips.ts";
import { parseCategoryIdList } from "../src/lib/clips.ts";
import type { HelixClipItem } from "../src/lib/twitch/helix.ts";
import { verifyTwitchSignature } from "../src/lib/twitch/verify-signature.ts";

function makeClusterClip(
  overrides: Partial<ClipClusterInput> & { id: number },
): ClipClusterInput {
  return {
    video_id: "vod-1",
    vod_offset: 100,
    view_count: 50,
    is_featured: false,
    curated_state: "auto",
    clip_created_at: "2026-09-15T18:00:00Z",
    ...overrides,
  };
}

function makeEligibilityClip(
  overrides: Partial<ClipEligibilityInput> & { id: number },
): ClipEligibilityInput {
  return {
    clip_created_at: "2026-09-10T12:00:00Z",
    view_count: 100,
    is_featured: false,
    duplicate_of_id: null,
    ...overrides,
  };
}

function signWebhook(
  secret: string,
  messageId: string,
  messageTimestamp: string,
  rawBody: string,
): string {
  return (
    "sha256=" +
    crypto
      .createHmac("sha256", secret)
      .update(messageId + messageTimestamp + rawBody)
      .digest("hex")
  );
}

describe("computeVodDuplicateAssignments", () => {
  it("clusters clips on the same video within ±45s and keeps clips at >45s separate", () => {
    const assignments = computeVodDuplicateAssignments([
      makeClusterClip({ id: 1, vod_offset: 100, view_count: 250 }),
      makeClusterClip({ id: 2, vod_offset: 145, view_count: 80 }), // boundary: +45s
      makeClusterClip({ id: 3, vod_offset: 55, view_count: 60 }), // boundary: -45s
      makeClusterClip({ id: 4, vod_offset: 146, view_count: 40 }), // +46s -> standalone
    ]);

    assert.deepEqual(assignments.get(1), {
      duplicate_of_id: null,
      cluster_size: 3,
    });
    assert.deepEqual(assignments.get(2), {
      duplicate_of_id: 1,
      cluster_size: 1,
    });
    assert.deepEqual(assignments.get(3), {
      duplicate_of_id: 1,
      cluster_size: 1,
    });
    assert.deepEqual(assignments.get(4), {
      duplicate_of_id: null,
      cluster_size: 1,
    });
  });

  it("prioritizes approved > featured > view_count > earlier created_at as cluster representative", () => {
    const assignments = computeVodDuplicateAssignments([
      makeClusterClip({
        id: 1,
        vod_offset: 200,
        view_count: 500,
        is_featured: true,
        curated_state: "auto",
      }),
      makeClusterClip({
        id: 2,
        vod_offset: 210,
        view_count: 25,
        is_featured: false,
        curated_state: "approved",
      }),
    ]);

    assert.deepEqual(assignments.get(2), {
      duplicate_of_id: null,
      cluster_size: 2,
    });
    assert.deepEqual(assignments.get(1), {
      duplicate_of_id: 2,
      cluster_size: 1,
    });

    const tieBroken = computeVodDuplicateAssignments([
      makeClusterClip({
        id: 10,
        vod_offset: 300,
        view_count: 100,
        clip_created_at: "2026-09-15T18:05:00Z",
      }),
      makeClusterClip({
        id: 11,
        vod_offset: 305,
        view_count: 100,
        clip_created_at: "2026-09-15T18:01:00Z",
      }),
    ]);
    assert.equal(tieBroken.get(11)?.duplicate_of_id, null);
    assert.equal(tieBroken.get(10)?.duplicate_of_id, 11);
  });

  it("keeps hidden clips, different videos, and missing VOD offsets standalone", () => {
    const assignments = computeVodDuplicateAssignments([
      makeClusterClip({
        id: 1,
        video_id: "vod-1",
        vod_offset: 100,
        view_count: 100,
      }),
      makeClusterClip({
        id: 2,
        video_id: "vod-1",
        vod_offset: 110,
        view_count: 999,
        curated_state: "hidden",
      }),
      makeClusterClip({
        id: 3,
        video_id: "vod-2",
        vod_offset: 105,
        view_count: 50,
      }),
      makeClusterClip({
        id: 4,
        video_id: "vod-1",
        vod_offset: null,
        view_count: 50,
      }),
      makeClusterClip({
        id: 5,
        video_id: null,
        vod_offset: 105,
        view_count: 50,
      }),
    ]);

    for (const id of [1, 2, 3, 4, 5]) {
      assert.deepEqual(assignments.get(id), {
        duplicate_of_id: null,
        cluster_size: 1,
      });
    }
  });
});

describe("computeClipEligibility", () => {
  const nowMs = Date.parse("2026-09-20T12:00:00Z");
  const cooldownMs = CLIP_COOLDOWN_HOURS * 60 * 60 * 1000;

  it("marks duplicates, fast-track clips, and cooldown pending clips", () => {
    const freshTimestamp = new Date(nowMs - 2 * 60 * 60 * 1000).toISOString();
    const boundaryCooldown = new Date(nowMs - cooldownMs + 1000).toISOString();

    const statuses = computeClipEligibility(
      [
        makeEligibilityClip({
          id: 1,
          clip_created_at: freshTimestamp,
          view_count: 500,
          is_featured: true,
          duplicate_of_id: 99,
        }),
        makeEligibilityClip({
          id: 2,
          clip_created_at: freshTimestamp,
          view_count: 15,
          is_featured: true,
        }),
        makeEligibilityClip({
          id: 3,
          clip_created_at: freshTimestamp,
          view_count: 150,
        }),
        makeEligibilityClip({
          id: 4,
          clip_created_at: boundaryCooldown,
          view_count: 149,
        }),
      ],
      nowMs,
    );

    assert.equal(statuses.get(1), "duplicate");
    assert.equal(statuses.get(2), "eligible");
    assert.equal(statuses.get(3), "eligible");
    assert.equal(statuses.get(4), "pending");
  });

  it("evaluates mature clips using the >=200 threshold and weekly Top-10 non-duplicate quota", () => {
    const matureCreatedAt = "2026-09-09T12:00:00Z";
    const rows: ClipEligibilityInput[] = [];

    // 10 unique clips in the same week with views 140..50 -> all Top-10 eligible
    for (let i = 0; i < 10; i++) {
      rows.push(
        makeEligibilityClip({
          id: i + 1,
          clip_created_at: matureCreatedAt,
          view_count: 140 - i * 9,
        }),
      );
    }

    // A high-view duplicate in the same week must NOT consume a Top-10 slot
    rows.push(
      makeEligibilityClip({
        id: 50,
        clip_created_at: matureCreatedAt,
        view_count: 190,
        duplicate_of_id: 1,
      }),
    );

    // 11th non-duplicate clip with >=50 views is outside Top-10 -> rejected
    rows.push(
      makeEligibilityClip({
        id: 11,
        clip_created_at: matureCreatedAt,
        view_count: 50,
      }),
    );

    // Mature clip below weekly floor (49 views) in another week -> rejected
    rows.push(
      makeEligibilityClip({
        id: 12,
        clip_created_at: "2026-09-02T12:00:00Z",
        view_count: 49,
      }),
    );

    // Mature clip with >=200 views -> eligible
    rows.push(
      makeEligibilityClip({
        id: 13,
        clip_created_at: "2026-09-02T12:00:00Z",
        view_count: 200,
      }),
    );

    const statuses = computeClipEligibility(rows, nowMs);

    for (let id = 1; id <= 10; id++) {
      assert.equal(statuses.get(id), "eligible");
    }
    assert.equal(statuses.get(50), "duplicate");
    assert.equal(statuses.get(11), "rejected");
    assert.equal(statuses.get(12), "rejected");
    assert.equal(statuses.get(13), "eligible");
  });
});

describe("verifyTwitchSignature", () => {
  const secret = "test-eventsub-secret-123";
  const messageId = "msg-abc-001";
  const rawBody = '{"subscription":{"type":"stream.online"}}';

  it("accepts a valid fresh signature and signatures within the 10-minute drift window", () => {
    const freshTs = new Date().toISOString();
    assert.equal(
      verifyTwitchSignature({
        secret,
        messageId,
        messageTimestamp: freshTs,
        rawBody,
        signature: signWebhook(secret, messageId, freshTs, rawBody),
      }),
      true,
    );

    const nineMinAgoTs = new Date(Date.now() - 9 * 60 * 1000).toISOString();
    assert.equal(
      verifyTwitchSignature({
        secret,
        messageId,
        messageTimestamp: nineMinAgoTs,
        rawBody,
        signature: signWebhook(secret, messageId, nineMinAgoTs, rawBody),
      }),
      true,
    );
  });

  it("rejects tampered payloads, wrong secrets, and altered signatures", () => {
    const ts = new Date().toISOString();
    const validSig = signWebhook(secret, messageId, ts, rawBody);
    const flippedSig =
      validSig.slice(0, -1) + (validSig.endsWith("0") ? "1" : "0");

    assert.equal(
      verifyTwitchSignature({
        secret,
        messageId,
        messageTimestamp: ts,
        rawBody: rawBody + " ",
        signature: validSig,
      }),
      false,
    );
    assert.equal(
      verifyTwitchSignature({
        secret: "wrong-secret",
        messageId,
        messageTimestamp: ts,
        rawBody,
        signature: validSig,
      }),
      false,
    );
    assert.equal(
      verifyTwitchSignature({
        secret,
        messageId,
        messageTimestamp: ts,
        rawBody,
        signature: flippedSig,
      }),
      false,
    );
    assert.equal(
      verifyTwitchSignature({
        secret,
        messageId,
        messageTimestamp: ts,
        rawBody,
        signature: "sha256=short",
      }),
      false,
    );
  });

  it("rejects stale, far-future, invalid timestamps, and missing fields", () => {
    const staleTs = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    assert.equal(
      verifyTwitchSignature({
        secret,
        messageId,
        messageTimestamp: staleTs,
        rawBody,
        signature: signWebhook(secret, messageId, staleTs, rawBody),
      }),
      false,
    );

    const futureTs = new Date(Date.now() + 11 * 60 * 1000).toISOString();
    assert.equal(
      verifyTwitchSignature({
        secret,
        messageId,
        messageTimestamp: futureTs,
        rawBody,
        signature: signWebhook(secret, messageId, futureTs, rawBody),
      }),
      false,
    );

    assert.equal(
      verifyTwitchSignature({
        secret,
        messageId,
        messageTimestamp: "invalid-timestamp",
        rawBody,
        signature: "sha256=abc",
      }),
      false,
    );

    assert.equal(
      verifyTwitchSignature({
        secret: "",
        messageId,
        messageTimestamp: new Date().toISOString(),
        rawBody,
        signature: "sha256=abc",
      }),
      false,
    );
    assert.equal(
      verifyTwitchSignature({
        secret,
        messageId: null,
        messageTimestamp: new Date().toISOString(),
        rawBody,
        signature: "sha256=abc",
      }),
      false,
    );
    assert.equal(
      verifyTwitchSignature({
        secret,
        messageId,
        messageTimestamp: new Date().toISOString(),
        rawBody,
        signature: null,
      }),
      false,
    );
  });
});

describe("buildClipUpsertPayload category_name handling", () => {
  const baseClip: HelixClipItem = {
    id: "Clip123",
    url: "https://clips.twitch.tv/Clip123",
    embed_url: "https://clips.twitch.tv/embed?clip=Clip123",
    broadcaster_id: "152633332",
    broadcaster_name: "knekro",
    creator_id: "99",
    creator_name: "viewer",
    video_id: "vod-100",
    game_id: "1879354110",
    language: "es",
    title: "Clip de gala",
    view_count: 50,
    created_at: "2026-12-11T01:00:00Z",
    thumbnail_url: "https://example.com/thumb.jpg",
    duration: 25,
    vod_offset: 120,
    is_featured: false,
  };

  it("stores category_name when gameId is null and clears it when gameId is linked", () => {
    const unlinked = buildClipUpsertPayload(baseClip, {
      gameId: null,
      categoryName: "The Game Awards",
      streamId: 10,
      syncedAtIso: "2026-12-11T12:00:00Z",
    });
    assert.equal(unlinked.category_name, "The Game Awards");
    assert.equal(unlinked.game_id, null);

    const linked = buildClipUpsertPayload(baseClip, {
      gameId: 42,
      categoryName: "Ignored when linked",
      streamId: 10,
      syncedAtIso: "2026-12-11T12:00:00Z",
    });
    assert.equal(linked.category_name, null);
    assert.equal(linked.game_id, 42);
  });

  it("preserves existing category_name when incoming categoryName is omitted", () => {
    const preserved = buildClipUpsertPayload(baseClip, {
      gameId: null,
      streamId: null,
      existing: {
        video_id: "vod-100",
        vod_offset: 120,
        stream_id: 10,
        category_name: "Just Chatting",
      },
      syncedAtIso: "2026-12-11T12:00:00Z",
    });
    assert.equal(preserved.category_name, "Just Chatting");
  });
});

describe("parseCategoryIdList", () => {
  it("parses numeric Twitch category IDs and deduplicates invalid entries", () => {
    assert.deepEqual(
      parseCategoryIdList(" 509658, 1879354110, foo, 509658, -1, 2091334386 "),
      ["509658", "1879354110", "2091334386"],
    );
    assert.deepEqual(parseCategoryIdList(null), []);
    assert.deepEqual(parseCategoryIdList(""), []);
  });
});

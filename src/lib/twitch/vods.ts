import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "../supabase-admin.ts";
import { formatTwitchVodTimestamp, getStreamMadridEpoch } from "../time.ts";
import {
  DEFAULT_TWITCH_BROADCASTER_ID,
  TWITCH_CHANNEL_URL,
} from "./constants.ts";
import { findHelixVodIdForStream, getHelixArchiveVideos } from "./helix.ts";

const VOD_RETENTION_DAYS = 65;
const VOD_RETRY_LIVE_TTL_MS = 60 * 1000;
const VOD_RETRY_ENDED_TTL_MS = 15 * 60 * 1000;

const vodRetryAfterByTwitchId = new Map<string, number>();

export function getConfiguredBroadcasterId(): string {
  return (
    import.meta?.env?.TWITCH_BROADCASTER_ID ||
    process.env.TWITCH_BROADCASTER_ID ||
    DEFAULT_TWITCH_BROADCASTER_ID
  );
}

/**
 * Builds the Twitch URL for a stream: VOD link when `vodId` is known,
 * channel live URL when still live without a VOD yet, or `null` otherwise.
 */
export function buildTwitchStreamUrl(
  vodId: string | null | undefined,
  isLive: boolean,
): string | null {
  if (vodId) {
    return `https://www.twitch.tv/videos/${vodId}`;
  }
  if (isLive) {
    return TWITCH_CHANNEL_URL;
  }
  return null;
}

/**
 * Builds the Twitch URL for an activity segment: timestamped VOD link when `vodId`
 * is known, channel live URL when the segment is currently live, or `null` otherwise.
 */
export function buildTwitchSegmentUrl(
  vodId: string | null | undefined,
  isCurrent: boolean,
  offsetSeconds: number,
): string | null {
  if (vodId) {
    const ts = formatTwitchVodTimestamp(offsetSeconds);
    return ts
      ? `https://www.twitch.tv/videos/${vodId}?t=${ts}`
      : `https://www.twitch.tv/videos/${vodId}`;
  }
  if (isCurrent) {
    return TWITCH_CHANNEL_URL;
  }
  return null;
}

/**
 * Looks up and persists `vod_id` for a single stream row via Twitch Helix.
 * Non-blocking: logs errors and returns `null` on failure so webhook callers stay resilient.
 */
export async function resolveAndPersistStreamVod(
  supabaseAdmin: SupabaseClient,
  streamId: number,
  twitchStreamId: string,
  broadcasterId?: string,
): Promise<string | null> {
  if (!twitchStreamId) return null;

  try {
    const resolvedBroadcasterId = broadcasterId || getConfiguredBroadcasterId();
    const vodId = await findHelixVodIdForStream(
      resolvedBroadcasterId,
      twitchStreamId,
      { first: 20, maxPages: 1 },
    );

    if (!vodId) return null;

    const { error } = await supabaseAdmin
      .from("streams")
      .update({ vod_id: vodId })
      .eq("id", streamId)
      .is("vod_id", null);

    if (error) {
      console.error(
        `[Twitch VOD] Failed to persist vod_id=${vodId} for stream id=${streamId}:`,
        error,
      );
      return null;
    }

    vodRetryAfterByTwitchId.delete(twitchStreamId);
    return vodId;
  } catch (err) {
    console.warn(
      `[Twitch VOD] Non-blocking lookup failed for stream id=${streamId}:`,
      err,
    );
    return null;
  }
}

/**
 * Checks whether a stream is recent enough (or live) for a Helix VOD lookup to be worthwhile.
 */
function isStreamEligibleForVodLookup(raw: {
  started_at?: string | null;
  ended_at?: string | null;
  twitch_id?: string | null;
  vod_id?: string | null;
}): boolean {
  if (!raw.twitch_id || raw.vod_id) return false;
  if (raw.ended_at == null) return true;

  const startEpoch = getStreamMadridEpoch(raw.started_at);
  if (!startEpoch) return false;

  const ageMs = Date.now() - startEpoch;
  return ageMs <= VOD_RETENTION_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * Lazy SSR fallback: fills missing `vod_id` values on recent or live raw stream rows
 * by querying Twitch Helix archive VODs once and persisting matches via the admin client.
 */
export async function backfillMissingStreamVods(
  rawStreams: Array<{
    id: number | string;
    started_at?: string | null;
    ended_at?: string | null;
    twitch_id?: string | null;
    vod_id?: string | null;
  }>,
): Promise<void> {
  const now = Date.now();
  const candidates = rawStreams.filter((raw) => {
    if (!isStreamEligibleForVodLookup(raw)) return false;
    const retryAfter = vodRetryAfterByTwitchId.get(String(raw.twitch_id));
    return retryAfter == null || now >= retryAfter;
  });

  if (candidates.length === 0) return;

  try {
    const broadcasterId = getConfiguredBroadcasterId();
    const videos = await getHelixArchiveVideos(broadcasterId, {
      first: 100,
      maxPages: 3,
    });

    const vodByStreamId = new Map<string, string>();
    for (const video of videos) {
      if (video.stream_id && video.id) {
        vodByStreamId.set(video.stream_id, video.id);
      }
    }

    const matchedUpdates: Array<{ id: number; vodId: string }> = [];

    for (const raw of candidates) {
      const twitchId = String(raw.twitch_id);
      const matchedVodId = vodByStreamId.get(twitchId);

      if (matchedVodId) {
        raw.vod_id = matchedVodId;
        vodRetryAfterByTwitchId.delete(twitchId);
        matchedUpdates.push({ id: Number(raw.id), vodId: matchedVodId });
      } else {
        const ttl =
          raw.ended_at == null ? VOD_RETRY_LIVE_TTL_MS : VOD_RETRY_ENDED_TTL_MS;
        vodRetryAfterByTwitchId.set(twitchId, now + ttl);
      }
    }

    if (matchedUpdates.length > 0) {
      const supabaseAdmin = createSupabaseAdminClient();
      await Promise.all(
        matchedUpdates.map(({ id, vodId }) =>
          supabaseAdmin
            .from("streams")
            .update({ vod_id: vodId })
            .eq("id", id)
            .is("vod_id", null),
        ),
      );
    }
  } catch (err) {
    console.warn("[Twitch VOD] Skipping lazy VOD backfill:", err);
  }
}

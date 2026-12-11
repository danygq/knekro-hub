import type { SupabaseClient } from "@supabase/supabase-js";
import { waitUntil } from "@vercel/functions";
import {
  CACHE_TAGS,
  deleteRuntimeCacheValue,
  getRuntimeCacheValue,
  isVercelRuntimeCacheAvailable,
  setRuntimeCacheValue,
} from "../server-cache.ts";
import { createSupabaseAdminClient } from "../supabase-admin.ts";
import {
  formatTwitchVodTimestamp,
  getStreamMadridEpoch,
  madridDateTimeToUtcIso,
} from "../time.ts";
import {
  DEFAULT_TWITCH_BROADCASTER_ID,
  TWITCH_CHANNEL_URL,
} from "./constants.ts";
import { findHelixVodIdForStream, getHelixArchiveVideos } from "./helix.ts";

export const VOD_MAX_AGE_DAYS = 60;
const VOD_MAX_AGE_MS = VOD_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
const VOD_RETENTION_DAYS = 65;
const VOD_RETENTION_MS = VOD_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const VOD_RECENT_DAYS = 14;
const VOD_RECENT_WINDOW_MS = VOD_RECENT_DAYS * 24 * 60 * 60 * 1000;
const VOD_RETRY_LIVE_TTL_MS = 60 * 1000;
const VOD_RETRY_ENDED_TTL_MS = 15 * 60 * 1000;

export interface VodAvailabilityInput {
  vodId: string | null | undefined;
  vodAvailable?: boolean | null;
  startedAt?: string | null;
  endedAt?: string | null;
  isLive?: boolean;
  nowMs?: number;
}

export interface StreamVodSyncRow {
  id: number;
  started_at: string | null;
  ended_at: string | null;
  twitch_id: string | null;
  vod_id: string | null;
  vod_available: boolean;
}

export interface VodBackfillCandidate {
  id: number | string;
  started_at?: string | null;
  ended_at?: string | null;
  twitch_id?: string | null;
  vod_id?: string | null;
}

const vodRetryAfterByTwitchId = new Map<string, number>();

function vodRetryCacheKey(twitchStreamId: string): string {
  return `vod:retry:${twitchStreamId}`;
}

function getStreamUtcStartMs(startedAt?: string | null): number | null {
  const iso = madridDateTimeToUtcIso(startedAt);
  if (iso) {
    const ms = Date.parse(iso);
    if (!Number.isNaN(ms)) return ms;
  }
  return getStreamMadridEpoch(startedAt);
}

/**
 * Caps Helix archive pagination to 1 page (100 recent VODs) when every candidate
 * is live or started within the last 14 days; uses 3 pages for older streams.
 */
export function computeVodBackfillMaxPages(
  candidates: VodBackfillCandidate[],
  nowMs = Date.now(),
): 1 | 3 {
  if (candidates.length === 0) return 1;

  for (const raw of candidates) {
    if (raw.ended_at == null) continue;
    const startMs = getStreamUtcStartMs(raw.started_at);
    if (startMs == null || nowMs - startMs >= VOD_RECENT_WINDOW_MS) {
      return 3;
    }
  }

  return 1;
}

export function getConfiguredBroadcasterId(): string {
  return (
    import.meta?.env?.TWITCH_BROADCASTER_ID ||
    process.env.TWITCH_BROADCASTER_ID ||
    DEFAULT_TWITCH_BROADCASTER_ID
  );
}

/**
 * Determines whether a stream's Twitch VOD is expected to be watchable:
 * requires a non-empty `vodId`, `vodAvailable !== false`, and (for finished streams)
 * a start time within Twitch's 60-day Partner archive retention window.
 */
export function isStreamVodWatchable({
  vodId,
  vodAvailable,
  startedAt,
  endedAt,
  isLive,
  nowMs = Date.now(),
}: VodAvailabilityInput): boolean {
  if (!vodId || vodAvailable === false) return false;
  if (isLive ?? endedAt == null) return true;

  const startMs = getStreamUtcStartMs(startedAt);
  if (startMs != null && nowMs - startMs > VOD_MAX_AGE_MS) {
    return false;
  }

  return true;
}

/**
 * Returns `vodId` when the stream's VOD is watchable, or `null` otherwise.
 */
export function resolveWatchableVodId(
  input: VodAvailabilityInput,
): string | null {
  return isStreamVodWatchable(input) ? String(input.vodId) : null;
}

/**
 * Collects unique `vod_id`s not present in `activeArchiveIds` that should be
 * verified directly against Helix `/helix/videos?id=...` during VOD sync.
 */
export function collectVodIdsToVerify(
  streams: StreamVodSyncRow[],
  activeArchiveIds: ReadonlySet<string>,
  options?: { recheckAllUnavailable?: boolean; nowMs?: number },
): string[] {
  const nowMs = options?.nowMs ?? Date.now();
  const recheckAllUnavailable = options?.recheckAllUnavailable ?? false;
  const ids = new Set<string>();

  for (const stream of streams) {
    const vodId = stream.vod_id?.trim();
    if (!vodId || activeArchiveIds.has(vodId)) continue;

    if (stream.vod_available) {
      if (stream.ended_at != null) {
        ids.add(vodId);
      }
      continue;
    }

    if (recheckAllUnavailable) {
      ids.add(vodId);
      continue;
    }

    const startMs = getStreamUtcStartMs(stream.started_at);
    if (startMs != null && nowMs - startMs <= VOD_RETENTION_MS) {
      ids.add(vodId);
    }
  }

  return Array.from(ids);
}

/**
 * Computes deterministic database updates for VOD availability (`false`/`true`)
 * and missing `vod_id` backfills from verified Helix responses.
 */
export function planVodAvailabilitySync(
  streams: StreamVodSyncRow[],
  activeArchiveVideos: Array<{ id: string; stream_id: string | null }>,
  confirmedExistingVodIds: ReadonlySet<string>,
): {
  toMarkUnavailable: number[];
  toMarkAvailable: number[];
  toBackfill: Array<{ id: number; vodId: string }>;
} {
  const vodByStreamId = new Map<string, string>();
  for (const video of activeArchiveVideos) {
    if (video.stream_id && video.id) {
      vodByStreamId.set(video.stream_id, video.id);
    }
  }

  const toMarkUnavailable: number[] = [];
  const toMarkAvailable: number[] = [];
  const toBackfill: Array<{ id: number; vodId: string }> = [];

  for (const stream of streams) {
    const vodId = stream.vod_id?.trim();

    if (vodId) {
      const exists = confirmedExistingVodIds.has(vodId);
      if (stream.vod_available && stream.ended_at != null && !exists) {
        toMarkUnavailable.push(stream.id);
      } else if (!stream.vod_available && exists) {
        toMarkAvailable.push(stream.id);
      }
      continue;
    }

    if (stream.twitch_id) {
      const matchedVodId = vodByStreamId.get(stream.twitch_id);
      if (matchedVodId) {
        toBackfill.push({ id: stream.id, vodId: matchedVodId });
      }
    }
  }

  return { toMarkUnavailable, toMarkAvailable, toBackfill };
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
      .update({ vod_id: vodId, vod_available: true })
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
    await deleteRuntimeCacheValue(vodRetryCacheKey(twitchStreamId));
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
function isStreamEligibleForVodLookup(raw: VodBackfillCandidate): boolean {
  if (!raw.twitch_id || raw.vod_id) return false;
  if (raw.ended_at == null) return true;

  const startMs = getStreamUtcStartMs(raw.started_at);
  if (!startMs) return false;

  const ageMs = Date.now() - startMs;
  return ageMs <= VOD_RETENTION_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * Lazy background fallback: fills missing `vod_id` values on recent or live raw stream rows
 * by querying Twitch Helix archive VODs and persisting matches via the admin client.
 * Cooldowns are tracked in memory and persisted in Vercel Runtime Cache (`knekro-hub` namespace).
 */
export async function backfillMissingStreamVods(
  rawStreams: VodBackfillCandidate[],
): Promise<void> {
  const now = Date.now();
  const initialCandidates = rawStreams.filter((raw) => {
    if (!isStreamEligibleForVodLookup(raw)) return false;
    const retryAfter = vodRetryAfterByTwitchId.get(String(raw.twitch_id));
    return retryAfter == null || now >= retryAfter;
  });

  if (initialCandidates.length === 0) return;

  let candidates = initialCandidates;
  if (isVercelRuntimeCacheAvailable()) {
    const cooldownChecks = await Promise.all(
      initialCandidates.map(async (raw) => {
        const twitchId = String(raw.twitch_id);
        const cachedRetryAfter = await getRuntimeCacheValue<number>(
          vodRetryCacheKey(twitchId),
        );
        if (typeof cachedRetryAfter === "number" && cachedRetryAfter > now) {
          vodRetryAfterByTwitchId.set(twitchId, cachedRetryAfter);
          return false;
        }
        return true;
      }),
    );
    candidates = initialCandidates.filter((_, i) => cooldownChecks[i]);
  }

  if (candidates.length === 0) return;

  try {
    const broadcasterId = getConfiguredBroadcasterId();
    const maxPages = computeVodBackfillMaxPages(candidates, now);
    const videos = await getHelixArchiveVideos(broadcasterId, {
      first: 100,
      maxPages,
    });

    const vodByStreamId = new Map<string, string>();
    for (const video of videos) {
      if (video.stream_id && video.id) {
        vodByStreamId.set(video.stream_id, video.id);
      }
    }

    const matchedUpdates: Array<{
      id: number;
      twitchId: string;
      vodId: string;
    }> = [];
    const cacheUpdates: Array<Promise<void>> = [];

    for (const raw of candidates) {
      const twitchId = String(raw.twitch_id);
      const matchedVodId = vodByStreamId.get(twitchId);

      if (matchedVodId) {
        raw.vod_id = matchedVodId;
        vodRetryAfterByTwitchId.delete(twitchId);
        matchedUpdates.push({
          id: Number(raw.id),
          twitchId,
          vodId: matchedVodId,
        });
      } else {
        const ttlMs =
          raw.ended_at == null ? VOD_RETRY_LIVE_TTL_MS : VOD_RETRY_ENDED_TTL_MS;
        const retryAfter = now + ttlMs;
        vodRetryAfterByTwitchId.set(twitchId, retryAfter);
        cacheUpdates.push(
          setRuntimeCacheValue(vodRetryCacheKey(twitchId), retryAfter, {
            ttl: Math.ceil(ttlMs / 1000),
            tags: [CACHE_TAGS.vodBackfillCooldown],
            name: "vod-backfill-cooldown",
          }),
        );
      }
    }

    if (matchedUpdates.length > 0) {
      const supabaseAdmin = createSupabaseAdminClient();
      await Promise.all([
        ...matchedUpdates.map(({ id, twitchId, vodId }) =>
          Promise.all([
            supabaseAdmin
              .from("streams")
              .update({ vod_id: vodId, vod_available: true })
              .eq("id", id)
              .is("vod_id", null),
            deleteRuntimeCacheValue(vodRetryCacheKey(twitchId)),
          ]),
        ),
        ...cacheUpdates,
      ]);
    } else if (cacheUpdates.length > 0) {
      await Promise.all(cacheUpdates);
    }
  } catch (err) {
    console.warn("[Twitch VOD] Skipping lazy VOD backfill:", err);
  }
}

/**
 * Schedules missing VOD backfill outside the critical SSR rendering path using
 * Vercel `waitUntil()` (with fire-and-forget fallback outside Vercel runtime).
 */
export function scheduleMissingStreamVodsBackfill(
  rawStreams: VodBackfillCandidate[],
): void {
  const now = Date.now();
  const eligible = rawStreams.filter((raw) => {
    if (!isStreamEligibleForVodLookup(raw)) return false;
    const retryAfter = vodRetryAfterByTwitchId.get(String(raw.twitch_id));
    return retryAfter == null || now >= retryAfter;
  });

  if (eligible.length === 0) return;

  const snapshot = eligible.map((raw) => ({
    id: raw.id,
    started_at: raw.started_at ?? null,
    ended_at: raw.ended_at ?? null,
    twitch_id: raw.twitch_id ?? null,
    vod_id: raw.vod_id ?? null,
  }));

  const task = backfillMissingStreamVods(snapshot).catch((err) => {
    console.warn("[Twitch VOD] Background VOD backfill failed:", err);
  });

  try {
    waitUntil(task);
  } catch {
    // Outside Vercel runtime, `task` already runs detached with a .catch handler
  }
}

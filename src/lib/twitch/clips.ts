// Pure, self-contained Twitch Clips filtering, clustering, and eligibility helpers.
// Uses type-only imports so it runs identically in Astro SSR and native Node CLI scripts.

import type { ClipEligibilityStatus } from "../../types/clips";
import type { HelixClipItem } from "./helix";

export const CLIP_INGEST_MIN_VIEWS = 20;
export const CLIP_INGEST_WEEKLY_TOP_N = 20;
export const CLIP_INGEST_WEEKLY_FLOOR = 10;

export const CLIP_DUPLICATE_WINDOW_SECONDS = 45;
export const CLIP_COOLDOWN_HOURS = 48;
export const CLIP_FAST_TRACK_VIEWS = 150;
export const CLIP_ELIGIBLE_ABS_VIEWS = 200;
export const CLIP_ELIGIBLE_WEEKLY_TOP_K = 10;
export const CLIP_ELIGIBLE_WEEKLY_FLOOR = 50;
export const CLIP_DELETION_MISS_THRESHOLD = 2;

const MADRID_TZ = "Europe/Madrid";

const madridDatePartsFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: MADRID_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * Resolves the Spain/Madrid calendar year and month (1-12) for an ISO timestamp.
 */
export function getMadridYearMonth(isoTimestamp: string): {
  year: number;
  month: number;
} {
  const parsed = new Date(isoTimestamp);
  const valid = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const parts = madridDatePartsFormatter.formatToParts(valid);
  const year = Number(parts.find((p) => p.type === "year")?.value ?? "1970");
  const month = Number(parts.find((p) => p.type === "month")?.value ?? "1");
  return { year, month };
}

/**
 * Returns an ISO week key (`YYYY-Www`) in UTC for balanced weekly Top-K quotas.
 */
export function getIsoWeekKey(isoTimestamp: string): string {
  const d = new Date(isoTimestamp);
  const utc = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(
    ((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7,
  );
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

/**
 * Level 1 ingestion filter for `public.clips`:
 * keeps featured clips, clips meeting the absolute floor, and weekly Top-N clips
 * above the weekly floor.
 */
export function selectClipsForIngestion(
  clips: HelixClipItem[],
): HelixClipItem[] {
  const kept = new Map<string, HelixClipItem>();
  const byWeek = new Map<string, HelixClipItem[]>();

  for (const clip of clips) {
    if (clip.is_featured || clip.view_count >= CLIP_INGEST_MIN_VIEWS) {
      kept.set(clip.id, clip);
    }

    const weekKey = getIsoWeekKey(clip.created_at);
    const list = byWeek.get(weekKey) ?? [];
    list.push(clip);
    byWeek.set(weekKey, list);
  }

  for (const weekClips of byWeek.values()) {
    const eligible = weekClips
      .filter((c) => c.view_count >= CLIP_INGEST_WEEKLY_FLOOR)
      .toSorted((a, b) => {
        if (b.view_count !== a.view_count) return b.view_count - a.view_count;
        return a.created_at.localeCompare(b.created_at);
      })
      .slice(0, CLIP_INGEST_WEEKLY_TOP_N);

    for (const clip of eligible) {
      kept.set(clip.id, clip);
    }
  }

  return Array.from(kept.values());
}

export interface ExistingClipPreservation {
  video_id: string | null;
  vod_offset: number | null;
  stream_id: number | null;
  category_name?: string | null;
}

export interface ClipUpsertRow {
  twitch_clip_id: string;
  url: string;
  embed_url: string;
  thumbnail_url: string;
  title: string;
  creator_id: string;
  creator_name: string;
  broadcaster_id: string;
  language: string | null;
  duration: number;
  view_count: number;
  clip_created_at: string;
  clip_year: number;
  clip_month: number;
  twitch_game_id: string | null;
  game_id: number | null;
  category_name: string | null;
  video_id: string | null;
  vod_offset: number | null;
  stream_id: number | null;
  is_featured: boolean;
  missing_sync_count: number;
  is_deleted: boolean;
  last_synced_at: string;
}

/**
 * Builds a `public.clips` upsert payload from a Helix clip while preserving
 * previously captured VOD/stream links after Twitch expires old VODs (60 days),
 * and omitting `curated_state` so manual owner/manager decisions stay intact.
 */
export function buildClipUpsertPayload(
  clip: HelixClipItem,
  context: {
    gameId: number | null;
    categoryName?: string | null;
    streamId: number | null;
    existing?: ExistingClipPreservation | null;
    syncedAtIso: string;
  },
): ClipUpsertRow {
  const { year, month } = getMadridYearMonth(clip.created_at);
  const incomingVideoId = clip.video_id?.trim() ? clip.video_id.trim() : null;
  const incomingVodOffset =
    typeof clip.vod_offset === "number" && Number.isFinite(clip.vod_offset)
      ? Math.max(0, Math.round(clip.vod_offset))
      : null;

  const videoId = incomingVideoId ?? context.existing?.video_id ?? null;
  const vodOffset = incomingVideoId
    ? (incomingVodOffset ?? context.existing?.vod_offset ?? null)
    : (context.existing?.vod_offset ?? null);
  const streamId = context.streamId ?? context.existing?.stream_id ?? null;
  const categoryName =
    context.gameId != null
      ? null
      : context.categoryName?.trim() || context.existing?.category_name || null;

  return {
    twitch_clip_id: clip.id,
    url: clip.url,
    embed_url: clip.embed_url,
    thumbnail_url: clip.thumbnail_url,
    title: clip.title,
    creator_id: clip.creator_id,
    creator_name: clip.creator_name,
    broadcaster_id: clip.broadcaster_id,
    language: clip.language?.trim() ? clip.language.trim() : null,
    duration: Number.isFinite(clip.duration) ? Math.max(0, clip.duration) : 0,
    view_count: Math.max(0, Math.round(clip.view_count)),
    clip_created_at: clip.created_at,
    clip_year: year,
    clip_month: month,
    twitch_game_id: clip.game_id?.trim() ? clip.game_id.trim() : null,
    game_id: context.gameId,
    category_name: categoryName,
    video_id: videoId,
    vod_offset: vodOffset,
    stream_id: streamId,
    is_featured: Boolean(clip.is_featured),
    missing_sync_count: 0,
    is_deleted: false,
    last_synced_at: context.syncedAtIso,
  };
}

export interface ClipClusterInput {
  id: number;
  video_id: string | null;
  vod_offset: number | null;
  view_count: number;
  is_featured: boolean;
  curated_state: string;
  clip_created_at: string;
}

export interface ClipDuplicateAssignment {
  duplicate_of_id: number | null;
  cluster_size: number;
}

/**
 * Groups clips sharing the same `video_id` within `±45s` of the best representative
 * (`curated_state === 'approved'`, then `is_featured`, then `view_count DESC`, then
 * earlier `clip_created_at`). Clips without VOD offset metadata stay standalone.
 */
export function computeVodDuplicateAssignments(
  rows: ClipClusterInput[],
  toleranceSeconds = CLIP_DUPLICATE_WINDOW_SECONDS,
): Map<number, ClipDuplicateAssignment> {
  const result = new Map<number, ClipDuplicateAssignment>();
  const byVideo = new Map<string, ClipClusterInput[]>();

  for (const row of rows) {
    result.set(row.id, { duplicate_of_id: null, cluster_size: 1 });
    if (
      row.curated_state !== "hidden" &&
      row.video_id &&
      row.vod_offset !== null &&
      row.vod_offset !== undefined
    ) {
      const list = byVideo.get(row.video_id) ?? [];
      list.push(row);
      byVideo.set(row.video_id, list);
    }
  }

  for (const videoRows of byVideo.values()) {
    const ranked = videoRows.toSorted((a, b) => {
      const aApproved = a.curated_state === "approved" ? 1 : 0;
      const bApproved = b.curated_state === "approved" ? 1 : 0;
      if (bApproved !== aApproved) return bApproved - aApproved;

      if (a.is_featured !== b.is_featured) return a.is_featured ? -1 : 1;
      if (b.view_count !== a.view_count) return b.view_count - a.view_count;
      return a.clip_created_at.localeCompare(b.clip_created_at);
    });

    const assigned = new Set<number>();
    for (const rep of ranked) {
      if (assigned.has(rep.id)) continue;
      assigned.add(rep.id);
      const duplicates: ClipClusterInput[] = [];

      for (const candidate of ranked) {
        if (assigned.has(candidate.id)) continue;
        if (
          rep.vod_offset !== null &&
          candidate.vod_offset !== null &&
          Math.abs(candidate.vod_offset - rep.vod_offset) <= toleranceSeconds
        ) {
          assigned.add(candidate.id);
          duplicates.push(candidate);
        }
      }

      const clusterSize = 1 + duplicates.length;
      result.set(rep.id, { duplicate_of_id: null, cluster_size: clusterSize });
      for (const dup of duplicates) {
        result.set(dup.id, { duplicate_of_id: rep.id, cluster_size: 1 });
      }
    }
  }

  return result;
}

export interface ClipEligibilityInput {
  id: number;
  clip_created_at: string;
  view_count: number;
  is_featured: boolean;
  duplicate_of_id: number | null;
}

/**
 * Level 2 eligibility evaluator for `/ranking/clips`:
 * - Duplicates (`duplicate_of_id !== null`) -> `duplicate`
 * - Fast-track (`is_featured || view_count >= 150`) -> `eligible`
 * - Age < 48h -> `pending`
 * - Mature (`>= 200` views OR in weekly Top-10 non-duplicate with `>= 50` views) -> `eligible`
 * - Otherwise -> `rejected`
 */
export function computeClipEligibility(
  rows: ClipEligibilityInput[],
  nowMs = Date.now(),
): Map<number, ClipEligibilityStatus> {
  const result = new Map<number, ClipEligibilityStatus>();
  const cooldownMs = CLIP_COOLDOWN_HOURS * 60 * 60 * 1000;

  const weeklyTopIds = new Set<number>();
  const byWeek = new Map<string, ClipEligibilityInput[]>();

  for (const row of rows) {
    if (row.duplicate_of_id !== null) continue;
    if (row.view_count < CLIP_ELIGIBLE_WEEKLY_FLOOR) continue;
    const wk = getIsoWeekKey(row.clip_created_at);
    const list = byWeek.get(wk) ?? [];
    list.push(row);
    byWeek.set(wk, list);
  }

  for (const weekRows of byWeek.values()) {
    weekRows
      .toSorted((a, b) => {
        if (b.view_count !== a.view_count) return b.view_count - a.view_count;
        return a.clip_created_at.localeCompare(b.clip_created_at);
      })
      .slice(0, CLIP_ELIGIBLE_WEEKLY_TOP_K)
      .forEach((r) => weeklyTopIds.add(r.id));
  }

  for (const row of rows) {
    if (row.duplicate_of_id !== null) {
      result.set(row.id, "duplicate");
      continue;
    }

    if (row.is_featured || row.view_count >= CLIP_FAST_TRACK_VIEWS) {
      result.set(row.id, "eligible");
      continue;
    }

    const createdMs = Date.parse(row.clip_created_at);
    const ageMs = Number.isNaN(createdMs) ? cooldownMs : nowMs - createdMs;
    if (ageMs < cooldownMs) {
      result.set(row.id, "pending");
      continue;
    }

    if (row.view_count >= CLIP_ELIGIBLE_ABS_VIEWS || weeklyTopIds.has(row.id)) {
      result.set(row.id, "eligible");
      continue;
    }

    result.set(row.id, "rejected");
  }

  return result;
}

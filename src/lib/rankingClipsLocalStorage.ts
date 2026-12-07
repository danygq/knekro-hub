import type { LocalClipPodiumPlacement } from "./rankingClips";

export const RANKING_CLIPS_LOCAL_STORAGE_KEY = "knk_ranking_clip_podiums";

type PodiumRank = 1 | 2 | 3;
type StoredClipPodium = Partial<Record<"1" | "2" | "3", number>>;
type StoredClipRankingsMap = Record<string, StoredClipPodium>;

const VALID_RANKS: readonly PodiumRank[] = [1, 2, 3];

function isValidRank(value: number): value is PodiumRank {
  return value === 1 || value === 2 || value === 3;
}

function getBucketKey(categoryId: number, year: number): string {
  return `${year}:${categoryId}`;
}

function sanitizeBucket(raw: unknown): StoredClipPodium {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }

  const clean: StoredClipPodium = {};
  const seenClips = new Set<number>();

  for (const rank of VALID_RANKS) {
    const key = String(rank) as "1" | "2" | "3";
    const clipId = Number((raw as Record<string, unknown>)[key]);
    if (Number.isInteger(clipId) && clipId > 0 && !seenClips.has(clipId)) {
      seenClips.add(clipId);
      clean[key] = clipId;
    }
  }

  return clean;
}

function readAllStoredClipRankings(): StoredClipRankingsMap {
  if (typeof window === "undefined") return {};

  try {
    const raw = window.localStorage?.getItem(RANKING_CLIPS_LOCAL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    const result: StoredClipRankingsMap = {};
    for (const [key, value] of Object.entries(parsed)) {
      const bucket = sanitizeBucket(value);
      if (Object.keys(bucket).length > 0) {
        result[key] = bucket;
      }
    }
    return result;
  } catch (error) {
    console.warn(
      "Failed to read local clip rankings from localStorage:",
      error,
    );
    return {};
  }
}

function writeAllStoredClipRankings(data: StoredClipRankingsMap): void {
  if (typeof window === "undefined") return;

  try {
    if (Object.keys(data).length === 0) {
      window.localStorage?.removeItem(RANKING_CLIPS_LOCAL_STORAGE_KEY);
    } else {
      window.localStorage?.setItem(
        RANKING_CLIPS_LOCAL_STORAGE_KEY,
        JSON.stringify(data),
      );
    }
  } catch (error) {
    console.warn("Failed to write local clip rankings to localStorage:", error);
  }
}

function bucketToPlacements(
  bucket: StoredClipPodium,
): LocalClipPodiumPlacement[] {
  const items: LocalClipPodiumPlacement[] = [];
  for (const rank of VALID_RANKS) {
    const clipId = bucket[String(rank) as "1" | "2" | "3"];
    if (typeof clipId === "number") {
      items.push({ rank, clipId });
    }
  }
  return items;
}

export function getLocalClipPodiumItems(
  categoryId: number,
  year: number,
): LocalClipPodiumPlacement[] {
  const all = readAllStoredClipRankings();
  const bucket = all[getBucketKey(categoryId, year)] ?? {};
  return bucketToPlacements(bucket);
}

export function assignLocalClipPodium(
  categoryId: number,
  year: number,
  clipId: number,
  rank: number,
): LocalClipPodiumPlacement[] {
  if (!isValidRank(rank) || !Number.isInteger(clipId) || clipId <= 0) {
    return getLocalClipPodiumItems(categoryId, year);
  }

  const all = readAllStoredClipRankings();
  const bucketKey = getBucketKey(categoryId, year);
  const bucket: StoredClipPodium = { ...(all[bucketKey] ?? {}) };
  const targetKey = String(rank) as "1" | "2" | "3";

  let existingRankKey: "1" | "2" | "3" | null = null;
  for (const r of VALID_RANKS) {
    const k = String(r) as "1" | "2" | "3";
    if (bucket[k] === clipId) {
      existingRankKey = k;
      break;
    }
  }

  if (existingRankKey === targetKey) {
    return bucketToPlacements(bucket);
  }

  const targetOccupant = bucket[targetKey];

  if (existingRankKey && targetOccupant !== undefined) {
    bucket[targetKey] = clipId;
    bucket[existingRankKey] = targetOccupant;
  } else if (existingRankKey) {
    delete bucket[existingRankKey];
    bucket[targetKey] = clipId;
  } else {
    bucket[targetKey] = clipId;
  }

  all[bucketKey] = bucket;
  writeAllStoredClipRankings(all);
  return bucketToPlacements(bucket);
}

export function removeLocalClipPodium(
  categoryId: number,
  year: number,
  rank: number,
): LocalClipPodiumPlacement[] {
  if (!isValidRank(rank)) {
    return getLocalClipPodiumItems(categoryId, year);
  }

  const all = readAllStoredClipRankings();
  const bucketKey = getBucketKey(categoryId, year);
  const bucket: StoredClipPodium = { ...(all[bucketKey] ?? {}) };
  const targetKey = String(rank) as "1" | "2" | "3";

  delete bucket[targetKey];

  if (Object.keys(bucket).length === 0) {
    delete all[bucketKey];
  } else {
    all[bucketKey] = bucket;
  }

  writeAllStoredClipRankings(all);
  return bucketToPlacements(bucket);
}

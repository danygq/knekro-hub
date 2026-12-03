import type { LocalPodiumPlacement } from "./ranking";

export const RANKING_LOCAL_STORAGE_KEY = "knk_ranking_podiums";

type PodiumRank = 1 | 2 | 3;
type StoredCategoryPodium = Partial<Record<"1" | "2" | "3", number>>;
type StoredRankingsMap = Record<string, StoredCategoryPodium>;

const VALID_RANKS: readonly PodiumRank[] = [1, 2, 3];

function isValidRank(value: number): value is PodiumRank {
  return value === 1 || value === 2 || value === 3;
}

function getBucketKey(categoryId: number, year: number): string {
  return `${year}:${categoryId}`;
}

function sanitizeBucket(raw: unknown): StoredCategoryPodium {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }

  const clean: StoredCategoryPodium = {};
  const seenGames = new Set<number>();

  for (const rank of VALID_RANKS) {
    const key = String(rank) as "1" | "2" | "3";
    const gameId = Number((raw as Record<string, unknown>)[key]);
    if (Number.isInteger(gameId) && gameId > 0 && !seenGames.has(gameId)) {
      seenGames.add(gameId);
      clean[key] = gameId;
    }
  }

  return clean;
}

function readAllStoredRankings(): StoredRankingsMap {
  if (typeof window === "undefined") return {};

  try {
    const raw = window.localStorage?.getItem(RANKING_LOCAL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    const result: StoredRankingsMap = {};
    for (const [key, value] of Object.entries(parsed)) {
      const bucket = sanitizeBucket(value);
      if (Object.keys(bucket).length > 0) {
        result[key] = bucket;
      }
    }
    return result;
  } catch (error) {
    console.warn("Failed to read local rankings from localStorage:", error);
    return {};
  }
}

function writeAllStoredRankings(data: StoredRankingsMap): void {
  if (typeof window === "undefined") return;

  try {
    if (Object.keys(data).length === 0) {
      window.localStorage?.removeItem(RANKING_LOCAL_STORAGE_KEY);
    } else {
      window.localStorage?.setItem(
        RANKING_LOCAL_STORAGE_KEY,
        JSON.stringify(data),
      );
    }
  } catch (error) {
    console.warn("Failed to write local rankings to localStorage:", error);
  }
}

function bucketToPlacements(
  bucket: StoredCategoryPodium,
): LocalPodiumPlacement[] {
  const items: LocalPodiumPlacement[] = [];
  for (const rank of VALID_RANKS) {
    const gameId = bucket[String(rank) as "1" | "2" | "3"];
    if (typeof gameId === "number") {
      items.push({ rank, gameId });
    }
  }
  return items;
}

/**
 * Returns guest podium placements for a category and year from `localStorage`.
 */
export function getLocalPodiumItems(
  categoryId: number,
  year: number,
): LocalPodiumPlacement[] {
  const all = readAllStoredRankings();
  const bucket = all[getBucketKey(categoryId, year)] ?? {};
  return bucketToPlacements(bucket);
}

/**
 * Assigns, moves, swaps, or replaces a game in a guest podium slot in `localStorage`,
 * mirroring the server-side `assignPodiumGame` rules.
 */
export function assignLocalPodiumGame(
  categoryId: number,
  year: number,
  gameId: number,
  rank: number,
): LocalPodiumPlacement[] {
  if (!isValidRank(rank) || !Number.isInteger(gameId) || gameId <= 0) {
    return getLocalPodiumItems(categoryId, year);
  }

  const all = readAllStoredRankings();
  const bucketKey = getBucketKey(categoryId, year);
  const bucket: StoredCategoryPodium = { ...(all[bucketKey] ?? {}) };
  const targetKey = String(rank) as "1" | "2" | "3";

  let existingRankKey: "1" | "2" | "3" | null = null;
  for (const r of VALID_RANKS) {
    const k = String(r) as "1" | "2" | "3";
    if (bucket[k] === gameId) {
      existingRankKey = k;
      break;
    }
  }

  if (existingRankKey === targetKey) {
    return bucketToPlacements(bucket);
  }

  const targetOccupant = bucket[targetKey];

  if (existingRankKey && targetOccupant !== undefined) {
    bucket[targetKey] = gameId;
    bucket[existingRankKey] = targetOccupant;
  } else if (existingRankKey) {
    delete bucket[existingRankKey];
    bucket[targetKey] = gameId;
  } else {
    bucket[targetKey] = gameId;
  }

  all[bucketKey] = bucket;
  writeAllStoredRankings(all);
  return bucketToPlacements(bucket);
}

/**
 * Removes a game from a guest podium slot in `localStorage`.
 */
export function removeLocalPodiumGame(
  categoryId: number,
  year: number,
  rank: number,
): LocalPodiumPlacement[] {
  if (!isValidRank(rank)) {
    return getLocalPodiumItems(categoryId, year);
  }

  const all = readAllStoredRankings();
  const bucketKey = getBucketKey(categoryId, year);
  const bucket: StoredCategoryPodium = { ...(all[bucketKey] ?? {}) };
  const targetKey = String(rank) as "1" | "2" | "3";

  delete bucket[targetKey];

  if (Object.keys(bucket).length === 0) {
    delete all[bucketKey];
  } else {
    all[bucketKey] = bucket;
  }

  writeAllStoredRankings(all);
  return bucketToPlacements(bucket);
}

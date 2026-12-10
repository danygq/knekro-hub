export type PodiumRank = 1 | 2 | 3;

export type LocalPodiumPlacementFor<K extends string> = {
  rank: PodiumRank;
} & Record<K, number>;

export interface LocalPodiumStore<K extends string> {
  readonly storageKey: string;
  getItems: (categoryId: number, year: number) => LocalPodiumPlacementFor<K>[];
  assign: (
    categoryId: number,
    year: number,
    itemId: number,
    rank: number,
  ) => LocalPodiumPlacementFor<K>[];
  remove: (
    categoryId: number,
    year: number,
    rank: number,
  ) => LocalPodiumPlacementFor<K>[];
}

export const RANKING_LOCAL_STORAGE_KEY = "knk_ranking_podiums";
export const RANKING_CLIPS_LOCAL_STORAGE_KEY = "knk_ranking_clip_podiums";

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
  const seenIds = new Set<number>();

  for (const rank of VALID_RANKS) {
    const key = String(rank) as "1" | "2" | "3";
    const itemId = Number((raw as Record<string, unknown>)[key]);
    if (Number.isInteger(itemId) && itemId > 0 && !seenIds.has(itemId)) {
      seenIds.add(itemId);
      clean[key] = itemId;
    }
  }

  return clean;
}

export function createLocalPodiumStore<K extends string>(options: {
  storageKey: string;
  idField: K;
  label: string;
}): LocalPodiumStore<K> {
  const { storageKey, idField, label } = options;

  function readAll(): StoredRankingsMap {
    if (typeof window === "undefined") return {};

    try {
      const raw = window.localStorage?.getItem(storageKey);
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
      console.warn(`Failed to read ${label} from localStorage:`, error);
      return {};
    }
  }

  function writeAll(data: StoredRankingsMap): void {
    if (typeof window === "undefined") return;

    try {
      if (Object.keys(data).length === 0) {
        window.localStorage?.removeItem(storageKey);
      } else {
        window.localStorage?.setItem(storageKey, JSON.stringify(data));
      }
    } catch (error) {
      console.warn(`Failed to write ${label} to localStorage:`, error);
    }
  }

  function bucketToPlacements(
    bucket: StoredCategoryPodium,
  ): LocalPodiumPlacementFor<K>[] {
    const items: LocalPodiumPlacementFor<K>[] = [];
    for (const rank of VALID_RANKS) {
      const itemId = bucket[String(rank) as "1" | "2" | "3"];
      if (typeof itemId === "number") {
        items.push({
          rank,
          [idField]: itemId,
        } as LocalPodiumPlacementFor<K>);
      }
    }
    return items;
  }

  function getItems(
    categoryId: number,
    year: number,
  ): LocalPodiumPlacementFor<K>[] {
    const all = readAll();
    const bucket = all[getBucketKey(categoryId, year)] ?? {};
    return bucketToPlacements(bucket);
  }

  function assign(
    categoryId: number,
    year: number,
    itemId: number,
    rank: number,
  ): LocalPodiumPlacementFor<K>[] {
    if (!isValidRank(rank) || !Number.isInteger(itemId) || itemId <= 0) {
      return getItems(categoryId, year);
    }

    const all = readAll();
    const bucketKey = getBucketKey(categoryId, year);
    const bucket: StoredCategoryPodium = { ...(all[bucketKey] ?? {}) };
    const targetKey = String(rank) as "1" | "2" | "3";

    let existingRankKey: "1" | "2" | "3" | null = null;
    for (const r of VALID_RANKS) {
      const k = String(r) as "1" | "2" | "3";
      if (bucket[k] === itemId) {
        existingRankKey = k;
        break;
      }
    }

    if (existingRankKey === targetKey) {
      return bucketToPlacements(bucket);
    }

    const targetOccupant = bucket[targetKey];

    if (existingRankKey && targetOccupant !== undefined) {
      bucket[targetKey] = itemId;
      bucket[existingRankKey] = targetOccupant;
    } else if (existingRankKey) {
      delete bucket[existingRankKey];
      bucket[targetKey] = itemId;
    } else {
      bucket[targetKey] = itemId;
    }

    all[bucketKey] = bucket;
    writeAll(all);
    return bucketToPlacements(bucket);
  }

  function remove(
    categoryId: number,
    year: number,
    rank: number,
  ): LocalPodiumPlacementFor<K>[] {
    if (!isValidRank(rank)) {
      return getItems(categoryId, year);
    }

    const all = readAll();
    const bucketKey = getBucketKey(categoryId, year);
    const bucket: StoredCategoryPodium = { ...(all[bucketKey] ?? {}) };
    const targetKey = String(rank) as "1" | "2" | "3";

    delete bucket[targetKey];

    if (Object.keys(bucket).length === 0) {
      delete all[bucketKey];
    } else {
      all[bucketKey] = bucket;
    }

    writeAll(all);
    return bucketToPlacements(bucket);
  }

  return {
    storageKey,
    getItems,
    assign,
    remove,
  };
}

export const gameLocalPodiumStore = createLocalPodiumStore({
  storageKey: RANKING_LOCAL_STORAGE_KEY,
  idField: "gameId",
  label: "local rankings",
});

export const clipLocalPodiumStore = createLocalPodiumStore({
  storageKey: RANKING_CLIPS_LOCAL_STORAGE_KEY,
  idField: "clipId",
  label: "local clip rankings",
});

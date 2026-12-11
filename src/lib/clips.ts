// Server-side data loaders and formatters for /clips.
// Import from .astro frontmatter or API routes only (no window/document).

import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  ClipCuratedState,
  ClipEligibilityStatus,
  ClipFilterOptions,
  ClipItem,
  ClipSortOption,
} from "@/types";
import { CACHE_TAGS, withRuntimeCache } from "./server-cache.ts";

export const VALID_CLIP_SORT_OPTIONS = [
  "views_desc",
  "views_asc",
  "recent_desc",
  "recent_asc",
  "duration_desc",
  "duration_asc",
  "cluster_desc",
] as const;

export function isValidClipSortOption(
  value: string | null | undefined,
): value is ClipSortOption {
  return (
    typeof value === "string" &&
    (VALID_CLIP_SORT_OPTIONS as readonly string[]).includes(value)
  );
}

export const SPANISH_MONTH_NAMES = [
  "",
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
];

const viewsFormatter = new Intl.NumberFormat("es-ES");
const clipDateFormatter = new Intl.DateTimeFormat("es-ES", {
  timeZone: "Europe/Madrid",
  day: "numeric",
  month: "short",
  year: "numeric",
});

export function formatClipViews(views: number): string {
  return viewsFormatter.format(Math.max(0, Math.round(views)));
}

export function formatClipDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function formatClipDate(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return "--";
  return clipDateFormatter.format(date);
}

export function parseCategoryIdList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (/^\d+$/.test(trimmed) && !seen.has(trimmed)) {
      seen.add(trimmed);
      ids.push(trimmed);
    }
  }
  return ids;
}

export interface FetchClipsOptions {
  query?: string;
  year?: number | null;
  month?: number | null;
  gameIds?: number[];
  categoryIds?: string[];
  creator?: string;
  featuredOnly?: boolean;
  rankingOnly?: boolean;
  hideDuplicates?: boolean;
  includeHidden?: boolean;
  sort?: ClipSortOption;
  limit?: number;
  offset?: number;
}

export async function fetchClips(
  client: SupabaseClient,
  options: FetchClipsOptions = {},
): Promise<{ clips: ClipItem[]; total: number }> {
  const {
    query = "",
    year = null,
    month = null,
    gameIds = [],
    categoryIds = [],
    creator = "",
    featuredOnly = false,
    rankingOnly = false,
    hideDuplicates = true,
    includeHidden = false,
    sort = "views_desc",
    limit = 24,
    offset = 0,
  } = options;

  const boundedLimit = Math.min(48, Math.max(1, Math.floor(limit)));
  const boundedOffset = Math.max(0, Math.floor(offset));

  const { data, error } = await client.rpc("get_clips", {
    p_search: query.trim(),
    p_year: year ?? null,
    p_month: month ?? null,
    p_game_ids: gameIds,
    p_category_ids: categoryIds,
    p_creator: creator.trim(),
    p_featured_only: featuredOnly,
    p_ranking_only: rankingOnly,
    p_hide_duplicates: hideDuplicates,
    p_include_hidden: includeHidden,
    p_sort: sort,
    p_limit: boundedLimit,
    p_offset: boundedOffset,
  });

  if (error) {
    console.error("Error fetching clips via get_clips:", error);
    return { clips: [], total: 0 };
  }

  const rows = Array.isArray(data) ? data : [];
  const total = rows.length > 0 ? Number(rows[0].total_count ?? 0) : 0;

  const clips: ClipItem[] = rows.map((row: any) => ({
    id: Number(row.id),
    twitch_clip_id: String(row.twitch_clip_id),
    url: String(row.url),
    embed_url: String(row.embed_url),
    thumbnail_url: String(row.thumbnail_url),
    title: String(row.title),
    creator_id: String(row.creator_id),
    creator_name: String(row.creator_name),
    duration: Number(row.duration ?? 0),
    view_count: Number(row.view_count ?? 0),
    clip_created_at: String(row.clip_created_at),
    clip_year: Number(row.clip_year),
    clip_month: Number(row.clip_month),
    twitch_game_id: row.twitch_game_id ?? null,
    game_id: row.game_id != null ? Number(row.game_id) : null,
    game_name: row.game_name ?? null,
    game_cover_url: row.game_cover_url ?? null,
    category_name: row.category_name ?? null,
    video_id: row.video_id ?? null,
    vod_offset: row.vod_offset != null ? Number(row.vod_offset) : null,
    stream_id: row.stream_id != null ? Number(row.stream_id) : null,
    is_featured: Boolean(row.is_featured),
    cluster_size: Number(row.cluster_size ?? 1),
    duplicate_of_id:
      row.duplicate_of_id != null ? Number(row.duplicate_of_id) : null,
    eligibility_status: String(
      row.eligibility_status ?? "pending",
    ) as ClipEligibilityStatus,
    curated_state: String(row.curated_state ?? "auto") as ClipCuratedState,
  }));

  return { clips, total };
}

export async function loadClipFilterOptions(
  client: SupabaseClient,
  options: {
    year?: number | null;
    rankingOnly?: boolean;
    hideDuplicates?: boolean;
  } = {},
): Promise<ClipFilterOptions> {
  const { year = null, rankingOnly = false, hideDuplicates = true } = options;
  const cacheKey = `clips:filter-options:y=${year ?? "all"}:r=${rankingOnly ? 1 : 0}:d=${hideDuplicates ? 1 : 0}`;

  try {
    return await withRuntimeCache(
      cacheKey,
      {
        ttl: 300,
        tags: [CACHE_TAGS.clipsCatalog],
        name: "clip-filter-options",
      },
      async () => {
        const { data, error } = await client
          .rpc("get_clip_filter_options", {
            p_year: year ?? null,
            p_ranking_only: rankingOnly,
            p_hide_duplicates: hideDuplicates,
          })
          .single();

        if (error || !data) {
          throw error ?? new Error("Empty clip filter options payload");
        }

        const raw = data as any;
        return {
          years: Array.isArray(raw.years) ? raw.years : [],
          months: Array.isArray(raw.months) ? raw.months : [],
          games: Array.isArray(raw.games) ? raw.games : [],
          categories: Array.isArray(raw.categories) ? raw.categories : [],
        };
      },
    );
  } catch (error) {
    console.error("Error loading clip filter options:", error);
    return { years: [], months: [], games: [], categories: [] };
  }
}

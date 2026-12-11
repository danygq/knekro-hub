// Server-side helpers + data loaders for Clip Rankings (/ranking/clips).
// Import from .astro frontmatter or API routes only (no window/document).

import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  ClipCuratedState,
  ClipFilterOptions,
  ClipItem,
  RankingCategory,
  RankingClipItem,
  RankingClipSummary,
} from "@/types";
import { fetchClips, loadClipFilterOptions } from "./clips.ts";
import { CURRENT_RANKING_YEAR } from "./ranking/categories-config.ts";
import { loadRankingCategoryBySlug } from "./ranking.ts";
import { getStreamMadridEpoch, toMadridDateTimeString } from "./time.ts";
import { buildClipUpsertPayload } from "./twitch/clips.ts";
import { loadTwitchCategoryNamesMap } from "./twitch/categories.ts";
import { DEFAULT_TWITCH_BROADCASTER_ID } from "./twitch/constants.ts";
import { getHelixClipsByIds, getHelixGamesByIds } from "./twitch/helix.ts";

export interface LocalClipPodiumPlacement {
  rank: 1 | 2 | 3;
  clipId: number;
}

function mapClipSummaryRow(
  raw: any,
  categoryNamesMap?: Map<string, string>,
): RankingClipSummary | null {
  if (!raw) return null;
  const rawGame = Array.isArray(raw.game) ? raw.game[0] : raw.game;
  const twitchGameId = raw.twitch_game_id ? String(raw.twitch_game_id) : null;
  const resolvedCategoryName =
    raw.game_id != null
      ? null
      : ((twitchGameId ? categoryNamesMap?.get(twitchGameId) : null) ??
        (raw.category_name ? String(raw.category_name) : null));

  return {
    id: Number(raw.id),
    twitch_clip_id: String(raw.twitch_clip_id),
    url: String(raw.url),
    embed_url: String(raw.embed_url),
    thumbnail_url: String(raw.thumbnail_url),
    title: String(raw.title),
    creator_name: String(raw.creator_name),
    duration: Number(raw.duration ?? 0),
    view_count: Number(raw.view_count ?? 0),
    clip_created_at: String(raw.clip_created_at),
    game_id: raw.game_id != null ? Number(raw.game_id) : null,
    game_name: rawGame?.name ? String(rawGame.name) : null,
    category_name: resolvedCategoryName,
    stream_id: raw.stream_id != null ? Number(raw.stream_id) : null,
    curated_state: (raw.curated_state ?? "auto") as ClipCuratedState,
    is_deleted: Boolean(raw.is_deleted),
  };
}

/**
 * Loads top 3 podium clip items (Gold = 1, Silver = 2, Bronze = 3) for a category, year, and user.
 */
export async function loadPodiumClips(
  client: SupabaseClient,
  categoryId: number,
  year: number,
  userId?: string,
): Promise<RankingClipItem[]> {
  let query = client
    .from("ranking_clip_items")
    .select(
      "id, user_id, year, category_id, clip_id, rank, clip:clips!clip_id(id, twitch_clip_id, url, embed_url, thumbnail_url, title, creator_name, duration, view_count, clip_created_at, twitch_game_id, game_id, category_name, stream_id, curated_state, is_deleted, game:games!game_id(name))",
    )
    .eq("category_id", categoryId)
    .eq("year", year)
    .in("rank", [1, 2, 3]);

  if (userId) {
    query = query.eq("user_id", userId);
  }

  const [{ data, error }, categoryNamesMap] = await Promise.all([
    query.order("rank", { ascending: true }),
    loadTwitchCategoryNamesMap(client),
  ]);

  if (error) {
    console.error(
      `Error fetching clip podium for category ${categoryId}, year ${year}:`,
      error,
    );
    return [];
  }

  return ((data ?? []) as any[]).map((row) => {
    const rawClip = Array.isArray(row.clip) ? row.clip[0] : row.clip;
    return {
      id: Number(row.id),
      user_id: String(row.user_id),
      year: Number(row.year),
      category_id: Number(row.category_id),
      clip_id: Number(row.clip_id),
      rank: Number(row.rank),
      clip: mapClipSummaryRow(rawClip, categoryNamesMap),
    };
  });
}

/**
 * Resolves public clip metadata for guest `localStorage` podium placements
 * without touching `ranking_clip_items`.
 */
export async function loadPodiumClipsByIds(
  client: SupabaseClient,
  categoryId: number,
  year: number,
  items: LocalClipPodiumPlacement[],
): Promise<RankingClipItem[]> {
  if (items.length === 0) return [];

  const uniqueClipIds = Array.from(new Set(items.map((item) => item.clipId)));

  const [{ data, error }, categoryNamesMap] = await Promise.all([
    client
      .from("clips")
      .select(
        "id, twitch_clip_id, url, embed_url, thumbnail_url, title, creator_name, duration, view_count, clip_created_at, twitch_game_id, game_id, category_name, stream_id, curated_state, is_deleted, game:games!game_id(name)",
      )
      .in("id", uniqueClipIds),
    loadTwitchCategoryNamesMap(client),
  ]);

  if (error) {
    console.error("Error fetching clips for podium preview:", error);
    return [];
  }

  const clipsById = new Map<number, RankingClipSummary>();
  for (const row of (data ?? []) as any[]) {
    const mapped = mapClipSummaryRow(row, categoryNamesMap);
    if (mapped) {
      clipsById.set(mapped.id, mapped);
    }
  }

  return items
    .toSorted((a, b) => a.rank - b.rank)
    .flatMap((item) => {
      const clip = clipsById.get(item.clipId);
      if (!clip) return [];
      return [
        {
          id: item.rank,
          user_id: "guest",
          year,
          category_id: categoryId,
          clip_id: item.clipId,
          rank: item.rank,
          clip,
        },
      ];
    });
}

export interface ClipRankingPageData {
  category: RankingCategory;
  year: number;
  podiumItems: RankingClipItem[];
  initialClips: ClipItem[];
  totalClips: number;
  filterOptions: ClipFilterOptions;
}

/**
 * Loads category metadata, initial eligible clip pool, filter facets, and user podium items.
 */
export async function loadClipRankingPageData(
  client: SupabaseClient,
  options: {
    slug?: string;
    year?: number;
    userId?: string;
  } = {},
): Promise<ClipRankingPageData | null> {
  const { slug = "clips", year = CURRENT_RANKING_YEAR, userId } = options;

  const category = await loadRankingCategoryBySlug(client, slug);
  if (!category) return null;

  const [
    podiumItems,
    { clips: initialClips, total: totalClips },
    filterOptions,
  ] = await Promise.all([
    userId
      ? loadPodiumClips(client, category.id, year, userId)
      : Promise.resolve([]),
    fetchClips(client, {
      year,
      rankingOnly: true,
      hideDuplicates: true,
      sort: "views_desc",
      limit: 24,
    }),
    loadClipFilterOptions(client, {
      year,
      rankingOnly: true,
      hideDuplicates: true,
    }),
  ]);

  return {
    category,
    year,
    podiumItems,
    initialClips,
    totalClips,
    filterOptions,
  };
}

/**
 * Assigns, swaps, moves, or replaces a clip in a podium slot (1 = Gold, 2 = Silver, 3 = Bronze)
 * atomically via the `assign_podium_clip` RPC.
 */
export async function assignPodiumClip(
  client: SupabaseClient,
  params: {
    categoryId: number;
    clipId: number;
    rank: number;
    year: number;
    userId: string;
  },
): Promise<{ success: boolean; error?: string }> {
  const { categoryId, clipId, rank, year } = params;

  if (![1, 2, 3].includes(rank)) {
    return {
      success: false,
      error: "El rango debe ser 1 (Oro), 2 (Plata) o 3 (Bronce).",
    };
  }

  const { error } = await client.rpc("assign_podium_clip", {
    p_category_id: categoryId,
    p_year: year,
    p_clip_id: clipId,
    p_rank: rank,
  });

  if (error) {
    console.error("Error assigning podium clip:", error);
    return { success: false, error: error.message };
  }

  return { success: true };
}

/**
 * Removes a clip from a podium slot for a given category, year, and user.
 */
export async function removePodiumClip(
  client: SupabaseClient,
  params: {
    categoryId: number;
    rank: number;
    year: number;
    userId: string;
  },
): Promise<{ success: boolean; error?: string }> {
  const { categoryId, rank, year, userId } = params;

  const { error } = await client
    .from("ranking_clip_items")
    .delete()
    .eq("user_id", userId)
    .eq("category_id", categoryId)
    .eq("year", year)
    .eq("rank", rank);

  if (error) {
    console.error("Error removing clip from podium:", error);
    return { success: false, error: error.message };
  }

  return { success: true };
}

/**
 * Extracts a Twitch clip slug/ID from a full Twitch URL or raw ID string.
 */
export function extractTwitchClipId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (/^[A-Za-z0-9_-]{8,128}$/.test(trimmed)) {
    return trimmed;
  }

  try {
    const url = new URL(trimmed);
    const embedClipParam = url.searchParams.get("clip");
    if (embedClipParam && /^[A-Za-z0-9_-]{8,128}$/.test(embedClipParam)) {
      return embedClipParam;
    }

    const segments = url.pathname
      .split("/")
      .map((s) => s.trim())
      .filter(Boolean);

    // https://clips.twitch.tv/<slug>
    if (
      url.hostname.toLowerCase() === "clips.twitch.tv" &&
      segments.length >= 1 &&
      /^[A-Za-z0-9_-]{8,128}$/.test(segments[0])
    ) {
      return segments[0];
    }

    // https://www.twitch.tv/<channel>/clip/<slug>
    const clipIdx = segments.findIndex((s) => s.toLowerCase() === "clip");
    if (
      clipIdx !== -1 &&
      segments[clipIdx + 1] &&
      /^[A-Za-z0-9_-]{8,128}$/.test(segments[clipIdx + 1])
    ) {
      return segments[clipIdx + 1];
    }
  } catch {
    // Not a valid URL
  }

  return null;
}

/**
 * Updates `curated_state` for a clip (`owner`/`manager` RLS enforced).
 */
export async function updateClipCuratedState(
  client: SupabaseClient,
  clipId: number,
  curatedState: ClipCuratedState,
): Promise<{ success: boolean; error?: string }> {
  const { error } = await client
    .from("clips")
    .update({ curated_state: curatedState })
    .eq("id", clipId);

  if (error) {
    console.error(`Error updating curated_state for clip ${clipId}:`, error);
    return { success: false, error: error.message };
  }

  return { success: true };
}

/**
 * Fetches a Twitch clip by URL or ID via Helix, validates it belongs to Knekro's
 * broadcaster ID, links `game_id` / `stream_id`, and upserts it as `approved` + `eligible`.
 */
export async function importAndApproveTwitchClip(
  supabaseAdmin: SupabaseClient,
  clipInput: string,
): Promise<{
  success: boolean;
  clipId?: number;
  title?: string;
  error?: string;
}> {
  const twitchClipId = extractTwitchClipId(clipInput);
  if (!twitchClipId) {
    return {
      success: false,
      error: "URL o ID de clip de Twitch no válido.",
    };
  }

  const clips = await getHelixClipsByIds([twitchClipId]);
  const clip = clips[0];
  if (!clip) {
    return {
      success: false,
      error: "No se encontró ese clip en Twitch.",
    };
  }

  const expectedBroadcasterId =
    import.meta?.env?.TWITCH_BROADCASTER_ID ||
    process.env.TWITCH_BROADCASTER_ID ||
    DEFAULT_TWITCH_BROADCASTER_ID;

  if (clip.broadcaster_id !== expectedBroadcasterId) {
    return {
      success: false,
      error: "El clip no pertenece al canal de Knekro.",
    };
  }

  const [{ data: existingClip }, gameRes, streamVodRes, categoryRes] =
    await Promise.all([
      supabaseAdmin
        .from("clips")
        .select("id, video_id, vod_offset, stream_id, category_name")
        .eq("twitch_clip_id", clip.id)
        .maybeSingle(),
      clip.game_id
        ? supabaseAdmin
            .from("games")
            .select("id")
            .eq("twitch_game_id", clip.game_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      clip.video_id
        ? supabaseAdmin
            .from("streams")
            .select("id")
            .eq("vod_id", clip.video_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      clip.game_id
        ? supabaseAdmin
            .from("twitch_categories")
            .select("name")
            .eq("twitch_category_id", clip.game_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

  let resolvedStreamId: number | null = streamVodRes.data?.id ?? null;

  if (!resolvedStreamId) {
    const clipMadridStr = toMadridDateTimeString(clip.created_at);
    const clipEpoch = getStreamMadridEpoch(clipMadridStr);
    if (clipEpoch !== null) {
      const clipDay = clipMadridStr.slice(0, 10);
      const { data: recentStreams } = await supabaseAdmin
        .from("streams")
        .select("id, started_at, ended_at")
        .lte("started_at", `${clipDay} 23:59:59`)
        .order("started_at", { ascending: false })
        .limit(10);

      for (const s of recentStreams ?? []) {
        const startEpoch = getStreamMadridEpoch(s.started_at);
        const endEpoch = s.ended_at
          ? getStreamMadridEpoch(s.ended_at)
          : getStreamMadridEpoch(toMadridDateTimeString());
        if (
          startEpoch !== null &&
          endEpoch !== null &&
          clipEpoch >= startEpoch &&
          clipEpoch <= endEpoch + 5 * 60 * 1000
        ) {
          resolvedStreamId = s.id;
          break;
        }
      }
    }
  }

  let resolvedCategoryName: string | null = null;
  if (!gameRes.data?.id && clip.game_id && clip.game_id !== "0") {
    resolvedCategoryName =
      categoryRes.data?.name ?? existingClip?.category_name ?? null;
    if (!resolvedCategoryName) {
      try {
        const helixGames = await getHelixGamesByIds([clip.game_id]);
        resolvedCategoryName = helixGames[0]?.name ?? null;
      } catch (err) {
        console.warn(
          "[Clips Import] Failed resolving category name via Helix:",
          err,
        );
      }
    }
  }

  const payload = buildClipUpsertPayload(clip, {
    gameId: gameRes.data?.id ?? null,
    categoryName: resolvedCategoryName,
    streamId: resolvedStreamId,
    existing: existingClip ?? null,
    syncedAtIso: new Date().toISOString(),
  });

  const { data: upserted, error } = await supabaseAdmin
    .from("clips")
    .upsert(
      {
        ...payload,
        curated_state: "approved",
        eligibility_status: "eligible",
      },
      { onConflict: "twitch_clip_id" },
    )
    .select("id, title")
    .single();

  if (error || !upserted) {
    console.error("Error importing Twitch clip:", error);
    return {
      success: false,
      error:
        error?.message ?? "No se pudo guardar el clip en la base de datos.",
    };
  }

  return {
    success: true,
    clipId: Number(upserted.id),
    title: String(upserted.title),
  };
}

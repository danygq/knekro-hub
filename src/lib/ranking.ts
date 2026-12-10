// Server-side helpers + data loaders for Rankings (/ranking).
// Import this from .astro frontmatter or API routes (SSR). Keep it free of
// `window`/`document` so it never touches the browser.

import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  GameDetails,
  GameStatus,
  GameStatusRef,
  RankingCategory,
  Tag,
} from "@/types";
import {
  fetchGames,
  loadGameFilterOptions,
  normalizeGameStatuses,
} from "./games.ts";
import { CACHE_TAGS, withRuntimeCache } from "./server-cache.ts";

export interface RankingGameItem {
  id: number;
  user_id: string;
  year: number;
  category_id: number;
  game_id: number;
  rank: number; // 1 = Gold, 2 = Silver, 3 = Bronze
  game: {
    id: number;
    name: string;
    cover_url: string | null;
    avg_vote: number | null;
    vote_count: number | null;
    statuses: GameStatusRef[];
  } | null;
}

function extractEmbeddedStatuses(rawGameStatuses: unknown): GameStatusRef[] {
  if (!Array.isArray(rawGameStatuses)) return [];
  const flattened = rawGameStatuses.flatMap((entry: any) =>
    Array.isArray(entry?.status)
      ? entry.status
      : entry?.status
        ? [entry.status]
        : [],
  );
  return normalizeGameStatuses(flattened);
}

/**
 * Loads all ranking categories ordered by display_order, then ID.
 */
export async function loadRankingCategories(
  client: SupabaseClient,
): Promise<RankingCategory[]> {
  try {
    return await withRuntimeCache(
      "ranking:categories",
      {
        ttl: 600,
        tags: [CACHE_TAGS.rankingCategories],
        name: "ranking-categories",
      },
      async () => {
        const { data, error } = await client
          .from("ranking_categories")
          .select(
            "id, name, slug, description, cover_url, display_order, created_at",
          )
          .order("display_order", { ascending: true })
          .order("id", { ascending: true });

        if (error) throw error;
        return (data as RankingCategory[]) ?? [];
      },
    );
  } catch (error) {
    console.error("Error fetching ranking categories:", error);
    return [];
  }
}

/**
 * Loads a single ranking category by its URL slug.
 */
export async function loadRankingCategoryBySlug(
  client: SupabaseClient,
  slug: string,
): Promise<RankingCategory | null> {
  const { data, error } = await client
    .from("ranking_categories")
    .select("id, name, slug, description, cover_url, display_order, created_at")
    .eq("slug", slug)
    .maybeSingle();

  if (error) {
    console.error(`Error fetching category with slug "${slug}":`, error);
    return null;
  }

  return (data as RankingCategory | null) ?? null;
}

/**
 * Loads top 3 podium items (Gold = 1, Silver = 2, Bronze = 3) for a category, year, and user.
 */
export async function loadPodiumGames(
  client: SupabaseClient,
  categoryId: number,
  year: number,
  userId?: string,
): Promise<RankingGameItem[]> {
  let query = client
    .from("ranking_items")
    .select(
      "id, user_id, year, category_id, game_id, rank, game:games!game_id(id, name, cover_url, avg_vote, vote_count, game_statuses:games_statuses(status:game_status(id, name)))",
    )
    .eq("category_id", categoryId)
    .eq("year", year)
    .in("rank", [1, 2, 3]);

  if (userId) {
    query = query.eq("user_id", userId);
  }

  const { data, error } = await query.order("rank", { ascending: true });

  if (error) {
    console.error(
      `Error fetching podium for category ${categoryId}, year ${year}:`,
      error,
    );
    return [];
  }

  return ((data ?? []) as any[]).map((row) => {
    const rawGame = Array.isArray(row.game) ? row.game[0] : row.game;
    return {
      id: Number(row.id),
      user_id: String(row.user_id),
      year: Number(row.year),
      category_id: Number(row.category_id),
      game_id: Number(row.game_id),
      rank: Number(row.rank),
      game: rawGame
        ? {
            id: Number(rawGame.id),
            name: String(rawGame.name),
            cover_url: rawGame.cover_url ?? null,
            avg_vote:
              rawGame.avg_vote != null ? Number(rawGame.avg_vote) : null,
            vote_count:
              rawGame.vote_count != null ? Number(rawGame.vote_count) : null,
            statuses: extractEmbeddedStatuses(rawGame.game_statuses),
          }
        : null,
    };
  });
}

export interface LocalPodiumPlacement {
  rank: 1 | 2 | 3;
  gameId: number;
}

/**
 * Resolves public game metadata for a set of local/guest podium placements
 * without touching `ranking_items`.
 */
export async function loadPodiumGamesByIds(
  client: SupabaseClient,
  categoryId: number,
  year: number,
  items: LocalPodiumPlacement[],
): Promise<RankingGameItem[]> {
  if (items.length === 0) return [];

  const uniqueGameIds = Array.from(new Set(items.map((item) => item.gameId)));

  const { data, error } = await client
    .from("games")
    .select(
      "id, name, cover_url, avg_vote, vote_count, game_statuses:games_statuses(status:game_status(id, name))",
    )
    .in("id", uniqueGameIds);

  if (error) {
    console.error("Error fetching games for podium preview:", error);
    return [];
  }

  const gamesById = new Map<number, RankingGameItem["game"]>();
  for (const row of (data ?? []) as any[]) {
    gamesById.set(Number(row.id), {
      id: Number(row.id),
      name: String(row.name),
      cover_url: row.cover_url ?? null,
      avg_vote: row.avg_vote != null ? Number(row.avg_vote) : null,
      vote_count: row.vote_count != null ? Number(row.vote_count) : null,
      statuses: extractEmbeddedStatuses(row.game_statuses),
    });
  }

  return items
    .slice()
    .sort((a, b) => a.rank - b.rank)
    .flatMap((item) => {
      const game = gamesById.get(item.gameId);
      if (!game) return [];
      return [
        {
          id: item.rank,
          user_id: "guest",
          year,
          category_id: categoryId,
          game_id: item.gameId,
          rank: item.rank,
          game,
        },
      ];
    });
}

export interface RankingCategoryPageData {
  category: RankingCategory;
  year: number;
  podiumItems: RankingGameItem[];
  initialGames: GameDetails[];
  totalGames: number;
  filterStatuses: GameStatus[];
  filterTags: Tag[];
}

/**
 * Loads category metadata, initial game pool, filter options, and user podium items (only when authenticated)
 * for any ranking category page.
 */
export async function loadRankingCategoryPageData(
  client: SupabaseClient,
  options: {
    slug: string;
    year?: number;
    userId?: string;
    scopeStatusIds?: number[];
    scopeTagIds?: number[];
    scopeTagMode?: "and" | "any";
    includedStatusIds?: number[];
    includedTagIds?: number[];
    tagMode?: "and" | "any";
  },
): Promise<RankingCategoryPageData | null> {
  const {
    slug,
    year = 2026,
    userId,
    scopeStatusIds,
    scopeTagIds,
    scopeTagMode,
    includedStatusIds = [],
    includedTagIds = [],
    tagMode = "any",
  } = options;

  const effectiveScopeStatusIds = scopeStatusIds ?? includedStatusIds;
  const effectiveScopeTagIds = scopeTagIds ?? includedTagIds;
  const effectiveScopeTagMode = scopeTagMode ?? tagMode;

  const category = await loadRankingCategoryBySlug(client, slug);
  if (!category) return null;

  const [
    podiumItems,
    { games: initialGames, total: totalGames },
    filterOptions,
  ] = await Promise.all([
    userId
      ? loadPodiumGames(client, category.id, year, userId)
      : Promise.resolve([]),
    loadRankingSearchGames(client, {
      limit: 24,
      scopeStatusIds: effectiveScopeStatusIds,
      scopeTagIds: effectiveScopeTagIds,
      scopeTagMode: effectiveScopeTagMode,
    }),
    loadGameFilterOptions(client, {
      statusIds: effectiveScopeStatusIds,
      tagIds: effectiveScopeTagIds,
      tagMode: effectiveScopeTagMode,
    }),
  ]);

  return {
    category,
    year,
    podiumItems,
    initialGames,
    totalGames,
    filterStatuses: filterOptions.statuses,
    filterTags: filterOptions.tags,
  };
}

/**
 * Searches and paginates games for the ranking assignable pool.
 * Delegates to {@link fetchGames} (backed by the `get_user_games` RPC) so that
 * both the catalog and ranking search surfaces share a single database round
 * trip instead of the previous two-stage countQuery + gamesQuery waterfall.
 *
 * Pass `scopeStatusIds` / `scopeTagIds` to scope the pool to specific category
 * criteria (e.g. `[2]` for "Vuela Alto"-only pages), while still allowing user-level
 * include/exclude status and tag filters on top.
 */
export async function loadRankingSearchGames(
  client: SupabaseClient,
  options: {
    query?: string;
    offset?: number;
    limit?: number;
    scopeStatusIds?: number[];
    scopeTagIds?: number[];
    scopeTagMode?: "and" | "any";
    includedStatusIds?: number[];
    excludedStatusIds?: number[];
    includedTagIds?: number[];
    excludedTagIds?: number[];
    tagMode?: "and" | "any";
  } = {},
): Promise<{ games: GameDetails[]; total: number }> {
  const {
    query = "",
    offset = 0,
    limit = 24,
    scopeStatusIds = [],
    scopeTagIds = [],
    scopeTagMode = "any",
    includedStatusIds = [],
    excludedStatusIds = [],
    includedTagIds = [],
    excludedTagIds = [],
    tagMode = "and",
  } = options;
  return fetchGames(client, {
    query,
    offset,
    limit,
    sort: "name_asc",
    scopeStatusIds,
    scopeTagIds,
    scopeTagMode,
    includedStatusIds,
    excludedStatusIds,
    includedTagIds,
    excludedTagIds,
    tagMode,
  });
}

/**
 * Assigns a game to a podium rank (1 = Gold, 2 = Silver, 3 = Bronze) for a given category, year, and user.
 * Handles removing any existing game in that rank or moving the game if already placed.
 */
export async function assignPodiumGame(
  client: SupabaseClient,
  params: {
    categoryId: number;
    gameId: number;
    rank: number;
    year: number;
    userId: string;
  },
): Promise<{ success: boolean; error?: string }> {
  const { categoryId, gameId, rank, year, userId } = params;

  if (![1, 2, 3].includes(rank)) {
    return {
      success: false,
      error: "El rango debe ser 1 (Oro), 2 (Plata) o 3 (Bronce).",
    };
  }

  // 1. Check if the game is already placed by this user in this podium
  const { data: existingGamePlacement } = await client
    .from("ranking_items")
    .select("id, rank")
    .eq("user_id", userId)
    .eq("category_id", categoryId)
    .eq("year", year)
    .eq("game_id", gameId)
    .maybeSingle();

  // 2. Check if another game occupies target rank for this user
  const { data: existingRankItem } = await client
    .from("ranking_items")
    .select("id, game_id")
    .eq("user_id", userId)
    .eq("category_id", categoryId)
    .eq("year", year)
    .eq("rank", rank)
    .maybeSingle();

  // If this game already is at this rank, nothing to do
  if (existingGamePlacement && existingGamePlacement.rank === rank) {
    return { success: true };
  }

  // If another game is at target rank and this game was elsewhere in the podium, swap them
  if (existingRankItem && existingGamePlacement) {
    const oldRank = existingGamePlacement.rank;
    await client.from("ranking_items").delete().eq("id", existingRankItem.id);

    await client
      .from("ranking_items")
      .update({ rank })
      .eq("id", existingGamePlacement.id);

    await client.from("ranking_items").insert({
      user_id: userId,
      year,
      category_id: categoryId,
      game_id: existingRankItem.game_id,
      rank: oldRank,
    });

    return { success: true };
  }

  // If another game is at target rank and this is a fresh game from grid, replace the occupant
  if (existingRankItem) {
    await client.from("ranking_items").delete().eq("id", existingRankItem.id);
  }

  // If this game was already in another rank, update its rank
  if (existingGamePlacement) {
    const { error } = await client
      .from("ranking_items")
      .update({ rank })
      .eq("id", existingGamePlacement.id);

    if (error) {
      console.error("Error moving podium game:", error);
      return { success: false, error: error.message };
    }
    return { success: true };
  }

  // Insert fresh assignment
  const { error } = await client.from("ranking_items").insert({
    user_id: userId,
    year,
    category_id: categoryId,
    game_id: gameId,
    rank,
  });

  if (error) {
    console.error("Error assigning podium game:", error);
    return { success: false, error: error.message };
  }

  return { success: true };
}

/**
 * Removes a game from a podium slot for a given category, year, and user.
 */
export async function removePodiumGame(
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
    .from("ranking_items")
    .delete()
    .eq("user_id", userId)
    .eq("category_id", categoryId)
    .eq("year", year)
    .eq("rank", rank);

  if (error) {
    console.error("Error removing game from podium:", error);
    return { success: false, error: error.message };
  }

  return { success: true };
}

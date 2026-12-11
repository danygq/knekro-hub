import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  GameCardData,
  GameDetailPageData,
  GameDetails,
  GamePlaySegment,
  GameRecentPlay,
  GameSortOption,
  GameStatus,
  Tag,
} from "@/types";
import type { Order } from "@/types/db.ts";
import { CACHE_TAGS, withRuntimeCache } from "../server-cache.ts";
import {
  formatSpanishFullDate,
  formatStreamDuration,
  formatStreamStartTime,
  formatVodOffsetClock,
  getStreamMadridEpoch,
} from "../time.ts";
import {
  buildTwitchSegmentUrl,
  buildTwitchStreamUrl,
  resolveWatchableVodId,
  scheduleMissingStreamVodsBackfill,
} from "../twitch/vods.ts";
import {
  extractEmbeddedStatuses,
  normalizeGameStatuses,
} from "./formatters.ts";

/**
 * Fetches lightweight card fields (`id, name, cover_url, vote_count, avg_vote, statuses, user_vote`)
 * directly from `games` without running the 100-stream `get_game_by_id_v4` join.
 */
export async function loadGameCardById(
  client: SupabaseClient,
  gameId: number,
  userId?: string,
): Promise<GameCardData | null> {
  const query = userId
    ? client
        .from("games")
        .select(
          "id, name, cover_url, vote_count, avg_vote, game_statuses:games_statuses(status:game_status(id, name)), user_votes:games_user_votes(vote)",
        )
        .eq("id", gameId)
        .eq("user_votes.user_id", userId)
        .maybeSingle()
    : client
        .from("games")
        .select(
          "id, name, cover_url, vote_count, avg_vote, game_statuses:games_statuses(status:game_status(id, name))",
        )
        .eq("id", gameId)
        .maybeSingle();

  const { data, error } = await query;

  if (error) {
    console.error("Error fetching game card by id:", error);
    return null;
  }

  if (!data) return null;

  const row = data as any;
  const rawUserVotes = Array.isArray(row.user_votes)
    ? row.user_votes
    : row.user_votes
      ? [row.user_votes]
      : [];
  const rawVote = rawUserVotes[0]?.vote;

  return {
    id: Number(row.id),
    name: String(row.name ?? ""),
    cover_url: row.cover_url ?? null,
    vote_count: row.vote_count != null ? Number(row.vote_count) : null,
    avg_vote: row.avg_vote != null ? Number(row.avg_vote) : null,
    statuses: extractEmbeddedStatuses(row.game_statuses),
    user_vote: rawVote != null ? Number(rawVote) : null,
  };
}

export async function loadGameStatuses(
  client: SupabaseClient,
  order: Order = { field: "name", options: { ascending: true } },
): Promise<GameStatus[]> {
  const { data, error } = await client
    .from("game_status")
    .select("id, name, games_with_this_status")
    .order(order.field, order.options);
  if (error) {
    console.error("Error fetching game statuses:", error);
    return [];
  }
  return data as GameStatus[];
}

export async function loadTags(
  client: SupabaseClient,
  order: Order = { field: "name", options: { ascending: true } },
): Promise<Tag[]> {
  const { data, error } = await client
    .from("tags")
    .select("id, name, games_with_this_tag")
    .gt("games_with_this_tag", 0)
    .order(order.field, order.options);
  if (error) {
    console.error("Error fetching tags:", error);
    return [];
  }
  return data as Tag[];
}

export interface GameFilterScope {
  statusIds?: number[];
  tagIds?: number[];
  tagMode?: "and" | "any";
}

export interface GameFilterOptions {
  statuses: GameStatus[];
  tags: Tag[];
}

/**
 * Loads available status and tag filter options with accurate counts.
 * When a base scope is provided (e.g. a category-scoped ranking page),
 * counts are computed strictly within that scoped game pool.
 */
export async function loadGameFilterOptions(
  client: SupabaseClient,
  scope?: GameFilterScope,
): Promise<GameFilterOptions> {
  const scopeStatusIds = Array.from(new Set(scope?.statusIds ?? [])).toSorted(
    (a, b) => a - b,
  );
  const scopeTagIds = Array.from(new Set(scope?.tagIds ?? [])).toSorted(
    (a, b) => a - b,
  );
  const scopeTagMode = scope?.tagMode ?? "any";
  const isScoped = scopeStatusIds.length > 0 || scopeTagIds.length > 0;

  const cacheKey = isScoped
    ? `games:filter-options:s=${scopeStatusIds.join(",")}:t=${scopeTagIds.join(",")}:m=${scopeTagMode}`
    : "games:filter-options:all";

  try {
    return await withRuntimeCache(
      cacheKey,
      {
        ttl: 300,
        tags: [CACHE_TAGS.gamesFilters],
        name: "games-filter-options",
      },
      async () => {
        if (isScoped) {
          const { data, error } = await client.rpc("get_scoped_game_filters", {
            p_scope_status: scopeStatusIds,
            p_scope_tags: scopeTagIds,
            p_scope_tag_mode: scopeTagMode,
          });

          if (error || !data) {
            throw error ?? new Error("Empty scoped game filters payload");
          }

          const raw = data as {
            statuses?: Array<{
              id: number;
              name: string;
              games_with_this_status: number;
            }>;
            tags?: Array<{
              id: number;
              name: string;
              games_with_this_tag: number;
            }>;
          };

          const statuses: GameStatus[] = Array.isArray(raw.statuses)
            ? raw.statuses.map((s) => ({
                id: Number(s.id),
                name: String(s.name),
                games_with_this_status: Number(s.games_with_this_status ?? 0),
              }))
            : [];

          const tags: Tag[] = Array.isArray(raw.tags)
            ? raw.tags.map((t) => ({
                id: Number(t.id),
                name: String(t.name),
                games_with_this_tag: Number(t.games_with_this_tag ?? 0),
              }))
            : [];

          return { statuses, tags };
        }

        const [statusesRes, tagsRes] = await Promise.all([
          client
            .from("game_status")
            .select("id, name, games_with_this_status")
            .order("name", { ascending: true }),
          client
            .from("tags")
            .select("id, name, games_with_this_tag")
            .gt("games_with_this_tag", 0)
            .order("name", { ascending: true }),
        ]);

        if (statusesRes.error) throw statusesRes.error;
        if (tagsRes.error) throw tagsRes.error;

        const allStatuses = (statusesRes.data ?? []) as GameStatus[];
        const tags = (tagsRes.data ?? []) as Tag[];

        return {
          statuses: allStatuses.filter((s) => s.games_with_this_status > 0),
          tags,
        };
      },
    );
  } catch (error) {
    console.error(
      isScoped
        ? "Error fetching scoped game filters:"
        : "Error fetching game filter options:",
      error,
    );
    return { statuses: [], tags: [] };
  }
}

export interface LoadGameByIdOptions {
  backfillVods?: boolean;
}

/**
 * Fetch a single game by id with tags, vote stats, user vote, and stream play history
 * using the atomic `get_game_by_id_v4` Postgres RPC.
 */
export async function loadGameById(
  client: SupabaseClient,
  gameId: number,
  userId?: string,
  options?: LoadGameByIdOptions,
): Promise<GameDetailPageData | null> {
  const { data, error } = await client
    .rpc("get_game_by_id_v4", {
      p_game_id: gameId,
      p_user_id: userId ?? null,
    })
    .maybeSingle();

  if (error) {
    console.error("Error fetching game by id via RPC:", error);
    return null;
  }

  if (!data) return null;

  const raw = data as any;
  const rawPlaysInput = raw.recent_plays;
  const rawPlays: any[] = Array.isArray(rawPlaysInput)
    ? rawPlaysInput
    : typeof rawPlaysInput === "string"
      ? JSON.parse(rawPlaysInput)
      : [];

  if (options?.backfillVods && rawPlays.length > 0) {
    const backfillCandidates = rawPlays.map((p) => ({
      id: p.stream_id,
      started_at: p.started_at,
      ended_at: p.ended_at,
      twitch_id: p.twitch_id,
      vod_id: p.vod_id,
    }));
    scheduleMissingStreamVodsBackfill(backfillCandidates);
  }

  const recentPlays: GameRecentPlay[] = rawPlays.map((rawPlay) => {
    const startedAt = String(rawPlay.started_at);
    const endedAt = rawPlay.ended_at ? String(rawPlay.ended_at) : null;
    const vodId: string | null = rawPlay.vod_id ? String(rawPlay.vod_id) : null;
    const vodAvailable = rawPlay.vod_available !== false;
    const isLive = endedAt == null;
    const effectiveVodId = resolveWatchableVodId({
      vodId,
      vodAvailable,
      startedAt,
      endedAt,
      isLive,
    });
    const streamStartEpoch = getStreamMadridEpoch(startedAt);

    const startDatePrefix = startedAt.slice(0, 10);
    const endDatePrefix = endedAt ? endedAt.slice(0, 10) : null;
    const spansNextDay =
      endDatePrefix != null && startDatePrefix !== endDatePrefix;

    const rawSegments: any[] = Array.isArray(rawPlay.segments)
      ? rawPlay.segments
      : [];

    const segments: GamePlaySegment[] = rawSegments.map((seg) => {
      const segStart = String(seg.event_timestamp || seg.created_at);
      const segEnd = seg.ended_at ? String(seg.ended_at) : null;
      const isCurrent = Boolean(seg.is_current);
      const segStartEpoch = getStreamMadridEpoch(segStart);
      const offsetSeconds =
        streamStartEpoch && segStartEpoch
          ? Math.max(0, Math.floor((segStartEpoch - streamStartEpoch) / 1000))
          : 0;

      return {
        id: Number(seg.id),
        event_timestamp: segStart,
        ended_at: segEnd,
        created_at: String(seg.created_at),
        category_name: seg.category_name ?? null,
        is_current: isCurrent,
        start_time: formatStreamStartTime(segStart),
        end_time: isCurrent ? "En curso" : formatStreamStartTime(segEnd),
        duration_text: formatStreamDuration(segStart, segEnd),
        offset_seconds: offsetSeconds,
        offset_text: formatVodOffsetClock(offsetSeconds),
        twitch_url: buildTwitchSegmentUrl(
          effectiveVodId,
          isCurrent,
          offsetSeconds,
        ),
      };
    });

    return {
      stream_id: Number(rawPlay.stream_id),
      started_at: startedAt,
      ended_at: endedAt,
      twitch_id: rawPlay.twitch_id ?? null,
      vod_id: vodId,
      vod_available: vodAvailable,
      twitch_url: buildTwitchStreamUrl(effectiveVodId, isLive),
      date_text: formatSpanishFullDate(startDatePrefix),
      start_time_text: formatStreamStartTime(startedAt),
      end_time_text: endedAt ? formatStreamStartTime(endedAt) : "En directo",
      spans_next_day: spansNextDay,
      total_duration_text: formatStreamDuration(startedAt, endedAt),
      is_live: isLive,
      segments,
    };
  });

  return {
    id: Number(raw.id),
    name: raw.name,
    cover_url: raw.cover_url,
    vote_count: raw.vote_count != null ? Number(raw.vote_count) : null,
    avg_vote: raw.avg_vote != null ? Number(raw.avg_vote) : null,
    statuses: normalizeGameStatuses(raw.statuses),
    twitch_game_id: raw.twitch_game_id ?? null,
    steam_game_id: raw.steam_game_id != null ? Number(raw.steam_game_id) : null,
    last_played_at: raw.last_played_at ?? null,
    user_vote: raw.user_vote != null ? Number(raw.user_vote) : null,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    recent_plays: recentPlays,
  };
}

export interface FetchGamesParams {
  query?: string;
  includedStatusIds?: number[];
  excludedStatusIds?: number[];
  includedTagIds?: number[];
  excludedTagIds?: number[];
  tagMode?: "and" | "any";
  scopeStatusIds?: number[];
  scopeTagIds?: number[];
  scopeTagMode?: "and" | "any";
  sort?: GameSortOption;
  offset?: number;
  limit?: number;
  userId?: string;
}

/**
 * Executes a single parameterized query via the `get_user_games_v2` Postgres RPC,
 * supporting searching, status filtering, multi-column sorting (including personal user votes),
 * and DB-level pagination.
 */
export async function fetchGames(
  client: SupabaseClient,
  params: FetchGamesParams = {},
): Promise<{ games: GameDetails[]; total: number }> {
  const {
    query = "",
    includedStatusIds = [],
    excludedStatusIds = [],
    includedTagIds = [],
    excludedTagIds = [],
    tagMode = "and",
    scopeStatusIds = [],
    scopeTagIds = [],
    scopeTagMode = "any",
    sort = "name_asc",
    offset = 0,
    limit = 24,
    userId,
  } = params;

  const { data, error } = await client.rpc("get_user_games_v2", {
    p_user_id: userId ?? null,
    p_search: query,
    p_inc_status: includedStatusIds,
    p_exc_status: excludedStatusIds,
    p_inc_tags: includedTagIds,
    p_exc_tags: excludedTagIds,
    p_sort: sort,
    p_limit: limit,
    p_offset: offset,
    p_tag_mode: tagMode,
    p_scope_status: scopeStatusIds,
    p_scope_tags: scopeTagIds,
    p_scope_tag_mode: scopeTagMode,
  });

  if (error) {
    console.error("Error fetching games via RPC:", error);
    return { games: [], total: 0 };
  }

  const rows = (data ?? []) as any[];
  const total = rows.length > 0 ? Number(rows[0].total_count) : 0;

  const games: GameDetails[] = rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    cover_url: row.cover_url,
    vote_count: row.vote_count,
    avg_vote: row.avg_vote != null ? Number(row.avg_vote) : null,
    statuses: normalizeGameStatuses(row.statuses),
    user_vote: row.user_vote != null ? [{ vote: Number(row.user_vote) }] : [],
  }));

  return { games, total };
}

/**
 * Loads the most recently played games for the homepage via `get_recent_games_v2` RPC.
 */
export async function loadRecentGames(
  client: SupabaseClient,
  options?: { userId?: string; limit?: number },
): Promise<GameDetails[]> {
  const { data, error } = await client.rpc("get_recent_games_v2", {
    p_user_id: options?.userId ?? null,
    p_limit: options?.limit ?? 5,
  });

  if (error || !Array.isArray(data)) {
    if (error) {
      console.error("Error executing get_recent_games_v2 RPC:", error);
    }
    return [];
  }

  return (data as any[]).map((row) => ({
    id: Number(row.id),
    name: row.name,
    cover_url: row.cover_url,
    vote_count: row.vote_count,
    avg_vote: row.avg_vote != null ? Number(row.avg_vote) : null,
    last_played_at: row.last_played_at ?? null,
    statuses: normalizeGameStatuses(row.statuses),
    user_vote: row.user_vote != null ? [{ vote: Number(row.user_vote) }] : [],
  }));
}

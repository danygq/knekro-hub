// Server-side helpers + data loader for the games library (/games).
// Import this from an .astro frontmatter (SSR). Keep it free of
// `window`/`document` so it never touches the browser.

import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  GameCardData,
  GameDetailPageData,
  GameDetails,
  GamePlaySegment,
  GameRecentPlay,
  GameSortOption,
  GameStatus,
  GameStatusRef,
  Tag,
} from "@/types";
import type { Order } from "@/types/db.ts";
import { userHasAnyRole } from "./roles.ts";
import { CACHE_TAGS, withRuntimeCache } from "./server-cache.ts";
import {
  formatSpanishFullDate,
  formatStreamDuration,
  formatStreamStartTime,
  formatVodOffsetClock,
  getStreamMadridEpoch,
} from "./time.ts";
import {
  buildTwitchSegmentUrl,
  buildTwitchStreamUrl,
  scheduleMissingStreamVodsBackfill,
} from "./twitch/vods.ts";

/** Format an average: whole numbers as integers, otherwise max 1 decimal. */
export function formatAvg(avg: number): string {
  return Number.isInteger(avg) ? String(avg) : avg.toFixed(1);
}

/**
 * Normalizes a raw `statuses` payload (JSON array or JSON string) into a
 * deduplicated, alphabetically sorted list of `GameStatusRef` entries.
 */
export function normalizeGameStatuses(raw: unknown): GameStatusRef[] {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];

  const byId = new Map<number, GameStatusRef>();
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const id = Number((item as { id?: unknown }).id);
    const name = String((item as { name?: unknown }).name ?? "").trim();
    if (!Number.isInteger(id) || id <= 0 || !name) continue;
    if (!byId.has(id)) {
      byId.set(id, { id, name });
    }
  }

  return Array.from(byId.values()).sort((a, b) =>
    a.name.localeCompare(b.name, "es"),
  );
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
 * Parses a vote value from form data or JSON (`null`, `"null"`, or integer `1..10`).
 */
export function parseVoteValue(
  raw: FormDataEntryValue | string | number | null | undefined,
): { valid: true; vote: number | null } | { valid: false } {
  if (raw === null || raw === undefined || raw === "null") {
    return { valid: true, vote: null };
  }

  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 1 && raw <= 10
      ? { valid: true, vote: raw }
      : { valid: false };
  }

  if (typeof raw !== "string") {
    return { valid: false };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false };
  }

  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10) {
    return { valid: false };
  }

  return { valid: true, vote: parsed };
}

/**
 * Toggles or sets the authenticated user's vote via the atomic `toggle_game_vote` RPC
 * and returns lightweight `GameCardData` for `<GameCard>` / `<GameDetailVoting>`.
 */
export async function toggleGameVote(
  client: SupabaseClient,
  gameId: number,
  vote: number | null,
): Promise<{ game: GameCardData | null; error?: string }> {
  const { data, error } = await client
    .rpc("toggle_game_vote", {
      p_game_id: gameId,
      p_vote: vote,
    })
    .maybeSingle();

  if (error) {
    console.error("Error toggling game vote via RPC:", error);
    return { game: null, error: error.message };
  }

  if (!data) {
    return { game: null };
  }

  const row = data as any;
  return {
    game: {
      id: Number(row.id),
      name: String(row.name ?? ""),
      cover_url: row.cover_url ?? null,
      vote_count: row.vote_count != null ? Number(row.vote_count) : null,
      avg_vote: row.avg_vote != null ? Number(row.avg_vote) : null,
      statuses: normalizeGameStatuses(row.statuses),
      user_vote: row.user_vote != null ? Number(row.user_vote) : null,
    },
  };
}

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

/**
 * Parses comma-separated strings or string arrays into deduplicated positive integer IDs.
 */
export function parseIdList(
  raw: string | string[] | null | undefined,
): number[] {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const ids = list
    .flatMap((v) => v.split(","))
    .map((v) => Number(v.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  return Array.from(new Set(ids));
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
  const scopeStatusIds = Array.from(new Set(scope?.statusIds ?? [])).sort(
    (a, b) => a - b,
  );
  const scopeTagIds = Array.from(new Set(scope?.tagIds ?? [])).sort(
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
    const isLive = endedAt == null;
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
        twitch_url: buildTwitchSegmentUrl(vodId, isCurrent, offsetSeconds),
      };
    });

    return {
      stream_id: Number(rawPlay.stream_id),
      started_at: startedAt,
      ended_at: endedAt,
      twitch_id: rawPlay.twitch_id ?? null,
      vod_id: vodId,
      twitch_url: buildTwitchStreamUrl(vodId, isLive),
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

export interface UpdateGameStatusesResult {
  success: boolean;
  status?: number;
  error?: string;
  gameId: number;
  statuses: GameStatusRef[];
}

/**
 * Updates a game's assigned statuses in `public.games_statuses` and logs an
 * immutable audit entry in `public.audit_logs`.
 * Requires at least one valid status and is strictly executed for website
 * mutations by authorized owners and managers.
 */
export async function updateGameStatusesWithAudit(
  client: SupabaseClient,
  actorId: string,
  gameId: number,
  newStatusIds: number[],
): Promise<UpdateGameStatusesResult> {
  const uniqueNewIds = Array.from(
    new Set(newStatusIds.filter((id) => Number.isInteger(id) && id > 0)),
  );

  if (uniqueNewIds.length === 0) {
    return {
      success: false,
      status: 400,
      error: "Debes seleccionar al menos un estado",
      gameId,
      statuses: [],
    };
  }

  // 1 & 2. Fetch target game info/statuses and validate requested status IDs in parallel
  const [
    { data: currentGame, error: fetchGameError },
    { data: validStatusesRaw, error: fetchStatusesError },
  ] = await Promise.all([
    client
      .from("games")
      .select(
        "id, name, game_statuses:games_statuses(status:game_status(id, name))",
      )
      .eq("id", gameId)
      .maybeSingle(),
    client.from("game_status").select("id, name").in("id", uniqueNewIds),
  ]);

  if (fetchGameError || !currentGame) {
    console.error("Error fetching game for status update:", fetchGameError);
    return {
      success: false,
      status: fetchGameError ? 500 : 404,
      error: "Juego no encontrado",
      gameId,
      statuses: [],
    };
  }

  if (fetchStatusesError || !validStatusesRaw) {
    console.error("Error fetching game statuses:", fetchStatusesError);
    return {
      success: false,
      status: 500,
      error: "Error al validar los estados",
      gameId,
      statuses: [],
    };
  }

  const newStatuses = normalizeGameStatuses(validStatusesRaw);
  if (newStatuses.length !== uniqueNewIds.length) {
    return {
      success: false,
      status: 400,
      error: "Uno o más estados no son válidos",
      gameId,
      statuses: [],
    };
  }

  const oldStatuses = extractEmbeddedStatuses(
    (currentGame as any).game_statuses,
  );

  const oldIdSet = new Set(oldStatuses.map((s) => s.id));
  const newIdSet = new Set(newStatuses.map((s) => s.id));

  const toInsert = newStatuses
    .filter((s) => !oldIdSet.has(s.id))
    .map((s) => ({ game_id: gameId, status_id: s.id }));
  const toDelete = oldStatuses
    .filter((s) => !newIdSet.has(s.id))
    .map((s) => s.id);

  // If status set is already identical, no mutation needed
  if (toInsert.length === 0 && toDelete.length === 0) {
    return {
      success: true,
      gameId,
      statuses: newStatuses,
    };
  }

  // 3. Insert additions first so the game never momentarily has 0 statuses
  if (toInsert.length > 0) {
    const { error: insertError } = await client
      .from("games_statuses")
      .upsert(toInsert, { onConflict: "game_id,status_id" });

    if (insertError) {
      console.error("Error inserting game statuses in database:", insertError);
      return {
        success: false,
        status: 500,
        error: "Error al actualizar los estados del juego",
        gameId,
        statuses: oldStatuses,
      };
    }
  }

  if (toDelete.length > 0) {
    const { error: deleteError } = await client
      .from("games_statuses")
      .delete()
      .eq("game_id", gameId)
      .in("status_id", toDelete);

    if (deleteError) {
      console.error(
        "Error deleting old game statuses in database:",
        deleteError,
      );
      return {
        success: false,
        status: 500,
        error: "Error al actualizar los estados del juego",
        gameId,
        statuses: oldStatuses,
      };
    }
  }

  // 4. Insert audit log row
  const oldLabel =
    oldStatuses.length > 0
      ? oldStatuses.map((s) => s.name).join(", ")
      : "Sin estado";
  const newLabel = newStatuses.map((s) => s.name).join(", ");
  const description =
    oldStatuses.length > 0
      ? `Estados de "${currentGame.name}" actualizados de "${oldLabel}" a "${newLabel}"`
      : `Estados de "${currentGame.name}" establecidos a "${newLabel}"`;

  const { error: auditError } = await client.from("audit_logs").insert({
    user_id: actorId,
    action_type: "UPDATE_GAME_STATUS",
    entity_type: "games",
    entity_id: gameId,
    old_value: { statuses: oldStatuses },
    new_value: { statuses: newStatuses },
    description,
  });

  if (auditError) {
    console.error("Error creating audit log entry:", auditError);
  }

  return {
    success: true,
    gameId,
    statuses: newStatuses,
  };
}

export type GameEditorAuthResult =
  | {
      ok: true;
      dbClient: SupabaseClient;
      userId: string;
      gameId: number;
      form: FormData;
    }
  | { ok: false; response: Response };

/**
 * Validates POST method, authenticated session, owner/manager role, and positive integer `game_id`
 * for HTMX game-editing endpoints.
 */
export async function authorizeGameEditorRequest(
  request: Request,
  locals: App.Locals,
): Promise<GameEditorAuthResult> {
  if (request.method !== "POST") {
    return {
      ok: false,
      response: new Response(null, { status: 405, headers: { Allow: "POST" } }),
    };
  }

  const dbClient = locals.supabase;
  const user = locals.user;

  if (!user) {
    return {
      ok: false,
      response: new Response("Unauthorized", {
        status: 401,
        headers: { "HX-Redirect": "/auth/session-expired" },
      }),
    };
  }

  const canEdit = await userHasAnyRole(dbClient, user.id, ["owner", "manager"]);
  if (!canEdit) {
    return { ok: false, response: new Response("Forbidden", { status: 403 }) };
  }

  const form = await request.formData();
  const gameIdRaw = form.get("game_id");
  const gameId = Number(gameIdRaw);

  if (!gameIdRaw || !Number.isInteger(gameId) || gameId <= 0) {
    return {
      ok: false,
      response: new Response("ID de juego inválido", { status: 400 }),
    };
  }

  return { ok: true, dbClient, userId: user.id, gameId, form };
}

export interface UpdateGameFieldResult {
  success: boolean;
  status?: number;
  error?: string;
  gameId: number;
  name: string;
  coverUrl: string | null;
}

async function updateGameMetadata(
  client: SupabaseClient,
  gameId: number,
  patch: { name?: string; cover_url?: string | null },
  errorMessage: string,
): Promise<UpdateGameFieldResult> {
  const { data, error } = await client
    .from("games")
    .update(patch)
    .eq("id", gameId)
    .select("id, name, cover_url")
    .maybeSingle();

  if (error) {
    console.error("Error updating game metadata in database:", error);
    return {
      success: false,
      status: 500,
      error: errorMessage,
      gameId,
      name: patch.name ?? "",
      coverUrl: patch.cover_url ?? null,
    };
  }

  if (!data) {
    return {
      success: false,
      status: 404,
      error: "Juego no encontrado",
      gameId,
      name: patch.name ?? "",
      coverUrl: patch.cover_url ?? null,
    };
  }

  return {
    success: true,
    gameId: Number(data.id),
    name: data.name ?? "",
    coverUrl: data.cover_url ?? null,
  };
}

/**
 * Updates a game's display name (`games.name`) and returns the persisted row fields.
 */
export async function updateGameName(
  client: SupabaseClient,
  gameId: number,
  name: string,
): Promise<UpdateGameFieldResult> {
  return updateGameMetadata(
    client,
    gameId,
    { name },
    "Error al actualizar el nombre del juego",
  );
}

/**
 * Updates a game's cover URL (`games.cover_url`) and returns the persisted row fields.
 */
export async function updateGameCoverUrl(
  client: SupabaseClient,
  gameId: number,
  coverUrl: string | null,
): Promise<UpdateGameFieldResult> {
  return updateGameMetadata(
    client,
    gameId,
    { cover_url: coverUrl },
    "Error al actualizar la portada del juego",
  );
}

import type { SupabaseClient } from "@supabase/supabase-js";
import type { GameCardData, GameStatusRef } from "@/types";
import { userHasAnyRole } from "../roles.ts";
import {
  extractEmbeddedStatuses,
  normalizeGameStatuses,
} from "./formatters.ts";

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

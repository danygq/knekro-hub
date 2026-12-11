import type { SupabaseClient } from "@supabase/supabase-js";
import { isTwitchCategoryExcluded } from "./categories.ts";
import { toMadridDateTimeString } from "../time.ts";
import { resolveGameCover } from "../covers.ts";
import { syncGameTags } from "../steam-tags.ts";

export interface ReconcileGameResult {
  action: "matched_by_id" | "updated_by_name" | "created" | "skipped";
  game?: {
    id: number;
    name: string | null;
    twitch_game_id: string | null;
    last_played_at?: string | null;
  } | null;
}

/**
 * Reconciles a game played on Twitch with the `public.games` table:
 * 1. Lookup by `twitch_game_id`: Check if a game exists with `twitch_game_id = category_id`.
 *    Updates `last_played_at` with the event's Madrid timestamp.
 * 2. Fallback Lookup by `name` (case-insensitive): If not found by ID, query `games` via `.ilike('name', category_name)`.
 *    If found with `twitch_game_id IS NULL`, update the existing record to backfill `twitch_game_id` and `last_played_at`.
 *    Also fetches a cover (IGDB with SteamGridDB fallback) when `cover_url` is null.
 * 3. Create New Game: If neither query yields a match, insert a new record with `last_played_at = timestamp`
 *    and assign the default status (`status_id = 11`, "EN PROGRESO") in `public.games_statuses`.
 *    Immediately attempts a cover fetch (IGDB with SteamGridDB fallback) and writes `cover_url` if a match is found.
 */
export async function reconcileGame(
  supabaseAdmin: SupabaseClient,
  categoryId: string | null | undefined,
  categoryName: string | null | undefined,
  eventTimestamp?: string | null,
  streamId?: number | null,
): Promise<ReconcileGameResult> {
  const trimmedId = categoryId?.trim();
  const trimmedName = categoryName?.trim();
  const timestamp = eventTimestamp || toMadridDateTimeString();

  // Guard: Skip if ID or Name is absent, invalid, or belongs to non-game/ignored categories
  const isExcluded =
    trimmedId && trimmedName && trimmedId !== "0"
      ? await isTwitchCategoryExcluded(supabaseAdmin, trimmedId)
      : false;

  if (!trimmedId || !trimmedName || trimmedId === "0" || isExcluded) {
    const reason =
      !trimmedId || !trimmedName
        ? "missing ID or name"
        : trimmedId === "0"
          ? "category ID is 0"
          : "ignored category";
    console.log(
      `[Twitch Reconcile] Skipped: category="${trimmedName}" (id: ${trimmedId}) - reason: ${reason}`,
    );
    return { action: "skipped" };
  }

  // 1. Lookup by twitch_game_id
  const { data: existingById, error: idError } = await supabaseAdmin
    .from("games")
    .select("id, name, twitch_game_id, last_played_at")
    .eq("twitch_game_id", trimmedId)
    .maybeSingle();

  if (idError) {
    console.error(
      "[Twitch Reconcile] Error looking up game by twitch_game_id:",
      idError,
    );
  }

  if (existingById) {
    if (streamId) {
      console.log(
        `[Twitch Reconcile] Game "${existingById.name}" already exists in database (twitch_game_id: ${trimmedId}, id: ${existingById.id}). Updating last_played_at: ${timestamp}...`,
      );
      const { error: updatePlayedError } = await supabaseAdmin
        .from("games")
        .update({ last_played_at: timestamp })
        .eq("id", existingById.id);

      if (updatePlayedError) {
        console.error(
          `[Twitch Reconcile] Failed to update last_played_at for "${existingById.name}":`,
          updatePlayedError,
        );
      }
    } else {
      console.log(
        `[Twitch Reconcile] Game "${existingById.name}" matched (id: ${existingById.id}) but stream is offline. Skipping last_played_at update.`,
      );
    }
    return { action: "matched_by_id", game: existingById };
  }

  // 2. Fallback Lookup by name (Case-Insensitive)
  const { data: matchedByName, error: nameError } = await supabaseAdmin
    .from("games")
    .select("id, name, twitch_game_id, last_played_at")
    .ilike("name", trimmedName)
    .limit(1)
    .maybeSingle();

  if (nameError) {
    console.error(
      "[Twitch Reconcile] Error looking up game by name:",
      nameError,
    );
  }

  if (matchedByName) {
    if (!matchedByName.twitch_game_id) {
      console.log(
        `[Twitch Reconcile] Matched existing game "${matchedByName.name}" (id: ${matchedByName.id}) by name. Backfilling twitch_game_id: ${trimmedId}${streamId ? ` and last_played_at: ${timestamp}` : ""}...`,
      );
      const updatePayload: Record<string, unknown> = {
        twitch_game_id: trimmedId,
      };
      if (streamId) {
        updatePayload.last_played_at = timestamp;
      }
      const { data: updatedGame, error: updateError } = await supabaseAdmin
        .from("games")
        .update(updatePayload)
        .eq("id", matchedByName.id)
        .select("id, name, twitch_game_id, cover_url, last_played_at")
        .single();

      if (updateError) {
        console.error(
          `[Twitch Reconcile] Failed to backfill twitch_game_id for "${matchedByName.name}":`,
          updateError,
        );
        return { action: "updated_by_name", game: matchedByName };
      }
      console.log(
        `[Twitch Reconcile] Successfully linked game "${matchedByName.name}" (id: ${matchedByName.id}) to twitch_game_id: ${trimmedId}.`,
      );

      // Attempt cover fetch (IGDB with SteamGridDB fallback) when cover_url is still null
      if (!updatedGame.cover_url) {
        console.log(
          `[Twitch Reconcile] cover_url is null for "${updatedGame.name}" (id: ${updatedGame.id}) — attempting cover lookup (IGDB with SteamGridDB fallback)...`,
        );
        try {
          const coverResult = await resolveGameCover(updatedGame.name ?? "");
          if (coverResult) {
            const { error: coverError } = await supabaseAdmin
              .from("games")
              .update({ cover_url: coverResult.url })
              .eq("id", updatedGame.id);
            if (coverError) {
              console.error(
                `[Twitch Reconcile] Failed to set cover_url for "${updatedGame.name}" (id: ${updatedGame.id}):`,
                coverError,
              );
            } else {
              console.log(
                `[Twitch Reconcile] cover_url set for "${updatedGame.name}" (id: ${updatedGame.id}) via ${coverResult.source}: ${coverResult.url}`,
              );
            }
          } else {
            console.log(
              `[Twitch Reconcile] No cover found on IGDB or SteamGridDB for "${updatedGame.name}" (id: ${updatedGame.id}), cover_url left null.`,
            );
          }
        } catch (coverErr) {
          console.error(
            `[Twitch Reconcile] Unexpected error during cover lookup for "${updatedGame.name}":`,
            coverErr,
          );
        }
      } else {
        console.log(
          `[Twitch Reconcile] cover_url already set for "${updatedGame.name}" (id: ${updatedGame.id}), skipping cover lookup.`,
        );
      }

      // Attempt Steam tags sync if game has no tags yet
      const { count: existingTagsCount } = await supabaseAdmin
        .from("games_tags")
        .select("tag_id", { count: "exact", head: true })
        .eq("game_id", updatedGame.id);

      if (!existingTagsCount) {
        console.log(
          `[Twitch Reconcile] No tags found for "${updatedGame.name}" (id: ${updatedGame.id}) — attempting Steam tags sync...`,
        );
        try {
          const tagSyncResult = await syncGameTags(
            supabaseAdmin,
            updatedGame.id,
            updatedGame.name ?? "",
          );
          if (tagSyncResult.tags.length > 0) {
            console.log(
              `[Twitch Reconcile] Synced ${tagSyncResult.tags.length} Steam tags for "${updatedGame.name}" (id: ${updatedGame.id}).`,
            );
          }
        } catch (tagErr) {
          console.error(
            `[Twitch Reconcile] Unexpected error during Steam tags sync for "${updatedGame.name}":`,
            tagErr,
          );
        }
      }

      return { action: "updated_by_name", game: updatedGame };
    }

    if (streamId) {
      console.log(
        `[Twitch Reconcile] Matched existing game "${matchedByName.name}" (id: ${matchedByName.id}) by name, updating last_played_at: ${timestamp}...`,
      );
      const { error: updatePlayedError } = await supabaseAdmin
        .from("games")
        .update({ last_played_at: timestamp })
        .eq("id", matchedByName.id);

      if (updatePlayedError) {
        console.error(
          `[Twitch Reconcile] Failed to update last_played_at for "${matchedByName.name}":`,
          updatePlayedError,
        );
      }
    } else {
      console.log(
        `[Twitch Reconcile] Matched existing game "${matchedByName.name}" (id: ${matchedByName.id}) by name but stream is offline. Skipping last_played_at update.`,
      );
    }

    return { action: "matched_by_id", game: matchedByName };
  }

  // 3. Create New Game
  const initialPlayedAt = streamId ? timestamp : null;
  console.log(
    `[Twitch Reconcile] Game "${trimmedName}" (twitch_game_id: ${trimmedId}) not found in database. Inserting new game with last_played_at: ${initialPlayedAt}...`,
  );
  const { data: newGame, error: insertError } = await supabaseAdmin
    .from("games")
    .insert({
      name: trimmedName,
      twitch_game_id: trimmedId,
      last_played_at: initialPlayedAt,
    })
    .select("id, name, twitch_game_id, last_played_at")
    .single();

  if (insertError) {
    console.error(
      `[Twitch Reconcile] Failed to insert new game "${trimmedName}":`,
      insertError,
    );
    return { action: "created", game: null };
  }

  const { error: statusInsertError } = await supabaseAdmin
    .from("games_statuses")
    .insert({ game_id: newGame.id, status_id: 11 });

  if (statusInsertError) {
    console.error(
      `[Twitch Reconcile] Failed to assign default status (11) for "${newGame.name}" (id: ${newGame.id}):`,
      statusInsertError,
    );
  }

  console.log(`Game ${newGame.name} was added to the database.`);

  // Attempt cover fetch (IGDB with SteamGridDB fallback) for the newly inserted game
  console.log(
    `[Twitch Reconcile] cover_url is null for new game "${newGame.name}" (id: ${newGame.id}) — attempting cover lookup (IGDB with SteamGridDB fallback)...`,
  );
  try {
    const coverResult = await resolveGameCover(newGame.name ?? "");
    if (coverResult) {
      const { error: coverError } = await supabaseAdmin
        .from("games")
        .update({ cover_url: coverResult.url })
        .eq("id", newGame.id);
      if (coverError) {
        console.error(
          `[Twitch Reconcile] Failed to set cover_url for "${newGame.name}" (id: ${newGame.id}):`,
          coverError,
        );
      } else {
        console.log(
          `[Twitch Reconcile] cover_url set for "${newGame.name}" (id: ${newGame.id}) via ${coverResult.source}: ${coverResult.url}`,
        );
      }
    } else {
      console.log(
        `[Twitch Reconcile] No cover found on IGDB or SteamGridDB for "${newGame.name}" (id: ${newGame.id}), cover_url left null.`,
      );
    }
  } catch (coverErr) {
    console.error(
      `[Twitch Reconcile] Unexpected error during cover lookup for "${newGame.name}":`,
      coverErr,
    );
  }

  // Attempt Steam tags fetch and sync for the newly inserted game
  console.log(
    `[Twitch Reconcile] Attempting Steam tags lookup for new game "${newGame.name}" (id: ${newGame.id})...`,
  );
  try {
    const tagSyncResult = await syncGameTags(
      supabaseAdmin,
      newGame.id,
      newGame.name ?? "",
    );
    if (tagSyncResult.tags.length > 0) {
      console.log(
        `[Twitch Reconcile] Synced ${tagSyncResult.tags.length} Steam tags for "${newGame.name}" (id: ${newGame.id}) from "${tagSyncResult.steamAppName ?? newGame.name}".`,
      );
    } else {
      console.log(
        `[Twitch Reconcile] No Steam tags found or matched for "${newGame.name}" (id: ${newGame.id}).`,
      );
    }
  } catch (tagErr) {
    console.error(
      `[Twitch Reconcile] Unexpected error during Steam tags sync for "${newGame.name}":`,
      tagErr,
    );
  }

  return { action: "created", game: newGame };
}

/**
 * Persists a channel update event into `public.twitch_channel_update`.
 */
export async function recordChannelUpdate(
  supabaseAdmin: SupabaseClient,
  eventTimestamp: string | null | undefined,
  categoryId: string | null | undefined,
  categoryName: string | null | undefined,
  streamId?: number | null,
) {
  const timestamp = eventTimestamp || toMadridDateTimeString();
  const { data, error } = await supabaseAdmin
    .from("twitch_channel_update")
    .insert({
      event_timestamp: timestamp,
      category_id: categoryId?.trim() || null,
      category_name: categoryName?.trim() || null,
      stream_id: streamId ?? null,
    })
    .select("id, category_id, category_name, event_timestamp, stream_id")
    .single();

  if (error) {
    console.error(
      "[Twitch EventSub] Failed to insert twitch_channel_update:",
      error,
    );
  } else {
    console.log(
      `[Twitch ChannelUpdate] Recorded category update: "${categoryName}" (ID: ${categoryId}) at ${timestamp} (stream_id: ${streamId ?? "offline"})`,
    );
  }
  return data;
}

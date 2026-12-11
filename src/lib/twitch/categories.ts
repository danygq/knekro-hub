import type { SupabaseClient } from "@supabase/supabase-js";
import { CACHE_TAGS, withRuntimeCache } from "../server-cache.ts";
import {
  IGNORED_TWITCH_CATEGORIES,
  IGNORED_TWITCH_CATEGORY_IDS,
  isIgnoredTwitchCategory,
} from "./constants.ts";

/**
 * Loads the set of Twitch category IDs excluded from `public.games` and monthly
 * game rankings, combining `public.twitch_categories` with the static fallback list.
 * Caches a JSON-serializable `string[]` in Vercel Runtime Cache.
 */
export async function loadExcludedTwitchCategoryIds(
  supabase: SupabaseClient,
): Promise<Set<string>> {
  try {
    const dbIds = await withRuntimeCache<string[]>(
      "twitch:excluded-category-ids",
      {
        ttl: 300,
        tags: [CACHE_TAGS.twitchCategories],
        name: "twitch-excluded-category-ids",
      },
      async () => {
        const { data, error } = await supabase
          .from("twitch_categories")
          .select("twitch_category_id")
          .eq("is_excluded_from_games", true)
          .order("twitch_category_id", { ascending: true })
          .limit(500);

        if (error) {
          throw error;
        }

        return (data ?? [])
          .map((row) => String(row.twitch_category_id ?? "").trim())
          .filter(Boolean);
      },
    );

    return new Set<string>([...IGNORED_TWITCH_CATEGORY_IDS, ...dbIds]);
  } catch (error) {
    console.error(
      "[Twitch Categories] Error loading excluded category IDs, using static fallback:",
      error,
    );
    return new Set<string>(IGNORED_TWITCH_CATEGORY_IDS);
  }
}

/**
 * Checks whether a Twitch category ID should be excluded from `public.games`.
 * Uses the static list as a zero-round-trip fast path and falls back to querying
 * `public.twitch_categories` for dynamically added exclusions.
 */
export async function isTwitchCategoryExcluded(
  supabase: SupabaseClient,
  categoryId: string | null | undefined,
): Promise<boolean> {
  const trimmed = categoryId?.trim();
  if (!trimmed) return false;

  if (isIgnoredTwitchCategory(trimmed)) {
    return true;
  }

  try {
    const { data, error } = await supabase
      .from("twitch_categories")
      .select("twitch_category_id")
      .eq("twitch_category_id", trimmed)
      .eq("is_excluded_from_games", true)
      .maybeSingle();

    if (error) {
      console.error(
        `[Twitch Categories] Failed checking exclusion for category ${trimmed}:`,
        error,
      );
      return false;
    }

    return Boolean(data);
  } catch (error) {
    console.error(
      `[Twitch Categories] Unexpected error checking category ${trimmed}:`,
      error,
    );
    return false;
  }
}

/**
 * Loads a map of `twitch_category_id -> name` from `public.twitch_categories`,
 * merged over the static `IGNORED_TWITCH_CATEGORIES` defaults.
 */
export async function loadTwitchCategoryNamesMap(
  supabase: SupabaseClient,
): Promise<Map<string, string>> {
  const namesMap = new Map<string, string>(
    Object.entries(IGNORED_TWITCH_CATEGORIES),
  );

  try {
    const { data, error } = await supabase
      .from("twitch_categories")
      .select("twitch_category_id, name")
      .order("twitch_category_id", { ascending: true })
      .limit(500);

    if (error) {
      throw error;
    }

    for (const row of data ?? []) {
      const id = String(row.twitch_category_id ?? "").trim();
      const name = String(row.name ?? "").trim();
      if (id && name) {
        namesMap.set(id, name);
      }
    }
  } catch (error) {
    console.error(
      "[Twitch Categories] Error loading category names map, using static fallback:",
      error,
    );
  }

  return namesMap;
}

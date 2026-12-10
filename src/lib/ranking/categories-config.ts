export const RANKING_YEARS = [2026] as const;

export type RankingYear = (typeof RANKING_YEARS)[number];

export const CURRENT_RANKING_YEAR: RankingYear = RANKING_YEARS[0];

export const PAST_RANKING_YEARS: readonly RankingYear[] =
  RANKING_YEARS.slice(1);

/**
 * Parses a raw route parameter into a supported ranking year, or returns `null`.
 */
export function parseRankingYear(
  raw: string | undefined | null,
): RankingYear | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d{4}$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return (RANKING_YEARS as readonly number[]).includes(parsed)
    ? (parsed as RankingYear)
    : null;
}

export interface RankingGameCategoryScope {
  scopeStatusIds?: number[];
  scopeTagIds?: number[];
  scopeTagMode?: "and" | "any";
  showStatusFilters: boolean;
  showTagFilters: boolean;
}

export const RANKING_GAME_CATEGORY_SCOPES = {
  goty: {
    showStatusFilters: true,
    showTagFilters: true,
  },
  completados: {
    // Status ID 1 = "Completado"
    scopeStatusIds: [1],
    showStatusFilters: false,
    showTagFilters: true,
  },
  "vuela-alto": {
    // Status ID 2 = "Vuela Alto"
    scopeStatusIds: [2],
    showStatusFilters: false,
    showTagFilters: true,
  },
  roguelike: {
    // Roguelike tag IDs: 68 (Constructor de barajas Roguelike), 250 (Roguelike), 251 (Roguelike de acción), 252 (Roguelite)
    scopeTagIds: [68, 250, 251, 252],
    scopeTagMode: "any",
    showStatusFilters: true,
    showTagFilters: true,
  },
  terror: {
    // Terror tag IDs: 289 (Terror), 290 (Terror psicológico)
    scopeTagIds: [289, 290],
    scopeTagMode: "any",
    showStatusFilters: true,
    showTagFilters: true,
  },
  incremental: {
    // Incremental tag ID: 149 (Incrementales)
    scopeTagIds: [149],
    scopeTagMode: "any",
    showStatusFilters: true,
    showTagFilters: true,
  },
  ad: {
    // Status ID 3 = "#AD"
    scopeStatusIds: [3],
    showStatusFilters: false,
    showTagFilters: true,
  },
} as const satisfies Record<string, RankingGameCategoryScope>;

export type RankingGameCategorySlug = keyof typeof RANKING_GAME_CATEGORY_SCOPES;

/**
 * Resolves the pool scope and filter visibility config for a game ranking slug,
 * returning `null` for unknown slugs or prototype properties.
 */
export function getRankingGameCategoryScope(
  slug: string | undefined | null,
): RankingGameCategoryScope | null {
  if (typeof slug !== "string") return null;
  if (
    !Object.prototype.hasOwnProperty.call(RANKING_GAME_CATEGORY_SCOPES, slug)
  ) {
    return null;
  }
  return RANKING_GAME_CATEGORY_SCOPES[slug as RankingGameCategorySlug];
}

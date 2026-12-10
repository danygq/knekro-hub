---
module: rankings
owner_area: product
last_verified_against_commit: 6a378e6
depends_on: [data-layer, query-optimization, routing-ui]
---

# Rankings — awards & classification module

**Status: confirmed & implemented (Issues #61, #91, #107, #129).**

## Purpose

A generalized, multi-year awards and ranking system for Knekro Hub, publicly accessible to all visitors:

- Hub page at `/ranking` displays current-year (`CURRENT_RANKING_YEAR`) categories/tracks (`ranking_categories` table) and an **"Años anteriores"** archive section once `PAST_RANKING_YEARS` is non-empty (`src/lib/ranking/categories-config.ts`).
- Year-scoped archive hubs at `/ranking/[year]` (e.g. `/ranking/2026`, handled by `src/pages/ranking/[slug].astro`) list all tracks for that year linking to `/ranking/[year]/[slug]`.
- Unified game category tracks (`src/pages/ranking/[slug].astro` for the current year and `src/pages/ranking/[year]/[slug].astro` for year-prefixed tracks), driven declaratively by `RANKING_GAME_CATEGORY_SCOPES` in `src/lib/ranking/categories-config.ts` with reusable sidebar filter panel (`GameFilterPanel`):
  - `/ranking/goty`: Overall Game of the Year (status + tag filters).
  - `/ranking/completados`: Games with "Completado" status (`scopeStatusIds = [1]`); shows tag/genre filters only (`showStatusFilters: false`).
  - `/ranking/vuela-alto`: Games with "Vuela Alto" status (`scopeStatusIds = [2]`); shows tag/genre filters only (`showStatusFilters: false`).
  - `/ranking/roguelike`: Games with any roguelike tag (`68, 250, 251, 252`, `scopeTagMode: "any"`); shows both status + tag filters scoped to the roguelike pool.
  - `/ranking/terror`: Games with any terror tag (`289, 290`, `scopeTagMode: "any"`); shows both status + tag filters scoped to the terror pool.
  - `/ranking/incremental`: Games with incremental tag (`149`, `scopeTagMode: "any"`); shows both status + tag filters scoped to the incremental pool.
  - `/ranking/ad`: Games with "#AD" status (`scopeStatusIds = [3]`); shows tag/genre filters only (`showStatusFilters: false`).
- **Clip of the Year** at `/ranking/clips` (`src/pages/ranking/clips.astro`) and `/ranking/[year]/clips` (`src/pages/ranking/[year]/[slug].astro`), both sharing `RankingClipCategoryView.astro`, backed by `public.clips` + `public.ranking_clip_items` (`src/lib/rankingClips.ts`), supporting 16:9 drag-and-drop & medal-button podiums, on-demand Twitch clip preview modal, and `owner`/`manager` moderation/import controls (`/api/ranking/clips/curate`).
- Dual persistence mode based on session authentication (`Astro.locals.user`):
  - **Authenticated users**: Podiums load from and persist to Supabase (`ranking_items` for games, `ranking_clip_items` for clips, both with `user_id`) via `POST /api/ranking/podium` and `POST /api/ranking/clips/podium` (rendered via the shared `AstroContainer` singleton in `src/lib/ranking/podium-render.ts`).
  - **Unauthenticated guests**: Podiums load from and persist to browser `localStorage` (`knk_ranking_podiums` and `knk_ranking_clip_podiums` via `createLocalPodiumStore` in `src/lib/ranking/local-podium-store.ts`) keyed by `${year}:${categoryId}`, and render via the stateless read-only `POST /api/ranking/podium-preview` and `POST /api/ranking/clips/podium-preview` endpoints. Client drag-and-drop, smooth auto-scroll, hydration, and handlers are unified in `src/lib/ranking/podium-controller.ts`.
- Unknown years or slugs return HTTP `404` via `Astro.rewrite("/404")`.
- Safe redirects for backward compatibility:
  - `/rankings` &rarr; 308 redirect to `/ranking`

## Data Model (confirmed)

### Tables

| Table                | Purpose                                                    | Key columns                                                                                                    |
| -------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `ranking_categories` | Award categories / tracks                                  | `id, name, slug (UNIQUE), description, cover_url, display_order, created_at`                                   |
| `ranking_items`      | User-scoped ranked game placement in a category for a year | `id, user_id (FK→auth.users), year, category_id (FK→ranking_categories), game_id (FK→games), rank, created_at` |
| `ranking_clip_items` | User-scoped ranked clip placement in a category for a year | `id, user_id (FK→auth.users), year, category_id (FK→ranking_categories), clip_id (FK→clips), rank, created_at` |

### Constraints

- `ranking_categories`:
  - `PRIMARY KEY (id)`
  - `UNIQUE (slug)`
- `ranking_items`:
  - `PRIMARY KEY (id)`
  - `UNIQUE (user_id, year, category_id, game_id)` — prevents duplicate games in the same user ranking category
  - `UNIQUE (user_id, year, category_id, rank)` — prevents duplicate podium slot assignment
  - `CHECK (rank >= 1)`
  - `FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE`
  - `FOREIGN KEY (category_id) REFERENCES ranking_categories(id) ON DELETE CASCADE`
  - `FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE`
- `ranking_clip_items`:
  - `PRIMARY KEY (id)`
  - `UNIQUE (user_id, year, category_id, clip_id)` — prevents duplicate clips in the same user clip ranking category
  - `UNIQUE (user_id, year, category_id, rank)` — prevents duplicate podium slot assignment
  - `CHECK (rank >= 1 AND rank <= 3)`
  - `FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE`
  - `FOREIGN KEY (category_id) REFERENCES ranking_categories(id) ON DELETE CASCADE`
  - `FOREIGN KEY (clip_id) REFERENCES clips(id) ON DELETE CASCADE`

### Indexes

- `idx_ranking_categories_display_order` on `ranking_categories(display_order asc, id asc)`
- `idx_ranking_items_category_id` on `ranking_items(category_id)`
- `idx_ranking_items_game_id` on `ranking_items(game_id)`
- `ranking_items_user_year_cat_rank_key` unique index on `ranking_items(user_id, year, category_id, rank)` (also covers `user_id` prefix lookups)
- `idx_ranking_clip_items_category_id` on `ranking_clip_items(category_id)`
- `idx_ranking_clip_items_clip_id` on `ranking_clip_items(clip_id)`
- `ranking_clip_items_user_year_cat_rank_key` unique index on `ranking_clip_items(user_id, year, category_id, rank)` (also covers `user_id` prefix lookups)

### Row Level Security (RLS)

- **`ranking_categories`**:
  - `SELECT`: `public` (`anon` and `authenticated`, `USING (true)`).
  - `INSERT`, `UPDATE`, `DELETE`: Owner-only mutations (`TO authenticated`) using `(select private.is_owner())`.
- **`ranking_items` / `ranking_clip_items`**:
  - `SELECT`: `user_id = (select auth.uid()) OR (select private.is_owner())` (`TO authenticated`)
  - `INSERT`: `user_id = (select auth.uid())`
  - `UPDATE`: `user_id = (select auth.uid())`
  - `DELETE`: `user_id = (select auth.uid())`

## Typical Reads and Mutations

```ts
// 1. Categories for hub panels
const { data: categories } = await supabase
  .from("ranking_categories")
  .select("id, name, slug, description, cover_url, display_order, created_at")
  .order("display_order", { ascending: true })
  .order("id", { ascending: true });

// 2. Podium items for a category, year, and user
const { data: podium } = await supabase
  .from("ranking_items")
  .select(
    "id, user_id, year, category_id, game_id, rank, game:games!game_id(id, name, cover_url, avg_vote, vote_count, game_statuses:games_statuses(status:game_status(id, name)))",
  )
  .eq("category_id", categoryId)
  .eq("year", year)
  .eq("user_id", userId)
  .in("rank", [1, 2, 3])
  .order("rank", { ascending: true });

// 3. Assign or swap podium slot (atomic via `assign_podium_game` / `assign_podium_clip` RPCs)
await assignPodiumGame(supabase, {
  categoryId,
  gameId,
  rank,
  year,
  userId,
});
```

## Search Query Architecture (unified, Issue #65)

`loadRankingSearchGames` in `src/lib/ranking.ts` delegates to `fetchGames` from
`src/lib/games.ts`, which executes a single `get_user_games_v2` Postgres RPC call.

This eliminates the previous two-stage waterfall (a `head: true` count query
followed by a range select) and aligns ranking search with the `/games` catalog
pattern. Both surfaces now share one database round trip per search keystroke,
reducing network latency by ~50%.

Parameters passed through:

| Param                 | Source in `/api/ranking/search.astro`        | Notes                                                               |
| --------------------- | -------------------------------------------- | ------------------------------------------------------------------- |
| `query`               | `?q=` (trimmed)                              | Empty string = no filter                                            |
| `offset`              | `?offset=` (`Math.max(0, ...)`)              | Clamped to ≥ 0                                                      |
| `limit`               | `?limit=` (1–48)                             | Clamped by `Math.min(48, Math.max(1, …))`                           |
| `sort`                | hardcoded `"name_asc"`                       | Consistent alphabetical ordering                                    |
| `scope_status_id`     | `?scope_status_id=` (fallback `?status_id=`) | Base pool status scope (e.g. `[2]` for Vuela Alto)                  |
| `scope_tag_id`        | `?scope_tag_id=` (fallback `?tag_id=`)       | Base pool tag scope (e.g. `[68,250,251,252]` for Roguelike)         |
| `scope_tag_mode`      | `?scope_tag_mode=` (fallback `?tag_mode=`)   | Base pool tag matching logic: `'any'` (default) or `'and'`          |
| `inc` / `exc`         | `?inc=`, `?exc=` (comma-separated IDs)       | User-selected included/excluded status IDs from `GameFilterPanel`   |
| `inc_tags`/`exc_tags` | `?inc_tags=`, `?exc_tags=`                   | User-selected included (`AND`) / excluded tag IDs from filter panel |

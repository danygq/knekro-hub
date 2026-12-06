---
module: architecture
owner_area: repo-wide
last_verified_against_commit: 54e021e
depends_on: [AGENTS.md, docs/INDEX.md]
---

# Architecture

Knekro Hub is a server-rendered Astro site for Twitch streamer Knekro. It surfaces a live Twitch player (only when live) + sticky chat + recent streams and recently played games (`/`), a browsable library of games played on stream (`/games`) with community voting, a monthly streams calendar and archive (`/streams`), and a separate rankings and awards section (`/ranking`) covering Game of the Year (`/ranking/goty`) and custom yearly category tracks. Supabase provides Postgres + Twitch OAuth; Vercel hosts the SSR output. Core constraints: small dependency surface, all data reads server-side, Postgres queries must be column-scoped and index-aware, and the schema is meant to stay maintainable and extensible.

## Data flow

```mermaid
flowchart TD
    U[Visitor] -->|HTTP| V["Vercel SSR / Astro"]
    V --> M["middleware.ts: supabase + getUser"]
    V --> PgRank["pages/ranking/index.astro + [slug].astro"]
    PgRank -->|" locals.supabase: ranking_categories + ranking_items "| SB[(Supabase)]
    M --> L["Layout.astro"]
    M --> Pi["index.astro"] -->|" loadHomeStreams + loadRecentGames RPCs "| SB
    M --> Pg["pages/games.astro"]
    Pg -->|" locals.supabase: loadGameFilterOptions + fetchGames "| SB
    Pg --> GL["GamesLayout.astro"]
    GL --> FL["FilterableLayout.astro + GameFilterPanel.astro"]
    GL --> GS["GameSearch.astro"]
    GL --> GC["GameCard.astro"]
    U -->|Login| AS["POST /api/auth/signin"] -->|" signInWithOAuth twitch "| SB
    SB -->|" redirect w/ code "| CB["GET /auth/callback"] -->|exchangeCodeForSession| SB
    U -->|Logout| AO["POST /api/auth/signout"] --> SB
    U -->|Vote| PV["POST /api/games/vote (HTMX)"] -->|" upsert/clear vote, re-SELECT game by id, return rendered GameCard "| SB
    U -->|Search| GS -->|" GET /api/games/search (HTMX: q + inc/exc status) "| SB
    U -->|Filter| FL -->|" update Alpine $store.gamesFilters, dispatch filter-changed "| GS
    L --> TW[[Twitch embeds: player + chat]]
```

## Modules

| Module                         | Responsibility                                                                                                                                                                                                                                                                                               | Depends on                                                              | Depended on by                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `src/middleware.ts`            | Request interceptor: initializes `createSupabaseServerClient`, validates session via `getUser`, clears expired tokens via local signout, exposes `locals.user` & `locals.supabase`                                                                                                                           | `createSupabaseServerClient`                                            | all pages, layouts                                                        |
| `layouts/Layout.astro`         | Shell: head, nav, footer, auth UI switch (reads `Astro.locals.user`)                                                                                                                                                                                                                                         | `LoginButton`, `UserMenu`, `styles/`                                    | all pages                                                                 |
| `pages/index.astro`            | Home: conditional Twitch player, live/offline status bar, sticky capped chat, recent streams (`HomeRecentStreams`), and recently played games (`HomeRecentGames`)                                                                                                                                            | `Astro.locals`, `lib/streams`, `lib/games`, `components/home/*`, Layout | —                                                                         |
| `pages/games.astro`            | Games library page: SSR loaders (`loadGameStatuses`, `loadGames`, `loadTotalGamesCount`), Alpine store init (`games.layout`, `search`), renders `GamesLayout`                                                                                                                                                | `Astro.locals`, `lib/games`, `GamesLayout`, Layout                      | —                                                                         |
| `pages/ranking/*`              | Public rankings hub (`/ranking`) & standalone category pages (`goty.astro`, `completados.astro`, `vuela-alto.astro`, `roguelike.astro`, `terror.astro`, `incremental.astro`, `ad.astro`) with DB persistence for authenticated users and `localStorage` persistence for guests                               | Layout, `components/ranking/*`, `lib/ranking`                           | —                                                                         |
| `pages/404.astro`              | 404 error page: "¿Cómo salgo de la tetera?" with emote image and return home CTA                                                                                                                                                                                                                             | Layout, `@lucide/astro`                                                 | unmatched routes, `games/[id]`, `streams/[id]`                            |
| `pages/api/auth/*`             | `signin` (Twitch OAuth), `signout`                                                                                                                                                                                                                                                                           | `lib/db-client`                                                         | LoginButton/UserMenu forms                                                |
| `pages/auth/callback.ts`       | OAuth PKCE code→session exchange                                                                                                                                                                                                                                                                             | `lib/db-client`                                                         | Supabase redirect                                                         |
| `pages/api/games/vote.astro`   | POST a game vote (or clear on re-click): upsert `games_user_votes`, re-SELECT game by id, return server-rendered `GameCard` (HTMX outerHTML swap)                                                                                                                                                            | `Astro.locals`, `lib/games`, `GameCard`                                 | `GameCard` vote buttons (HTMX)                                            |
| `pages/api/games/status.astro` | POST game statuses update (`status_ids[]`, min 1) for owners/managers with append-only audit logging in `audit_logs`, return server-rendered `GameStatusEditor` (HTMX outerHTML swap)                                                                                                                        | `Astro.locals`, `lib/games`                                             | `GameStatusEditor` popover form (HTMX)                                    |
| `pages/api/games/name.astro`   | POST game name update for owners/managers, return server-rendered `GameNameEditor` (HTMX outerHTML swap)                                                                                                                                                                                                     | `Astro.locals`, `lib/games`, `lib/roles`                                | `GameNameEditor` popover form (HTMX)                                      |
| `pages/api/games/cover.astro`  | POST game cover URL update/clear for owners/managers, return server-rendered `GameCoverEditor` (HTMX outerHTML swap)                                                                                                                                                                                         | `Astro.locals`, `lib/games`, `lib/roles`                                | `GameCoverEditor` popover form (HTMX)                                     |
| `lib/db-client.ts`             | Per-request SSR database client with placeholder fallback. Browser client retained for non-vote direct reads.                                                                                                                                                                                                | `@supabase/ssr`, `@supabase/supabase-js`                                | all pages, client scripts                                                 |
| `lib/games.ts`                 | Server-side `/games` & `/` loader: `loadGameStatuses`, `loadTags`, `loadGameFilterOptions`, `parseIdList`, `normalizeGameStatuses`, `fetchGames`, `loadRecentGames`, `loadGameById`, `updateGameStatusesWithAudit`, `authorizeGameEditorRequest`, `updateGameName`, `updateGameCoverUrl`; `formatAvg` helper | `types`, `@supabase/supabase-js`                                        | `pages/index.astro`, `pages/games.astro`, `lib/ranking.ts`, `api/games/*` |
| `lib/filters-store.ts`         | Decoupled client-side Alpine store factory `registerGameFiltersStore` managing search query, sort, status/tag include & exclude filters, drawer state, and `toQueryParams` serialization                                                                                                                     | `types`, `alpinejs`                                                     | `pages/games.astro`, `RankingPodiumScript.astro`                          |
| `lib/streams.ts`               | Server-side `/streams` & `/` loader: `loadHomeStreams`, `loadStreamsForCalendar`, `loadStreamById`, `calculateActivitySegments`, `calculateMonthlyGameRankings`                                                                                                                                              | `types/streams`, `@supabase/supabase-js`                                | `pages/index.astro`, `pages/streams/*`                                    |
| `lib/roles.ts`                 | Server-side RBAC helpers: `loadUserRoles`, `loadUserRoleNames`, `userHasRole`, `userHasAnyRole`, `loadAllRoles`                                                                                                                                                                                              | `types`, `@supabase/supabase-js`                                        | `pages/games/[id].astro`, `api/games/*`                                   |
| `lib/ranking.ts`               | Server-side `/ranking` helpers: `loadRankingCategories`, `loadRankingCategoryBySlug`, `loadPodiumGames`, `loadPodiumGamesByIds`, `loadRankingCategoryPageData`, `loadRankingSearchGames`, `assignPodiumGame`, `removePodiumGame`                                                                             | `types`, `@supabase/supabase-js`                                        | `pages/ranking/*`, `api/ranking/*`                                        |
| `lib/rankingPodiumRender.ts`   | Server-side AstroContainer helper `renderRankingPodiumHtml` shared by `api/ranking/podium` and `api/ranking/podium-preview`                                                                                                                                                                                  | `astro/container`, `RankingPodium`                                      | `api/ranking/podium`, `api/ranking/podium-preview`                        |
| `lib/rankingLocalStorage.ts`   | Client-side `localStorage` (`knk_ranking_podiums`) store for guest podium assignments, swaps, and removals                                                                                                                                                                                                   | `lib/ranking` types                                                     | `RankingPodiumScript`                                                     |
| `pages/api/games/search.astro` | GET paginated name search + status filtering (`q`, `inc`, `exc`): SELECT matching games (+ `user_vote` when logged in) + count, return rendered cards + OOB counter/no-results swaps                                                                                                                         | `Astro.locals`, `GameCard`                                              | search input (HTMX)                                                       |
| `types/*`                      | Domain types (`games.ts`, `categories.ts`, `streams.ts`, `ranking.ts`, `roles.ts`, `audit.ts`, `db.ts`), Alpine stores (`store.ts`), barrel `index.ts`                                                                                                                                                       | —                                                                       | `games` via `lib/games.ts`, Alpine store consumers                        |
| `components/*`                 | Global shell UI: `LoginButton`, `UserMenu`, `TwitchLogo`, `Spinner`                                                                                                                                                                                                                                          | —                                                                       | Layout                                                                    |
| `components/home/*`            | Homepage sections: `HomeRecentStreams`, `HomeStreamCard`, `HomeRecentGames`, `HomeGameCard`                                                                                                                                                                                                                  | `types`, `lib/games`, `lib/time`, `GameCover`                           | `pages/index.astro`                                                       |
| `components/filters/*`         | Reusable filter UI primitives: `FilterableLayout`, `GameFilterPanel`, `FilterToggleButton`                                                                                                                                                                                                                   | `types`, `@lucide/astro`                                                | `GamesLayout`, `RankingSectionLayout`                                     |
| `components/games/*`           | Games UI suite: `GamesLayout`, `GameSearch`, `GameCard`, `GameCover`, `GameCoverEditor`, `GameNameEditor`, `GameEditPopover`, `GameStatusBadge`, `GameStatusEditor`, `GameCommunityVotesBadge`, `GameUserVoteBadge`, `VoteOverlay`                                                                           | `types`, `lib/games`, `components/filters/*`                            | `pages/games.astro`, `api/games/*`                                        |
| `components/ranking/*`         | Rankings UI suite: `RankingHub`, `RankingCategoryPanel`, `RankingSectionLayout`, `RankingPodium`, `RankingPodiumSlot`, `RankingGameCard`, `RankingSearch`, `RankingSentinel`, `RankingPodiumScript`                                                                                                          | `types`, `lib/ranking`, `components/filters/*`                          | `pages/ranking/*`, `api/ranking/*`                                        |
| `styles/*`                     | `global.css` entry → `tokens.css` (design tokens), `base.css` (incl. `[x-cloak]`), `utilities.css`; shared `filter-panel.css`; per-page `pages/games.css`, `pages/ranking.css`, `pages/streams.css`, `pages/game-detail.css`, `pages/404.css`                                                                | Tailwind v4                                                             | Layout (`global.css`); pages                                              |

## Key decisions (inferred)

- **Astro SSR + Vercel adapter** (`output:"server"`): per-request session + fresh data without a client SPA. See
  `docs/adr/0001-astro-ssr.md`.
- **Supabase for data + Twitch OAuth**: single backend; Twitch is the only login provider (audience = Twitch community).
  See `docs/adr/0002-twitch-only-auth.md`.
- **Per-request SSR client & Middleware**: `src/middleware.ts` runs on every request to initialize the client and verify
  auth via `getUser()`. It exposes `context.locals.supabase` and `context.locals.user`. Stale or expired tokens trigger
  local signout in the middleware before response streaming starts, preventing `ResponseSentError`.
- **Placeholder-fallback client**: `lib/db-client.ts` falls back to a valid dummy URL/key so pages render while env vars
  provision. Intentional.
- **`/games` reads live data**: `lib/games.ts` queries `game_status` + `games` via `get_user_games_v2` (joined with `games_statuses` many-to-many status assignments and bounded). Community averages come from the DB-maintained `vote_count`/`avg_vote`
  columns on `games`; the signed-in user's votes come from `games_user_votes`.
- **Community voting (DB-first)**: votes 1–10 stored in `games_user_votes`; the community average (1 decimal) is shown
  to everyone, voting controls to signed-in users only. The `on_vote_change` trigger keeps `games.vote_count`/`avg_vote`
  in sync. Voting is DB-first: `POST /api/games/vote` upserts the vote (re-clicking the current vote clears it), then
  re-SELECTs the game by id and returns a server-rendered `GameCard` that HTMX swaps in via `outerHTML` — no client-side
  Supabase writes, no optimistic average math, no imperative DOM patching.
- **HTMX + Alpine for `/games` progressive interactivity**: The games library combines Alpine for reactive client UI
  state
  with HTMX for server round-trips and HTML fragment swapping:
  - **Alpine stores & local state**:
    - `$store.gamesFilters` (created via `registerGameFiltersStore` in `src/lib/filters-store.ts`): tracks responsive viewport (`isDesktop`), filter drawer visibility (`menuOpen`), search query (`query`), sorting (`sort`), and status/tag filter sets (`status.included`/`excluded`, `tag.included`/`excluded`).
    - `GameFilterPanel.astro` modifies status/tag sets via `toggle(id, mode)` or `resetAll()`, then dispatches `filter-changed` (or `ranking-filter-changed` on ranking pages) to `document.body`.
    - `GameCard.astro` manages local popover state (`open`) for the `VoteOverlay`.
  - **HTMX communication**:
    - `GameSearch.astro` listens for input changes (debounced 300ms) and `filter-changed from:body`, bundling `$store.gamesFilters.toQueryParams(...)` into query parameters via `hx-vals="js:..."`.
    - `GET /api/games/search.astro` filters rows server-side via Supabase and returns server-rendered `<GameCard>`
      components, simultaneously updating `#visible-count`, `#total-count`, and `#filter-no-results` via out-of-band
      swaps (`hx-swap-oob`).
    - `VoteButton.astro` submits votes via `POST /api/games/vote` with outerHTML swapping of the updated card.
- **Tailwind v4 token-only theming**: no config file; all theme lives in `src/styles/tokens.css` as `--knk-*` vars.

## Risks / tech debt (by blast radius)

| Rank | Issue                                      | Impact                   |
| ---- | ------------------------------------------ | ------------------------ |
| 1    | No automated test suite, near-empty README | Low automated safety net |

## Dependency freshness

Astro 7, Tailwind 4, `@supabase/*` current at commit. No deprecated deps observed. Re-check on major bumps
(Astro/Tailwind move fast).

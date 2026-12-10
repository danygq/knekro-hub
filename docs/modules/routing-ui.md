---
module: routing-ui
owner_area: frontend
last_verified_against_commit: 68fbe88
depends_on: [data-layer, data-layer-rpcs, auth]
---

# Routing & UI

File-based Astro SSR routing (`src/pages/`). All pages wrap `src/layouts/Layout.astro`.

## Routes

### Pages

| Path                    | File                                                                           | Renders                                                                                                                           | Server data                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `/`                     | `pages/index.astro`                                                            | Live/offline bar, conditional Twitch player, click-to-load offline chat facade / deferred live chat, recent streams, recent games | `loadHomeStreams` (`get_recent_streams`), `loadRecentGames` (`get_recent_games_v2`)                 |
| `/games`                | `pages/games.astro`                                                            | Filter drawer (`GameFilterPanel`), search/sort (`GamesLayout`), 24-card grid + infinite scroll                                    | `loadGameFilterOptions`, `fetchGames` (`get_user_games_v2`), `knk_games_preferences` cookie         |
| `/games/[id]`           | `pages/games/[id].astro`                                                       | Detail view: cover/name/status/Steam editors (`owner`/`manager`), tags, voting, stream history                                    | `loadGameById` (`get_game_by_id_v4`) + `userHasAnyRole` in parallel; async `waitUntil` VOD backfill |
| `/streams`              | `pages/streams/index.astro`                                                    | Monthly calendar (`LUN–DOM`), responsive native `<dialog>` `StreamDetailDrawer`, monthly game podium/table                        | `loadStreamsForCalendar` (`get_streams_by_date_range_v2`); async `waitUntil` VOD backfill           |
| `/streams/[id]`         | `pages/streams/[id].astro`                                                     | Broadcast hero, VOD/live CTA, multi-stream day siblings, chronological timeline (`?t=` links)                                     | `loadStreamById` (`get_stream_by_id_v2`) + sibling check; async `waitUntil` VOD backfill            |
| `/clips`                | `pages/clips.astro`                                                            | Clips catalog: year/month/game/duplicate/ranking filters, sort, infinite grid, on-demand modal                                    | `loadClipFilterOptions` (`get_clip_filter_options`), `fetchClips` (`get_clips`)                     |
| `/ranking`              | `pages/ranking/index.astro`                                                    | Rankings hub (`ranking_categories`) + guest persistence notice                                                                    | `loadRankingCategories`                                                                             |
| `/ranking/goty`         | `pages/ranking/goty.astro`                                                     | Game of the Year podium + filterable candidate pool                                                                               | `loadRankingCategoryPageData` (`lib/ranking.ts`)                                                    |
| `/ranking/clips`        | `pages/ranking/clips.astro`                                                    | Clip of the Year 16:9 podium + clip pool + `owner`/`manager` curation & import bar                                                | `loadClipRankingPageData` (`lib/rankingClips.ts`)                                                   |
| `/ranking/[track]`      | `pages/ranking/{completados,vuela-alto,roguelike,terror,incremental,ad}.astro` | Scoped category podium + pool (`scope_status_id` / `scope_tag_id` + `scope_tag_mode`)                                             | `loadRankingCategoryPageData` (`lib/ranking.ts`)                                                    |
| `/auth/callback`        | `pages/auth/callback.ts`                                                       | PKCE OAuth code → session exchange                                                                                                | Supabase Auth                                                                                       |
| `/auth/auth-code-error` | `pages/auth/auth-code-error.astro`                                             | OAuth failure page (`noindex`)                                                                                                    | —                                                                                                   |
| `/auth/session-expired` | `pages/auth/session-expired.astro`                                             | Expired session notice (`noindex`)                                                                                                | —                                                                                                   |
| `/404`                  | `pages/404.astro`                                                              | 404 page (`noindex`) for unmatched routes and missing `/games/[id]` / `/streams/[id]`                                             | —                                                                                                   |
| `/sitemap.xml`          | `pages/sitemap.xml.ts`                                                         | Dynamic XML sitemap (`/clips`, `games`, `streams`, `ranking_categories`) with UTC `<lastmod>`                                     | Bounded paginated Supabase SSR reads + `madridDateTimeToUtcIso`                                     |

### API Endpoints

| Endpoint                                | Method | Purpose                                                                                                                           |
| --------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `/api/auth/signin`, `/api/auth/signout` | `POST` | Twitch OAuth redirect / sign out to `/`                                                                                           |
| `/api/games/search`                     | `GET`  | Paginated game HTML fragments + `hx-swap-oob` updates for `#visible-count`, `#total-count`, empty state                           |
| `/api/games/card`                       | `GET`  | Single refreshed `<GameCard>` fragment via lightweight `loadGameCardById` by `?id=`                                               |
| `/api/games/vote`                       | `POST` | Validate `vote` (`1..10`/`null`), call atomic `toggle_game_vote` RPC, return `<GameCard>` or `<GameDetailVoting>` (`view=detail`) |
| `/api/games/{status,name,cover}`        | `POST` | `owner`/`manager` mutations returning outerHTML-swapped editor components (`status` writes `audit_logs`)                          |
| `/api/games/steam`                      | `POST` | `owner`/`manager` `steam_game_id` update + Spanish Steam tag sync (`HX-Refresh` header)                                           |
| `/api/clips/search`                     | `GET`  | Paginated `<ClipCard>` fragments + `hx-swap-oob` counters (`q`, `year`, `month`, `games`, `hide_dup`, `ranking_only`, `sort`)     |
| `/api/ranking/search`                   | `GET`  | Paginated `<RankingGameCard>` candidate pool + OOB counters                                                                       |
| `/api/ranking/podium`                   | `POST` | Authenticated DB assign/swap/remove on `ranking_items`, returns `RankingPodium` via `AstroContainer`                              |
| `/api/ranking/podium-preview`           | `POST` | Stateless guest `RankingPodium` HTML render for `localStorage` placements (`knk_ranking_podiums`)                                 |
| `/api/ranking/clips/search`             | `GET`  | Paginated `<RankingClipCard>` candidate pool + OOB counters                                                                       |
| `/api/ranking/clips/podium`             | `POST` | Authenticated DB assign/swap/remove on `ranking_clip_items` via `AstroContainer`                                                  |
| `/api/ranking/clips/podium-preview`     | `POST` | Stateless guest `RankingClipPodium` HTML render (`knk_ranking_clip_podiums`)                                                      |
| `/api/ranking/clips/curate`             | `POST` | `owner`/`manager` clip approval/hiding or Twitch clip URL/ID import                                                               |
| `/api/webhooks/twitch`                  | `POST` | Signed Twitch EventSub webhook receiver (see [`integrations.md`](integrations.md))                                                |

## Layout & Page Composition

`src/layouts/Layout.astro` provides the sticky header (`Juegos`, `Clips`, `Directos`, `Rankings`, Twitch/Discord CTAs, mobile Alpine menu), deferred auth switch (`<AuthNav server:defer />` with a fixed-size fallback placeholder to avoid CLS), Astro 7 Fonts API (`src/assets/fonts/` via `fontProviders.local()`, selective `<Font />` preloading for Space Grotesk & Inter normal, and metric-adjusted fallbacks), route-scoped `preconnect` hints via `slot="head"`, `<main>`, `<footer>`, and SEO props (`title` prefixed as `Knekro Hub - [Section]`, `description`, `image`, `type`, `canonicalUrl`, `noindex`, `slot="head"`). `astro.config.mjs` enables conservative link prefetching (`prefetch: { defaultStrategy: "hover" }`) and `cacheVercel()`.

## Caching & Partial Rendering Contracts

- **HTMX Partials (`export const partial = true`):** All 9 HTMX `.astro` fragment endpoints under `src/pages/api/` (`games/{search,vote,card,status,name,cover}.astro`, `clips/search.astro`, `ranking/search.astro`, `ranking/clips/search.astro`) declare `export const partial = true` so Astro emits raw HTML fragments instead of full `<!DOCTYPE html>` document wrappers.
- **Tier 1 Edge CDN Route Cache (`Astro.cache`):**
  - Public, user-agnostic routes set `Astro.cache.set({ maxAge, swr, tags })` using `CACHE_TAGS` from `src/lib/server-cache.ts`: `/streams`, `/streams/[id]` (15s/30s live, 1h/24h finished), `/clips`, `/ranking`, `/api/clips/search`, and `/api/ranking/search`.
  - Personalized/auth-aware routes (`/` , `/games`, `/games/[id]`, `/ranking/{goty,completados,vuela-alto,roguelike,terror,incremental,ad,clips}`, `/api/games/*`, `/api/ranking/*` podium & clip endpoints, plus Server Islands `AuthNav.astro` and `RankingGuestBanner.astro`) explicitly call `Astro.cache.set(false)` / `cache.set(false)`.
- **Tier 2 Vercel Runtime Cache (`withRuntimeCache`):** Shared public Supabase read loaders (`loadGameFilterOptions`, `loadHomeStreams`, `loadRankingCategories`, `loadClipFilterOptions`) use `withRuntimeCache` (`namespace: "knekro-hub"`) in `src/lib/server-cache.ts`, transparently passing through in local dev/tests.
- **Granular Invalidation (`invalidateCacheTags`):** Twitch EventSub webhook handlers (`/api/webhooks/twitch`) and admin mutation routes (`/api/games/{status,name,cover,steam}`, `/api/ranking/clips/curate`) call `invalidateCacheTags(tags, cache)` to purge both CDN tags and Runtime Cache tags simultaneously.

## Progressive Interactivity & State Contracts

The interactive catalog pages (`/games`, `/clips`, `/ranking/*`) share an **Alpine.js + HTMX** contract, while global Alpine initialization and lightweight interactive overlays use the official `@astrojs/alpinejs` entrypoint:

1. **Consolidated Alpine entrypoint & scoped HTMX loading:**
   - `astro.config.mjs` configures `alpinejs({ entrypoint: "/src/lib/alpine/entrypoint.ts" })` so a single Alpine instance boots per page (with `Window.Alpine` and `Window.htmx` typed in `src/env.d.ts`).
   - `src/lib/alpine/entrypoint.ts` registers reusable `Alpine.data(...)` components (`voteOverlay` from `src/lib/alpine/vote-overlay.ts`, `streamCalendarDrawer` from `src/lib/alpine/stream-calendar-drawer.ts`), wires native `<dialog>` Safari light-dismiss fallbacks (`src/lib/alpine/dialog-utils.ts`), and exposes `onAlpineReady` for page store registration.
   - `src/lib/htmx-client.ts` initializes `htmx.org` once on `window.htmx` and is imported only on HTMX-powered routes (`/games`, `/games/[id]`, `/clips`, `/ranking/*`) so `/` and `/streams` ship zero HTMX JS.
2. **Decoupled Alpine stores (`matchMedia` responsive tracking):**
   - Games (`/games`) & Game Rankings (`/ranking/*`): `registerGameFiltersStore` (`src/lib/filters-store.ts`) instantiates `$store.gamesFilters` (with `changeEvent: "filter-changed"`) or `$store.rankingFilters` (with `changeEvent: "ranking-filter-changed"`). Tracks `isDesktop` via `window.matchMedia("(min-width: 1024px)")`, `menuOpen`, `query`, `sort`, `offset`, `limit`, and tri-state `status`/`tag` sets (`included`/`excluded`).
   - Clips (`/clips`, `/ranking/clips`): Split by domain under `src/lib/clips/`: `filters-store.ts` (`registerClipsFiltersStore` → `$store.clipsFilters`, `matchMedia`-backed `isDesktop`), `player-store.ts` (`registerClipPlayerStore` → `$store.clipPlayer` for the on-demand `<dialog>` `ClipPlayerModal.astro`), and `podium-store.ts` (`registerClipPodiumStore` → `$store.clipPodium`, imported only on `/ranking/clips`).
3. **Native `<dialog>` overlays:**
   - `ClipPlayerModal.astro` and `StreamDetailDrawer.astro` use native `<dialog>` elements opened via `showModal()` with `closedby="any"` (paired with the feature-detected `pointerdown`/`pointerup` light-dismiss fallback in `dialog-utils.ts` for Safari) and pure CSS `overscroll-behavior: contain` scroll containment in `src/styles/base.css` and `src/styles/pages/streams.css`.
4. **HTMX + OOB swap loop:**
   - Filter panels (`GameFilterPanel.astro`, `ClipFilterPanel.astro`) mutate store state, call `resetOffset()`, and dispatch the store's `changeEvent` on `document.body`.
   - Search inputs (`GameSearch`, `ClipSearch`, `RankingSearch`) trigger on `input` (debounced 300ms) and `<changeEvent> from:body`, serializing store params with `hx-vals="js:..."`.
   - Sentinels (`InfiniteScrollSentinel`, `ClipInfiniteScrollSentinel`, `RankingSentinel`) trigger on `revealed` and swap `outerHTML` with the next 24 items + next sentinel.
   - API endpoints return server-rendered `.astro` cards plus `hx-swap-oob` fragments for `#visible-count`, `#total-count`, and `#filter-no-results`.
5. **Preferences & Dual Persistence:**
   - `/games` sort preference persists in the `knk_games_preferences` cookie (`src/lib/preferences.ts`), read during SSR so initial render matches the user's preferred sort without a double fetch.
   - `/ranking/*` uses Supabase (`ranking_items` / `ranking_clip_items`) when signed in and `localStorage` + `POST .../podium-preview` (`AstroContainer` via `lib/rankingPodiumRender.ts` / `lib/rankingClipPodiumRender.ts`) for guests; SortableJS handles drag-and-drop alongside hover medal actions.
   - Votes (`POST /api/games/vote`) are DB-first with `VoteBurst` particle feedback and catchphrase callouts — no client-side optimistic average math.

## Component Suites (`src/components/`)

- **Shell (`src/components/`):** `Layout` helpers (`AuthNav` Server Island → `LoginButton` / `UserMenu`, `TwitchLogo`, `Spinner` wrapping `@lucide/astro` `LoaderCircle`) + `icons/SteamLogo.astro`.
- **Filters (`src/components/filters/`):** `FilterableLayout` (responsive drawer shell), `GameFilterPanel` (reusable tri-state status + tag drawer bound to Alpine store), `FilterToggleButton`.
- **Home (`src/components/home/`):** `HomeRecentStreams` / `HomeStreamCard`, `HomeRecentGames` / `HomeGameCard`.
- **Games (`src/components/games/`):** `GamesLayout`, `GameSearch`, `GameSortDropdown`, `GameCard`, `GameCover`, `GameStatusBadge`, `GameCommunityVotesBadge`, `GameUserVoteBadge`, `VoteOverlay`/`VoteButton`/`VoteBurst`, `InfiniteScrollSentinel`, plus `/games/[id]` detail editors (`GameDetailTags`, `GameDetailVoting`, `GameStreamHistory`, `GameCoverEditor`, `GameNameEditor`, `GameStatusEditor`, `GameSteamButton`, `GameRefreshButton`, `GameEditButton`, `GameEditPopover`).
- **Clips (`src/components/clips/`):** `ClipsLayout`, `ClipCard`, `ClipFilterPanel`, `ClipMonthsFacet`, `ClipGamesFacet`, `ClipSearch`, `ClipSortDropdown`, `ClipInfiniteScrollSentinel`, `ClipPlayerModal`.
- **Rankings (`src/components/ranking/`):** `RankingHub` (with `RankingGuestBanner` Server Island), `RankingCategoryPanel`, `RankingSectionLayout`, `RankingBackButton`, `RankingPodium` / `RankingPodiumSlot` / `RankingGameCard` / `RankingMedalOverlay` / `RankingSearch` / `RankingSentinel` / `RankingPodiumScript`, plus clip podium suite (`RankingClipPodium`, `RankingClipPodiumSlot`, `RankingClipCard`, `RankingClipModerationBar`, `RankingClipPodiumScript`).
- **Streams (`src/components/streams/`):** `StreamCalendar`, `StreamDayBox`, `StreamDetailDrawer`, `StreamActivityTimeline`, `StreamMonthlyRanking`, `StreamMonthPodium`, `StreamMonthRankingTable`.

### Icons & SVGs

Use `@lucide/astro` components in `.astro` templates (compiled at build time with zero client JS). Reserve bespoke inline SVGs strictly for third-party brand logos (`TwitchLogo.astro`, `SteamLogo.astro`).

## Theming (`src/styles/`)

Tailwind v4 via `@tailwindcss/vite`; **no config file**.

| File                    | Role                                                                                                                                          | Loaded by                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `global.css`            | Entry importing Tailwind + `tokens.css`, `base.css`, `utilities.css`                                                                          | `Layout.astro`                            |
| `tokens.css`            | `--knk-*` CSS variables on `:root` (`--knk-bg`, `--knk-surface`, `--knk-primary`, etc.)                                                       | via `global.css`                          |
| `base.css`              | `body`, `font-size-adjust: from-font`, `::selection`, focus ring, reduced motion, `[x-cloak]`, `dialog:modal`/`::backdrop` scroll containment | via `global.css`                          |
| `utilities.css`         | `.knk-notch`, `.knk-notch-sm`, `.knk-eyebrow`, `.knk-grid-bg`                                                                                 | via `global.css`                          |
| `filter-panel.css`      | Shared drawer/tri-state filter styles (`.knk-filter-panel`, `.knk-filter-plus`/`-minus`)                                                      | `FilterableLayout` / page styles          |
| `pages/games.css`       | `/games` grid, card overlay & below-the-fold `content-visibility: auto` styles                                                                | `pages/games.astro`                       |
| `pages/game-detail.css` | `/games/[id]` detail layout & editor styles                                                                                                   | `pages/games/[id].astro`                  |
| `pages/clips.css`       | `/clips` grid, modal player & below-the-fold `content-visibility: auto` styles                                                                | `pages/clips.astro`                       |
| `pages/ranking.css`     | `/ranking/*` Olympic podium, clip podium & below-the-fold `content-visibility: auto` styles                                                   | `pages/ranking/*.astro`                   |
| `pages/streams.css`     | `/streams` calendar, native `<dialog>` drawer (`@starting-style` + `::backdrop`), timeline & monthly podium styles                            | `pages/streams/index.astro`, `[id].astro` |
| `pages/404.css`         | `/404` page styling                                                                                                                           | `pages/404.astro`                         |

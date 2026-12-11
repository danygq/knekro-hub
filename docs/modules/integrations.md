---
module: integrations
owner_area: backend
last_verified_against_commit: 654ae23
depends_on: [data-layer]
---

# Integrations & Operational Scripts

External API pipelines (Twitch EventSub, Twitch Helix, IGDB, SteamGridDB, Steam Store) and CLI maintenance scripts.

## 1. Twitch EventSub Webhook (`src/pages/api/webhooks/twitch.ts`)

Receives real-time Twitch push notifications (`prerender = false`) and writes via `createSupabaseAdminClient()` (`src/lib/supabase-admin.ts`).

- **Signature verification (`src/lib/twitch/verify-signature.ts`):** `verifyTwitchSignature` validates `twitch-eventsub-message-id`, `twitch-eventsub-message-timestamp` (10-minute replay window), `twitch-eventsub-message-signature`, and raw body using `HMAC-SHA256(TWITCH_EVENTSUB_SECRET, messageId + messageTimestamp + rawBody)` with `crypto.timingSafeEqual`. Returns `403` on failure.
- **Message types:**
  - `webhook_callback_verification`: returns `body.challenge` as `text/plain` (`200`).
  - `revocation`: logs warning and returns `204`.
  - `notification`: dispatches by `subscription.type` and returns `204` (or `500` on DB error):
    - `stream.online`: idempotency check by `twitch_id` (or active `started_at`), closes any unclosed `streams` row (`ended_at IS NULL`), inserts the new stream with `toMadridDateTimeString(...)`, resolves the initial category via `getHelixStream`, records `twitch_channel_update`, and runs `reconcileGame`.
    - `channel.update`: finds active stream (`ended_at IS NULL`), runs lazy `resolveAndPersistStreamVod` if `vod_id` is missing, inserts `twitch_channel_update`, and runs `reconcileGame`.
    - `stream.offline`: closes the stream row by `twitch_id` (fallback: open row) with `ended_at` in `Europe/Madrid`, then attempts `resolveAndPersistStreamVod`.

## 2. Automatic Game Reconciliation (`src/lib/twitch/reconcile-game.ts`, `categories.ts`, `constants.ts`)

Triggered on `stream.online` and `channel.update`:

1. **Non-game filter:** `isTwitchCategoryExcluded` (`src/lib/twitch/categories.ts`) skips empty/`"0"` IDs, uses `IGNORED_TWITCH_CATEGORIES` (`Just Chatting`, `IRL`, `Eventos especiales`, `The Game Awards`, `Summer Game Fest`, etc.) as a fast-path, and falls back to querying `public.twitch_categories` (`is_excluded_from_games = true`). `loadExcludedTwitchCategoryIds` caches DB exclusions via `withRuntimeCache` (`twitch:excluded-category-ids`) for monthly game rankings on `/streams`.
2. **Lookup by `twitch_game_id`:** if found and `streamId` is present (stream live), updates `last_played_at`.
3. **Fallback lookup by `ilike('name', ...)`:** if found without `twitch_game_id`, backfills `twitch_game_id` (and `last_played_at` if live), fetches a cover if `cover_url` is null, and syncs Steam tags if `games_tags` count is `0`.
4. **Create new game:** inserts into `games`, inserts default status `status_id = 11` (`EN PROGRESO`) into `games_statuses`, fetches cover (`resolveGameCover`), and syncs Steam tags (`syncGameTags`).

### Cover & Tag Resolution

- **Covers (`src/lib/covers.ts`):** `resolveGameCover(name)` never throws:
  1. **Primary (`src/lib/igdb.ts`):** `fetchIgdbCover` authenticates via `getTwitchAppAccessToken` (`TWITCH_CLIENT_ID` / `TWITCH_CLIENT_SECRET`), queries `POST https://api.igdb.com/v4/games`, and returns `https://images.igdb.com/igdb/image/upload/t_cover_big/{image_id}.webp`.
  2. **Fallback (`src/lib/steamgriddb.ts`):** `fetchSgdbCover` queries SteamGridDB autocomplete + `600x900` grids using `STEAMGRIDDB_API_KEY` (skipped gracefully if unset).
- **Steam tags (`src/lib/steam-tags.ts`):** `syncGameTags` searches the Steam Store API, ranks candidates with `getTitleSimilarity` (Levenshtein on normalized titles + Roman numeral normalization), scrapes Spanish store tags from `https://store.steampowered.com/app/{appId}/`, and upserts `tags` + `games_tags` (also reused by `POST /api/games/steam`).
- **VOD backfill & availability (`src/lib/twitch/vods.ts`, `src/lib/twitch/helix.ts`):** `resolveAndPersistStreamVod` queries Helix `GET /helix/videos` via `findHelixVodIdForStream` and persists `streams.vod_id` with `vod_available = true`. SSR loaders (`loadGameById`, `loadStreamsForCalendar`, `loadStreamById`) trigger `scheduleMissingStreamVodsBackfill`, which runs `backfillMissingStreamVods` asynchronously via `@vercel/functions` `waitUntil()` (capped at `maxPages: 1` for streams `< 14` days old, with retry cooldowns persisted in Vercel Runtime Cache `knekro-hub`). When resolving `twitch_url` for `/streams`, `/streams/[id]`, and `/games/[id]`, `resolveWatchableVodId` / `isStreamVodWatchable` hide links whenever `vod_available === false` or a finished stream exceeds `VOD_MAX_AGE_DAYS` (`60` days), while preserving `vod_id` and keeping the live channel fallback URL when `isLive` is true. `getHelixVideosByIds` batches `GET /helix/videos?id=...` lookups (up to 100 IDs, treating HTTP `404` as an empty batch).

## 3. Twitch Clips Pipeline & GitHub Actions

- **Pure helpers (`src/lib/twitch/clips.ts`):** shared by both Astro SSR and Node CLI (`scripts/sync-clips.ts`). `scripts/sync-clips.ts` also resolves `clips.category_name` for unlinked clips (`game_id IS NULL`) from `public.twitch_categories` and batched Helix `GET /helix/games?id=...` (`getHelixGamesByIds`).
  - Level 1 ingestion (`selectClipsForIngestion`): keeps `is_featured` clips, `view_count >= 20` (`CLIP_INGEST_MIN_VIEWS`), or weekly Top 20 (`CLIP_INGEST_WEEKLY_TOP_N`) with `view_count >= 10` (`CLIP_INGEST_WEEKLY_FLOOR`).
  - Duplicate clustering: groups clips sharing `video_id` within `±45s` (`CLIP_DUPLICATE_WINDOW_SECONDS`) of `vod_offset` (`duplicate_of_id` + `cluster_size`).
  - Level 2 ranking eligibility: `approved` curated clips, `view_count >= 200` (`CLIP_ELIGIBLE_ABS_VIEWS`), weekly Top 10 with `>= 50` views after 48h cooldown, or `view_count >= 150` fast-track; flags missing clips deleted after 2 misses (`CLIP_DELETION_MISS_THRESHOLD`).
- **Scheduled Clips CI (`.github/workflows/sync-clips.yml`):** runs daily at `05:00 UTC` (`cron: "0 5 * * *"`) and via `workflow_dispatch` (`mode`: `incremental` | `backfill`, optional `year`). Uses `actions/checkout@v7`, `pnpm/action-setup@v6` (`version: 12`), `actions/setup-node@v7` (`node-version: "24"`), `pnpm install --frozen-lockfile --prod --ignore-scripts`, and executes `node scripts/sync-clips.ts`.
- **Scheduled VOD Availability CI (`.github/workflows/sync-vods.yml`):** runs daily at `04:30 UTC` (`cron: "30 4 * * *"`) and via `workflow_dispatch` (`dry_run`, `recheck_all`) using the same Node 24 + pnpm 12 setup and Twitch/Supabase secrets, executing `node scripts/sync-vods.ts` to mark deleted/expired VODs `vod_available = false`, re-enable restored VODs (`true`), and backfill missing `vod_id`s without touching Vercel runtime quota.
- **PR & Push CI (`.github/workflows/ci.yml`):** runs on `pull_request` and `push` targeting `main` using Node 24 + pnpm 12 without requiring production secrets (relies on `src/lib/db-client.ts` placeholder fallback), executing `pnpm run typecheck` (`astro check`), `pnpm run test` (`node --test "tests/**/*.test.ts"`), and `pnpm run build`.

## 4. Operational CLI Scripts (`scripts/*.ts`)

Executed directly by Node 24 (`node scripts/<file>.ts`), loading `.env` / `.env.local` via `process.loadEnvFile(...)`:

| `package.json` script / file                    | Script file                       | Purpose                                                                                        | Key env vars                                                                        |
| ----------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `pnpm run eventsub`                             | `scripts/manage-eventsub.ts`      | List, subscribe, or delete Twitch EventSub subscriptions                                       | `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `TWITCH_EVENTSUB_SECRET`                |
| `pnpm run stream:{start,stop,update}`           | `scripts/simulate-stream.ts`      | Send signed mock webhooks locally/prod or write direct DB stream test rows                     | `TWITCH_EVENTSUB_SECRET`, `TWITCH_BROADCASTER_ID`, Supabase admin                   |
| `pnpm run games:sync-twitch-games-ids`          | `scripts/sync-twitch-game-ids.ts` | Backfill `games.twitch_game_id` via Helix `/helix/games`                                       | `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, Supabase admin                          |
| `pnpm run games:sync-covers`                    | `scripts/sync-covers.ts`          | Backfill `games.cover_url` via IGDB → SteamGridDB (`--dry-run`, `--force`)                     | `TWITCH_CLIENT_*`, `STEAMGRIDDB_API_KEY`, Supabase admin                            |
| `pnpm run games:sync-steam` / `games:sync-tags` | `scripts/sync-with-steam.ts`      | Match Steam App IDs (`steam_game_id`) and sync Spanish Steam tags                              | Supabase admin (`scripts/sync-tags.ts` forwards to this script)                     |
| `pnpm run clips:inspect`                        | `scripts/inspect-clips.ts`        | Read-only Helix clips diagnostics, percentiles, and match-rate report                          | `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, Supabase admin                          |
| `pnpm run clips:sync` / `clips:backfill`        | `scripts/sync-clips.ts`           | Sync clips into `public.clips` (`--incremental` or `--backfill --year YYYY`)                   | `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, Supabase admin                          |
| `pnpm run vods:sync`                            | `scripts/sync-vods.ts`            | Reconcile `streams.vod_available` and backfill missing `vod_id` (`--dry-run`, `--recheck-all`) | `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `TWITCH_BROADCASTER_ID`, Supabase admin |
| —                                               | `scripts/test-webhook-locally.ts` | Local HMAC signature generation and `verifyTwitchSignature` sanity check                       | `TWITCH_EVENTSUB_SECRET`                                                            |

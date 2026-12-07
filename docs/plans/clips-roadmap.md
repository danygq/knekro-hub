---
module: clips-roadmap
owner_area: product
last_verified_against_commit: 777eaad
depends_on: [architecture, data-layer, rankings]
---

# Clips & Clips Ranking Roadmap

## Goal

Build a dedicated `/clips` exploration section and a `/ranking/clips` yearly podium in `knekro-hub` backed by a shared `clips` catalog in Supabase, reusing the same architectural pattern as `/games` and `/ranking/*` (SSR, column-scoped queries, `FilterableLayout`, HTMX + Alpine, and dual Supabase/`localStorage` podium persistence).

## Core Architecture Decisions

- **Shared `clips` catalog + separate ranking table:** Keep `clips` as the canonical catalog (analogous to `games`) and store podium picks in `ranking_clip_items` (mirroring `ranking_items` with `clip_id` FK instead of `game_id`) so existing game rankings remain untouched with strict referential integrity.
- **Two-level filtering model:**
  - **Level 1 — DB ingestion (for `/clips`):** Store all `is_featured = true` clips plus clips passing a calibrated `min_views` floor or weekly Top-N, linked to `games` (via `twitch_game_id`) and `streams` (via `vod_id` or `created_at` broadcast window). Deduplicate overlapping VOD moments (`video_id` + `vod_offset` ±45s) by marking `duplicate_of_id` and recording `cluster_size`.
  - **Level 2 — Ranking eligibility (for `/ranking/clips`):** Apply a 24–48h maturation cooldown (`pending` → `eligible`), bypassed via fast-track (`is_featured = true`, immediate viral threshold, or manual approval). Combine a calibrated floor with a weekly Top-K quota, exclude duplicates, and support `owner`/`manager` overrides via `curated_state` (`auto` | `approved` | `hidden`).
- **GitHub Actions daily sync (zero Vercel Hobby cron load):** A single scheduled GitHub Actions workflow (plus `workflow_dispatch` manual trigger) runs `node scripts/sync-clips.ts --incremental` daily:
  1. **Discovery (14-day sliding window):** Queries `/helix/clips` in two 7-day blocks to capture new clips and late-blooming clips that gain traction days after creation.
  2. **Metric & status refresh (batches of 100 IDs):** Calls `GET /helix/clips?id=...` in chunks of 100 to update `view_count`, `title`, `is_featured`, and detect deleted clips (`is_deleted = true` after 2 consecutive misses without breaking saved podiums).
  3. **Re-evaluation:** Recomputes VOD moment duplicate clusters and promotes matured `pending` clips to `eligible` without overwriting manual `curated_state` decisions.
- **Zero-bandwidth media & on-demand embeds:** Render Twitch CDN `thumbnail_url` directly with `<img loading="lazy" />` and mount the Twitch `iframe` embed (`embed_url&parent=...`) on demand inside a preview modal when clicked.

## Phases

### Phase 1 — Helix Clips API & Real-Data Diagnostics (Completed)

- Added `getHelixClips` (with pagination cursor loop and HTTP 429 retry) and `getHelixClipsByIds` (batches of 100 IDs) to `src/lib/twitch/helix.ts`.
- Created read-only diagnostic script `scripts/inspect-clips.ts` (`pnpm run clips:inspect`) targeting Knekro's channel across contiguous 7-day windows.
- Validated against 6,186 clips from 2026: `is_featured` is 0% on the channel, 98.4% of clips ≤ 60d carry `vod_offset` for ±45s deduplication, and 80.6% auto-link to `games.twitch_game_id`.

### Phase 2 — Supabase Schema, Backfill & GitHub Actions Sync (Completed)

- Applied calibrated DDL for `public.clips` (with `pg_trgm` indexes on `title` and `creator_name`, partial ranking index `idx_clips_ranking_eligible`, RLS policies, and `get_clips` / `get_clip_filter_options` RPCs).
- Calibrated thresholds in `src/lib/twitch/clips.ts`:
  - Level 1 ingestion: `is_featured` OR `view_count >= 20` OR (weekly Top-20 with `view_count >= 10`).
  - Level 2 ranking eligibility: `±45s` VOD deduplication, 48h cooldown (`>= 150` views fast-track or `is_featured`), then `view_count >= 200` OR (weekly Top-10 non-duplicate with `view_count >= 50`).
- Implemented `scripts/sync-clips.ts` (`clips:backfill`, `clips:sync`) and `.github/workflows/sync-clips.yml` (`0 5 * * *` UTC + `workflow_dispatch`), and ran the initial 2026 backfill (1,960 stored clips; 660 eligible) plus incremental refresh smoke test.

### Phase 3 — `/clips` Exploration Section (Completed)

- Built `src/lib/clips.ts` server-side loaders (`fetchClips`, `loadClipFilterOptions`) and `src/pages/api/clips/search.astro` HTMX fragment endpoint.
- Built `/clips` (`src/pages/clips.astro`) and `src/components/clips/*` (`ClipsLayout`, `ClipCard`, `ClipFilterPanel`, `ClipSearch`, `ClipSortDropdown`, `ClipInfiniteScrollSentinel`, `ClipPlayerModal`) with Alpine stores (`src/lib/clips-filters-store.ts`), 16:9 CDN thumbnails, duplicate collapse toggle, ranking-candidates filter, and on-demand Twitch `iframe` preview modal.
- Added `/clips` navigation links in `src/layouts/Layout.astro`.

### Phase 4 — `/ranking/clips` Yearly Podium (Completed)

- Added `ranking_clip_items` table with per-user/year/category/rank unique constraints, FK indexes, and RLS, plus the `Clip of the Year` (`slug = 'clips'`) entry in `ranking_categories`.
- Built `src/lib/rankingClips.ts`, `src/lib/rankingClipsLocalStorage.ts`, and `src/lib/rankingClipPodiumRender.ts` for dual Supabase + `localStorage` podium persistence and `owner`/`manager` curation/import.
- Built `/ranking/clips` (`src/pages/ranking/clips.astro`), `/api/ranking/clips/{podium,podium-preview,search,curate}`, and 16:9 podium/card components (`RankingClipPodium`, `RankingClipPodiumSlot`, `RankingClipCard`, `RankingClipModerationBar`, `RankingClipPodiumScript`) with SortableJS drag-and-drop, direct medal assignment, on-demand modal preview, and moderation controls.

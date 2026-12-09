---
module: doc-coverage
owner_area: repo-wide
last_verified_against_commit: 1ccbd29
depends_on: []
---

# Doc coverage

Cross-checked against source at commit `1ccbd29`.

| Area                         | Documented? | Doc file                          | Confidence                            |
| ---------------------------- | ----------- | --------------------------------- | ------------------------------------- |
| System architecture          | Yes         | `ARCHITECTURE.md`                 | verified                              |
| Agent onboarding/conventions | Yes         | `AGENTS.md`                       | verified                              |
| Invariants & common traps    | Yes         | `docs/PITFALLS.md`                | verified                              |
| Protocol: issues, git & PRs  | Yes         | `docs/AGENT_PROTOCOL.md`          | verified                              |
| Routing, UI & HTMX/Alpine    | Yes         | `docs/modules/routing-ui.md`      | verified                              |
| Auth (Twitch OAuth, SSR)     | Yes         | `docs/modules/auth.md`            | verified                              |
| Supabase tables & clients    | Yes         | `docs/modules/data-layer.md`      | verified                              |
| Postgres RPC definitions     | Yes         | `docs/modules/data-layer-rpcs.md` | verified                              |
| Integrations, webhooks & CLI | Yes         | `docs/modules/integrations.md`    | verified                              |
| Query/join/index rules       | Yes         | `docs/QUERY_OPTIMIZATION.md`      | verified (rules) / inferred (indexes) |
| Rankings & GOTY design       | Yes         | `docs/modules/rankings.md`        | verified                              |
| Domain terms                 | Yes         | `docs/GLOSSARY.md`                | verified                              |
| Decisions                    | Yes         | `docs/adr/*`                      | inferred                              |

## Verified vs code

- Tables `streams`, `twitch_channel_update`, `game_status`, `games`, `games_statuses`, `games_user_votes`, `tags`, `games_tags`, `roles`, `user_roles`, `audit_logs`, `ranking_categories`, `ranking_items`, `clips`, `ranking_clip_items`: **verified** — DDL & live queries confirmed.
- Home (`/`), Games (`/games`, `/games/[id]`), Streams (`/streams`, `/streams/[id]`), Clips (`/clips`), and Rankings (`/ranking`, `/ranking/goty`, `/ranking/clips`, thematic tracks): **verified** against implementation.
- Alpine stores (`$store.gamesFilters`, `$store.rankingFilters`, `$store.clipsFilters`, `$store.clipPlayer`) and reusable `src/components/filters/` primitives (`FilterableLayout`, `GameFilterPanel`, `FilterToggleButton`): **verified** against implementation.
- Webhooks & sync pipelines (`/api/webhooks/twitch.ts`, `src/lib/twitch/*`, `covers.ts`, `igdb.ts`, `steamgriddb.ts`, `steam-tags.ts`, `scripts/*.ts`, `.github/workflows/sync-clips.yml`): **verified** against implementation.
- Indexes: `games_user_votes_game_id_idx`, `idx_twitch_channel_update_*`, `idx_games_*`, `idx_streams_finished_started_at`, `idx_clips_*`, `idx_ranking_*` confirmed from DDL; any unverified index suggestions in `QUERY_OPTIMIZATION.md` remain **inferred** until validated with `EXPLAIN ANALYZE`.

## Could not verify (needs confirmation)

- Full Supabase RLS policy definitions for all non-ranking tables — verify in Supabase before assuming write/read policies beyond what is documented.

## Keeping docs fresh

Bump `last_verified_against_commit` in a file's front-matter when you re-verify it. If a module's source changed after that commit, treat its doc as stale until re-checked.

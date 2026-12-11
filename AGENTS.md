---
module: agent-onboarding
owner_area: repo-wide
last_verified_against_commit: cc21859
depends_on: [ARCHITECTURE.md, docs/INDEX.md]
---

# AGENTS.md — read this first

Onboarding contract for any AI agent working in `knekro-hub`. Load this + `ARCHITECTURE.md` before editing. For deep dives, grep `docs/` front-matter (`module`, `depends_on`) and pull only the 1–2 files you need — do not load the whole doc set.

## What this repo is

Astro SSR site (a "hub") for the Twitch streamer **Knekro**: a library of games played on stream, a Twitch clips archive, stream calendar/timelines, and a **Rankings / GOTY** awards section. Supabase = data + auth. Vercel = deploy. See `ARCHITECTURE.md`.

## External docs lookup (token-efficient)

Only query external doc MCPs when an API, config option, or version-specific behavior is uncertain (skip for trivial edits or patterns already documented in `docs/`):

- **Astro** → use the official `astro-docs` MCP.
- **Other libraries** (Alpine.js, HTMX, Tailwind CSS v4, SortableJS, `@supabase/*`, `@lucide/astro`) → check the exact installed version in `package.json` first, then query **Context7** for that version.

## Golden rules

- **Do not connect/create a database or new Supabase project.** Supabase already exists and is managed externally; env
  vars are already set in Vercel. Never scaffold auth or DB from scratch.
- **Never `select("*")` in Supabase queries.** Name columns. See `docs/QUERY_OPTIMIZATION.md` — this is a hard project
  requirement.
- **Never commit secrets.** Only `PUBLIC_*` keys are client-safe. Service role key is server-only.
- **Format on commit.** Code formatting with Prettier is handled automatically on commit via Husky (`lint-staged`). Agents do not need to manually run `npx prettier` on modified files.
- **Branch/commit naming:** use `docs/…`, `feat/…`, `fix/…`. **Do not use `v0/…`.** Follow conventions in [
  `docs/AGENT_PROTOCOL.md`](docs/AGENT_PROTOCOL.md).
- **No new deps without reason.** Check `package.json` first; the stack is deliberately small.
- **Don't hallucinate schema.** Confirmed tables are documented in [`docs/modules/data-layer.md`](docs/modules/data-layer.md) (and RPC definitions in [`docs/modules/data-layer-rpcs.md`](docs/modules/data-layer-rpcs.md)): `streams`,
  `twitch_channel_update`, `game_status`, `games`, `games_statuses`, `games_user_votes`, `tags`, `games_tags`, `roles`,
  `user_roles`, `audit_logs`, `ranking_categories`, `ranking_items`, `clips`, `ranking_clip_items`, `twitch_categories`. Anything else is inferred — verify against Supabase before
  relying on it. Mark unknowns "unclear — needs confirmation".
- **Check cross-cutting traps.** Review [`docs/PITFALLS.md`](docs/PITFALLS.md) before modifying timestamps, triggers, HTMX/Alpine stores, clips, or Node-shared `src/lib/` helpers.

## Development workflow

Follow the model-agnostic protocol in [`docs/AGENT_PROTOCOL.md`](docs/AGENT_PROTOCOL.md) when creating issues, naming
branches, writing commit messages, opening pull requests, and executing tasks. Remember: strictly no checkboxes on
issues or PRs (use clean bullet points), and issues must always include concrete technical implementation details.
Apply a level of rigor proportional to the task's complexity; complex features require thorough architectural
assessment, while simple fixes can be implemented directly.

## Conventions

| Topic      | Rule                                                                                                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language   | TypeScript, `.astro` components                                                                                                                                                                                  |
| Imports    | `@/*` alias (`./src/*` via `tsconfig.json`) for Astro/app code; modules shared with Node-executed `scripts/*.ts` or `tests/**/*.test.ts` must use explicit relative `.ts` extensions (`./igdb.ts`, `../time.ts`) |
| Styling    | Tailwind v4 utilities + all CSS in `src/styles/` (single folder: `global.css` entry importing `tokens.css`/`base.css`/`utilities.css`; per-page files in `src/styles/pages/*.css`). No `tailwind.config`.        |
| UI copy    | Spanish (`lang="es"`)                                                                                                                                                                                            |
| Icons      | Prefer `@lucide/astro` components (e.g. `<Search class="size-4" />`); use inline SVG only for brand assets (`TwitchLogo.astro`)                                                                                  |
| Data reads | Server-side only: `.astro` frontmatter / API routes, or server libs those import (e.g. `lib/games.ts`)                                                                                                           |
| Auth       | Supabase Twitch OAuth via `@supabase/ssr` cookie clients                                                                                                                                                         |

## Where NOT to make changes

- `src/lib/db-client.ts` placeholder-fallback pattern exists on purpose (keeps pages rendering while env provisions) —
  don't "fix" it away.
- Env var names — they are wired in Vercel; renaming breaks deploy.

## Run / verify

```bash
pnpm install
pnpm run dev        # astro dev
pnpm run typecheck  # astro check (.ts + .astro)
pnpm run test       # node --test "tests/**/*.test.ts" (native node:test)
pnpm run build      # astro build (SSR, vercel adapter)
pnpm run preview
```

Pure domain helpers are covered by `tests/**/*.test.ts` and validated with `typecheck` and `build` in `.github/workflows/ci.yml` on PRs to `main`. No browser E2E or live DB integration test suite exists — also verify UI/DB changes by building and loading affected routes.

## Docs freshness (checklist — do this before finishing any change)

Docs are snapshots pinned to `last_verified_against_commit` (see [`docs/DOC_COVERAGE.md`](docs/DOC_COVERAGE.md)). Follow the **Pre-PR Docs Freshness Check** in [`docs/AGENT_PROTOCOL.md`](docs/AGENT_PROTOCOL.md) (Part 4) as the single source of truth for path-to-doc triggers and skip rules:

- Run `git diff main...HEAD --name-only` before opening a PR; skip doc edits for purely visual/copy/internal bug fixes, and update only affected docs when routes, contracts, schema/RPCs, or integrations change.
- Bump `last_verified_against_commit` in any doc you re-verify to the current base commit hash (include small doc edits in the same PR, or split a `docs/…` branch for large rewrites).
- Never claim a schema/table as confirmed unless it appears in live queries (rule: don't hallucinate schema).

## Open work (status)

`/` is wired to Supabase via `loadHomeStreams` (`get_recent_streams`) and `loadRecentGames` (`get_recent_games_v2`); `/games` is wired to Supabase (`games` + `game_status` + `games_statuses`) via `lib/games.ts`; `/streams` is wired via `lib/streams.ts`; `/clips` is wired to Supabase (`clips`) via `lib/clips.ts`; `/ranking`, `/ranking/goty`, and `/ranking/clips` are wired to Supabase (`ranking_categories`, `ranking_items`, `ranking_clip_items`) via `lib/ranking.ts` and `lib/rankingClips.ts` (see [`docs/modules/rankings.md`](docs/modules/rankings.md)). External webhooks/sync pipelines live in [`docs/modules/integrations.md`](docs/modules/integrations.md).

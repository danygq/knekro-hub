---
module: index
owner_area: repo-wide
last_verified_against_commit: 1ccbd29
depends_on: []
---

# Docs index

Token-optimized docs for `knekro-hub`. Load only what you need — each file is self-contained and front-matter tagged
(`module`, `depends_on`) so you can grep before reading.

## Start here

- [`/AGENTS.md`](../AGENTS.md) — agent rules, conventions, where NOT to edit.
- [`/ARCHITECTURE.md`](../ARCHITECTURE.md) — system map, module table, risks.
- [`PITFALLS.md`](PITFALLS.md) — cross-cutting architectural invariants and common traps.

## Modules

- [`modules/routing-ui.md`](modules/routing-ui.md) — pages, API routes, Alpine/HTMX contracts, component suites, theming.
- [`modules/auth.md`](modules/auth.md) — Twitch OAuth + SSR session flow.
- [`modules/data-layer.md`](modules/data-layer.md) — confirmed table DDLs, triggers, Supabase clients, env vars.
- [`modules/data-layer-rpcs.md`](modules/data-layer-rpcs.md) — confirmed Postgres RPC SQL definitions and call contracts.
- [`modules/rankings.md`](modules/rankings.md) — rankings hub, tracks, podiums, and schema.
- [`modules/integrations.md`](modules/integrations.md) — Twitch EventSub webhooks, game reconciliation, IGDB/SGDB/Steam, clips sync CI, CLI scripts.

## Guides

- [`QUERY_OPTIMIZATION.md`](QUERY_OPTIMIZATION.md) — Postgres/PostgREST select + join + index rules.
- [`GOTY.md`](GOTY.md) — awards section (migrated under rankings module).
- [`GLOSSARY.md`](GLOSSARY.md) — domain terms.
- [`AGENT_PROTOCOL.md`](AGENT_PROTOCOL.md) — issue creation, branching, commits, PRs & execution protocol.

## Decisions & meta

- [`adr/`](adr/) — architecture decision records.
- [`DOC_COVERAGE.md`](DOC_COVERAGE.md) — what's documented + confidence.

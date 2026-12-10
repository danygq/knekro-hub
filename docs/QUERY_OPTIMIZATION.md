---
module: query-optimization
owner_area: backend
last_verified_against_commit: 756cfc0
depends_on: [data-layer]
---

# Postgres / Supabase query rules

Hard requirement for this repo: every read is column-scoped, join-aware, and index-backed. Applies to all
`supabase.from(...)` calls.

## Rules (non-negotiable)

1. **Never `select("*")`.** Name exactly the columns the view uses. The `/games` loader in `lib/games.ts` is the
   reference implementation — match its shape.
2. **Join via PostgREST embedding, never N+1.** One request pulls related rows through FKs.
3. **Every filter/order/join column must be indexed** (FK columns are _not_ auto-indexed in Postgres — add them).
4. **Bound every list** with `.limit()` or `.range()`. No unbounded reads.
5. **Order by an indexed column;** prefer keyset over large `OFFSET`.
6. `count:'exact'` only when the number is displayed — it costs a full scan; prefer `'planned'`/`'estimated'`.
7. Wrap RLS predicates (`(select auth.uid())`, `(select private.is_owner())`, `(select private.is_manager_or_owner())`) so the planner caches per-statement (`initPlan`), and index columns used in policies.

## Embedding (joins) — do this

```ts
// games list with many-to-many statuses, one round-trip, scoped columns (confirmed schema)
const { data } = await supabase
  .from("games")
  .select(
    "id, name, cover_url, avg_vote, vote_count, game_statuses:games_statuses(status:game_status(id, name))",
  )
  .order("id", { ascending: true })
  .range(0, 23);
```

```ts
// filter by embedded junction FK (games in a status) — inner join semantics
supabase
  .from("games")
  .select(
    "id, name, game_statuses:games_statuses!inner(status:game_status!inner(name))",
  )
  .eq("game_statuses.status.name", "En progreso");
```

When PostgREST needs a nudge (multiple FK paths, or to be explicit), name the FK or junction embed — `lib/ranking.ts` does this:
`game_statuses:games_statuses(status:game_status(id, name))`. Same result, no guessing.

Anti-pattern (N+1): fetching games, then a `game_status` query per row. Never.

## Indexes (confirmed + suggested)

### Confirmed (from DDL)

| Table              | Index                                                                                                     | Serves                                                      |
| ------------------ | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `game_status`      | `game_status_name_key` (unique on name)                                                                   | uniqueness on status name                                   |
| `games`            | `games_pkey` (PK on id)                                                                                   | primary lookup                                              |
| `games_statuses`   | `games_statuses_pkey` (PK on `game_id, status_id`), `idx_games_statuses_status_id` (`status_id, game_id`) | many-to-many game status assignments & status filter lookup |
| `games_tags`       | `games_tags_pkey` (PK on `game_id, tag_id`), `idx_games_tags_tag_id` (`tag_id`)                           | many-to-many game tag assignments                           |
| `games_user_votes` | `games_user_votes_user_id_game_id_key` (unique on user_id, game_id)                                       | per-user lookup/upsert (votes)                              |
| `games_user_votes` | `games_user_votes_game_id_idx` (btree on game_id)                                                         | trigger aggregation lookup on votes by game                 |

### Suggested (inferred from access patterns — validate with `EXPLAIN ANALYZE`)

| Table           | Index                                                                                                                                              | Serves                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `games`         | `(last_played_at desc nulls last, id asc)`                                                                                                         | homepage recent games & `/games` `last_played_desc` sort |
| `ranking_items` | `(category_id)` FK, `(game_id)` FK (note: `ranking_items_user_year_cat_rank_key` covers `(user_id, year, category_id, rank)` and `user_id` prefix) | user rankings, podium queries, embed joins               |
| `streams`       | `(started_at desc, id desc) WHERE (ended_at IS NOT NULL)`                                                                                          | homepage recent finished streams (`get_recent_streams`)  |

Verify a query hits an index: `EXPLAIN ANALYZE` in Supabase SQL editor → expect `Index Scan`, not `Seq Scan`, on
filtered/sorted columns.

## Pagination

```ts
// keyset (preferred for deep pages): cursor = last started_at seen
supabase
  .from("streams")
  .select("id, started_at, ended_at, vod_id")
  .lt("started_at", cursor)
  .order("started_at", { ascending: false })
  .limit(10);
```

## Single-row reads

Use `.maybeSingle()` (0-or-1, no throw) for lookups like `loadGameById` / `loadStreamById`; `.single()` only when exactly one is guaranteed.

## Checklist before merging a query

- [ ] explicit columns - [ ] embedded joins not loops - [ ] indexed filter/order cols - [ ] bounded - [ ] `EXPLAIN`
      shows index scan - [ ] RLS-safe

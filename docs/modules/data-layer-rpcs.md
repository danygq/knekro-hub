---
module: data-layer-rpcs
owner_area: backend
last_verified_against_commit: 654ae23
depends_on: [data-layer, query-optimization]
---

# Data layer — RPCs & Postgres functions

Confirmed Postgres RPC definitions and call contracts used by `knekro-hub`. See [`data-layer.md`](data-layer.md) for table DDLs, triggers, clients, and environment variables, and [`../QUERY_OPTIMIZATION.md`](../QUERY_OPTIMIZATION.md) before modifying queries.

## `get_user_games_v2`

```sql
create extension if not exists pg_trgm with schema extensions;

create or replace function public.get_user_games_v2(
  p_user_id uuid default null::uuid,
  p_search text default ''::text,
  p_inc_status bigint[] default '{}'::bigint[],
  p_exc_status bigint[] default '{}'::bigint[],
  p_inc_tags bigint[] default '{}'::bigint[],
  p_exc_tags bigint[] default '{}'::bigint[],
  p_sort text default 'name_asc'::text,
  p_limit integer default 24,
  p_offset integer default 0,
  p_tag_mode text default 'and'::text,
  p_scope_status bigint[] default '{}'::bigint[],
  p_scope_tags bigint[] default '{}'::bigint[],
  p_scope_tag_mode text default 'any'::text
)
returns table (
  id bigint,
  name text,
  cover_url text,
  vote_count integer,
  avg_vote numeric,
  statuses json,
  user_vote smallint,
  total_count bigint
)
language sql
stable
set search_path to 'public'
as $function$
  with filtered as (
    select
      g.id,
      g.name,
      g.cover_url,
      g.vote_count,
      g.avg_vote,
      v.vote as user_vote,
      g.last_played_at,
      count(*) over() as total_count
    from public.games g
    left join public.games_user_votes v
      on v.game_id = g.id
      and p_user_id is not null
      and v.user_id = p_user_id
    where
      -- Search matching
      (coalesce(trim(p_search), '') = '' or g.name ilike '%' || trim(p_search) || '%')
      -- Base pool scope: status (ANY)
      and (
        coalesce(cardinality(p_scope_status), 0) = 0
        or exists (
          select 1
          from public.games_statuses gs
          where gs.game_id = g.id
            and gs.status_id = any(p_scope_status)
        )
      )
      -- Base pool scope: tags (ANY/OR or AND)
      and (
        coalesce(cardinality(p_scope_tags), 0) = 0
        or (
          case when lower(coalesce(p_scope_tag_mode, 'any')) in ('any', 'or')
            then exists (
              select 1 from public.games_tags gt
              where gt.game_id = g.id
                and gt.tag_id = any(p_scope_tags)
            )
            else (
              select count(distinct gt.tag_id)
              from public.games_tags gt
              where gt.game_id = g.id
                and gt.tag_id = any(p_scope_tags)
            ) = (select count(distinct x) from unnest(p_scope_tags) as x)
          end
        )
      )
      -- User included status filter (OR semantics)
      and (
        coalesce(cardinality(p_inc_status), 0) = 0
        or exists (
          select 1
          from public.games_statuses gs
          where gs.game_id = g.id
            and gs.status_id = any(p_inc_status)
        )
      )
      -- User excluded status filter (anti-join: preserves games without matching excluded status)
      and (
        coalesce(cardinality(p_exc_status), 0) = 0
        or not exists (
          select 1
          from public.games_statuses gs
          where gs.game_id = g.id
            and gs.status_id = any(p_exc_status)
        )
      )
      -- User included tags filter (AND vs ANY/OR)
      and (
        coalesce(cardinality(p_inc_tags), 0) = 0
        or (
          case when lower(coalesce(p_tag_mode, 'and')) in ('any', 'or')
            then exists (
              select 1 from public.games_tags gt
              where gt.game_id = g.id
                and gt.tag_id = any(p_inc_tags)
            )
            else (
              select count(distinct gt.tag_id)
              from public.games_tags gt
              where gt.game_id = g.id
                and gt.tag_id = any(p_inc_tags)
            ) = (select count(distinct x) from unnest(p_inc_tags) as x)
          end
        )
      )
      -- User excluded tags filter
      and (
        coalesce(cardinality(p_exc_tags), 0) = 0
        or not exists (
          select 1 from public.games_tags gt
          where gt.game_id = g.id
            and gt.tag_id = any(p_exc_tags)
        )
      )
  ),
  paged as (
    select
      s.id,
      s.name,
      s.cover_url,
      s.vote_count,
      s.avg_vote,
      s.user_vote,
      s.total_count,
      row_number() over () as rn
    from (
      select
        id,
        name,
        cover_url,
        vote_count,
        avg_vote,
        user_vote,
        total_count
      from filtered
      order by
        case when p_sort = 'name_asc' then lower(name) end asc,
        case when p_sort = 'name_desc' then lower(name) end desc,
        case when p_sort = 'community_desc' then avg_vote end desc nulls last,
        case when p_sort = 'community_asc' then avg_vote end asc nulls last,
        case when p_sort = 'user_vote_desc' then user_vote end desc nulls last,
        case when p_sort = 'user_vote_asc' then user_vote end asc nulls last,
        case when p_sort = 'last_played_desc' then last_played_at end desc nulls last,
        case when p_sort = 'last_played_asc' then last_played_at end asc nulls last,
        id asc
      limit least(coalesce(p_limit, 24), 100)
      offset greatest(coalesce(p_offset, 0), 0)
    ) s
  )
  select
    p.id,
    p.name,
    p.cover_url,
    p.vote_count,
    p.avg_vote,
    coalesce(
      (
        select json_agg(json_build_object('id', s.id, 'name', s.name) order by s.name asc)
        from public.games_statuses gs
        join public.game_status s on s.id = gs.status_id
        where gs.game_id = p.id
      ),
      '[]'::json
    ) as statuses,
    p.user_vote,
    p.total_count
  from paged p
  order by p.rn;
$function$;
```

- `get_user_games_v2`: Powers `/games` library catalog searches and the ranking assignable game pool search (both via `fetchGames()` in `src/lib/games.ts`), returning `statuses json` (`[{ id, name }]`) per game and accelerated by `idx_games_name_trgm`, `idx_games_last_played_at`, and `idx_games_statuses_status_id`. Supports independent category base scoping (`p_scope_status` with ANY matching, `p_scope_tags`, `p_scope_tag_mode`), user-selected status filters (`p_inc_status` with OR matching, `p_exc_status` anti-join), tag/genre filters (configurable AND vs ANY/OR matching for inclusion via `p_tag_mode`, anti-join for exclusion), multi-column sorting (case-insensitive `lower(name)`, personal user votes with `NULLS LAST`, and stream recency `last_played_desc`/`last_played_asc` with `NULLS LAST`), and bounded DB-level pagination — all in a single RPC call. `loadRankingSearchGames` in `src/lib/ranking.ts` delegates to `fetchGames`.
- `get_scoped_game_filters(p_scope_status bigint[], p_scope_tags bigint[], p_scope_tag_mode text)`: Computes exact status and tag filter counts strictly within a category-scoped game pool via `games_statuses` and `games_tags` (`loadGameFilterOptions` in `src/lib/games.ts`) so ranking filter panels display accurate pool-scoped badge numbers.

## `get_game_by_id_v4`

```sql
create or replace function public.get_game_by_id_v4(
  p_game_id bigint,
  p_user_id uuid default null::uuid
)
returns table (
  id bigint,
  name text,
  cover_url text,
  vote_count integer,
  avg_vote numeric,
  statuses json,
  twitch_game_id text,
  steam_game_id bigint,
  last_played_at timestamp without time zone,
  user_vote smallint,
  tags text[],
  recent_plays json
)
language sql
stable
set search_path to 'public'
as $function$
  with target_game as (
    select
      g.id,
      g.name,
      g.cover_url,
      g.vote_count,
      g.avg_vote,
      g.twitch_game_id,
      g.steam_game_id,
      g.last_played_at,
      uv.vote as user_vote
    from public.games g
    left join public.games_user_votes uv
      on uv.game_id = g.id
      and p_user_id is not null
      and uv.user_id = p_user_id
    where g.id = p_game_id
  ),
  matching_streams as (
    select
      s.id,
      s.started_at,
      s.ended_at,
      s.twitch_id,
      s.vod_id,
      s.vod_available
    from public.streams s
    where exists (
      select 1
      from public.twitch_channel_update t
      join target_game tg
        on t.category_id = tg.twitch_game_id
      where tg.twitch_game_id is not null
        and t.stream_id = s.id
    )
    order by s.started_at desc
    limit 100
  ),
  dedup_transitions as (
    select
      t.stream_id,
      t.id as update_id,
      coalesce(t.event_timestamp, t.created_at at time zone 'Europe/Madrid') as event_timestamp,
      t.created_at,
      t.category_id,
      t.category_name,
      lag(t.category_id) over (
        partition by t.stream_id
        order by coalesce(t.event_timestamp, t.created_at at time zone 'Europe/Madrid') asc, t.id asc
      ) as prev_category_id
    from public.twitch_channel_update t
    join matching_streams ms
      on ms.id = t.stream_id
  ),
  stream_segments as (
    select
      dt.stream_id,
      dt.update_id,
      dt.event_timestamp,
      dt.created_at,
      dt.category_id,
      dt.category_name,
      lead(dt.event_timestamp) over (
        partition by dt.stream_id
        order by dt.event_timestamp asc, dt.update_id asc
      ) as next_event_timestamp
    from dedup_transitions dt
    where dt.prev_category_id is null
       or dt.prev_category_id is distinct from dt.category_id
  ),
  stream_plays as (
    select
      ms.id as stream_id,
      ms.started_at,
      ms.ended_at,
      ms.twitch_id,
      ms.vod_id,
      ms.vod_available,
      json_agg(
        json_build_object(
          'id', ss.update_id,
          'event_timestamp', ss.event_timestamp,
          'ended_at', coalesce(ss.next_event_timestamp, ms.ended_at),
          'created_at', ss.created_at,
          'category_name', ss.category_name,
          'is_current', (ss.next_event_timestamp is null and ms.ended_at is null)
        )
        order by ss.event_timestamp asc, ss.update_id asc
      ) as segments
    from matching_streams ms
    join stream_segments ss
      on ss.stream_id = ms.id
    join target_game tg
      on ss.category_id = tg.twitch_game_id
    group by ms.id, ms.started_at, ms.ended_at, ms.twitch_id, ms.vod_id, ms.vod_available
  )
  select
    tg.id,
    tg.name,
    tg.cover_url,
    tg.vote_count,
    tg.avg_vote,
    coalesce(
      (
        select json_agg(json_build_object('id', s.id, 'name', s.name) order by s.name asc)
        from public.games_statuses gs
        join public.game_status s on s.id = gs.status_id
        where gs.game_id = tg.id
      ),
      '[]'::json
    ) as statuses,
    tg.twitch_game_id,
    tg.steam_game_id,
    tg.last_played_at,
    tg.user_vote,
    coalesce(
      (
        select array_agg(t.name order by t.name asc)
        from public.games_tags gt
        join public.tags t on t.id = gt.tag_id
        where gt.game_id = tg.id
      ),
      array[]::text[]
    ) as tags,
    coalesce(
      (
        select json_agg(
          json_build_object(
            'stream_id', sp.stream_id,
            'started_at', sp.started_at,
            'ended_at', sp.ended_at,
            'twitch_id', sp.twitch_id,
            'vod_id', sp.vod_id,
            'vod_available', sp.vod_available,
            'segments', sp.segments
          )
          order by sp.started_at desc
        )
        from stream_plays sp
      ),
      '[]'::json
    ) as recent_plays
  from target_game tg;
$function$;
```

- `get_game_by_id_v4`: Powers `/games/[id]` detail view via `loadGameById()` in `src/lib/games.ts`. Executes an atomic single-query database fetch returning game metadata, `statuses` (`[{ id, name }]` aggregated from `games_statuses` and `game_status`), `steam_game_id`, tags (aggregated from `games_tags` and `tags`), community vote statistics, personal user vote, and up to 100 distinct stream broadcasts from `streams` + `twitch_channel_update` (ordered newest first), each containing `vod_available` and the exact deduplicated `segments` (`event_timestamp`, `ended_at`, `is_current`) when that game was played during the broadcast. `loadGameById(..., { backfillVods: true })` schedules missing recent `vod_id` backfill asynchronously via `scheduleMissingStreamVodsBackfill()` (`waitUntil`) without blocking SSR HTML delivery.

## Atomic Mutation RPCs

- `toggle_game_vote(p_game_id bigint, p_vote smallint)` (`SECURITY INVOKER`, `SET search_path = 'public'`): Validates `(select auth.uid())` (`42501` if unauthenticated) and `p_vote IS NULL OR p_vote BETWEEN 1 AND 10`, toggles off when `p_vote` matches the user's existing vote on `games_user_votes`, upserts into `games_user_votes` (firing `on_vote_change`), and returns lightweight `GameCardData` (`id, name, cover_url, vote_count, avg_vote, statuses, user_vote`) in a single round-trip (`toggleGameVote` in `src/lib/games.ts`, called by `POST /api/games/vote`). Granted to `authenticated` and `service_role` only.
- `assign_podium_game(p_category_id bigint, p_year smallint, p_game_id bigint, p_rank smallint)` (`SECURITY INVOKER`, `SET search_path = 'public'`): Validates `(select auth.uid())` and `p_rank IN (1, 2, 3)`, acquires a per-user/category/year transaction advisory lock (`pg_advisory_xact_lock`), and atomically performs idempotent no-op, swap, replace, move, or insert on `public.ranking_items` (`assignPodiumGame` in `src/lib/ranking.ts`). Granted to `authenticated` and `service_role` only.
- `assign_podium_clip(p_category_id bigint, p_year smallint, p_clip_id bigint, p_rank smallint)` (`SECURITY INVOKER`, `SET search_path = 'public'`): Validates `(select auth.uid())` and `p_rank IN (1, 2, 3)`, acquires a per-user/category/year transaction advisory lock (`pg_advisory_xact_lock`), and atomically performs idempotent no-op, swap, replace, move, or insert on `public.ranking_clip_items` (`assignPodiumClip` in `src/lib/rankingClips.ts`). Granted to `authenticated` and `service_role` only.

## Streams & Home RPCs

- `get_streams_by_date_range_v2`: Powers the `/streams` calendar view via `loadStreamsForCalendar()` in `src/lib/streams.ts`. Queries all streams within a calendar date range (including month padding days, exposing `vod_available`), joins `twitch_channel_update` events via `stream_id = ds.id`, joins cataloged `games` (`twitch_game_id`), aggregates `status_names` via correlated subquery on `games_statuses`, and uses `LAG(category_id)` to deduplicate consecutive title-only or tag-only updates while preserving the original category switch timestamp.
- `get_stream_by_id_v2`: Powers the `/streams/[id]` standalone view via `loadStreamById()` in `src/lib/streams.ts`. Fetches an individual broadcast (including `vod_available`) with its complete, deduplicated activity history linked strictly by `tcu.stream_id = ts.id` and game metadata including `status_names`.
- `get_recent_streams(p_limit int default 5)`: Powers the `/` homepage via `loadHomeStreams()` in `src/lib/streams.ts`. Combines the latest active live stream (`ended_at IS NULL`, if any) with the `p_limit` most recent finished streams (`ended_at IS NOT NULL`, accelerated by partial index `idx_streams_finished_started_at` on `(started_at DESC, id DESC) WHERE (ended_at IS NOT NULL)`), returning `vod_available` plus deduplicated `twitch_channel_update` activities and cataloged `games` + `status_names` metadata in a single round-trip without external Helix calls.
- `get_recent_games_v2(p_user_id uuid default null, p_limit int default 5)`: Powers the `/` homepage via `loadRecentGames()` in `src/lib/games.ts`. Selects the `p_limit` most recently played games ordered by `last_played_at DESC NULLS LAST, id ASC` (backed by `idx_games_last_played_at`), returning `statuses json` from `games_statuses` + `game_status` and optional personal `games_user_votes` for `p_user_id`.

## Clips RPCs

- `get_clips(...)`: Paginated search & filter RPC over `public.clips` (left-joined to `public.games` and `public.twitch_categories`), returning resolved `category_name` (`coalesce(tc.name, c.category_name)`) and supporting search across `title`/`creator_name`, `clip_year`/`clip_month`, `p_game_ids bigint[]` + `p_category_ids text[]`, `is_featured`, duplicate collapsing (`p_hide_duplicates`), ranking eligibility filtering (`p_ranking_only`), hidden guard (`p_include_hidden` gated by `(select private.is_manager_or_owner())`), sorting (`views_desc`/`asc`, `recent_desc`/`asc`, `duration_desc`/`asc`, `cluster_desc`), and `total_count` window count.
- `get_clip_filter_options(p_year smallint default null, p_ranking_only boolean default false, p_hide_duplicates boolean default true)`: Returns `{ years, months, games, categories }` facets with exact counts scoped to visible non-deleted clips (`categories` aggregates unlinked `game_id IS NULL` clips using `public.twitch_categories` with `clips.category_name` fallback).

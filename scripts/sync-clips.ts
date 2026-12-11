/**
 * CLI utility to synchronize Twitch Helix Clips into Supabase `public.clips`.
 *
 * Modes:
 *   --backfill     Scans a full calendar year in 7-day windows, upserts clips
 *                  passing Level 1 ingestion rules, and computes duplicates + eligibility.
 *   --incremental  Default daily mode (for GitHub Actions):
 *                  1) Discovers clips across a 14-day sliding window.
 *                  2) Refreshes view_count/title/is_featured for existing clips
 *                     in batches of 100 IDs and flags deleted clips after 2 misses.
 *                  3) Recomputes VOD duplicate clusters and Level 2 ranking eligibility.
 *
 * Usage:
 *   node scripts/sync-clips.ts --backfill --year 2026 --dry-run
 *   node scripts/sync-clips.ts --backfill --year 2026
 *   node scripts/sync-clips.ts --incremental
 */

import { parseArgs } from "node:util";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { HelixClipItem } from "../src/lib/twitch/helix.ts";

// Load .env and .env.local if present before importing app modules
for (const envFile of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(envFile);
  } catch {
    // file absent or already loaded — ignore
  }
}

interface TimeWindow {
  startedAt: string;
  endedAt: string;
  label: string;
}

interface ExistingClipMeta {
  id: number;
  twitch_clip_id: string;
  video_id: string | null;
  vod_offset: number | null;
  stream_id: number | null;
  category_name: string | null;
  curated_state: string;
  missing_sync_count: number;
  is_deleted: boolean;
  last_synced_at: string;
}

interface YearClipEvalRow {
  id: number;
  video_id: string | null;
  vod_offset: number | null;
  view_count: number;
  is_featured: boolean;
  curated_state: string;
  clip_created_at: string;
  duplicate_of_id: number | null;
  cluster_size: number;
  eligibility_status: string;
}

function printHelp() {
  console.log(`
Twitch Clips Sync Script

Synchronizes Twitch Helix clips into Supabase public.clips with Level 1 ingestion,
100-ID batch metric refreshes, ±45s VOD duplicate clustering, and Level 2
ranking eligibility evaluation.

Usage:
  node scripts/sync-clips.ts [options]

Options:
      --backfill               Scan full --year in 7-day windows
      --incremental            Run daily incremental sync (default)
  -y, --year <YYYY>            Target UTC year (default: current year)
      --days <N>               Sliding discovery window in days for incremental (default: 14)
      --refresh-limit <N>      Max existing clips to refresh by ID (default: 5000)
      --delay <ms>             Delay in ms between Helix requests (default: 120)
      --max-pages <N>          Max pages per 7-day discovery window (default: 12)
  -d, --dry-run                Simulate without writing to Supabase
  -h, --help                   Show this help message
`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function buildWeeklyWindowsForRange(
  startMs: number,
  endMs: number,
): TimeWindow[] {
  if (endMs <= startMs) return [];
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  const windows: TimeWindow[] = [];
  let cursorMs = startMs;

  while (cursorMs < endMs) {
    const nextMs = Math.min(cursorMs + weekMs, endMs);
    const startedAt = new Date(cursorMs).toISOString();
    const endedAt = new Date(nextMs).toISOString();
    windows.push({
      startedAt,
      endedAt,
      label: `${startedAt.slice(0, 10)}..${endedAt.slice(0, 10)}`,
    });
    cursorMs = nextMs;
  }

  return windows;
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const runners = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (index < items.length) {
        const current = items[index++];
        await worker(current);
      }
    },
  );
  await Promise.all(runners);
}

async function fetchAllGames(supabase: SupabaseClient) {
  const games: Array<{ id: number; twitch_game_id: string }> = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("games")
      .select("id, twitch_game_id")
      .not("twitch_game_id", "is", null)
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (error) {
      throw new Error(`Failed loading games: ${error.message}`);
    }
    if (!data || data.length === 0) break;
    games.push(...(data as typeof games));
    if (data.length < 1000) break;
  }
  return games;
}

async function fetchAllStreams(supabase: SupabaseClient) {
  const streams: Array<{
    id: number;
    vod_id: string | null;
    started_at: string | null;
    ended_at: string | null;
  }> = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("streams")
      .select("id, vod_id, started_at, ended_at")
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (error) {
      throw new Error(`Failed loading streams: ${error.message}`);
    }
    if (!data || data.length === 0) break;
    streams.push(...(data as typeof streams));
    if (data.length < 1000) break;
  }
  return streams;
}

async function fetchAllExistingClipsMeta(
  supabase: SupabaseClient,
): Promise<ExistingClipMeta[]> {
  const rows: ExistingClipMeta[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("clips")
      .select(
        "id, twitch_clip_id, video_id, vod_offset, stream_id, category_name, curated_state, missing_sync_count, is_deleted, last_synced_at",
      )
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (error) {
      throw new Error(`Failed loading existing clips: ${error.message}`);
    }
    if (!data || data.length === 0) break;
    rows.push(...(data as ExistingClipMeta[]));
    if (data.length < 1000) break;
  }
  return rows;
}

async function fetchActiveClipsForYear(
  supabase: SupabaseClient,
  year: number,
): Promise<YearClipEvalRow[]> {
  const rows: YearClipEvalRow[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("clips")
      .select(
        "id, video_id, vod_offset, view_count, is_featured, curated_state, clip_created_at, duplicate_of_id, cluster_size, eligibility_status",
      )
      .eq("clip_year", year)
      .eq("is_deleted", false)
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (error) {
      throw new Error(`Failed loading year ${year} clips: ${error.message}`);
    }
    if (!data || data.length === 0) break;
    rows.push(...(data as YearClipEvalRow[]));
    if (data.length < 1000) break;
  }
  return rows;
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      backfill: { type: "boolean", default: false },
      incremental: { type: "boolean", default: false },
      year: { type: "string", short: "y" },
      days: { type: "string" },
      "refresh-limit": { type: "string" },
      delay: { type: "string" },
      "max-pages": { type: "string" },
      "dry-run": { type: "boolean", short: "d", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  if (values.backfill && values.incremental) {
    console.error("[Error] Use either --backfill or --incremental, not both.");
    process.exit(1);
  }

  const mode: "backfill" | "incremental" = values.backfill
    ? "backfill"
    : "incremental";
  const now = new Date();
  const year = values.year ? parseInt(values.year, 10) : now.getUTCFullYear();
  const days = values.days ? parseInt(values.days, 10) : 14;
  const refreshLimit = values["refresh-limit"]
    ? parseInt(values["refresh-limit"], 10)
    : 5000;
  const delayMs = values.delay ? parseInt(values.delay, 10) : 120;
  const maxPages = values["max-pages"] ? parseInt(values["max-pages"], 10) : 12;
  const isDryRun = Boolean(values["dry-run"]);

  if (!Number.isInteger(year) || year < 2016 || year > 2100) {
    console.error("[Error] --year must be a valid 4-digit year.");
    process.exit(1);
  }
  if (isNaN(days) || days <= 0) {
    console.error("[Error] --days must be > 0.");
    process.exit(1);
  }
  if (isNaN(refreshLimit) || refreshLimit < 0) {
    console.error("[Error] --refresh-limit must be >= 0.");
    process.exit(1);
  }
  if (isNaN(delayMs) || delayMs < 0) {
    console.error("[Error] --delay must be >= 0.");
    process.exit(1);
  }
  if (isNaN(maxPages) || maxPages <= 0) {
    console.error("[Error] --max-pages must be > 0.");
    process.exit(1);
  }

  const {
    getHelixClips,
    getHelixClipsByIds,
    getHelixGamesByIds,
    getTwitchAppAccessToken,
  } = await import("../src/lib/twitch/helix.ts");
  const { loadTwitchCategoryNamesMap } =
    await import("../src/lib/twitch/categories.ts");
  const {
    CLIP_DELETION_MISS_THRESHOLD,
    buildClipUpsertPayload,
    computeClipEligibility,
    computeVodDuplicateAssignments,
    getMadridYearMonth,
    selectClipsForIngestion,
  } = await import("../src/lib/twitch/clips.ts");
  const { DEFAULT_TWITCH_BROADCASTER_ID } =
    await import("../src/lib/twitch/constants.ts");
  const { createSupabaseAdminClient } =
    await import("../src/lib/supabase-admin.ts");
  const { getStreamMadridEpoch, toMadridDateTimeString } =
    await import("../src/lib/time.ts");

  const broadcasterId =
    process.env.TWITCH_BROADCASTER_ID || DEFAULT_TWITCH_BROADCASTER_ID;

  const discoveryWindows =
    mode === "backfill"
      ? buildWeeklyWindowsForRange(
          Date.UTC(year, 0, 1, 0, 0, 0),
          Math.min(Date.UTC(year, 11, 31, 23, 59, 59), now.getTime()),
        )
      : buildWeeklyWindowsForRange(
          now.getTime() - days * 24 * 60 * 60 * 1000,
          now.getTime(),
        );

  if (discoveryWindows.length === 0) {
    console.error(
      `[Error] No valid discovery time window for mode=${mode}, year=${year}.`,
    );
    process.exit(1);
  }

  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("  Twitch Clips Sync");
  console.log(
    `  Mode          : ${mode.toUpperCase()}${isDryRun ? " (DRY-RUN)" : ""}`,
  );
  console.log(`  Broadcaster   : ${broadcasterId}`);
  if (mode === "backfill") {
    console.log(`  Year          : ${year}`);
  } else {
    console.log(`  Discovery     : last ${days} day(s)`);
    console.log(`  Refresh limit : up to ${refreshLimit} existing clip(s)`);
  }
  console.log(`  Windows       : ${discoveryWindows.length} x <=7d`);
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");

  const startTime = Date.now();
  const syncedAtIso = now.toISOString();
  const supabase = createSupabaseAdminClient();
  const token = await getTwitchAppAccessToken();

  // 1. Load DB lookup maps
  const [dbGames, dbStreams, existingClips, twitchCategoryNames] =
    await Promise.all([
      fetchAllGames(supabase),
      fetchAllStreams(supabase),
      fetchAllExistingClipsMeta(supabase),
      loadTwitchCategoryNamesMap(supabase),
    ]);

  const gameIdByTwitchId = new Map<string, number>();
  for (const g of dbGames) {
    if (g.twitch_game_id) {
      gameIdByTwitchId.set(g.twitch_game_id, g.id);
    }
  }

  const streamIdByVodId = new Map<string, number>();
  const streamWindows: Array<{
    id: number;
    startEpoch: number;
    endEpoch: number;
  }> = [];

  for (const s of dbStreams) {
    if (s.vod_id) {
      streamIdByVodId.set(s.vod_id, s.id);
    }
    const startEpoch = getStreamMadridEpoch(s.started_at);
    const rawEndEpoch = s.ended_at
      ? getStreamMadridEpoch(s.ended_at)
      : getStreamMadridEpoch(toMadridDateTimeString(now));
    if (startEpoch !== null && rawEndEpoch !== null) {
      streamWindows.push({
        id: s.id,
        startEpoch,
        // Allow 5m buffer for EventSub offline timestamp skew
        endEpoch: rawEndEpoch + 5 * 60 * 1000,
      });
    }
  }

  const existingByTwitchId = new Map<string, ExistingClipMeta>();
  for (const row of existingClips) {
    existingByTwitchId.set(row.twitch_clip_id, row);
  }

  const resolveGameId = (twitchGameId: string): number | null => {
    const trimmed = twitchGameId?.trim();
    if (!trimmed) return null;
    return gameIdByTwitchId.get(trimmed) ?? null;
  };

  const resolvedCategoryNames = new Map<string, string>(twitchCategoryNames);

  const ensureCategoryNamesResolved = async (clips: HelixClipItem[]) => {
    const missingIds = new Set<string>();
    for (const clip of clips) {
      const catId = clip.game_id?.trim();
      if (!catId || catId === "0") continue;
      if (resolveGameId(catId) !== null) continue;
      if (resolvedCategoryNames.has(catId)) continue;
      const existing = existingByTwitchId.get(clip.id);
      if (existing?.category_name) {
        resolvedCategoryNames.set(catId, existing.category_name);
        continue;
      }
      missingIds.add(catId);
    }

    if (missingIds.size === 0) return;

    try {
      const helixGames = await getHelixGamesByIds(Array.from(missingIds), {
        delayMs,
        token,
      });
      for (const g of helixGames) {
        if (g.id && g.name) {
          resolvedCategoryNames.set(g.id.trim(), g.name.trim());
        }
      }
    } catch (err) {
      console.warn(
        "[Twitch Clips] Failed resolving unlinked category names from Helix:",
        err instanceof Error ? err.message : err,
      );
    }
  };

  const resolveCategoryName = (
    twitchGameId: string,
    existing?: ExistingClipMeta | null,
  ): string | null => {
    const trimmed = twitchGameId?.trim();
    if (!trimmed || trimmed === "0") return null;
    if (resolveGameId(trimmed) !== null) return null;
    return (
      resolvedCategoryNames.get(trimmed) ?? existing?.category_name ?? null
    );
  };

  const resolveStreamId = (clip: HelixClipItem): number | null => {
    if (clip.video_id && streamIdByVodId.has(clip.video_id)) {
      return streamIdByVodId.get(clip.video_id) ?? null;
    }
    const clipMadridStr = toMadridDateTimeString(clip.created_at);
    const clipEpoch = getStreamMadridEpoch(clipMadridStr);
    if (clipEpoch === null) return null;
    const match = streamWindows.find(
      (sw) => clipEpoch >= sw.startEpoch && clipEpoch <= sw.endEpoch,
    );
    return match?.id ?? null;
  };

  console.log(
    `[DB] Loaded ${gameIdByTwitchId.size} games, ${dbStreams.length} streams, ${existingByTwitchId.size} existing clips.\n`,
  );

  // 2. Discovery phase
  console.log("[1/3 Discovery] Fetching clips from Twitch Helix...");
  const discoveredById = new Map<string, HelixClipItem>();
  for (const [idx, win] of discoveryWindows.entries()) {
    const res = await getHelixClips(broadcasterId, {
      startedAt: win.startedAt,
      endedAt: win.endedAt,
      first: 100,
      maxPages,
      delayMs,
      token,
    });
    for (const clip of res.clips) {
      const prev = discoveredById.get(clip.id);
      if (!prev || clip.view_count > prev.view_count) {
        discoveredById.set(clip.id, clip);
      }
    }
    console.log(
      `  Window ${idx + 1}/${discoveryWindows.length} (${win.label}): ${res.clips.length} clips (${res.pagesFetched}p)`,
    );
    if (idx < discoveryWindows.length - 1 && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  const discoveredList = Array.from(discoveredById.values());
  const ingestedByLevel1 = selectClipsForIngestion(discoveredList);
  const toUpsertMap = new Map<string, HelixClipItem>();
  for (const clip of ingestedByLevel1) {
    toUpsertMap.set(clip.id, clip);
  }
  // Also always update discovered clips that already exist in DB
  for (const clip of discoveredList) {
    if (existingByTwitchId.has(clip.id)) {
      toUpsertMap.set(clip.id, clip);
    }
  }

  const discoveryUpsertClips = Array.from(toUpsertMap.values());
  await ensureCategoryNamesResolved(discoveryUpsertClips);

  const discoveryPayloads = discoveryUpsertClips.map((clip) => {
    const existing = existingByTwitchId.get(clip.id) ?? null;
    return buildClipUpsertPayload(clip, {
      gameId: resolveGameId(clip.game_id),
      categoryName: resolveCategoryName(clip.game_id, existing),
      streamId: resolveStreamId(clip),
      existing,
      syncedAtIso,
    });
  });

  let upsertedDiscoveryCount = 0;
  if (!isDryRun && discoveryPayloads.length > 0) {
    for (const batch of chunkArray(discoveryPayloads, 200)) {
      const { error } = await supabase
        .from("clips")
        .upsert(batch, { onConflict: "twitch_clip_id" });
      if (error) {
        throw new Error(`Discovery upsert failed: ${error.message}`);
      }
      upsertedDiscoveryCount += batch.length;
    }
  } else {
    upsertedDiscoveryCount = discoveryPayloads.length;
  }

  console.log(
    `[1/3 Discovery] Discovered ${discoveredList.length} unique clips -> ${upsertedDiscoveryCount} kept/upserted${isDryRun ? " (dry-run)" : ""}.\n`,
  );

  // 3. ID-batch refresh phase (incremental mode only)
  let refreshedCount = 0;
  let missingIncrementedCount = 0;
  let newlyDeletedCount = 0;

  if (mode === "incremental" && refreshLimit > 0) {
    console.log("[2/3 Refresh] Refreshing existing clips by ID batches...");
    const candidates = existingClips
      .filter((c) => !c.is_deleted && !toUpsertMap.has(c.twitch_clip_id))
      .sort((a, b) => a.last_synced_at.localeCompare(b.last_synced_at))
      .slice(0, refreshLimit);

    if (candidates.length === 0) {
      console.log("  No additional clips needed ID-batch refresh.\n");
    } else {
      const candidateIds = candidates.map((c) => c.twitch_clip_id);
      const helixReturned = await getHelixClipsByIds(candidateIds, {
        delayMs,
        token,
      });
      const returnedById = new Map<string, HelixClipItem>();
      for (const clip of helixReturned) {
        returnedById.set(clip.id, clip);
      }

      const refreshPayloads = [];
      const missingRows: ExistingClipMeta[] = [];

      await ensureCategoryNamesResolved(helixReturned);

      for (const existingRow of candidates) {
        const fresh = returnedById.get(existingRow.twitch_clip_id);
        if (fresh) {
          refreshPayloads.push(
            buildClipUpsertPayload(fresh, {
              gameId: resolveGameId(fresh.game_id),
              categoryName: resolveCategoryName(fresh.game_id, existingRow),
              streamId: resolveStreamId(fresh),
              existing: existingRow,
              syncedAtIso,
            }),
          );
        } else {
          missingRows.push(existingRow);
        }
      }

      if (!isDryRun && refreshPayloads.length > 0) {
        for (const batch of chunkArray(refreshPayloads, 200)) {
          const { error } = await supabase
            .from("clips")
            .upsert(batch, { onConflict: "twitch_clip_id" });
          if (error) {
            throw new Error(`ID-batch refresh upsert failed: ${error.message}`);
          }
          refreshedCount += batch.length;
        }
      } else {
        refreshedCount = refreshPayloads.length;
      }

      if (!isDryRun && missingRows.length > 0) {
        await runWithConcurrency(missingRows, 10, async (row) => {
          const nextMissing = row.missing_sync_count + 1;
          const nextDeleted = nextMissing >= CLIP_DELETION_MISS_THRESHOLD;
          const { error } = await supabase
            .from("clips")
            .update({
              missing_sync_count: nextMissing,
              is_deleted: nextDeleted,
              last_synced_at: syncedAtIso,
            })
            .eq("id", row.id);
          if (error) {
            throw new Error(
              `Failed updating missing clip ${row.twitch_clip_id}: ${error.message}`,
            );
          }
          missingIncrementedCount++;
          if (nextDeleted) newlyDeletedCount++;
        });
      } else {
        missingIncrementedCount = missingRows.length;
        newlyDeletedCount = missingRows.filter(
          (r) => r.missing_sync_count + 1 >= CLIP_DELETION_MISS_THRESHOLD,
        ).length;
      }

      console.log(
        `[2/3 Refresh] Checked ${candidates.length} -> updated ${refreshedCount}, missing ${missingIncrementedCount} (marked deleted: ${newlyDeletedCount})${isDryRun ? " (dry-run)" : ""}.\n`,
      );
    }
  } else {
    console.log("[2/3 Refresh] Skipped in backfill mode.\n");
  }

  // 4. Re-evaluate VOD duplicates and Level 2 ranking eligibility
  console.log(
    "[3/3 Evaluate] Recomputing VOD duplicate clusters & ranking eligibility...",
  );

  const yearsToEvaluate = new Set<number>([year]);
  if (mode === "incremental") {
    for (const clip of discoveryUpsertClips) {
      yearsToEvaluate.add(getMadridYearMonth(clip.created_at).year);
    }
  }

  let totalEvaluated = 0;
  let totalUpdatedEval = 0;
  const statusTotals: Record<string, number> = {
    eligible: 0,
    pending: 0,
    duplicate: 0,
    rejected: 0,
  };

  for (const evalYear of Array.from(yearsToEvaluate).sort()) {
    const yearRows = await fetchActiveClipsForYear(supabase, evalYear);
    if (yearRows.length === 0) {
      console.log(`  Year ${evalYear}: 0 active rows in DB.`);
      continue;
    }

    const dupAssignments = computeVodDuplicateAssignments(yearRows);
    const eligibilityInput = yearRows.map((row) => ({
      id: row.id,
      clip_created_at: row.clip_created_at,
      view_count: row.view_count,
      is_featured: row.is_featured,
      duplicate_of_id: dupAssignments.get(row.id)?.duplicate_of_id ?? null,
    }));
    const eligibilityMap = computeClipEligibility(
      eligibilityInput,
      now.getTime(),
    );

    const changedRows: Array<{
      id: number;
      duplicate_of_id: number | null;
      cluster_size: number;
      eligibility_status: string;
    }> = [];

    for (const row of yearRows) {
      const dup = dupAssignments.get(row.id) ?? {
        duplicate_of_id: null,
        cluster_size: 1,
      };
      const nextStatus = eligibilityMap.get(row.id) ?? "rejected";
      statusTotals[nextStatus] = (statusTotals[nextStatus] ?? 0) + 1;
      totalEvaluated++;

      if (
        row.duplicate_of_id !== dup.duplicate_of_id ||
        row.cluster_size !== dup.cluster_size ||
        row.eligibility_status !== nextStatus
      ) {
        changedRows.push({
          id: row.id,
          duplicate_of_id: dup.duplicate_of_id,
          cluster_size: dup.cluster_size,
          eligibility_status: nextStatus,
        });
      }
    }

    if (!isDryRun && changedRows.length > 0) {
      await runWithConcurrency(changedRows, 15, async (item) => {
        const { error } = await supabase
          .from("clips")
          .update({
            duplicate_of_id: item.duplicate_of_id,
            cluster_size: item.cluster_size,
            eligibility_status: item.eligibility_status,
          })
          .eq("id", item.id);
        if (error) {
          throw new Error(
            `Failed updating clip evaluation for id=${item.id}: ${error.message}`,
          );
        }
      });
    }

    totalUpdatedEval += changedRows.length;
    console.log(
      `  Year ${evalYear}: ${yearRows.length} active clips evaluated (${changedRows.length} updated${isDryRun ? " simulated" : ""})`,
    );
  }

  const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);

  console.log("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("  Sync Summary");
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log(`  Mode               : ${mode}${isDryRun ? " (DRY-RUN)" : ""}`);
  console.log(`  Discovery fetched  : ${discoveredList.length}`);
  console.log(`  Discovery upserted : ${upsertedDiscoveryCount}`);
  console.log(`  ID-batch refreshed : ${refreshedCount}`);
  console.log(
    `  Missing / deleted  : ${missingIncrementedCount} / ${newlyDeletedCount}`,
  );
  console.log(
    `  Evaluated active   : ${totalEvaluated} (changed: ${totalUpdatedEval})`,
  );
  console.log(
    `  Eligibility split  : eligible=${statusTotals.eligible} | pending=${statusTotals.pending} | duplicate=${statusTotals.duplicate} | rejected=${statusTotals.rejected}`,
  );
  console.log(`  Duration           : ${durationSec}s`);
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");
}

main().catch((err) => {
  console.error("\n[Fatal Error]", err instanceof Error ? err.message : err);
  process.exit(1);
});

/**
 * CLI utility to synchronize Twitch VOD availability (`public.streams.vod_available`)
 * and backfill missing recent `vod_id`s from Twitch Helix.
 *
 * Preserves `vod_id` on expired/deleted VODs for clip-to-stream matching and history,
 * toggling only `vod_available` (`false` when removed/expired, `true` if restored).
 *
 * Usage:
 *   node scripts/sync-vods.ts --dry-run
 *   node scripts/sync-vods.ts
 *   node scripts/sync-vods.ts --recheck-all
 */

import { parseArgs } from "node:util";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "../src/lib/supabase-admin.ts";
import {
  getHelixArchiveVideos,
  getHelixVideosByIds,
} from "../src/lib/twitch/helix.ts";
import {
  collectVodIdsToVerify,
  getConfiguredBroadcasterId,
  planVodAvailabilitySync,
  type StreamVodSyncRow,
} from "../src/lib/twitch/vods.ts";

for (const envFile of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(envFile);
  } catch {
    // file absent or already loaded — ignore
  }
}

function printHelp() {
  console.log(`
Twitch VOD Availability Sync Script

Verifies archived Twitch VODs against Helix and reconciles public.streams.vod_available
without clearing vod_id. Also backfills missing vod_id values from recent archive videos.

Usage:
  node scripts/sync-vods.ts [options]

Options:
  -d, --dry-run       Simulate without writing to Supabase
      --recheck-all   Re-verify all vod_available=false streams (not only <= 65 days)
      --delay <ms>    Delay in ms between Helix video-ID batches (default: 100)
  -h, --help          Show this help message
`);
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function fetchAllStreams(
  supabase: SupabaseClient,
): Promise<StreamVodSyncRow[]> {
  const rows: StreamVodSyncRow[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("streams")
      .select("id, started_at, ended_at, twitch_id, vod_id, vod_available")
      .order("id", { ascending: true })
      .range(offset, offset + 999);

    if (error) {
      throw new Error(`Failed loading streams: ${error.message}`);
    }
    if (!data || data.length === 0) break;

    for (const raw of data) {
      rows.push({
        id: Number(raw.id),
        started_at: raw.started_at ? String(raw.started_at) : null,
        ended_at: raw.ended_at ? String(raw.ended_at) : null,
        twitch_id: raw.twitch_id ? String(raw.twitch_id) : null,
        vod_id: raw.vod_id ? String(raw.vod_id) : null,
        vod_available: raw.vod_available !== false,
      });
    }

    if (data.length < 1000) break;
  }

  return rows;
}

async function main() {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", short: "d", default: false },
      "recheck-all": { type: "boolean", default: false },
      delay: { type: "string", default: "100" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
  });

  if (values.help) {
    printHelp();
    return;
  }

  const dryRun = Boolean(values["dry-run"]);
  const recheckAllUnavailable = Boolean(values["recheck-all"]);
  const delayMs = Number(values.delay);
  if (!Number.isFinite(delayMs) || delayMs < 0) {
    throw new Error(`Invalid --delay value: ${values.delay}`);
  }

  const supabase = createSupabaseAdminClient();
  const broadcasterId = getConfiguredBroadcasterId();

  console.log(
    `[sync-vods] Starting (broadcasterId=${broadcasterId}, dryRun=${dryRun}, recheckAll=${recheckAllUnavailable})...`,
  );

  const [streams, archiveVideos] = await Promise.all([
    fetchAllStreams(supabase),
    getHelixArchiveVideos(broadcasterId, { first: 100, maxPages: 3 }),
  ]);

  const activeArchiveIds = new Set(archiveVideos.map((v) => v.id));
  const idsToVerify = collectVodIdsToVerify(streams, activeArchiveIds, {
    recheckAllUnavailable,
  });

  const verifiedVideos =
    idsToVerify.length > 0
      ? await getHelixVideosByIds(idsToVerify, { delayMs })
      : [];

  const confirmedExistingVodIds = new Set<string>(activeArchiveIds);
  for (const video of verifiedVideos) {
    if (video.id) {
      confirmedExistingVodIds.add(video.id);
    }
  }

  const plan = planVodAvailabilitySync(
    streams,
    archiveVideos,
    confirmedExistingVodIds,
  );

  console.log(
    `[sync-vods] Streams loaded=${streams.length}, archiveVODs=${archiveVideos.length}, verifiedById=${idsToVerify.length} (found=${verifiedVideos.length})`,
  );
  console.log(
    `[sync-vods] Plan: markUnavailable=${plan.toMarkUnavailable.length} [${plan.toMarkUnavailable.join(", ")}], markAvailable=${plan.toMarkAvailable.length} [${plan.toMarkAvailable.join(", ")}], backfillVodId=${plan.toBackfill.length} [${plan.toBackfill.map((b) => `${b.id}->${b.vodId}`).join(", ")}]`,
  );

  if (dryRun) {
    console.log("[sync-vods] Dry run complete — no database changes written.");
    return;
  }

  for (const chunk of chunkArray(plan.toMarkUnavailable, 100)) {
    const { error } = await supabase
      .from("streams")
      .update({ vod_available: false })
      .in("id", chunk);
    if (error) {
      throw new Error(`Failed marking VODs unavailable: ${error.message}`);
    }
  }

  for (const chunk of chunkArray(plan.toMarkAvailable, 100)) {
    const { error } = await supabase
      .from("streams")
      .update({ vod_available: true })
      .in("id", chunk);
    if (error) {
      throw new Error(`Failed marking VODs available: ${error.message}`);
    }
  }

  for (const item of plan.toBackfill) {
    const { error } = await supabase
      .from("streams")
      .update({ vod_id: item.vodId, vod_available: true })
      .eq("id", item.id)
      .is("vod_id", null);
    if (error) {
      throw new Error(
        `Failed backfilling vod_id=${item.vodId} for stream id=${item.id}: ${error.message}`,
      );
    }
  }

  console.log("[sync-vods] Sync completed successfully.");
}

main().catch((err) => {
  console.error("[sync-vods] Fatal error:", err);
  process.exitCode = 1;
});

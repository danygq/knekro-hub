/**
 * Read-only diagnostic CLI script for Twitch Helix Clips on Knekro's channel.
 *
 * Scans the target year in contiguous 7-day windows, compares general vs.
 * `is_featured=true` pulls, computes `view_count` percentiles, simulates
 * threshold/Top-K filters, analyzes ±45s VOD duplicate clusters, and measures
 * cross-link match rates against existing Supabase `games` and `streams` rows.
 *
 * Usage:
 *   node scripts/inspect-clips.ts [options]
 *   node scripts/inspect-clips.ts --year 2026 --delay 120 --max-pages 12
 *   node scripts/inspect-clips.ts --help
 */

import { parseArgs } from "node:util";
import type { HelixClipItem } from "../src/lib/twitch/helix.ts";

// Load .env and .env.local if present before importing app modules
for (const envFile of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(envFile);
  } catch {
    // file absent or already loaded — ignore
  }
}

interface WeeklyWindow {
  index: number;
  startedAt: string;
  endedAt: string;
  label: string;
}

interface DuplicateCluster {
  videoId: string;
  representative: HelixClipItem;
  members: HelixClipItem[];
}

function printHelp() {
  console.log(`
Twitch Clips Diagnostic Script (Read-Only)

Scans a full year of clips from Twitch Helix in 7-day windows and reports
volume, featured coverage, view_count percentiles, filter simulations,
VOD duplicate clusters, and Supabase games/streams match rates.

Usage:
  node scripts/inspect-clips.ts [options]

Options:
  -y, --year <YYYY>       Target UTC year to scan (default: current year)
      --delay <ms>        Delay in ms between API requests (default: 120)
      --max-pages <N>     Max pages per 7-day window (default: 12)
  -h, --help              Show this help message
`);
}

function buildWeeklyWindows(year: number, now: Date): WeeklyWindow[] {
  const yearStartMs = Date.UTC(year, 0, 1, 0, 0, 0);
  const yearEndMs = Math.min(Date.UTC(year, 11, 31, 23, 59, 59), now.getTime());

  if (yearEndMs <= yearStartMs) {
    return [];
  }

  const weekMs = 7 * 24 * 60 * 60 * 1000;
  const windows: WeeklyWindow[] = [];
  let cursorMs = yearStartMs;
  let index = 1;

  while (cursorMs < yearEndMs) {
    const nextMs = Math.min(cursorMs + weekMs, yearEndMs);
    const startedAt = new Date(cursorMs).toISOString();
    const endedAt = new Date(nextMs).toISOString();
    windows.push({
      index,
      startedAt,
      endedAt,
      label: `${startedAt.slice(0, 10)}..${endedAt.slice(0, 10)}`,
    });
    cursorMs = nextMs;
    index++;
  }

  return windows;
}

function buildMonthlyWindows(year: number, now: Date): WeeklyWindow[] {
  const nowMs = now.getTime();
  const windows: WeeklyWindow[] = [];

  for (let month = 0; month < 12; month++) {
    const startMs = Date.UTC(year, month, 1, 0, 0, 0);
    if (startMs >= nowMs) break;
    const endMs = Math.min(Date.UTC(year, month + 1, 1, 0, 0, 0) - 1000, nowMs);
    const startedAt = new Date(startMs).toISOString();
    const endedAt = new Date(endMs).toISOString();
    windows.push({
      index: month + 1,
      startedAt,
      endedAt,
      label: `${year}-${String(month + 1).padStart(2, "0")}`,
    });
  }

  return windows;
}

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = (p / 100) * (sortedAsc.length - 1);
  const lower = Math.floor(idx);
  const upper = Math.ceil(idx);
  if (lower === upper) return sortedAsc[lower];
  const weight = idx - lower;
  return Math.round(
    sortedAsc[lower] * (1 - weight) + sortedAsc[upper] * weight,
  );
}

function summarizeViews(clips: HelixClipItem[]) {
  if (clips.length === 0) {
    return {
      count: 0,
      min: 0,
      p25: 0,
      p50: 0,
      p75: 0,
      p90: 0,
      p95: 0,
      p99: 0,
      max: 0,
    };
  }
  const sorted = clips.map((c) => c.view_count).sort((a, b) => a - b);
  return {
    count: sorted.length,
    min: sorted[0],
    p25: percentile(sorted, 25),
    p50: percentile(sorted, 50),
    p75: percentile(sorted, 75),
    p90: percentile(sorted, 90),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1],
  };
}

function formatStatsLine(label: string, clips: HelixClipItem[]): string {
  const s = summarizeViews(clips);
  return `  ${label.padEnd(20)} n=${String(s.count).padStart(5)} | min=${s.min} | P25=${s.p25} | P50=${s.p50} | P75=${s.p75} | P90=${s.p90} | P95=${s.p95} | P99=${s.p99} | max=${s.max}`;
}

function clusterVodDuplicates(
  clips: HelixClipItem[],
  toleranceSeconds = 45,
): {
  clusters: DuplicateCluster[];
  collapsedCount: number;
} {
  const byVideo = new Map<string, HelixClipItem[]>();
  for (const clip of clips) {
    if (
      !clip.video_id ||
      clip.vod_offset === null ||
      clip.vod_offset === undefined
    ) {
      continue;
    }
    const list = byVideo.get(clip.video_id) ?? [];
    list.push(clip);
    byVideo.set(clip.video_id, list);
  }

  const clusters: DuplicateCluster[] = [];
  let collapsedCount = 0;

  for (const [videoId, videoClips] of byVideo.entries()) {
    // Prioritize featured clips first, then highest view_count, then earlier creation
    const ranked = [...videoClips].sort((a, b) => {
      if (a.is_featured !== b.is_featured) return a.is_featured ? -1 : 1;
      if (b.view_count !== a.view_count) return b.view_count - a.view_count;
      return a.created_at.localeCompare(b.created_at);
    });

    const assigned = new Set<string>();
    for (const rep of ranked) {
      if (assigned.has(rep.id)) continue;
      assigned.add(rep.id);
      const members = [rep];

      for (const candidate of ranked) {
        if (assigned.has(candidate.id)) continue;
        if (
          rep.vod_offset !== null &&
          candidate.vod_offset !== null &&
          Math.abs(candidate.vod_offset - rep.vod_offset) <= toleranceSeconds
        ) {
          assigned.add(candidate.id);
          members.push(candidate);
        }
      }

      if (members.length > 1) {
        clusters.push({
          videoId,
          representative: rep,
          members,
        });
        collapsedCount += members.length - 1;
      }
    }
  }

  clusters.sort((a, b) => b.members.length - a.members.length);
  return { clusters, collapsedCount };
}

function getIsoWeekKey(isoTimestamp: string): string {
  const d = new Date(isoTimestamp);
  const utc = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(
    ((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7,
  );
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      year: { type: "string", short: "y" },
      delay: { type: "string" },
      "max-pages": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  const now = new Date();
  const year = values.year ? parseInt(values.year, 10) : now.getUTCFullYear();
  const delayMs = values.delay ? parseInt(values.delay, 10) : 120;
  const maxPages = values["max-pages"] ? parseInt(values["max-pages"], 10) : 12;

  if (!Number.isInteger(year) || year < 2016 || year > 2100) {
    console.error("[Error] --year must be a valid 4-digit year.");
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

  const { getHelixClips, getTwitchAppAccessToken } =
    await import("../src/lib/twitch/helix.ts");
  const { DEFAULT_TWITCH_BROADCASTER_ID } =
    await import("../src/lib/twitch/constants.ts");
  const { createSupabaseAdminClient } =
    await import("../src/lib/supabase-admin.ts");
  const { getStreamMadridEpoch, toMadridDateTimeString } =
    await import("../src/lib/time.ts");

  const broadcasterId =
    process.env.TWITCH_BROADCASTER_ID || DEFAULT_TWITCH_BROADCASTER_ID;

  const weeklyWindows = buildWeeklyWindows(year, now);
  if (weeklyWindows.length === 0) {
    console.error(
      `[Error] Target year ${year} is entirely in the future relative to ${now.toISOString()}.`,
    );
    process.exit(1);
  }

  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("  Twitch Helix Clips Diagnostic (Read-Only)");
  console.log(`  Broadcaster : ${broadcasterId}`);
  console.log(`  Year        : ${year}`);
  console.log(
    `  Range       : ${weeklyWindows[0].startedAt} .. ${weeklyWindows[weeklyWindows.length - 1].endedAt}`,
  );
  console.log(`  Windows     : ${weeklyWindows.length} weekly window(s)`);
  console.log(`  Max pages   : ${maxPages}/window, delay=${delayMs}ms`);
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");

  const token = await getTwitchAppAccessToken();

  // 1. Scan weekly windows (general clips)
  const clipsById = new Map<string, HelixClipItem>();
  const weeklyCounts: Array<{
    label: string;
    count: number;
    pages: number;
    hitPageLimit: boolean;
  }> = [];

  for (const win of weeklyWindows) {
    const res = await getHelixClips(broadcasterId, {
      startedAt: win.startedAt,
      endedAt: win.endedAt,
      first: 100,
      maxPages,
      delayMs,
      token,
    });

    weeklyCounts.push({
      label: win.label,
      count: res.clips.length,
      pages: res.pagesFetched,
      hitPageLimit: res.hitPageLimit,
    });

    for (const clip of res.clips) {
      const existing = clipsById.get(clip.id);
      if (!existing || clip.view_count > existing.view_count) {
        clipsById.set(clip.id, clip);
      }
    }

    process.stdout.write(
      `  [Week ${String(win.index).padStart(2, "0")}/${weeklyWindows.length}] ${win.label} -> ${String(res.clips.length).padStart(4)} clips (${res.pagesFetched}p)${res.hitPageLimit ? " [HIT PAGE LIMIT]" : ""}\n`,
    );

    if (delayMs > 0) await sleep(delayMs);
  }

  // 2. Scan monthly windows specifically with is_featured=true to verify coverage
  console.log("\n[Featured Check] Querying is_featured=true by month...");
  const monthlyWindows = buildMonthlyWindows(year, now);
  const featuredFromFilteredQuery = new Map<string, HelixClipItem>();
  const missedByGeneralPull: HelixClipItem[] = [];

  for (const mWin of monthlyWindows) {
    const res = await getHelixClips(broadcasterId, {
      startedAt: mWin.startedAt,
      endedAt: mWin.endedAt,
      isFeatured: true,
      first: 100,
      maxPages,
      delayMs,
      token,
    });

    for (const clip of res.clips) {
      featuredFromFilteredQuery.set(clip.id, clip);
      if (!clipsById.has(clip.id)) {
        missedByGeneralPull.push(clip);
        clipsById.set(clip.id, clip);
      }
    }

    if (delayMs > 0) await sleep(delayMs);
  }

  const allClips = Array.from(clipsById.values());

  // 3. Read-only Supabase lookup for cross-link match rates
  const supabase = createSupabaseAdminClient();
  const dbGames: Array<{
    id: number;
    twitch_game_id: string;
    name: string | null;
  }> = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("games")
      .select("id, twitch_game_id, name")
      .not("twitch_game_id", "is", null)
      .range(offset, offset + 999);
    if (error) {
      console.error("[Warning] Failed querying Supabase games:", error.message);
      break;
    }
    if (!data || data.length === 0) break;
    dbGames.push(...(data as typeof dbGames));
    if (data.length < 1000) break;
  }

  const dbStreams: Array<{
    id: number;
    vod_id: string | null;
    started_at: string | null;
    ended_at: string | null;
  }> = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("streams")
      .select("id, vod_id, started_at, ended_at")
      .gte("started_at", `${year - 1}-12-31 00:00:00`)
      .range(offset, offset + 999);
    if (error) {
      console.error(
        "[Warning] Failed querying Supabase streams:",
        error.message,
      );
      break;
    }
    if (!data || data.length === 0) break;
    dbStreams.push(...(data as typeof dbStreams));
    if (data.length < 1000) break;
  }

  // ── Compute Diagnostic Metrics ─────────────────────────────────────────────
  const nowMs = now.getTime();
  const dayMs = 24 * 60 * 60 * 1000;
  const matureClips = allClips.filter(
    (c) => nowMs - Date.parse(c.created_at) > 14 * dayMs,
  );
  const recent14dClips = allClips.filter(
    (c) => nowMs - Date.parse(c.created_at) <= 14 * dayMs,
  );
  const recent7dClips = allClips.filter(
    (c) => nowMs - Date.parse(c.created_at) <= 7 * dayMs,
  );
  const last60dClips = allClips.filter(
    (c) => nowMs - Date.parse(c.created_at) <= 60 * dayMs,
  );

  // Monthly breakdown
  const monthlyCounts = new Map<string, number>();
  for (const clip of allClips) {
    const ym = clip.created_at.slice(0, 7);
    monthlyCounts.set(ym, (monthlyCounts.get(ym) ?? 0) + 1);
  }

  // Max week & high-volume weeks
  const maxWeek = weeklyCounts.reduce(
    (best, w) => (w.count > best.count ? w : best),
    weeklyCounts[0],
  );
  const highVolumeWeeks = weeklyCounts.filter(
    (w) => w.count >= 900 || w.hitPageLimit,
  );

  // Featured metrics
  const featuredClips = allClips.filter((c) => c.is_featured);

  // Threshold simulations (with is_featured always included)
  const thresholds = [10, 20, 30, 50, 75, 100, 150, 200, 300, 500, 1000];
  const thresholdResults = thresholds.map((t) => ({
    threshold: t,
    total: allClips.filter((c) => c.is_featured || c.view_count >= t).length,
    rawOnly: allClips.filter((c) => c.view_count >= t).length,
  }));

  // Top-K per ISO week + floor simulations
  const clipsByIsoWeek = new Map<string, HelixClipItem[]>();
  for (const clip of allClips) {
    const wk = getIsoWeekKey(clip.created_at);
    const list = clipsByIsoWeek.get(wk) ?? [];
    list.push(clip);
    clipsByIsoWeek.set(wk, list);
  }
  for (const list of clipsByIsoWeek.values()) {
    list.sort((a, b) => b.view_count - a.view_count);
  }

  const kValues = [5, 10, 15, 20];
  const floorValues = [20, 50, 100];

  // VOD & duplicate clustering
  const withVodAll = allClips.filter(
    (c) =>
      Boolean(c.video_id) &&
      c.vod_offset !== null &&
      c.vod_offset !== undefined,
  );
  const withVod60d = last60dClips.filter(
    (c) =>
      Boolean(c.video_id) &&
      c.vod_offset !== null &&
      c.vod_offset !== undefined,
  );
  const { clusters, collapsedCount } = clusterVodDuplicates(allClips, 45);

  // Cross-links
  const gamesByTwitchId = new Map<
    string,
    { id: number; name: string | null }
  >();
  for (const g of dbGames) {
    gamesByTwitchId.set(g.twitch_game_id, { id: g.id, name: g.name });
  }

  const clipsWithGameId = allClips.filter((c) => Boolean(c.game_id));
  const matchedGamesCount = clipsWithGameId.filter((c) =>
    gamesByTwitchId.has(c.game_id),
  ).length;
  const unmatchedGameCounts = new Map<string, number>();
  for (const c of clipsWithGameId) {
    if (!gamesByTwitchId.has(c.game_id)) {
      unmatchedGameCounts.set(
        c.game_id,
        (unmatchedGameCounts.get(c.game_id) ?? 0) + 1,
      );
    }
  }
  const topUnmatchedGames = Array.from(unmatchedGameCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  const streamsByVodId = new Map<string, number>();
  const streamWindows = dbStreams
    .map((s) => ({
      id: s.id,
      startEpoch: getStreamMadridEpoch(s.started_at),
      endEpoch: s.ended_at
        ? getStreamMadridEpoch(s.ended_at)
        : getStreamMadridEpoch(toMadridDateTimeString(now)),
    }))
    .filter((s) => s.startEpoch !== null && s.endEpoch !== null) as Array<{
    id: number;
    startEpoch: number;
    endEpoch: number;
  }>;

  for (const s of dbStreams) {
    if (s.vod_id) streamsByVodId.set(s.vod_id, s.id);
  }

  let matchedByVodId = 0;
  let matchedByTimestampFallback = 0;
  let unmatchedStreams = 0;

  for (const c of allClips) {
    if (c.video_id && streamsByVodId.has(c.video_id)) {
      matchedByVodId++;
      continue;
    }

    const clipMadridStr = toMadridDateTimeString(c.created_at);
    const clipEpoch = getStreamMadridEpoch(clipMadridStr);
    const tsMatch =
      clipEpoch !== null &&
      streamWindows.some(
        (sw) => clipEpoch >= sw.startEpoch && clipEpoch <= sw.endEpoch,
      );

    if (tsMatch) {
      matchedByTimestampFallback++;
    } else {
      unmatchedStreams++;
    }
  }

  // ── Print Report ───────────────────────────────────────────────────────────
  const pct = (part: number, total: number) =>
    total > 0 ? `${((part / total) * 100).toFixed(1)}%` : "0.0%";

  console.log("\n════════════════════════════════════════════════════════════");
  console.log("  1. VOLUME & API HEALTH");
  console.log("════════════════════════════════════════════════════════════");
  console.log(`  Total unique clips (${year}) : ${allClips.length}`);
  console.log(
    `  Peak weekly window         : ${maxWeek.label} (${maxWeek.count} clips, ${maxWeek.pages} pages)`,
  );
  console.log(
    `  Weeks >= 900 / page limit  : ${highVolumeWeeks.length}${highVolumeWeeks.length > 0 ? ` (${highVolumeWeeks.map((w) => `${w.label}:${w.count}`).join(", ")})` : ""}`,
  );
  console.log("  Monthly breakdown:");
  for (const [ym, count] of Array.from(monthlyCounts.entries()).sort()) {
    console.log(`    ${ym}: ${count}`);
  }

  console.log("\n════════════════════════════════════════════════════════════");
  console.log("  2. FEATURED COVERAGE");
  console.log("════════════════════════════════════════════════════════════");
  console.log(
    `  is_featured = true         : ${featuredClips.length} / ${allClips.length} (${pct(featuredClips.length, allClips.length)})`,
  );
  console.log(
    `  is_featured=true API query : ${featuredFromFilteredQuery.size} clips (${missedByGeneralPull.length} missed by weekly pull)`,
  );

  console.log("\n════════════════════════════════════════════════════════════");
  console.log("  3. VIEW_COUNT PERCENTILES");
  console.log("════════════════════════════════════════════════════════════");
  console.log(formatStatsLine("All year", allClips));
  console.log(formatStatsLine("Mature (>14d)", matureClips));
  console.log(formatStatsLine("Recent (<=14d)", recent14dClips));
  console.log(formatStatsLine("Recent (<=7d)", recent7dClips));

  console.log("\n════════════════════════════════════════════════════════════");
  console.log("  4. THRESHOLD & TOP-K SIMULATIONS");
  console.log("════════════════════════════════════════════════════════════");
  console.log("  Absolute view_count floor (with is_featured always kept):");
  for (const row of thresholdResults) {
    console.log(
      `    >= ${String(row.threshold).padStart(4)} views : ${String(row.total).padStart(5)} clips (raw >= T: ${row.rawOnly})`,
    );
  }
  console.log("  Top-K per ISO week + floor (with is_featured always kept):");
  for (const floor of floorValues) {
    const parts = kValues.map((k) => {
      const selected = new Set<string>();
      for (const clip of featuredClips) selected.add(clip.id);
      for (const weekList of clipsByIsoWeek.values()) {
        const eligibleWeek = weekList.filter((c) => c.view_count >= floor);
        for (const c of eligibleWeek.slice(0, k)) {
          selected.add(c.id);
        }
      }
      return `Top-${k}: ${selected.size}`;
    });
    console.log(
      `    floor >= ${String(floor).padStart(3)} -> ${parts.join(" | ")}`,
    );
  }

  console.log("\n════════════════════════════════════════════════════════════");
  console.log("  5. VOD METADATA & DUPLICATE CLUSTERS (±45s)");
  console.log("════════════════════════════════════════════════════════════");
  console.log(
    `  Has video_id + vod_offset (all year) : ${withVodAll.length} / ${allClips.length} (${pct(withVodAll.length, allClips.length)})`,
  );
  console.log(
    `  Has video_id + vod_offset (last 60d) : ${withVod60d.length} / ${last60dClips.length} (${pct(withVod60d.length, last60dClips.length)})`,
  );
  console.log(`  Duplicate clusters detected          : ${clusters.length}`);
  console.log(
    `  Clips collapsed as duplicates        : ${collapsedCount} (unique moments from VOD-linked clips: ${withVodAll.length - collapsedCount})`,
  );
  if (clusters.length > 0) {
    console.log("  Top 5 largest clusters:");
    for (const cl of clusters.slice(0, 5)) {
      console.log(
        `    [x${cl.members.length}] video=${cl.videoId} offset=${cl.representative.vod_offset}s views=${cl.representative.view_count} "${cl.representative.title}"`,
      );
    }
  }

  console.log("\n════════════════════════════════════════════════════════════");
  console.log("  6. SUPABASE CROSS-LINK MATCH RATES");
  console.log("════════════════════════════════════════════════════════════");
  console.log(`  Games DB rows (w/ twitch_game_id)    : ${dbGames.length}`);
  console.log(
    `  Clips w/ game_id matched in games    : ${matchedGamesCount} / ${clipsWithGameId.length} (${pct(matchedGamesCount, clipsWithGameId.length)})`,
  );
  if (topUnmatchedGames.length > 0) {
    console.log(
      `  Top unmatched twitch game_ids        : ${topUnmatchedGames.map(([id, cnt]) => `${id} (${cnt})`).join(", ")}`,
    );
  }
  console.log(`  Streams DB rows scanned              : ${dbStreams.length}`);
  console.log(
    `  Stream match via vod_id              : ${matchedByVodId} / ${allClips.length} (${pct(matchedByVodId, allClips.length)})`,
  );
  console.log(
    `  Stream match via timestamp fallback  : ${matchedByTimestampFallback} / ${allClips.length} (${pct(matchedByTimestampFallback, allClips.length)})`,
  );
  console.log(
    `  Total stream-linked clips            : ${matchedByVodId + matchedByTimestampFallback} / ${allClips.length} (${pct(matchedByVodId + matchedByTimestampFallback, allClips.length)}) | unmatched: ${unmatchedStreams}`,
  );

  console.log("\n════════════════════════════════════════════════════════════");
  console.log("  7. SAMPLES");
  console.log("════════════════════════════════════════════════════════════");
  const topYear = [...allClips]
    .sort((a, b) => b.view_count - a.view_count)
    .slice(0, 10);
  console.log("  Top 10 clips of the year:");
  for (const [i, c] of topYear.entries()) {
    console.log(
      `    ${String(i + 1).padStart(2)}. [${c.view_count} views${c.is_featured ? ", FEATURED" : ""}] ${c.created_at.slice(0, 10)} (${c.duration.toFixed(0)}s) by ${c.creator_name}: "${c.title}"`,
    );
  }

  const topRecent = [...recent14dClips]
    .sort((a, b) => b.view_count - a.view_count)
    .slice(0, 10);
  console.log("\n  Top 10 clips from the last 14 days:");
  if (topRecent.length === 0) {
    console.log("    (none in last 14 days)");
  } else {
    for (const [i, c] of topRecent.entries()) {
      console.log(
        `    ${String(i + 1).padStart(2)}. [${c.view_count} views${c.is_featured ? ", FEATURED" : ""}] ${c.created_at.slice(0, 10)} (${c.duration.toFixed(0)}s) by ${c.creator_name}: "${c.title}"`,
      );
    }
  }
  console.log("════════════════════════════════════════════════════════════\n");
}

main().catch((err) => {
  console.error("\n[Fatal Error]", err instanceof Error ? err.message : err);
  process.exit(1);
});

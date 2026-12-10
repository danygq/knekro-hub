import type { APIRoute } from "astro";
import { CURRENT_RANKING_YEAR } from "@/lib/ranking/categories-config";
import { renderRankingClipPodiumHtml } from "@/lib/ranking/podium-render";
import {
  loadPodiumClipsByIds,
  type LocalClipPodiumPlacement,
} from "@/lib/rankingClips";

const VALID_RANKS = new Set([1, 2, 3]);

function parsePreviewItems(raw: unknown): LocalClipPodiumPlacement[] | null {
  if (!Array.isArray(raw) || raw.length > 3) return null;

  const seenRanks = new Set<number>();
  const seenClips = new Set<number>();
  const validItems: LocalClipPodiumPlacement[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return null;
    const rank = Number((entry as { rank?: unknown }).rank);
    const clipId = Number((entry as { clipId?: unknown }).clipId);

    if (
      !VALID_RANKS.has(rank) ||
      !Number.isInteger(clipId) ||
      clipId <= 0 ||
      seenRanks.has(rank) ||
      seenClips.has(clipId)
    ) {
      return null;
    }

    seenRanks.add(rank);
    seenClips.add(clipId);
    validItems.push({ rank: rank as 1 | 2 | 3, clipId });
  }

  return validItems;
}

/**
 * Stateless read-only endpoint that server-renders `RankingClipPodium` HTML
 * from guest `localStorage` placements using public `clips` metadata.
 */
export const POST: APIRoute = async ({ request, locals, cache }) => {
  cache.set(false);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response(
      JSON.stringify({ error: "Cuerpo de solicitud inválido" }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  if (!body || typeof body !== "object") {
    return new Response(
      JSON.stringify({ error: "Cuerpo de solicitud inválido" }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  const categoryId = Number((body as { categoryId?: unknown }).categoryId);
  const year = Number(
    (body as { year?: unknown }).year ?? CURRENT_RANKING_YEAR,
  );
  const items = parsePreviewItems((body as { items?: unknown }).items ?? []);

  if (
    !Number.isInteger(categoryId) ||
    categoryId <= 0 ||
    !Number.isInteger(year) ||
    year < 2000 ||
    !items
  ) {
    return new Response(
      JSON.stringify({ error: "Parámetros de podio inválidos" }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  const podiumItems = await loadPodiumClipsByIds(
    locals.supabase,
    categoryId,
    year,
    items,
  );

  const html = await renderRankingClipPodiumHtml({
    categoryId,
    year,
    podiumItems,
  });

  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
};

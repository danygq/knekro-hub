import type { APIRoute } from "astro";
import { loadPodiumGamesByIds, type LocalPodiumPlacement } from "@/lib/ranking";
import { CURRENT_RANKING_YEAR } from "@/lib/ranking/categories-config";
import { renderRankingPodiumHtml } from "@/lib/ranking/podium-render";

const VALID_RANKS = new Set([1, 2, 3]);

function parsePreviewItems(raw: unknown): LocalPodiumPlacement[] | null {
  if (!Array.isArray(raw) || raw.length > 3) return null;

  const seenRanks = new Set<number>();
  const seenGames = new Set<number>();
  const validItems: LocalPodiumPlacement[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return null;
    const rank = Number((entry as { rank?: unknown }).rank);
    const gameId = Number((entry as { gameId?: unknown }).gameId);

    if (
      !VALID_RANKS.has(rank) ||
      !Number.isInteger(gameId) ||
      gameId <= 0 ||
      seenRanks.has(rank) ||
      seenGames.has(gameId)
    ) {
      return null;
    }

    seenRanks.add(rank);
    seenGames.add(gameId);
    validItems.push({ rank: rank as 1 | 2 | 3, gameId });
  }

  return validItems;
}

/**
 * Stateless read-only endpoint that server-renders a `RankingPodium` HTML
 * fragment from guest `localStorage` placements using public `games` metadata.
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

  const podiumItems = await loadPodiumGamesByIds(
    locals.supabase,
    categoryId,
    year,
    items,
  );

  const html = await renderRankingPodiumHtml({
    categoryId,
    year,
    podiumItems,
  });

  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
};

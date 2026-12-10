import type { APIRoute } from "astro";
import {
  assignPodiumGame,
  loadPodiumGames,
  removePodiumGame,
} from "@/lib/ranking";
import { CURRENT_RANKING_YEAR } from "@/lib/ranking/categories-config";
import { renderRankingPodiumHtml } from "@/lib/ranking/podium-render";

export const POST: APIRoute = async ({ request, locals, cache }) => {
  cache.set(false);
  const dbClient = locals.supabase;
  const user = locals.user;

  // Authenticated users only
  if (!user) {
    return new Response(JSON.stringify({ error: "No autorizado" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  let body: any;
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

  const {
    action,
    categoryId,
    gameId,
    rank,
    year = CURRENT_RANKING_YEAR,
  } = body;

  if (!categoryId || !rank) {
    return new Response(
      JSON.stringify({
        error: "Faltan parámetros obligatorios (categoryId, rank)",
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  if (action === "remove") {
    const result = await removePodiumGame(dbClient, {
      categoryId: Number(categoryId),
      rank: Number(rank),
      year: Number(year),
      userId: user.id,
    });

    if (!result.success) {
      return new Response(JSON.stringify({ error: result.error }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }
  } else {
    if (!gameId) {
      return new Response(
        JSON.stringify({ error: "Falta el ID del juego (gameId)" }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    const result = await assignPodiumGame(dbClient, {
      categoryId: Number(categoryId),
      gameId: Number(gameId),
      rank: Number(rank),
      year: Number(year),
      userId: user.id,
    });

    if (!result.success) {
      return new Response(JSON.stringify({ error: result.error }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }
  }

  // Fetch updated podium state for this user to return
  const updatedPodium = await loadPodiumGames(
    dbClient,
    Number(categoryId),
    Number(year),
    user.id,
  );

  const acceptsJson = request.headers
    .get("Accept")
    ?.includes("application/json");

  if (acceptsJson) {
    return new Response(
      JSON.stringify({ success: true, podiumItems: updatedPodium }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }

  // Render RankingPodium Astro component directly to eliminate duplicated HTML
  const html = await renderRankingPodiumHtml({
    categoryId: Number(categoryId),
    year: Number(year),
    podiumItems: updatedPodium,
  });

  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
};

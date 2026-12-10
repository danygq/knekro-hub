import type { APIRoute } from "astro";
import {
  importAndApproveTwitchClip,
  updateClipCuratedState,
} from "@/lib/rankingClips";
import { userHasAnyRole } from "@/lib/roles";
import { createSupabaseAdminClient } from "@/lib/supabase-admin";
import { CACHE_TAGS, invalidateCacheTags } from "@/lib/server-cache";
import type { ClipCuratedState } from "@/types";

const VALID_CURATED_STATES = new Set<ClipCuratedState>([
  "auto",
  "approved",
  "hidden",
]);

export const POST: APIRoute = async ({ request, locals, cache }) => {
  cache.set(false);
  const dbClient = locals.supabase;
  const user = locals.user;

  if (!user) {
    return new Response(JSON.stringify({ error: "No autorizado" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const canModerate = await userHasAnyRole(dbClient, user.id, [
    "owner",
    "manager",
  ]);
  if (!canModerate) {
    return new Response(
      JSON.stringify({ error: "Permisos insuficientes para moderar clips" }),
      {
        status: 403,
        headers: { "Content-Type": "application/json" },
      },
    );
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

  const action = String(body?.action ?? "");

  if (action === "set_state") {
    const clipId = Number(body?.clipId);
    const curatedState = String(body?.curatedState ?? "") as ClipCuratedState;

    if (
      !Number.isInteger(clipId) ||
      clipId <= 0 ||
      !VALID_CURATED_STATES.has(curatedState)
    ) {
      return new Response(
        JSON.stringify({ error: "Parámetros de moderación inválidos" }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    const result = await updateClipCuratedState(dbClient, clipId, curatedState);
    if (!result.success) {
      return new Response(JSON.stringify({ error: result.error }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    await invalidateCacheTags([CACHE_TAGS.clipsCatalog], cache);

    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (action === "import") {
    const clipInput = String(body?.clipInput ?? "").trim();
    if (!clipInput) {
      return new Response(
        JSON.stringify({ error: "Introduce una URL o ID de clip de Twitch" }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    const supabaseAdmin = createSupabaseAdminClient();
    const result = await importAndApproveTwitchClip(supabaseAdmin, clipInput);
    if (!result.success) {
      return new Response(JSON.stringify({ error: result.error }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    await invalidateCacheTags([CACHE_TAGS.clipsCatalog], cache);

    return new Response(
      JSON.stringify({
        success: true,
        clipId: result.clipId,
        title: result.title,
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  return new Response(JSON.stringify({ error: "Acción no soportada" }), {
    status: 400,
    headers: { "Content-Type": "application/json" },
  });
};

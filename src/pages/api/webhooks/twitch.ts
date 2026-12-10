import type { APIRoute } from "astro";
import { verifyTwitchSignature } from "@/lib/twitch/verify-signature";
import { createSupabaseAdminClient } from "@/lib/supabase-admin";
import { getHelixStream } from "@/lib/twitch/helix";
import {
  reconcileGame,
  recordChannelUpdate,
} from "@/lib/twitch/reconcile-game";
import { resolveAndPersistStreamVod } from "@/lib/twitch/vods";
import { DEFAULT_TWITCH_BROADCASTER_ID } from "@/lib/twitch/constants";
import { toMadridDateTimeString } from "@/lib/time";
import { CACHE_TAGS, invalidateCacheTags } from "@/lib/server-cache";

export const prerender = false;

interface TwitchEventSubBody {
  challenge?: string;
  subscription: {
    id: string;
    type: string;
    version: string;
    status: string;
    condition: Record<string, string>;
  };
  event?: {
    id?: string;
    broadcaster_user_id: string;
    broadcaster_user_login: string;
    broadcaster_user_name: string;
    type?: string;
    started_at?: string;
    category_id?: string;
    category_name?: string;
    title?: string;
    language?: string;
  };
}

export const POST: APIRoute = async ({ request, cache }) => {
  const secret =
    import.meta?.env?.TWITCH_EVENTSUB_SECRET ||
    process.env.TWITCH_EVENTSUB_SECRET;

  if (!secret) {
    console.error(
      "[Twitch EventSub] Missing TWITCH_EVENTSUB_SECRET environment variable",
    );
    return new Response("Server configuration error", { status: 500 });
  }

  const messageId = request.headers.get("twitch-eventsub-message-id");
  const messageTimestamp = request.headers.get(
    "twitch-eventsub-message-timestamp",
  );
  const signature = request.headers.get("twitch-eventsub-message-signature");
  const messageType = request.headers.get("twitch-eventsub-message-type");

  console.log(
    `[Twitch EventSub] Incoming webhook request: messageType=${messageType}, messageId=${messageId}, timestamp=${messageTimestamp}`,
  );

  const rawBody = await request.text();

  const isValid = verifyTwitchSignature({
    secret,
    messageId,
    messageTimestamp,
    rawBody,
    signature,
  });

  if (!isValid) {
    console.warn(
      `[Twitch EventSub] Failed signature verification or stale timestamp. messageId=${messageId}, timestamp=${messageTimestamp}, signaturePresent=${Boolean(signature)}`,
    );
    return new Response("Forbidden: Invalid signature or timestamp", {
      status: 403,
    });
  }

  let body: TwitchEventSubBody;
  try {
    body = JSON.parse(rawBody);
  } catch {
    console.error("[Twitch EventSub] Bad Request: Invalid JSON body");
    return new Response("Bad Request: Invalid JSON", { status: 400 });
  }

  // 1. Webhook subscription verification challenge
  if (messageType === "webhook_callback_verification") {
    if (typeof body.challenge === "string") {
      console.log(
        `[Twitch EventSub] Responding to verification challenge for subscription ${body.subscription?.id} (type: ${body.subscription?.type}, version: ${body.subscription?.version})`,
      );
      return new Response(body.challenge, {
        status: 200,
        headers: { "Content-Type": "text/plain" },
      });
    }
    console.error(
      "[Twitch EventSub] Verification callback missing challenge string",
    );
    return new Response("Missing challenge string", { status: 400 });
  }

  // 2. Revocation notice
  if (messageType === "revocation") {
    console.warn(
      `[Twitch EventSub] Subscription ${body.subscription.id} revoked. Type: ${body.subscription.type}, status: ${body.subscription.status}`,
    );
    return new Response(null, { status: 204 });
  }

  // 3. Notification events
  if (messageType === "notification") {
    const eventType = body.subscription.type;
    const event = body.event;

    if (!event) {
      console.error(
        "[Twitch EventSub] Notification payload missing event object",
      );
      return new Response("Missing event payload", { status: 400 });
    }

    console.log(
      `[Twitch EventSub] Processing notification event '${eventType}' for broadcaster ${event.broadcaster_user_name || event.broadcaster_user_id}`,
    );

    const supabaseAdmin = createSupabaseAdminClient();

    if (eventType === "stream.online") {
      // Use started_at formatted to Europe/Madrid local time
      const rawStartedAt =
        event.started_at || messageTimestamp || new Date().toISOString();
      const startedAt = toMadridDateTimeString(rawStartedAt);
      const twitchId = event.id ?? null;

      console.log(
        `[Twitch EventSub] stream.online: twitchId=${twitchId}, rawStartedAt=${rawStartedAt}, startedAt (Europe/Madrid)=${startedAt}`,
      );

      // Check if this stream start was already recorded (idempotency guard)
      if (twitchId) {
        const { data: existingStream } = await supabaseAdmin
          .from("streams")
          .select("id")
          .eq("twitch_id", twitchId)
          .maybeSingle();

        if (existingStream) {
          console.log(
            `[Twitch EventSub] Stream with twitch_id=${twitchId} already recorded (id: ${existingStream.id}), skipping.`,
          );
          return new Response(null, { status: 204 });
        }
      } else {
        const { data: latestStream } = await supabaseAdmin
          .from("streams")
          .select("id, started_at, ended_at")
          .order("started_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (
          latestStream &&
          latestStream.started_at === startedAt &&
          !latestStream.ended_at
        ) {
          console.log(
            `[Twitch EventSub] Stream already active with matching started_at=${startedAt}, skipping.`,
          );
          return new Response(null, { status: 204 });
        }
      }

      // Close any previously unclosed stream row before inserting the new live stream
      await supabaseAdmin
        .from("streams")
        .update({ ended_at: startedAt })
        .is("ended_at", null);

      const newStream: Record<string, unknown> = {
        started_at: startedAt,
        ended_at: null,
      };

      if (twitchId) {
        newStream.twitch_id = twitchId;
      }

      const { data: insertedStream, error: insertError } = await supabaseAdmin
        .from("streams")
        .insert(newStream)
        .select("id, started_at, twitch_id")
        .single();

      if (insertError) {
        console.error(
          "[Twitch EventSub] Failed to insert stream.online record:",
          insertError,
        );
        return new Response("Database error", { status: 500 });
      }

      console.log(
        `[Twitch EventSub] Successfully inserted stream.online: id=${insertedStream.id}, started_at=${insertedStream.started_at}`,
      );

      const invalidationTags: string[] = [
        CACHE_TAGS.streamsLive,
        CACHE_TAGS.streamsMonth(startedAt.slice(0, 7)),
        CACHE_TAGS.stream(insertedStream.id),
      ];

      // Query broadcaster's initial stream category via Helix API
      try {
        const broadcasterId =
          event.broadcaster_user_id ||
          import.meta?.env?.TWITCH_BROADCASTER_ID ||
          process.env.TWITCH_BROADCASTER_ID ||
          DEFAULT_TWITCH_BROADCASTER_ID;

        console.log(
          `[Twitch EventSub] Resolving current stream category via Helix for broadcaster ${broadcasterId}...`,
        );
        const currentStream = await getHelixStream(broadcasterId);
        if (
          currentStream &&
          (currentStream.game_id || currentStream.game_name)
        ) {
          const categoryId = currentStream.game_id || null;
          const categoryName = currentStream.game_name || null;

          console.log(
            `[Twitch EventSub] Helix category resolved on stream.online: "${categoryName}" (ID: ${categoryId})`,
          );

          await recordChannelUpdate(
            supabaseAdmin,
            startedAt,
            categoryId,
            categoryName,
            insertedStream.id,
          );

          const result = await reconcileGame(
            supabaseAdmin,
            categoryId,
            categoryName,
            startedAt,
            insertedStream.id,
          );
          console.log(
            `[Twitch EventSub] Stream start game reconciliation for "${categoryName}": ${result.action}`,
          );

          if (
            result.action === "created" ||
            result.action === "updated_by_name"
          ) {
            invalidationTags.push(
              CACHE_TAGS.gamesFilters,
              CACHE_TAGS.gamesCatalog,
            );
          }
          if (result.game?.id) {
            invalidationTags.push(CACHE_TAGS.game(result.game.id));
          }
        } else {
          console.log(
            `[Twitch EventSub] Helix returned no stream category for broadcaster ${broadcasterId} on stream.online`,
          );
        }
      } catch (helixErr) {
        console.error(
          "[Twitch EventSub] Error resolving Helix stream category on stream.online:",
          helixErr,
        );
      }

      await invalidateCacheTags(invalidationTags, cache);

      return new Response(null, { status: 204 });
    }

    if (eventType === "channel.update") {
      const categoryId = event.category_id ?? null;
      const categoryName = event.category_name ?? null;
      const eventTimestamp = toMadridDateTimeString(messageTimestamp);

      // Query active live broadcast if currently in progress
      const { data: activeStream } = await supabaseAdmin
        .from("streams")
        .select("id, started_at, twitch_id, vod_id")
        .is("ended_at", null)
        .order("started_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      const streamId = activeStream?.id ?? null;

      if (activeStream && !activeStream.vod_id && activeStream.twitch_id) {
        await resolveAndPersistStreamVod(
          supabaseAdmin,
          activeStream.id,
          activeStream.twitch_id,
          event.broadcaster_user_id,
        );
      }

      console.log(
        `[Twitch EventSub] channel.update received: category="${categoryName}" (ID: ${categoryId}), title="${event.title || ""}", eventTimestamp=${eventTimestamp}, streamId=${streamId ?? "offline"}`,
      );

      // 1. Record category transition in twitch_channel_update
      await recordChannelUpdate(
        supabaseAdmin,
        eventTimestamp,
        categoryId,
        categoryName,
        streamId,
      );

      // 2. Reconcile game in public.games
      const result = await reconcileGame(
        supabaseAdmin,
        categoryId,
        categoryName,
        eventTimestamp,
        streamId,
      );
      console.log(
        `[Twitch EventSub] channel.update game reconciliation for "${categoryName}": ${result.action}`,
      );

      const invalidationTags: string[] = [CACHE_TAGS.streamsLive];
      if (streamId) {
        invalidationTags.push(CACHE_TAGS.stream(streamId));
        if (activeStream?.started_at) {
          invalidationTags.push(
            CACHE_TAGS.streamsMonth(activeStream.started_at.slice(0, 7)),
          );
        }
      }
      if (result.action === "created" || result.action === "updated_by_name") {
        invalidationTags.push(CACHE_TAGS.gamesFilters, CACHE_TAGS.gamesCatalog);
      }
      if (result.game?.id) {
        invalidationTags.push(CACHE_TAGS.game(result.game.id));
      }

      await invalidateCacheTags(invalidationTags, cache);

      return new Response(null, { status: 204 });
    }

    if (eventType === "stream.offline") {
      const endedAt = toMadridDateTimeString(messageTimestamp);
      const twitchId = event.id ?? null;

      console.log(
        `[Twitch EventSub] stream.offline received: twitchId=${twitchId}, ended_at (Europe/Madrid)=${endedAt}`,
      );

      let closedStream: {
        id: number;
        started_at: string | null;
        twitch_id: string | null;
        vod_id: string | null;
      } | null = null;

      if (twitchId) {
        // Target the exact stream row by its twitch_id
        const { data: updatedRows, error: updateError } = await supabaseAdmin
          .from("streams")
          .update({ ended_at: endedAt })
          .eq("twitch_id", twitchId)
          .select("id, started_at, twitch_id, vod_id");

        if (updateError) {
          console.error(
            "[Twitch EventSub] Failed to update stream.offline record by twitch_id:",
            updateError,
          );
          return new Response("Database error", { status: 500 });
        }

        closedStream = updatedRows?.[0] ?? null;
        if (closedStream) {
          console.log(
            `[Twitch EventSub] Closed stream id=${closedStream.id} with ended_at=${endedAt}`,
          );
        } else {
          console.log(
            `[Twitch EventSub] stream.offline: No row found with twitch_id=${twitchId}, closing any open stream.`,
          );
        }
      }

      if (!closedStream) {
        const { data: fallbackRows, error: updateError } = await supabaseAdmin
          .from("streams")
          .update({ ended_at: endedAt })
          .is("ended_at", null)
          .select("id, started_at, twitch_id, vod_id");

        if (updateError) {
          console.error(
            "[Twitch EventSub] Failed to update stream.offline record:",
            updateError,
          );
          return new Response("Database error", { status: 500 });
        }

        closedStream = fallbackRows?.[0] ?? null;
        if (closedStream) {
          console.log(
            `[Twitch EventSub] Closed active stream id=${closedStream.id} with ended_at=${endedAt}`,
          );
        }
      }

      const targetTwitchId = closedStream?.twitch_id || twitchId;
      if (closedStream && !closedStream.vod_id && targetTwitchId) {
        await resolveAndPersistStreamVod(
          supabaseAdmin,
          closedStream.id,
          targetTwitchId,
          event.broadcaster_user_id,
        );
      }

      const invalidationTags: string[] = [
        CACHE_TAGS.streamsLive,
        CACHE_TAGS.streamsMonth(endedAt.slice(0, 7)),
      ];
      if (closedStream?.started_at) {
        invalidationTags.push(
          CACHE_TAGS.streamsMonth(closedStream.started_at.slice(0, 7)),
        );
      }
      if (closedStream?.id) {
        invalidationTags.push(CACHE_TAGS.stream(closedStream.id));
      }

      await invalidateCacheTags(invalidationTags, cache);

      return new Response(null, { status: 204 });
    }

    console.warn(`[Twitch EventSub] Unhandled eventType: ${eventType}`);
    return new Response(null, { status: 204 });
  }

  console.warn(`[Twitch EventSub] Unhandled messageType: ${messageType}`);
  return new Response("Unhandled message type", { status: 400 });
};

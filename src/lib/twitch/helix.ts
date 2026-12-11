interface TwitchTokenResponse {
  access_token: string;
  expires_in: number;
  token_type: string;
}

let cachedToken: { token: string; expiresAt: number } | null = null;

export async function getTwitchAppAccessToken(
  clientId?: string,
  clientSecret?: string,
): Promise<string> {
  const resolvedClientId =
    clientId ||
    import.meta?.env?.TWITCH_CLIENT_ID ||
    process.env.TWITCH_CLIENT_ID;

  const resolvedClientSecret =
    clientSecret ||
    import.meta?.env?.TWITCH_CLIENT_SECRET ||
    process.env.TWITCH_CLIENT_SECRET;

  if (!resolvedClientId || !resolvedClientSecret) {
    throw new Error(
      "Missing TWITCH_CLIENT_ID or TWITCH_CLIENT_SECRET environment variables",
    );
  }

  const now = Date.now();
  if (cachedToken && cachedToken.expiresAt > now) {
    return cachedToken.token;
  }

  const params = new URLSearchParams({
    client_id: resolvedClientId,
    client_secret: resolvedClientSecret,
    grant_type: "client_credentials",
  });

  const res = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(
      `Failed to get Twitch App Access Token: ${res.status} ${text}`,
    );
  }

  const data = (await res.json()) as TwitchTokenResponse;
  // Cache token with 60-second safety margin
  cachedToken = {
    token: data.access_token,
    expiresAt: now + (data.expires_in - 60) * 1000,
  };

  return data.access_token;
}

export interface HelixStreamItem {
  id: string;
  user_id: string;
  user_login: string;
  user_name: string;
  game_id: string;
  game_name: string;
  type: string;
  title: string;
  viewer_count: number;
  started_at: string;
  language: string;
  thumbnail_url: string;
  tag_ids?: string[];
  tags?: string[];
  is_mature: boolean;
}

export interface HelixStreamsResponse {
  data: HelixStreamItem[];
}

export async function getHelixStream(
  broadcasterId: string,
  token?: string,
  clientId?: string,
): Promise<HelixStreamItem | null> {
  const resolvedClientId =
    clientId ||
    import.meta?.env?.TWITCH_CLIENT_ID ||
    process.env.TWITCH_CLIENT_ID;

  if (!resolvedClientId) {
    throw new Error("Missing TWITCH_CLIENT_ID environment variable");
  }

  const accessToken =
    token || (await getTwitchAppAccessToken(resolvedClientId));

  const res = await fetch(
    `https://api.twitch.tv/helix/streams?user_id=${encodeURIComponent(broadcasterId)}`,
    {
      headers: {
        "Client-Id": resolvedClientId,
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Failed to fetch Helix stream info: ${res.status} ${text}`);
  }

  const json = (await res.json()) as HelixStreamsResponse;
  return json.data?.[0] ?? null;
}

export interface HelixGameItem {
  id: string;
  name: string;
  box_art_url: string;
  igdb_id: string;
}

export interface HelixGamesResponse {
  data: HelixGameItem[];
  pagination?: {
    cursor?: string;
  };
}

/**
 * Fetches game/category metadata from Twitch Helix by exact name(s).
 * Supports up to 100 names per request per Twitch API limit.
 *
 * @param names - Array of game names to look up
 * @param token - Optional pre-fetched Twitch App Access Token
 * @param clientId - Optional Twitch Client ID
 */
export async function getHelixGames(
  names: string[],
  token?: string,
  clientId?: string,
): Promise<HelixGameItem[]> {
  if (!names || names.length === 0) {
    return [];
  }

  const resolvedClientId =
    clientId ||
    import.meta?.env?.TWITCH_CLIENT_ID ||
    process.env.TWITCH_CLIENT_ID;

  if (!resolvedClientId) {
    throw new Error("Missing TWITCH_CLIENT_ID environment variable");
  }

  const accessToken =
    token || (await getTwitchAppAccessToken(resolvedClientId));

  // Twitch Helix /games accepts up to 100 name parameters per request
  const boundedNames = names.slice(0, 100);
  const url = new URL("https://api.twitch.tv/helix/games");
  for (const name of boundedNames) {
    const trimmed = name.trim();
    if (trimmed) {
      url.searchParams.append("name", trimmed);
    }
  }

  if (!url.searchParams.has("name")) {
    return [];
  }

  const res = await fetch(url.toString(), {
    headers: {
      "Client-Id": resolvedClientId,
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Failed to fetch Helix games info: ${res.status} ${text}`);
  }

  const json = (await res.json()) as HelixGamesResponse;
  return json.data ?? [];
}

/**
 * Fetches a single game/category from Twitch Helix by exact name.
 *
 * @param name - The game name to look up
 * @param token - Optional pre-fetched Twitch App Access Token
 * @param clientId - Optional Twitch Client ID
 */
export async function getHelixGameByName(
  name: string,
  token?: string,
  clientId?: string,
): Promise<HelixGameItem | null> {
  const games = await getHelixGames([name], token, clientId);
  return games[0] ?? null;
}

/**
 * Fetches Twitch games/categories by exact category IDs in batches of up to 100.
 */
export async function getHelixGamesByIds(
  ids: string[],
  options?: {
    delayMs?: number;
    token?: string;
    clientId?: string;
  },
): Promise<HelixGameItem[]> {
  const uniqueIds = Array.from(
    new Set(ids.map((id) => id.trim()).filter((id) => id && id !== "0")),
  );
  if (uniqueIds.length === 0) {
    return [];
  }

  const resolvedClientId = resolveTwitchClientId(options?.clientId);
  const accessToken =
    options?.token || (await getTwitchAppAccessToken(resolvedClientId));
  const delayMs = Math.max(0, options?.delayMs ?? 100);

  const results: HelixGameItem[] = [];
  for (let i = 0; i < uniqueIds.length; i += 100) {
    const batch = uniqueIds.slice(i, i + 100);
    const url = new URL("https://api.twitch.tv/helix/games");
    for (const id of batch) {
      url.searchParams.append("id", id);
    }

    const res = await fetchHelixWithRetry(url.toString(), {
      "Client-Id": resolvedClientId,
      Authorization: `Bearer ${accessToken}`,
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(
        `Failed to fetch Helix games by IDs: ${res.status} ${text}`,
      );
    }

    const json = (await res.json()) as HelixGamesResponse;
    if (Array.isArray(json.data)) {
      results.push(...json.data);
    }

    if (i + 100 < uniqueIds.length && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  return results;
}

export interface HelixVideoItem {
  id: string;
  stream_id: string | null;
  user_id: string;
  user_login: string;
  user_name: string;
  title: string;
  url: string;
  created_at: string;
  published_at: string;
  viewable: string;
  type: string;
  duration: string;
}

export interface HelixVideosResponse {
  data: HelixVideoItem[];
  pagination?: {
    cursor?: string;
  };
}

/**
 * Fetches archived broadcast VODs for a broadcaster from Twitch Helix.
 * Supports pagination up to `maxPages` (default 1 page of up to 100 items).
 */
export async function getHelixArchiveVideos(
  broadcasterId: string,
  options?: {
    first?: number;
    maxPages?: number;
    token?: string;
    clientId?: string;
  },
): Promise<HelixVideoItem[]> {
  const resolvedClientId =
    options?.clientId ||
    import.meta?.env?.TWITCH_CLIENT_ID ||
    process.env.TWITCH_CLIENT_ID;

  if (!resolvedClientId) {
    throw new Error("Missing TWITCH_CLIENT_ID environment variable");
  }

  const accessToken =
    options?.token || (await getTwitchAppAccessToken(resolvedClientId));

  const first = Math.min(100, Math.max(1, options?.first ?? 20));
  const maxPages = Math.max(1, options?.maxPages ?? 1);
  const videos: HelixVideoItem[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < maxPages; page++) {
    const url = new URL("https://api.twitch.tv/helix/videos");
    url.searchParams.set("user_id", broadcasterId);
    url.searchParams.set("type", "archive");
    url.searchParams.set("first", String(first));
    if (cursor) {
      url.searchParams.set("after", cursor);
    }

    const res = await fetch(url.toString(), {
      headers: {
        "Client-Id": resolvedClientId,
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(
        `Failed to fetch Helix archive videos: ${res.status} ${text}`,
      );
    }

    const json = (await res.json()) as HelixVideosResponse;
    if (Array.isArray(json.data)) {
      videos.push(...json.data);
    }

    cursor = json.pagination?.cursor;
    if (!cursor || !json.data || json.data.length < first) {
      break;
    }
  }

  return videos;
}

/**
 * Finds the archived Twitch VOD ID corresponding to a live stream's `twitch_id` (`stream_id`).
 */
export async function findHelixVodIdForStream(
  broadcasterId: string,
  twitchStreamId: string,
  options?: {
    first?: number;
    maxPages?: number;
    token?: string;
    clientId?: string;
  },
): Promise<string | null> {
  if (!twitchStreamId) return null;
  const videos = await getHelixArchiveVideos(broadcasterId, options);
  const match = videos.find((v) => v.stream_id === twitchStreamId);
  return match?.id ?? null;
}

/**
 * Fetches Twitch videos by exact video IDs in batches of up to 100 (Twitch Helix limit).
 * Treats HTTP 404 (returned by Helix when every ID in a batch is missing/deleted) as an empty batch.
 */
export async function getHelixVideosByIds(
  ids: string[],
  options?: {
    delayMs?: number;
    token?: string;
    clientId?: string;
  },
): Promise<HelixVideoItem[]> {
  const uniqueIds = Array.from(
    new Set(ids.map((id) => id.trim()).filter(Boolean)),
  );
  if (uniqueIds.length === 0) {
    return [];
  }

  const resolvedClientId = resolveTwitchClientId(options?.clientId);
  const accessToken =
    options?.token || (await getTwitchAppAccessToken(resolvedClientId));
  const delayMs = Math.max(0, options?.delayMs ?? 100);

  const results: HelixVideoItem[] = [];
  for (let i = 0; i < uniqueIds.length; i += 100) {
    const batch = uniqueIds.slice(i, i + 100);
    const url = new URL("https://api.twitch.tv/helix/videos");
    for (const id of batch) {
      url.searchParams.append("id", id);
    }

    const res = await fetchHelixWithRetry(url.toString(), {
      "Client-Id": resolvedClientId,
      Authorization: `Bearer ${accessToken}`,
    });

    if (res.status === 404) {
      if (i + 100 < uniqueIds.length && delayMs > 0) {
        await sleep(delayMs);
      }
      continue;
    }

    if (!res.ok) {
      const text = await res.text();
      throw new Error(
        `Failed to fetch Helix videos by IDs: ${res.status} ${text}`,
      );
    }

    const json = (await res.json()) as HelixVideosResponse;
    if (Array.isArray(json.data)) {
      results.push(...json.data);
    }

    if (i + 100 < uniqueIds.length && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  return results;
}

export interface HelixClipItem {
  id: string;
  url: string;
  embed_url: string;
  broadcaster_id: string;
  broadcaster_name: string;
  creator_id: string;
  creator_name: string;
  video_id: string;
  game_id: string;
  language: string;
  title: string;
  view_count: number;
  created_at: string;
  thumbnail_url: string;
  duration: number;
  vod_offset: number | null;
  is_featured: boolean;
}

export interface HelixClipsResponse {
  data: HelixClipItem[];
  pagination?: {
    cursor?: string;
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveTwitchClientId(clientId?: string): string {
  const resolvedClientId =
    clientId ||
    import.meta?.env?.TWITCH_CLIENT_ID ||
    process.env.TWITCH_CLIENT_ID;

  if (!resolvedClientId) {
    throw new Error("Missing TWITCH_CLIENT_ID environment variable");
  }

  return resolvedClientId;
}

async function fetchHelixWithRetry(
  url: string,
  headers: Record<string, string>,
): Promise<Response> {
  const res = await fetch(url, { headers });
  if (res.status !== 429) {
    return res;
  }

  const resetRaw = res.headers.get("Ratelimit-Reset");
  const resetEpochSec = resetRaw ? Number(resetRaw) : NaN;
  const waitMs = Number.isFinite(resetEpochSec)
    ? Math.min(5000, Math.max(250, resetEpochSec * 1000 - Date.now() + 100))
    : 1500;

  await sleep(waitMs);
  return fetch(url, { headers });
}

/**
 * Fetches Twitch clips for a broadcaster across an optional RFC3339 time window.
 * Continues pagination while a cursor is returned (Twitch frequently returns fewer
 * than `first` items per page even when more pages exist) and deduplicates by clip ID.
 */
export async function getHelixClips(
  broadcasterId: string,
  options?: {
    startedAt?: string;
    endedAt?: string;
    isFeatured?: boolean;
    first?: number;
    maxPages?: number;
    delayMs?: number;
    token?: string;
    clientId?: string;
  },
): Promise<{
  clips: HelixClipItem[];
  pagesFetched: number;
  hitPageLimit: boolean;
}> {
  const resolvedClientId = resolveTwitchClientId(options?.clientId);
  const accessToken =
    options?.token || (await getTwitchAppAccessToken(resolvedClientId));

  const first = Math.min(100, Math.max(1, options?.first ?? 100));
  const maxPages = Math.max(1, options?.maxPages ?? 10);
  const delayMs = Math.max(0, options?.delayMs ?? 100);

  const seen = new Map<string, HelixClipItem>();
  let cursor: string | undefined;
  let pagesFetched = 0;
  let hitPageLimit = false;

  for (let page = 0; page < maxPages; page++) {
    const url = new URL("https://api.twitch.tv/helix/clips");
    url.searchParams.set("broadcaster_id", broadcasterId);
    url.searchParams.set("first", String(first));
    if (options?.startedAt) {
      url.searchParams.set("started_at", options.startedAt);
    }
    if (options?.endedAt) {
      url.searchParams.set("ended_at", options.endedAt);
    }
    if (typeof options?.isFeatured === "boolean") {
      url.searchParams.set("is_featured", String(options.isFeatured));
    }
    if (cursor) {
      url.searchParams.set("after", cursor);
    }

    const res = await fetchHelixWithRetry(url.toString(), {
      "Client-Id": resolvedClientId,
      Authorization: `Bearer ${accessToken}`,
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Failed to fetch Helix clips: ${res.status} ${text}`);
    }

    const json = (await res.json()) as HelixClipsResponse;
    pagesFetched++;

    const rows = Array.isArray(json.data) ? json.data : [];
    if (rows.length === 0) {
      cursor = undefined;
      break;
    }

    let addedThisPage = 0;
    for (const clip of rows) {
      const existing = seen.get(clip.id);
      if (!existing) {
        seen.set(clip.id, clip);
        addedThisPage++;
      } else if (clip.view_count > existing.view_count) {
        seen.set(clip.id, clip);
      }
    }

    const nextCursor = json.pagination?.cursor;
    if (!nextCursor || addedThisPage === 0) {
      cursor = undefined;
      break;
    }

    cursor = nextCursor;
    if (page + 1 >= maxPages) {
      hitPageLimit = true;
      break;
    }

    if (delayMs > 0) {
      await sleep(delayMs);
    }
  }

  return {
    clips: Array.from(seen.values()),
    pagesFetched,
    hitPageLimit,
  };
}

/**
 * Fetches Twitch clips by exact clip IDs in batches of up to 100 (Twitch Helix limit).
 */
export async function getHelixClipsByIds(
  ids: string[],
  options?: {
    delayMs?: number;
    token?: string;
    clientId?: string;
  },
): Promise<HelixClipItem[]> {
  const uniqueIds = Array.from(
    new Set(ids.map((id) => id.trim()).filter(Boolean)),
  );
  if (uniqueIds.length === 0) {
    return [];
  }

  const resolvedClientId = resolveTwitchClientId(options?.clientId);
  const accessToken =
    options?.token || (await getTwitchAppAccessToken(resolvedClientId));
  const delayMs = Math.max(0, options?.delayMs ?? 100);

  const results: HelixClipItem[] = [];
  for (let i = 0; i < uniqueIds.length; i += 100) {
    const batch = uniqueIds.slice(i, i + 100);
    const url = new URL("https://api.twitch.tv/helix/clips");
    for (const id of batch) {
      url.searchParams.append("id", id);
    }

    const res = await fetchHelixWithRetry(url.toString(), {
      "Client-Id": resolvedClientId,
      Authorization: `Bearer ${accessToken}`,
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(
        `Failed to fetch Helix clips by IDs: ${res.status} ${text}`,
      );
    }

    const json = (await res.json()) as HelixClipsResponse;
    if (Array.isArray(json.data)) {
      results.push(...json.data);
    }

    if (i + 100 < uniqueIds.length && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  return results;
}

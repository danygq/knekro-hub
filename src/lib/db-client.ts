import {
  type CookieStore,
  createSupabaseServerClient,
  isSessionExpiredError,
} from "./createSupabaseServerClient";

export { createSupabaseServerClient, isSessionExpiredError, type CookieStore };

/**
 * Re-export createDbClient as alias for createSupabaseServerClient for backwards compatibility.
 *
 * Use this single client for both auth and data queries so that every
 * request carries the user's JWT and respects Row Level Security policies.
 *
 * @param request - Astro.request (pages) or the `request` param (API routes)
 * @param cookieStore - Astro.cookies (pages) or the `cookies` param (API routes)
 */
export const createDbClient = createSupabaseServerClient;

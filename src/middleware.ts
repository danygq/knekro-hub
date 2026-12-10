import { defineMiddleware } from "astro:middleware";
import {
  createSupabasePublicClient,
  createSupabaseServerClient,
  hasSupabaseAuthCookie,
  isSessionExpiredError,
} from "./lib/createSupabaseServerClient";
import { parseRankingYear } from "./lib/ranking/categories-config";

function normalizePathname(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/")
    ? pathname.slice(0, -1)
    : pathname;
}

function isPublicRankingYearHub(pathname: string): boolean {
  if (!pathname.startsWith("/ranking/")) return false;
  const segment = pathname.slice("/ranking/".length);
  return !segment.includes("/") && parseRankingYear(segment) !== null;
}

function isPublicCacheableRoute(pathname: string): boolean {
  return (
    pathname === "/streams" ||
    pathname.startsWith("/streams/") ||
    pathname === "/clips" ||
    pathname === "/ranking" ||
    isPublicRankingYearHub(pathname) ||
    pathname === "/api/clips/search" ||
    pathname === "/api/ranking/search" ||
    pathname === "/sitemap.xml"
  );
}

export const onRequest = defineMiddleware(async (context, next) => {
  const pathname = normalizePathname(context.url.pathname);

  // Public CDN-cacheable routes must remain 100% user-agnostic and cookie-free
  if (isPublicCacheableRoute(pathname)) {
    context.locals.supabase = createSupabasePublicClient();
    context.locals.user = null;
    return next();
  }

  const supabase = createSupabaseServerClient(context.request, context.cookies);
  context.locals.supabase = supabase;

  // Skip user session check for webhooks, auth flow endpoints, and anonymous visitors
  if (
    pathname.startsWith("/api/webhooks") ||
    pathname.startsWith("/api/auth") ||
    pathname.startsWith("/auth/") ||
    !hasSupabaseAuthCookie(context.request.headers.get("Cookie"))
  ) {
    context.locals.user = null;
    return next();
  }

  const { data, error } = await supabase.auth.getUser();

  if (error) {
    if (isSessionExpiredError(error)) {
      await supabase.auth.signOut({ scope: "local" });
    }
    context.locals.user = null;
  } else {
    context.locals.user = data.user;
  }

  return next();
});

import type { APIRoute } from "astro";
import { madridDateTimeToUtcIso } from "@/lib/time";

const SITEMAP_PAGE_SIZE = 1000;
const SITEMAP_MAX_PAGES = 10;

async function fetchBoundedPages<T>(
  fetchPage: (
    from: number,
    to: number,
  ) => PromiseLike<{
    data: T[] | null;
    error: unknown;
  }>,
): Promise<T[]> {
  const results: T[] = [];

  for (let page = 0; page < SITEMAP_MAX_PAGES; page++) {
    const from = page * SITEMAP_PAGE_SIZE;
    const to = from + SITEMAP_PAGE_SIZE - 1;
    const { data, error } = await fetchPage(from, to);
    if (error) {
      throw error;
    }
    if (!data || data.length === 0) {
      break;
    }
    results.push(...data);
    if (data.length < SITEMAP_PAGE_SIZE) {
      break;
    }
  }

  return results;
}

export const GET: APIRoute = async ({ locals, site, url }) => {
  const dbClient = locals.supabase;
  const baseUrl = (site ? site.toString() : url.origin).replace(/\/$/, "");

  // Static public routes
  const staticRoutes = [
    { path: "", changefreq: "daily", priority: "1.0" },
    { path: "/games", changefreq: "daily", priority: "0.9" },
    { path: "/clips", changefreq: "daily", priority: "0.8" },
    { path: "/streams", changefreq: "daily", priority: "0.8" },
    { path: "/ranking", changefreq: "weekly", priority: "0.8" },
  ];

  let games: {
    id: number;
    last_played_at: string | null;
    created_at: string | null;
  }[] = [];
  let streams: {
    id: number;
    started_at: string | null;
    created_at: string | null;
  }[] = [];
  let rankingCategories: {
    slug: string;
    created_at: string | null;
  }[] = [];

  try {
    const [gamesRows, streamsRows, rankingCategoriesRes] = await Promise.all([
      fetchBoundedPages<{
        id: number;
        last_played_at: string | null;
        created_at: string | null;
      }>((from, to) =>
        dbClient
          .from("games")
          .select("id, last_played_at, created_at")
          .order("id", { ascending: false })
          .range(from, to),
      ),
      fetchBoundedPages<{
        id: number;
        started_at: string | null;
        created_at: string | null;
      }>((from, to) =>
        dbClient
          .from("streams")
          .select("id, started_at, created_at")
          .order("started_at", { ascending: false, nullsFirst: false })
          .order("id", { ascending: false })
          .range(from, to),
      ),
      dbClient
        .from("ranking_categories")
        .select("slug, created_at")
        .order("id", { ascending: true })
        .range(0, 199),
    ]);

    games = gamesRows;
    streams = streamsRows;
    if (rankingCategoriesRes.data) {
      rankingCategories = rankingCategoriesRes.data as typeof rankingCategories;
    }
  } catch (err) {
    console.error("Error generating dynamic sitemap entries:", err);
  }

  const urls: string[] = [];

  for (const route of staticRoutes) {
    urls.push(`  <url>
    <loc>${baseUrl}${route.path}</loc>
    <changefreq>${route.changefreq}</changefreq>
    <priority>${route.priority}</priority>
  </url>`);
  }

  for (const cat of rankingCategories) {
    const lastmod = madridDateTimeToUtcIso(cat.created_at);
    urls.push(`  <url>
    <loc>${baseUrl}/ranking/${cat.slug}</loc>${lastmod ? `\n    <lastmod>${lastmod}</lastmod>` : ""}
    <changefreq>weekly</changefreq>
    <priority>0.7</priority>
  </url>`);
  }

  for (const game of games) {
    const lastmod =
      madridDateTimeToUtcIso(game.last_played_at) ??
      madridDateTimeToUtcIso(game.created_at);
    urls.push(`  <url>
    <loc>${baseUrl}/games/${game.id}</loc>${lastmod ? `\n    <lastmod>${lastmod}</lastmod>` : ""}
    <changefreq>weekly</changefreq>
    <priority>0.7</priority>
  </url>`);
  }

  for (const stream of streams) {
    const lastmod =
      madridDateTimeToUtcIso(stream.started_at) ??
      madridDateTimeToUtcIso(stream.created_at);
    urls.push(`  <url>
    <loc>${baseUrl}/streams/${stream.id}</loc>${lastmod ? `\n    <lastmod>${lastmod}</lastmod>` : ""}
    <changefreq>monthly</changefreq>
    <priority>0.6</priority>
  </url>`);
  }

  const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>`;

  return new Response(sitemapXml.trim(), {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control":
        "public, max-age=3600, s-maxage=14400, stale-while-revalidate=86400",
    },
  });
};

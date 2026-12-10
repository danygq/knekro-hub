export type IgdbCoverSize = "small" | "big";

const IGDB_COVER_URL_RE =
  /^(https?:\/\/images\.igdb\.com\/igdb\/image\/upload\/)t_cover_(?:big|small)(?:_2x)?(\/[^?#]+.*)$/i;

/**
 * Rewrites an IGDB cover URL between `t_cover_small` (90x128) and
 * `t_cover_big` (264x374) so small UI thumbnails avoid downloading full covers.
 * Non-IGDB URLs and empty/null values pass through unchanged.
 */
export function getIgdbCoverVariant(url: string, size?: IgdbCoverSize): string;
export function getIgdbCoverVariant(
  url: string | null | undefined,
  size?: IgdbCoverSize,
): string | null;
export function getIgdbCoverVariant(
  url: string | null | undefined,
  size: IgdbCoverSize = "big",
): string | null {
  if (url == null) return null;
  const trimmed = url.trim();
  if (!trimmed) return trimmed;

  const targetToken = size === "small" ? "t_cover_small" : "t_cover_big";
  return trimmed.replace(IGDB_COVER_URL_RE, `$1${targetToken}$2`);
}

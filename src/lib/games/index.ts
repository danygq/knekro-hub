// Server-side helpers + data loader for the games library (/games).
// Import this from an .astro frontmatter (SSR). Keep it free of
// `window`/`document` so it never touches the browser.

export {
  extractEmbeddedStatuses,
  formatAvg,
  normalizeGameStatuses,
  parseIdList,
  parseVoteValue,
} from "./formatters.ts";
export {
  fetchGames,
  type FetchGamesParams,
  type GameFilterOptions,
  type GameFilterScope,
  loadGameById,
  type LoadGameByIdOptions,
  loadGameCardById,
  loadGameFilterOptions,
  loadGameStatuses,
  loadRecentGames,
  loadTags,
} from "./queries.ts";
export {
  authorizeGameEditorRequest,
  type GameEditorAuthResult,
  toggleGameVote,
  updateGameCoverUrl,
  type UpdateGameFieldResult,
  updateGameName,
  type UpdateGameStatusesResult,
  updateGameStatusesWithAudit,
} from "./mutations.ts";

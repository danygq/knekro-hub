/**
 * Twitch constants and helper definitions for Knekro Hub.
 */

export const DEFAULT_TWITCH_BROADCASTER_ID = "152633332";
export const DEFAULT_TWITCH_CHANNEL_LOGIN = "knekro";
export const TWITCH_CHANNEL_URL = `https://www.twitch.tv/${DEFAULT_TWITCH_CHANNEL_LOGIN}`;

export const TWITCH_EVENTSUB_SUBSCRIPTIONS = [
  { type: "stream.online", version: "1" },
  { type: "stream.offline", version: "1" },
  { type: "channel.update", version: "2" },
] as const;

export type TwitchEventSubType =
  (typeof TWITCH_EVENTSUB_SUBSCRIPTIONS)[number]["type"];

/**
 * Twitch category/game IDs that are non-game or excluded categories
 * that should not be inserted or reconciled into the `games` table.
 */
export const IGNORED_TWITCH_CATEGORIES: Record<string, string> = {
  "509663": "Eventos especiales",
  "509658": "Just Chatting",
  "509672": "IRL",
  "518203": "Deportes",
  "509667": "Comida y bebida",
  "26936": "Música",
  "509659": "ASMR",
  "27284": "Retro",
  "66082": "Games + Demos",
  "488190": "Poker",
  "498592": "I'm Only Sleeping",
  "1669431183": "DJs",
  "509660": "Art",
  "498566": "Slots",
  "499634": "Crypto",
  "509670": "Ciencia y tecnología",
  "116747788": "Piscinas, jacuzzis y playas",
  "515214": "Política",
  "743": "Ajedrez",
  "1599346425": "Cotrabajo y estudio",
  "272263131": "Animales, acuarios y zoológicos",
  "417752": "Talk shows y podcasts",
  "1469308723": "Desarrollo de software y juegos",
  "509673": "Manualidades y artesanía",
  "772157971": "Narrativa y escritura",
  "43579844": "LEGO y construcción con bloques",
  "1397210469": "Miniaturas y modelos",
  "329951934": "Pokémon Community Game",
  "1879354110": "The Game Awards",
  "2091334386": "Summer Game Fest",
  "940764735": "La Velada",
  "1757968876": "The League Awards",
  "24537180": "The Streamer Awards",
  "1692790152": "Galaxies Showcase",
  "498860": "Twitch Presents",
  "515467": "Watch Parties",
  "499973": "Always On",
  "509671": "Fitness & Health",
  "509669": "GRWM",
  "29452": "Virtual Casino",
  "491180": "Twitch Plays",
  "512821": "Words On Stream",
  "509511": "Marbles on Stream",
  "511230": "Stream Raiders",
  "1414617745": "Gartic on Stream",
  "518764": "Kukoro: Stream Chat Games",
  "490413": "Board Games",
  "509664": "Tabletop RPGs",
  "509577": "Dungeons & Dragons",
  "2064050429": "Pokémon HOME",
};

export const IGNORED_TWITCH_CATEGORY_IDS = new Set<string>(
  Object.keys(IGNORED_TWITCH_CATEGORIES),
);

/**
 * Returns true if the given category ID should be ignored during game reconciliation.
 */
export function isIgnoredTwitchCategory(
  categoryId: string | null | undefined,
): boolean {
  if (!categoryId) return false;
  return IGNORED_TWITCH_CATEGORY_IDS.has(categoryId.trim());
}

import type { RankingName, RoomSettings } from "./bot-backend.ts";

export interface Ranking extends RankingName {
  bestOf: number;
  settings: RoomSettings;
  /** Only for clients that have the current custom cards. */
  customCards: boolean;
}

const common = { bestOf: 3, customCards: false };
const settings = { prerelease: false, timeLimit: 180 };

// The ids are in the database: never change one. `banlist` is a word of the title of the list, so a new list is used as
// soon as the game server has it. `allowed` is YGOPro::AllowedCards of Multirole.
export const rankings: readonly Ranking[] = [
  { ...common, id: "tcg", name: "TCG", settings: { ...settings, banlist: "TCG", allowed: 1 } },
  { ...common, id: "ocg", name: "OCG", settings: { ...settings, banlist: "OCG", allowed: 0 } },
  // The list of ZedjaCustomCards: the one of the World Championship, with the limits of custom cards.
  { ...common, id: "custom", name: "TCG + OCG + Custom", settings: { ...settings, banlist: "Ranked", allowed: 7 }, customCards: true },
  // Konami gives points to TCG cards only: a card that is only in the OCG would be free. The list brings its own rules
  // (docs/matches.md). Last, because clients up to 1.0.17 have three lines and show the first three.
  { ...common, id: "genesys", name: "Genesys", settings: { ...settings, banlist: "Genesys", allowed: 1 } },
];

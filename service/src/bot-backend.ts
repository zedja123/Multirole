// What the Discord bot (src/bot) asks from the rest of the service.

/** Options of a room. What is left out has the default of Multirole, see docs/matches.md. */
export interface RoomSettings {
  /** Title of a ban list, or words of it: "TCG" is "2026.10 TCG". null plays without a list. */
  banlist: string | null;
  /** YGOPro::AllowedCards of Multirole. */
  allowed: number;
  /** Also lets pre-release cards in, if `allowed` does. */
  prerelease?: boolean;
  duelFlags?: bigint;
  forbiddenTypes?: number;
  extraRules?: number;
  startLp?: number;
  startHand?: number;
  drawCount?: number;
  /** Seconds that each player has in a turn. */
  timeLimit?: number;
  /** Each one is [least, most]. */
  deck?: { main?: [number, number]; extra?: [number, number]; side?: [number, number] };
}

export interface PublicProfile {
  name: string;
  rating: number;
  wins: number;
  losses: number;
  draws: number;
  /** null until the player has enough rated matches to be in the ladder. */
  ladderPosition: number | null;
}

export interface LadderEntry extends Omit<PublicProfile, "ladderPosition"> {
  position: number;
}

export interface ChallengeRequest {
  /** Discord ids: who challenged, and who accepted. */
  players: [string, string];
  /** Name of the format, as it is shown. */
  format: string;
  settings: RoomSettings;
  bestOf: number;
}

export interface ChallengeResult {
  /** Discord id, or null for a draw or a match that did not count. */
  winner: string | null;
  /** Duels won, in the order of `players`. A lost connection can give a winner with fewer. */
  score: [number, number];
  reason: "finished" | "not_joined" | "stopped";
}

export type BackendErrorCode = "no_account" | "busy" | "server_down";

export class BackendError extends Error {
  code: BackendErrorCode;
  /** Who has no account, or is in another match. */
  discordIds: string[];

  constructor(code: BackendErrorCode, discordIds: string[] = []) {
    super(code);
    this.code = code;
    this.discordIds = discordIds;
  }
}

export interface BotBackend {
  signInUrl: string;
  downloadUrl: string;
  profile(discordId: string): Promise<PublicProfile | null>;
  ladder(limit: number): Promise<LadderEntry[]>;
  /** The players have 10 minutes to enter. Throws a BackendError. */
  createChallengeRoom(request: ChallengeRequest): Promise<{ id: string; joinUrl: string }>;
  onChallengeEnd(listener: (id: string, result: ChallengeResult) => void): void;
}

export interface BotConfig {
  token: string;
  applicationId: string;
}

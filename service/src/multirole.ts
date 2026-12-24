import type { RoomSettings } from "./bot-backend.ts";

export interface MatchRequest {
  id: string;
  players: { name: string; ticket: string }[];
  holdSeconds: number;
  bestOf: number;
  settings: RoomSettings;
}

export interface MatchResult {
  id: string;
  end: "duels" | "connection_lost" | "side_deck_timeout" | "not_ready" | "core_crashed" | "server_stopped";
  counts: boolean;
  winner: 0 | 1 | null;
  absent: [boolean, boolean];
  duels: { winner: 0 | 1 | null; reason: string; replay: number; turns: number }[];
  decks: { main: number[]; extra: number[]; side: number[]; master: number }[];
  time: number;
}

export interface MultiroleState {
  playing: string[];
  results: MatchResult[];
}

export interface Deck {
  /** With the cards of the Extra Deck. */
  main: number[];
  side: number[];
}

/** That of a boss is not changed to fit the room. */
export interface AskedDeck extends Deck {
  boss?: boolean;
}

/** Multirole answered, and said no. */
export class MultiroleError extends Error {
  reason: string;
  constructor(status: number, reason: string) {
    super(`Multirole: ${status} ${reason}`);
    this.reason = reason;
  }
}

export interface GameServer {
  create(request: MatchRequest): Promise<number>;
  state(): Promise<MultiroleState>;
  confirm(id: string): Promise<void>;
  /** For the account that hosts the room, see docs/bots.md. */
  fitDecks(room: number, host: string, decks: AskedDeck[], spares: number[]): Promise<(Deck | null)[]>;
  inviteBot(room: number, host: string, name: string, ticket: string, boss: boolean): Promise<void>;
}

/** The match endpoint of Multirole, see docs/matches.md. */
export function connectMultirole(url: string, key: string): GameServer {
  async function call(method: string, path: string, body?: unknown): Promise<any> {
    const response = await fetch(url + path, {
      method,
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(5000),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const answer: any = await response.json();
    if (!response.ok) throw new MultiroleError(response.status, String(answer?.error));
    return answer;
  }
  return {
    async create({ id, players, holdSeconds, bestOf, settings: s }) {
      const options = {
        banlist: s.banlist,
        allowed: s.allowed,
        prerelease: s.prerelease,
        bestOf,
        timeLimit: s.timeLimit,
        duelFlags: s.duelFlags === undefined ? undefined : Number(s.duelFlags),
        forbiddenTypes: s.forbiddenTypes,
        extraRules: s.extraRules,
        startingLP: s.startLp,
        startingHand: s.startHand,
        drawPerTurn: s.drawCount,
        ...s.deck,
      };
      return (await call("POST", "/v1/matches", { id, players, holdSeconds, options })).room;
    },
    state: () => call("GET", "/v1/matches"),
    async confirm(id) {
      await call("DELETE", `/v1/matches/${id}`);
    },
    fitDecks: async (room, host, decks, spares) => (await call("POST", `/v1/rooms/${room}/decks`, { host, decks, spares })).decks,
    async inviteBot(room, host, name, ticket, boss) {
      await call("POST", `/v1/rooms/${room}/bot`, { host, name, ticket, boss });
    },
  };
}

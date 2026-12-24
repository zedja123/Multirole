import { randomBytes } from "node:crypto";
import type { Account } from "./accounts.ts";
import { type AskedDeck, type Deck, type GameServer, MultiroleError } from "./multirole.ts";

interface Bot extends Deck {
  id: string;
  /** Up to 15 characters, 14 for a boss. */
  name: string;
  /** Plays its own deck in any case, with its own rules. See docs/bots.md. */
  boss?: boolean;
}

interface Answer {
  bots: Bot[];
  /** They replace what the ban list of a room takes out of a deck. */
  spares: number[];
}

/** Said to the client as it is. */
export type BotError = "bots_off" | "bots_full" | "no_such_bot" | "deck_refused" | "not_host" | "no_bots_here" | "room_full" | "server_down";

export class BotFailure extends Error {
  code: BotError;
  constructor(code: BotError) {
    super(code);
    this.code = code;
  }
}

const KNOWN: readonly string[] = ["not_host", "no_bots_here", "room_full"] satisfies BotError[];

/** Brings the bots of `bots/` to the rooms of players, see docs/bots.md. */
export class Bots {
  #url: string;
  #multirole: GameServer;

  constructor(url: string, multirole: GameServer) {
    this.#url = url;
    this.#multirole = multirole;
  }

  /** The bots, and which of them have a deck for this room. */
  async list(host: Account, room: number): Promise<{ id: string; name: string; boss: boolean; fits: boolean }[]> {
    const { bots, spares } = await this.#bots();
    const decks = await ask(this.#multirole.fitDecks(room, host.name, bots.map(asked), spares));
    return bots.map(({ id, name, boss = false }, i) => ({ id, name, boss, fits: Boolean(decks[i]) }));
  }

  /** Sends a bot to the room. It is there some seconds later. */
  async add(host: Account, room: number, id: string): Promise<void> {
    const { bots, spares } = await this.#bots();
    const bot = bots.find((b) => b.id === id);
    if (!bot) throw new BotFailure("no_such_bot");
    const [deck] = await ask(this.#multirole.fitDecks(room, host.name, [asked(bot)], spares));
    if (!deck) throw new BotFailure("deck_refused");
    const ticket = randomBytes(14).toString("base64url");
    // Nobody can have this name: those of Discord have no spaces.
    const name = `${bot.boss ? "Boss" : "Bot"} ${bot.name}`;
    await ask(this.#multirole.inviteBot(room, host.name, name, ticket, Boolean(bot.boss)));
    // A second bot for the same account ends the first one.
    const r = await this.#call("/play", { bot: id, name, room, ticket, owner: String(host.id), ...deck });
    if (r.status === 503) throw new BotFailure("bots_full");
    if (!r.ok) throw new BotFailure("bots_off");
  }

  async #bots(): Promise<Answer> {
    const r = await this.#call("/bots");
    if (!r.ok) throw new BotFailure("bots_off");
    return (await r.json()) as Answer;
  }

  async #call(path: string, body?: unknown): Promise<Response> {
    if (!this.#url) throw new BotFailure("bots_off");
    try {
      return await fetch(this.#url + path, { signal: AbortSignal.timeout(5000), ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
    } catch {
      throw new BotFailure("bots_off");
    }
  }
}

function asked({ main, side, boss }: Bot): AskedDeck {
  return boss ? { main, side, boss } : { main, side };
}

async function ask<T>(answer: Promise<T>): Promise<T> {
  try {
    return await answer;
  } catch (e) {
    if (e instanceof MultiroleError && KNOWN.includes(e.reason)) throw new BotFailure(e.reason as BotError);
    console.error("Bots:", e instanceof Error ? e.message : e);
    throw new BotFailure("server_down");
  }
}

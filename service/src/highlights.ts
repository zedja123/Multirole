import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db.ts";
import type { MatchResult } from "./multirole.ts";

/** At most one in this time, so three in a day. */
const INTERVAL = 8 * 3600_000;
const DAY = 24 * 3600_000;
/** So that a file is not read while the game server writes it. */
const WRITING = 10_000;
/** A duel that was given up at once has nothing to watch. */
const MIN_TURNS = 4;

/** A ranked duel to show in Discord. */
export interface Highlight {
  match: string;
  replay: Uint8Array<ArrayBuffer>;
  ranking: string;
  /** The names of the two players. The first one won the match. */
  players: [string, string];
  score: [number, number];
}

/** The replay file of one duel of a ranked match. */
export interface PostedReplay {
  match: string;
  /** From 1. */
  duel: number;
  duels: number;
  number: number;
  replay: Uint8Array<ArrayBuffer>;
  ranking: string;
  players: [string, string];
  /** Name of who won this duel, or null for a draw. */
  winner: string | null;
}

/**
 * What of the ranked matches is shown in Discord: the replay file of every duel of the last day, and as videos some duels of
 * the players with the most rating.
 */
export class Highlights {
  #db: Db;
  #replays: string;
  #quiet: () => boolean;
  #now: () => number;

  /** `replays` is the folder of the game server, `quiet` says that nobody waits for a ranked match or plays one. */
  constructor(db: Db, replays: string, quiet: () => boolean, now: () => number = Date.now) {
    this.#db = db;
    this.#replays = replays;
    this.#quiet = quiet;
    this.#now = now;
  }

  /** Whether a video may be made now: nobody waits for or plays a ranked match, and the last video is old enough. */
  #allowed(now: number): boolean {
    if (!this.#quiet()) return false;
    return (
      !this.#db.prepare("select 1 from highlights where time > ?").get(now - INTERVAL) &&
      !this.#db.prepare("select 1 from casual_videos where time > ?").get(now - INTERVAL)
    );
  }

  next(): Highlight | null {
    const now = this.#now();
    if (!this.#allowed(now)) return null;
    // Without the matches of deleted accounts, whose names are still in their replays.
    const matches = this.#db
      .prepare(
        `select m.id, m.format, m.winner, m.score_a, m.score_b, m.details, a.name as name_a, b.name as name_b
         from matches m join accounts a on a.id = m.a join accounts b on b.id = m.b
         where m.kind = 'ranked' and m.end = 'duels' and m.winner is not null and m.ended > ?
         and a.discord_id is not null and b.discord_id is not null and m.id not in (select match from highlights)
         order by coalesce(m.rating_a, 0) + coalesce(m.rating_b, 0) desc, m.ended desc`,
      )
      .all(now - DAY) as unknown as {
      id: string;
      format: string;
      winner: 0 | 1;
      score_a: number;
      score_b: number;
      details: string;
      name_a: string;
      name_b: string;
    }[];
    for (const m of matches) {
      const duel = (JSON.parse(m.details) as MatchResult).duels.findLast((d) => d.winner !== null);
      if (!duel || duel.turns < MIN_TURNS) continue;
      const replay = this.#read(duel.replay);
      if (!replay) continue;
      const won = m.winner === 0;
      return {
        match: m.id,
        replay,
        ranking: m.format,
        players: won ? [m.name_a, m.name_b] : [m.name_b, m.name_a],
        score: won ? [m.score_a, m.score_b] : [m.score_b, m.score_a],
      };
    }
    return null;
  }

  /** The files that were not posted yet, the oldest first. Without the matches of deleted accounts, like next(). */
  replays(): PostedReplay[] {
    const matches = this.#db
      .prepare(
        `select m.id, m.format, m.details, a.name as name_a, b.name as name_b
         from matches m join accounts a on a.id = m.a join accounts b on b.id = m.b
         where m.kind = 'ranked' and m.details is not null and m.ended > ?
         and a.discord_id is not null and b.discord_id is not null order by m.ended`,
      )
      .all(this.#now() - DAY) as unknown as { id: string; format: string; details: string; name_a: string; name_b: string }[];
    const posted = this.#db.prepare("select 1 from posted_replays where match = ? and duel = ?");
    return matches.flatMap((m) => {
      const duels = (JSON.parse(m.details) as Partial<MatchResult>).duels ?? [];
      return duels.flatMap((d, i) => {
        if (posted.get(m.id, i + 1)) return [];
        const replay = this.#read(d.replay);
        if (!replay) return [];
        const players: [string, string] = [m.name_a, m.name_b];
        const winner = d.winner === null ? null : players[d.winner];
        return [{ match: m.id, duel: i + 1, duels: duels.length, number: d.replay, replay, ranking: m.format, players, winner }];
      });
    });
  }

  /**
   * The replays of the last day that are of no ranked match, casual and against bots. None while a ranked match is played:
   * the service learns which replays are its own only when it ends.
   */
  casual(forVideo = false): { number: number; bot: boolean; replay: Uint8Array<ArrayBuffer> }[] {
    const now = this.#now();
    if (this.#db.prepare("select 1 from matches where kind = 'ranked' and ended is null").get()) return [];
    const ranked = new Set(
      (
        this.#db.prepare("select details from matches where kind = 'ranked' and details is not null and ended > ?").all(now - 2 * DAY) as {
          details: string;
        }[]
      ).flatMap((m) => ((JSON.parse(m.details) as Partial<MatchResult>).duels ?? []).map((d) => d.replay)),
    );
    const posted = this.#db.prepare("select 1 from posted_casual where number = ?");
    let names: string[];
    try {
      names = readdirSync(this.#replays);
    } catch (e) {
      console.error("The replays could not be listed:", (e as Error).message);
      return [];
    }
    return names
      .flatMap((name) => /^([0-9]+)\.yrpX$/.exec(name)?.[1] ?? [])
      .map(Number)
      .sort((a, b) => a - b)
      .flatMap((number) => {
        if (ranked.has(number) || (!forVideo && posted.get(number))) return [];
        // Taking the names out of an old replay keeps its time, so it is not new again.
        const time = statSync(join(this.#replays, `${number}.yrpX`), { throwIfNoEntry: false })?.mtimeMs;
        if (time === undefined || time <= now - DAY || time > now - WRITING) return [];
        const replay = this.#read(number);
        return replay ? [{ number, bot: existsSync(join(this.#replays, "bots", `${number}.yrpX`)), replay }] : [];
      });
  }

  postedCasual(number: number): void {
    this.#db.prepare("insert or ignore into posted_casual values (?)").run(number);
  }

  posted(match: string, duel: number): void {
    this.#db.prepare("insert or ignore into posted_replays values (?, ?)").run(match, duel);
  }

  #read(number: number): Uint8Array<ArrayBuffer> | null {
    try {
      return new Uint8Array(readFileSync(join(this.#replays, `${number}.yrpX`)));
    } catch (e) {
      // A duel without moves has none.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.error("A replay to show could not be read:", (e as Error).message);
      return null;
    }
  }

  /** The newest replay of the last day of no ranked match, for a video when no ranked duel is due. */
  casualVideo(): { number: number; bot: boolean; replay: Uint8Array<ArrayBuffer> } | null {
    if (!this.#allowed(this.#now())) return null;
    const done = this.#db.prepare("select 1 from casual_videos where number = ?");
    return this.casual(true).reverse().find((r) => !done.get(r.number)) ?? null;
  }

  takeCasual(number: number): void {
    this.#db.prepare("insert or ignore into casual_videos values (?, ?)").run(number, this.#now());
  }

  /** Not shown again, also if its video fails. */
  take(match: string): void {
    this.#db.prepare("insert or ignore into highlights values (?, ?)").run(match, this.#now());
  }
}

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db.ts";
import type { MatchResult } from "./multirole.ts";

/** At most one in this time, so three in a day. */
const INTERVAL = 8 * 3600_000;
const DAY = 24 * 3600_000;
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

/** Which duels are shown: those of the players with the most rating, of the last day. */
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

  next(): Highlight | null {
    const now = this.#now();
    if (!this.#quiet()) return null;
    if (this.#db.prepare("select 1 from highlights where time > ?").get(now - INTERVAL)) return null;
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
      let replay;
      try {
        replay = new Uint8Array(readFileSync(join(this.#replays, `${duel.replay}.yrpX`)));
      } catch (e) {
        console.error("A replay to show could not be read:", e instanceof Error ? e.message : e);
        continue;
      }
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

  /** Not shown again, also if its video fails. */
  take(match: string): void {
    this.#db.prepare("insert or ignore into highlights values (?, ?)").run(match, this.#now());
  }
}

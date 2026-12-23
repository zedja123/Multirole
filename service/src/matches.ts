import { randomBytes, randomInt } from "node:crypto";
import { type Account, type Accounts, played } from "./accounts.ts";
import { BackendError, type ChallengeRequest, type ChallengeResult, type RoomSettings } from "./bot-backend.ts";
import { type Db, transaction } from "./db.ts";
import type { GameServer, MatchResult } from "./multirole.ts";
import type { Ranking } from "./rankings.ts";
import { newRating, searchRange } from "./rating.ts";

const RANKED_HOLD = 90;
const CHALLENGE_HOLD = 600;
/** MASQPro asks for its state every few seconds. Without that, the player is gone. */
const QUEUE_TIMEOUT = 30_000;
const ABSENT_WAIT = 5 * 60_000;
/** After a failure to create a room, so that a stopped server is not asked again and again. */
const RETRY_TIME = 10_000;
const DAY = 24 * 3600_000;
const RATED_PER_DAY = 3;

export type QueueError = "busy" | "wait" | "banned" | "server_down";

function shuffled<T>(items: readonly T[]): T[] {
  return items.map((item) => ({ item, at: randomInt(2 ** 32) })).sort((a, b) => a.at - b.at).map(({ item }) => item);
}

interface Waiting {
  id: number;
  /** Those where the player looks for a match: the first match ends the search in all of them. */
  rankings: readonly Ranking[];
  since: number;
  seen: number;
}

interface MatchRow {
  id: string;
  kind: "ranked" | "challenge";
  /** null for a challenge. */
  ranking: string | null;
  format: string;
  a: number;
  b: number;
  ticket_a: string;
  ticket_b: string;
  room: number | null;
  created: number;
  expires: number;
  ended: number | null;
  end: string | null;
  winner: number | null;
  score_a: number;
  score_b: number;
  rated: number;
  rating_a: number | null;
  rating_b: number | null;
  new_rating_a: number | null;
  new_rating_b: number | null;
}

/** What MASQPro needs to enter the room. */
export interface MatchMessage {
  id: string;
  kind: "ranked" | "challenge";
  /** null in a challenge, like the rating. */
  ranking: string | null;
  opponent: string;
  opponentRating: number | null;
  format: string;
  room: number;
  ticket: string;
  /** Seconds left to enter. It stays at 0 until the match ends. */
  expires: number;
}

export interface HistoryEntry {
  id: string;
  kind: "ranked" | "challenge";
  format: string;
  opponent: string;
  time: number;
  end: string;
  result: "won" | "lost" | "draw" | "void";
  score: [number, number];
  ratingChange: number | null;
}

export class Matches {
  #db: Db;
  #accounts: Accounts;
  #server: GameServer;
  #now: () => number;
  #queue = new Map<number, Waiting>();
  /** Players of a ranked match whose room is not there yet: without one, they go back to the queue. */
  #pairing = new Set<number>();
  /** Rooms being asked for: Multirole does not know them yet. */
  #creating = new Set<string>();
  #nextTry = 0;
  #serverUp = false;
  #polling = false;
  #listeners: ((id: string, result: ChallengeResult) => void)[] = [];

  constructor(db: Db, accounts: Accounts, server: GameServer, now: () => number = Date.now) {
    this.#db = db;
    this.#accounts = accounts;
    this.#server = server;
    this.#now = now;
  }

  get serverUp(): boolean {
    return this.#serverUp;
  }

  get waiting(): number {
    return this.#queue.size;
  }

  onChallengeEnd(listener: (id: string, result: ChallengeResult) => void): void {
    this.#listeners.push(listener);
  }

  // ---------------------------------------------------------------- queue
  /** Whoever waits in other rankings changes to these. */
  enter(account: Account, rankings: readonly Ranking[]): QueueError | null {
    const now = this.#now();
    if (account.banned_until > now) return "banned";
    if (account.wait_until > now) return "wait";
    if (this.#open(account.id)) return "busy";
    if (!this.#serverUp) return "server_down";
    const current = this.#queue.get(account.id)?.rankings;
    if (current?.length !== rankings.length || !rankings.every((r) => current.includes(r)))
      this.#queue.set(account.id, { id: account.id, rankings, since: now, seen: now });
    return null;
  }

  leave(id: number): void {
    this.#queue.delete(id);
    this.#pairing.delete(id);
  }

  /** The state of a player. Asking for it keeps them in the queue. */
  status(id: number): { queue: { rankings: string[]; seconds: number } | null; match: MatchMessage | null; playing: boolean } {
    const now = this.#now();
    const waiting = this.#queue.get(id);
    if (waiting) waiting.seen = now;
    const m = this.#open(id);
    // Also after its time, for whoever comes back to the room before the duel. Multirole refuses the others.
    const match = m && m.room !== null ? this.#message(m, id) : null;
    const queue = waiting ? { rankings: waiting.rankings.map((r) => r.id), seconds: Math.floor((now - waiting.since) / 1000) } : null;
    return { queue, match, playing: m !== null };
  }

  #message(m: MatchRow, id: number): MatchMessage {
    const opponent = this.#accounts.byId(m.a === id ? m.b : m.a)!;
    return {
      id: m.id,
      kind: m.kind,
      ranking: m.ranking,
      opponent: opponent.name,
      opponentRating: m.ranking === null ? null : Math.round(this.#accounts.record(opponent.id, m.ranking).rating),
      format: m.format,
      room: m.room!,
      ticket: m.a === id ? m.ticket_a : m.ticket_b,
      expires: Math.max(0, Math.ceil((m.expires - this.#now()) / 1000)),
    };
  }

  #open(id: number): MatchRow | null {
    const row = this.#db.prepare("select * from matches where ended is null and (a = ? or b = ?) limit 1").get(id, id);
    return (row as MatchRow | undefined) ?? null;
  }

  /** Makes the pairs that are possible now. */
  async pair(): Promise<void> {
    const now = this.#now();
    for (const w of this.#queue.values()) if (now - w.seen > QUEUE_TIMEOUT) this.#queue.delete(w.id);
    if (!this.#serverUp || now < this.#nextTry) return;
    // Who waits the longest chooses first, the closest rating.
    const waiting = [...this.#queue.values()]
      .sort((x, y) => x.since - y.since)
      .map((w) => ({
        w,
        ratings: new Map(w.rankings.map((r) => [r, this.#accounts.record(w.id, r.id).rating])),
        range: searchRange((now - w.since) / 1000),
      }));
    const pairs: [Waiting, Waiting, Ranking][] = [];
    const used = new Set<number>();
    for (const x of waiting) {
      if (used.has(x.w.id)) continue;
      let best: { w: Waiting; ranking: Ranking; distance: number } | null = null;
      for (const y of waiting) {
        if (y === x || used.has(y.w.id)) continue;
        // In any order, so that two new players who look in the same rankings do not always get the first one.
        for (const ranking of shuffled(x.w.rankings)) {
          const other = y.ratings.get(ranking);
          if (other === undefined) continue;
          const distance = Math.abs(x.ratings.get(ranking)! - other);
          if (distance <= Math.max(x.range, y.range) && (!best || distance < best.distance)) best = { w: y.w, ranking, distance };
        }
      }
      if (!best) continue;
      used.add(x.w.id).add(best.w.id);
      pairs.push([x.w, best.w, best.ranking]);
    }
    await Promise.all(
      pairs.map(async ([x, y, ranking]) => {
        for (const { id } of [x, y]) {
          this.#queue.delete(id);
          this.#pairing.add(id);
        }
        try {
          await this.#create(ranking, x.id, y.id, ranking.name, ranking.bestOf, ranking.settings, RANKED_HOLD);
        } catch (e) {
          console.error("No room for a ranked match:", e instanceof Error ? e.message : e);
          this.#nextTry = this.#now() + RETRY_TIME;
          // Back to their places.
          for (const w of [x, y]) if (this.#pairing.has(w.id)) this.#queue.set(w.id, { ...w, seen: this.#now() });
        }
        this.#pairing.delete(x.id);
        this.#pairing.delete(y.id);
      }),
    );
  }

  /** Without a ranking it is a challenge. */
  async #create(ranking: Ranking | null, a: number, b: number, format: string, bestOf: number, settings: RoomSettings, hold: number) {
    const id = randomBytes(12).toString("base64url");
    // 14 bytes are 19 characters, the most that fits in the password of a room.
    const tickets = [a, b].map(() => randomBytes(14).toString("base64url"));
    const now = this.#now();
    this.#creating.add(id);
    this.#db
      .prepare("insert into matches (id, kind, ranking, format, a, b, ticket_a, ticket_b, created, expires) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, ranking ? "ranked" : "challenge", ranking?.id ?? null, format, a, b, tickets[0]!, tickets[1]!, now, now + hold * 1000);
    try {
      const players = [a, b].map((p, i) => ({ name: this.#accounts.byId(p)!.name, ticket: tickets[i]! }));
      const room = await this.#server.create({ id, players, holdSeconds: hold, bestOf, settings });
      this.#db.prepare("update matches set room = ? where id = ?").run(room, id);
    } catch (e) {
      // If the room exists after all, it ends without players and its result is ignored.
      this.#db.prepare("delete from matches where id = ?").run(id);
      throw e;
    } finally {
      this.#creating.delete(id);
    }
    return id;
  }

  async createChallenge({ players, format, settings, bestOf }: ChallengeRequest): Promise<string> {
    const found = players.map((p) => this.#accounts.byDiscord(p));
    const missing = players.filter((_, i) => !found[i]);
    if (missing.length) throw new BackendError("no_account", missing);
    const [a, b] = found.map((p) => p!.id) as [number, number];
    const busy = players.filter((_, i) => this.#open(found[i]!.id));
    if (busy.length || a === b) throw new BackendError("busy", busy);
    this.leave(a);
    this.leave(b);
    try {
      return await this.#create(null, a, b, format, bestOf, settings, CHALLENGE_HOLD);
    } catch (e) {
      console.error("No room for a challenge:", e instanceof Error ? e.message : e);
      throw new BackendError("server_down");
    }
  }

  // ---------------------------------------------------------------- results
  /** Asks Multirole for the results, and forgets the matches that it lost. */
  async poll(): Promise<void> {
    if (this.#polling) return;
    this.#polling = true;
    try {
      // Before asking, so that a match created meanwhile is not taken for a lost one.
      const open = this.#db.prepare("select id from matches where ended is null").all() as { id: string }[];
      const known = open.filter(({ id }) => !this.#creating.has(id));
      let state;
      try {
        state = await this.#server.state();
      } catch (e) {
        if (this.#serverUp) console.error("Multirole does not answer:", e instanceof Error ? e.message : e);
        this.#serverUp = false;
        return;
      }
      if (!this.#serverUp) console.log("Multirole answers");
      this.#serverUp = true;
      for (const result of state.results) {
        // The answer to the creation may still be on its way.
        if (this.#creating.has(result.id)) continue;
        this.#finish(result);
        // Without the confirmation the result comes again, and is not applied twice.
        await this.#server.confirm(result.id).catch((e) => console.error("Not confirmed:", result.id, e.message));
      }
      const there = new Set([...state.playing, ...state.results.map((r) => r.id)]);
      for (const { id } of known) if (!there.has(id)) this.#finish({ id, end: "lost" });
    } finally {
      this.#polling = false;
    }
  }

  #finish(r: MatchResult | { id: string; end: "lost" }): void {
    const now = this.#now();
    const m = transaction(this.#db, () => {
      const m = this.#db.prepare("select * from matches where id = ?").get(r.id) as MatchRow | undefined;
      if (!m || m.ended !== null) return null;
      m.ended = now;
      m.end = r.end;
      if ("counts" in r) {
        m.score_a = r.duels.filter((d) => d.winner === 0).length;
        m.score_b = r.duels.filter((d) => d.winner === 1).length;
        if (r.counts) {
          m.winner = r.winner;
          if (m.ranking !== null) this.#rate(m, m.ranking);
        } else if (m.kind === "ranked" && r.end === "not_ready") {
          [m.a, m.b].forEach((p, i) => {
            if (r.absent[i]) this.#db.prepare("update accounts set wait_until = ? where id = ?").run(now + ABSENT_WAIT, p);
          });
        }
      }
      this.#db
        .prepare(
          `update matches set ended = ?, end = ?, winner = ?, score_a = ?, score_b = ?, rated = ?, rating_a = ?, rating_b = ?,
           new_rating_a = ?, new_rating_b = ?, details = ? where id = ?`,
        )
        .run(m.ended, m.end, m.winner, m.score_a, m.score_b, m.rated, m.rating_a, m.rating_b, m.new_rating_a, m.new_rating_b, JSON.stringify(r), m.id);
      return m;
    });
    if (m?.kind === "challenge") this.#tell(m, r);
  }

  #rate(m: MatchRow, ranking: string): void {
    const { n } = this.#db
      .prepare("select count(*) as n from matches where rated = 1 and ranking = ? and ended > ? and ((a = ? and b = ?) or (a = ? and b = ?))")
      .get(ranking, this.#now() - DAY, m.a, m.b, m.b, m.a) as { n: number };
    if (n >= RATED_PER_DAY) return;
    const [a, b] = [this.#accounts.record(m.a, ranking), this.#accounts.record(m.b, ranking)];
    const score = m.winner === null ? 0.5 : 1 - m.winner;
    m.rated = 1;
    m.rating_a = a.rating;
    m.rating_b = b.rating;
    m.new_rating_a = newRating(a.rating, played(a), b.rating, score);
    m.new_rating_b = newRating(b.rating, played(b), a.rating, 1 - score);
    const [won, lost, draw] = [0, 1, null].map((w) => Number(m.winner === w)) as [number, number, number];
    this.#accounts.setRecord(m.a, ranking, { rating: m.new_rating_a, wins: a.wins + won, losses: a.losses + lost, draws: a.draws + draw });
    this.#accounts.setRecord(m.b, ranking, { rating: m.new_rating_b, wins: b.wins + lost, losses: b.losses + won, draws: b.draws + draw });
  }

  #tell(m: MatchRow, r: { end: string; counts?: boolean }): void {
    const winner = m.winner === null ? null : this.#accounts.byId(m.winner === 0 ? m.a : m.b)!.discord_id;
    const reason = r.counts ? "finished" : r.end === "not_ready" ? "not_joined" : "stopped";
    for (const listener of this.#listeners) {
      try {
        listener(m.id, { winner, score: [m.score_a, m.score_b], reason });
      } catch (e) {
        console.error("The bot failed to tell a result:", e);
      }
    }
  }

  history(id: number, limit: number): HistoryEntry[] {
    const rows = this.#db
      .prepare(
        `select m.*, a.name as name_a, b.name as name_b from matches m join accounts a on a.id = m.a join accounts b on b.id = m.b
         where (m.a = ? or m.b = ?) and m.ended is not null order by m.ended desc limit ?`,
      )
      .all(id, id, limit) as unknown as (MatchRow & { name_a: string; name_b: string })[];
    return rows.map((m) => {
      const me = m.a === id ? 0 : 1;
      const counts = m.end === "duels" || m.end === "connection_lost" || m.end === "side_deck_timeout";
      const change = me ? [m.rating_b, m.new_rating_b] : [m.rating_a, m.new_rating_a];
      return {
        id: m.id,
        kind: m.kind,
        format: m.format,
        opponent: me ? m.name_a : m.name_b,
        time: m.ended!,
        end: m.end!,
        result: !counts ? "void" : m.winner === null ? "draw" : m.winner === me ? "won" : "lost",
        score: me ? [m.score_b, m.score_a] : [m.score_a, m.score_b],
        ratingChange: m.rated ? Math.round(change[1]!) - Math.round(change[0]!) : null,
      };
    });
  }
}

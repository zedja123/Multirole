import { createHash, randomBytes, randomInt } from "node:crypto";
import { type Db, transaction } from "./db.ts";
import { LADDER_MATCHES, START_RATING } from "./rating.ts";

export interface Account {
  id: number;
  discord_id: string | null;
  name: string;
  created: number;
  wait_until: number;
  banned_until: number;
}

/** The rating and the record of a player in a ranking. */
export interface RankedRecord {
  rating: number;
  wins: number;
  losses: number;
  draws: number;
}

export const played = (r: RankedRecord) => r.wins + r.losses + r.draws;

interface Attempt {
  secret: string;
  state: string;
  expires: number;
  tries: number;
  discordId?: string;
  suggestedName?: string;
  code?: string;
  account?: number;
}

const ATTEMPT_TIME = 10 * 60_000;
const MAX_ATTEMPTS = 5000;
const MAX_TRIES = 5;
// Without letters and digits that look alike.
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const DELETED = "deleted player";

export const secret = () => randomBytes(24).toString("base64url");
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** Names are shown in the room, which has space for 19 UTF-16 units. */
export function cleanName(text: string): string | null {
  const name = text.normalize("NFKC").trim().replace(/ {2,}/g, " ");
  const ok = name.length >= 3 && name.length <= 19 && /^[\p{L}\p{M}\p{N} ._-]+$/u.test(name) && /[\p{L}\p{N}]/u.test(name);
  return ok && nameKey(name) !== DELETED ? name : null;
}

const nameKey = (name: string) => name.normalize("NFKC").toLowerCase();

export class Accounts {
  #db: Db;
  #now: () => number;
  /** By their public id, which is in the address of the page. */
  #attempts = new Map<string, Attempt>();

  constructor(db: Db, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  // ---------------------------------------------------------------- signing in
  // MASQPro starts an attempt and opens its page. Whoever signs in there sees a short code, and only MASQPro, which has
  // the secret of the attempt, can change it for a session. A link sent by someone else gives them nothing.

  start(): { id: string; secret: string } {
    for (const [id, a] of this.#attempts) if (a.expires < this.#now()) this.#attempts.delete(id);
    // The oldest gives way, so that nobody can stop others from signing in for long.
    if (this.#attempts.size >= MAX_ATTEMPTS) this.#attempts.delete(this.#attempts.keys().next().value!);
    const id = secret();
    const attempt = { secret: secret(), state: secret(), expires: this.#now() + ATTEMPT_TIME, tries: 0 };
    this.#attempts.set(id, attempt);
    return { id, secret: attempt.secret };
  }

  #attempt(id: string): Attempt | null {
    const a = this.#attempts.get(id);
    return a && a.expires >= this.#now() ? a : null;
  }

  /** The state for Discord, which is new each time that the page is opened. */
  newState(id: string): string | null {
    const a = this.#attempt(id);
    if (!a || a.discordId) return null;
    return (a.state = secret());
  }

  findByState(state: string): string | null {
    for (const [id, a] of this.#attempts) if (a.state === state && this.#attempt(id) && !a.discordId) return id;
    return null;
  }

  /** Discord said who it is. Returns the code or, if they have to choose a name first, the key of the form for it. */
  identify(id: string, discordId: string, suggestedName: string): { code: string } | { form: string } {
    const a = this.#attempt(id);
    if (!a || a.discordId) throw new Error("no such attempt");
    a.discordId = discordId;
    a.suggestedName = cleanName(suggestedName) ?? "";
    const account = this.byDiscord(discordId);
    // Whoever sent the link knows the state, so the form has another key.
    a.state = secret();
    return account ? { code: this.#giveCode(a, account.id) } : { form: a.state };
  }

  needsName(id: string, form: string): { suggestedName: string } | null {
    const a = this.#attempt(id);
    return a?.discordId && !a.code && a.state === form ? { suggestedName: a.suggestedName ?? "" } : null;
  }

  /** Creates the account and returns the code. */
  chooseName(id: string, form: string, text: string): { code: string } | { error: "invalid" | "taken" | "expired" } {
    const a = this.#attempt(id);
    if (!this.needsName(id, form) || !a?.discordId) return { error: "expired" };
    const name = cleanName(text);
    if (!name) return { error: "invalid" };
    // They may have done it in another window.
    let account = this.byDiscord(a.discordId)?.id;
    if (account === undefined) {
      const r = this.#db
        .prepare("insert into accounts (discord_id, name, name_key, created) values (?, ?, ?, ?) on conflict (name_key) do nothing")
        .run(a.discordId, name, nameKey(name), this.#now());
      if (!r.changes) return { error: "taken" };
      account = Number(r.lastInsertRowid);
    }
    return { code: this.#giveCode(a, account) };
  }

  #giveCode(a: Attempt, account: number): string {
    a.account = account;
    return (a.code = Array.from({ length: 6 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join(""));
  }

  /** The key of the new session. */
  finish(id: string, secretText: string, code: string): string | null {
    const a = this.#attempt(id);
    if (!a || a.secret !== secretText || !a.code || a.account === undefined) return null;
    if (code.toUpperCase().replace(/[^A-Z0-9]/g, "") !== a.code) {
      if (++a.tries >= MAX_TRIES) this.#attempts.delete(id);
      return null;
    }
    this.#attempts.delete(id);
    const key = secret();
    this.#db.prepare("insert into sessions values (?, ?, ?, ?)").run(hash(key), a.account, this.#now(), this.#now());
    return key;
  }

  // ---------------------------------------------------------------- sessions
  bySession(key: string): Account | null {
    const row = this.#db.prepare("select account, seen from sessions where key_hash = ?").get(hash(key)) as
      | { account: number; seen: number }
      | undefined;
    if (!row) return null;
    if (row.seen < this.#now() - 3600_000) this.#db.prepare("update sessions set seen = ? where key_hash = ?").run(this.#now(), hash(key));
    return this.byId(row.account);
  }

  signOut(key: string): void {
    this.#db.prepare("delete from sessions where key_hash = ?").run(hash(key));
  }

  signOutEverywhere(id: number): void {
    this.#db.prepare("delete from sessions where account = ?").run(id);
  }

  // ---------------------------------------------------------------- accounts
  byId(id: number): Account | null {
    return (this.#db.prepare("select * from accounts where id = ?").get(id) as Account | undefined) ?? null;
  }

  byDiscord(discordId: string): Account | null {
    return (this.#db.prepare("select * from accounts where discord_id = ?").get(discordId) as Account | undefined) ?? null;
  }

  byName(name: string): Account | null {
    return (this.#db.prepare("select * from accounts where name_key = ?").get(nameKey(name)) as Account | undefined) ?? null;
  }

  ban(id: number, until: number): void {
    this.#db.prepare("update accounts set banned_until = ? where id = ?").run(until, id);
  }

  /** Forgets who it was. Their matches stay, as they are also of others. */
  remove(id: number): void {
    transaction(this.#db, () => {
      this.signOutEverywhere(id);
      this.#db.prepare("update accounts set discord_id = null, name = 'Deleted player', name_key = null where id = ?").run(id);
    });
  }

  // ---------------------------------------------------------------- rankings
  record(id: number, ranking: string): RankedRecord {
    const row = this.#db.prepare("select rating, wins, losses, draws from standings where account = ? and ranking = ?").get(id, ranking);
    return (row as RankedRecord | undefined) ?? { rating: START_RATING, wins: 0, losses: 0, draws: 0 };
  }

  setRecord(id: number, ranking: string, r: RankedRecord): void {
    this.#db.prepare("insert or replace into standings values (?, ?, ?, ?, ?, ?)").run(id, ranking, r.rating, r.wins, r.losses, r.draws);
  }

  ladder(ranking: string, limit: number): (RankedRecord & { name: string })[] {
    return this.#db
      .prepare(
        `select name, rating, wins, losses, draws from standings join accounts on id = account
         where ranking = ? and wins + losses + draws >= ? and discord_id is not null order by rating desc, id limit ?`,
      )
      .all(ranking, LADDER_MATCHES, limit) as unknown as (RankedRecord & { name: string })[];
  }

  /** null until they have enough rated matches. */
  ladderPosition(id: number, ranking: string): number | null {
    const r = this.record(id, ranking);
    if (played(r) < LADDER_MATCHES) return null;
    const { n } = this.#db
      .prepare(
        `select count(*) as n from standings join accounts on id = account
         where ranking = ? and wins + losses + draws >= ? and discord_id is not null and (rating > ? or (rating = ? and id < ?))`,
      )
      .get(ranking, LADDER_MATCHES, r.rating, r.rating, id) as { n: number };
    return n + 1;
  }
}

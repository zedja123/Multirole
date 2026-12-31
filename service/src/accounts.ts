import { createHash, randomBytes, randomInt } from "node:crypto";
import { type Db, transaction } from "./db.ts";
import { LADDER_MATCHES, START_RATING } from "./rating.ts";

export interface Account {
  id: number;
  discord_id: string | null;
  /** The username of Discord, or its beginning. */
  name: string;
  created: number;
  wait_until: number;
  banned_until: number;
  /** When Discord was last asked for the name and the photo. */
  checked: number;
}

/** The rating and the record of a player in a ranking. */
export interface RankedRecord {
  rating: number;
  wins: number;
  losses: number;
  draws: number;
}

export const played = (r: RankedRecord) => r.wins + r.losses + r.draws;

/** How the code gets from the browser to MASQPro without typing: to a port of the same computer, or with a link that opens the app. */
export type WayBack = { port: number } | "app";

interface Attempt {
  secret: string;
  state: string;
  expires: number;
  tries: number;
  back?: WayBack;
  done?: boolean;
  code?: string;
  account?: number;
}

const ATTEMPT_TIME = 10 * 60_000;
const MAX_ATTEMPTS = 5000;
const MAX_TRIES = 5;
// Without letters and digits that look alike.
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export const secret = () => randomBytes(24).toString("base64url");
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** What Discord says about a user. */
export interface DiscordUser {
  id: string;
  username: string;
  /** Changes with the photo. */
  photo: string;
}

/** The room has space for 19 UTF-16 units. */
const MAX_NAME = 19;
export const MAX_DECKS = 1000;
export const MAX_DECKS_BYTES = 3 * 1024 * 1024;

/** Usernames of Discord are unique, with 2 to 32 of these characters. What is left of others can be empty. */
const cleanName = (username: string) => username.toLowerCase().replace(/[^a-z0-9._]/g, "").slice(0, MAX_NAME) || "player";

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
  // The browser can also hand over the code itself. It only goes to the device of whoever signed in, so that still holds.

  start(back?: WayBack): { id: string; secret: string } {
    for (const [id, a] of this.#attempts) if (a.expires < this.#now()) this.#attempts.delete(id);
    // The oldest gives way, so that nobody can stop others from signing in for long.
    if (this.#attempts.size >= MAX_ATTEMPTS) this.#attempts.delete(this.#attempts.keys().next().value!);
    const id = secret();
    const attempt = { secret: secret(), state: secret(), expires: this.#now() + ATTEMPT_TIME, tries: 0, back };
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
    if (!a || a.done) return null;
    return (a.state = secret());
  }

  findByState(state: string): string | null {
    for (const [id, a] of this.#attempts) if (a.state === state && this.#attempt(id) && !a.done) return id;
    return null;
  }

  /** Discord said who it is. Creates the account the first time, and returns the code. */
  identify(id: string, user: DiscordUser): { code: string; back?: WayBack; account: Account } | null {
    const a = this.#attempt(id);
    if (!a || a.done) return null;
    a.done = true;
    const account = this.#update(user);
    return { code: this.#giveCode(a, account.id), back: a.back, account };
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

  /** Creates the account, or gives it the current name of the user. */
  #update(user: DiscordUser): Account {
    return transaction(this.#db, () => {
      const id = this.byDiscord(user.id)?.id;
      const name = this.#freeName(cleanName(user.username), id);
      if (id === undefined)
        this.#db.prepare("insert into accounts (discord_id, name, name_key, created) values (?, ?, ?, ?)").run(user.id, name, nameKey(name), this.#now());
      else this.#db.prepare("update accounts set name = ?, name_key = ? where id = ?").run(name, nameKey(name), id);
      return this.byDiscord(user.id)!;
    });
  }

  /** Two long usernames can begin alike, and someone can take the old username of another. No username has a hyphen. */
  #freeName(name: string, id?: number): string {
    for (let n = 1; ; n++) {
      const end = n === 1 ? "" : `-${n}`;
      const free = name.slice(0, MAX_NAME - end.length) + end;
      const owner = this.byName(free);
      if (!owner || owner.id === id) return free;
    }
  }

  /** The current name of someone who has an account. */
  refresh(user: DiscordUser): void {
    if (this.byDiscord(user.id)) this.#update(user);
  }

  setChecked(id: number): void {
    this.#db.prepare("update accounts set checked = ? where id = ?").run(this.#now(), id);
  }

  // ---------------------------------------------------------------- decks
  decks(id: number): { name: string; content: string }[] {
    return this.#db.prepare("select name, content from decks where account = ? order by name").all(id) as { name: string; content: string }[];
  }

  /** Adds or replaces. false if the account would keep too many, and then nothing changes. */
  saveDecks(id: number, decks: { name: string; content: string }[]): boolean {
    const full = new Error();
    try {
      return transaction(this.#db, () => {
        const save = this.#db.prepare("insert or replace into decks values (?, ?, ?, ?)");
        for (const { name, content } of decks) save.run(id, name, content, this.#now());
        const { n, size } = this.#db.prepare("select count(*) as n, sum(octet_length(content)) as size from decks where account = ?").get(id) as {
          n: number;
          size: number | null;
        };
        if (n > MAX_DECKS || (size ?? 0) > MAX_DECKS_BYTES) throw full;
        return true;
      });
    } catch (e) {
      if (e === full) return false;
      throw e;
    }
  }

  // ---------------------------------------------------------------- photos
  /** The photo has a key of its own: its address tells nobody the Discord ID. A new photo has a new key. */
  photo(id: number): { key: string; source: string } | null {
    return (this.#db.prepare("select key, source from photos where account = ?").get(id) as { key: string; source: string } | undefined) ?? null;
  }

  photoImage(key: string): Uint8Array | null {
    return (this.#db.prepare("select image from photos where key = ?").get(key) as { image: Uint8Array } | undefined)?.image ?? null;
  }

  setPhoto(id: number, source: string, image: Uint8Array): void {
    // The account can be deleted while the photo is on its way.
    if (!this.byId(id)?.discord_id) return;
    this.#db.prepare("insert or replace into photos values (?, ?, ?, ?)").run(id, secret(), source, image);
  }

  ban(id: number, until: number): void {
    this.#db.prepare("update accounts set banned_until = ? where id = ?").run(until, id);
  }

  /** Forgets who it was. Their matches stay, as they are also of others. */
  remove(id: number): void {
    transaction(this.#db, () => {
      this.signOutEverywhere(id);
      this.#db.prepare("delete from photos where account = ?").run(id);
      this.#db.prepare("delete from decks where account = ?").run(id);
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

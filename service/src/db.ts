import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

// One entry for each version of the database. Never change one that was released: add another.
export const migrations = [
  `
  create table accounts (
    id integer primary key,
    discord_id text unique,
    name text not null,
    name_key text unique,
    rating real not null default 1500,
    wins integer not null default 0,
    losses integer not null default 0,
    draws integer not null default 0,
    created integer not null,
    wait_until integer not null default 0,
    banned_until integer not null default 0
  ) strict;
  create table sessions (
    key_hash text primary key,
    account integer not null references accounts (id),
    created integer not null,
    seen integer not null
  ) strict;
  create index sessions_account on sessions (account);
  create table matches (
    id text primary key,
    kind text not null check (kind in ('ranked', 'challenge')),
    format text not null,
    a integer not null references accounts (id),
    b integer not null references accounts (id),
    ticket_a text not null,
    ticket_b text not null,
    room integer,
    created integer not null,
    expires integer not null,
    ended integer,
    end text,
    winner integer,
    score_a integer not null default 0,
    score_b integer not null default 0,
    rated integer not null default 0,
    rating_a real,
    rating_b real,
    new_rating_a real,
    new_rating_b real,
    details text
  ) strict;
  create index matches_a on matches (a, created);
  create index matches_b on matches (b, created);
  create index matches_open on matches (created) where ended is null;
  `,
  // Several rankings instead of one, which had custom cards.
  `
  create table standings (
    account integer not null references accounts (id),
    ranking text not null,
    rating real not null default 1500,
    wins integer not null default 0,
    losses integer not null default 0,
    draws integer not null default 0,
    primary key (account, ranking)
  ) strict, without rowid;
  create index standings_ladder on standings (ranking, rating);
  insert into standings select id, 'custom', rating, wins, losses, draws from accounts where wins + losses + draws > 0;
  alter table accounts drop column rating;
  alter table accounts drop column wins;
  alter table accounts drop column losses;
  alter table accounts drop column draws;
  alter table matches add column ranking text;
  update matches set ranking = 'custom' where kind = 'ranked';
  `,
  // The photo of Discord, and when it was last asked for with the name.
  `
  create table photos (
    account integer primary key references accounts (id),
    key text not null unique,
    source text not null,
    image blob not null
  ) strict;
  alter table accounts add column checked integer not null default 0;
  `,
  // The ranked matches that were shown in Discord: as a video, and the replay file of each duel.
  `
  create table highlights (match text primary key references matches (id), time integer not null) strict, without rowid;
  create table posted_replays (match text not null references matches (id), duel integer not null, primary key (match, duel)) strict, without rowid;
  `,
  // The saved decks of a player, to have them on every device.
  `
  create table decks (
    account integer not null references accounts (id),
    name text not null,
    content text not null,
    updated integer not null,
    primary key (account, name)
  ) strict, without rowid;
  `,
  // The replays of the other duels that were posted in Discord, by their number.
  `
  create table posted_casual (number integer primary key) strict;
  `,
  // The casual duels that were made into a video.
  `
  create table casual_videos (number integer primary key, time integer not null) strict;
  `,
];

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("pragma journal_mode = wal; pragma synchronous = full; pragma foreign_keys = on; pragma busy_timeout = 5000");
  const { user_version: version } = db.prepare("pragma user_version").get() as { user_version: number };
  if (version > migrations.length) throw new Error("The database is from a newer version of the service");
  for (let v = version; v < migrations.length; v++) {
    transaction(db, () => {
      db.exec(migrations[v]!);
      db.exec(`pragma user_version = ${v + 1}`);
    });
  }
  return db;
}

export function transaction<T>(db: Db, work: () => T): T {
  db.exec("begin immediate");
  try {
    const result = work();
    db.exec("commit");
    return result;
  } catch (e) {
    db.exec("rollback");
    throw e;
  }
}

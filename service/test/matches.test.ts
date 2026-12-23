// Queue and ratings with a clock that the tests move.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Accounts } from "../src/accounts.ts";
import { migrations, openDb } from "../src/db.ts";
import { isOlder } from "../src/http.ts";
import { Matches } from "../src/matches.ts";
import type { MatchRequest, MatchResult } from "../src/multirole.ts";
import { rankings } from "../src/rankings.ts";
import { newRating, searchRange } from "../src/rating.ts";

const [tcg, ocg] = rankings;

async function setUp(ratings: number[]) {
  let now = 1_800_000_000_000;
  const db = openDb(":memory:");
  const accounts = new Accounts(db, () => now);
  ratings.forEach((rating, i) => {
    db.prepare("insert into accounts (id, discord_id, name, name_key, created) values (?, ?, ?, ?, 0)").run(i + 1, `d${i + 1}`, `P${i + 1}`, `p${i + 1}`);
    accounts.setRecord(i + 1, "tcg", { rating, wins: 0, losses: 0, draws: 0 });
  });
  const playing: MatchRequest[] = [];
  let results: MatchResult[] = [];
  const server = {
    fail: false,
    async create(m: MatchRequest) {
      await null;
      if (server.fail) throw new Error("down");
      return playing.push(m);
    },
    state: async () => ({ playing: playing.map((m) => m.id), results }),
    async confirm(id: string) {
      results = results.filter((r) => r.id !== id);
    },
  };
  const matches = new Matches(db, accounts, server, () => now);
  await matches.poll();
  return {
    accounts,
    matches,
    server,
    playing,
    enter: (...ids: number[]) => ids.map((id) => matches.enter(accounts.byId(id)!, tcg!)),
    enterIn: (id: number, ranking = ocg!) => matches.enter(accounts.byId(id)!, ranking),
    wait: (seconds: number, ...awake: number[]) => {
      for (; seconds > 0; seconds -= 5) {
        now += Math.min(seconds, 5) * 1000;
        for (const id of awake) matches.status(id);
      }
    },
    async end(value: Partial<MatchResult>) {
      const m = playing.shift()!;
      results.push({ id: m.id, end: "duels", counts: true, winner: 0, absent: [false, false], duels: [], decks: [], time: 0, ...value });
      await matches.poll();
    },
  };
}

test("ratings", () => {
  assert.equal(newRating(1500, 0, 1500, 1), 1520);
  assert.equal(newRating(1500, 20, 1500, 0), 1490);
  assert.equal(newRating(1500, 0, 1500, 0.5), 1500);
  assert.ok(Math.abs(newRating(1900, 20, 1500, 1) - 1901.818) < 0.001);
  assert.deepEqual([0, 14, 15, 60, 179, 180].map(searchRange), [100, 100, 150, 300, 650, Infinity]);
});

test("versions", () => {
  assert.ok(isOlder("1.0.9", "1.0.15"));
  assert.ok(isOlder("1.0", "1.0.1"));
  assert.ok(!isOlder("v1.0.15", "1.0.15"));
  assert.ok(!isOlder("1.1", "1.0.15"));
});

test("the closest rating is chosen, and the range grows", async () => {
  const t = await setUp([1500, 1590, 1530, 1900]);
  t.enter(1, 2, 3, 4);
  await t.matches.pair();
  assert.deepEqual(t.playing.map((m) => m.players.map((p) => p.name)), [["P1", "P3"]]);
  t.wait(75, 2, 4);
  await t.matches.pair();
  assert.equal(t.playing.length, 2, "310 points after 75 s");
});

test("anyone after 3 minutes", async () => {
  const t = await setUp([1000, 2500]);
  t.enter(1, 2);
  t.wait(175, 1, 2);
  await t.matches.pair();
  assert.equal(t.playing.length, 0);
  t.wait(5, 1, 2);
  await t.matches.pair();
  assert.equal(t.playing.length, 1);
});

test("a client that is gone leaves the queue", async () => {
  const t = await setUp([1500, 1500]);
  t.enter(1);
  t.wait(35);
  t.enter(2);
  await t.matches.pair();
  assert.equal(t.playing.length, 0);
  assert.equal(t.matches.waiting, 1);
});

test("without a room the players keep their place, unless they left", async () => {
  const t = await setUp([1500, 1500]);
  t.enter(1, 2);
  t.wait(20, 1, 2);
  t.server.fail = true;
  const pairing = t.matches.pair();
  t.matches.leave(2);
  await pairing;
  assert.deepEqual(t.matches.status(1), { queue: { ranking: "tcg", seconds: 20 }, match: null, playing: false });
  assert.equal(t.matches.status(2).queue, null);
  t.server.fail = false;
  t.enter(2);
  await t.matches.pair();
  assert.equal(t.playing.length, 0, "it waits before it tries again");
  t.wait(10, 1, 2);
  await t.matches.pair();
  assert.equal(t.playing.length, 1);
});

test("only 3 matches a day between the same players are rated", async () => {
  const t = await setUp([1500, 1500]);
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(t.enter(1, 2), [null, null]);
    await t.matches.pair();
    await t.end({ winner: i === 2 ? null : 0 });
  }
  const p = t.accounts.record(1, "tcg");
  assert.deepEqual([p.wins, p.losses, p.draws], [2, 0, 1]);
  assert.deepEqual(t.matches.history(1, 10).filter((m) => m.ratingChange === null).length, 1);
  t.wait(24 * 3600);
  t.enter(2, 1);
  await t.matches.pair();
  await t.end({ winner: 1 });
  assert.equal(t.accounts.record(1, "tcg").wins, 3);
  assert.equal(Math.round(t.accounts.record(1, "tcg").rating + t.accounts.record(2, "tcg").rating), 3000);
});

test("only a match that nobody came to makes the absent wait", async () => {
  const t = await setUp([1500, 1500]);
  for (const end of ["core_crashed", "server_stopped"] as const) {
    t.enter(1, 2);
    await t.matches.pair();
    await t.end({ end, counts: false, winner: null, absent: [true, true] });
    assert.deepEqual(t.enter(1, 2), [null, null]);
    t.matches.leave(1);
    t.matches.leave(2);
  }
  t.enter(1, 2);
  await t.matches.pair();
  await t.end({ end: "not_ready", counts: false, winner: null, absent: [true, false] });
  assert.deepEqual(t.enter(1, 2), ["wait", null]);
  t.wait(300);
  assert.deepEqual(t.enter(1), [null]);
  t.accounts.ban(1, 9e15);
  assert.deepEqual(t.enter(1), ["banned"]);
});

test("each ranking has its own queue, ratings and ladder", async () => {
  const t = await setUp([1500, 1500, 1500]);
  t.enter(1, 2);
  t.enterIn(2);
  t.enterIn(3);
  await t.matches.pair();
  assert.deepEqual(t.playing.map((m) => [m.settings.banlist, m.settings.allowed, ...m.players.map((p) => p.name)]), [["OCG", 0, "P2", "P3"]]);
  assert.equal(t.matches.status(1).queue?.ranking, "tcg");
  await t.end({ winner: 1 });
  assert.deepEqual([2, 3].map((id) => t.accounts.record(id, "ocg").rating), [1480, 1520]);
  assert.deepEqual([2, 3].map((id) => t.accounts.record(id, "tcg").rating), [1500, 1500]);
  // The limit of rated matches between the same players counts for each ranking.
  for (let i = 0; i < 3; i++) {
    t.enterIn(2);
    t.enterIn(3);
    await t.matches.pair();
    await t.end({ winner: i ? 1 : 0 });
  }
  t.matches.leave(1);
  t.enter(2, 3);
  await t.matches.pair();
  await t.end({ winner: 0 });
  assert.equal(t.accounts.record(3, "ocg").wins, 2);
  assert.equal(t.accounts.record(2, "tcg").wins, 1);
  t.accounts.setRecord(1, "ocg", { rating: 1510, wins: 10, losses: 0, draws: 0 });
  t.accounts.setRecord(3, "ocg", { rating: 1560, wins: 10, losses: 0, draws: 0 });
  assert.deepEqual(t.accounts.ladder("ocg", 5).map((p) => p.name), ["P3", "P1"]);
  assert.deepEqual([1, 2, 3].map((id) => t.accounts.ladderPosition(id, "ocg")), [2, null, 1]);
  assert.deepEqual(t.accounts.ladder("tcg", 5), []);
});

test("the rating of the only ranking of before is kept", () => {
  const path = join(mkdtempSync(join(tmpdir(), "db-")), "old.db");
  const old = new DatabaseSync(path);
  old.exec(migrations[0]!);
  old.exec(`pragma user_version = 1;
    insert into accounts (id, discord_id, name, name_key, rating, wins, created) values (1, 'd', 'Ana', 'ana', 1520, 1, 0), (2, 'e', 'Bia', 'bia', 1500, 0, 0);
    insert into matches (id, kind, format, a, b, ticket_a, ticket_b, created, expires) values ('m', 'ranked', 'Ranked', 1, 2, '', '', 0, 0)`);
  old.close();
  const db = openDb(path);
  const accounts = new Accounts(db);
  assert.deepEqual({ ...accounts.record(1, "custom") }, { rating: 1520, wins: 1, losses: 0, draws: 0 });
  assert.equal(accounts.record(1, "tcg").rating, 1500);
  assert.equal(accounts.byName("ana")!.discord_id, "d");
  assert.equal((db.prepare("select ranking from matches").get() as { ranking: string }).ranking, "custom");
  db.close();
});

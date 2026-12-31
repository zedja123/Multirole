import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { openDb } from "../src/db.ts";
import { Highlights } from "../src/highlights.ts";

const folder = mkdtempSync(join(tmpdir(), "highlights-"));
after(() => rmSync(folder, { recursive: true, force: true }));
writeFileSync(join(folder, "1.yrpX"), "one");
writeFileSync(join(folder, "2.yrpX"), "two");

const HOUR = 3600_000;

function setup() {
  const db = openDb(":memory:");
  const account = db.prepare("insert into accounts (id, discord_id, name, name_key, created) values (?, ?, ?, ?, 0)");
  account.run(1, "11", "Ana", "ana");
  account.run(2, "22", "Bruno", "bruno");
  account.run(3, null, "Deleted player", null);
  let now = 100 * HOUR;
  let quiet = true;
  const highlights = new Highlights(db, folder, () => quiet, () => now);
  function match(id: string, replay: number, rating: number, { b = 2, turns = 9, kind = "ranked", ended = now - HOUR } = {}) {
    const details = JSON.stringify({ duels: [{ winner: 1, reason: "won", replay, turns }] });
    db.prepare(
      `insert into matches (id, kind, ranking, format, a, b, ticket_a, ticket_b, created, expires, ended, end, winner, score_a, score_b,
       rating_a, rating_b, details) values (?, ?, 'tcg', 'TCG', 1, ?, 'x', 'y', 0, 0, ?, 'duels', 1, 0, 1, ?, ?, ?)`,
    ).run(id, kind, b, ended, rating, rating, details);
  }
  return { highlights, match, later: (ms: number) => (now += ms), busy: () => (quiet = false) };
}

test("the best duel of the day, with the winner first, one in 8 hours", () => {
  const { highlights, match, later } = setup();
  match("low", 1, 1400);
  match("high", 2, 1700);
  const first = highlights.next()!;
  assert.equal(first.match, "high");
  assert.deepEqual(first.players, ["Bruno", "Ana"]);
  assert.deepEqual(first.score, [1, 0]);
  assert.equal(Buffer.from(first.replay).toString(), "two");
  highlights.take("high");
  later(7 * HOUR);
  assert.equal(highlights.next(), null);
  later(2 * HOUR);
  assert.equal(highlights.next()!.match, "low");
});

test("what is not shown", () => {
  const { highlights, match } = setup();
  match("challenge", 1, 1500, { kind: "challenge" });
  match("deleted", 1, 1500, { b: 3 });
  match("short", 1, 1500, { turns: 2 });
  match("no file", 99, 1500);
  match("old", 1, 1500, { ended: 0 });
  assert.equal(highlights.next(), null);
});

test("the file of every ranked duel, once", () => {
  const { highlights, match, busy } = setup();
  match("m", 1, 1500);
  match("challenge", 2, 1500, { kind: "challenge" });
  busy();
  const [file, ...more] = highlights.replays();
  assert.equal(more.length, 0);
  assert.deepEqual([file!.match, file!.duel, file!.number, file!.winner], ["m", 1, 1, "Bruno"]);
  highlights.posted("m", 1);
  assert.deepEqual(highlights.replays(), []);
});

test("the other replays of the last day, once, without those of ranked matches", () => {
  const { highlights, match } = setup();
  // Replay 1 is of the ranked match, 2 of no match.
  match("m", 1, 1500);
  for (const n of [1, 2]) utimesSync(join(folder, `${n}.yrpX`), 99 * 3600, 99 * 3600);
  assert.deepEqual(highlights.casual().map((r) => [r.number, r.bot]), [[2, false]]);
  highlights.postedCasual(2);
  assert.deepEqual(highlights.casual(), []);
});

test("a casual duel is made into a video, the newest first, once", () => {
  const { highlights, match } = setup();
  match("m", 1, 1500);
  utimesSync(join(folder, "2.yrpX"), 99 * 3600, 99 * 3600);
  assert.equal(highlights.casualVideo()?.number, 2);
  highlights.takeCasual(2);
  assert.equal(highlights.casualVideo(), null);
});

test("nothing while people play", () => {
  const { highlights, match, busy } = setup();
  match("m", 1, 1500);
  busy();
  assert.equal(highlights.next(), null);
});

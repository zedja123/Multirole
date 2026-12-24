import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { Rulings, RulingsUnavailable } from "../src/rulings.ts";
import { RulingsSite } from "./rulings-site.ts";

const NAMES = "/data/idx/card/name/en";
let site: RulingsSite;
let folder: string;
let now = 0;
let open: Rulings[];

function rulings(): Rulings {
  const made = new Rulings({ url: site.url, cache: join(folder, "rulings.db"), gapMs: 0, now: () => now });
  open.push(made);
  return made;
}

beforeEach(async () => {
  site = new RulingsSite();
  await site.start();
  folder = mkdtempSync(join(tmpdir(), "rulings-"));
  now = 1_000_000_000_000;
  open = [];
});

afterEach(async () => {
  for (const each of open) each.close();
  await site.stop();
  rmSync(folder, { recursive: true });
});

test("finds cards by their names, the closest first", async () => {
  const cards = rulings();
  const names = async (text: string) => (await cards.search(text, 25)).map(({ name }) => name);
  assert.deepEqual(await names("drain"), ["Drain Shield", "Skill Drain", "Skill Drainer"]);
  assert.deepEqual(await names("skill drain"), ["Skill Drain", "Skill Drainer"]);
  assert.deepEqual(await names("cafe star"), ["Café *Star*"]);
  assert.deepEqual(await names(" - "), []);
  assert.deepEqual(await names("only a skill"), []);
  assert.equal((await cards.card("SKILL DRAIN"))?.id, 5740);
  assert.equal((await cards.card("chalice"))?.id, 8000);
  assert.equal(await cards.card("skill"), null);
  assert.equal((await cards.card("Destiny Draw"))?.id, 6950);
  assert.deepEqual(site.requests, [NAMES]);
});

test("finds the rulings of one card and of two together", async () => {
  const cards = rulings();
  assert.deepEqual(await cards.about([5740]), [7, 6, 5, 4, 3, 2, 1]);
  assert.deepEqual(await cards.about([5740, 8000]), [7]);
  assert.deepEqual(await cards.about([6000]), []);
  assert.deepEqual(await cards.about([1234]), []);
});

test("reads a ruling with its notes", async () => {
  const cards = rulings();
  const ruling = (await cards.ruling(7))!;
  assert.equal(ruling.question, 'Is "Skill Drain" right in case 7?');
  assert.equal(ruling.date, "2024-05-01");
  assert.deepEqual(ruling.notes, ['May differ in the TCG: "Forbidden Chalice" has another text.']);
  assert.match((await cards.ruling(8))!.notes[0]!, /Not translated/);
  assert.equal(await cards.ruling(999), null);
});

test("asks for each file once, also at the same time and after a restart", async () => {
  await Promise.all([rulings().ruling(1), open[0]!.ruling(1), open[0]!.ruling(1)]);
  await rulings().ruling(1);
  assert.deepEqual(site.requests.sort(), [NAMES, "/data/qa/1"].sort());
});

test("once a day, asks what changed and reads only that again", async () => {
  const cards = rulings();
  await cards.ruling(1);
  await cards.ruling(2);
  site.requests = [];
  site.files["/manifest/10"] = { data: { qa: { 1: 1 } } };
  site.revision = 11;
  now += 86_400_000;
  await Promise.all([cards.ruling(1), cards.ruling(2)]);
  assert.deepEqual(site.requests, ["/manifest/10", "/data/qa/1"]);
  site.requests = [];
  site.files["/manifest/11"] = { data: { idx: { card: { name: { en: 1 } } } } };
  site.files[NAMES] = { "New Card": [1] };
  now += 86_400_000;
  assert.equal((await cards.card("New Card"))?.id, 1);
  assert.deepEqual(site.requests, ["/manifest/11", NAMES]);
});

test("without the site, uses what it has and says so for the rest", async (t: TestContext) => {
  const cards = rulings();
  await cards.ruling(1);
  site.down = true;
  now += 86_400_000;
  t.mock.method(console, "error", () => {});
  assert.equal((await cards.ruling(1))?.id, 1);
  await assert.rejects(cards.ruling(2), RulingsUnavailable);
  // A failure is not kept.
  site.down = false;
  assert.equal((await cards.ruling(2))?.id, 2);
});

test("does not let a flood of questions reach the site", async () => {
  const cards = rulings();
  const results = await Promise.allSettled(Array.from({ length: 100 }, (_, i) => cards.about([i + 1])));
  const refused = results.filter(({ status }) => status === "rejected");
  assert.ok(refused.length >= 50 && refused.length < 100, String(refused.length));
  assert.ok(site.requests.length <= 40);
});

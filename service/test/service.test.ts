// The whole service against stand-ins for Discord and Multirole on this machine.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { type BackendError, type ChallengeResult } from "../src/bot-backend.ts";
import { loadConfig } from "../src/config.ts";
import { startService, type Service } from "../src/service.ts";

const folder = mkdtempSync(join(tmpdir(), "service-"));
const listen = (s: Server) => new Promise<string>((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
const until = async <T>(what: () => T | Promise<T>): Promise<NonNullable<T>> => {
  for (let i = 0; i < 150; i++) {
    const value = await what();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("It did not happen");
};

// Discord: the code is the id of the user.
const discord = createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  const form = new URLSearchParams(body);
  if (req.url === "/api/oauth2/token") {
    const ok = form.get("client_secret") === "shh" && form.get("redirect_uri") === "http://public/signin/callback";
    return res.writeHead(ok ? 200 : 401).end(JSON.stringify({ access_token: form.get("code") }));
  }
  const id = req.headers.authorization!.slice(7);
  res.end(JSON.stringify({ id, username: `user${id}`, global_name: null }));
});

// Multirole.
const rooms = new Map<string, any>();
let results: any[] = [];
let refuse = false;
const multirole = createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  const answer = (status: number, value: unknown) => res.writeHead(status).end(JSON.stringify(value));
  if (req.headers.authorization !== "Bearer key") return answer(401, { error: "key" });
  if (refuse) return answer(503, { error: "stopped" });
  if (req.method === "POST") {
    const m = JSON.parse(body);
    rooms.set(m.id, m);
    return answer(200, { room: rooms.size });
  }
  if (req.method === "DELETE") {
    results = results.filter((r) => !req.url!.endsWith(r.id));
    return answer(200, {});
  }
  answer(200, { boot: "x", playing: [...rooms.keys()], results });
});
function end(id: string, value: object) {
  rooms.delete(id);
  results.push({ id, end: "duels", counts: true, winner: 0, absent: [false, false], duels: [], decks: [], time: 0, ...value });
}

let service: Service;
let url: string;
let env: NodeJS.ProcessEnv;
before(async () => {
  writeFileSync(join(folder, "key"), "key\n");
  env = {
    PORT: "0",
    SERVICE_ENV: "/nowhere",
    MATCH_API_KEY_FILE: join(folder, "key"),
    DATABASE: join(folder, "data/service.db"),
    PUBLIC_URL: "http://public/",
    DISCORD_APP_ID: "1",
    DISCORD_CLIENT_SECRET: "shh",
    DISCORD_URL: await listen(discord),
    MULTIROLE_URL: await listen(multirole),
    MIN_VERSION: "1.0.15",
    CARDS_REPO: "",
  };
  await start();
});
async function start() {
  service = await startService({ ...loadConfig(env), port: 0 });
  url = `http://127.0.0.1:${service.port}`;
  await until(() => service.matches.serverUp);
}
after(async () => {
  await service.stop();
  discord.close();
  multirole.close();
  rmSync(folder, { recursive: true });
});

async function api(method: string, path: string, key?: string, body?: unknown, from = "test"): Promise<{ status: number; body: any }> {
  const r = await fetch(url + path, {
    method,
    headers: { "x-forwarded-for": from, ...(key ? { authorization: `Bearer ${key}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: await r.json() };
}
const codeOf = (page: string) => /class="code">(\w+)</.exec(page)?.[1];
const web = (path: string, init?: RequestInit) => fetch(url + path, { redirect: "manual", ...init, headers: { "x-forwarded-for": String(Math.random()) } });

async function openDiscord(page: string) {
  const r = await web(new URL(page).pathname);
  assert.equal(r.status, 302);
  const to = new URL(r.headers.get("location")!);
  assert.equal(to.searchParams.get("scope"), "identify");
  return to.searchParams.get("state")!;
}
async function signIn(discordId: string, name?: string): Promise<string> {
  const { body: attempt } = await api("POST", "/v1/signin", undefined, undefined, discordId);
  const state = await openDiscord(attempt.url);
  let page = await (await web(`/signin/callback?code=${discordId}&state=${state}`)).text();
  if (name) {
    const form = /name="form" value="([\w-]+)"/.exec(page)![1]!;
    page = await (await web("/signin/name", { method: "POST", body: new URLSearchParams({ id: attempt.id, form, name }) })).text();
  }
  const done = await api("POST", "/v1/signin/finish", undefined, { id: attempt.id, secret: attempt.secret, code: codeOf(page) });
  assert.equal(done.status, 200);
  return done.body.token;
}
const enter = (key: string, rankings: unknown = ["tcg"], cards = "") => api("POST", "/v1/queue", key, { version: "1.0.15", cards, rankings });
const nothing = { rating: 1500, wins: 0, losses: 0, draws: 0, ladderPosition: null };
const tcg = async (key: string) => (await api("GET", "/v1/me", key)).body.rankings[0];
const status = async (key: string) => (await api("GET", "/v1/status", key)).body;

let ana: string, bia: string;

test("a new player signs in, and the key works after a restart", async () => {
  ana = await signIn("11", "Ana");
  bia = await signIn("22", "Bia 3");
  await service.stop();
  await start();
  const { status, body } = await api("GET", "/v1/me", ana);
  assert.equal(status, 200);
  assert.deepEqual(body, {
    name: "Ana",
    rankings: [
      { id: "tcg", name: "TCG", ...nothing },
      { id: "ocg", name: "OCG", ...nothing },
      { id: "custom", name: "TCG + OCG + Custom", ...nothing },
    ],
  });
  assert.equal((await api("GET", "/v1/me", "nonsense")).status, 401);
});

test("whoever sends a sign-in link gets nothing", async () => {
  const { body: attempt } = await api("POST", "/v1/signin");
  const state = await openDiscord(attempt.url);
  // The victim opens it. The sender knows the id, the secret and the state, but not the code nor the key of the form.
  const page = await (await web(`/signin/callback?code=99&state=${state}`)).text();
  assert.match(page, /Choose your name/);
  const form = await web("/signin/name", { method: "POST", body: new URLSearchParams({ id: attempt.id, form: state, name: "Thief" }) });
  assert.equal(form.status, 410);
  assert.equal((await web(`/signin/callback?code=98&state=${state}`)).status, 410);
  assert.equal((await web(new URL(attempt.url).pathname)).status, 410);
  assert.equal(await service.backend.profile("99"), null);
});

test("a code can be tried 5 times, and works once", async () => {
  const { body: attempt } = await api("POST", "/v1/signin");
  const code = codeOf(await (await web(`/signin/callback?code=11&state=${await openDiscord(attempt.url)}`)).text())!;
  const finish = (c: string, secret = attempt.secret) => api("POST", "/v1/signin/finish", undefined, { id: attempt.id, secret, code: c });
  assert.equal((await finish(code, "other")).status, 403);
  for (let i = 0; i < 5; i++) assert.equal((await finish("AAAAAA")).status, 403);
  assert.equal((await finish(code)).status, 403);
});

test("names are unique and safe to show", async () => {
  const { body: attempt } = await api("POST", "/v1/signin");
  const page = await (await web(`/signin/callback?code=77&state=${await openDiscord(attempt.url)}`)).text();
  const form = /name="form" value="([\w-]+)"/.exec(page)![1]!;
  const choose = (name: string) => web("/signin/name", { method: "POST", body: new URLSearchParams({ id: attempt.id, form, name }) });
  for (const name of ["ANA", "<b>x</b>", "ab", "x".repeat(20), "Deleted player", "a\u202eb c"]) {
    const r = await choose(name);
    assert.equal(r.status, 422, name);
    assert.doesNotMatch(await r.text(), /<b>/);
  }
});

test("clients that are too old are refused", async () => {
  assert.equal((await api("POST", "/v1/queue", ana, { version: "1.0.9", cards: "", rankings: ["tcg"] })).body.error, "old_version");
  assert.equal((await enter(ana, ["tcg", "chess"])).body.error, "no_such_ranking");
  for (const wrong of [[], "tcg", null, Array(9).fill("tcg")]) assert.equal((await enter(ana, wrong)).status, 400);
  assert.equal((await api("GET", "/v1/ladder?ranking=ocg")).status, 200);
  assert.equal((await api("GET", "/v1/ladder")).status, 400);
});

async function rankedMatch(): Promise<string> {
  assert.equal((await enter(ana)).status, 200);
  assert.equal((await enter(bia)).status, 200);
  const a = await until(async () => (await status(ana)).match);
  const b = (await status(bia)).match;
  assert.equal(a.id, b.id);
  assert.equal(a.opponent, "Bia 3");
  assert.equal(a.kind, "ranked");
  assert.notEqual(a.ticket, b.ticket);
  assert.equal(a.ticket.length, 19);
  assert.equal(a.host, "public");
  const room = rooms.get(a.id);
  assert.deepEqual(room.players[0], { name: "Ana", ticket: a.ticket });
  assert.equal(room.options.bestOf, 3);
  assert.equal(room.options.prerelease, false);
  assert.deepEqual([room.options.banlist, room.options.allowed, a.format, a.opponentRating], ["TCG", 1, "TCG", (await tcg(bia)).rating]);
  return a.id;
}

test("a ranked match changes the ratings once, even if the result comes twice", async () => {
  const id = await rankedMatch();
  assert.equal((await enter(ana)).body.error, "busy");
  assert.equal((await api("DELETE", "/v1/me", ana)).body.error, "busy");
  end(id, { winner: 0, duels: [{ winner: 0 }, { winner: 1 }, { winner: 0 }] });
  const again = { ...results[0] };
  await until(async () => !(await status(ana)).playing);
  results.push(again);
  await until(() => !results.length);
  assert.deepEqual((await status(ana)).profile.rankings[0], { ...nothing, id: "tcg", name: "TCG", rating: 1520, wins: 1 });
  assert.equal((await status(ana)).profile.rankings[2].rating, 1500);
  assert.equal((await tcg(bia)).rating, 1480);
  const { matches } = (await api("GET", "/v1/history", bia)).body;
  assert.equal(matches.length, 1);
  assert.deepEqual(matches[0].score, [1, 2]);
  assert.equal(matches[0].result, "lost");
  assert.equal(matches[0].ratingChange, -20);
});

test("matches that do not count, and matches lost by the server", async () => {
  end(await rankedMatch(), { end: "not_ready", counts: false, winner: null, absent: [false, true] });
  await until(async () => !(await status(ana)).playing);
  assert.equal((await enter(bia)).body.error, "wait");
  assert.ok((await status(bia)).wait > 290);
  assert.equal((await status(ana)).wait, 0);
  assert.equal((await tcg(ana)).rating, 1520);
});

test("a player who stops asking leaves the queue; a server that is down gives no matches", async () => {
  await enter(ana);
  assert.equal((await status(ana)).queue.seconds, 0);
  await api("DELETE", "/v1/queue", ana);
  assert.equal((await status(ana)).queue, null);
  refuse = true;
  await until(() => !service.matches.serverUp);
  assert.equal((await enter(ana)).body.error, "server_down");
  await assert.rejects(challenge("11", "22"), (e: BackendError) => e.code === "server_down");
  assert.equal((await status(ana)).playing, false);
  refuse = false;
  await until(() => service.matches.serverUp);
});

const challenge = (a: string, b: string) =>
  service.backend.createChallengeRoom({ players: [a, b], format: "TCG", bestOf: 1, settings: { banlist: "TCG", allowed: 1, duelFlags: 5n, deck: { main: [40, 60] } } });

test("a challenge is not rated, and the bot hears how it ended", async () => {
  const heard: [string, ChallengeResult][] = [];
  service.backend.onChallengeEnd((id, r) => heard.push([id, r]));
  await assert.rejects(challenge("11", "404"), (e: BackendError) => e.code === "no_account" && e.discordIds[0] === "404");
  const { id, joinUrl } = await challenge("11", "22");
  assert.equal(joinUrl, `http://public/join/${id}`);
  assert.equal(rooms.get(id).options.duelFlags, 5);
  assert.deepEqual(rooms.get(id).options.main, [40, 60]);
  const { match } = await status(bia);
  assert.deepEqual([match.kind, match.format, match.opponent, match.opponentRating], ["challenge", "TCG", "Ana", null]);
  await assert.rejects(challenge("22", "11"), (e: BackendError) => e.code === "busy" && e.discordIds.length === 2);
  end(id, { winner: 1, duels: [{ winner: 1 }] });
  await until(() => heard.length);
  assert.deepEqual(heard[0], [id, { winner: "22", score: [0, 1], reason: "finished" }]);
  // A match that the server no longer knows.
  const second = await challenge("11", "22");
  rooms.delete(second.id);
  await until(() => heard.length > 1);
  assert.deepEqual(heard[1], [second.id, { winner: null, score: [0, 0], reason: "stopped" }]);
  assert.equal((await tcg(ana)).rating, 1520);
});

test("pages and health", async () => {
  assert.equal(await (await web("/health")).text(), "ok\n");
  for (const path of ["/", "/privacy", "/join/abc"]) assert.equal((await web(path)).status, 200);
  assert.equal((await web("/nothing")).status, 404);
  assert.equal((await api("GET", "/v1/nothing")).status, 404);
  assert.equal((await fetch(`${url}/v1/signin/finish`, { method: "POST", body: "x".repeat(5000) })).status, 413);
});

test("signing out and deleting the account", async () => {
  const second = await signIn("11");
  await api("POST", "/v1/signout", second);
  assert.equal((await api("GET", "/v1/me", second)).status, 401);
  assert.equal((await api("DELETE", "/v1/me", ana)).status, 200);
  assert.equal((await api("GET", "/v1/me", ana)).status, 401);
  assert.equal(await service.backend.profile("11"), null);
  assert.equal((await api("GET", "/v1/history", bia)).body.matches[0].opponent, "Deleted player");
  assert.equal((await tcg(await signIn("11", "Ana"))).rating, 1500);
});

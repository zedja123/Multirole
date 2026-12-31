// The whole service against stand-ins for Discord and Multirole on this machine.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

// Discord: the code is the id of the user, and a photo says its address after the first bytes of a PNG.
const users = new Map<string, { username: string; avatar: string | null }>();
const discord = createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  const form = new URLSearchParams(body);
  if (req.url === "/api/oauth2/token") {
    const ok = form.get("client_secret") === "shh" && form.get("redirect_uri") === "http://public/signin/callback";
    return res.writeHead(ok ? 200 : 401).end(JSON.stringify({ access_token: form.get("code") }));
  }
  if (/^\/(embed\/)?avatars\//.test(req.url!))
    return req.url!.includes("broken") ? res.writeHead(404).end() : res.end(Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.from(req.url!)]));
  const [kind, key] = req.headers.authorization!.split(" ") as [string, string];
  const id = kind === "Bot" && key === "bot" ? req.url!.split("/").at(-1)! : key;
  res.end(JSON.stringify({ id, ...(users.get(id) ?? { username: `user${id}`, avatar: null }) }));
});

// Multirole.
const rooms = new Map<string, any>();
let results: any[] = [];
let refuse = false;
const invitations: { name: string; ticket: string; boss: boolean }[] = [];
const multirole = createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  const answer = (status: number, value: unknown) => res.writeHead(status).end(JSON.stringify(value));
  if (req.headers.authorization !== "Bearer key") return answer(401, { error: "key" });
  if (refuse) return answer(503, { error: "stopped" });
  const room = /^\/v1\/rooms\/(\d+)\/(\w+)$/.exec(req.url!);
  if (room) {
    const { host, decks, spares, ...invitation } = JSON.parse(body);
    if (host !== "ana" || room[1] === "404") return answer(404, { error: "not_host" });
    if (room[1] === "409") return answer(409, { error: "no_bots_here" });
    if (room[2] === "decks") return answer(200, { decks: decks.map((d: any) => (d.boss ? { main: d.main, side: d.side } : d.main.length < 40 ? null : { main: [...d.main.slice(1), ...spares], side: d.side })) });
    if (room[1] === "2") return answer(409, { error: "room_full" });
    invitations.push(invitation);
    return answer(200, {});
  }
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

// The bots.
const games: any[] = [];
let full = false;
const bots = createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  if (req.url === "/bots") return res.end(JSON.stringify({ bots: [["boss", 41], ["sky-striker", 40], ["small", 39]].map(([id, n]) => ({ id, name: `The ${id}`, main: Array(n).fill(1), side: [2], boss: id === "boss" })), spares: [3] }));
  if (full) return res.writeHead(503).end("{}");
  games.push(JSON.parse(body));
  res.end("{}");
});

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
    BOTS_URL: await listen(bots),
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
  bots.close();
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
async function signIn(discordId: string, username: string, avatar: string | null = null): Promise<string> {
  users.set(discordId, { username, avatar });
  const { body: attempt } = await api("POST", "/v1/signin", undefined, undefined, discordId);
  const state = await openDiscord(attempt.url);
  const page = await (await web(`/signin/callback?code=${discordId}&state=${state}`)).text();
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
  ana = await signIn("11", "ana");
  bia = await signIn("22", "bia_3");
  await service.stop();
  await start();
  const { status, body } = await api("GET", "/v1/me", ana);
  assert.equal(status, 200);
  assert.deepEqual(body, {
    name: "ana",
    rankings: [
      { id: "tcg", name: "TCG", ...nothing },
      { id: "ocg", name: "OCG", ...nothing },
      { id: "custom", name: "TCG + OCG + Custom", ...nothing },
      { id: "genesys", name: "Genesys", ...nothing },
    ],
  });
  assert.equal((await api("GET", "/v1/me", "nonsense")).status, 401);
});

test("whoever sends a sign-in link gets nothing", async () => {
  const { body: attempt } = await api("POST", "/v1/signin");
  const state = await openDiscord(attempt.url);
  // The victim opens it. The sender knows the id, the secret and the state, but not the code.
  const page = await (await web(`/signin/callback?code=99&state=${state}`)).text();
  assert.ok(codeOf(page));
  assert.equal((await web(`/signin/callback?code=98&state=${state}`)).status, 410);
  assert.equal((await web(new URL(attempt.url).pathname)).status, 410);
  assert.equal((await api("POST", "/v1/signin/finish", undefined, { id: attempt.id, secret: attempt.secret, code: "" })).status, 403);
});

test("the browser hands the code to MASQPro on the same computer", async () => {
  const { body: attempt } = await api("POST", "/v1/signin", undefined, { port: 45678 });
  assert.equal(attempt.automatic, true);
  const r = await web(`/signin/callback?code=11&state=${await openDiscord(attempt.url)}`);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  const to = new URL(r.headers.get("location")!);
  assert.equal(to.origin, "http://127.0.0.1:45678");
  assert.equal(to.searchParams.get("id"), attempt.id);
  assert.ok(!to.href.includes(attempt.secret));
  const finish = (secret: string) => api("POST", "/v1/signin/finish", undefined, { id: attempt.id, secret, code: to.searchParams.get("code") });
  assert.equal((await finish("other")).status, 403);
  assert.equal((await finish(attempt.secret)).status, 200);
  assert.equal((await web("/signin/done")).status, 200);
});

test("a phone gets a link that opens the app, and the code", async () => {
  const { body: attempt } = await api("POST", "/v1/signin", undefined, { app: true });
  const page = await (await web(`/signin/callback?code=11&state=${await openDiscord(attempt.url)}`)).text();
  const link = new URL(/href="(masqpro:[^"]+)"/.exec(page)![1]!.replaceAll("&amp;", "&"));
  assert.equal(link.searchParams.get("id"), attempt.id);
  assert.equal(link.searchParams.get("code"), codeOf(page));
  assert.ok(!page.includes(attempt.secret));
});

test("the browser is only ever sent to a port of a player's computer", async () => {
  for (const sent of [undefined, {}, { port: 80 }, { port: 70000 }, { port: 4000.5 }, { port: "4000@example.com" }]) {
    const { body: attempt } = await api("POST", "/v1/signin", undefined, sent, String(Math.random()));
    assert.equal(attempt.automatic, false);
    const r = await web(`/signin/callback?code=11&state=${await openDiscord(attempt.url)}`);
    assert.equal(r.status, 200);
    assert.ok(codeOf(await r.text()));
  }
});

test("a code can be tried 5 times, and works once", async () => {
  const { body: attempt } = await api("POST", "/v1/signin");
  const code = codeOf(await (await web(`/signin/callback?code=11&state=${await openDiscord(attempt.url)}`)).text())!;
  const finish = (c: string, secret = attempt.secret) => api("POST", "/v1/signin/finish", undefined, { id: attempt.id, secret, code: c });
  assert.equal((await finish(code, "other")).status, 403);
  for (let i = 0; i < 5; i++) assert.equal((await finish("AAAAAA")).status, 403);
  assert.equal((await finish(code)).status, 403);
});

test("the name is the username of Discord, and nobody else has it", async () => {
  const nameOf = async (key: string) => (await api("GET", "/v1/me", key)).body.name;
  const long = "a_very_long_username_";
  const [first, second] = [await signIn("71", `${long}1`), await signIn("72", `${long}2`)];
  assert.equal(await nameOf(first), "a_very_long_usernam");
  assert.equal(await nameOf(second), "a_very_long_usern-2");
  // Someone else takes a username that was left. Its first owner has another one when they come back.
  await signIn("73", "bob");
  const taker = await signIn("74", "bob");
  assert.equal(await nameOf(taker), "bob-2");
  await signIn("73", "bobby");
  await signIn("74", "bob");
  assert.equal(await nameOf(taker), "bob");
  assert.equal(await nameOf(await signIn("75", "<b>\u202e")), "b");
  assert.equal(await nameOf(await signIn("76", "\u540d")), "player");
});

test("the photo has an address without the Discord ID, and a new one when it changes", async () => {
  const key = await signIn("81", "photo", "first");
  const photoOf = () => until(async () => (await status(key)).profile.photo);
  const read = async (photo: string) => {
    const r = await fetch(`${url}/v1/photos/${photo}`);
    return [r.status, r.headers.get("content-type"), Buffer.from(await r.arrayBuffer()).subarray(8).toString()];
  };
  const first = await photoOf();
  assert.deepEqual(await read(first), [200, "image/png", "/avatars/81/first.png?size=128"]);
  await signIn("81", "photo", "first");
  await signIn("81", "photo", "broken");
  assert.equal(await photoOf(), first);
  await signIn("81", "photo", "second");
  await until(async () => (await photoOf()) !== first);
  assert.equal((await read(first))[0], 404);
  await signIn("81", "photo");
  await until(async () => (await read(await photoOf()))[2] === "/embed/avatars/0.png");
  const last = await photoOf();
  await api("DELETE", "/v1/me", key);
  assert.equal((await read(last))[0], 404);
});

test("the pass for the game server says who the player is", async () => {
  const { pass, profile } = await status(ana);
  assert.deepEqual([pass.host, pass.port, pass.seconds], ["public", 7911, 120]);
  const [contents, signature] = pass.text.split(".");
  assert.equal(signature, createHmac("sha256", "key").update(`pass:${contents}`).digest("base64url"));
  const [end, photo, name] = Buffer.from(contents, "base64url").toString().split("\n");
  assert.ok(Math.abs(Number(end) - Date.now() / 1000 - 120) < 5);
  assert.deepEqual([photo, name], [profile.photo, "ana"]);
});

test("the bot reads the name and the photo again after a day", async () => {
  await service.stop();
  env.DISCORD_BOT_TOKEN = "bot";
  await start();
  const key = await signIn("91", "before", "one");
  const { photo } = (await until(async () => ((await status(key)).profile.photo ? await status(key) : null))).profile;
  users.set("91", { username: "after", avatar: "two" });
  assert.equal((await status(key)).profile.name, "before");
  const db = new DatabaseSync(env.DATABASE!);
  db.exec("update accounts set checked = 0 where discord_id = '91'");
  db.close();
  await until(async () => (await status(key)).profile.name === "after");
  await until(async () => (await status(key)).profile.photo !== photo);
  delete env.DISCORD_BOT_TOKEN;
  await service.stop();
  await start();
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
  assert.equal(a.opponent, "bia_3");
  assert.equal(a.kind, "ranked");
  assert.notEqual(a.ticket, b.ticket);
  assert.equal(a.ticket.length, 19);
  assert.equal(a.host, "public");
  const room = rooms.get(a.id);
  assert.deepEqual(room.players[0], { name: "ana", ticket: a.ticket });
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
  assert.deepEqual([match.kind, match.format, match.opponent, match.opponentRating], ["challenge", "TCG", "ana", null]);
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

test("home page", async () => {
  const page = async (agent: string) => (await fetch(url, { headers: { "user-agent": agent } })).text();
  const main = (html: string) => /class="button" href="([^"]+)"/.exec(html)![1]!.split("/").at(-1);
  const windows = await page("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
  assert.equal(main(windows), "MASQProSetup.exe");
  assert.equal(main(await page("Mozilla/5.0 (Linux; Android 16; motorola edge)")), "MASQPro.apk");
  assert.equal(main(await page("Mozilla/5.0 (X11; Ubuntu; Linux x86_64)")), "MASQPro-linux.deb");
  assert.equal(main(await page("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")), "MASQPro-macos.dmg");
  assert.equal(main(await page("Mozilla/5.0 (iPhone; CPU iPhone OS 20_0 like Mac OS X)")), "#download");
  assert.equal(main(await page("curl/8")), "MASQProSetup.exe");
  assert.match(windows, /href="[^"]*MASQPro-ios\.ipa"/);

  const files = new Set(windows.match(/\/site\/[\w.-]+\?\w+/g));
  assert.ok(files.size > 14);
  for (const file of files) {
    const r = await web(file);
    assert.equal(r.status, 200, file);
    assert.match(r.headers.get("content-type")!, /^(image|font|text\/javascript)/);
    assert.ok((await r.arrayBuffer()).byteLength > 0, file);
  }
  const response = await fetch(url);
  assert.match(response.headers.get("content-security-policy")!, /script-src 'self';/);
  const buttons = [...windows.matchAll(/<button popovertarget="([\w-]+)"/g)].map((m) => m[1]);
  assert.ok(buttons.length > 0);
  for (const id of buttons) assert.ok(windows.includes(`<div popover id="${id}"`), id);
  assert.match(await page("x"), /data-combo="[^"<]+"/);
  for (const path of ["/site/archetypes.json", "/site/", "/site/nothing.webp", "/site/..%2fpackage.json", "/site/FONTS-LICENSE.txt"]) assert.equal((await web(path)).status, 404, path);
});

test("signing out and deleting the account", async () => {
  const second = await signIn("11", "ana");
  await api("POST", "/v1/signout", second);
  assert.equal((await api("GET", "/v1/me", second)).status, 401);
  assert.equal((await api("DELETE", "/v1/me", ana)).status, 200);
  assert.equal((await api("GET", "/v1/me", ana)).status, 401);
  assert.equal(await service.backend.profile("11"), null);
  assert.equal((await api("GET", "/v1/history", bia)).body.matches[0].opponent, "Deleted player");
  assert.equal((await tcg(await signIn("11", "ana"))).rating, 1500);
});

test("who hosts a room brings a bot", async () => {
  const key = await signIn("11", "ana");
  const other = await signIn("22", "bia_3");
  const list = (room: unknown, k = key) => api("GET", `/v1/bots?room=${room}`, k);
  const add = (room: unknown, bot: unknown = "sky-striker", k = key) => api("POST", "/v1/bots", k, { room, bot });
  const refused = (r: { status: number; body: any }) => [r.status, r.body.error];

  assert.deepEqual((await list(1)).body, { bots: [{ id: "boss", name: "The boss", boss: true, fits: true }, { id: "sky-striker", name: "The sky-striker", boss: false, fits: true }, { id: "small", name: "The small", boss: false, fits: false }] });
  assert.deepEqual((await add(1)).body, {});
  const [invitation] = invitations;
  assert.match(invitation!.ticket, /^[\w-]{16,19}$/);
  assert.equal(invitation!.name, "Bot The sky-striker");
  assert.equal(invitation!.boss, false);
  assert.equal(games.length, 1);
  assert.deepEqual({ ...games[0], owner: "" }, { bot: "sky-striker", name: invitation!.name, room: 1, ticket: invitation!.ticket, owner: "", main: [...Array(39).fill(1), 3], side: [2] });

  assert.deepEqual((await add(1, "boss")).body, {});
  assert.deepEqual({ ...invitations[1], ticket: "" }, { name: "Boss The boss", ticket: "", boss: true });
  assert.deepEqual([games[1].name, games[1].main], ["Boss The boss", Array(41).fill(1)]);

  assert.deepEqual(refused(await api("POST", "/v1/bots", undefined, { room: 1, bot: "x" })), [401, "signed_out"]);
  assert.deepEqual(refused(await add(1, "sky-striker", other)), [403, "not_host"]);
  assert.deepEqual(refused(await list(1, other)), [403, "not_host"]);
  assert.deepEqual(refused(await list(409)), [409, "no_bots_here"]);
  for (const room of ["x", "-1", "1.5", ""]) assert.deepEqual(refused(await list(room)), [400, "bad_request"]);
  assert.deepEqual(refused(await add("1/../../matches")), [400, "bad_request"]);
  assert.deepEqual(refused(await add(1, "nobody")), [400, "no_such_bot"]);
  assert.deepEqual(refused(await add(1, "small")), [409, "deck_refused"]);
  assert.deepEqual(refused(await add(2)), [409, "room_full"]);
  full = true;
  assert.deepEqual(refused(await add(1)), [503, "bots_full"]);
  full = false;
  refuse = true;
  assert.deepEqual(refused(await add(1)), [503, "server_down"]);
  refuse = false;
  for (let i = 0; i < 10; i++) await add(1, "nobody");
  assert.deepEqual(refused(await add(1)), [429, "too_many_requests"]);
  assert.equal(games.length, 2);
});

test("decks are kept for the account, and go with it", async () => {
  const key = await signIn("33", "cai");
  const save = (decks: unknown, k = key) => api("POST", "/v1/decks", k, { decks });
  const list = async (k = key) => (await api("GET", "/v1/decks", k)).body.decks;
  assert.equal((await save([{ name: "Zerg", content: "#main\n1\n" }, { name: "Ação", content: "#main\n2\n" }])).status, 200);
  assert.equal((await save([{ name: "Zerg", content: "#main\n3\n" }])).status, 200);
  assert.deepEqual(await list(), [{ name: "Ação", content: "#main\n2\n" }, { name: "Zerg", content: "#main\n3\n" }]);
  for (const name of ["../x", "a/b", "a\\b", ".x", "", "x".repeat(101)]) assert.equal((await save([{ name, content: "" }])).status, 400, name);
  assert.equal((await save([{ name: "big", content: "x".repeat(9000) }])).status, 400);
  assert.equal((await save(Array.from({ length: 1000 }, (_, i) => ({ name: `d${i}`, content: "" })))).status, 409);
  assert.equal((await list()).length, 2);
  assert.equal((await api("GET", "/v1/decks")).status, 401);
  assert.equal((await api("DELETE", "/v1/me", key)).status, 200);
  assert.deepEqual(await list(await signIn("33", "cai")), []);
});

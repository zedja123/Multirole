import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, test } from "node:test";
import type { BotBackend } from "../../src/bot-backend.ts";
import { startBot, type Bot } from "../../src/bot/bot.ts";
import { postHighlight, postReplays } from "../../src/bot/highlights.ts";
import type { Highlights } from "../../src/highlights.ts";
import { Client } from "discord.js";
import { Rulings } from "../../src/rulings.ts";
import { Videos, type VideoState } from "../../src/videos.ts";
import { APPLICATION_ID, CHANNEL_ID, FakeDiscord } from "./fake-discord.ts";

const ANA = "100000000000000001";
const BRUNO = "100000000000000002";
const working: VideoState = { state: "working", before: 0, cut: false };

let discord: FakeDiscord;
let bot: Bot;
let rulings: Rulings;
/** Has the files that players attach, under /files/, and the program that makes the videos. */
let server: Server;
let url: string;
let files: Record<string, string>;
let states: VideoState[];
let full: boolean;
let added: { limit: string; replay: string }[];

beforeEach(async () => {
	files = { "duel.yrpX": "yrpX and the duel", "old.yrpX": "yrp1 and the duel", "text.yrpX": "hello" };
	states = [{ state: "ready", before: 0, cut: false }];
	full = false;
	added = [];
	server = createServer(async (request, response) => {
		let body = "";
		for await (const chunk of request) body += chunk;
		const path = new URL(request.url!, "http://x");
		if (path.pathname.startsWith("/files/")) return void response.end(files[path.pathname.slice(7)]);
		if (path.pathname.endsWith("/file")) return void response.end("the video");
		if (request.method === "GET") return void response.end(JSON.stringify(states.length > 1 ? states.shift() : states[0]));
		if (full) return void response.writeHead(503).end("{}");
		added.push({ limit: path.searchParams.get("limit")!, replay: body });
		response.writeHead(202).end(JSON.stringify({ id: "1" }));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	discord = new FakeDiscord();
	await discord.start();
	rulings = new Rulings({ url: "http://127.0.0.1:9", cache: ":memory:" });
	bot = await startBot({ onChallengeEnd() {} } as unknown as BotBackend, {
		token: "fake",
		applicationId: APPLICATION_ID,
		rulings,
		videos: new Videos(url),
		videoPollMs: 10,
		clientOptions: { rest: { api: discord.api } },
	});
	await discord.waitFor("PUT", `/applications/${APPLICATION_ID}/commands`);
});

afterEach(async () => {
	await bot.stop();
	await discord.stop();
	rulings.close();
	server.closeAllConnections();
	server.close();
});

test("a ranked duel is posted in the channel", async () => {
	const taken: string[] = [];
	const source = {
		next: () => (taken.length ? null : { match: "m", replay: new TextEncoder().encode("yrpX"), ranking: "TCG", players: ["Ana", "Bruno"], score: [2, 1] }),
		take: (match: string) => void taken.push(match),
	} as unknown as Highlights;
	const client = new Client({ intents: [], rest: { api: discord.api } });
	client.rest.setToken("fake");
	await postHighlight(client, new Videos(url), { source, channel: CHANNEL_ID }, 10);
	const { body } = await discord.waitFor("POST", `/channels/${CHANNEL_ID}/messages`);
	assert.match(body, /\*\*Ana\*\* vs \*\*Bruno\*\*, TCG ranked\. Ana won the match 2-1\. This is its last duel\./);
	assert.match(body, /the video/);
	assert.deepEqual(added, [{ limit: "10000000", replay: "yrpX" }]);
	assert.deepEqual(taken, ["m"]);
	await client.destroy();
});

test("the file of a ranked duel is posted", async () => {
	const posted: string[] = [];
	const source = {
		replays: () => [{ match: "m", duel: 2, duels: 3, number: 7, replay: new TextEncoder().encode("yrpX 7"), ranking: "TCG", players: ["Ana", "Bruno"], winner: "Bruno" }],
		posted: (match: string, duel: number) => void posted.push(`${match} ${duel}`),
		casual: () => [{ number: 9, bot: true, replay: new TextEncoder().encode("yrpX 9") }],
		postedCasual: (number: number) => void posted.push(`${number}`),
	} as unknown as Highlights;
	const client = new Client({ intents: [], rest: { api: discord.api } });
	client.rest.setToken("fake");
	await postReplays(client, { source, channel: CHANNEL_ID });
	const { body } = await discord.waitFor("POST", `/channels/${CHANNEL_ID}/messages`);
	assert.match(body, /\*\*Ana\*\* vs \*\*Bruno\*\*, TCG ranked, duel 2 of 3\. Bruno won\./);
	assert.match(body, /filename="duel-7\.yrpX"/);
	assert.match(body, /yrpX 7/);
	assert.match((await discord.waitFor("POST", `/channels/${CHANNEL_ID}/messages`, 2)).body, /Duel against a bot, replay 9\./);
	assert.deepEqual(posted, ["m 2", "9"]);
	await client.destroy();
});

test("a casual duel is posted as a video when no ranked one is due", async () => {
	const taken: number[] = [];
	const source = {
		next: () => null,
		casualVideo: () => ({ number: 5, bot: false, replay: new TextEncoder().encode("yrpX 5") }),
		takeCasual: (number: number) => void taken.push(number),
	} as unknown as Highlights;
	const client = new Client({ intents: [], rest: { api: discord.api } });
	client.rest.setToken("fake");
	await postHighlight(client, new Videos(url), { source, channel: CHANNEL_ID }, 10);
	const { body } = await discord.waitFor("POST", `/channels/${CHANNEL_ID}/messages`);
	assert.match(body, /Casual duel, replay 5\./);
	assert.match(body, /the video/);
	assert.deepEqual(taken, [5]);
	await client.destroy();
});

const send = (name: string, user = ANA, size = 1000) => discord.attach(name, `${url}/files/${name}`, size, { user });
const edits = (token: string, nth: number) => discord.waitFor("PATCH", new RegExp(`/${token}/messages/@original$`), nth);

test("registers /replay and the command of a message", async () => {
	const { body } = await discord.waitFor("PUT", `/applications/${APPLICATION_ID}/commands`);
	assert.deepEqual(body.slice(-2).map((c: any) => c.name), ["replay", "Make replay video"]);
});

test("a file becomes a video", async () => {
	states = [{ state: "waiting", before: 2, cut: false }, working, working, { state: "ready", before: 0, cut: false }];
	const token = send("duel.yrpX");
	assert.equal((await discord.callback(token)).type, 5);
	assert.match((await edits(token, 1)).body.content, /Videos before it: 2/);
	assert.match((await edits(token, 2)).body.content, /Making the video/);
	const last = (await edits(token, 3)).body;
	assert.match(last, /the video/);
	assert.match(last, /filename="duel\.mp4"/);
	// The limit is the one that Discord gave for this server.
	assert.deepEqual(added, [{ limit: "1000", replay: "yrpX and the duel" }]);
});

test("the replay of a message", async () => {
	const token = discord.messageCommand(
		"Make replay video",
		[{ filename: "a.png", url: `${url}/files/a.png`, size: 5 }, { filename: "duel.yrpX", url: `${url}/files/duel.yrpX`, size: 5 }],
		{ user: ANA },
	);
	assert.match((await edits(token, 1)).body, /the video/);
	const none = discord.messageCommand("Make replay video", [], { user: ANA });
	assert.match((await discord.callback(none)).data.content, /no replay file/);
});

test("says that a long video was cut", async () => {
	states = [{ state: "ready", before: 0, cut: true }];
	assert.match((await edits(send("duel.yrpX"), 1)).body, /only the first 20 minutes/);
});

test("refuses what is not a replay", async () => {
	assert.match((await discord.callback(send("deck.ydk"))).data.content, /ends in \.yrpX/);
	assert.match((await discord.callback(send("duel.yrpX", ANA, 3_000_000))).data.content, /too large/);
	assert.match((await edits(send("old.yrpX"), 1)).body.content, /old format/);
	assert.match((await edits(send("text.yrpX", BRUNO), 1)).body.content, /not a replay/);
	assert.equal(added.length, 0);
});

test("one video for each player at a time", async () => {
	states = [working];
	const first = send("duel.yrpX");
	await edits(first, 1);
	assert.match((await discord.callback(send("duel.yrpX"))).data.content, /not ready yet/);
	assert.equal((await discord.callback(send("duel.yrpX", BRUNO))).type, 5);
	states = [{ state: "failed", before: 0, cut: false }];
	assert.match((await edits(first, 2)).body.content, /can't be shown/);
	const again = send("duel.yrpX");
	assert.equal((await discord.callback(again)).type, 5);
});

test("too many replays, or no program", async () => {
	full = true;
	assert.match((await edits(send("duel.yrpX"), 1)).body.content, /Too many/);
	await new Promise((resolve) => server.close(resolve).closeAllConnections());
	assert.match((await edits(send("duel.yrpX", BRUNO), 1)).body.content, /not available/);
});

test("a video that is ready after 15 minutes goes to the channel", async (t) => {
	states = [working];
	const token = send("duel.yrpX");
	await edits(token, 1);
	const now = Date.now();
	t.mock.method(Date, "now", () => now + 20 * 60_000);
	states = [{ state: "ready", before: 0, cut: false }];
	const { body } = await discord.waitFor("POST", `/channels/${CHANNEL_ID}/messages`);
	assert.match(body, /the video/);
	assert.match(body, new RegExp(`<@${ANA}>`));
});

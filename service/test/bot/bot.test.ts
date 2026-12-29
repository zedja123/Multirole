import assert from "node:assert/strict";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { BackendError, type BotBackend, type ChallengeResult, type PublicProfile } from "../../src/bot-backend.ts";
import { serverInviteUrl, startBot, type Bot } from "../../src/bot/bot.ts";
import { buttonId, parseButtonId } from "../../src/bot/challenge.ts";
import { formats } from "../../src/bot/formats.ts";
import { Rulings } from "../../src/rulings.ts";
import { APPLICATION_ID, CALL_ID, CHANNEL_ID, FakeDiscord, GUILD_ID } from "./fake-discord.ts";

// In fake-discord.ts, ids that end in 9 are bots.
const ANA = "100000000000000001";
const BRUNO = "100000000000000002";
const CARLA = "100000000000000003";
const NO_ACCOUNT = "100000000000000004";
const A_BOT = "100000000000000009";
const EPHEMERAL = 64;

const player = (name: string, ladderPosition: number | null = null): PublicProfile => ({
	name,
	rankings: [
		{ id: "tcg", name: "TCG", rating: 1510, wins: 7, losses: 3, draws: 0, ladderPosition },
		{ id: "ocg", name: "OCG", rating: 1500, wins: 0, losses: 0, draws: 0, ladderPosition: null },
	],
});

class FakeBackend implements BotBackend {
	signInUrl = "https://example.org/sign-in";
	downloadUrl = "https://example.org/download";
	profiles: Record<string, PublicProfile> = { [ANA]: player("Ana*", 2), [BRUNO]: player("Bruno"), [CARLA]: player("Carla") };
	requests: Parameters<BotBackend["createChallengeRoom"]>[0][] = [];
	error: Error | null = null;
	delay = 0;
	end: (id: string, result: ChallengeResult) => void = () => {};

	async profile(id: string) {
		return this.profiles[id] ?? null;
	}
	async ladder(ranking: string) {
		const players = Object.values(this.profiles).map(({ name, rankings }) => ({ ...rankings.find(({ id }) => id === ranking)!, name }));
		return players.map((player, i) => ({ ...player, position: i + 1 }));
	}
	async createChallengeRoom(request: Parameters<BotBackend["createChallengeRoom"]>[0]) {
		this.requests.push(request);
		await new Promise((resolve) => setTimeout(resolve, this.delay));
		if (this.error) throw this.error;
		return { id: `room${this.requests.length}`, joinUrl: `https://example.org/join/room${this.requests.length}` };
	}
	onChallengeEnd(listener: (id: string, result: ChallengeResult) => void) {
		this.end = listener;
	}
}

let discord: FakeDiscord;
let backend: FakeBackend;
let bot: Bot;
let rulings: Rulings;

async function start(challengeMs?: number): Promise<void> {
	await connect(challengeMs);
	await discord.waitFor("PUT", `/applications/${APPLICATION_ID}/commands`);
}

async function connect(challengeMs?: number): Promise<void> {
	bot = await startBot(backend, {
		token: "fake",
		applicationId: APPLICATION_ID,
		rulings,
		videos: null,
		clientOptions: { rest: { api: discord.api } },
		challengeMs,
		retryMs: 50,
		callCloseMs: 50,
	});
}

beforeEach(async () => {
	discord = new FakeDiscord();
	backend = new FakeBackend();
	rulings = new Rulings({ url: "http://127.0.0.1:9", cache: ":memory:" });
	await discord.start();
});

afterEach(async () => {
	await bot.stop();
	await discord.stop();
	rulings.close();
});

/** Sends /duel from Ana to Bruno and gives the ids of the two buttons. */
async function challenge(options: Record<string, string | number> = {}) {
	const token = discord.command("duel", { player: BRUNO, ...options }, { user: ANA });
	const { data } = await discord.callback(token);
	const [accept, decline] = data.components[0].components.map((button: any) => button.custom_id);
	return { token, data, accept, decline };
}

test("registers its commands for servers and for accounts", async () => {
	await start();
	const { body } = await discord.waitFor("PUT", `/applications/${APPLICATION_ID}/commands`);
	assert.deepEqual(body.map((command: any) => command.name), ["duel", "rank", "ladder", "ruling", "masqpro"]);
	assert.deepEqual(body[0].integration_types, [0, 1]);
	assert.deepEqual(body[0].options[1].choices.map((choice: any) => choice.value), formats.map((format) => format.id));
});

test("shows as online, and says in the log which channels it can view", async (t: TestContext) => {
	const log = t.mock.method(console, "log", () => {});
	await start();
	while (!discord.presence) await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal(discord.presence.status, "online");
	assert.equal(discord.presence.activities[0].state, "/duel to challenge a player");
	assert.ok(log.mock.calls.some(({ arguments: [line] }) => /can view 1 of 2 text channels/.test(line)));
	assert.equal(discord.identify.intents, 1);
	assert.equal(discord.identify.presence.status, "online");
});

test("Genesys has a version for each region, with its own list and cards", () => {
	const [tcg, ocg] = ["genesys", "genesys-ocg"].map((id) => formats.find((format) => format.id === id)!);
	assert.deepEqual([tcg!.settings.banlist, tcg!.settings.allowed], ["Genesys", 1]);
	assert.deepEqual([ocg!.settings.banlist, ocg!.settings.allowed], ["OCG Genesys", 0]);
	assert.deepEqual({ ...ocg!.settings, banlist: "Genesys", allowed: 1 }, tcg!.settings);
});

test("a challenge is accepted, gets a room and shows its result", async () => {
	await start();
	const { data, accept } = await challenge({ format: "genesys", best_of: 3 });
	assert.match(data.content, /Genesys.*best of 3, unrated/);
	assert.deepEqual(data.allowed_mentions.users, [BRUNO]);

	const token = discord.button(accept, { user: BRUNO });
	assert.equal((await discord.callback(token)).type, 6);
	const edited = await discord.edit(token);
	assert.equal(edited.components[0].components[0].url, "https://example.org/join/room1");
	assert.deepEqual(backend.requests[0]!.players, [ANA, BRUNO]);
	assert.equal(backend.requests[0]!.bestOf, 3);
	assert.equal(backend.requests[0]!.settings.banlist, "Genesys");
	assert.equal(backend.requests[0]!.settings.allowed, 1); // TCG only

	backend.end("room1", { winner: BRUNO, score: [1, 2], reason: "finished" });
	const result = await discord.waitFor("PATCH", new RegExp(`/${token}/messages/@original$`), 2);
	assert.match(result.body.content, new RegExp(`^<@${BRUNO}> won against <@${ANA}>, 2-1\\.`));
	assert.deepEqual(result.body.components, []);
});

for (const status of [200, 403]) {
	test(`a result after 15 minutes edits the message through the channel (${status})`, async (t: TestContext) => {
		await start();
		discord.channelEditStatus = status;
		const { accept } = await challenge();
		const token = discord.button(accept, { user: BRUNO });
		await discord.edit(token);
		const errors = t.mock.method(console, "error", () => {});
		const later = Date.now() + 20 * 60_000;
		t.mock.method(Date, "now", () => later);
		backend.end("room1", { winner: null, score: [0, 0], reason: "stopped" });
		const { body } = await discord.waitFor("PATCH", `/channels/${CHANNEL_ID}/messages/800000000000000001`);
		assert.match(body.content, /stopped before the end/);
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(errors.mock.callCount(), 0);
	});
}

test("two presses of Accept create one room", async () => {
	await start();
	backend.delay = 100;
	const { accept } = await challenge();
	const first = discord.button(accept, { user: BRUNO });
	const second = discord.button(accept, { user: BRUNO });
	await discord.edit(first);
	assert.equal((await discord.callback(second)).type, 6);
	assert.equal(backend.requests.length, 1);
	// An old button of the same challenge, pressed after the room exists.
	const third = discord.button(accept, { user: BRUNO });
	await discord.callback(third);
	await new Promise((resolve) => setTimeout(resolve, 150));
	assert.equal(backend.requests.length, 1);
});

test("only the challenged player can accept", async () => {
	await start();
	const { accept, decline } = await challenge();
	for (const [button, user] of [[accept, CARLA], [decline, CARLA], [accept, ANA]] as const) {
		const { type, data } = await discord.callback(discord.button(button, { user }));
		assert.equal(type, 4);
		assert.equal(data.flags, EPHEMERAL);
	}
	assert.equal(backend.requests.length, 0);
});

test("decline and withdraw close the challenge, and one is open at a time", async () => {
	await start();
	const first = await challenge();
	const refused = await discord.callback(discord.command("duel", { player: CARLA }, { user: ANA }));
	assert.match(refused.data.content, /already have an open challenge/);
	const declined = await discord.callback(discord.button(first.decline, { user: BRUNO }));
	assert.equal(declined.type, 7);
	assert.match(declined.data.content, /declined/);
	const second = await challenge();
	const withdrawn = await discord.callback(discord.button(second.decline, { user: ANA }));
	assert.match(withdrawn.data.content, /withdrew/);
});

test("a challenge expires by itself and frees the challenger", async () => {
	await start(1100);
	const { token } = await challenge();
	const edited = await discord.edit(token);
	assert.match(edited.content, /expired/);
	assert.deepEqual(edited.components, []);
	await challenge();
});

test("a challenge from before a restart still works, unless it expired", async () => {
	await start();
	const old = { challenger: ANA, challenged: BRUNO, formatId: "domain", bestOf: 1 };
	const now = Math.floor(Date.now() / 1000);
	const valid = discord.button(buttonId("accept", { ...old, expires: now + 60 }), { user: BRUNO });
	await discord.edit(valid);
	assert.equal(backend.requests.length, 1);
	const expired = await discord.callback(discord.button(buttonId("accept", { ...old, expires: now - 1 }), { user: BRUNO }));
	assert.match(expired.data.content, /expired/);
	assert.equal(backend.requests.length, 1);
});

test("players without an account get the sign-in link, and the challenge stays open", async () => {
	await start();
	const sent = await discord.callback(discord.command("duel", { player: ANA }, { user: NO_ACCOUNT }));
	assert.equal(sent.data.flags, EPHEMERAL);
	assert.equal(sent.data.components[0].components[0].url, backend.signInUrl);

	const token = discord.command("duel", { player: NO_ACCOUNT }, { user: ANA });
	const accept = (await discord.callback(token)).data.components[0].components[0].custom_id;
	const answer = await discord.callback(discord.button(accept, { user: NO_ACCOUNT }));
	assert.equal(answer.type, 4);
	assert.equal(answer.data.components[0].components[0].url, backend.signInUrl);
	backend.profiles[NO_ACCOUNT] = player("New");
	await discord.edit(discord.button(accept, { user: NO_ACCOUNT }));
	assert.equal(backend.requests.length, 1);
});

test("an error of the service keeps the buttons and says why", async (t: TestContext) => {
	await start();
	const errors = t.mock.method(console, "error", () => {});
	const { accept } = await challenge();
	for (const [error, text] of [
		[new BackendError("busy", [ANA]), new RegExp(`<@${ANA}> is in a match`)],
		[new BackendError("server_down"), /not answering/],
		[new Error("unexpected"), /not answering/],
	] as const) {
		backend.error = error;
		const token = discord.button(accept, { user: BRUNO });
		assert.match((await discord.followUp(token)).content, text);
	}
	assert.equal(errors.mock.callCount(), 1);
	backend.error = null;
	await discord.edit(discord.button(accept, { user: BRUNO }));
});

test("bots, yourself and servers that hide the answers are refused", async () => {
	await start();
	const answer = async (user: string, from = {}) =>
		(await discord.callback(discord.command("duel", { player: user }, { user: ANA, ...from }))).data;
	assert.match((await answer(ANA)).content, /yourself/);
	assert.match((await answer(A_BOT)).content, /bot/);
	assert.match((await answer(BRUNO, { guildInstall: false })).content, /hides the answers/);
	assert.ok((await answer(BRUNO, { guildInstall: false, memberPermissions: 1n << 50n })).components);
});

test("rank, ladder and links", async () => {
	await start();
	const own = (await discord.callback(discord.command("rank", {}, { user: ANA }))).data.embeds[0];
	assert.equal(own.title, "Ana\\*");
	assert.deepEqual(own.fields.map((field: any) => field.value), [
		"Rating 1510, 7 won, 3 lost\n#2 on the ladder",
		"Rating 1500, 0 won, 0 lost\nNot enough matches for the ladder yet",
	]);
	const other = (await discord.callback(discord.command("rank", { player: BRUNO }, { user: ANA }))).data.embeds[0];
	assert.match(other.fields[0].value, /Not enough matches/);
	const none = (await discord.callback(discord.command("rank", { player: NO_ACCOUNT }, { user: ANA }))).data;
	assert.equal(none.flags, EPHEMERAL);
	const ladder = (await discord.callback(discord.command("ladder", { ranking: "tcg" }, { user: ANA }))).data.embeds[0];
	assert.equal(ladder.title, "TCG ladder");
	assert.match(ladder.description, /^\*\*1\.\*\* Ana\\\*, 1510 \(7 won, 3 lost\)\n/);
	const links = (await discord.callback(discord.command("masqpro", {}, { user: ANA }))).data;
	assert.equal(links.components[1].components[0].url, serverInviteUrl(APPLICATION_ID));
});

test("button ids fit Discord's limit and refuse other text", async () => {
	await start();
	const longest = { challenger: "9".repeat(20), challenged: "9".repeat(20), formatId: "genesys", bestOf: 3, expires: 9999999999 };
	const id = buttonId("decline", longest);
	assert.ok(id.length <= 100);
	assert.deepEqual(parseButtonId(id), { action: "decline", challenge: longest });
	for (const bad of ["", "duel", "duel:accept:1:2", `${id}:x`, id.replace("decline", "kick")]) {
		assert.equal(parseButtonId(bad), null);
	}
});

test("connects later when Discord is down at the start", async (t: TestContext) => {
	t.mock.method(console, "error", () => {});
	discord.gatewayStatus = 500;
	await connect();
	discord.gatewayStatus = 200;
	await discord.waitFor("PUT", `/applications/${APPLICATION_ID}/commands`);
	const { data } = await challenge();
	assert.ok(data.components);
});

test("a refused token does not stop the service and is not tried again", async (t: TestContext) => {
	const errors = t.mock.method(console, "error", () => {});
	discord.gatewayStatus = 401;
	await connect();
	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.equal(discord.calls.length, 1);
	assert.match(String(errors.mock.calls[0]!.arguments[0]), /refused the token/);
});

test("a challenge that expires while its room fails does not block the challenger", async () => {
	await start(1100);
	backend.delay = 1300;
	backend.error = new BackendError("server_down");
	const { accept } = await challenge();
	await discord.followUp(discord.button(accept, { user: BRUNO }));
	await challenge();
});

const MANAGE_CHANNELS = 1n << 4n;
const VIEW = 1n << 10n;
const CONNECT = 1n << 20n;
const SPEAK = 1n << 21n;
const MANAGE_ROLES = 1n << 28n;

async function acceptChallenge(): Promise<string> {
	const { accept } = await challenge();
	const token = discord.button(accept, { user: BRUNO });
	await discord.edit(token);
	return token;
}

test("the players get a private call until shortly after the match", async () => {
	discord.permissions = MANAGE_CHANNELS | VIEW | CONNECT | SPEAK;
	await start();
	const token = await acceptChallenge();
	const { body: call } = await discord.waitFor("POST", `/guilds/${GUILD_ID}/channels`);
	assert.equal(call.type, 2);
	assert.equal(call.name, `Duel: user${ANA.slice(-1)} vs user${BRUNO.slice(-1)}`);
	assert.ok(!call.user_limit);
	const rights = Object.fromEntries(call.permission_overwrites.map((o: any) => [o.id, o]));
	assert.equal(BigInt(rights[GUILD_ID].deny), VIEW | CONNECT);
	// Only what the bot has itself, or Discord refuses the channel.
	for (const id of [ANA, BRUNO]) assert.equal(BigInt(rights[id].allow), VIEW | CONNECT | SPEAK);
	assert.equal(BigInt(rights[APPLICATION_ID].allow), VIEW | CONNECT | MANAGE_CHANNELS);

	const { body: hello } = await discord.waitFor("POST", `/channels/${CALL_ID}/messages`);
	assert.deepEqual(hello.allowed_mentions.users, [ANA, BRUNO]);
	assert.equal(hello.components.length, 0);
	const answer = `/webhooks/${APPLICATION_ID}/${token}/messages/@original`;
	assert.match((await discord.waitFor("PATCH", answer, 2)).body.content, new RegExp(`<#${CALL_ID}>`));

	assert.ok(!discord.calls.some(({ method }) => method === "DELETE"));
	backend.end("room1", { winner: ANA, score: [1, 0], reason: "finished" });
	await discord.waitFor("DELETE", `/channels/${CALL_ID}`);
});

test("without the permission to make channels, the duel goes on without a call", async () => {
	await start();
	const token = await acceptChallenge();
	backend.end("room1", { winner: ANA, score: [1, 0], reason: "finished" });
	await discord.waitFor("PATCH", `/webhooks/${APPLICATION_ID}/${token}/messages/@original`, 2);
	assert.ok(!discord.calls.some(({ path }) => path.endsWith("/channels")));
});

test("the players, and only they, let others into the call", async () => {
	discord.permissions = MANAGE_CHANNELS | VIEW | CONNECT | MANAGE_ROLES;
	await start();
	await acceptChallenge();
	const { body: hello } = await discord.waitFor("POST", `/channels/${CALL_ID}/messages`);
	const menu = hello.components[0].components[0].custom_id;
	const guest = "100000000000000005";

	const refused = await discord.callback(discord.select(menu, CALL_ID, [guest], { user: guest }));
	assert.match(refused.data.content, /Only the two players/);
	// The same menu elsewhere must not change that channel.
	const elsewhere = await discord.callback(discord.select(menu, "700000000000000000", [guest], { user: ANA }));
	assert.match(elsewhere.data.content, /Only the two players/);
	assert.ok(!discord.calls.some(({ path }) => path.includes("/permissions/")));

	const token = discord.select(menu, CALL_ID, [guest], { user: ANA });
	const { body } = await discord.waitFor("PUT", `/channels/${CALL_ID}/permissions/${guest}`);
	assert.equal(BigInt(body.allow), VIEW | CONNECT);
	assert.match((await discord.edit(token)).content, new RegExp(`<@${guest}> can join`));
});

test("a restart deletes the calls that were left, and no other channel", async () => {
	discord.permissions = MANAGE_CHANNELS | VIEW | CONNECT;
	const own = [{ id: APPLICATION_ID, type: 1, allow: String(MANAGE_CHANNELS), deny: "0" }];
	discord.channels = [
		{ id: CALL_ID, type: 2, name: "Duel: Ana vs Bruno", permission_overwrites: own },
		{ id: "700000000000000007", type: 2, name: "Duel: made by a person", permission_overwrites: [] },
		{ id: "700000000000000008", type: 2, name: "General", permission_overwrites: own },
	];
	await start();
	await discord.waitFor("DELETE", `/channels/${CALL_ID}`);
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.equal(discord.calls.filter(({ method }) => method === "DELETE").length, 1);
});

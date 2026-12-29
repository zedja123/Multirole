import assert from "node:assert/strict";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import type { BotBackend } from "../../src/bot-backend.ts";
import { startBot, type Bot } from "../../src/bot/bot.ts";
import { parseViewId } from "../../src/bot/ruling.ts";
import { Rulings } from "../../src/rulings.ts";
import { RulingsSite } from "../rulings-site.ts";
import { APPLICATION_ID, FakeDiscord } from "./fake-discord.ts";

const ANA = "100000000000000001";
const BRUNO = "100000000000000002";

let discord: FakeDiscord;
let site: RulingsSite;
let rulings: Rulings;
let bot: Bot;

beforeEach(async () => {
	discord = new FakeDiscord();
	site = new RulingsSite();
	await Promise.all([discord.start(), site.start()]);
	rulings = new Rulings({ url: site.url, cache: ":memory:", gapMs: 0 });
	bot = await startBot({ onChallengeEnd() {} } as unknown as BotBackend, {
		token: "fake",
		applicationId: APPLICATION_ID,
		rulings,
		videos: null,
		clientOptions: { rest: { api: discord.api } },
	});
	await discord.waitFor("PUT", `/applications/${APPLICATION_ID}/commands`);
});

afterEach(async () => {
	await bot.stop();
	await Promise.all([discord.stop(), site.stop()]);
	rulings.close();
});

async function ask(options: Record<string, string>) {
	const token = discord.command("ruling", options, { user: ANA });
	assert.equal((await discord.callback(token)).type, 5);
	return discord.edit(token);
}

test("suggests cards while the player types", async () => {
	const token = discord.autocomplete("ruling", "card", "skill dr", { user: ANA });
	const { type, data } = await discord.callback(token);
	assert.equal(type, 8);
	assert.deepEqual(data.choices.map(({ name, value }: any) => [name, value]), [["Skill Drain", "#5740"], ["Skill Drainer", "#5741"]]);
});

test("lists the rulings of a card, turns the page and opens one", async () => {
	const reply = await ask({ card: "#5740" });
	assert.equal(reply.embeds[0].title, "Skill Drain");
	assert.match(reply.embeds[0].description, /^\*\*1\.\*\* Is "Skill Drain" right in case 7\?\n\[#7\]\(.*\/qa#7\), 2024-05-01, may differ in the TCG/);
	assert.match(reply.embeds[0].footer.text, /^7 rulings, page 1 of 2\./);
	const [menu, buttons] = reply.components.map((row: any) => row.components);
	assert.deepEqual(menu[0].options.map((option: any) => option.value), ["7", "6", "5", "4", "3"]);
	assert.deepEqual(buttons.map((button: any) => button.disabled), [true, false]);
	assert.ok(!site.requests.includes("/data/qa/2"));

	const turned = await discord.edit(discord.button(buttons[1].custom_id, { user: ANA }));
	assert.match(turned.embeds[0].footer.text, /page 2 of 2/);
	assert.match(turned.embeds[0].description, /^\*\*6\.\*\*/);

	const opened = await discord.edit(discord.choose(turned.components[0].components[0].custom_id, "1", { user: ANA }));
	assert.equal(opened.embeds[0].title, "Official Q&A #1");
	assert.match(opened.embeds[0].description, /\*\*Answer\*\*\nYes, \\\*1\\\* times\./);
	assert.deepEqual(opened.components[0].components[0].options.map((option: any) => option.default), [false, true]);
});

test("opens the only ruling of two cards at once", async () => {
	const reply = await ask({ card: "Skill Drain", with: "forbidden chalice" });
	assert.equal(reply.embeds[0].title, "Official Q&A #7");
	assert.match(reply.embeds[0].fields[0].value, /May differ in the TCG: "Forbidden Chalice"/);
	assert.deepEqual(reply.components, []);
});

test("shortens a long answer and says so", async () => {
	const list = await ask({ card: "#8000" });
	const opened = await discord.edit(discord.choose(list.components[0].components[0].custom_id, "9", { user: ANA }));
	assert.ok(opened.embeds[0].description.length <= 4096);
	assert.match(opened.embeds[0].description, /Shortened/);
});

test("says when there is no ruling, no such card or no site", async (t: TestContext) => {
	assert.match((await ask({ card: "#6000" })).content, /No official Q&A names \*\*Drain Shield\*\*/);
	assert.match((await ask({ card: "#6000", with: "#8000" })).content, /together/);
	for (const card of ["Wiccanthrope Walioright", "#99999", "skill"]) assert.match((await ask({ card })).content, /no single official card/);
	t.mock.method(console, "error", () => {});
	site.down = true;
	assert.match((await ask({ card: "#8100" })).content, /not answering/);
});

test("only who asked can use the list", async () => {
	const reply = await ask({ card: "#5740" });
	const { type, data } = await discord.callback(discord.button(reply.components[1].components[1].custom_id, { user: BRUNO }));
	assert.equal(type, 4);
	assert.match(data.content, /belongs to who asked/);
	assert.equal(parseViewId("ruling-page:1:2+3+4:0"), null);
	assert.equal(parseViewId("ruling-page:1:2+3:0")?.cards.length, 2);
});

import { Routes, escapeMarkdown, type Client } from "discord.js";
import { setTimeout as sleep } from "node:timers/promises";
import type { Highlight, Highlights } from "../highlights.ts";
import type { Videos } from "../videos.ts";

/** What Discord takes from a bot in a server without boosts. */
const MAX_VIDEO = 10 * 1000 * 1000;
const GIVE_UP_MS = 2 * 60 * 60_000;

export interface HighlightsConfig {
	source: Highlights;
	/** The id of the channel. */
	channel: string;
}

/** Posts the replay file of each duel that is new. "Make replay video" works on these messages. */
export async function postReplays(client: Client, { source, channel }: HighlightsConfig): Promise<void> {
	for (const r of source.replays()) {
		const [a, b] = r.players.map((name) => escapeMarkdown(name));
		const content =
			`**${a}** vs **${b}**, ${r.ranking} ranked` +
			(r.duels > 1 ? `, duel ${r.duel} of ${r.duels}` : "") +
			(r.winner === null ? ". Draw." : `. ${escapeMarkdown(r.winner)} won.`);
		await client.rest.post(Routes.channelMessages(channel), {
			body: { content, allowed_mentions: { parse: [] } },
			files: [{ name: `duel-${r.number}.yrpX`, data: Buffer.from(r.replay) }],
		});
		source.posted(r.match, r.duel);
	}
	for (const r of source.casual()) {
		await client.rest.post(Routes.channelMessages(channel), {
			body: { content: `${r.bot ? "Duel against a bot" : "Casual duel"}, replay ${r.number}.` },
			files: [{ name: `duel-${r.number}.yrpX`, data: Buffer.from(r.replay) }],
		});
		source.postedCasual(r.number);
	}
}

/** Posts the video of one ranked duel, or of a casual one when no ranked duel is due, if it is time for one. */
export async function postHighlight(client: Client, videos: Videos, { source, channel }: HighlightsConfig, pollMs = 10_000): Promise<void> {
	const ranked = source.next();
	const casual = ranked ? null : source.casualVideo();
	const shown = ranked ?? casual;
	if (!shown) return;
	const id = await videos.add(shown.replay, MAX_VIDEO);
	// Too many replays wait: players go first, and it is asked for again later.
	if (!id) return;
	if (ranked) source.take(ranked.match);
	else source.takeCasual(casual!.number);
	const end = Date.now() + GIVE_UP_MS;
	let video = await videos.state(id);
	while (video.state !== "ready") {
		if (video.state === "failed" || Date.now() > end) throw new Error(`The video of the replay ${ranked?.match ?? casual!.number} failed`);
		await sleep(pollMs, undefined, { ref: false });
		video = await videos.state(id);
	}
	const text = ranked ? rankedText(ranked) : `${casual!.bot ? "Duel against a bot" : "Casual duel"}, replay ${casual!.number}.`;
	await client.rest.post(Routes.channelMessages(channel), {
		body: { content: text + (video.cut ? " Only the first 20 minutes." : ""), allowed_mentions: { parse: [] } },
		files: [{ name: "duel.mp4", data: await videos.file(id) }],
	});
}

function rankedText(r: Highlight): string {
	const [winner, loser] = r.players.map((name) => escapeMarkdown(name));
	return (
		`**${winner}** vs **${loser}**, ${r.ranking} ranked. ${winner} won the match ${r.score[0]}-${r.score[1]}.` +
		(r.score[0] + r.score[1] > 1 ? " This is its last duel." : "")
	);
}

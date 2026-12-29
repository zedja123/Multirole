import {
	AttachmentBuilder,
	DiscordAPIError,
	MessageFlags,
	Routes,
	escapeMarkdown,
	type Attachment,
	type ChatInputCommandInteraction,
	type MessageContextMenuCommandInteraction,
} from "discord.js";
import { setTimeout as sleep } from "node:timers/promises";
import type { Videos } from "../videos.ts";

type Interaction = ChatInputCommandInteraction | MessageContextMenuCommandInteraction;

const MAX_REPLAY = 2 * 1024 * 1024;
/** The service holds it in its memory, also where Discord would take more. */
const MAX_VIDEO = 25 * 1000 * 1000;
/** Discord accepts edits through an interaction for 15 minutes. */
const INTERACTION_MS = 14 * 60_000;
/** A program that no longer answers must not keep a player from trying again. */
const GIVE_UP_MS = 3 * 60 * 60_000;
const MAX_ERRORS = 10;

/** Who waits for a video. Each player has one at a time. */
export type Waiting = Set<string>;

/** `/replay`, or "Make replay video" on a message that has the file. */
export async function replay(videos: Videos, waiting: Waiting, interaction: Interaction, pollMs = 3_000): Promise<void> {
	const refuse = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
	const file = interaction.isChatInputCommand()
		? interaction.options.getAttachment("file", true)
		: interaction.targetMessage.attachments.find(({ name }) => isReplay(name));
	if (!file) return void (await refuse("This message has no replay file (.yrpX)."));
	if (!isReplay(file.name)) return void (await refuse("Attach a replay file of MASQPro or EDOPro. Its name ends in .yrpX."));
	if (file.size > MAX_REPLAY) return void (await refuse("This file is too large for a replay."));
	const user = interaction.user.id;
	if (waiting.has(user)) return void (await refuse("Your last video is not ready yet. Send the next replay after it."));

	waiting.add(user);
	try {
		await interaction.deferReply();
		await make(videos, interaction, file, pollMs);
	} finally {
		waiting.delete(user);
	}
}

async function make(videos: Videos, interaction: Interaction, file: Attachment, pollMs: number): Promise<void> {
	const name = `**${escapeMarkdown(file.name)}**`;
	let shown = "";
	const say = async (content: string, video?: AttachmentBuilder): Promise<void> => {
		if (content === shown) return;
		shown = content;
		if (Date.now() - interaction.createdTimestamp < INTERACTION_MS) {
			await interaction.editReply({ content, files: video ? [video] : [], allowedMentions: { parse: [] } });
			return;
		}
		// Later than that, only a bot that is in the server and can write in the channel can answer.
		if (!video) return;
		try {
			await interaction.client.rest.post(Routes.channelMessages(interaction.channelId), {
				body: { content: `<@${interaction.user.id}> ${content}`, allowed_mentions: { users: [interaction.user.id] } },
				files: [{ name: video.name!, data: video.attachment as Buffer }],
			});
		} catch (error) {
			if (!(error instanceof DiscordAPIError)) throw error;
			console.error(`Discord bot: a finished video could not be sent to channel ${interaction.channelId}: ${error.message}`);
		}
	};

	let id: string | null;
	try {
		const data = await download(file.url);
		const kind = Buffer.from(data.subarray(0, 4)).toString("latin1");
		if (kind === "yrp1") return await say(`${name} is in the old format (.yrp), which has no recording of the duel. Only .yrpX files work.`);
		if (kind !== "yrpX") return await say(`${name} is not a replay, or it is damaged.`);
		id = await videos.add(data, Math.min(interaction.attachmentSizeLimit, MAX_VIDEO));
	} catch (error) {
		console.error("Discord bot: /replay:", error);
		return await say("Replay videos are not available right now. Try again later.");
	}
	if (!id) return await say("Too many replays are waiting already. Try again in some minutes.");

	let errors = 0;
	while (Date.now() - interaction.createdTimestamp < GIVE_UP_MS) {
		try {
			const { state, before, cut } = await videos.state(id);
			errors = 0;
			if (state === "failed") return await say(`${name} can't be shown as a video. The file may be damaged, or from another version of the game.`);
			if (state === "ready") {
				const video = new AttachmentBuilder(await videos.file(id), { name: `${file.name.replace(/\.yrpx$/i, "")}.mp4` });
				return await say(cut ? `${name}, only the first 20 minutes` : name, video);
			}
			await say(before > 0 ? `${name} is waiting. Videos before it: ${before}.` : `Making the video of ${name}. This takes up to twice as long as the video lasts.`);
		} catch (error) {
			if (error instanceof DiscordAPIError) throw error;
			if (++errors === MAX_ERRORS) {
				console.error("Discord bot: /replay:", error);
				return await say(`The video of ${name} stopped. Try again in a moment.`);
			}
		}
		await sleep(pollMs, undefined, { ref: false });
	}
}

const isReplay = (name: string) => /\.yrpx$/i.test(name);

async function download(url: string): Promise<Uint8Array<ArrayBuffer>> {
	const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
	if (!r.ok) throw new Error(`Discord answered ${r.status} for the file`);
	return new Uint8Array(await r.arrayBuffer());
}

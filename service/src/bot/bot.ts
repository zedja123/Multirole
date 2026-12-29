import {
	ActionRowBuilder,
	ActivityType,
	ButtonBuilder,
	ButtonStyle,
	Client,
	DiscordAPIError,
	DiscordjsError,
	DiscordjsErrorCodes,
	EmbedBuilder,
	Events,
	GatewayIntentBits,
	MessageFlags,
	PermissionFlagsBits,
	escapeMarkdown,
	type ButtonInteraction,
	type ChatInputCommandInteraction,
	type ClientOptions,
	type Guild,
	type InteractionReplyOptions,
	type VoiceChannel,
	Routes,
} from "discord.js";
import { BackendError, type BotBackend, type ChallengeResult } from "../bot-backend.ts";
import { rankings } from "../rankings.ts";
import type { Rulings } from "../rulings.ts";
import type { Videos } from "../videos.ts";
import { CALL_CLOSE_MS, addToCall, closeCall, createCall, leftoverCalls } from "./call.ts";
import { CHALLENGE_MINUTES, buttonId, parseButtonId, type Challenge } from "./challenge.ts";
import { MESSAGE_COMMAND, commands, replayCommands } from "./commands.ts";
import { findFormat, formats } from "./formats.ts";
import { postHighlight, postReplays, type HighlightsConfig } from "./highlights.ts";
import { replay, type Waiting } from "./replay.ts";
import { ruling, rulingComponent, suggestCards } from "./ruling.ts";

export interface BotConfig {
	token: string;
	applicationId: string;
	rulings: Rulings;
	/** Null without the program that makes them: then the bot has no command for it. */
	videos: Videos | null;
	/** Where ranked duels are shown, if anywhere. */
	highlights?: HighlightsConfig | null;
	/** Only the tests change these. */
	clientOptions?: Partial<ClientOptions>;
	challengeMs?: number;
	callCloseMs?: number;
	retryMs?: number;
	videoPollMs?: number;
	highlightMs?: number;
}

export interface Bot {
	stop(): Promise<void>;
}

const LADDER_SIZE = 10;
const MAX_RETRY_MS = 5 * 60_000;
const HIGHLIGHT_CHECK_MS = 60_000;
/** Discord accepts edits through an interaction for 15 minutes. */
const INTERACTION_MS = 14 * 60_000;

export function serverInviteUrl(applicationId: string): string {
	// The bot only answers commands, so it asks for no permission in the server.
	return `https://discord.com/oauth2/authorize?client_id=${applicationId}&scope=bot+applications.commands&permissions=0&integration_type=0`;
}

export function userInviteUrl(applicationId: string): string {
	return `https://discord.com/oauth2/authorize?client_id=${applicationId}&scope=applications.commands&integration_type=1`;
}

/** Never rejects: a problem with Discord must not stop the rest of the service. */
export async function startBot(backend: BotBackend, config: BotConfig): Promise<Bot> {
	let client: Client;
	const challengeMs = config.challengeMs ?? CHALLENGE_MINUTES * 60_000;
	/** The open challenge of each player who sent one, and the timer that closes it. */
	const open = new Map<string, { id: string; timer: NodeJS.Timeout }>();
	/** Challenges whose room is being created or exists, so that a second press does not create another. */
	const accepting = new Set<string>();
	/** Accepted challenges that have not ended, by room. */
	const playing = new Map<string, { challenge: Challenge; accepted: ButtonInteraction; call?: VoiceChannel }>();
	const closing = new Set<NodeJS.Timeout>();
	const waitingForVideo: Waiting = new Set();

	function close(challenge: Challenge): void {
		const entry = open.get(challenge.challenger);
		if (entry?.id !== buttonId("accept", challenge)) return;
		clearTimeout(entry.timer);
		open.delete(challenge.challenger);
	}

	function closeLater(call: VoiceChannel): void {
		const timer = setTimeout(() => {
			closing.delete(timer);
			closeCall(call).catch(logError);
		}, config.callCloseMs ?? CALL_CLOSE_MS);
		closing.add(timer);
	}

	/** Replaces the text of an accepted challenge with its result. */
	async function showResult(roomId: string, result: ChallengeResult): Promise<void> {
		const match = playing.get(roomId);
		if (!match) return;
		playing.delete(roomId);
		const { challenge, accepted, call } = match;
		if (call) closeLater(call);
		const message = {
			content: `${resultText(challenge, result)}\n${describe(challenge)}.`,
			components: [],
			allowed_mentions: { parse: [] },
		};
		if (Date.now() - accepted.createdTimestamp < INTERACTION_MS) {
			await accepted.editReply({ content: message.content, components: [] });
			return;
		}
		// Later than that, only a bot that is in the server and sees the channel can edit its message.
		try {
			await client.rest.patch(Routes.channelMessage(accepted.channelId, accepted.message.id), { body: message });
		} catch (error) {
			if (!(error instanceof DiscordAPIError)) throw error;
		}
	}

	function describe({ formatId, bestOf }: Challenge): string {
		const format = findFormat(formatId);
		return `**${format?.name ?? formatId}**, ${bestOf === 1 ? "single duel" : `best of ${bestOf}`}, unrated`;
	}

	function signInReply(text: string): InteractionReplyOptions {
		return {
			content: text,
			components: [
				new ActionRowBuilder<ButtonBuilder>().addComponents(
					link("Sign in", backend.signInUrl),
					link("Download MASQPro", backend.downloadUrl),
				),
			],
			flags: MessageFlags.Ephemeral,
		};
	}

	async function duel(interaction: ChatInputCommandInteraction): Promise<void> {
		const challenger = interaction.user;
		const challenged = interaction.options.getUser("player", true);
		const refuse = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral });

		if (challenged.id === challenger.id) return void (await refuse("You can't challenge yourself."));
		if (challenged.bot) return void (await refuse("You can't challenge a bot."));
		if (answersAreHidden(interaction)) {
			await refuse("This server hides the answers of apps that are not added to it. Ask an admin to add the bot here.");
			return;
		}
		if (!(await backend.profile(challenger.id))) {
			await interaction.reply(signInReply("Sign in to MASQPro with Discord first, then send the challenge again."));
			return;
		}
		if (open.has(challenger.id)) {
			await refuse("You already have an open challenge. Wait for the answer, or press Decline on it to withdraw it.");
			return;
		}

		const challenge: Challenge = {
			challenger: challenger.id,
			challenged: challenged.id,
			formatId: interaction.options.getString("format") ?? formats[0]!.id,
			bestOf: interaction.options.getInteger("best_of") ?? 1,
			expires: Math.floor((Date.now() + challengeMs) / 1000),
		};
		const timer = setTimeout(() => {
			close(challenge);
			if (accepting.has(buttonId("accept", challenge))) return;
			interaction
				.editReply({ content: `The challenge from <@${challenger.id}> to <@${challenged.id}> expired.`, components: [] })
				.catch(logError);
		}, challengeMs);
		open.set(challenger.id, { id: buttonId("accept", challenge), timer });

		try {
			await interaction.reply({
				content:
					`<@${challenged.id}>, <@${challenger.id}> challenges you to a duel!\n` +
					`${describe(challenge)}. Expires <t:${challenge.expires}:R>.`,
				components: [
					new ActionRowBuilder<ButtonBuilder>().addComponents(
						new ButtonBuilder()
							.setCustomId(buttonId("accept", challenge))
							.setLabel("Accept")
							.setStyle(ButtonStyle.Success),
						new ButtonBuilder()
							.setCustomId(buttonId("decline", challenge))
							.setLabel("Decline")
							.setStyle(ButtonStyle.Secondary),
					),
				],
				allowedMentions: { users: [challenged.id] },
			});
		} catch (error) {
			close(challenge);
			throw error;
		}
	}

	async function challengeButton(interaction: ButtonInteraction): Promise<void> {
		const parsed = parseButtonId(interaction.customId);
		if (!parsed) return;
		const { action, challenge } = parsed;
		const { challenger, challenged } = challenge;
		const presser = interaction.user.id;
		const refuse = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral });

		if (presser !== challenged && !(presser === challenger && action === "decline")) {
			await refuse(
				presser === challenger
					? "Only the player you challenged can accept. Press Decline to withdraw the challenge."
					: "This challenge is not for you.",
			);
			return;
		}
		const id = buttonId("accept", challenge);
		if (accepting.has(id)) return void (await interaction.deferUpdate());

		if (Date.now() >= challenge.expires * 1000) {
			close(challenge);
			await interaction.update({
				content: `The challenge from <@${challenger}> to <@${challenged}> expired.`,
				components: [],
			});
			return;
		}
		if (action === "decline") {
			close(challenge);
			await interaction.update({
				content:
					presser === challenger
						? `<@${challenger}> withdrew the challenge to <@${challenged}>.`
						: `<@${challenged}> declined the challenge from <@${challenger}>.`,
				components: [],
			});
			return;
		}

		const format = findFormat(challenge.formatId);
		if (!format) {
			close(challenge);
			await interaction.update({ content: "This format is no longer available. Send a new challenge.", components: [] });
			return;
		}

		accepting.add(id);
		let accepted = false;
		try {
			if (!(await backend.profile(challenged))) {
				await interaction.reply(
					signInReply("Sign in to MASQPro with Discord first, then press Accept again. The challenge stays open."),
				);
				return;
			}
			// Discord wants an answer within 3 seconds and the room can take longer.
			await interaction.deferUpdate();
			let room;
			try {
				room = await backend.createChallengeRoom({
					players: [challenger, challenged],
					format: format.name,
					settings: format.settings,
					bestOf: challenge.bestOf,
				});
			} catch (error) {
				if (!(error instanceof BackendError)) logError(error);
				// The buttons stay, so the player can press Accept again until the challenge expires.
				await interaction.followUp({ content: roomErrorText(error), flags: MessageFlags.Ephemeral });
				return;
			}
			accepted = true;
			close(challenge);
			const match: { challenge: Challenge; accepted: ButtonInteraction; call?: VoiceChannel } = { challenge, accepted: interaction };
			playing.set(room.id, match);
			const text =
				`<@${challenged}> accepted the challenge from <@${challenger}>. ${describe(challenge)}.\n` +
				"If MASQPro is open, press Join there. If it is closed, use this button.";
			await interaction.editReply({
				content: text,
				components: [new ActionRowBuilder<ButtonBuilder>().addComponents(link("Open MASQPro", room.joinUrl))],
			});
			// After the answer, because the duel must not wait for the call, nor fail with it.
			const call = await createCall(interaction, challenge).catch(logError);
			if (!call) return;
			if (!playing.has(room.id)) return closeLater(call);
			match.call = call;
			await interaction.editReply({ content: `${text}\nYour private call: <#${call.id}>` });
		} finally {
			// After success the id stays until the challenge would have expired, against a late second press.
			if (accepted) setTimeout(() => accepting.delete(id), challenge.expires * 1000 - Date.now()).unref();
			else accepting.delete(id);
		}
	}

	async function rank(interaction: ChatInputCommandInteraction): Promise<void> {
		const user = interaction.options.getUser("player") ?? interaction.user;
		const profile = await backend.profile(user.id);
		if (!profile) {
			await interaction.reply(
				user.id === interaction.user.id
					? signInReply("You have no MASQPro account yet. Sign in with Discord to create it.")
					: { content: `<@${user.id}> has no MASQPro account.`, flags: MessageFlags.Ephemeral },
			);
			return;
		}
		await interaction.reply({
			embeds: [
				new EmbedBuilder().setTitle(escapeMarkdown(profile.name)).addFields(
					profile.rankings.map((ranking) => ({
						name: ranking.name,
						value:
							`Rating ${ranking.rating}, ${record(ranking)}\n` +
							(ranking.ladderPosition === null ? "Not enough matches for the ladder yet" : `#${ranking.ladderPosition} on the ladder`),
					})),
				),
			],
		});
	}

	async function ladder(interaction: ChatInputCommandInteraction): Promise<void> {
		const ranking = rankings.find(({ id }) => id === interaction.options.getString("ranking")) ?? rankings[0]!;
		const lines = (await backend.ladder(ranking.id, LADDER_SIZE)).map(
			(entry) => `**${entry.position}.** ${escapeMarkdown(entry.name)}, ${entry.rating} (${record(entry)})`,
		);
		await interaction.reply({
			embeds: [
				new EmbedBuilder()
					.setTitle(`${ranking.name} ladder`)
					.setDescription(lines.join("\n") || "Nobody has played enough ranked matches yet."),
			],
		});
	}

	async function links(interaction: ChatInputCommandInteraction): Promise<void> {
		await interaction.reply({
			content: "Yu-Gi-Oh! duels with custom cards, Domain and Genesys.",
			components: [
				new ActionRowBuilder<ButtonBuilder>().addComponents(
					link("Download MASQPro", backend.downloadUrl),
					link("Sign in", backend.signInUrl),
				),
				new ActionRowBuilder<ButtonBuilder>().addComponents(
					link("Add the bot to a server", serverInviteUrl(config.applicationId)),
					link("Add the bot to your account", userInviteUrl(config.applicationId)),
				),
			],
			flags: MessageFlags.Ephemeral,
		});
	}

	const handlers: Record<string, (interaction: ChatInputCommandInteraction) => Promise<void>> = {
		duel,
		rank,
		ladder,
		ruling: (interaction) => ruling(config.rulings, interaction),
		masqpro: links,
		...(config.videos && { replay: (interaction) => replay(config.videos!, waitingForVideo, interaction, config.videoPollMs) }),
	};

	function createClient(): Client {
		const created = new Client({
			...config.clientOptions,
			// The commands need no intent, but without this one Discord can show a connected bot as offline.
			intents: [GatewayIntentBits.Guilds],
			presence: { status: "online" },
		});
		created.on(Events.InteractionCreate, (interaction) => {
			if (interaction.isChatInputCommand()) handlers[interaction.commandName]?.(interaction).catch(logError);
			else if (interaction.isMessageContextMenuCommand() && interaction.commandName === MESSAGE_COMMAND && config.videos)
				replay(config.videos, waitingForVideo, interaction, config.videoPollMs).catch(logError);
			else if (interaction.isAutocomplete()) suggestCards(config.rulings, interaction).catch(logError);
			else if ((interaction.isButton() || interaction.isStringSelectMenu()) && interaction.customId.startsWith("ruling-"))
				rulingComponent(config.rulings, interaction).catch(logError);
			else if (interaction.isButton()) challengeButton(interaction).catch(logError);
			else if (interaction.isUserSelectMenu()) addToCall(interaction).catch(logError);
		});
		created.on(Events.Error, logError);
		created.once(Events.ClientReady, (ready) => {
			console.log(`Discord bot: connected as ${ready.user.username}, in ${ready.guilds.cache.size} server(s)`);
			for (const guild of ready.guilds.cache.values()) {
				console.log(`Discord bot: ${visibleChannels(guild)}`);
				for (const call of leftoverCalls(guild)) closeCall(call).catch(logError);
			}
			// Sent again once the servers are known: with only the status of the login, one server still listed it as offline.
			ready.user.setPresence({
				status: "online",
				activities: [{ name: "status", type: ActivityType.Custom, state: "/duel to challenge a player" }],
			});
			// Replaces the whole list, so commands removed from the code disappear from Discord too.
			ready.application.commands.set(config.videos ? [...commands, ...replayCommands] : commands).catch(logError);
		});
		return created;
	}

	backend.onChallengeEnd((id, result) => void showResult(id, result).catch(logError));

	// A video takes minutes, and the files must not wait for it.
	const busy = { files: false, video: false };
	function post(what: keyof typeof busy, work: () => Promise<void>): void {
		if (busy[what]) return;
		busy[what] = true;
		work()
			.catch(logError)
			.finally(() => (busy[what] = false));
	}
	const highlights = setInterval(() => {
		const { videos, highlights: shown } = config;
		if (!shown || !client.isReady()) return;
		post("files", () => postReplays(client, shown));
		if (videos) post("video", () => postHighlight(client, videos, shown, config.videoPollMs));
	}, config.highlightMs ?? HIGHLIGHT_CHECK_MS);

	let stopped = false;
	let retry: NodeJS.Timeout | undefined;

	/** Keeps trying while Discord or the network is down. After the first success, discord.js reconnects by itself. */
	async function connect(delayMs: number): Promise<void> {
		// A client whose login failed can't be used again: it would never disconnect.
		client = createClient();
		try {
			await client.login(config.token);
		} catch (error) {
			if (stopped) return;
			if (error instanceof DiscordjsError && error.code === DiscordjsErrorCodes.TokenInvalid) {
				console.error("Discord bot: Discord refused the token. The rest of the service works without the bot.");
				return;
			}
			logError(error);
			retry = setTimeout(() => void connect(Math.min(delayMs * 2, MAX_RETRY_MS)), delayMs);
		}
	}
	// Not awaited: the rest of the service starts even while Discord does not answer.
	void connect(config.retryMs ?? 5_000);

	return {
		async stop() {
			stopped = true;
			clearTimeout(retry);
			clearInterval(highlights);
			for (const { timer } of open.values()) clearTimeout(timer);
			open.clear();
			for (const timer of closing) clearTimeout(timer);
			await client.destroy();
		},
	};
}

/** Where the bot is only on the player's own account, a server can make its answers visible to that player alone. */
function answersAreHidden(interaction: ChatInputCommandInteraction): boolean {
	return (
		interaction.guildId !== null &&
		interaction.authorizingIntegrationOwners.guildId === null &&
		!interaction.memberPermissions?.has(PermissionFlagsBits.UseExternalApps)
	);
}

/** A member list shows only those who can view its channel, so this explains a bot that is missing there. */
function visibleChannels(guild: Guild): string {
	const { me } = guild.members;
	const channels = [...guild.channels.cache.values()].filter((channel) => channel.isTextBased() && !channel.isThread());
	const visible = channels.filter((channel) => me && channel.permissionsFor(me).has(PermissionFlagsBits.ViewChannel));
	return `server ${guild.id}: can view ${visible.length} of ${channels.length} text channels`;
}

function link(label: string, url: string): ButtonBuilder {
	return new ButtonBuilder().setLabel(label).setURL(url).setStyle(ButtonStyle.Link);
}

function record({ wins, losses, draws }: { wins: number; losses: number; draws: number }): string {
	return `${wins} won, ${losses} lost` + (draws > 0 ? `, ${draws} drawn` : "");
}

function roomErrorText(error: unknown): string {
	const code = error instanceof BackendError ? error.code : null;
	const who = error instanceof BackendError ? error.discordIds.map((id) => `<@${id}>`).join(" and ") : "";
	if (code === "busy") return `${who || "One of you"} is in a match or in the ranked queue. Press Accept again after it ends.`;
	if (code === "no_account") return `${who || "One of you"} has no MASQPro account. Press Accept again after signing in.`;
	return "The duel server is not answering. Press Accept again in a moment.";
}

function resultText({ challenger, challenged }: Challenge, { winner, score, reason }: ChallengeResult): string {
	const players = `<@${challenger}> and <@${challenged}>`;
	if (reason === "not_joined") return `The duel between ${players} did not start, because not everyone joined.`;
	if (reason === "stopped") return `The duel between ${players} stopped before the end.`;
	if (winner === null) return `The duel between ${players} ended in a draw.`;
	// The score is in the order of the players: who challenged comes first.
	return winner === challenger
		? `<@${challenger}> won against <@${challenged}>, ${score[0]}-${score[1]}.`
		: `<@${challenged}> won against <@${challenger}>, ${score[1]}-${score[0]}.`;
}

function logError(error: unknown): void {
	console.error("Discord bot:", error);
}

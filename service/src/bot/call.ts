// A private voice channel for the two players of a challenge, in servers where the bot may make channels.

import {
	ActionRowBuilder,
	ChannelType,
	DiscordAPIError,
	MessageFlags,
	PermissionFlagsBits as P,
	RESTJSONErrorCodes,
	UserSelectMenuBuilder,
	type ButtonInteraction,
	type Guild,
	type GuildMember,
	type PermissionsString,
	type UserSelectMenuInteraction,
	type VoiceChannel,
} from "discord.js";
import type { Challenge } from "./challenge.ts";

/** How long the call stays after the match, so that nobody is cut off in the middle of a sentence. */
export const CALL_CLOSE_MS = 2 * 60_000;

const NAME = "Duel: ";
const MENU = "call";
/** Without Connect, Discord doesn't let a bot delete a voice channel. */
const NEEDED = P.ManageChannels | P.ViewChannel | P.Connect;
const PLAYER = ["ViewChannel", "Connect", "Speak", "Stream", "UseVAD", "SendMessages", "ReadMessageHistory"] as const;
const BOT = ["ViewChannel", "Connect", "ManageChannels", "SendMessages"] as const;

/** Null where the bot is not in the server or may not make channels: the duel goes on without a call. */
export async function createCall(interaction: ButtonInteraction, challenge: Challenge): Promise<VoiceChannel | null> {
	const { guild } = interaction;
	const me = guild?.members.me;
	if (!guild || !me?.permissions.has(NEEDED)) return null;
	const players = [challenge.challenger, challenge.challenged];

	const names = await Promise.all(
		players.map(async (id) => (await guild.members.fetch(id).catch(() => null))?.displayName.slice(0, 40)),
	);
	// Beside the channel of the challenge, if the bot has its permissions in that category too.
	const origin = guild.channels.cache.get(interaction.channelId);
	const category = origin?.isThread() ? origin.parent?.parent : origin?.parent;
	const parent = category?.type === ChannelType.GuildCategory && category.permissionsFor(me).has(NEEDED) ? category : null;

	const call = await guild.channels.create({
		name: NAME + (names[0] && names[1] ? `${names[0]} vs ${names[1]}` : "private call"),
		type: ChannelType.GuildVoice,
		parent,
		permissionOverwrites: [
			{ id: guild.roles.everyone, deny: [P.ViewChannel, P.Connect] },
			{ id: me, allow: held(me, BOT) },
			...players.map((id) => ({ id, type: 1, allow: held(me, PLAYER) })),
		],
	});
	const canAdd = me.permissions.has(P.ManageRoles);
	try {
		await call.send({
			content:
				`${players.map((id) => `<@${id}>`).join(" ")} This call is for your duel. Only you two and the admins can see it.` +
				(canAdd ? " To let others in, choose them below." : "") +
				` It closes ${CALL_CLOSE_MS / 60_000} minutes after the match.`,
			components: canAdd ? [menu(players)] : [],
			allowedMentions: { users: players },
		});
	} catch (error) {
		// The call works without its message, for example where the bot may not write.
		if (!(error instanceof DiscordAPIError)) throw error;
	}
	return call;
}

/** Discord refuses the whole request if the bot gives a permission that it doesn't have. */
function held(me: GuildMember, names: readonly PermissionsString[]): PermissionsString[] {
	return names.filter((name) => me.permissions.has(name));
}

function menu(players: string[]): ActionRowBuilder<UserSelectMenuBuilder> {
	return new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
		new UserSelectMenuBuilder()
			.setCustomId([MENU, ...players].join(":"))
			.setPlaceholder("Let others into this call")
			.setMaxValues(10),
	);
}

/** The menu in the call that lets the two players add others. */
export async function addToCall(interaction: UserSelectMenuInteraction): Promise<void> {
	const [prefix, ...players] = interaction.customId.split(":");
	if (prefix !== MENU) return;
	const call = interaction.guild?.channels.cache.get(interaction.channelId);
	if (!players.includes(interaction.user.id) || !isCall(call)) {
		await interaction.reply({ content: "Only the two players can let others in.", flags: MessageFlags.Ephemeral });
		return;
	}
	const guests = [...interaction.users.values()].filter((user) => !user.bot && !players.includes(user.id));
	if (guests.length === 0) return void (await interaction.deferUpdate());
	await interaction.deferReply();
	const allow = Object.fromEntries(held(call.guild.members.me!, PLAYER).map((name) => [name, true]));
	try {
		for (const guest of guests) await call.permissionOverwrites.create(guest, allow);
	} catch (error) {
		if (!(error instanceof DiscordAPIError)) throw error;
		await interaction.editReply("I couldn't let them in. I need the permission Manage Roles for that.");
		return;
	}
	await interaction.editReply(`${guests.map((guest) => `<@${guest.id}>`).join(" ")} can join this call now.`);
}

export async function closeCall(call: VoiceChannel): Promise<void> {
	try {
		await call.delete();
	} catch (error) {
		// An admin was faster.
		if (!(error instanceof DiscordAPIError) || error.code !== RESTJSONErrorCodes.UnknownChannel) throw error;
	}
}

/** Calls that a stopped service left behind. Their duels are no longer followed, so nothing else would close them. */
export function leftoverCalls(guild: Guild): VoiceChannel[] {
	return [...guild.channels.cache.values()].filter(isCall);
}

/** Only the bot gives itself Manage Channels in one channel, so a channel that someone named "Duel: ..." is safe. */
function isCall(channel: unknown): channel is VoiceChannel {
	const voice = channel as VoiceChannel | undefined;
	if (voice?.type !== ChannelType.GuildVoice || !voice.name.startsWith(NAME)) return false;
	return voice.permissionOverwrites.cache.get(voice.client.user.id)?.allow.has(P.ManageChannels) ?? false;
}

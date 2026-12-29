import {
	ApplicationCommandType,
	ApplicationIntegrationType,
	ContextMenuCommandBuilder,
	InteractionContextType,
	SlashCommandBuilder,
	type RESTPostAPIApplicationCommandsJSONBody,
} from "discord.js";
import { rankings } from "../rankings.ts";
import { formats } from "./formats.ts";

/** In the menu of a message, under Apps. */
export const MESSAGE_COMMAND = "Make replay video";

// Servers that added the bot, and any conversation of a player who added it to their own account.
function command(name: string, description: string): SlashCommandBuilder {
	return new SlashCommandBuilder()
		.setName(name)
		.setDescription(description)
		.setIntegrationTypes(ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall)
		.setContexts(InteractionContextType.Guild, InteractionContextType.PrivateChannel);
}

/** Only where the program that makes the videos runs. */
export const replayCommands: RESTPostAPIApplicationCommandsJSONBody[] = [
	command("replay", "Turn a replay file into a video")
		.addAttachmentOption((option) => option.setName("file").setDescription("A .yrpX file, from the folder replay of the game").setRequired(true))
		.toJSON(),
	new ContextMenuCommandBuilder()
		.setName(MESSAGE_COMMAND)
		.setType(ApplicationCommandType.Message)
		.setIntegrationTypes(ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall)
		.setContexts(InteractionContextType.Guild, InteractionContextType.PrivateChannel)
		.toJSON(),
];

export const commands: RESTPostAPIApplicationCommandsJSONBody[] = [
	command("duel", "Challenge a player to an unrated duel in MASQPro")
		.addUserOption((option) => option.setName("player").setDescription("Who to challenge").setRequired(true))
		.addStringOption((option) =>
			option
				.setName("format")
				.setDescription("Domain if you don't choose")
				.addChoices(formats.map((format) => ({ name: format.name, value: format.id }))),
		)
		.addIntegerOption((option) =>
			option
				.setName("best_of")
				.setDescription("Single duel if you don't choose")
				.addChoices({ name: "Single duel", value: 1 }, { name: "Best of 3", value: 3 }),
		)
		.toJSON(),
	command("rank", "Show a player's ratings and records")
		.addUserOption((option) => option.setName("player").setDescription("You if you don't choose"))
		.toJSON(),
	command("ladder", "Show the top players of a ranking")
		.addStringOption((option) =>
			option
				.setName("ranking")
				.setDescription("Which ranking")
				.setRequired(true)
				.addChoices(rankings.map(({ id, name }) => ({ name, value: id }))),
		)
		.toJSON(),
	command("ruling", "Official answers of Konami about a card, or about two cards together")
		.addStringOption((option) =>
			option.setName("card").setDescription("Name of an official card").setRequired(true).setAutocomplete(true).setMaxLength(100),
		)
		.addStringOption((option) =>
			option.setName("with").setDescription("A second card, for how the two work together").setAutocomplete(true).setMaxLength(100),
		)
		.toJSON(),
	command("masqpro", "Download MASQPro, sign in, or add this bot to a server").toJSON(),
];

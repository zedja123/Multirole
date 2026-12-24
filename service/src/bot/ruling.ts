import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	EmbedBuilder,
	MessageFlags,
	StringSelectMenuBuilder,
	escapeMarkdown,
	type AutocompleteInteraction,
	type ButtonInteraction,
	type ChatInputCommandInteraction,
	type InteractionEditReplyOptions,
	type StringSelectMenuInteraction,
} from "discord.js";
import { RulingsUnavailable, type Ruling, type Rulings } from "../rulings.ts";

/** Each ruling of a page is a request to the site the first time, so a page has few. */
const PAGE_SIZE = 5;
const FOOTER = "Konami's OCG rulings, translated by YGOResources. The TCG can differ, and so can Domain and duels of 3 or 4 players.";

/** What a list shows. It lives in the ids of its menu and buttons, so it survives a restart. */
interface View {
	asker: string;
	cards: number[];
	page: number;
}

const viewId = (kind: "page" | "open", { asker, cards, page }: View) => `ruling-${kind}:${asker}:${cards.join("+")}:${page}`;

export function parseViewId(id: string): View | null {
	const match = /^ruling-(?:page|open):(\d+):(\d+(?:\+\d+)?):(\d+)$/.exec(id);
	return match && { asker: match[1]!, cards: match[2]!.split("+").map(Number), page: Number(match[3]) };
}

export function cut(text: string, length: number): string {
	return text.length <= length ? text : `${text.slice(0, length - 1).trimEnd()}…`;
}

export async function suggestCards(rulings: Rulings, interaction: AutocompleteInteraction): Promise<void> {
	const cards = await rulings.search(interaction.options.getFocused(), 25).catch(() => []);
	await interaction.respond(cards.map(({ id, name }) => ({ name: cut(name, 100), value: `#${id}` })));
}

export async function ruling(rulings: Rulings, interaction: ChatInputCommandInteraction): Promise<void> {
	// Discord wants an answer within 3 seconds and the site can take longer.
	await interaction.deferReply();
	await answer(interaction, async () => {
		const cards: number[] = [];
		for (const option of ["card", "with"]) {
			const text = interaction.options.getString(option);
			if (!text) continue;
			// A name chosen from the suggestions comes as its number.
			const id = /^#\d+$/.test(text) ? Number(text.slice(1)) : (await rulings.card(text))?.id;
			if (!id || !(await rulings.cardName(id))) {
				return plain(
					`I found no single official card named "${escapeMarkdown(cut(text, 100))}". Choose one of the names that appear while you type. ` +
						"Custom cards have no official rulings.",
				);
			}
			if (!cards.includes(id)) cards.push(id);
		}
		return list(rulings, { asker: interaction.user.id, cards, page: 0 });
	});
}

/** The menu that opens a ruling, and the buttons that turn the page. */
export async function rulingComponent(
	rulings: Rulings,
	interaction: ButtonInteraction | StringSelectMenuInteraction,
): Promise<void> {
	const view = parseViewId(interaction.customId);
	if (!view) return;
	if (interaction.user.id !== view.asker) {
		await interaction.reply({ content: "This list belongs to who asked. Use /ruling for your own.", flags: MessageFlags.Ephemeral });
		return;
	}
	await interaction.deferUpdate();
	try {
		const chosen = interaction.isStringSelectMenu() ? Number(interaction.values[0]) : undefined;
		await interaction.editReply(await list(rulings, view, chosen));
	} catch (error) {
		// The list stays as it was.
		await interaction.followUp({ content: errorText(error), flags: MessageFlags.Ephemeral });
	}
}

async function answer(interaction: ChatInputCommandInteraction, work: () => Promise<InteractionEditReplyOptions>): Promise<void> {
	let reply;
	try {
		reply = await work();
	} catch (error) {
		reply = plain(errorText(error));
	}
	await interaction.editReply(reply);
}

function errorText(error: unknown): string {
	console.error("Discord bot: /ruling:", error);
	return error instanceof RulingsUnavailable
		? "The rulings site is not answering. Try again in a moment."
		: "Something went wrong with this question. Try again in a moment.";
}

const plain = (content: string): InteractionEditReplyOptions => ({ content, embeds: [], components: [], allowedMentions: { parse: [] } });

/** A page of rulings, or one of them in full with the page still in the menu. */
async function list(rulings: Rulings, view: View, chosen?: number): Promise<InteractionEditReplyOptions> {
	const names = await Promise.all(view.cards.map(async (id) => (await rulings.cardName(id)) ?? `Card ${id}`));
	const heading = names.map((name) => escapeMarkdown(name)).join(" + ");
	const ids = await rulings.about(view.cards);
	if (ids.length === 0) {
		const pages = view.cards.map((id, i) => `[${escapeMarkdown(names[i]!)}](${rulings.cardUrl(id)})`).join(", ");
		return plain(
			view.cards.length > 1
				? `No official Q&A names **${heading}** together. Try each card alone: ${pages}`
				: `No official Q&A names **${heading}**. The page of the card can have notes: ${pages}`,
		);
	}

	const last = Math.ceil(ids.length / PAGE_SIZE) - 1;
	const page = Math.min(view.page, last);
	const onPage = ids.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
	const found = (await Promise.all(onPage.map((id) => rulings.ruling(id)))).filter((each) => each !== null);
	const open = chosen !== undefined ? await rulings.ruling(chosen) : ids.length === 1 ? found[0] : null;
	const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
	if (ids.length > 1 && found.length > 0) {
		components.push(
			new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
				new StringSelectMenuBuilder()
					.setCustomId(viewId("open", { ...view, page }))
					.setPlaceholder("Read an answer")
					.addOptions(
						found.map(({ id, title }, i) => ({
							label: cut(`${page * PAGE_SIZE + i + 1}. ${title}`, 100),
							value: String(id),
							default: id === open?.id,
						})),
					),
			),
		);
	}
	if (last > 0) {
		const turn = (label: string, to: number) =>
			new ButtonBuilder()
				.setCustomId(viewId("page", { ...view, page: Math.max(to, 0) }))
				.setLabel(label)
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(to < 0 || to > last);
		components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(turn("Newer", page - 1), turn("Older", page + 1)));
	}
	const embed = open
		? full(rulings, open)
		: new EmbedBuilder()
				.setTitle(cut(heading, 250))
				.setURL(rulings.cardUrl(view.cards[0]!))
				.setDescription(
					found
						.map(({ id, title, date, notes }, i) => {
							const tcg = notes.some((note) => note.startsWith("May differ")) ? ", may differ in the TCG" : "";
							return `**${page * PAGE_SIZE + i + 1}.** ${escapeMarkdown(cut(title, 400))}\n[#${id}](${rulings.rulingUrl(id)})${date ? `, ${date}` : ""}${tcg}`;
						})
						.join("\n\n") || "These rulings can't be read now.",
				)
				.setFooter({ text: `${ids.length} ${ids.length === 1 ? "ruling" : "rulings"}, page ${page + 1} of ${last + 1}. ${FOOTER}` });
	return { content: "", embeds: [embed], components, allowedMentions: { parse: [] } };
}

function full(rulings: Rulings, { id, date, question, answer, notes }: Ruling): EmbedBuilder {
	const [q, a] = [escapeMarkdown(question), escapeMarkdown(answer)];
	const isCut = q.length > 1500 || a.length > 2400;
	const embed = new EmbedBuilder()
		.setTitle(`Official Q&A #${id}`)
		.setURL(rulings.rulingUrl(id))
		.setDescription(
			`**Question**\n${cut(q, 1500)}\n\n**Answer**\n${cut(a, 2400)}` + (isCut ? "\n\n*Shortened: the link has the whole text.*" : ""),
		)
		.setFooter({ text: (date ? `${date}. ` : "") + FOOTER });
	if (notes.length > 0) embed.addFields({ name: "Notes", value: cut(escapeMarkdown(notes.join("\n")), 1000) });
	return embed;
}

// The formats that /duel offers, with the room settings of each. The values are the ones MASQPro uses when a player
// hosts the same format (menu_handler.cpp, ocgapi_constants.h).

import type { RoomSettings } from "../bot-backend.ts";

export interface Format {
	id: string;
	name: string;
	settings: RoomSettings;
}

const OCG_ONLY = 0;
const TCG_ONLY = 1;
const OCG_TCG = 2;
const OCG_TCG_CUSTOM = 7;

const TYPE_PENDULUM = 0x1000000;
const TYPE_LINK = 0x4000000;

const DUEL_PZONE = 0x800n;
const DUEL_EMZONE = 0x2000n;
const DUEL_FSX_MMZONE = 0x4000n;
const DUEL_TRAP_MONSTERS_NOT_USE_ZONE = 0x8000n;
const DUEL_TRIGGER_ONLY_IN_LOCATION = 0x20000n;
const DUEL_DOMAIN = 0x2000000000n;

const GENESYS = DUEL_FSX_MMZONE | DUEL_TRAP_MONSTERS_NOT_USE_ZONE | DUEL_TRIGGER_ONLY_IN_LOCATION;
const MASTER_RULE_5 = GENESYS | DUEL_PZONE | DUEL_EMZONE;

const standard = {
	duelFlags: MASTER_RULE_5,
	forbiddenTypes: 0,
	startLp: 8000,
	startHand: 5,
	drawCount: 1,
	timeLimit: 180,
	deck: { main: [40, 60], extra: [0, 15], side: [0, 15] },
} satisfies Partial<RoomSettings>;

// `banlist` is a word of the list's name: "TCG" finds "2026.10 TCG". The rest of the name changes with each list.
export const formats: readonly Format[] = [
	{
		id: "domain",
		name: "Domain",
		settings: {
			...standard,
			banlist: "Domain",
			allowed: OCG_TCG,
			duelFlags: MASTER_RULE_5 | DUEL_DOMAIN,
			deck: { main: [60, 60], extra: [0, 15], side: [0, 0] },
		},
	},
	{
		id: "genesys",
		name: "Genesys",
		settings: {
			...standard,
			banlist: "Genesys",
			allowed: TCG_ONLY,
			duelFlags: GENESYS,
			forbiddenTypes: TYPE_PENDULUM | TYPE_LINK,
		},
	},
	{
		id: "genesys-ocg",
		name: "Genesys (OCG)",
		settings: {
			...standard,
			banlist: "OCG Genesys",
			allowed: OCG_ONLY,
			duelFlags: GENESYS,
			forbiddenTypes: TYPE_PENDULUM | TYPE_LINK,
		},
	},
	{ id: "tcg", name: "TCG", settings: { ...standard, banlist: "TCG", allowed: TCG_ONLY } },
	{ id: "ocg", name: "OCG", settings: { ...standard, banlist: "OCG", allowed: OCG_ONLY } },
	{
		id: "custom",
		name: "Official + custom cards",
		settings: { ...standard, banlist: "TCG", allowed: OCG_TCG_CUSTOM },
	},
];

export function findFormat(id: string): Format | undefined {
	return formats.find((format) => format.id === id);
}

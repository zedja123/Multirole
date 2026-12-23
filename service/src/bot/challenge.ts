// A challenge lives in the ids of its buttons, so open challenges survive a restart of the service.

export const CHALLENGE_MINUTES = 10;

export interface Challenge {
	challenger: string;
	challenged: string;
	formatId: string;
	bestOf: number;
	/** Unix time in seconds. */
	expires: number;
}

export type ChallengeAction = "accept" | "decline";

export function buttonId(action: ChallengeAction, challenge: Challenge): string {
	const { challenger, challenged, formatId, bestOf, expires } = challenge;
	return ["duel", action, challenger, challenged, formatId, bestOf, expires].join(":");
}

export function parseButtonId(id: string): { action: ChallengeAction; challenge: Challenge } | null {
	const [prefix, action, challenger, challenged, formatId, bestOf, expires, ...rest] = id.split(":");
	if (prefix !== "duel" || (action !== "accept" && action !== "decline") || rest.length > 0) return null;
	if (!challenger || !challenged || !formatId || !Number(bestOf) || !Number(expires)) return null;
	return {
		action,
		challenge: { challenger, challenged, formatId, bestOf: Number(bestOf), expires: Number(expires) },
	};
}

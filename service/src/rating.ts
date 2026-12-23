// Elo rating: only the result of the match counts, not the duels.
export const START_RATING = 1500;
/** Rated matches before a player is in the ladder. */
export const LADDER_MATCHES = 10;
const NEW_PLAYER_MATCHES = 20;

/** The new rating of a player. Score: 1 won, 0.5 draw, 0 lost. */
export function newRating(rating: number, matches: number, opponent: number, score: number): number {
  const expected = 1 / (1 + 10 ** ((opponent - rating) / 400));
  return rating + (matches < NEW_PLAYER_MATCHES ? 40 : 20) * (score - expected);
}

/** How far the rating of an opponent can be after waiting for some seconds. */
export function searchRange(seconds: number): number {
  return seconds >= 180 ? Infinity : 100 + 50 * Math.floor(seconds / 15);
}

import type { Account, Accounts } from "./accounts.ts";
import type { LadderEntry, PublicProfile, RankingName } from "./bot-backend.ts";

export const publicProfile = (a: Account, accounts: Accounts, rankings: readonly RankingName[]): PublicProfile => ({
  name: a.name,
  rankings: rankings.map(({ id, name }) => {
    const record = accounts.record(a.id, id);
    return { id, name, ...record, rating: Math.round(record.rating), ladderPosition: accounts.ladderPosition(a.id, id) };
  }),
});

export const ladder = (accounts: Accounts, ranking: string, limit: number): LadderEntry[] =>
  accounts.ladder(ranking, limit).map((entry, i) => ({ position: i + 1, ...entry, rating: Math.round(entry.rating) }));

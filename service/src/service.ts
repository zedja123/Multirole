import type { AddressInfo } from "node:net";
import { type Account, Accounts } from "./accounts.ts";
import type { BotBackend } from "./bot-backend.ts";
import type { Config } from "./config.ts";
import { openDb } from "./db.ts";
import { createWeb } from "./http.ts";
import { Matches } from "./matches.ts";
import { connectMultirole } from "./multirole.ts";

const POLL_TIME = 2000;
const CARDS_TIME = 5 * 60_000;

export interface Service {
  port: number;
  backend: BotBackend;
  accounts: Accounts;
  matches: Matches;
  stop(): Promise<void>;
}

export async function startService(config: Config): Promise<Service> {
  const db = openDb(config.database);
  const accounts = new Accounts(db);
  const matches = new Matches(db, accounts, connectMultirole(config.multirole.url, config.multirole.key), config.ranked);

  let cards: string | null = null;
  async function readCards(): Promise<void> {
    if (!config.cards) return;
    try {
      const { repo, branch } = config.cards;
      const answer = await fetch(`https://api.github.com/repos/${repo}/commits/${branch}`, {
        signal: AbortSignal.timeout(10_000),
        headers: { accept: "application/vnd.github.sha", "user-agent": "masqpro-service" },
      });
      if (!answer.ok) throw new Error(String(answer.status));
      cards = (await answer.text()).trim();
    } catch (e) {
      // Players are not held up by GitHub.
      cards = null;
      console.error("The version of the custom cards is unknown:", e instanceof Error ? e.message : e);
    }
  }

  const web = createWeb({ config, accounts, matches, cards: () => cards });
  await new Promise<void>((resolve, reject) => web.once("error", reject).listen(config.port, resolve));

  let stopped = false;
  let timer: NodeJS.Timeout;
  let round = Promise.resolve();
  const loop = async () => {
    try {
      await matches.poll();
      await matches.pair();
    } catch (e) {
      console.error("Matches:", e);
    }
    if (!stopped) timer = setTimeout(next, POLL_TIME);
  };
  const next = () => void (round = loop());
  next();
  void readCards();
  const cardsTimer = setInterval(readCards, CARDS_TIME);

  const player = (a: Account) => ({ name: a.name, rating: Math.round(a.rating), wins: a.wins, losses: a.losses, draws: a.draws });
  const backend: BotBackend = {
    signInUrl: `${config.publicUrl}/`,
    downloadUrl: config.downloadUrl,
    async profile(discordId) {
      const a = accounts.byDiscord(discordId);
      return a && { ...player(a), ladderPosition: accounts.ladderPosition(a) };
    },
    ladder: async (limit) => accounts.ladder(limit).map((a, i) => ({ position: i + 1, ...player(a) })),
    async createChallengeRoom(request) {
      const id = await matches.createChallenge(request);
      return { id, joinUrl: `${config.publicUrl}/join/${id}` };
    },
    onChallengeEnd: (listener) => matches.onChallengeEnd(listener),
  };

  return {
    port: (web.address() as AddressInfo).port,
    backend,
    accounts,
    matches,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      clearInterval(cardsTimer);
      const closed = new Promise((resolve) => web.close(resolve));
      web.closeIdleConnections();
      setTimeout(() => web.closeAllConnections(), 3000).unref();
      await round;
      await closed;
      db.close();
    },
  };
}

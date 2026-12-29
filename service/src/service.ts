import type { AddressInfo } from "node:net";
import { Accounts } from "./accounts.ts";
import type { BotBackend } from "./bot-backend.ts";
import { Bots } from "./bots.ts";
import type { Config } from "./config.ts";
import { Highlights } from "./highlights.ts";
import { openDb } from "./db.ts";
import { Discord } from "./discord.ts";
import { createWeb } from "./http.ts";
import { ladder, publicProfile } from "./profile.ts";
import { Matches } from "./matches.ts";
import { connectMultirole } from "./multirole.ts";

const POLL_TIME = 2000;
const CARDS_TIME = 5 * 60_000;

export interface Service {
  port: number;
  backend: BotBackend;
  accounts: Accounts;
  matches: Matches;
  /** Null if ranked duels are not shown in Discord. */
  highlights: Highlights | null;
  stop(): Promise<void>;
}

export async function startService(config: Config): Promise<Service> {
  const db = openDb(config.database);
  const accounts = new Accounts(db);
  const multirole = connectMultirole(config.multirole.url, config.multirole.key);
  const matches = new Matches(db, accounts, multirole);

  let cards: string | null = null;
  async function readCards(): Promise<void> {
    if (!config.cards) return;
    try {
      const answer = await fetch(config.cards.url, {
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

  const web = createWeb({ config, accounts, matches, bots: new Bots(config.botsUrl, multirole), discord: new Discord(config, accounts), cards: () => cards });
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

  const backend: BotBackend = {
    signInUrl: `${config.publicUrl}/`,
    downloadUrl: config.downloadUrl,
    async profile(discordId) {
      const a = accounts.byDiscord(discordId);
      return a && publicProfile(a, accounts, config.rankings);
    },
    ladder: async (ranking, limit) => ladder(accounts, ranking, limit),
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
    highlights: config.highlights.channel && config.highlights.replays
      ? new Highlights(db, config.highlights.replays, () => matches.waiting === 0 && !db.prepare("select 1 from matches where ended is null").get())
      : null,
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

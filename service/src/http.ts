import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Account, Accounts, WayBack } from "./accounts.ts";
import { type BotError, BotFailure, type Bots } from "./bots.ts";
import type { Config } from "./config.ts";
import type { Discord } from "./discord.ts";
import { home } from "./home.ts";
import type { Matches, QueueError } from "./matches.ts";
import * as pages from "./pages.ts";
import { PASS_SECONDS, signPass } from "./pass.ts";
import { ladder, publicProfile } from "./profile.ts";
import { siteFile } from "./site.ts";

const MAX_BODY = 4096;
const MAX_DECKS_BODY = 512 * 1024;
const MAX_DECK = 8192;

class HttpError extends Error {
  status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}

const BOT_STATUS: Record<BotError, number> = {
  bots_off: 503,
  bots_full: 503,
  server_down: 503,
  no_such_bot: 400,
  not_host: 403,
  no_bots_here: 409,
  room_full: 409,
  deck_refused: 409,
};

/** Counts for each address in windows of a minute. */
class Limiter {
  #counts = new Map<string, number>();
  #window = 0;
  #most: number;
  constructor(most: number) {
    this.#most = most;
  }
  check(address: string): void {
    const window = Math.floor(Date.now() / 60_000);
    if (window !== this.#window) {
      this.#window = window;
      this.#counts.clear();
    }
    const n = (this.#counts.get(address) ?? 0) + 1;
    this.#counts.set(address, n);
    if (n > this.#most) throw new HttpError(429, "too_many_requests");
  }
}

/** "1.0.15" is older than "1.1". */
export function isOlder(version: string, than: string): boolean {
  const [a, b] = [version, than].map((v) => v.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0)) as [number[], number[]];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}

export interface Parts {
  config: Config;
  accounts: Accounts;
  matches: Matches;
  bots: Bots;
  discord: Discord;
  /** The current version of the custom cards, or null if it is not known. */
  cards(): string | null;
}

export function createWeb({ config, accounts, matches, bots, discord, cards }: Parts): Server {
  const signIns = new Limiter(20);
  // Loading a bot is the most expensive thing that a player can ask for.
  const botCalls = new Limiter(10);
  const deckCalls = new Limiter(30);

  const profile = (a: Account) => publicProfile(a, accounts, config.rankings);
  const rankingOf = (id: string | null) => {
    const ranking = config.rankings.find((r) => r.id === id);
    if (!ranking) throw new HttpError(400, "no_such_ranking");
    return ranking;
  };

  // ---------------------------------------------------------------- pages
  async function web(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const html = (status: number, text: string, headers: Record<string, string> = {}) =>
      res
        .writeHead(status, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
          ...headers,
        })
        .end(text);
    const expired = () => html(410, pages.message("This sign-in is over", "Choose Sign in again in MASQPro."));
    const [, first, second, third] = url.pathname.split("/");

    if (req.method !== "GET" && req.method !== "HEAD") return void html(405, pages.message("Not possible", "This page can only be read."));
    if (url.pathname === "/") {
      const ladders = config.rankings.map(({ id, name }) => ({ id, name, players: ladder(accounts, id, 10) }));
      const { publicUrl, downloadUrl } = config;
      return void html(200, home({ publicUrl, downloadUrl, appId: config.discord.id, ladders, userAgent: req.headers["user-agent"] ?? "" }), {
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'",
      });
    }
    if (url.pathname === "/privacy") return void html(200, pages.privacy());
    if (first === "join" && second && third === undefined) return void html(200, pages.join(config.discord.id, config.downloadUrl));
    if (url.pathname === "/signin/callback") {
      signIns.check(address(req));
      const id = accounts.findByState(url.searchParams.get("state") ?? "");
      if (!id) return void expired();
      const code = url.searchParams.get("code");
      if (!code) return void html(400, pages.message("You did not sign in", "Discord was not allowed to say who you are. Choose Sign in again in MASQPro."));
      let user;
      try {
        user = await discord.signIn(code);
      } catch (e) {
        console.error("Sign-in:", e instanceof Error ? e.message : e);
        return void html(502, pages.message("Discord did not answer", "Choose Sign in again in MASQPro."));
      }
      const r = accounts.identify(id, user);
      if (!r) return void expired();
      // The code does not wait for the photo.
      void discord.savePhoto(r.account, user);
      const handover = new URLSearchParams({ id, code: r.code });
      if (r.back === "app") return void html(200, pages.backToApp(`masqpro://signin?${handover}`, r.code));
      if (r.back)
        return void res
          .writeHead(302, { location: `http://127.0.0.1:${r.back.port}/?${handover}`, "cache-control": "no-store", "referrer-policy": "no-referrer" })
          .end();
      return void html(200, pages.code(r.code));
    }
    // MASQPro sends the browser here once it has the code.
    if (url.pathname === "/signin/done") return void html(200, pages.message("Go back to MASQPro", "It has the answer of Discord. You can close this page."));
    if (first === "signin" && second && third === undefined) {
      const state = accounts.newState(second);
      if (!state) return void expired();
      const query = new URLSearchParams({ client_id: config.discord.id, response_type: "code", scope: "identify", redirect_uri: discord.redirectUri, state });
      return void res
        .writeHead(302, { location: `${config.discord.url}/oauth2/authorize?${query}`, "cache-control": "no-store", "referrer-policy": "no-referrer" })
        .end();
    }
    html(404, pages.message("There is nothing here", "The address may be wrong."));
  }

  // ---------------------------------------------------------------- API of MASQPro
  async function api(req: IncomingMessage, url: URL): Promise<unknown> {
    const route = `${req.method} ${url.pathname}`;
    const key = /^Bearer ([\w-]+)$/.exec(req.headers.authorization ?? "")?.[1];
    const me = (): Account => {
      const account = key ? accounts.bySession(key) : null;
      if (!account) throw new HttpError(401, "signed_out");
      return account;
    };
    const limit = (most: number) => Math.min(most, Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "", 10) || most));

    switch (route) {
      case "POST /v1/signin": {
        if (!config.discord.id || !config.discord.secret) throw new HttpError(503, "not_set_up");
        signIns.check(address(req));
        const back = wayBack(await readBody(req));
        const { id, secret } = accounts.start(back);
        return { id, secret, url: `${config.publicUrl}/signin/${id}`, automatic: back !== undefined };
      }
      case "POST /v1/signin/finish": {
        const body = await readJson(req);
        const token = accounts.finish(text(body, "id"), text(body, "secret"), text(body, "code"));
        if (!token) throw new HttpError(403, "wrong_code");
        return { token, profile: profile(accounts.bySession(token)!) };
      }
      case "POST /v1/signout": {
        const account = me();
        matches.leave(account.id);
        accounts.signOut(key!);
        return {};
      }
      case "GET /v1/me":
        return profile(me());
      case "DELETE /v1/me": {
        const account = me();
        if (matches.status(account.id).playing) throw new HttpError(409, "busy");
        // Otherwise a new account would end the ban.
        if (account.banned_until > Date.now()) throw new HttpError(403, "banned");
        matches.leave(account.id);
        accounts.remove(account.id);
        return {};
      }
      case "POST /v1/queue": {
        const account = me();
        const body = await readJson(req);
        if (isOlder(text(body, "version"), config.minVersion)) throw new HttpError(426, "old_version");
        const wanted = body.rankings;
        if (!Array.isArray(wanted) || !wanted.length || wanted.length > config.rankings.length) throw new HttpError(400, "bad_request");
        const rankings = [...new Set(wanted)].map(rankingOf);
        const current = rankings.some((r) => r.customCards) && cards();
        if (current && text(body, "cards") !== current) throw new HttpError(426, "old_cards");
        const error: QueueError | null = matches.enter(account, rankings);
        if (error) throw new HttpError(error === "server_down" ? 503 : 409, error);
        return state(account);
      }
      case "DELETE /v1/queue": {
        const account = me();
        matches.leave(account.id);
        return state(account);
      }
      case "GET /v1/bots": {
        const account = me();
        return { bots: await bots.list(account, roomId(Number(url.searchParams.get("room")))) };
      }
      case "POST /v1/bots": {
        const account = me();
        botCalls.check(String(account.id));
        const body = await readJson(req);
        await bots.add(account, roomId(body.room), text(body, "bot"));
        return {};
      }
      case "GET /v1/decks": {
        const account = me();
        deckCalls.check(String(account.id));
        return { decks: accounts.decks(account.id) };
      }
      case "POST /v1/decks": {
        const account = me();
        deckCalls.check(String(account.id));
        const { decks } = await readJson(req, MAX_DECKS_BODY);
        if (!Array.isArray(decks) || !decks.every(isDeck)) throw new HttpError(400, "bad_request");
        if (!accounts.saveDecks(account.id, decks)) throw new HttpError(409, "too_many_decks");
        return {};
      }
      case "GET /v1/status":
        return state(me());
      case "GET /v1/history":
        return { matches: matches.history(me().id, limit(50)) };
      case "GET /v1/ladder":
        return { players: ladder(accounts, rankingOf(url.searchParams.get("ranking")).id, limit(100)) };
    }
    throw new HttpError(404, "not_found");
  }

  function state(a: Account) {
    void discord.refresh(a);
    const photo = accounts.photo(a.id)?.key ?? "";
    const { queue, match, playing } = matches.status(a.id);
    return {
      queue,
      match: match && { ...match, host: config.game.host, port: config.game.port },
      playing,
      /** Seconds until the player can look for a match again. */
      wait: Math.max(0, Math.ceil((Math.max(a.wait_until, a.banned_until) - Date.now()) / 1000)),
      banned: a.banned_until > Date.now(),
      profile: { ...profile(a), photo },
      /** Shows the game server who the player is, there and nowhere else. */
      pass: config.multirole.key ? { text: signPass(config.multirole.key, a.name, photo), seconds: PASS_SECONDS, host: config.game.host, port: config.game.port } : null,
      /** For the client to check the decks before the search. The room has the last word. */
      rules: config.rankings.map(({ id, settings: { banlist, allowed } }) => ({ id, banlist, allowed })),
    };
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://service");
      if (url.pathname === "/health") return void res.writeHead(200, { "content-type": "text/plain" }).end("ok\n");
      const photo = req.method === "GET" && /^\/v1\/photos\/([\w-]+)$/.exec(url.pathname)?.[1];
      if (photo) {
        const image = accounts.photoImage(photo);
        if (!image) throw new HttpError(404, "not_found");
        return void res
          .writeHead(200, { "content-type": "image/png", "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" })
          .end(image);
      }
      const file = (req.method === "GET" || req.method === "HEAD") && url.pathname.startsWith("/site/") && siteFile(url.pathname.slice(6));
      if (file)
        return void res
          .writeHead(200, {
            "content-type": file.type,
            "content-length": file.data.length,
            "cache-control": "public, max-age=31536000, immutable",
            "x-content-type-options": "nosniff",
          })
          .end(file.data);
      if (!url.pathname.startsWith("/v1/")) return await web(req, res, url);
      const answer = await api(req, url);
      sendJson(res, 200, answer);
    } catch (error) {
      const e = error instanceof BotFailure ? new HttpError(BOT_STATUS[error.code], error.code) : error;
      const known = e instanceof HttpError;
      if (!known) console.error("Request failed:", e);
      if (res.headersSent) return void res.destroy();
      sendJson(res, known ? e.status : 500, { error: known ? e.message : "internal" });
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return server;
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(value));
}

/** The proxy in front of the service adds the address at the end. */
function address(req: IncomingMessage): string {
  const header = String(req.headers["x-forwarded-for"] ?? "");
  return header.split(",").at(-1)!.trim() || req.socket.remoteAddress || "";
}

/** The name is a file name on the devices of the player. */
function isDeck(deck: unknown): deck is { name: string; content: string } {
  const { name, content } = (deck ?? {}) as { name?: unknown; content?: unknown };
  return (
    typeof name === "string" && name.length <= 100 && /^[^./\\\x00-\x1f][^/\\\x00-\x1f]*$/.test(name) &&
    typeof content === "string" && Buffer.byteLength(content) <= MAX_DECK
  );
}

async function readBody(req: IncomingMessage, most = MAX_BODY): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    if ((size += part.length) > most) throw new HttpError(413, "too_big");
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

async function readJson(req: IncomingMessage, most = MAX_BODY): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readBody(req, most));
    if (value && typeof value === "object") return value as Record<string, unknown>;
  } catch (e) {
    if (e instanceof HttpError) throw e;
  }
  throw new HttpError(400, "bad_request");
}

/** Nothing, or something unknown, is a sign-in with the code. */
function wayBack(sent: string): WayBack | undefined {
  let body: { port?: unknown; app?: unknown } | null;
  try {
    body = JSON.parse(sent || "{}") as typeof body;
  } catch {
    throw new HttpError(400, "bad_request");
  }
  const port = body?.port;
  if (typeof port === "number" && Number.isInteger(port) && port >= 1024 && port <= 65535) return { port };
  return body?.app === true ? "app" : undefined;
}

function roomId(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 0xffffffff) throw new HttpError(400, "bad_request");
  return value;
}

function text(body: Record<string, unknown>, name: string): string {
  const value = body[name];
  if (typeof value !== "string") throw new HttpError(400, "bad_request");
  return value;
}

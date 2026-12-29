import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Ranking, rankings } from "./rankings.ts";

export interface Config {
  port: number;
  database: string;
  /** Address of this service for browsers and MASQPro, without a slash at the end. */
  publicUrl: string;
  downloadUrl: string;
  /** Address of the game server for players. */
  game: { host: string; port: number };
  multirole: { url: string; key: string };
  /** Address of the bots for rooms (bots/), or nothing without them. */
  botsUrl: string;
  /** Address of the program that makes videos of replays (videos/), or nothing without it. */
  videosUrl: string;
  /** Channel of Discord for videos of ranked duels, and the replays of the game server, or nothing. */
  highlights: { channel: string; replays: string };
  discord: { id: string; secret: string; token: string; url: string; cdn: string };
  /** Site of the official rulings, and the file that keeps what was read there. */
  rulings: { url: string; cache: string };
  /** The oldest MASQPro that can play ranked matches. */
  minVersion: string;
  /** Where the custom cards are, to tell clients that do not have the current ones. */
  cards: { url: string } | null;
  rankings: readonly Ranking[];
}

/** Reads the environment and the file of secrets, which wins over it. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const file = env.SERVICE_ENV ?? "/run/secrets/service.env";
  if (existsSync(file)) {
    env = { ...env };
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m) env[m[1]!] = m[2]!.replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  const publicUrl = (env.PUBLIC_URL || "http://localhost:8080").replace(/\/+$/, "");
  const [repo, branch] = (env.CARDS_REPO ?? "zedja123/ZedjaCustomCards@main").split("@");
  const database = env.DATABASE || "data/service.db";
  const keyFile = env.MATCH_API_KEY_FILE ?? "/run/secrets/match-api.key";
  return {
    port: Number(env.PORT || 8080),
    database,
    publicUrl,
    downloadUrl: env.DOWNLOAD_URL || "https://github.com/zedja123/MASQPro/releases/latest/download/MASQProSetup.exe",
    game: { host: env.GAME_HOST || new URL(publicUrl).hostname, port: Number(env.GAME_PORT || 7911) },
    multirole: {
      url: env.MULTIROLE_URL || "http://server:7980",
      key: existsSync(keyFile) ? readFileSync(keyFile, "utf8").trim() : "",
    },
    botsUrl: env.BOTS_URL || "",
    videosUrl: env.VIDEOS_URL || "",
    highlights: { channel: env.HIGHLIGHTS_CHANNEL || "", replays: env.REPLAYS || "" },
    discord: {
      id: env.DISCORD_APP_ID || "",
      secret: env.DISCORD_CLIENT_SECRET || "",
      token: env.DISCORD_BOT_TOKEN || "",
      url: env.DISCORD_URL || "https://discord.com",
      cdn: env.DISCORD_CDN || env.DISCORD_URL || "https://cdn.discordapp.com",
    },
    rulings: {
      url: (env.RULINGS_URL || "https://db.ygoresources.com").replace(/\/+$/, ""),
      cache: database === ":memory:" ? database : join(dirname(database), "rulings.db"),
    },
    minVersion: env.MIN_VERSION || "0",
    cards: repo ? { url: `${env.GITHUB_API || "https://api.github.com"}/repos/${repo}/commits/${branch || "HEAD"}` } : null,
    rankings,
  };
}

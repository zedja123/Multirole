import { existsSync, readFileSync } from "node:fs";
import type { RoomSettings } from "./bot-backend.ts";

export interface Config {
  port: number;
  database: string;
  /** Address of this service for browsers and MASQPro, without a slash at the end. */
  publicUrl: string;
  downloadUrl: string;
  /** Address of the game server for players. */
  game: { host: string; port: number };
  multirole: { url: string; key: string };
  discord: { id: string; secret: string; token: string; url: string };
  /** The oldest MASQPro that can play ranked matches. */
  minVersion: string;
  /** Where the custom cards are, to tell clients that do not have the current ones. */
  cards: { url: string } | null;
  ranked: { format: string; bestOf: number; settings: RoomSettings };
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
  const keyFile = env.MATCH_API_KEY_FILE ?? "/run/secrets/match-api.key";
  return {
    port: Number(env.PORT || 8080),
    database: env.DATABASE || "data/service.db",
    publicUrl,
    downloadUrl: env.DOWNLOAD_URL || "https://github.com/zedja123/MASQPro/releases/latest",
    game: { host: env.GAME_HOST || new URL(publicUrl).hostname, port: Number(env.GAME_PORT || 7911) },
    multirole: {
      url: env.MULTIROLE_URL || "http://server:7980",
      key: existsSync(keyFile) ? readFileSync(keyFile, "utf8").trim() : "",
    },
    discord: {
      id: env.DISCORD_APP_ID || "",
      secret: env.DISCORD_CLIENT_SECRET || "",
      token: env.DISCORD_BOT_TOKEN || "",
      url: env.DISCORD_URL || "https://discord.com",
    },
    minVersion: env.MIN_VERSION || "0",
    cards: repo ? { url: `${env.GITHUB_API || "https://api.github.com"}/repos/${repo}/commits/${branch || "HEAD"}` } : null,
    ranked: {
      format: "Ranked",
      bestOf: 3,
      settings: { banlist: env.RANKED_BANLIST || "Ranked", allowed: 7, prerelease: false, timeLimit: 180 },
    },
  };
}

import { startBot } from "./bot/index.ts";
import { loadConfig } from "./config.ts";
import { Rulings } from "./rulings.ts";
import { startService } from "./service.ts";
import { Videos } from "./videos.ts";

const config = loadConfig();
const service = await startService(config);
console.log(`Listening on ${service.port} for ${config.publicUrl}`);
if (!config.multirole.key) console.error("There is no key for the match endpoint of Multirole: no ranked matches, no challenges");
if (!config.discord.secret) console.error("There is no DISCORD_CLIENT_SECRET: nobody can sign in");

const rulings = config.discord.token ? new Rulings(config.rulings) : null;
const bot = rulings
  ? await startBot(service.backend, {
      token: config.discord.token,
      applicationId: config.discord.id,
      rulings,
      videos: config.videosUrl ? new Videos(config.videosUrl) : null,
      highlights: service.highlights && { source: service.highlights, channel: config.highlights.channel },
      clientOptions: { rest: { api: `${config.discord.url}/api` } },
    })
  : null;

let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    await bot?.stop();
    rulings?.close();
    await service.stop();
    process.exit(0);
  });
}

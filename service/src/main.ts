import { startBot } from "./bot/index.ts";
import { loadConfig } from "./config.ts";
import { startService } from "./service.ts";

const config = loadConfig();
const service = await startService(config);
console.log(`Listening on ${service.port} for ${config.publicUrl}`);
if (!config.multirole.key) console.error("There is no key for the match endpoint of Multirole: no ranked matches, no challenges");
if (!config.discord.secret) console.error("There is no DISCORD_CLIENT_SECRET: nobody can sign in");

const bot = config.discord.token
  ? await startBot(service.backend, {
      token: config.discord.token,
      applicationId: config.discord.id,
      clientOptions: { rest: { api: `${config.discord.url}/api` } },
    })
  : null;

let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    await bot?.stop();
    await service.stop();
    process.exit(0);
  });
}

// node src/ban.ts <name> <days>: keeps a player out of ranked matches. 0 days ends it.
import { Accounts } from "./accounts.ts";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";

const [name, days] = process.argv.slice(2);
if (!name || !/^\d+$/.test(days ?? "")) {
  console.error("Use: node src/ban.ts <name> <days>");
  process.exit(2);
}
const accounts = new Accounts(openDb(loadConfig().database));
const account = accounts.byName(name);
if (!account) {
  console.error("Nobody has this name");
  process.exit(1);
}
accounts.ban(account.id, Number(days) ? Date.now() + Number(days) * 24 * 3600_000 : 0);
console.log(Number(days) ? `${account.name} is out for ${days} days` : `${account.name} can play`);

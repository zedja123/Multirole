// node src/backup.ts <file>: a copy of the database, also while the service runs.
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "./config.ts";

const [file] = process.argv.slice(2);
if (!file) {
  console.error("Use: node src/backup.ts <file>");
  process.exit(2);
}
const db = new DatabaseSync(loadConfig().database, { readOnly: true });
db.prepare("vacuum into ?").run(file);
db.close();

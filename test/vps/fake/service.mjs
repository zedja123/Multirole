import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

const env = readFileSync("/run/secrets/service.env", "utf8");
if (env.includes("BREAK")) throw new Error("broken on purpose");
writeFileSync("/service/data/accounts.db", "live database");
createServer((request, response) => {
	response.end(request.url === "/key" ? readFileSync("/run/secrets/match-api.key", "utf8") : "ok");
}).listen(8080);
process.on("SIGTERM", () => process.exit(0));

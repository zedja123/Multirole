import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";

const keyFile = "/run/secrets/match-api.key";
const key = existsSync(keyFile) ? readFileSync(keyFile, "utf8") : "none";
createServer((request, response) => response.end('{"rooms":[]}')).listen(7922);
createServer((request, response) => {
	fetch("http://service:8080/key").then((r) => r.text()).then(
		(text) => response.end(text === key ? "same key" : "other key"),
		(error) => response.end(String(error.cause ?? error)),
	);
}).listen(7911);
process.on("SIGTERM", () => process.exit(0));

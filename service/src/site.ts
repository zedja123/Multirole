import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { extname } from "node:path";

const TYPES: Record<string, string> = { ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".js": "text/javascript; charset=utf-8" };

interface File {
  type: string;
  data: Buffer;
  version: string;
}

/** The pictures, fonts and script of the home page, in memory: only these names can be asked for. */
const files = new Map<string, File>();
const folder = new URL("../site/", import.meta.url);
for (const name of readdirSync(folder)) {
  const type = TYPES[extname(name)];
  if (!type) continue;
  const data = readFileSync(new URL(name, folder));
  files.set(name, { type, data, version: createHash("sha256").update(data).digest("hex").slice(0, 10) });
}

export const siteFile = (name: string): File | undefined => files.get(name);

/** The address changes with the content, so browsers can keep a file for good. */
export function asset(name: string): string {
  const file = files.get(name);
  if (!file) throw new Error(`site/${name} is missing`);
  return `/site/${name}?${file.version}`;
}

import { createHmac } from "node:crypto";

/** MASQPro gets a new one with each answer to its state, every 10 s at most. */
export const PASS_SECONDS = 120;

/**
 * Tells Multirole who a player is, without a question to this service: `<contents>.<signature>`, both in base64url. The
 * contents are the time when it ends, the key of the photo (or nothing) and the name, one in each line. See
 * src/Multirole/Endpoint/Pass.cpp.
 */
export function signPass(key: string, name: string, photo: string, now = Date.now()): string {
  const contents = Buffer.from(`${Math.floor(now / 1000) + PASS_SECONDS}\n${photo}\n${name}`).toString("base64url");
  return `${contents}.${createHmac("sha256", key).update(`pass:${contents}`).digest("base64url")}`;
}

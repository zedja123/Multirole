import type { Account, Accounts, DiscordUser } from "./accounts.ts";
import type { Config } from "./config.ts";

const CHECK_TIME = 24 * 3600_000;
const TIMEOUT = 10_000;
/** Of 128 x 128 pixels: they are much smaller. */
const MAX_PHOTO = 256 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Who the players are in Discord. */
export class Discord {
  readonly redirectUri: string;
  #config: Config["discord"];
  #accounts: Accounts;
  #checking = new Set<number>();

  constructor(config: Config, accounts: Accounts) {
    this.redirectUri = `${config.publicUrl}/signin/callback`;
    this.#config = config.discord;
    this.#accounts = accounts;
  }

  /** The user who gave this code to the page. */
  async signIn(code: string): Promise<DiscordUser> {
    const { id, secret, url } = this.#config;
    const answer = await fetch(`${url}/api/oauth2/token`, {
      method: "POST",
      signal: AbortSignal.timeout(TIMEOUT),
      body: new URLSearchParams({ client_id: id, client_secret: secret, grant_type: "authorization_code", code, redirect_uri: this.redirectUri }),
    });
    if (!answer.ok) throw new Error(`Discord refused the code: ${answer.status}`);
    const { access_token } = (await answer.json()) as { access_token: string };
    return this.#user("@me", `Bearer ${access_token}`);
  }

  async #user(which: string, authorization: string): Promise<DiscordUser> {
    const answer = await fetch(`${this.#config.url}/api/v10/users/${which}`, { signal: AbortSignal.timeout(TIMEOUT), headers: { authorization } });
    if (!answer.ok) throw new Error(`Discord did not say who it is: ${answer.status}`);
    const { id, username, avatar } = (await answer.json()) as { id: string; username: string; avatar: string | null };
    if (!/^\d+$/.test(id)) throw new Error("Discord gave no id");
    // Without a photo, Discord shows one of its own.
    const photo = avatar && /^\w+$/.test(avatar) ? `avatars/${id}/${avatar}.png?size=128` : `embed/avatars/${(BigInt(id) >> 22n) % 6n}.png`;
    return { id, username, photo };
  }

  /** Never throws: without a photo the player still plays. */
  async savePhoto(account: Account, user: DiscordUser): Promise<void> {
    try {
      if (this.#accounts.photo(account.id)?.source !== user.photo) {
        const answer = await fetch(`${this.#config.cdn}/${user.photo}`, { signal: AbortSignal.timeout(TIMEOUT) });
        if (!answer.ok) throw new Error(String(answer.status));
        if (Number(answer.headers.get("content-length")) > MAX_PHOTO) throw new Error("too big");
        const image = Buffer.from(await answer.arrayBuffer());
        if (image.length > MAX_PHOTO || !image.subarray(0, PNG.length).equals(PNG)) throw new Error("not a small PNG");
        this.#accounts.setPhoto(account.id, user.photo, image);
      }
      this.#accounts.setChecked(account.id);
    } catch (e) {
      console.error("No photo from Discord:", e instanceof Error ? e.message : e);
    }
  }

  /** Reads the name and the photo again once a day. The bot can ask for any user; without one, they change at the next sign-in. */
  async refresh(account: Account): Promise<void> {
    if (!this.#config.token || !account.discord_id || account.checked > Date.now() - CHECK_TIME || this.#checking.has(account.id)) return;
    this.#checking.add(account.id);
    try {
      const user = await this.#user(account.discord_id, `Bot ${this.#config.token}`);
      this.#accounts.refresh(user);
      await this.savePhoto(account, user);
    } catch (e) {
      console.error("Discord:", e instanceof Error ? e.message : e);
    } finally {
      // Also after a failure: the next try is in a while.
      setTimeout(() => this.#checking.delete(account.id), 10 * 60_000).unref();
    }
  }
}

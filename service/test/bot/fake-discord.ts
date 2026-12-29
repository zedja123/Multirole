// A stand-in for Discord on this machine: the gateway (WebSocket) and the few REST routes that the bot uses.

import { createServer, type IncomingMessage, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";

// ws comes with discord.js, which uses it for the same protocol.
const requireFromDiscord = createRequire(createRequire(import.meta.url).resolve("discord.js"));
const { WebSocketServer } = requireFromDiscord("ws");

export const APPLICATION_ID = "1523725249252687953";
export const CHANNEL_ID = "500000000000000001";
/** The voice channel that the bot makes. */
export const CALL_ID = "700000000000000009";
export const GUILD_ID = "600000000000000001";

export interface Call {
	method: string;
	path: string;
	body: any;
}

export interface InteractionOptions {
	user: string;
	guildInstall?: boolean;
	memberPermissions?: bigint;
}

export class FakeDiscord {
	calls: Call[] = [];
	/** What the bot said about itself when it connected. */
	identify: any = null;
	/** The last status it sent after that. */
	presence: any = null;
	/** Status that edits of channel messages get. */
	channelEditStatus = 200;
	/** Permissions of everyone in the server, so also of the bot. */
	permissions = 1024n;
	/** More channels of the server. */
	channels: any[] = [];
	/** Status that the start of a connection gets. */
	gatewayStatus = 200;
	#server: Server;
	#sockets: any[] = [];
	#nextId = 1;

	constructor() {
		this.#server = createServer((request, response) => {
			void readBody(request).then(async (body) => {
				if (request.url!.startsWith("/test/")) {
					const result = await this.#control(request.url!, body).catch((error) => ({ error: String(error) }));
					return void response.end(JSON.stringify(result));
				}
				const path = decodeURIComponent(request.url!).replace(/^\/api\/v10/, "").replace(/\?.*$/, "");
				this.calls.push({ method: request.method!, path, body });
				const [status, answer] = this.#answer(request.method!, path, body, request.headers.authorization ?? "");
				if (status === 204) return void response.writeHead(204).end();
				response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(answer));
			});
		});
		new WebSocketServer({ server: this.#server }).on("connection", (socket: any) => this.#connect(socket));
	}

	/** Lets a test in another process press buttons: /test/command, /test/button, /test/edit. */
	async #control(path: string, body: any): Promise<unknown> {
		switch (path) {
			case "/test/ready":
				return this.waitFor("PUT", `/applications/${APPLICATION_ID}/commands`);
			case "/test/command": {
				const token = this.command(body.name, body.options, { user: body.user });
				return { token, ...(await this.callback(token)) };
			}
			case "/test/button": {
				const token = this.button(body.id, { user: body.user });
				return { token, ...(await this.callback(token)) };
			}
			case "/test/edit": {
				const edit = new RegExp(`/${body.token}/messages/@original$`);
				return (await this.waitFor("PATCH", edit, body.nth)).body;
			}
		}
		throw new Error(`Unknown: ${path}`);
	}

	async start(port = 0): Promise<void> {
		await new Promise<void>((resolve) => this.#server.listen(port, "127.0.0.1", resolve));
	}

	async stop(): Promise<void> {
		for (const socket of this.#sockets) socket.terminate();
		this.#server.closeAllConnections();
		await new Promise((resolve) => this.#server.close(resolve));
	}

	get api(): string {
		return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}/api`;
	}

	command(name: string, options: Record<string, string | number>, from: InteractionOptions): string {
		const users: Record<string, object> = {};
		const list = Object.entries(options).map(([key, value]) => {
			if (key === "player") users[value] = user(String(value));
			return { name: key, value, type: key === "player" ? 6 : typeof value === "number" ? 4 : 3 };
		});
		return this.#interaction(2, { id: "700", name, type: 1, options: list, resolved: { users } }, from);
	}

	/** /replay with a file, which is at `url`. */
	attach(name: string, url: string, size: number, from: InteractionOptions): string {
		const attachments = { 9: { id: "9", filename: name, url, proxy_url: url, size } };
		return this.#interaction(2, { id: "700", name: "replay", type: 1, options: [{ name: "file", value: "9", type: 11 }], resolved: { attachments } }, from);
	}

	/** A command of the menu of a message that has these files. */
	messageCommand(name: string, files: { filename: string; url: string; size: number }[], from: InteractionOptions): string {
		const id = "800000000000000002";
		const attachments = files.map((file, i) => ({ id: String(i + 1), proxy_url: file.url, ...file }));
		return this.#interaction(2, { id: "701", name, type: 3, target_id: id, resolved: { messages: { [id]: { ...message(id), attachments } } } }, from);
	}

	button(customId: string, from: InteractionOptions): string {
		return this.#interaction(3, { custom_id: customId, component_type: 2 }, from, message("800000000000000001"));
	}

	/** Waits for the nth request that matches. */
	async waitFor(method: string, path: string | RegExp, nth = 1): Promise<Call> {
		for (let i = 0; i < 300; i++) {
			const found = this.calls.filter(
				(call) => call.method === method && (typeof path === "string" ? call.path === path : path.test(call.path)),
			);
			if (found.length >= nth) return found[nth - 1]!;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		throw new Error(`No ${method} ${path}. Got: ${this.calls.map((c) => `${c.method} ${c.path}`).join(", ")}`);
	}

	/** The first answer to an interaction. */
	async callback(token: string): Promise<{ type: number; data: any }> {
		return (await this.waitFor("POST", new RegExp(`/${token}/callback$`))).body;
	}

	async edit(token: string): Promise<any> {
		return (await this.waitFor("PATCH", `/webhooks/${APPLICATION_ID}/${token}/messages/@original`)).body;
	}

	async followUp(token: string): Promise<any> {
		return (await this.waitFor("POST", `/webhooks/${APPLICATION_ID}/${token}`)).body;
	}

	/** What a player has typed in an option so far. */
	autocomplete(name: string, option: string, value: string, from: InteractionOptions): string {
		return this.#interaction(4, { id: "700", name, type: 1, options: [{ name: option, type: 3, value, focused: true }] }, from);
	}

	/** Chooses an option of a menu. */
	choose(customId: string, value: string, from: InteractionOptions): string {
		return this.#interaction(3, { custom_id: customId, component_type: 3, values: [value] }, from, message("800000000000000001"));
	}

	/** Chooses users in a menu of a channel. */
	select(customId: string, channelId: string, chosen: string[], from: InteractionOptions): string {
		const users = Object.fromEntries(chosen.map((id) => [id, user(id)]));
		const data = { custom_id: customId, component_type: 5, values: chosen, resolved: { users } };
		return this.#interaction(3, data, from, message("800000000000000001"), channelId);
	}

	#interaction(type: number, data: object, from: InteractionOptions, on?: object, channelId = CHANNEL_ID): string {
		const id = String(900000000000000000n + BigInt(this.#nextId++));
		const token = `token${id}`;
		// Discord ids hold the time, and the bot reads how old the interaction is from it.
		const snowflake = String(((BigInt(Date.now()) - 1420070400000n) << 22n) + BigInt(this.#nextId));
		this.#dispatch("INTERACTION_CREATE", {
			id: snowflake,
			application_id: APPLICATION_ID,
			type,
			data,
			token,
			version: 1,
			guild_id: GUILD_ID,
			channel_id: channelId,
			channel: { id: channelId, type: 0, name: "duels" },
			member: { user: user(from.user), roles: [], permissions: String(from.memberPermissions ?? 0n), joined_at: null },
			message: on,
			entitlements: [],
			authorizing_integration_owners: from.guildInstall === false ? { 1: from.user } : { 0: GUILD_ID },
			context: 0,
			locale: "en-US",
			app_permissions: "0",
			attachment_size_limit: 1000,
		});
		return token;
	}

	#dispatch(event: string, d: object): void {
		for (const socket of this.#sockets) socket.send(JSON.stringify({ op: 0, t: event, s: this.#nextId, d }));
	}

	#connect(socket: any): void {
		this.#sockets.push(socket);
		socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 40000 } }));
		socket.on("message", (raw: Buffer) => {
			const { op, d } = JSON.parse(raw.toString());
			if (op === 1) socket.send(JSON.stringify({ op: 11 }));
			if (op === 3) this.presence = d;
			if (op !== 2) return;
			this.identify = d;
			this.#dispatch("READY", {
				v: 10,
				user: { ...user(APPLICATION_ID), username: "MASQPro", bot: true },
				guilds: [{ id: GUILD_ID, unavailable: true }],
				session_id: "session",
				resume_gateway_url: this.api.replace(/^http/, "ws"),
				application: { id: APPLICATION_ID, flags: 0 },
			});
			// Discord sends the servers of the bot only with the intent Guilds, and a moment later: discord.js
			// mixes the order up when both arrive at the same instant.
			if (d.intents & 1) {
				const everyone = { id: GUILD_ID, name: "@everyone", permissions: String(this.permissions), position: 0 };
				const me = { user: { ...user(APPLICATION_ID), username: "MASQPro", bot: true }, roles: [], joined_at: null };
				const hidden = [{ id: GUILD_ID, type: 0, allow: "0", deny: "1024" }];
				const channels = [[], hidden].map((permission_overwrites, i) => ({ id: `70000000000000000${i}`, type: 0, permission_overwrites }));
				const lists = { channels: [...channels, ...this.channels], threads: [], members: [me], emojis: [], stickers: [], features: [] };
				const guild = { id: GUILD_ID, name: "Server", owner_id: "1", roles: [everyone], ...lists };
				setTimeout(() => this.#dispatch("GUILD_CREATE", guild), 20);
			}
		});
	}

	#answer(method: string, path: string, body: any, authorization: string): [number, unknown] {
		if (path === "/gateway/bot") {
			if (this.gatewayStatus !== 200) return [this.gatewayStatus, { code: 0, message: "No" }];
			const limit = { total: 1000, remaining: 1000, reset_after: 0, max_concurrency: 1 };
			return [200, { url: this.api.replace(/^http/, "ws"), shards: 1, session_start_limit: limit }];
		}
		// Sign-in, where the code is the id of the user.
		if (path === "/api/oauth2/token") return [200, { access_token: new URLSearchParams(body).get("code") }];
		if (path === "/users/@me") return [200, user(authorization.replace("Bearer ", ""))];
		if (path.endsWith("/callback")) return [204, null];
		if (method === "PUT" && path.endsWith("/commands")) {
			return [200, body.map((command: object, i: number) => ({ ...command, id: String(700 + i), version: "1" }))];
		}
		if (path.startsWith("/channels/") && this.channelEditStatus !== 200) {
			return [this.channelEditStatus, { code: 50001, message: "Missing Access" }];
		}
		if (method === "POST" && path === `/guilds/${GUILD_ID}/channels`) {
			return [201, { ...body, id: CALL_ID, guild_id: GUILD_ID }];
		}
		if (method === "DELETE" && path.startsWith("/channels/")) return [200, { id: path.split("/")[2], type: 2 }];
		if (method === "PUT" && path.includes("/permissions/")) return [204, null];
		const member = path.match(/^\/guilds\/\d+\/members\/(\d+)$/);
		if (member) return [200, { user: user(member[1]!), roles: [], joined_at: null }];
		return [200, message("800000000000000001")];
	}
}

function user(id: string): object {
	return { id, username: `user${id.slice(-1)}`, discriminator: "0", global_name: null, avatar: null, bot: id.endsWith("9") };
}

function message(id: string): object {
	return {
		id,
		channel_id: CHANNEL_ID,
		author: user(APPLICATION_ID),
		content: "",
		timestamp: "2026-01-01T00:00:00Z",
		edited_timestamp: null,
		tts: false,
		mention_everyone: false,
		mentions: [],
		mention_roles: [],
		attachments: [],
		embeds: [],
		pinned: false,
		type: 0,
	};
}

async function readBody(request: IncomingMessage): Promise<any> {
	let text = "";
	for await (const chunk of request) text += chunk;
	const isJson = request.headers["content-type"]?.startsWith("application/json");
	return isJson ? JSON.parse(text) : text || null;
}

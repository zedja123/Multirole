/** The program of videos/, which makes videos of replays. See videos/README.md. */
export class Videos {
	#url: string;

	constructor(url: string) {
		this.#url = url;
	}

	/** The id of the video, which fits in `limit` bytes, or null if too many wait already. */
	async add(replay: Uint8Array<ArrayBuffer>, limit: number): Promise<string | null> {
		const r = await this.#call(`/videos?limit=${limit}`, { method: "POST", body: replay });
		if (r.status === 503) return null;
		return ((await ok(r).json()) as { id: string }).id;
	}

	async state(id: string): Promise<VideoState> {
		return (await ok(await this.#call(`/videos/${id}`)).json()) as VideoState;
	}

	async file(id: string): Promise<Buffer> {
		return Buffer.from(await ok(await this.#call(`/videos/${id}/file`)).arrayBuffer());
	}

	#call(path: string, options: RequestInit = {}): Promise<Response> {
		return fetch(this.#url + path, { ...options, signal: AbortSignal.timeout(30_000) });
	}
}

export interface VideoState {
	state: "waiting" | "working" | "ready" | "failed";
	/** Videos that are made before this one. */
	before: number;
	/** The replay is longer than the longest video, which has only its start. */
	cut: boolean;
}

function ok(r: Response): Response {
	if (!r.ok) throw new Error(`The program for replay videos answered ${r.status}`);
	return r;
}

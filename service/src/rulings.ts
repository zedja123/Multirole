// Official rulings from YGOResources (db.ygoresources.com), which copies Konami's Q&A with English translations.
// Its rules: ask only for what is needed, keep it, and use the cache revision to learn what changed.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const NAMES = "/data/idx/card/name/en";
const DAY_MS = 86_400_000;
const MAX_WAITING = 40;

export interface CardName {
  id: number;
  name: string;
}

export interface Ruling {
  id: number;
  date: string | null;
  title: string;
  question: string;
  answer: string;
  /** What a reader must know: differences in the TCG, a precedent, a text without translation. */
  notes: string[];
}

export interface RulingsOptions {
  url: string;
  /** File of the cache. Losing it is harmless. */
  cache: string;
  /** Least time between two requests. */
  gapMs?: number;
  now?: () => number;
}

/** The site does not answer, or too many questions are waiting. */
export class RulingsUnavailable extends Error {}

export class Rulings {
  #url: string;
  #gapMs: number;
  #now: () => number;
  #db: DatabaseSync;
  #queue: Promise<unknown> = Promise.resolve();
  #waiting = 0;
  #loading = new Map<string, Promise<any>>();
  #checking: Promise<void> | null = null;
  #names: { list: (CardName & { key: string })[]; byId: Map<number, string> } | null = null;

  constructor({ url, cache, gapMs = 200, now = Date.now }: RulingsOptions) {
    this.#url = url;
    this.#gapMs = gapMs;
    this.#now = now;
    if (cache !== ":memory:") mkdirSync(dirname(cache), { recursive: true });
    this.#db = new DatabaseSync(cache);
    this.#db.exec(`
      pragma journal_mode = wal;
      pragma synchronous = normal;
      create table if not exists files (path text primary key, json text not null) strict;
      create table if not exists state (one integer primary key check (one = 1), revision text not null, checked integer not null) strict;
    `);
  }

  close(): void {
    this.#db.close();
  }

  cardUrl(id: number): string {
    return `${this.#url}/card#${id}`;
  }

  rulingUrl(id: number): string {
    return `${this.#url}/qa#${id}`;
  }

  /** Cards whose name has the text, the closest first. */
  async search(text: string, limit: number): Promise<CardName[]> {
    const { list } = await this.#cardNames();
    const wanted = fold(text);
    if (!wanted) return [];
    const rank = (key: string) => (key === wanted ? 0 : key.startsWith(wanted) ? 1 : ` ${key}`.includes(` ${wanted}`) ? 2 : 3);
    return list
      .filter(({ key }) => key.includes(wanted))
      .sort((a, b) => rank(a.key) - rank(b.key) || a.key.length - b.key.length || (a.key < b.key ? -1 : 1))
      .slice(0, limit)
      .map(({ id, name }) => ({ id, name }));
  }

  /** The card of an exact name, or the only one that has the text in its name. */
  async card(text: string): Promise<CardName | null> {
    const found = await this.search(text, 2);
    return found[0] && (found.length === 1 || fold(found[0].name) === fold(text)) ? found[0] : null;
  }

  async cardName(id: number): Promise<string | null> {
    return (await this.#cardNames()).byId.get(id) ?? null;
  }

  /** Numbers of the Q&As that involve all the cards, the newest first. */
  async about(cards: number[]): Promise<number[]> {
    let found: number[] | null = null;
    for (const card of cards) {
      const ids: number[] = (await this.#get(`/data/card/${card}`))?.qaIndex ?? [];
      found = found ? found.filter((id) => ids.includes(id)) : [...new Set(ids)];
    }
    return (found ?? []).sort((a, b) => b - a);
  }

  async ruling(id: number): Promise<Ruling | null> {
    const data = await this.#get(`/data/qa/${id}`);
    const { en, ja } = data?.qaData ?? {};
    const text = en ?? ja;
    if (!text) return null;
    const { byId } = await this.#cardNames();
    const read = (raw: unknown) =>
      String(raw ?? "").replace(/<<(-?\d+)>>/g, (_, card) => `"${byId.get(Number(card)) ?? `card ${card}`}"`).trim();
    const notes: string[] = [];
    for (const note of data.notes?.invalid_tcg ?? []) notes.push(`May differ in the TCG: ${read(note.body)}`);
    for (const note of data.notes?.precedent ?? []) notes.push(`Precedent: ${read(note.body)}`);
    if (!en) notes.push("Not translated yet: this is the Japanese text.");
    if (!ja) notes.push("Konami's Japanese original is missing, so this ruling may have been withdrawn.");
    if (en?.translationStatus === "outdated") notes.push("The Japanese text changed after this translation.");
    return {
      id,
      date: (ja?.thisSrc ?? en?.thisSrc)?.date ?? null,
      title: read(text.title || text.question),
      question: read(text.question || text.title),
      answer: read(text.answer),
      notes,
    };
  }

  async #cardNames() {
    const index = await this.#get(NAMES, () => this.#names !== null);
    if (index === undefined) return this.#names!;
    const list = [];
    const byId = new Map<number, string>();
    for (const [name, ids] of Object.entries(index ?? {}) as [string, number[]][]) {
      // Negative numbers are Skill Cards, which have no rulings.
      const id = Math.max(...ids);
      if (id > 0) list.push({ id, name, key: fold(name) });
      for (const each of ids) if (!byId.has(each)) byId.set(each, name);
    }
    return (this.#names = { list, byId });
  }

  /** The JSON of a path, or null where the site has nothing. With `known`, undefined if the caller can keep what it has. */
  async #get(path: string, known?: () => boolean): Promise<any> {
    await this.#checkForChanges();
    if (known?.()) return undefined;
    const row = this.#db.prepare("select json from files where path = ?").get(path) as { json: string } | undefined;
    if (row) return JSON.parse(row.json);
    let loading = this.#loading.get(path);
    if (!loading) {
      loading = this.#request(path).then(({ data, revision }) => {
        if (data === null) return null;
        this.#db.prepare("insert or replace into files values (?, ?)").run(path, JSON.stringify(data));
        // The oldest revision counts: files that came later are asked for again at worst.
        if (revision) this.#db.prepare("insert or ignore into state values (1, ?, ?)").run(revision, this.#now());
        return data;
      });
      this.#loading.set(path, loading);
      void loading.catch(() => {}).then(() => this.#loading.delete(path));
    }
    return loading;
  }

  /** Once a day, forgets the files that changed on the site. Without an answer, the old ones serve for another hour. */
  async #checkForChanges(): Promise<void> {
    const state = this.#db.prepare("select revision, checked from state").get() as { revision: string; checked: number } | undefined;
    if (!state || this.#now() - state.checked < DAY_MS) return;
    this.#checking ??= (async () => {
      const save = this.#db.prepare("update state set revision = ?, checked = ?");
      try {
        const { data, revision } = await this.#request(`/manifest/${state.revision}`);
        const forget = this.#db.prepare("delete from files where path = ?");
        for (const path of leaves(data ?? {})) {
          forget.run(path);
          if (path === NAMES) this.#names = null;
        }
        save.run(revision ?? state.revision, this.#now());
      } catch (error) {
        console.error("Rulings: no check for changes:", error);
        save.run(state.revision, this.#now() - DAY_MS + 3_600_000);
      }
    })().finally(() => (this.#checking = null));
    await this.#checking;
  }

  /** One request at a time, with a pause after each. */
  #request(path: string): Promise<{ data: any; revision: string | null }> {
    if (this.#waiting >= MAX_WAITING) return Promise.reject(new RulingsUnavailable("Too many requests are waiting"));
    this.#waiting++;
    const result = this.#queue.then(async () => {
      try {
        const response = await fetch(this.#url + path, { signal: AbortSignal.timeout(10_000) });
        if (response.status === 404) return { data: null, revision: null };
        if (!response.ok) throw new Error(`status ${response.status}`);
        return { data: await response.json(), revision: response.headers.get("x-cache-revision") };
      } catch (error) {
        throw new RulingsUnavailable(`${this.#url}${path}: ${error instanceof Error ? error.message : error}`);
      } finally {
        this.#waiting--;
      }
    });
    this.#queue = result.catch(() => {}).then(() => new Promise((resolve) => setTimeout(resolve, this.#gapMs)));
    return result;
  }
}

function fold(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** {"data": {"card": {"4007": 1}}} names /data/card/4007. */
function* leaves(tree: Record<string, unknown>, prefix = ""): Generator<string> {
  for (const [key, value] of Object.entries(tree)) {
    if (value && typeof value === "object") yield* leaves(value as Record<string, unknown>, `${prefix}/${key}`);
    else yield `${prefix}/${key}`;
  }
}

// A stand-in for db.ygoresources.com with a few cards and rulings.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const text = (question: string, answer: string, more: object = {}) => ({ title: question, question, answer, ...more });
const source = { thisSrc: { date: "2024-05-01", type: 0 } };

export class RulingsSite {
  requests: string[] = [];
  revision = 10;
  down = false;
  files: Record<string, unknown> = {
    "/data/idx/card/name/en": { "Skill Drain": [5740], "Drain Shield": [6000], "Forbidden Chalice": [8000], "Café *Star*": [8100], "Skill Drainer": [5741], "Destiny Draw": [-21, 6950], "Only a Skill": [-3] },
    "/data/card/5740": { qaIndex: [1, 2, 3, 4, 5, 6, 7] },
    "/data/card/8000": { qaIndex: [7, 9] },
    "/data/card/6000": { qaIndex: [] },
    "/data/card/8100": { qaIndex: [8] },
    "/data/qa/8": { qaData: { ja: { ...text("質問", "答え"), ...source } }, notes: {} },
    "/data/qa/9": { qaData: { ja: { ...text("a", "b"), ...source }, en: text("Long?", "word ".repeat(1200)) }, notes: {} },
  };
  #server: Server;

  constructor() {
    for (let id = 1; id <= 7; id++) {
      this.files[`/data/qa/${id}`] = {
        qaData: { ja: { ...text("質問", "答え"), ...source }, en: text(`Is <<5740>> right in case ${id}?`, `Yes, *${id}* times.`) },
        notes: id === 7 ? { invalid_tcg: [{ body: "<<8000>> has another text." }] } : {},
      };
    }
    this.#server = createServer((request, response) => {
      this.requests.push(request.url!);
      const body = this.files[request.url!];
      if (this.down) return void response.writeHead(503).end();
      if (body === undefined) return void response.writeHead(404).end("null");
      response.writeHead(200, { "content-type": "application/json", "x-cache-revision": String(this.revision) }).end(JSON.stringify(body));
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  get url(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }
}

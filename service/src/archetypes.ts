import { readFileSync } from "node:fs";
import { e } from "./html.ts";
import { asset, siteFile } from "./site.ts";

/** Where a card is: column, row, 1 for its back, height in the pile, 1 when it has left the board. */
type Place = [x: number, y: number, back: number, z: number, gone: number];
interface Archetype {
  id: string;
  name: string;
  line: string;
  /** What the combo leaves. */
  end: string;
  fan: number[];
  cards: [code: number, name: string][];
  /** The cards that move, 0 for a card that only shows its back. */
  board: number[];
  start: Place[];
  last: Place[];
  steps: string[];
  /** For each step, its moves: the card that acts (within the archetype) and the new places. */
  frames: [number, Record<string, Place>][][];
  from_: string[];
}

// Made from the messages of the duel engine while it played each combo: see tools/combos.py.
const all: Archetype[] = JSON.parse(readFileSync(new URL("../site/archetypes.json", import.meta.url), "utf8"));
/** An archetype without its card pictures in site/ is only named. */
const archetypes = all.filter(({ cards }) => cards.every(([code]) => siteFile(`${code}.webp`)));
const others = all.filter((archetype) => !archetypes.includes(archetype)).map(({ name }) => name);
const list = new Intl.ListFormat("en-US");

/** Whose art is on the cards, as far as an image search found it. */
const artists: Record<string, [name: string, link?: string][]> = {
  prismiant: [["ChatGPT"]],
  wiccanthrope: [["Midjourney"]],
  ashens: [
    ["Wojtek Depczyński", "https://www.artstation.com/wojtek-depczynski"],
    ["Vulpes-Ibculta", "https://www.deviantart.com/vulpes-ibculta"],
    ["oukaen", "https://www.deviantart.com/oukaen"],
    ["CircuitDruid", "https://www.deviantart.com/circuitdruid"],
    ["phamoz", "https://www.pixiv.net/artworks/56537828"],
    ["onlychasing-safety", "https://www.deviantart.com/onlychasing-safety"],
  ],
  "build-rider": [
    ["Twai", "https://twitter.com/_twai"],
    ["otokamu", "https://www.pixiv.net/users/5978641"],
    ["紫のりゅうき", "https://www.pixiv.net/users/1630087"],
    ["べがぜっと", "https://www.pixiv.net/users/13668624"],
    ["ミド", "https://www.pixiv.net/users/2626749"],
    ["ashmish", "https://www.pixiv.net/users/5114720"],
  ],
  lavoisier: [["Bushiroad (Cardfight!! Vanguard)"]],
  milacresy: [["Cygames (Shadowverse, Rage of Bahamut)"], ["irua", "https://www.pixiv.net/users/484261"], ["nejita", "https://twitter.com/nejimakick"]],
};
const from: Record<string, string> = { ashens: " The characters are from Dark Souls by FromSoftware.", "build-rider": " The characters are from Kamen Rider Build by Ishimori Productions and Toei." };
const credit = (id: string) =>
  artists[id]
    ? `\n  <p class="credit">Card art ${id === "prismiant" || id === "wiccanthrope" ? "made with" : "includes work by"} ${artists[id].map(([name, link]) => (link ? `<a href="${link}" rel="noopener">${e(name)}</a>` : e(name))).join(", ")}.${from[id] ?? ""}</p>`
    : "";

const small = (code: number, alt: string) => `<img src="${asset(`${code}-small.webp`)}" width="260" height="379" alt="${e(alt)}" loading="lazy">`;
const at = ([x, y, back, z, gone]: Place) => `--x:${x};--y:${y};z-index:${z + 20}${back ? ";--f:180deg" : ""}${gone ? ";opacity:0" : ""}`;

export const archetypeButtons = () => `<ul class="names" aria-label="Custom archetypes">${archetypes
  .map(({ id, name, fan }) => `<li><button popovertarget="${id}">${`<span class="fan" aria-hidden="true">${fan.map((code) => small(code, "")).join("")}</span>`}${e(name)}</button></li>`)
  .join("")}${others.length ? `<li class="others">${e(list.format(others))} are in the game too.</li>` : ""}</ul>`;

function preview({ id, name, line, end, cards, board, start, last, steps, frames, from_ }: Archetype): string {
  const names = new Map(cards);
  const data = { start, frames: frames.map((step) => step.map(([code, moves]) => [code && `${Math.floor(cards[0]![0] / 100) * 100 + code}`, moves])) };
  const zones = [..."01234"].flatMap((n) => [2, 3].map((y) => [1 + Number(n), y, ""])).concat([[2, 1, ""], [4, 1, ""], [6, 1, "Banished"], [6, 2, "GY"], [0, 2, "Field"]]);
  const boss = last.findIndex((place, i) => board[i] && place[1] < 3 && place[0] > 0 && place[0] < 6 && board[i] === Math.max(...board.filter((_, k) => last[k]![1] < 3 && last[k]![0] > 0 && last[k]![0] < 6 && last[k]![3] > 0)));
  const shown = board[boss] || cards[0]![0];
  return `<div popover id="${id}" class="combo ${id}" role="dialog" aria-labelledby="${id}-name" data-combo="${e(JSON.stringify(data))}">
  <i class="rays" aria-hidden="true"></i>
  <button class="close" popovertarget="${id}" popovertargetaction="hide">Close</button>
  <header><h2 id="${id}-name">${e(name)}</h2><p>${e(line)}</p></header>
  <div class="stage"><div class="board" role="img" aria-label="Duel field that shows the combo">
    ${zones.map(([x, y, label]) => `<i class="zone" style="--x:${x};--y:${y}">${label}</i>`).join("")}
    <i class="zone pile" style="--x:0;--y:3">Extra</i><i class="zone pile" style="--x:6;--y:3">Deck</i>
    ${board.map((code, i) => `<div class="card" style="${at(last[i]!)}">${code ? small(code, "") : ""}<i></i></div>`).join("")}
  </div></div>
  <div class="tell">
    <p class="from">Starts with ${e(from_.join(" and "))}</p>
    <p class="controls" hidden><button data-do="back">Back</button><button data-do="play">Pause</button><button data-do="next">Next</button></p>
    <ol>${steps.map((step, i) => `<li value="${i + 1}">${e(step)}</li>`).join("")}</ol>
    <p class="end">${e(end)}</p>
  </div>
  <figure><img src="${asset(`${shown}.webp`)}" width="580" height="845" alt="${e(names.get(shown)!)}" loading="lazy"></figure>
  <h3>All ${cards.length} cards</h3>
  <ul class="cards">${cards.map(([code, card]) => `<li><a href="${asset(`${code}.webp`)}" data-card="${code}">${small(code, card)}</a></li>`).join("")}</ul>${credit(id)}
</div>`;
}

export const archetypePreviews = () => archetypes.map(preview).join("\n");

export const archetypeStyle = () => `
.names { display: grid; grid-template-columns: repeat(${Math.min(3, archetypes.length)}, 1fr); gap: 2.2rem 1.25rem; align-content: start; }
.names button { all: unset; box-sizing: border-box; display: block; width: 100%; cursor: pointer; font: 400 clamp(1rem, 1.45vw, 1.3rem)/1.2 Dela, sans-serif; color: #54092f; text-align: center; }
.names button:focus-visible { outline: 3px solid var(--suit); outline-offset: 6px; }
.fan { display: block; position: relative; height: clamp(8rem, 12.5vw, 12rem); margin-bottom: .7rem; perspective: 60rem; }
.fan img { position: absolute; height: 88%; width: auto; left: 50%; bottom: 0; translate: -50% 0; transform-origin: 50% 110%; box-shadow: 0 .5rem 1rem #7a0f3a88; transition: transform .25s cubic-bezier(.2, .9, .3, 1); }
.fan img:nth-child(1) { transform: rotate(-13deg); } .fan img:nth-child(3) { transform: rotate(13deg); }
.fan img:nth-child(2) { z-index: 1; transform: translateY(-6%); } .fan img:nth-child(3) { z-index: 2; }
button:hover .fan img:nth-child(1) { transform: rotate(-22deg) translateX(-6%); } button:hover .fan img:nth-child(2) { transform: translateY(-13%); } button:hover .fan img:nth-child(3) { transform: rotate(22deg) translateX(6%); }

.credit { grid-column: 1 / -1; margin: 0; font-size: .9rem; } .credit a { color: inherit; }
${archetypes.length < 3 ? "@media (min-width: 60.01rem) { .fan { height: 17rem; } }\n" : ""}@media (min-width: 60.01rem) { .live .tell ol { position: relative; max-height: max(11rem, calc(100vh - 26rem)); overflow: hidden auto; scrollbar-width: thin; scrollbar-color: #fff8 transparent; } }
.others { grid-column: 1 / -1; max-width: 34em; }
html:has(.combo:popover-open) { overflow: hidden; }
.combo { --x: 32%; --y: 46%; --ray: #ffffff12; box-sizing: border-box; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none; margin: 0; border: 0; padding: 1.75rem max(1.25rem, calc((100vw - 82rem) / 2)) 3rem; color: #fff; overflow: hidden auto; overscroll-behavior: contain;
  background: radial-gradient(circle at var(--x) var(--y), var(--glow) 0, var(--deep) 46%, #0d0718) fixed; }
.combo:popover-open { display: grid; grid-template-columns: minmax(0, 1fr) 16rem minmax(14rem, 19rem); gap: 1.25rem 2.5rem; align-items: start; align-content: start; }
.combo .rays { position: fixed; inset: 0; pointer-events: none; }
.combo > :not(.rays) { position: relative; }
.prismiant { --glow: #6fb7c9; --deep: #243f63; } .wiccanthrope { --glow: #a43bb4; --deep: #371d6d; } .ashens { --glow: #a8481c; --deep: #3a1a1c; }
.lavoisier { --glow: #c02b45; --deep: #56143c; } .build-rider { --glow: #3a6bd6; --deep: #3d1c5c; } .milacresy { --glow: #5f58d8; --deep: #2a1d63; }
.combo > header { grid-column: 1 / -1; padding-right: 7rem; }
.combo h2 { font-size: clamp(1.9rem, 4vw, 3.4rem); }
.combo header p { margin: .4rem 0 0; font-size: 1.2rem; max-width: 46em; }
.combo > .close { position: fixed; z-index: 90; top: 1.5rem; right: max(1.25rem, calc((100vw - 82rem) / 2)); }
.combo button { font: 700 1rem Zen, sans-serif; color: var(--suit); background: #fff; border: 0; padding: .65rem 1.15rem; cursor: pointer; box-shadow: 0 .3rem 0 #0006; }
.combo button:active { translate: 0 .2rem; box-shadow: 0 .1rem 0 #0006; }
.stage { perspective: 70rem; }
.board { container-type: inline-size; position: relative; width: min(100%, 76svh); aspect-ratio: 7 / 6.45; margin: 0 auto; transform-style: preserve-3d; transform: rotateX(18deg); }
.zone, .card { position: absolute; left: 0; top: 0; width: 11.6cqw; height: 16.9cqw; transform: translate(calc((var(--x) + .5) * 100cqw / 7 - 50%), calc(var(--y) * 18.2cqw)); }
.zone { border: 1px solid #fff5; background: #0003; font: 700 max(.6rem, 1.9cqw)/1 Zen, sans-serif; color: #fffb; display: grid; place-items: end center; padding-bottom: .3em; }
.card { transform: translate(calc((var(--x) + .5) * 100cqw / 7 - 50%), calc(var(--y) * 18.2cqw)) rotateY(var(--f, 0deg)); transform-style: preserve-3d; transition: transform .6s cubic-bezier(.3, .1, .2, 1), opacity .4s; }
.card img, .card i, .pile::before { position: absolute; inset: 0; width: 100%; height: 100%; backface-visibility: hidden; box-shadow: 0 .4cqw 1.4cqw #000a; }
.card i, .pile::before { content: ""; background: url(${asset("back.svg")}) 0 0 / 100% 100%; }
.card i { transform: rotateY(180deg); }
.pile { border: 0; z-index: 1; } .pile::before { box-shadow: .3cqw .5cqw 0 #0b0418, .6cqw 1cqw 0 #2f1a63, 1cqw 1.6cqw 1.4cqw #000a; z-index: -1; }
.pile { display: block; padding: 17.9cqw 0 0; text-align: center; color: #fff; background: none; }
.card.acts img { box-shadow: 0 0 0 .5cqw #fff, 0 0 4cqw var(--amber); }
.combo figure { margin: 0; grid-column: 2; grid-row: 2; }
.combo figure img { display: block; width: 100%; height: auto; box-shadow: 0 1.2rem 2.4rem #000a; }
.tell { grid-column: 3; grid-row: 2; }
.tell p { margin: 0; }
.from { font-weight: 700; color: var(--amber); }
.combo .controls { display: flex; gap: .6rem; margin: 1rem 0 0; } .controls[hidden] { display: none; }
.controls button { flex: 1; padding-inline: .5rem; }
.tell ol { margin: 1.2rem 0; padding: 0 0 0 1.5rem; line-height: 1.45; font-size: 1rem; }
.tell li { margin-bottom: .55rem; padding-left: .3rem; }
.tell li::marker { font-weight: 700; color: var(--amber); }
.live .tell li { color: #fffb; cursor: pointer; } .live .tell li.now { color: #fff; font-weight: 700; }
.end { font-weight: 700; }
.combo h3 { grid-column: 1 / -1; margin-top: 1rem; }
.cards { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(auto-fill, minmax(7.5rem, 1fr)); gap: .9rem; }
.cards a { display: block; } .cards img { display: block; width: 100%; height: auto; transition: transform .2s; box-shadow: 0 .4rem .9rem #0008; }
.cards a:hover img { transform: translateY(-.35rem); }
@media (max-width: 60rem) {
  .names { grid-template-columns: 1fr 1fr; gap: 1.75rem 1rem; }
  .names button { font-size: 1.15rem; } .fan { height: 10.5rem; }
  .combo { --x: 50%; --y: 40%; padding-top: 1.1rem; }
  .combo:popover-open { grid-template-columns: minmax(0, 1fr); gap: 1rem; }
  .combo > header p { font-size: 1.05rem; padding-right: 0; } .combo > header { padding-right: 0; } .combo h2 { padding-right: 6rem; }
  .combo > .close { top: 1rem; }
  .board { width: min(100%, 60svh); }
  .tell, .combo figure { grid-column: 1; grid-row: auto; }
  .combo figure img { max-width: 20rem; margin: 0 auto; }
  .live .tell li:not(.now) { display: none; } .live .tell ol { min-height: 6.2em; font-size: 1.0625rem; } .live .tell li.now { font-weight: 500; }
  .cards { grid-template-columns: repeat(3, 1fr); }
}
@media (min-width: 60.01rem) and (max-width: 80rem) { .combo:popover-open { grid-template-columns: minmax(0, 1fr) 17rem; } .stage { grid-row: 2 / 4; } .combo figure { grid-row: 3; } .tell { grid-column: 2; } }
.at-once .card { transition: none; }
@media (prefers-reduced-motion: reduce) { .card, .fan img, .cards img { transition: none; } }
`;

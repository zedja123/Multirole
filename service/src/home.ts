import { archetypeButtons, archetypePreviews, archetypeStyle } from "./archetypes.ts";
import type { LadderEntry } from "./bot-backend.ts";
import { e } from "./html.ts";
import { asset } from "./site.ts";

export interface HomeData {
  publicUrl: string;
  /** The Windows installer. The other files are beside it. */
  downloadUrl: string;
  appId: string;
  ladders: { id: string; name: string; players: LadderEntry[] }[];
  /** To offer the file for the system of the visitor first. */
  userAgent: string;
}

interface Download {
  system: string;
  label: string;
  file: string;
  /** HTML. */
  note: string;
  /** What the visitor needs before the file is of use: the big button then leads to the list. */
  needs?: string;
  is?: RegExp;
}

// The order counts: Android also says Linux, and iPhone also says Mac OS X.
const DOWNLOADS: readonly Download[] = [
  { system: "Windows", label: "Windows", file: "MASQProSetup.exe", note: "64-bit. Updates itself.", is: /Windows/ },
  { system: "Android", label: "Android", file: "MASQPro.apk", note: "Experimental. Allow your browser to install apps when Android asks.", is: /Android/ },
  { system: "Debian, Ubuntu, Mint", label: "Linux (.deb)", file: "MASQPro-linux.deb", note: "Updates itself.", is: /Linux|X11/ },
  { system: "Other Linux", label: "Linux (AppImage)", file: "MASQPro-linux.AppImage", note: "Make the file executable, then open it. Updates itself." },
  { system: "macOS", label: "macOS", file: "MASQPro-macos.dmg", note: "Experimental, for Intel and Apple chips. Drag MASQPro to Applications. The first time, allow it with Open Anyway in System Settings &gt; Privacy &amp; Security.", is: /Macintosh/ },
  {
    system: "iPhone and iPad",
    label: "iPhone",
    file: "MASQPro-ios.ipa",
    note: 'Experimental, not yet tested on a real device. Not in the App Store: install it with <a href="https://altstore.io">AltStore</a> or <a href="https://sideloadly.io">Sideloadly</a> and your own Apple account. A free account must renew it every 7 days.',
    needs: "AltStore or Sideloadly",
    is: /iPhone|iPad/,
  },
];

function ownDownload(userAgent: string): Download | undefined {
  const found = /iPhone|iPad|Android/.exec(userAgent)?.[0];
  return DOWNLOADS.find((d) => d.is?.test(found ?? userAgent));
}

const picture = (name: string, width: number, height: number, alt: string, sizes: string, first = false) =>
  `<img class="art" src="${asset(`${name}.webp`)}" srcset="${asset(`${name}-small.webp`)} ${Math.round(width / 2)}w, ${asset(`${name}.webp`)} ${width}w" sizes="${sizes}" width="${width}" height="${height}" alt="${e(alt)}"${first ? ' fetchpriority="high"' : ' loading="lazy"'}>`;

/** A table seen from above. The names are the seats that play. */
function table(seats: number): string {
  const all = [
    [4, 74, 1],
    [4, 4, 2],
    [84, 4, 3],
    [84, 74, 4],
  ] as const;
  const used = seats === 2 ? ([[4, 74, 1], [4, 4, 2]] as const) : all;
  return `<svg viewBox="0 0 160 126" aria-hidden="true">${used
    .map(([x, y, n]) => {
      const empty = n > seats;
      return `<g class="${empty ? "empty" : "seat"}"><rect x="${x}" y="${y}" width="72" height="48" rx="5"/>${empty ? "" : `<text x="${x + 36}" y="${y + 33}">${n}</text>`}</g>`;
    })
    .join("")}</svg>`;
}

/** The city around a block. The near houses have the colour of the next block and stand in front of the character. */
const SCENE = '<div class="scene" aria-hidden="true"><i class="rays"></i><i class="far"></i></div><i class="near" aria-hidden="true"></i><i class="fly" aria-hidden="true"></i><i class="fly" aria-hidden="true"></i>';

const ladderTable = (players: LadderEntry[]) =>
  players.length
    ? `<table><thead><tr><th scope="col">Player</th><th scope="col">Rating</th><th scope="col">Won</th><th scope="col">Lost</th></tr></thead><tbody>
${players.map((a) => `<tr><td><b>${a.position}</b> ${e(a.name)}</td><td>${a.rating}</td><td>${a.wins}</td><td>${a.losses}</td></tr>`).join("\n")}</tbody></table>`
    : `<p class="nobody">Nobody is on this ladder yet. Players appear after 10 ranked matches.</p>`;

const cost = (name: string, points: number) =>
  `<li><span>${name}</span><b>${points}</b><i style="--n:${points}"></i></li>`;

export function home({ publicUrl, downloadUrl, appId, ladders, userAgent }: HomeData): string {
  const link = (file: string) => e(new URL(file, downloadUrl).href);
  const own = ownDownload(userAgent);
  const main = own ?? DOWNLOADS[0]!;
  const href = (d: Download) => (d.system === "Windows" ? e(downloadUrl) : link(d.file));
  const title = "MASQPro: Yu-Gi-Oh! duels with Domain, Genesys and custom cards";
  const about = "A free Yu-Gi-Oh! duel simulator with Domain for 2 to 4 players, Genesys, four rankings and custom cards.";

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${about}">
<meta name="theme-color" content="#ffb21e">
<meta property="og:type" content="website"><meta property="og:title" content="MASQPro"><meta property="og:description" content="${about}">
<meta property="og:url" content="${e(publicUrl)}/"><meta property="og:image" content="${e(publicUrl)}${asset("share.jpg")}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="${asset("icon.png")}">
<link rel="preload" href="${asset("dela-gothic-one.woff2")}" as="font" type="font/woff2" crossorigin>
<style>${style()}${archetypeStyle()}</style></head>
<body>
<a class="skip" href="#domain">Skip to the formats</a>
<header class="hero">
  ${SCENE}
  <nav aria-label="On this page"><a href="#domain">Domain</a><a href="#genesys">Genesys</a><a href="#ranked">Ranked</a><a href="#custom">Custom cards</a><a href="#boss">Boss Battle</a><a href="#download">Download</a></nav>
  <h1>MASQPro</h1>
  <div class="lead">
    <p>A free Yu-Gi-Oh! duel simulator. Play Domain with up to four players, Genesys, ranked matches and custom cards.</p>
    ${
      main.needs
        ? `<a class="button" href="#download">See the ${e(main.label)} download</a>
    <p class="wait">You install it with ${e(main.needs)}.</p>`
        : `<a class="button" href="${href(main)}">Download for ${e(main.label)}</a>
    <a class="other" href="#download">Other systems</a>`
    }
  </div>
  ${picture("ip3", 1504, 1580, "I:P Masquerena kicking toward the viewer", "(max-width: 60rem) 105vw, 50vw", true)}
</header>
<main>
<section id="domain" class="domain">
  ${SCENE}
  <div class="text">
    <h2>In Domain, one monster decides your whole deck</h2>
    <p>Pick any monster as your Deck Master. Your other monsters must share its Attribute, Type or archetype, or match one named in its text. Every Spell and Trap is open to you.</p>
    <p>With I:P Masquerena as Deck Master, you can play every DARK monster and every Cyberse monster.</p>
    <dl>
      <div><dt>60 cards, one copy of each</dt><dd>No ban list. The Extra Deck holds up to 15 more.</dd></div>
      <div><dt>Your Deck Master comes back</dt><dd>It waits in its own zone and can return there after it leaves the field. Each return makes the next summon cost 500 LP more.</dd></div>
    </dl>
  </div>
  ${picture("wp", 1600, 1600, "I:P Masquerena driving a motorbike with S:P Little Knight in the sidecar, from W:P Fancy Ball", "(max-width: 60rem) 100vw, 50vw")}
</section>
<section class="tables">
    <h3>Two, three or four at the table</h3>
    <ul>
      <li>${table(2)}<b>2 players</b> A classic duel, each with a Deck Master.</li>
      <li>${table(3)}<b>3 players</b> One seat stays empty, so one player has nobody in front.</li>
      <li>${table(4)}<b>4 players</b> Turns go clockwise. Attack any opponent. The last one left wins.</li>
    </ul>
</section>

<section id="genesys" class="genesys">
  ${SCENE}
  ${picture("em", 1465, 1600, "EM:P Meowmine, a round cat-eared mine, with I:P Masquerena behind it", "(max-width: 60rem) 90vw, 42vw")}
  <div class="text">
    <h2>In Genesys, you get 100 points and no ban list</h2>
    <p>Strong cards cost points. Most cards cost none. Stay within 100 across your Main, Extra and Side Deck, with up to three copies of a card.</p>
    <ul class="costs" aria-label="Examples from the TCG list of December 2026">
      ${cost("Abyss Dweller", 100)}
      ${cost("Albion the Sanctifire Dragon", 33)}
      ${cost("A Hero Lives", 30)}
      ${cost("Allure of Darkness", 3)}
      ${cost("EM:P Meowmine", 0)}
    </ul>
    <p class="small">TCG list of December 2026. MASQPro looks for new points every day.</p>
    <p>Link and Pendulum Monsters stay out, so I:P Masquerena has to watch this one. TCG and OCG are separate formats, each with its own list and card pool.</p>
  </div>
</section>

<section id="ranked" class="ranked">
  ${SCENE}
  <div class="text">
    <h2>Four rankings, each with its own ladder</h2>
    <p>Every ranked match is a best of three, and the search starts with players near your rating. Look for a match in several rankings at once, with a different deck for each.</p>
  </div>
  ${picture("ip2", 1600, 1520, "I:P Masquerena sitting on her purple motorbike", "(max-width: 60rem) 100vw, 54vw")}
  <div class="ladders">
    ${ladders.map(({ id, name }, i) => `<input type="radio" name="ladder" id="ladder-${e(id)}"${i ? "" : " checked"}><label for="ladder-${e(id)}">${e(name)}</label>`).join("")}
    ${ladders.map(({ name, players }) => `<div class="ladder"><h3>${e(name)} ladder</h3>${ladderTable(players)}</div>`).join("\n")}
  </div>
  <p class="after">You start at 1500 and enter the ladder after 10 matches. The TCG, OCG and Genesys lists follow the official ones by themselves. TCG + OCG + Custom uses the World Championship list.</p>
</section>

<section id="custom" class="custom">
  ${SCENE}
  <div class="text">
    <h2>Custom cards you can really play</h2>
    <p>Each one is scripted, so the game applies its effects like those of an official card. New ones arrive by themselves. Use them with friends, or in the TCG + OCG + Custom ranking.</p>
    <p>Domain and Genesys use official cards only.</p>
    <p><b>Choose an archetype to see its cards and a combo.</b></p>
  </div>
  ${archetypeButtons()}
  ${picture("sp2", 1267, 1542, "S:P Little Knight in streetwear, riding a jet skateboard", "(max-width: 60rem) 95vw, 48vw")}
</section>

<section id="boss" class="boss">
  ${SCENE}
  ${picture("sp1", 1563, 1550, "S:P Little Knight leaping with throwing knives in hand", "(max-width: 60rem) 95vw, 48vw")}
  <div class="text">
    <h2>Next: Boss Battle, everyone against one</h2>
    <p>One to four players team up against a boss played by a trained bot. This mode is in development, so its rules can still change.</p>
    <ul class="life" aria-label="Life Points of the boss">
      ${[1, 2, 3, 4].map((n) => `<li><span>${n} ${n === 1 ? "player" : "players"}</span><i style="--n:${n}"></i><b>${(n * 8000).toLocaleString("en-US")} LP</b></li>`).join("\n      ")}
    </ul>
    <p>Each player has a field and 8,000 LP of their own. The boss has a skill, and it does not lose by running out of cards. An alternate win condition doesn't end the duel: it deals 8,000 damage to the boss.</p>
    <p>You can already duel a bot online: host a room for one against one, then choose Add a bot.</p>
  </div>
</section>

<section id="download" class="download">
  ${SCENE}
  <div class="text">
    <h2>Download MASQPro</h2>
    <ul class="files">
      ${DOWNLOADS.map(
        (d) => `<li${d === own ? ' class="own"' : ""}><span><b>${e(d.system)}</b> ${d.note}</span><a href="${href(d)}" aria-label="Download for ${e(d.label)}">Download</a></li>`,
      ).join("\n      ")}
    </ul>
  </div>
  ${picture("ip1", 969, 1566, "I:P Masquerena winking with her hands on her cat-eared visor", "(max-width: 60rem) 70vw, 34vw")}
</section>
<section class="play">
    <div><h3>Online</h3><p>Sign in with Discord inside MASQPro, then host a room, join one or look for a ranked match.</p></div>
    <div><h3>Without an account</h3><p>Play on your local network or against the computer, build decks and watch replays.</p></div>
    ${
      appId
        ? `<div><h3>From Discord</h3><p>Challenge someone with /duel and look up ratings with /rank. <a href="https://discord.com/oauth2/authorize?client_id=${e(appId)}&amp;scope=bot+applications.commands&amp;permissions=0&amp;integration_type=0">Add the bot to your server</a>.</p></div>`
        : ""
    }
</section>
</main>
<footer>
  <p><a href="https://github.com/zedja123/MASQPro">Source code</a><a href="/privacy">Your data</a></p>
  <p>MASQPro is an unofficial, free fan project, based on <a href="https://github.com/edo9300/edopro">EDOPro</a> by Project Ignis. It is not made, endorsed or supported by Konami or Shueisha. Yu-Gi-Oh!, its characters and its card art belong to their owners: © Studio Dice / Shueisha, TV Tokyo, Konami.</p>
</footer>
${archetypePreviews()}
<script src="${asset("page.js")}" type="module"></script>
</body></html>`;
}

const style = () => `
@font-face { font-family: Dela; src: url(${asset("dela-gothic-one.woff2")}) format("woff2"); font-display: swap; }
@font-face { font-family: Zen; font-weight: 500; src: url(${asset("zen-kaku-gothic-new-500.woff2")}) format("woff2"); font-display: swap; }
@font-face { font-family: Zen; font-weight: 700; src: url(${asset("zen-kaku-gothic-new-700.woff2")}) format("woff2"); font-display: swap; }
:root { --suit: #1d1033; --violet: #48268f; --lilac: #d9c8ff; --amber: #ffb21e; --mint: #92e6cf; --coral: #ff8f86; --lime: #e6ee3c;
  --side: max(1.25rem, calc((100vw - 82rem) / 2)); }
* { box-sizing: border-box; }
html { scroll-behavior: smooth; -webkit-text-size-adjust: 100%; }
body { margin: 0; font: 500 1.125rem/1.6 Zen, system-ui, sans-serif; color: var(--suit); background: var(--suit); }
h1, h2, h3 { font-family: Dela, system-ui, sans-serif; font-weight: 400; margin: 0; text-wrap: balance; }
h2 { font-size: clamp(2rem, 4.4vw, 3.9rem); line-height: 1.08; letter-spacing: -.015em; }
h3 { font-size: 1.35rem; line-height: 1.25; }
h2 + p { margin-top: 1.4em; }
p { margin: 1.1em 0 0; max-width: 34em; text-wrap: pretty; }
ul, dl { margin: 0; padding: 0; list-style: none; }
dd { margin: 0; }
b { font-weight: 700; }
a { color: inherit; text-underline-offset: .2em; text-decoration-thickness: .08em; }
:focus-visible { outline: 3px solid currentColor; outline-offset: 3px; }
.skip { position: absolute; left: -99rem; z-index: 9; background: var(--suit); color: #fff; padding: .6rem 1rem; }
.skip:focus { left: 1rem; top: 1rem; }
.art { display: block; height: auto; }

/* A block is a scene: light, a far city, the character, then the near city, which has the colour of the next block. */
.hero, section { position: relative; background: var(--sky); color: var(--ink, var(--suit)); padding: clamp(4.5rem, 9vw, 8.5rem) var(--side) calc(var(--near) + 5.5rem); overflow: clip; --x: 74%; --y: 46%; --near: clamp(5rem, 10vw, 9rem); }
.scene { position: absolute; inset: 0; }
.scene i, .near { position: absolute; left: 0; right: 0; bottom: 0; }
.rays { top: 0; background: repeating-conic-gradient(from 4deg at var(--x) var(--y), var(--ray) 0 5deg, transparent 0 13deg, var(--ray) 0 16deg, transparent 0 24deg);
  mask-image: radial-gradient(circle at var(--x) var(--y), #000 10%, transparent 62%); }
.far { height: clamp(14rem, 30vw, 27rem); background: var(--town); mask: url(${asset("city-far.svg")}) var(--shift, 50%) 100% / auto 100% repeat-x, linear-gradient(var(--fade, 90deg), #0003 25%, #000 65%); mask-composite: intersect; }
.near { z-index: 3; height: var(--near); background: var(--next); mask: url(${asset("city-near.svg")}) var(--shift, 50%) 100% / auto 100% repeat-x; }
/* Closes the hair line that some screens show between two blocks. */
.near::after { content: ""; position: absolute; inset: auto 0 0; height: 2px; background: inherit; }
.text, .ladders, .after, .names { position: relative; z-index: 4; }
.art { position: relative; z-index: 2; filter: drop-shadow(0 1.4rem 1.6rem var(--shade)) drop-shadow(0 0 2.5rem var(--rim)); }

.hero { --sky: radial-gradient(circle at var(--x) var(--y), #fff3bd 0, #ffd052 20%, #ffb21e 46%, #ff8a1f 78%, #f4622c); --ray: #fff5; --town: linear-gradient(#ff8a2b, #d63a4e); --next: #321572; --shade: #7a1d0099; --rim: #ffd05255; padding-top: 1.25rem; min-height: min(100svh, 62rem); }
nav { position: relative; z-index: 4; display: flex; flex-wrap: wrap; gap: .3rem 1.6rem; font-weight: 700; font-size: 1rem; }
nav a { text-decoration: none; padding: .35rem 0; }
nav a:hover { text-decoration: underline; }
h1 { font-size: calc((100vw - 2 * var(--side)) / 5.8); line-height: 1; letter-spacing: -.035em; margin: .06em 0 0 -.05em; color: var(--violet); white-space: nowrap; position: relative; z-index: 1;
  text-shadow: ${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `${n * 0.006}em ${n * 0.007}em 0 #23094f`).join(", ")}, .09em .13em .12em #7a1d0088; }
.lead { position: relative; z-index: 4; width: 25rem; max-width: 100%; margin-top: 1.5rem; font-size: 1.25rem; line-height: 1.5; }
.lead > p:first-child { margin-top: 0; }
.button { display: inline-block; margin: 1.6rem 1.25rem 0 0; padding: .85rem 1.5rem; background: linear-gradient(#5a31b3, var(--violet)); color: #fff; font-weight: 700; text-decoration: none; box-shadow: 0 .4rem 0 #1d0a45, 0 1rem 1.5rem #7a1d0066; transition: translate .12s, box-shadow .12s; }
.button:hover { translate: 0 .15rem; box-shadow: 0 .25rem 0 #1d0a45, 0 .7rem 1rem #7a1d0066; }
.button:active { translate: 0 .4rem; box-shadow: 0 0 0 #1d0a45; }
.other { display: inline-block; margin-top: 1rem; font-weight: 700; font-size: 1.05rem; white-space: nowrap; }
.wait { font-size: 1.05rem; max-width: 15rem; }
.hero .art { position: absolute; z-index: 2; width: min(50vw, 50rem, 82svh); right: var(--side); bottom: .5rem; animation: kick .7s cubic-bezier(.2, .9, .25, 1) both; }
@keyframes kick { from { transform: translate(18%, 14%) rotate(9deg); opacity: 0; } }

.domain { --sky: radial-gradient(circle at var(--x) var(--y), #c65be0 0, #7a3ccc 26%, #48268f 58%, #321572); --ray: #ffffff14; --town: linear-gradient(#6d3bc4, #3a1a80); --next: var(--suit); --shade: #12052e; --rim: #ff9ee666; --ink: #fff; display: grid; grid-template-columns: 1fr 1fr; gap: 0 3rem; }
.domain .art { width: calc(100% + 5rem); max-width: none; margin: -3rem 0 0 -1rem; align-self: end; }
dl { margin-top: 2rem; display: grid; gap: 1.25rem; max-width: 34em; }
dt { font-weight: 700; color: var(--amber); font-size: 1.25rem; }
section.tables { color: #fff; padding-block: 1.5rem 5.5rem; background: radial-gradient(55% 60% at 50% 45%, #48268f, transparent), var(--suit); }
.tables ul { display: grid; grid-template-columns: repeat(3, 1fr); gap: 2.5rem; margin-top: 2rem; }
.tables li b { display: block; font-size: 1.25rem; color: var(--amber); }
.tables svg { display: block; width: 13rem; margin: 0 0 1.4rem; overflow: visible; transform: perspective(36rem) rotateX(48deg) rotateZ(-14deg); filter: drop-shadow(-.3rem .55rem 0 #0b0418) drop-shadow(-.6rem 1.4rem .9rem #000b); }
.seat rect { fill: var(--violet); stroke: var(--amber); stroke-width: 2; }
.seat text { fill: #fff; font: 400 26px Dela, sans-serif; text-anchor: middle; }
.empty rect { fill: none; stroke: #8b74c4; stroke-width: 2; stroke-dasharray: 5 5; }

.genesys { --sky: url(${asset("cubes.svg")}) 0 0 / 75rem auto, radial-gradient(circle at var(--x) var(--y), #f2fffb 0, #b9f5e4 26%, var(--mint) 55%, #56cdb2); --ray: #fff6; --town: linear-gradient(#6fd3bb, #38a892); --next: #c3a6fb; --shade: #0c4a44aa; --rim: #fffc; display: grid; grid-template-columns: 5fr 6fr; gap: 4rem; align-items: center; }
.genesys, .boss { --x: 26%; --fade: -90deg; }
.domain { --shift: 12%; } .genesys { --shift: 83%; } .ranked { --shift: 31%; } .custom { --shift: 68%; } .boss { --shift: 5%; } .download { --shift: 94%; }
.genesys .art { width: 100%; }
.costs { margin-top: 2rem; max-width: 34em; }
.costs li { display: grid; grid-template-columns: 1fr auto; gap: 0 1rem; margin-bottom: .8rem; font-weight: 700; }
.costs b { font: 400 1.25rem/1.3 Dela, sans-serif; }
.costs i { grid-column: 1 / -1; height: .9rem; background: linear-gradient(#fff5, #fff0 45%, #0003) 0 0 / calc(var(--n) * 1%) 100% no-repeat, linear-gradient(90deg, var(--violet) calc(var(--n) * 1%), #1d103326 0); box-shadow: 0 .25rem .5rem #0c4a4433; }
.small { font-size: 1rem; margin-top: .4rem; }

.ranked { --sky: radial-gradient(circle at var(--x) var(--y), #fff 0, #f3e4ff 22%, var(--lilac) 52%, #c3a6fb); --ray: #fff8; --town: linear-gradient(#b591f5, #8b5fe0); --next: #ff7f7c; --shade: #2b0f66aa; --rim: #ffd0f5; display: grid; grid-template-columns: 6fr 7fr; gap: 2.5rem 3rem; }
.ranked .art { grid-column: 2; grid-row: 1 / 3; width: calc(100% + min(var(--side), 6rem)); max-width: none; }
.ladders { display: flex; flex-wrap: wrap; align-content: start; gap: .5rem; }
.ladders input { position: absolute; opacity: 0; }
.ladders label { padding: .4rem .9rem; border: 2px solid var(--violet); font-weight: 700; cursor: pointer; }
.ladders label:hover { background: #fff6; }
.ladders input:checked + label { background: var(--violet); color: #fff; }
.ladders input:focus-visible + label { outline: 3px solid var(--suit); outline-offset: 3px; }
.ladder { display: none; width: 100%; margin-top: 1rem; padding: 1.4rem 1.5rem 1.6rem; background: #fffc; box-shadow: 0 .4rem 0 #a37fe8, 0 1.6rem 2.6rem #2b0f6655; }
${[1, 2, 3, 4, 5, 6].map((n) => `.ladders input:nth-of-type(${n}):checked ~ .ladder:nth-of-type(${n})`).join(", ")} { display: block; }
table { width: 100%; border-collapse: collapse; margin-top: .75rem; font-variant-numeric: tabular-nums; }
th, td { text-align: right; padding: .45rem 0 .45rem 1rem; border-bottom: 1px solid #48268f55; }
th:first-child, td:first-child { text-align: left; padding-left: 0; overflow-wrap: anywhere; }
td b { display: inline-block; min-width: 1.6em; }
.nobody { margin-top: .75rem; }
.after { grid-column: 1; max-width: 34em; margin: 0; }

.custom { --sky: radial-gradient(circle at var(--x) var(--y), #fff0c9 0, #ffc3a0 22%, var(--coral) 52%, #ff7f7c); --ray: #fff5; --town: linear-gradient(#ff7a86, #d9417a); --next: var(--suit); --shade: #7a0f3a99; --rim: #fff8; display: grid; grid-template-columns: 1fr 1fr; gap: 2.5rem 3rem; }
.custom .art { grid-column: 2; grid-row: 1 / 3; width: calc(100% + 2rem); max-width: none; align-self: end; }

.boss { --sky: repeating-radial-gradient(ellipse 60% 34% at 26% 62%, transparent 0 9%, #d8e63a18 9.4% 11%, transparent 11.4% 17%), radial-gradient(circle at var(--x) var(--y), #6f8f1c 0, #3a4a24 24%, #241540 52%, var(--suit)); --ray: #e6ee3c1f; --town: linear-gradient(#3b2766, #2a1650); --next: #ffa51c; --ink: #fff; --shade: #000; --rim: #c9f04a55; display: grid; grid-template-columns: 1fr 1fr; gap: 3rem; align-items: center; }
.boss .art { width: calc(100% + 3rem); max-width: none; margin-left: -3rem; align-self: end; }
.boss h2 { color: var(--lime); text-shadow: 0 0 2.5rem #c9f04a55; }
.life { margin-top: 2rem; }
.life li { display: grid; grid-template-columns: 6rem 1fr 7rem; gap: 1rem; align-items: center; margin-bottom: .6rem; font-weight: 700; }
.life i { height: 1.2rem; width: calc(var(--n) * 25%); background: linear-gradient(#fbffb0, var(--lime) 45%, #9fb31c); box-shadow: 0 0 1.4rem #e6ee3c66; }
.life b { text-align: right; font-variant-numeric: tabular-nums; }

.download { --sky: radial-gradient(circle at var(--x) var(--y), #fff3bd 0, #ffd052 22%, #ffb21e 50%, #ffa51c); --ray: #fff6; --town: linear-gradient(#ff9d2e, #f0662f); --next: #5a31b3; --shade: #7a1d0099; --rim: #fff9; display: grid; grid-template-columns: 7fr 4fr; gap: 0 4rem; }
.download .art { width: 100%; align-self: end; }
/* These pictures end at the edge of the card, so they stand behind the houses. */
.domain .art, .custom .art, .boss .art, .download .art { margin-bottom: calc(-5.5rem - var(--near)); }
.files { margin-top: 2rem; padding: .4rem 1.5rem; background: #fff6e0f2; box-shadow: 0 .45rem 0 #d9681c, 0 1.8rem 3rem #7a1d0066; }
.files li { display: flex; justify-content: space-between; align-items: center; gap: 1.5rem; padding: .9rem 0; border-top: 1px solid #1d103344; }
.files li:first-child { border: 0; }
.files li b { display: block; font-size: 1.25rem; }
.files li > a { flex: none; background: var(--suit); color: #fff; padding: .6rem 1.1rem; font-weight: 700; text-decoration: none; }
.files li > a:hover { background: var(--violet); }
.files .own { background: #ffd052; margin: 0 -1.5rem; padding-inline: 1.5rem; }
section.play { padding-block: 1.5rem 4rem; background: linear-gradient(#5a31b3, #351779); color: #fff;
  display: grid; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); gap: 2.5rem; }
.play p { margin-top: .5rem; }

footer { color: var(--lilac); padding: 2.5rem var(--side); font-size: 1rem; }
footer p { max-width: 56em; }
footer p:first-child { margin: 0; }
footer p:first-child a { margin-right: 1.5rem; }

/* Cards in the air, nearer to the eye than the characters. */
.fly { position: absolute; z-index: 5; pointer-events: none; width: clamp(3.2rem, 6.5vw, 6.5rem); aspect-ratio: 118 / 172; left: 53%; top: 18%; rotate: 24deg; filter: blur(1px) drop-shadow(0 1.2rem 1rem #0006);
  background: url(${asset("back.svg")}) 0 0 / 100% 100%;
  transform: perspective(30rem) rotateX(28deg) rotateY(-24deg) translate(calc(var(--mx, 0) * -2.4rem), calc(var(--my, 0) * -1.6rem)); --from: 26rem; --to: -26rem; }
.fly + .fly { left: auto; right: 1.5%; top: 58%; rotate: -31deg; width: clamp(4.5rem, 9.5vw, 9.5rem); filter: blur(3px) drop-shadow(0 2rem 1.4rem #0006); --from: 44rem; --to: -44rem; }
.genesys .fly, .boss .fly { left: 40%; } .genesys .fly + .fly, .boss .fly + .fly { left: 1.5%; right: auto; }
.download .fly { left: 62%; }
.hero .fly { left: 47%; top: 52%; } .hero .fly + .fly { left: -1.5%; right: auto; top: 64%; }

/* Things nearer to the eye move more, with the scroll and with the pointer or the tilt of a phone. */
.scene { transform: translate(calc(var(--mx, 0) * .9rem), calc(var(--my, 0) * .5rem)) scale(1.03); }
.art { transform: translate(calc(var(--mx, 0) * -1rem), calc(var(--my, 0) * -.7rem)); }
.near { transform: translateX(calc(var(--mx, 0) * -1.6rem)) scaleX(1.05); }
.far { --from: 0rem; --to: 11rem; }
section .art { --from: 13rem; --to: 0rem; }
.genesys .art, .ranked .art { --from: 9rem; --to: -9rem; }
@media (prefers-reduced-motion: no-preference) { @supports (animation-timeline: view()) {
  .far, .fly, section .art { animation: pass linear both; animation-timeline: view(); }
  .rays { animation: turn linear both; animation-timeline: view(); transform-origin: var(--x) var(--y); }
  .hero .far, .hero .fly, .hero .rays, .hero h1, .hero .lead { animation: pass linear both; animation-timeline: scroll(); animation-range: 0 100svh; }
  .hero .far { --from: 0rem; --to: 9rem; } .hero h1 { --from: 0rem; --to: 12rem; } .hero .lead { --from: 0rem; --to: 5rem; } .hero .rays { --from: 0rem; --to: 14rem; }
  .hero .fly { --from: 0rem; --to: -16rem; } .hero .fly + .fly { --to: -34rem; }
  @keyframes pass { from { translate: 0 var(--from); } to { translate: 0 var(--to); } }
  @keyframes turn { from { rotate: -9deg; } to { rotate: 9deg; } }
} }

@media (max-width: 60rem) {
  body { font-size: 1.0625rem; }
  .hero, section { --fade: 90deg; --x: 50%; --y: 84%; }
  .hero { --y: 66%; } .genesys { --y: 20%; } .ranked { --y: 32%; }
  .hero, .domain, .genesys, .ranked, .custom, .boss, .download { display: block; }
  .hero { padding-bottom: 0; min-height: 0; }
  .hero .art { position: static; width: 108%; max-width: 42rem; margin: 1.5rem auto -12% -4%; }
  h1 { margin-top: .3em; }
  .lead { width: auto; font-size: 1.125rem; }
  .art { max-width: 38rem; }
  .domain .art, .genesys .art, .ranked .art, .custom .art, .boss .art, .download .art { width: 100%; margin: 2rem auto 0; }
  .domain .art, .ranked .art { width: calc(100% + 2 * var(--side)); max-width: none; margin-inline: calc(var(--side) * -1); }
  .domain .art, .custom .art, .boss .art, .download .art { margin-bottom: calc(-5.5rem - var(--near) * .75); }
  .genesys .art { margin: 0 auto 2rem; }
  .boss { display: flex; flex-direction: column; gap: 0; }
  .boss .art { order: 1; }
  .ladders, .after, .names { margin-top: 2rem; }
  section .art { --from: 6rem; } .genesys .art, .ranked .art { --from: 2.5rem; --to: -2.5rem; }
  .fly { display: none; } .fly + .fly { display: block; top: auto; bottom: 6rem; --from: 9rem; --to: -9rem; } .genesys .fly + .fly { bottom: auto; top: 20rem; } .ranked .fly + .fly { bottom: auto; top: 34rem; }
  .hero .fly { display: block; left: 80%; top: 21rem; } .hero .fly + .fly { left: 2%; top: auto; bottom: 1rem; }
  .download .art { width: 74%; max-width: 21rem; }
}
@media (max-width: 40rem) {
  nav { gap: 0 1.1rem; }
  .tables ul { grid-template-columns: 1fr; gap: 1.75rem; }
  .tables li { display: grid; grid-template-columns: 7.5rem 1fr; gap: 0 1.1rem; grid-template-rows: auto 1fr; }
  .tables svg { width: 100%; margin: .3rem 0 0; grid-row: 1 / 3; }
  .life li { grid-template-columns: 4.6rem 1fr 6rem; gap: .6rem; font-size: 1rem; }
}
@media (prefers-reduced-motion: reduce) { html { scroll-behavior: auto; } .hero .art { animation: none; } }
`;

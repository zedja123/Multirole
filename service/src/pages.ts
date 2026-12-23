import type { LadderEntry } from "./bot-backend.ts";

const escapes: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const e = (text: string | number) => String(text).replace(/[&<>"']/g, (c) => escapes[c]!);

const STYLE = `
:root { color-scheme: dark light; --back: light-dark(#f6f5f3, #17181c); --text: light-dark(#1d1e22, #e9e8e6);
  --soft: light-dark(#5b5d66, #a7a9b3); --line: light-dark(#d8d6d1, #34363f); --main: light-dark(#8a4b08, #e6a857); }
body { margin: 0 auto; max-width: 36rem; padding: 3rem 1.25rem; font: 1.0625rem/1.6 system-ui, sans-serif;
  background: var(--back); color: var(--text); }
h1 { font-size: 1.6rem; line-height: 1.25; margin: 0 0 1rem; }
h2 { font-size: 1.15rem; margin: 2.25rem 0 .5rem; }
a { color: var(--main); }
.code { font: 700 2.5rem/1.2 ui-monospace, monospace; letter-spacing: .15em; margin: 1.5rem 0; user-select: all; }
.soft { color: var(--soft); }
.button, button { display: inline-block; font: inherit; font-weight: 600; padding: .6rem 1.2rem; border: 0; border-radius: .4rem;
  background: var(--main); color: var(--back); text-decoration: none; cursor: pointer; }
input { font: inherit; padding: .55rem .7rem; border: 1px solid var(--soft); border-radius: .4rem; background: transparent;
  color: inherit; width: 19ch; max-width: 100%; }
label { display: block; font-weight: 600; margin-bottom: .35rem; }
.error { color: light-dark(#a3221b, #ff9a91); }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: .4rem .5rem .4rem 0; border-bottom: 1px solid var(--line); }
th { font-weight: 600; color: var(--soft); }
.n { text-align: right; }
footer { margin-top: 3rem; font-size: .9rem; }`;

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(title)}</title><style>${STYLE}</style></head>
<body><main><h1>${e(title)}</h1>
${body}</main><footer class="soft"><a href="/">MASQPro</a> · <a href="/privacy">Your data</a></footer></body></html>`;
}

export const home = (downloadUrl: string, ladders: { name: string; players: LadderEntry[] }[]) =>
  page(
    "MASQPro",
    `<p>Yu-Gi-Oh! duels online, with official and custom cards.</p>
<p><a class="button" href="${e(downloadUrl)}">Download MASQPro</a></p>
<p>Casual rooms need no account. For ranked matches and Discord challenges, open MASQPro and choose Sign in.</p>
${ladders
  .map(
    ({ name, players }) => `<h2>${e(name)} ladder</h2>
${
  players.length
    ? `<table><tr><th>Player</th><th class="n">Rating</th><th class="n">Won</th><th class="n">Lost</th></tr>
${players
  .map(
    (a) =>
      `<tr><td>${a.position}. ${e(a.name)}</td><td class="n">${a.rating}</td><td class="n">${a.wins}</td><td class="n">${a.losses}</td></tr>`,
  )
  .join("\n")}</table>`
    : `<p class="soft">Nobody is here yet. Players appear after 10 ranked matches.</p>`
}`,
  )
  .join("\n")}`,
  );

export const code = (text: string) =>
  page(
    "Type this code in MASQPro",
    `<p class="code">${e(text)}</p>
<p>It works once, for a few minutes.</p>
<p><strong>Only type it if you started this sign-in yourself.</strong> Never tell it to someone else: they could play with your account.</p>`,
  );

const NAME_ERRORS = {
  invalid: "Use 3 to 19 letters, numbers, spaces, dots, hyphens or underscores.",
  taken: "Another player has this name. Choose a different one.",
};

export const chooseName = (id: string, form: string, name: string, error?: keyof typeof NAME_ERRORS) =>
  page(
    "Choose your name",
    `<p>Opponents and the ladder show it.</p>
<form method="post" action="/signin/name">
<input type="hidden" name="id" value="${e(id)}"><input type="hidden" name="form" value="${e(form)}">
<label for="name">Name in MASQPro</label>
${error ? `<p class="error" id="error" role="alert">${NAME_ERRORS[error]}</p>` : ""}
<p><input id="name" name="name" value="${e(name)}" minlength="3" maxlength="19" required autofocus autocomplete="nickname"${error ? ` aria-invalid="true" aria-describedby="error"` : ""}></p>
<p><button>Create account</button></p></form>`,
  );

export const join = (appId: string, downloadUrl: string) =>
  page(
    "Your duel is ready",
    `<p>If MASQPro is open, go to it: it asks you to join. You must be signed in with your Discord account.</p>
${appId ? `<p><a class="button" href="discord-${e(appId)}://">Open MASQPro</a></p>` : ""}
<p>If nothing opens, start MASQPro yourself. The room waits for 10 minutes after the challenge was accepted.</p>
<p class="soft">No MASQPro yet? <a href="${e(downloadUrl)}">Download it</a>.</p>`,
  );

export const message = (title: string, text: string) => page(title, `<p>${e(text)}</p>`);

export const privacy = () =>
  page(
    "Your data",
    `<p>An account keeps:</p>
<ul><li>your Discord ID, to recognise you. Your e-mail address, servers and friends are never asked for.</li>
<li>the name that you chose</li>
<li>your rating in each ranking, and any suspension</li>
<li>your ranked matches and challenges, with the decks and the numbers of the replays</li>
<li>when you last used each computer that is signed in</li></ul>
<p>Your name, ratings and records are public. Casual duels are not linked to an account.</p>
<h2>Deleting it</h2>
<p>Choose Delete account in MASQPro. Your Discord ID and name are erased at once. Matches stay in the history of your opponents, against “Deleted player”. Backups with the old data last a few weeks.</p>`,
  );

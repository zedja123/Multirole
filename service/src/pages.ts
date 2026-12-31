import { e } from "./html.ts";

const STYLE = `
:root { color-scheme: dark light; --back: light-dark(#f4eeff, #1d1033); --text: light-dark(#1d1033, #f4eeff);
  --soft: light-dark(#5a4a78, #b9a8dc); --line: light-dark(#cdbdf0, #48268f); --main: light-dark(#48268f, #ffb21e); }
body { margin: 0 auto; max-width: 36rem; padding: 3rem 1.25rem; font: 1.0625rem/1.6 system-ui, sans-serif;
  background: var(--back); color: var(--text); }
h1 { font-size: 1.6rem; line-height: 1.25; margin: 0 0 1rem; }
h2 { font-size: 1.15rem; margin: 2.25rem 0 .5rem; }
a { color: var(--main); }
.code { font: 700 2.5rem/1.2 ui-monospace, monospace; letter-spacing: .15em; margin: 1.5rem 0; user-select: all; }
.soft { color: var(--soft); }
.button, button { display: inline-block; font: inherit; font-weight: 600; padding: .6rem 1.2rem; border: 0; border-radius: .4rem;
  background: var(--main); color: var(--back); text-decoration: none; cursor: pointer; }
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

export const code = (text: string) =>
  page(
    "Type this code in MASQPro",
    `<p class="code">${e(text)}</p>
<p>It works once, for a few minutes.</p>
<p><strong>Only type it if you started this sign-in yourself.</strong> Never tell it to someone else: they could play with your account.</p>`,
  );

export const backToApp = (link: string, text: string) =>
  page(
    "Go back to MASQPro",
    `<p><a class="button" href="${e(link)}">Open MASQPro</a></p>
<p>If it does not open, go to it yourself and type this code:</p>
<p class="code">${e(text)}</p>
<p><strong>Only do this if you started this sign-in yourself.</strong> Never tell the code to someone else: they could play with your account.</p>`,
  );

export const join = (appId: string, downloadUrl: string) =>
  page(
    "Your duel is ready",
    `<p>If MASQPro is open, go to it: it asks you to join. You must be signed in with your Discord account.</p>
${appId ? `<p><a class="button" href="discord-${e(appId)}://">Open MASQPro</a></p>` : ""}
<p>If nothing opens, start MASQPro yourself. The room waits for 10 minutes after the challenge was accepted.</p>
<p class="soft">No MASQPro yet? <a href="${e(downloadUrl)}">Download it for Windows</a>.</p>`,
  );

export const message = (title: string, text: string) => page(title, `<p>${e(text)}</p>`);

export const privacy = () =>
  page(
    "Your data",
    `<p>An account keeps:</p>
<ul><li>your Discord ID, to recognise you. Your e-mail address, servers and friends are never asked for.</li>
<li>your Discord username and photo, which are read again about once a day while you use MASQPro</li>
<li>your rating in each ranking, and any suspension</li>
<li>your ranked matches and challenges, with the decks and the numbers of the replays</li>
<li>your saved decks, if you choose Sync decks. Only you can read them.</li>
<li>when you last used each computer that is signed in</li></ul>
<p>Your username, ratings and records are public, and the players in your rooms see your photo. Your Discord ID is not shown to them. Casual duels are not saved in your account.</p>
<h2>Replays</h2>
<p>The server keeps the replay of every online duel: the names shown in the room, the decks and all moves. They can't be downloaded from the server. Everyone in the room gets the replay when the duel ends. The replays of online duels, ranked, casual and against bots, with your name, the decks and all moves, can be posted on the Discord of MASQPro, some ranked ones also as videos. Those posts keep the names; to have one removed, write to the owner of the server. After 90 days your name is taken out of it, and the duel stays.</p>
<p>Duels against the server's bots are kept a second time, to study how the bots play and to make them better. These copies have no names. Beside them is the internal number of the account that brought the bot, so that they can be found if you want them deleted.</p>
<p>A replay that you send to the Discord bot for a video is deleted when the video is ready, and the video at most two hours after it. The video stays in the Discord channel, where it can be deleted.</p>
<h2>Deleting it</h2>
<p>Choose Delete account in MASQPro. Your Discord ID, username, photo and synced decks are erased at once. Matches stay in the history of your opponents, against “Deleted player”. Backups with the old data last a few weeks. Replays stay, without your name after 90 days: to have them deleted too, write to the owner of the server before you delete the account.</p>`,
  );

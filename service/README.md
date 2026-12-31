# MASQPro service

Accounts with Discord sign-in, the ranked queue, ratings and the Discord bot. It runs beside Multirole, which owns the
rooms and the rules, and talks to it through the [match endpoint](../docs/matches.md). It needs Node 22.18 or later and
no build: `npm ci`, `npm start`. Checks: `npm run check`, `npm test`.

## Settings

Environment variables, or `/run/secrets/service.env`, which wins.

| Name | What it is |
|---|---|
| `PUBLIC_URL` | Address of the service for players, with HTTPS. `<PUBLIC_URL>/signin/callback` must be a redirect of the Discord application |
| `DISCORD_APP_ID`, `DISCORD_CLIENT_SECRET` | For sign-in |
| `DISCORD_BOT_TOKEN` | For the bot, and to look once a day for new names and photos. Without it there is no bot |
| `DISCORD_CDN` | Where the photos are read. Default: `https://cdn.discordapp.com`; only tests change it |
| `GAME_HOST`, `GAME_PORT` | Address of Multirole for players. Default: the host of `PUBLIC_URL`, 7911 |
| `MULTIROLE_URL`, `MATCH_API_KEY_FILE` | Match endpoint. Default: `http://server:7980`, `/run/secrets/match-api.key` |
| `BOTS_URL` | Address of the [bots](../bots/README.md) for online rooms, such as `http://bots:8090`. Without it there are none |
| `VIDEOS_URL` | Address of the program that makes [videos of replays](../videos/README.md), such as `http://videos:8091`. Without it the Discord bot has no `/replay` |
| `HIGHLIGHTS_CHANNEL`, `REPLAYS` | Discord channel for videos of ranked duels, and the folder of the replays of the game server. Both or none |
| `MIN_VERSION` | The oldest MASQPro that can play ranked matches |
| `CARDS_REPO` | `owner/name@branch` of the custom cards. A client with another commit is refused in the ranking with custom cards. Empty: not checked |
| `GITHUB_API` | Where that commit is read. Default: `https://api.github.com`; only tests change it |
| `RULINGS_URL` | Site of the official rulings for `/ruling`. Default: `https://db.ygoresources.com`; only tests change it |
| `DATABASE`, `PORT` | Default: `data/service.db`, 8080 |

- `node src/backup.ts <file>` copies the database while the service runs.
- `node src/ban.ts <name> <days>` keeps a player out of ranked matches.

## Home page
`src/home.ts` is the page at `/`, with its styles; `src/site.ts` serves the pictures, fonts and script in `site/` at `/site/<name>`.
`site/page.js` plays the combos and moves the layers; the page also works without it.
The big button offers the file for the system of the visitor. The downloads are the list `DOWNLOADS`, beside the file of
`DOWNLOAD_URL`. With `needs`, the big button leads to the list instead, because the file alone is of no use yet.
The page names points of the Genesys list of a month: change the month with them.

The custom archetypes are in `src/archetypes.ts`. Their combos are recordings: `tools/combos.py` plays them in the duel engine and
writes `site/archetypes.json`. The cards (`site/2700*.webp`) are drawn by [ygocarder](https://github.com/lauqerm/ygocarder) with the
descriptions of `tools/domain_images/cards.py` of MASQPro. A new archetype needs both; without its
cards it is only named. Its artists are in `src/archetypes.ts`.

The characters are official card art of Konami without its background: I:P Masquerena (`ip1` to `ip3`), S:P Little Knight
(`sp1`, `sp2`), W:P Fancy Ball (`wp`) and EM:P Meowmine (`em`). They are not under the licence of this repository.

## API of MASQPro

JSON. `Authorization: Bearer <token>` after signing in. Errors are `{"error": "<code>"}`.

| Request | What it does |
|---|---|
| `POST /v1/signin` `{port}` or `{app: true}` or `{}` | `{id, secret, url, automatic}`. The client opens `url` in the browser, where the player signs in and gets a code. See below |
| `POST /v1/signin/finish` `{id, secret, code}` | `{token, profile}`, or 403 `wrong_code`: 5 tries, 10 minutes |
| `POST /v1/signout`, `GET /v1/me`, `DELETE /v1/me` | The session and the account |
| `POST /v1/queue` `{version, cards, rankings}` | Looks for a match in one or more rankings (their ids). The first match ends the search in all of them. Errors: `no_such_ranking`, `old_version`, `old_cards`, `busy`, `wait`, `banned`, `server_down` |
| `DELETE /v1/queue` | Stops looking |
| `GET /v1/status` | `{queue, match, playing, wait, banned, profile, rules}`. `rules` has the ban list and the allowed cards of each ranking, to check the decks before the search. Must be asked at least every 30 s to stay in the queue |
| `GET /v1/bots?room=<id>` | `{bots: [{id, name, fits}]}`, for the player who hosts that room. `fits`: it has a deck that the room allows |
| `POST /v1/bots` `{room, bot}` | Sends that bot to the room, where it is some seconds later. Errors of both: `not_host`, `no_bots_here` (not one against one), `room_full`, `no_such_bot`, `deck_refused`, `bots_full`, `bots_off`, `server_down`, `too_many_requests` |
| `GET /v1/photos/<key>` | The photo of a player (PNG), without signing in. `profile.photo` is the key, or empty |
| `GET /v1/history`, `GET /v1/ladder?ranking=<id>` | Matches of the player; best players of a ranking |
| `GET /v1/decks`, `POST /v1/decks` | The synced decks of the player, `{decks: [{name, content}]}`. A POST adds or replaces those it names, never deletes. At most 1000 decks and 3 MiB, 8 KiB each, 512 KiB in one request |

Three ways for the code to get from the browser to the client, chosen in `POST /v1/signin`:

- `{port}`, on computers: the browser is sent to `http://127.0.0.1:<port>/?id=<id>&code=<code>`, where the client listens.
  It checks the id, sends the browser on to `<PUBLIC_URL>/signin/done`, and finishes the sign-in.
- `{app: true}`, on phones, which pause an app behind the browser: the page has a link `masqpro://signin?id=<id>&code=<code>`
  that opens the app, and the code to type.
- `{}`: the page shows the code, and the player types it.

The code only goes to the device where someone signed in with Discord, and is worth nothing without `secret`. So a sign-in
link sent by someone else gives them no account.

`status.pass` is `{text, seconds, host, port}`: it tells that game server, and no other, who the player is
([format](../docs/matches.md#players-who-are-signed-in)).

`match` is `{id, kind, ranking, opponent, opponentRating, format, host, port, room, ticket, expires}`: the client joins `room` with
`ticket` as the password within `expires` seconds. It is there until the match ends: a player who leaves the room before
the duel has one minute to come back.

## Names and photos

- The name is the username on Discord, cut to 19 characters. If it is taken, the next player gets `-2`, and so on.
- The photo is copied from Discord and has a random key, so opponents see neither the Discord id nor its address.
- Both are renewed at each sign-in, and once a day with the token of the bot. Deleting the account deletes them.

## Rules

- Four rankings, in `src/rankings.ts`. Each has its own queue, ratings and ladder, and an account can play in all of them:

  | Id | Cards | Ban list |
  |---|---|---|
  | `tcg` | TCG | the current TCG list |
  | `ocg` | OCG | the current OCG list |
  | `custom` | TCG, OCG and custom | `Ranked` of ZedjaCustomCards: the current list of the World Championship, with the limits of custom cards |
  | `genesys` | TCG, no Link or Pendulum Monsters | `Genesys` of ZedjaCustomCards: the current points of Konami, up to 100 in a deck |

- The lists change by themselves: Multirole looks for new ones every 10 minutes (`updateMinutes` in its config).
- A player can look for a match in several rankings at once. Of the ones that both players chose, the one with the closest
  ratings is played, or any of them if they are the same.
- Best of 3. Opponents within 100 points, 50 more every 15 s, anyone after 3 minutes.
- Elo from 1500, K = 40 for 20 matches and 20 after them. Only the match counts, not the duels.
- Only the first 3 matches in 24 hours between the same two players are rated in a ranking. The ladder shows players with 10.
- Who does not come to a ranked match, or is not ready, waits 5 minutes. Challenges are not rated.
- The sign-in code protects against a link sent by someone else: only the page shows it, and only the client that
  started the sign-in can use it. The database has hashes of the session tokens, not the tokens.

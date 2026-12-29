# Discord bot

Part of the accounts service. `startBot(backend, config)` connects to Discord's gateway, so the bot needs no public
port. It never rejects: without Discord, or with a wrong token, the rest of the service works.

| Command | What it does |
|---|---|
| `/duel player [format] [best_of]` | Challenges a player. Only that player can accept, for 10 minutes; Decline by the challenger withdraws it. |
| `/rank [player]` | Rating, record and place on the ladder |
| `/ladder` | The top 10 |
| `/ruling card [with]` | Official Q&As about a card, or about two cards together. Only who asked can use its menu and buttons. |
| `/replay file` | Makes a video of a `.yrpX` file. Also in the menu of a message with such a file: Apps > "Make replay video". Only where [videos/](../../../videos/README.md) runs |
| `/masqpro` | Links to download, sign in, and add the bot to a server or to one's own account |

Links that add the bot:

- To a server: <https://discord.com/oauth2/authorize?client_id=1523725249252687953&scope=bot+applications.commands&permissions=0&integration_type=0>
- To one's own account, for use anywhere: <https://discord.com/oauth2/authorize?client_id=1523725249252687953&scope=applications.commands&integration_type=1>

## Private call for a challenge

When a challenge is accepted in a server, the bot makes a voice channel without a seat limit. Only the two players, the
bot and the admins see it. It is deleted 2 minutes after the match, also when nobody came.

- **Permissions:** the bot needs Manage Channels, View Channel and Connect in the server. Without them, or in a direct
  message, the duel has no call. The players get only what the bot has itself, so it also needs Speak, Video, Use Voice
  Activity, Send Messages and Read Message History.
- **Others in the call:** with Manage Roles, which Discord wants for changing the permissions of a channel, the call gets
  a menu where the two players let others in.
- A link that asks for all of these, also for a server that already has the bot:
  <https://discord.com/oauth2/authorize?client_id=1523725249252687953&scope=bot+applications.commands&permissions=305204752&integration_type=0>
- After a restart the bot deletes the calls that were left, because it no longer hears how their duels end.

## Rulings

`src/rulings.ts` reads <https://db.ygoresources.com>, which copies Konami's Japanese Q&A with English translations. It
follows the [rules of the site](https://db.ygoresources.com/about/api): one request at a time, only for what a player
asks, kept in `rulings.db` beside the database of the service, and once a day a question about what changed. That file
is not in the backups and can be deleted. The bot shows only what is there, and never makes up a ruling.

Facts that are easy to miss:

- The bot needs no permission for its commands. Its one intent, Guilds, is not a privileged one: it only makes the bot show as
  online in the member list. It answers through the interaction, which Discord allows for 15 minutes.
  A later result needs the bot to see the channel; without that, the message stays as it was. A video that is ready later
  goes to the channel as a new message, for which the bot also needs Send Messages and Attach Files.
- An open challenge lives in the ids of its buttons, so it survives a restart. The limit of one open challenge per
  player does not, and neither does the result of a duel that was being played.
- `formats.ts` repeats the room settings that MASQPro uses for each format. Change both together.
- Challenges are unrated, so that friends can't trade wins.

`test/bot/` runs the real discord.js against a stand-in for Discord on this machine: `node --test 'test/bot/*.test.ts'`.
`test/matches/challenge_test.py` plays whole challenges with the service and a real Multirole.

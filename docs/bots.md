# Bots in the rooms of players (MASQPro)

```
MASQPro --(session)--> service --(key)--> Multirole: which decks fit the room, and a ticket for the bot
                          \--> bots: play with this deck, in this room, with this ticket --> Multirole
```

Only the player who hosts the room can bring a bot, so they have to be signed in. The bot has no Discord account: it enters
with its ticket as the password, also when the room has a password and with `requireSignIn`. Its name is `Bot <deck>`, which
nobody else can have, because the names of Discord have no spaces. It is an ordinary duelist otherwise: the host can remove
it, start the duel and play another one.

A room suits bots if it is one against one, with the usual field and no extra rules, and it is not a match of the service.

## Bosses

A boss is a bot with a deck and rules of its own, for Boss Battles: 1 to 4 players against it. Its rules and its Skill are
effects of one Skill card in its Main Deck (`BossBattle.cdb` of ZedjaCustomCards), so replays and decklight need nothing else. For
Multirole, a boss (`Boss <deck>`) differs from another bot in three things:

- Its deck is not checked against the ban list and the allowed cards of the room, and not changed to fit them. Only unknown cards are refused.
- The player goes first in every duel, without rock, paper, scissors.
- The room must also have a ban list other than Domain, Master Rule 5, only official cards, a deck check, 8000 LP, 5 cards and 1 draw. The
  player's deck follows the list.

With 2 to 4 players the room is one of those of [multiplayer.md](multiplayer.md), and the server sets these rules by itself. Only bosses
come to it. decklight knows duels of one against one only, so `bots/one_opponent.py` stands between it and the server: it shows the boss
one opponent at a time. That is the player who has the turn, and in the turn of the boss the one with the fewest LP. For a choice among
the cards of another player it changes to that one. What it can't see is what the others have.

## Requests to Multirole

On the endpoint of [matches.md](matches.md), with the same key. `host` is the name of the account that asks.

- `POST /v1/rooms/<id>/decks` `{"host": "ana", "decks": [{"main": [], "side": []}], "spares": []}`, answered with
  `{"decks": [{"main": [], "side": []}, null]}`: each deck as this room allows it. `main` has the Extra Deck too. Cards that are
  not allowed go out, and those of the Main Deck are replaced by `spares`, in order. `null`: the size is wrong, or more than 12
  cards of the Main Deck would be others. With `"boss": true` in a deck, it comes back as it is, or `null` if the room does not suit bosses.
- `POST /v1/rooms/<id>/bot` `{"host": "ana", "name": "Bot Maliss", "ticket": "16 to 19 letters or digits"}`, answered with
  `{}`: lets one bot in, once. A new ticket replaces the one before. `"boss": true` for a boss.

Errors: 404 `not_host` (or there is no such room), 409 `no_bots_here`, 409 `room_full` (or the duel started).

## Replays that are kept

If `replayManager` saves replays, each duel against a bot is also kept in `replays/bots`, to study it and to train with it later. They are
player data: do not publish them.

- `<replay>.yrpX`: the replay with `Player 1` and so on in place of the names of people. The one in `replays` has the names for 90 days (`util/vps/masqpro-names`).
- `<replay>.json`: what the replay does not say. `players` has the `seat` in the replay (0 goes first), `bot` (its name, or `null` for a person),
  the `wins` before this duel and the side deck. `winner` is a seat, or `null`. `reason`: `won` (by the rules of the game), `surrendered`,
  `timed_out`, `wrong_response`, `connection_lost` or `core_crashed`. `server` is the version (its last part is the commit of MASQPro
  with the engine), and `commits` those of the cards and scripts when the duel started. The same ones are needed to repeat the duel.
- `<room>-<id>.bot.json`: written by the bot when it goes to a room: deck, model, versions and settings. `account` is the number of the
  account that brought it. A boss plays without the search, whatever the settings say.
- `<room>-<id>.bot.jsonl`: each choice of the bot (`decision`), and the end of each duel (`game`). `search` is there if it searched: the
  options (`cands`) with their `scores`, the `samples` behind them, the pick without the search (`policy`) and the `best` one by score.
  `clock_skip`: there was no time to search. The rest can be calculated again from the replay and the files of the model.

Rooms use the same numbers again: the bot of a duel is the last one that went to that `room` before its `time`.

The bots themselves: [bots/README.md](../bots/README.md).

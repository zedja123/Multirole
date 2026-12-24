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

## Requests to Multirole

On the endpoint of [matches.md](matches.md), with the same key. `host` is the name of the account that asks.

- `POST /v1/rooms/<id>/decks` `{"host": "ana", "decks": [{"main": [], "side": []}], "spares": []}`, answered with
  `{"decks": [{"main": [], "side": []}, null]}`: each deck as this room allows it. `main` has the Extra Deck too. Cards that are
  not allowed go out, and those of the Main Deck are replaced by `spares`, in order. `null`: the size is wrong, or more than 12
  cards of the Main Deck would be others.
- `POST /v1/rooms/<id>/bot` `{"host": "ana", "name": "Bot Maliss", "ticket": "16 to 19 letters or digits"}`, answered with
  `{}`: lets one bot in, once. A new ticket replaces the one before.

Errors: 404 `not_host` (or there is no such room), 409 `no_bots_here`, 409 `room_full` (or the duel started).

The bots themselves: [bots/README.md](../bots/README.md).

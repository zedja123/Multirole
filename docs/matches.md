# Matches for the match service (MASQPro)

The match service (`service/`) decides who plays; Multirole hosts the match and reports how it ended. Rooms that
players host themselves are not affected. Without the `matchApi` block in `config.json` none of this is active.

```json
"matchApi": {
	"address": "127.0.0.1",
	"port": 7980,
	"path": "./matches/",
	"keyFile": "./match-api.key",
	"requireSignIn": false
}
```

- `address`: where to listen. **It must not be reachable from the internet.** In a container use `0.0.0.0`, on a private
  network only, and do not publish the port.
- `path`: results that the service did not confirm yet. It must survive restarts.
- `keyFile`: a file with the shared key, at least 32 characters (`openssl rand -hex 32`). Without it the server
  starts anyway, without this endpoint, and logs an error.
- `requireSignIn`: only players who are signed in can host, join or watch, see [below](#players-who-are-signed-in). The
  default is `false`. When it is `true` and there is no valid key, nobody can enter.

Every request has the header `Authorization: Bearer <key>`. Errors are `{"error": "..."}`.

## Creating a match

`POST /v1/matches`, answered with `{"room": <room id>}`:

```json
{
	"id": "m1234",
	"holdSeconds": 90,
	"players": [
		{"name": "Shown name", "ticket": "16 to 19 letters or digits"},
		{"name": "Other name", "ticket": "another one"}
	],
	"options": {
		"banlist": "Ranked", "allowed": 7, "prerelease": false, "bestOf": 3, "timeLimit": 180,
		"duelFlags": 190464, "forbiddenTypes": 0, "extraRules": 0,
		"startingLP": 8000, "startingHand": 5, "drawPerTurn": 1,
		"main": [40, 60], "extra": [0, 15], "side": [0, 15]
	}
}
```

- `id`: up to 64 letters, digits, `-` or `_`. Never used before.
- `banlist`: a title, or words of it: `TCG` finds `2026.10 TCG`. An unknown list is refused (422), not ignored. `null`
  plays without a list. Domain and Genesys lists bring their own rules, as in other rooms (Genesys: `allowed` is always 1, or 0 with a list that has `$genesys <points> ocg`).
- `allowed`: as in `YGOPro::AllowedCards` (7: OCG, TCG and custom). `prerelease` is an extra check, because custom
  settings also let some pre-release cards in.
- Everything in `options` is optional. The values above are the defaults, but for `banlist` (none) and `allowed` (2).

Players join with the room id and their ticket as the password. The ticket gives the seat and the name; nobody else
can enter, there are no spectators, and the room is not in the list. If a player leaves before the match starts, the
ticket works again.

## The match

It starts by itself when both are ready. Times are in `src/Multirole/Room/Match.hpp`.

| What happens | Result |
|---|---|
| Someone does not come within `holdSeconds`, or both are in and someone is not ready after 3 minutes | `not_ready`, does not count, `absent` says who |
| Someone leaves before the start and is not back in 1 minute | the same |
| No choice in rock-paper-scissors or of who starts, 30 s | chance chooses |
| Surrender, turn time over, invalid answers | duel loss |
| Enough duels won | `duels` with the winner |
| Best of 3 without two wins after 5 duels (single: 1) | `duels`, more wins, or a draw (`winner` is `null`) |
| Connection lost | `connection_lost`, match loss |
| Side deck not ready after 3 minutes | `side_deck_timeout`, match loss. If both are late, more wins or a draw |
| The core crashes | that duel is played again; the second time `core_crashed`, does not count |
| The server stops before the start | `server_stopped`, does not count |

While the server stops, matches that started go on, and their results are there after the restart.

## Results

`GET /v1/matches`:

```json
{
	"boot": "different after each start",
	"playing": ["m1235"],
	"results": [{
		"id": "m1234", "end": "duels", "counts": true, "winner": 0, "absent": [false, false],
		"duels": [{"winner": 0, "reason": "won", "replay": 17, "turns": 5}],
		"decks": [{"main": [], "extra": [], "side": [], "master": 0}],
		"time": 1798000000
	}]
}
```

`DELETE /v1/matches/<id>` confirms a result, which is then forgotten. A match that is in neither list was lost with the
server and will never have a result. The endpoint is closed while the server stops, so an error only means "ask later".

## Players who are signed in

The service gives its players a pass, and Multirole checks it by itself, with the same key:

```
contents  = base64url("<unix time when it ends>\n<key of the photo, or nothing>\n<name>")
pass      = contents + "." + base64url(HMAC-SHA256(key, "pass:" + contents))
```

- The client adds `PASS` and the text of the pass to the end of `CTOS_PLAYER_INFO`, after the 40 bytes of the name. It
  sends it to no other server, because who has the pass can use it for two minutes.
- The name of the pass replaces the one that was sent. A pass that is wrong or over is refused.
- `STOC_PLAYER_PHOTO` (0xF4): `[position: 1 byte][key: 32 characters]`, after `STOC_HS_PLAYER_ENTER`, for the players with
  a photo. The image is at `GET /v1/photos/<key>` of the service. Only clients that sent a pass get this message.
- With `requireSignIn`, players without a pass get `STOC_ERROR_MSG` with the join error 10, after a message in the chat for
  the clients that do not know it. The tickets of a match are enough by themselves.

**Older clients send no pass, so turn `requireSignIn` on only after a release that does.**

[Bots for the rooms of players](bots.md) use this endpoint too.

## Tests

`test/matches/sign_in_test.py` tries good and bad passes, with and without `requireSignIn`.

`test/matches/match_test.py` plays every row of the table on a running server (see its first lines).
`test/matches/service_test.py` plays ranked matches through the service in `service/`.

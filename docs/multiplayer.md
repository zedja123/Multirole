# Duels with 3 or 4 players (MASQPro Domain, and 2 to 4 players against a boss)

Every player for themselves, single duels, 8000 LP by default, only with a Domain banlist. The rules are in the
core (MASQPro `docs/domain/multiplayer_stage2.md`); this page is what the server does and what a client must do.

## Setting up a server

The core, `seats.lua` and `seat_rules.lua` come from MASQPro's `ocgcore` folder and must be of the same version.
Put the two Lua files in the `bin` repository, next to `libocgcore.so`, and add `"bin"` to
`scriptProvider.observedRepos` (as in `etc/config.json`). Without them, or with a core that does not have the
multiplayer functions, two-player rooms work as before. Without the Lua files, hosting a room for 3 or 4 players is
refused with a text.

## Rooms

- `HostInfo` duel flag `0x4000000000` (`DUEL_MULTIPLAYER`), `t0Count` = 3 or 4, `t1Count` = 0, `bestOf` = 1. The
  server corrects other values. Without a Domain list the flag is cleared and the room is 1 vs 1.
- Positions in the room go from 0 to 3, and 7 is a spectator. The lobby list has `team1` = 3 or 4, `team2` = 0.
- A client that knows these rooms adds `[u32 0x54414553 "SEAT"]` after `CTOS JoinGame`, **only for these rooms**:
  other servers, and older versions of this one, refuse the longer message. Without it the player gets the text "This
  room is for 3 or 4 players. Update MASQPro to join it." The shared version number does not change.
- Seats and the first player are drawn before every duel, rematches included: no rock-paper-scissors and no
  choice of turn.

### Against a boss

With the duel flag `0x8000000000` (`DUEL_BOSS`) as well, the players are a team against a boss (docs/bots.md). Everything on this
page applies, except:

- `t0Count` = players + 1, so 3 to 5. The last position is for the boss, and only for the boss.
- The server sets the rules: current rules, 8000 LP, 5 cards, 1 draw, single duel, decks are checked, cards of the OCG and TCG, any
  ban list except those of Domain and Genesys (with another one, both flags are cleared).
- The order of the players is drawn, but the boss always has the second seat. In the core it has a turn after each player, and
  starts with 8000 LP for each of them. `MSG_START` has its LP. The header of a replay has only the LP of a player.
- `MSG_WIN`: 0 when the players win together, 1 when the boss wins. The duel ends when the boss or the last player is out.

## Messages

Player numbers in core messages are seats, in turn order 0, 1, 6, 7 (3 players: 0, 1, 6). With 4 players
against a boss there is a fifth seat, 8, and `MSG_FIELD_DISABLED` has 16 more bits for it.

- `MSG_START`: `[viewer's seat, 0xF0 for spectators][count]`, then for each player in turn order
  `[seat u8][position in the room u8][LP u32][deck u16][extra u16]`. In a replay the position is the place in its list
  of names.
- `MSG_SELECT_OPPONENT` (212): `[player][count][seat]...`, answered with the i32 index. The list can include the player who answers ("another player").
- `MSG_ELIMINATED` (213): `[seat][reason]`.
- `MSG_HINT` with type `HINT_OPPONENT` (206): `[type][player][seat u64]`, the opponent that this player chose. For everyone.
- `MSG_RETRY` is not sent nor recorded: after a second wrong answer that player leaves and the duel goes on.
- `STOC TimeLimit`: `team` is a seat.
- `MSG_CONFIRM_CARDS`: the core sends one for each player who sees the cards. Each goes to that player only. When
  every opponent sees them, the player who shows them and the spectators get one too. A replay has all of them, one
  after the other with the same cards.

## Leaving

Surrender, a lost connection, the end of the time and a second invalid answer in a row take only that player out. A
text says who and why. The duel goes on until one player is left. A player who surrendered or lost stays in the room
and gets the public messages. There is no reconnection. After a lost connection there is no rematch, because the
room is no longer full.

If someone leaves while another player is being asked, the text comes at once and `MSG_ELIMINATED` comes after that
player's answer.

## Replays

Extended header version 2 and flag `0x800` (`REPLAY_MULTIPLAYER`) on both the YRPX and the YRP header, so clients
that do not know the format refuse to open them. Team 0 has every player in turn order, team 1 is empty. The
responses of the YRP are entries `1 [u16 length][data]` or `2 [seat][reason]` for a player who left.

## Tests

`test/multiplayer/server_test.py` starts the server and plays whole duels over the network (see its first lines).
`test/bots/team_test.py` does so with a team against the real bot of the boss.

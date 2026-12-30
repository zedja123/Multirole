# Bots for online rooms

The player who hosts a room on the server can bring a bot to it ("Add bot" in MASQPro). The bots are played by
[decklight](https://github.com/chronchi/decklight), which learned to duel by itself. How a bot gets into a room:
[docs/bots.md](../docs/bots.md).

- `play.py`: takes the requests of the accounts service, and starts one program for each bot. It needs no package.
- `bots.json` and `decks/`: the bots. A name has up to 15 letters, digits, spaces or hyphens. `spares` replace, in this order, the cards
  that the ban list of a room takes out of a deck, so the decks do not have to follow every list. `"boss": true`: a boss, which plays its
  deck in any case; its name has up to 14 characters, and its Skill card is in its Main Deck. See [docs/bots.md](../docs/bots.md).
- `compress_policy.py`: stores the weights of the policies in 8 bits when the image is built, which makes the search about twice as fast.
- `one_opponent.py`: shows a boss one opponent at a time in the rooms for 2 to 4 players.
- `decklight.patch`: our changes to decklight. It understands the messages with which MASQPro's engine announces Fusion, Synchro and
  other Summons in place of the usual ones, accepts another duel after a single one, writes down what its search weighed, chooses rock,
  paper or scissors by chance, and goes on without the search if that fails. It lends the
  texts of the cards to the policy instead of copying them for every step. The bot keeps the Xyz Materials in mind, which our server does
  not list again after each change, and the engine of the search puts them in the order of the real duel.
  When only the opponent may look at cards of a Deck, the search accepts that our server does not tell the bot.
- `Dockerfile`: also takes how a bot counts a Deck that the rules refill from another commit of the fork (`REFILLS`). Bosses play with it
  (`--deck-refills`).
- `wiccanthrope.tar.xz`: the policy that was trained for the Wiccanthrope deck, and the texts of the custom cards
  (`join_cards.py` adds them to the official ones). To replace it, use the same file names: `policy.onnx`, `card_proj.onnx`,
  `unknown.npy`, `cards.npz`. Custom cards made after it still work, but the bots do not understand their text
  until it is in `custom_texts.npz`.
- `custom_texts.npz`: the texts of the custom cards that are newer than that policy (Zerg). `embed_texts.py` makes it; run it again after a
  text of these cards changes. The policy was not trained with these cards: it only compares their texts with those that it knows.

## Settings

| Name | What it is |
|---|---|
| `GAME_SERVER` | Address of the rooms. Default: `server:7911` |
| `CARDS` | The folder `sync` of that server, only read. Default: `/cards`. The bot must have the same cards and scripts |
| `MAX_BOTS` | Most bots at once. Default: 1 |
| `BOT_OPTIONS` | Options of the program. Default: `--search-budget 120 --think 0.2,0.6`: at most 120 seconds of search in each turn, and always less than the clock of the room minus 60, and a little pause before each choice. Without the search: `--conf-skip 0 --think 0.2,0.6` |
| `RECORDS` | Folder for what the bots did, beside the replays of the server (see [docs/bots.md](../docs/bots.md)). Without it, nothing is kept |
| `PORT` | Default: 8090. **It must not be reachable from the internet** |

With the search, a bot takes a whole processor while it thinks: about 1 to 10 seconds for each move that it is not sure of. It needs up to 560 MB.
A boss plays without the search, because the search does not know its rules.

The search repeats the duel in a second engine, whose scripts are written in Rust. If it can't come to the same position, the policy plays
alone. Custom cards work with it when `rust/` of [ZedjaCustomCards](https://github.com/zedja123/ZedjaCustomCards) has their translation.
The image has those of the commit `CUSTOM_CARDS` in the `Dockerfile`. When the script of a card is newer than its translation, or there is
none, the policy plays alone as soon as that card is seen. The log says after each duel how many moves were searched
(`searched`), how often the search failed (`det_skip`) and the most frequent reasons.

An account has one bot: a new one ends the one before. A bot leaves with the player, after 15 minutes without anything
to do, and after 3 hours.

## Licenses

decklight and its release, trained policies included, are under the AGPL-3.0. The image has its license and notices in `/decklight`.
The source is the commit in the `Dockerfile` with `decklight.patch`.

## Tests

`test/matches/bot_test.py`: the way into the room. `test/bots/bots_test.py`: whole duels with all the parts. `test/bots/team_test.py`:
the same with 2 to 4 players against the boss. `test/bots/one_opponent_test.py`: what the boss is told there, without a server.

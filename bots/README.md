# Bots for online rooms

The player who hosts a room on the server can bring a bot to it ("Add bot" in MASQPro). The bots are played by
[decklight](https://github.com/chronchi/decklight), which learned to duel by itself. How a bot gets into a room:
[docs/bots.md](../docs/bots.md).

- `play.py`: takes the requests of the accounts service, and starts one program for each bot. It needs no package.
- `bots.json` and `decks/`: the bots. A name has up to 15 letters, digits, spaces or hyphens. `spares` replace, in this order, the cards
  that the ban list of a room takes out of a deck, so the decks do not have to follow every list. `"boss": true`: a boss, which plays its
  deck in any case; its name has up to 14 characters, and its Skill card is in its Main Deck. See [docs/bots.md](../docs/bots.md).
- `install_model.py`: installs a model beside the image. See [Models](#models-beside-the-image).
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

## Models beside the image

A new model, or a new bot, needs no new image. The models are in the private repository of models, on branches
`decklight-<deck>`, in `<deck>/server/`. The machine that plays fetches the approved ones. Nothing connects to it.

**Approval** is `approved.json` on `main` of that repository. Each server reads its own part, so the test server can go first:

```json
{
  "test": {"wiccanthrope": {"folder": "wiccanthrope-bo3", "commit": "abb5a21ca1b454d9de85523998e4efb3a0079eef"}},
  "live": {}
}
```

The key is the id of the bot. A model goes to a server when a change of this file is merged, for example a pull request merged on a
phone. Whoever can write to `main` can install on the servers: protect the branch (on a private repository, GitHub needs a paid plan
for that).

Once, on the VPS: `masqpro model key` prints a key. Add it to the repository of models under Settings > Deploy keys, without write
access. Then:

```sh
masqpro model test sync       # Once
masqpro model test auto on    # Every 5 minutes. "off" ends it
```

Each approval is applied once: after `back`, the model stays until another commit is approved. An entry that goes away changes
nothing. A model that fails a check does not replace the one before, and is tried again the next time.

The folder of a model has `policy.onnx`, `card_proj.onnx`, `unknown.npy`, `cards.npz` and `SHA256SUMS`; optionally `value.onnx`,
`card_proj_value.onnx`, `unknown_value.npy` (all three or none) and `deck.ydk`. A bot that the image does not have needs the
`deck.ydk`; its name comes from its id.

If the model brings side plans, the bot sides between the duels of a match; without them it always plays its registered deck. They are
`side-plans.json`, unchanged as `final.json` of decklight's `scripts/train/side_deck.py`, and `decks/<name>.ydk` for each deck named in
it, all in `SHA256SUMS`. One of these lists has to be the exact deck of the bot. The bot knows a deck by the cards that it saw in the
match. It does not side against an unknown deck, or if the ban list of the room changed its own deck.

By hand, also from a folder of the machine:

```sh
masqpro model test install <folder> wiccanthrope
masqpro model test back wiccanthrope               # The model before
masqpro model test list
```

It checks the sums, compresses the policy, adds the texts of `cards.npz` to those of the image (the model's win) and loads each
net. The bots see the change at once, and duels that go on are not touched. The version before is kept. After a new image, the
models are built again before the bots start.

The custom cards of the search (`CUSTOM_CARDS`) are in the image: new or changed scripts still need one.

## Settings

| Name | What it is |
|---|---|
| `GAME_SERVER` | Address of the rooms. Default: `server:7911` |
| `CARDS` | The folder `sync` of that server, only read. Default: `/cards`. The bot must have the same cards and scripts |
| `MAX_BOTS` | Most bots at once. Default: 1 |
| `MODELS` | Folder of the installed models. Default: `/models` |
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

# Hosting on a VPS

`setup.sh` prepares an Ubuntu 24.04 machine that has Docker's own packages (`docker-ce`). It creates the user `masqpro`,
gives it a rootless Docker that is separate from the Docker of the system, and keeps Claude Code connected through
Remote Control.

```sh
curl -fsSLo setup.sh https://raw.githubusercontent.com/zedja123/Multirole/<commit>/util/vps/setup.sh && sudo bash setup.sh
```

| Command | What it does |
|---|---|
| `sudo masqpro-setup` | Finishes or repairs the setup. Use it too if the Claude sign-in has expired. |
| `sudo masqpro-setup check` | Shows memory, containers and open ports. Changes nothing. |
| `sudo masqpro-setup web` | Lets the user open ports 80 and 443. See [Web address](#web-address). |
| `sudo masqpro-setup remove` | Removes the user with its servers, settings, replays and backups. |

## Ports

| | Rooms | Room list |
|---|---|---|
| Live server | 7911 | 7922 |
| Test server | 7921 | 7932 |

The script opens them in `ufw` when it is active. A firewall on the website of the VPS provider has to be changed
there. The ports of the update webhooks are never opened.

## Security

- `masqpro` has no password, no `sudo`, and no access to the Docker of the system.
- The Claude sign-in is saved in `/home/masqpro`. Whoever controls the VPS can use it.
- Containers see the real address of each player: RootlessKit 3 with `userland-proxy` off.

## The servers

The live and the test server run beside each other, each with its own folder in `/home/masqpro/server`: settings
(`config.json`), replays, logs and downloaded cards. From an SSH session as root, put `sudo -iu masqpro` before each
command:

```sh
sudo -iu masqpro server/masqpro status
```

| Command | What it does |
|---|---|
| `masqpro status` | What runs, memory, CPU, rooms and version |
| `masqpro logs live 100` | Last 100 lines of the log |
| `masqpro stop live` | Takes no new rooms and stops after the last duel (90 minutes at most) |
| `masqpro stop live now` | Stops at once and ends the duels |
| `masqpro start live`, `restart live` | |
| `masqpro cards live` | Gets the newest cards, scripts and ban lists. New rooms use them. |
| `masqpro update live <image>` | Changes the version, after the last duel. If the new one does not start, the old one returns. |
| `masqpro back live` | Returns to the version before |
| `masqpro secrets live` | Asks for the Discord bot token and client secret, checks the token and saves both |
| `masqpro bots live 1` | Lets players bring up to 1 bot at once to their rooms. `off` ends it |
| `masqpro model test install <folder> wiccanthrope` | Gives a bot the model in that folder. See [Models](../../bots/README.md#models-beside-the-image) |
| `masqpro model test auto on` | Installs the approved models by itself, every 5 minutes. `sync` does it once, `off` ends it |
| `masqpro videos live on` | Lets the Discord bot make videos of replays (`/replay`). `off` ends it |
| `masqpro highlights live <channel id>` | Posts the replays of online duels, and some ranked ones as videos, in that Discord channel. `off` ends it |
| `masqpro backup` | Copies settings, replays and accounts to `backups`, and keeps the last 14 copies and one of each of the last 14 days. First, [`masqpro-names`](masqpro-names) (copy it beside `masqpro`) puts `Player 1` and so on in place of the names in replays older than 90 days. Last, [`masqpro-hd`](masqpro-hd) (copy it beside `masqpro`) gets the HD images of new cards |
| `masqpro offsite <repository>` | Sends the last copy of each day to a private Git repository. Without a name: to the same one again |

`test` instead of `live` does the same for the test server.

## The accounts service and the Discord bot

They run in a second container beside a server, `masqpro-<server>-service`, only after `masqpro secrets <server>` and a
restart. Then `start`, `stop`, `restart`, `update`, `back`, `status` and `backup` handle both, and
`masqpro logs live service` shows its log. If it fails, duels go on without sign-in, ranked and the bot.

- **Settings of an older server:** `config.json` is copied from the image only on the first start. If `start` says that
  it has no `matchApi` part, copy that part from the `config.json` of the new image
  (`docker run --rm <image> cat config.json`), then restart.
- **Only for players who are signed in:** `"requireSignIn": true` in the `matchApi` part, then restart. Clients older than
  the release with passes can no longer enter, so try a real sign-in and update everyone first.
- **Secrets:** they are in `service.env` in the folder of the server, which only the user `masqpro` can read, and never
  in a backup. Claude Code on this VPS runs as that same user: its instructions forbid reading the file, but no
  technical barrier does.
- **One bot, one server:** live and test can't have the same bot token, because both copies would answer.
- **Key between the two:** `match-api.key` is made on the first start. They talk over a private network with no open
  port.

### Bots for online rooms

`masqpro bots <server> 1` lets players bring 1 [bot](../../bots/README.md) at once to the rooms that they host, in a third container,
`masqpro-<server>-bots`. It needs the accounts service, up to 1.5 GB of memory, and gives way to the server when the processor is busy.
`masqpro bots <server> off` ends it, and `masqpro logs <server> bots` shows what they did. Duels against other players go on
meanwhile.

### Videos of replays

`masqpro videos <server> on` starts a container that makes [videos of replays](../../videos/README.md) for the Discord bot,
`masqpro-<server>-videos`. It needs the accounts service and up to 900 MB of memory. Turning it on or off restarts the
accounts service and the bot for some seconds. Duels go on.

### Web address

Sign-in needs HTTPS, so it needs a domain or subdomain whose A record is the IP of the VPS.

1. Once, as root: `masqpro-setup web`. It lets the user `masqpro` open ports 80 and 443. If the machine has an older
   `masqpro-setup`, get the new one with the command at the top of this page, with `web` at the end.
2. `masqpro web live play.example.com`, then `masqpro restart live`. [Caddy](https://caddyserver.com) gets the
   certificate and renews it.
3. Add `https://play.example.com/signin/callback` to the redirects of the Discord application.

The `.jpg` files in `cards/images`, the card images for Domain duels, are at `https://play.example.com/cards/`, and the `.jpg` files in `hd`, the HD card pack ([`masqpro-hd`](masqpro-hd): copy it beside `masqpro` and run it once by hand, then `masqpro backup` runs it every day), at `https://play.example.com/hd/`. The `.apk`, `.zip`, `.exe`, `.deb`, `.AppImage`, `.dmg` and `.ipa` files in `download` are at `https://play.example.com/download/`. `masqpro web stop` turns the address off. One domain
serves one server: the command moves it when it is used with the other server.

`test/vps/masqpro_test.sh` tests these commands with stand-ins, on a machine with Docker and no real server.

## Releases of the game

`util/vps/masqpro-release` (copy it beside `masqpro`) uploads the files of a MASQPro version from this VPS to GitHub, so
that no phone or slow connection damages them. It makes a **draft**. Players see nothing until Miguel opens the draft and
presses "Publish".

| Command | What it does |
|---|---|
| `masqpro-release token` | Asks for the GitHub token, checks it and saves it |
| `masqpro-release draft 1.0.21 <commit> <folder>` | Compares the files with the list `SHA256` in the folder, uploads them and checks them at GitHub |
| `masqpro-release add 1.0.20 <folder>` | Adds files that a published release does not have. It never replaces one |

The token is a [fine-grained one](https://github.com/settings/personal-access-tokens/new), only for the repository
`MASQPro`, with the permission **Contents: Read and write** and an end date. That permission also lets its owner change the
code of MASQPro and publish releases: the command does neither, but whoever reads the file `github-release-token` could.
Claude Code on this VPS runs as the same user, as with the other secrets. Delete the token at GitHub to end its use.

`test/vps/release_test.py` tests it with a stand-in for GitHub.

## Versions

The `vps-image` workflow builds one version for each change of `master` and of the `test/` branches, with the core of
MASQPro, and names it `master-<Multirole>-<MASQPro>` or `test-<Multirole>-<MASQPro>`. **The live server runs only
`master-` versions.**

## Ranked duels in a Discord channel

`masqpro highlights <server> <channel id>` posts the replay file of every online duel (ranked, casual and against bots) in that channel, and up to 3 duels a day, one
in 8 hours, as videos. It needs
`masqpro videos <server> on`, and the bot needs View Channel, Send Messages and Attach Files there. It takes the duel of the
players with the most rating of the last day for a video, only while nobody waits for or plays a ranked match or a challenge. For a match
of several duels, it shows the last one. The names of the players, and in the files their decks, are in the channel.

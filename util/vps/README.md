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
| `masqpro backup` | Copies settings and replays to `backups`, and keeps the last 14 copies |

`test` instead of `live` does the same for the test server.

## Versions

The `vps-image` workflow builds one version for each change of `master` and of the `test/` branches, with the core of
MASQPro, and names it `master-<Multirole>-<MASQPro>` or `test-<Multirole>-<MASQPro>`. **The live server runs only
`master-` versions.**

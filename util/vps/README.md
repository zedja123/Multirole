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

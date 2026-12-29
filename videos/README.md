# Videos of replays

A player sends a `.yrpX` file to the Discord bot with `/replay`, or chooses Apps > "Make replay video" on a message that has
one, and gets an `.mp4`. The idea is that of [EDOProVid](https://github.com/SeanCena/edoprovid), which records the screen of
EDOPro on Amazon's servers. Nothing here is copied from it: it has no licence. Here the client of MASQPro itself writes the
frames and the sound ([docs/replay_video.md](https://github.com/zedja123/MASQPro/blob/master/docs/replay_video.md)), with the cards of our
server, so custom cards have their image and text.

- `videos.py`: takes the requests of the accounts service and makes one video at a time. It needs no package.
- `system.conf`, `configs.json`: settings of the client for the videos.
- `Dockerfile`: compiles the client. Its pictures, fonts and sounds are those of the package `MASQPro-linux.deb` of a release.

| Limit | |
|---|---|
| Replay | 2 MB, only `.yrpX`. The older `.yrp` has no recording of the duel |
| Video | 1024x640, 30 frames per second, with the sound effects of the client but no music, the first 20 minutes (`MAX_SECONDS`) |
| Size | What Discord accepts in that place, usually 10 MB, and 25 MB at most. A larger video is encoded again to fit, a long one with 768x480 and 15 frames per second |
| Queue | 5 (`MAX_WAITING`), and one for each player |

The sounds are free to use, some with the name of their author: `sound/CREDITS.md` in the package.

A replay with a card that the server no longer has shows it without image.

## On the server

`masqpro videos <server> on` starts it, and `off` ends it. `masqpro logs <server> videos` shows how long each video took.

- Memory: up to 900 MB, about 600 MB while it works. Processor: one, but it gives way to duels and bots.
- A video of 155 seconds took 250 on the VPS (1.6 times as long as it lasts), and 484 MB at most.
- Replays come from anyone, so the container has a network of its own, without the game server, and nothing secret in it.
- Images of official cards are downloaded once from images.ygoprodeck.com and kept in the folder `videos`, which is in no
  backup and can be deleted. Replays are deleted when their video is ready, and videos 15 minutes later.

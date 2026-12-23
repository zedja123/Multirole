// Runs the stand-in for Discord by itself, for test/matches/challenge_test.py: node fake-discord-main.ts <port>

import { FakeDiscord } from "./fake-discord.ts";

await new FakeDiscord().start(Number(process.argv[2]));

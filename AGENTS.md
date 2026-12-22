# compAIny

A local website where a team of Claude agents turns cards into code. `docs/design.md` says how it works and why; keep it true when you change behaviour.

- `scripts/check.sh` must pass. It takes a bit over a minute, so while working, run only the test files you need.
- After a change in `src/server/runner/`, also run `bun src/server/runner/offline-check.ts`. It attacks the real sandbox with a fake model, which the tests can't do. `live-check.ts` uses the owner's plan, so ask first.
- The owner's compAIny runs from the main checkout, on port 4600 with its data in `~/.compainy`. Don't restart it or touch that data. Try things with a folder and a port of your own: `COMPAINY_HOME=$(mktemp -d) PORT=4700 bun run dev:fake` uses pretend agents and nothing of the plan.
- Never print `~/.compainy/key` or `discord.json`: they would stay in the transcript.

<img src="assets/icon.svg" width="64" height="64" alt="">

# compAIny

Run small companies of Claude agents from a local website. You put cards on a
board; a Project Manager, an Architect, two developers and a QA tester turn them
into code for you to approve.

## Run it

Needs [Bun](https://bun.sh) 1.4 or newer and a Claude Code login (`claude`, then `/login`).

```sh
bun install
bun start
```

It prints a link that signs you in. Use that link, or run `bun run open` in another
Terminal window to open it. Your browser remembers the key after the first time.

The key is in `~/.compainy/key`. Don't share the link. For a new key, stop compAIny,
delete that file and start again.

Agents use your Claude plan's limits. `bun run dev:fake` runs the whole workflow
with pretend agents and uses nothing.

How it works: [docs/design.md](docs/design.md).

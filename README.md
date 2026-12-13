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

## On your phone or another computer

This uses [Tailscale](https://tailscale.com), on this Mac and on the other device, signed
in to the same account. With compAIny running:

```sh
bun run share
```

It gives compAIny an https address on your private Tailscale network. Nothing becomes
public, and whatever else you share with Tailscale stays as it is. Then, on this Mac, open
Settings, choose "Open on another device", and scan the code or copy the link.

The address stays until you run `bun run share --off`. If a phone asks you to sign in
again, scan a new code: Safari forgets the key of a site you haven't used for a week.

How it works: [docs/design.md](docs/design.md).

<img src="assets/icon.svg" width="64" height="64" alt="">

# compAIny

Run small companies of Claude agents from a local website. You put cards on a
board; a Project Manager passes each to one of two developers, who builds all of it, and a Code Reviewer
and a QA tester check the result before you approve it. The two build different cards at the same time. A UI/UX Engineer shows you a mock-up before a
new screen is built, and builds what people see. The Janitor throws away old build leftovers.
A company can do without these two and the Code Reviewer.

The website is an office building. Every floor is a company, and you watch its people
at work. Click on things to use them: the board has the cards, your computer the
settings, and the light switch pauses work. When somebody needs you, they come and stand
at your desk. The elevator goes to the other companies and the street.
On the top floor is your own suite, with cats. From there you send cards down to any company, or to all of them.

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

With [osv-scanner](https://google.github.io/osv-scanner/) installed (`brew install osv-scanner`),
the Code Reviewer also hears about known vulnerabilities in packages that a card adds. The scan runs on
your Mac and sends nothing about your project anywhere. It downloads public databases to
`~/.compainy/vulnerabilities`, up to a few hundred MB.

## On your phone or another computer

This uses [Tailscale](https://tailscale.com), on this Mac and on the other device, signed
in to the same account. With compAIny running:

```sh
bun run share
```

It gives compAIny an https address on your private Tailscale network. Nothing becomes
public, and whatever else you share with Tailscale stays as it is. Then, on this Mac, click
the entrance of the building, choose "Open on another device", and scan the code or copy the link.

The address stays until you run `bun run share --off`. If a phone asks you to sign in
again, scan a new code: Safari forgets the key of a site you haven't used for a week.

## Checking work

The Code Reviewer reads every card, also for ways to misuse it, and QA uses the result. What they found, and what they couldn't check,
is on the card under "Checks". But agents decide how they check. To be sure, give the company a check command, such as
`scripts/check.sh`: click the computer on your desk, then "Company". It runs whenever
a card is handed in, and the card reaches you only if it exits with 0. If it fails, the developer gets the end of
its output and fixes it. It runs in the sandbox and uses nothing of your plan.

When you approve a card and something else has been merged since it was checked, the command runs once more
with both together. If it passes, the card is merged by itself. If not, the developer gets it back, and you
approve it again.

## Two cards at once

The two developers only build side by side if there are places for them: at most two agents work at
the same time, in all companies together, and checking a card takes places too. To change
the number, click the entrance of the building. More agents need more memory and use up your plan sooner: on a Mac
with 16 GB and big builds, stay at two, or three at the most.

If a card needs what another one adds, say so on the card. The Project Manager then has it wait for the other.

## Putting work live

Approving a card merges it. If the project runs somewhere, give the company a deploy command
too: click the computer on your desk, then "Company". From then on, approving also runs that
command in the project folder, and the card is done once it's live. If that goes wrong, the
card comes back to you with the reason and a button to try again.

The command runs outside the sandbox, so it only ever follows your own approval. It should
exit with 0 only when the new version works, say what went wrong in its last line, and be safe
to run again.

## Old build leftovers

Every night from 4:00 the Janitor cleans the project folder, while no card is in progress. They
throw away only what is on the company's own list, which starts out empty, and only what git
ignores. Each line of the list names a file or folder such as `target/debug`, or several with
`target/content/*`, and says how old they must be, how many of the newest always stay, and from which
size on it matters. You can see beforehand what would go, and have it cleaned at once. Whatever
looks like a backup, a database or a file with secrets always stays. This uses nothing of your plan.

## On Discord

Every company can have a category on your own Discord server, where everybody who has something to
say to you has a channel of their own:

- `pm`: the Project Manager. Ask for something and they add a card; ask how it's going and they tell
  you. A finished card gets a thread here, with pictures and buttons to approve it.
- `design`: the mock-ups and questions of the UI/UX Engineer.
- `developer`, which both developers share, appears when one of them first has a question for you.

The basement has a category of its own with `tech-support`: talk to Ozzie about this Mac, answer his
work orders, and hear when something is wrong. `/status`, `/top`, `/storage`, `/mode`, `/new`,
`/stop`, `/pause` and `/resume` work everywhere on your server. What needs your admin password can
only be approved in the basement itself.

A question is asked in a thread about its card, and you answer it there. To talk about anything
else, write to the Project Manager. The others don't chat, and will tell you so.

```sh
bun run discord
```

It tells you how to make the bot, and gives you the link that adds it to your server. Then
restart compAIny. Only the owner of the server is listened to, and only they can see the
channels, unless you change that. What you and your people write there is stored
by Discord. If the slash commands are missing, run `bun run discord` again and open the link it gives you.

To stop it, delete `~/.compainy/discord.json` and restart.

How it works: [docs/design.md](docs/design.md). A change to compAIny itself has to pass `scripts/check.sh`.

## Credits

Most of the office's pixel art comes from [pixtuoid](https://github.com/pixtuoid/pixtuoid)
by its contributors, under the MIT license in
[src/web/office/art/LICENSE](src/web/office/art/LICENSE).

The way the agents work is based on [pstack](https://github.com/cursor/plugins/tree/main/pstack)
by Lauren Tan, which is under the MIT license.

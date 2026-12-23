# compAIny design

A local website for running small companies of Claude agents. The owner puts
cards on a company's board; a Project Manager, an Architect, two developers and
a QA tester turn them into merged code. If the company has them, a UI/UX Engineer takes care
of what people see, a Code Reviewer and InfoSec check the work, Muse suggests what to do next,
the Janitor throws away old build leftovers, and the Coach suggests how to keep mistakes from
repeating. The website is a pixel-art office building where you see them at work.

It runs only on the owner's Mac, for one person, on their Claude plan.

## Principles

1. **Our code runs the process; agents do the thinking.** The engine decides
   whose turn it is. An agent changes the company only through the tools the
   engine gives it for that job.
2. **Everything is an event.** Every change is stored and sent to the browser in
   the same step. The office draws from the event log,
   so it can't show something that didn't happen.
3. **Idle agents cost nothing.** An agent runs only when there is a job for it.
4. **State survives a restart.** Nothing important lives only in memory.
5. **Nobody loops forever.** Every back-and-forth has a limit that ends with the
   owner being asked.

## Parts

| Part | Where | Job |
|---|---|---|
| Contracts | `src/shared/types.ts`, `src/shared/theme.ts`, `src/server/runner/types.ts` | Shared types. Change them only when the design changes. |
| Store | `src/server/store.ts` | SQLite tables and the event log |
| Git | `src/server/git.ts` | Branches, worktrees, commits, merges |
| Engine | `src/server/engine/` | Jobs, rules, prompts, agent tools |
| Dependencies | `src/server/engine/dependencies.ts` | Finds known vulnerabilities that a card's lockfiles add |
| Checking | `src/server/engine/check.ts` | Runs a company's check command once every task of a card is merged |
| Deploying | `src/server/engine/deploy.ts` | Runs a company's deploy command once a card is merged |
| Pictures | `src/server/pictures.ts` | Takes pictures from agents and stores them |
| Leftovers | `src/server/leftovers.ts` | Finds old build leftovers, and which of them are safe to throw away |
| Cleaning | `src/server/engine/janitor.ts` | When the Janitor throws them away, and what the owner hears |
| Once a day or a week | `src/server/engine/daily.ts` | When something that happens daily or weekly is due |
| Looking back | `src/server/engine/coach.ts` | What the Coach reads, and when |
| Turns without a card | `src/server/engine/aside.ts`, `errand.ts` | Talking, the designer, Muse's ideas and the Coach's week |
| Themes | `src/server/theme.ts`, `example-theme.ts` | Checks how an office looks; one finished example |
| Discord | `src/server/discord/` | Passes messages between the owner's Discord server and the engine |
| Runner | `src/server/runner/` | Runs one agent turn: `claude.ts` or `fake.ts` |
| HTTP | `src/server/http.ts`, `main.ts` | API, WebSocket, serves the website |
| Website | `src/web/` | React. The drawing is in `office/`, what you hold close in `near/`, and everything without a page in `lib/` |

Data lives in `~/.compainy` (override with `COMPAINY_HOME`): `compainy.db` and
`worktrees/<company id>/…`, the team's pictures in `pictures/`, the access key in `key`, the running server's port in
`running.json`, the Discord bot's token in `discord.json`, and the public databases of known
vulnerabilities in `vulnerabilities/`.

## The team

| Role | Model, effort | Access | Tools for changing the company |
|---|---|---|---|
| Project Manager | Sonnet 5.5, medium | docs | `submit_requirements`, `submit_report`, `ask_owner`, `reply` |
| Architect | Opus 5.5, high | read | `submit_design`, `revise_task`, `settle_review`, `sign_off`, `ask_pm`, `ask_owner`, `reply` |
| Senior Developer | Opus 5.5, high | code | `submit_work`, `ask_architect` |
| Junior Developer | Sonnet 5.5, low | code | `submit_work`, `ask_architect` |
| UI/UX Engineer (optional) | Opus 5.5, medium | code | `submit_mockup`, `finish_mockup`, `submit_work`, `ask_architect`, `ask_owner` |
| Code Reviewer (optional) | Opus 5.5, medium | read | `submit_review` |
| QA | Sonnet 5.5, medium | test | `submit_reproduction`, `submit_qa`, `ask_owner` |
| InfoSec (optional) | Opus 5.5, high | test | `submit_security`, `ask_owner` |
| Muse (optional) | Opus 5.5, medium | read | `suggest_ideas`, `make_card`, `pass_on_idea`, `reply` |
| Janitor (optional) | none | none | none: they are ordinary code |
| Coach (optional) | Opus 5.5, medium | read | `submit_coaching` |

New companies get one of each, with a name and a small personality. Model and
effort can be changed per agent. A job gets only the tools that make sense for
that job.

**How they work.** Every role that has turns gets rules of its own in its system prompt (`CRAFT` in
`engine/prompts.ts`), and each job adds what only that job needs. They are based on
[pstack](https://github.com/cursor/plugins/tree/main/pstack), which isn't installed: it is made
for one agent that does everything, starts helpers and commits, and here the server does that.

**Hiring.** The owner can let the UI/UX Engineer, the Code Reviewer, InfoSec, Muse, the Janitor and the Coach go, and hire them, at any time.
Companies from before these roles existed start without them. Whoever is let go is only marked
`away`, because old cards name them, and it's the same person who comes back. They get no jobs and
no prompt names them as a colleague. A job they haven't finished is stopped, and the card goes on
as if that step didn't exist, so this is also the way past a check that keeps failing. The UI/UX Engineer can't go while
they have unfinished tasks.

**The designer** isn't on the team. It makes the theme of the company's office (Opus 5.5,
medium, read access, only the tool `submit_theme`): colours, the view, pets and a few pixel
drawings from the project's world, plus some for Christmas. It comes once by itself when a
company is created on a repo with files, and again when the owner asks, with a wish if they
like. A theme with mistakes goes back to it with the drawing and the row to fix.

**Muse** suggests what the project could have next (`engine/muse.ts`). They have no part in the cards,
so their colleagues aren't told about them.

- **Once a day,** from 9:00, one turn reads the project and hands in up to three ideas, or none if
  nothing is good enough. It knows the earlier ideas, what became of them and why. It's skipped
  when 9 ideas are still open.
- **Only the owner decides** about an idea: on the website, on Discord, or by telling Muse. It becomes
  a card with its title and text, or they pass on it. One they passed on can still become a card.
- **Letting them go** stops their turns. Their ideas stay and can still be decided.

**The Coach** reads why work was sent back, and suggests what to change in the project so that a
mistake can't happen again (`engine/coach.ts`). Like Muse, they have no part in the cards.

- **Once a week,** on Monday from 8:00 or later that week, one turn tells the owner in two or three
  sentences how the week went, and hands in one suggestion or none. The week is skipped, at no cost,
  if nothing was checked or handed to the owner since the last time, or if the last suggestion is
  still open.
- **What they read** is put together from what is stored anyway, for the cards worked on in the last 60
  days: reviews that sent work back, all of QA's reports, what the Architect decided, InfoSec's
  blocking findings and what the owner wanted changed, with a table that counts them. It's at most
  about 120,000 characters, and the oldest are left out first.
- **A suggestion is an idea** like Muse's, with `by: "coach"`. It hangs on the same board and is decided
  in the same way. Neither of the two sees the other's. The PM sees which are open from both.
- **Nobody talks with them.** What the owner wants to say goes to the PM.

**The Janitor** throws away old build leftovers in the owner's checkout (`engine/janitor.ts`). They are
ordinary code, so they cost nothing, nobody can write to them, and no prompt names them.

- **Only what the list covers goes** (`cleaning` in the company's settings, empty at first). A rule
  names one thing, or several with a `*` in the last part, and says how many of the newest stay, for
  how many days it hasn't changed, and above which size of the top folder it counts. Rules are gone
  through in order, and what an earlier one throws away no longer counts for the later ones. When
  the size is above the limit, everything that matches and is old enough goes, not just enough to
  get below it.
- **Every night from 4:00,** or later that day. They wait while a card is in progress or not live yet,
  while a job or a deploy runs, and while the company is paused. A card that starts while they are
  still looking stops the round. The owner can also clean at once, paused or not, and look beforehand.
- **What else is big and old** (500 MB, unchanged for 14 days, ignored by git) is told once, for the owner to put on the list.
- **They look first and then take the repository lock.** In there, everything is looked at again and
  moved to the trash next to the worktrees. So no worktree is cloned meanwhile, nothing is merged, and a deploy waits. The
  trash is emptied in the background, or at the next start.

## How a card moves

| Column | Job | Ends when |
|---|---|---|
| Inbox | none | The PM is free; cards start in order |
| PM Review | `pm.review` | PM calls `submit_requirements`, or asks the owner |
| Design | `uiux.mockup` | The owner agrees to a mock-up. Only if the PM asked for one |
| Design | `qa.reproduce` | QA has tried to make the bug happen. Only if the PM says the card reports one |
| Design | `architect.design` | Architect calls `submit_design` with a design and 1 to 8 tasks |
| In Progress | `dev.work`, `dev.fix` | The developer hands the task in |
| In Progress | `reviewer.review` | The Code Reviewer approves it, or sends it back |
| QA | `qa.test` | Every task is merged into the card's branch |
| (QA) | none | The company's check command passes, or the Senior Developer gets a task. Only in companies that have one |
| (QA) | `architect.sign_off` | Architect checks the combined result: signs off, or adds tasks |
| (QA) | `infosec.check` | InfoSec finds nothing blocking, or the Senior Developer gets a task |
| (QA) | `pm.wrap_up` | PM updates the docs on the card's branch and calls `submit_report` |
| Approval | none | Owner approves (skipped when `autoMerge` is on), or asks for changes |
| Deploying | none | The company's deploy command has put it live. Only in companies that have one |
| Done | none | The card's branch is merged into the default branch, and live if there is a deploy command |

- **A mock-up** is for a new screen or a big change to a layout. The PM decides that in
  `submit_requirements`, if somebody has the job. `submit_mockup` is a question to the owner
  with pictures, so it can wait like any other. With the answer they show another one or call
  `finish_mockup`, which stores what was agreed in `card.mockup`. It's refused without an answer
  from the owner. Without a browser, they describe it in words with `ask_owner`. The agreed mock-up
  goes to the Architect, to the UI/UX Engineer, the Code Reviewer and QA for the UI/UX Engineer's tasks,
  and its text to the PM for the report. Changes the owner asks for later need no new one.
- **A bug** is made to happen before anybody designs the fix. The PM sets `bug` in
  `submit_requirements`, and not together with a mock-up. QA calls `submit_reproduction` with the
  exact steps, or with what they tried, and the card goes on either way. `card.reproduction` goes to the
  Architect, the developers, QA and the PM. If the bug didn't happen, the Architect may not design a fix
  on a guess, and the owner's report says so. Files QA leaves behind are discarded. Changes the owner asks for later
  don't start this again.
- **The UI/UX Engineer's tasks** are whatever changes what people see or how they use it. The
  Architect gives them out like any other (`assignee: "uiux"`), and they go through review and QA.
- **The code review and the security check** are left out when nobody has that job, or when
  only Markdown files change.
- **The Code Reviewer** compares the work with what was asked, and sends back what isn't
  needed: the goal is the least code that is still readable, tested and safe. The developer
  fixes each point or says why not. When a task was already sent back twice, the next time the
  Architect decides instead (`architect.settle`): as it is, or with changes of theirs. Then it goes
  to QA, and isn't reviewed again unless `revise_task` starts over.
- **The check** is the company's `checkCommand`, say `scripts/check.sh`. QA is asked to run the tests, but
  only this makes sure of it, so it's the server that runs it (`engine/check.ts`), whenever every task is
  merged: also after InfoSec's findings or a conflict. It runs in the card's folder and in the
  sandbox, because it's code that the owner hasn't approved, for at most 30 minutes. If it fails, the Senior
  Developer gets a task with the end of its output. After two such tasks in a row, or if it can't run at all, the
  card needs the owner (`failed`), and trying again starts over. The output is then in `checks/` in the data folder. It takes a place among the
  `maxConcurrentTurns` but uses nothing of the plan, so only pausing the company or a missing folder (see Jobs) holds it back. It sees
  the card's branch, not what came into the default branch since. The command and the tests are the
  card's own, so the Code Reviewer and the owner are who notice when a card weakens them.
- **InfoSec** looks at the whole card for ways to misuse it. Only what they can show an attack
  for is blocking. The server makes one task for the Senior Developer out of it, and the card
  goes through everything again. After two such rounds InfoSec has to ask the owner.
  `card.security` is their verdict on the work as it is now, so new tasks clear it, and the PM's
  report says so when nobody checked.
- **When a card changes a lockfile,** the server runs `osv-scanner` first and tells InfoSec which
  known vulnerabilities the card adds. It compares copies of the lockfiles with public databases
  that it downloads whole, so nothing about the project leaves the Mac. If it can't, InfoSec is
  told that the dependencies weren't scanned, and why.
- **Requests for changes** by the owner start a new `architect.design` job with
  the owner's words. Existing merged tasks stay; new tasks are added.
- **A finished task** also sends the Architect a `report` message. This is only a
  record and starts no turn.
- **QA failure** starts `dev.fix` with QA's report. When a task has failed
  `maxQaFailures` times, the next job is `architect.escalation`: the Architect
  rewrites the task with `revise_task` (optionally for the other developer),
  which resets the count, or asks the owner. A second escalation of the same task
  goes straight to the owner.

## Deploying

Agents can't deploy: the sandbox keeps them away from Docker and everything else that runs on
this Mac. So the server does it, with the company's `deployCommand`, say `scripts/deploy.sh`.

- **Only the owner's approval leads to it.** The command runs the team's code outside the
  sandbox, with the owner's rights. So it can't be combined with `autoMerge`, and neither the PM
  nor anybody else on the team can start it.
- **It runs in the owner's checkout,** where warm build folders are, and only if that has the
  default branch checked out with nothing uncommitted. While it runs, no other card can be
  approved, because merging would change the files under it.
- **One deploy is for every card merged by then.** It takes a place among the
  `maxConcurrentTurns`, because it builds too, but a paused company, the budget and plan limits
  don't hold it back.
- **When it fails,** the card stays in Deploying and needs the owner (`failed`), with the last
  line of the output. All of it is in `~/.compainy/deploys/<company id>.log`. Trying again runs the
  command again. Taking the command away from the company ends the wait.
- **The command has to be safe to repeat.** A deploy that the server's own stop cut off gets
  SIGTERM and runs again at the next start. It's in a process group of its own, so one that is
  in the middle of swapping versions can ignore the signal and finish. After an hour it's
  stopped. Putting the old version back after a failure is the command's own job, because only
  the project knows how.

Without a deploy command, the PM's report says that approving doesn't put the work live.

## Talking

- **Asking ends the turn.** `ask_owner`, `ask_pm` and `ask_architect` store a
  question and tell the agent to stop. When the answer arrives, the engine resumes
  the same session with it. Nothing waits in memory, so a question can stay open
  for days and through restarts.
- **Being asked is a job.** The colleague gets an `answer` job, and calls `reply`.
  The Architect may ask the owner first.
- **The owner can write to the Architect** on any card at any time. That is also an
  `answer` job.
- **The owner can talk with the PM** (and with Muse, see below) about a card or about anything (`engine/chat.ts`), and
  the PM can act on it: add a card, pass on an answer, send a finished card back, retry or cancel.
  Approving stays with the owner. This isn't a job. It runs beside the PM's work, takes no
  place among the `maxConcurrentTurns`, and goes on while the company is paused, because the
  owner is waiting. The daily budget and a usage pause do hold it back. Every answer is a
  new session that gets the state of the board and what was last said. What was already done
  is stored with the unanswered messages, so a turn that is cut off doesn't do it twice.
- **Talking with Muse** is the same with other tools, and only about ideas. Each of the two has their
  own queue, so one doesn't wait for the other. Muse makes a card or passes on an idea only when the
  owner says so, and leaves the work itself to the PM. The PM knows only which ideas are open.
  Messages that Muse hasn't answered when they are let go get an answer from the server.
- A question to the owner sets the card's `needsYou`. It clears when answered.
- At most 5 questions per task between a developer and the Architect. After that
  the tool tells the developer to decide, or the Architect to ask the owner.
- Every message takes a `bubble`: one short in-character line for the office.

## Pictures

Agents show the owner pictures: mock-ups, and the finished work of a task (`pictures` in
`submit_work`, which replaces those of the hand-in before).

- **Agents make PNGs with commands** in the folder `compainy-pictures` at the top of their working
  folder, and name them in the tool call. The server copies them to `pictures/<id>.png` in the data
  folder and removes the folder. No commit ever includes that folder.
- **The server runs outside the sandbox,** so it takes only a plain file name in that folder, opens it
  without following any symlink, and checks that it's a PNG of at most 5 MB, 10,000 pixels on a side
  and 40 million in all.
- **Agents can't read the data folder.** Whoever needs the agreed mock-up finds a copy in
  `compainy-pictures` when their job starts.
- **`GET /api/pictures/:id`** serves them, with the key. Nothing deletes them yet.

## Jobs

A `jobs` table holds queued, running, waiting (for an answer), done, failed and
cancelled jobs. A job starts when:

- the company isn't paused and is under its daily budget (25 by default, estimated at API
  prices),
- its agent isn't busy; an agent does one thing at a time,
- fewer than `maxConcurrentTurns` (2) turns are running,
- no usage pause is active,
- for `dev.work`, every task it depends on is merged,
- the folders that the owner opened (`readPaths`, `writePaths`) are there.

Answers go first, then the oldest job.

**A missing folder** may hold what the agents need to check their work, such as QA's browser. So while one
is missing, or is empty and agents can only read it, the company's cards start no turns and no checks
(`engine/folders.ts`). What is running goes on, and so do chats, answers to the owner, merging,
deploying and turns without a card. Like a used-up budget, it shows on the card that would go
next (`needsYou`, `stuck` without a message); if both hold, that card tells of the budget. While work is held, the
server looks again every minute, and goes on by itself once the content is back or the path is out of the settings.

**When a turn ends:**

| What happened | What the engine does |
|---|---|
| A tool that finishes the job was called | Next step in the workflow |
| A question was asked | Job waits |
| Neither | Resume once with a reminder, then fail the job |
| `rate_limited` | Back in the queue, and a usage pause |
| `max_turns`, `budget` | Resume once, then fail the job |
| `error` | Retry once after a short delay, then fail the job |

A failed job sets `needsYou` (`failed`) with a plain explanation, and the owner
can retry. **After a restart**, running jobs go back in the queue and resume their
session if they have one.

**Sessions.** The PM, the Architect and InfoSec keep one session per card. The
developers, the Code Reviewer and QA keep one per task, and QA one more for reproducing a bug. The UI/UX Engineer has one for the
mock-up and one per task. Agents share knowledge through
stored documents and the repo, never through each other's transcripts.

**The designer's turn** isn't a job, because it has no card (`engine/designer.ts`). Its
assignment is stored until the theme is in, so it survives a restart. It starts after the jobs
that can start, one designer at a time, under the same daily budget, usage pause and
`maxConcurrentTurns`. Pausing the company holds it back only if the owner didn't ask for it.
It works in a detached worktree that is removed afterwards. Its turns are stored like any
other, with `designer` as the agent, so they count towards today's usage. After two failed
turns `company.decorating` says why, and the old theme stays.

**Muse's daily turn** works like the designer's (`engine/errand.ts` is shared), but it waits for a
paused company too. The second try is for the same day only, and a failure is just a line in the log.

**The Coach's weekly turn** is the same, with a second try in the same week.

**Once a day.** The store has the day on which something last happened, marked when it starts.
`dailyDue` compares that with today in the Mac's time zone. So a Mac that was asleep or off at the hour
catches up the same day, missed days aren't made up for, and changing the clock does no harm. `weeklyDue` does the same with the
week's Monday.

## The office

- **The address says where you are.** `/` is the street, `/companies/<id>` an office, and
  anything after that is something held close over it: a card, the board, a person, the
  computer. So links, reloading and the back button work. The lift's doors stay shut until
  the next place has loaded.
- **The room shows everything the owner needs.** There are no bars or counters around it.
  `src/web/lib/room.ts` turns a company's state into the room: who does what, who stands at the
  owner's desk, the cards on the wall and the papers in the tray. It's pure, and so is
  `office/world.ts`, which knows who walks where.
- **Who comes to the desk.** For a question, whoever asked it. For an approval, the PM. After a
  failure, whoever couldn't finish, or else the PM. Somebody with several cards comes once. Three
  can stand there, and the others wait at their own desk.
- **What nobody comes to tell** hangs on a sign: a lost connection, a plan limit, the daily
  limit, a designer at work. Screen readers hear it too.
- **Messages become life.** A new message between colleagues with a `bubble` is a walk to the
  other's desk, and one to the owner is a line of speech. Messages older than 30 seconds aren't
  acted out.
- **Pictures are canvases in the art's own pixels,** shown enlarged. Everything that does
  something is a real button over its drawing, so keyboards and screen readers work.

## Discord

An extra that starts only if `discord.json` is there. Whatever goes wrong with it, the
companies go on working.

- **A category per company, a thread per card that needs the owner.** The category has the
  company's name. Only what needs the owner, or is finished, is posted.
- **Everybody has a channel of their own,** and posts nowhere else, through a webhook with their name
  and face (`face.ts` draws it from the office's art). The PM has `pm`, and whoever is hired as Muse,
  the UI/UX Engineer or the Coach has `muse`, `design` or `coach`. Anybody else gets one with their
  first question, such as `architect`, `qa` or `security`. Channels stay when somebody goes.
- **A card has at most one thread in each channel.** A question is in the asker's. Approval, failures
  and what became of the card are in the PM's. Only the latest need has buttons, in whichever
  thread. When the card is done, the other threads are put away without a word.
- **What the owner writes** in `pm` goes to the PM, and in `muse` to Muse. In a card's thread it answers the
  open question, if it's shown there. Otherwise it goes to the PM if the thread is theirs. In the other
  threads and channels the bot says that nobody waits for an answer there, and where the PM's
  channel is. The bot reads nobody else, and the channels are made private.
- **Each of Muse's ideas is a post** in `muse`, with buttons to make it a card or pass on it, which asks why. Once it's
  decided, anywhere, the post loses them and says what became of it.
- **The Coach's** weekly words and suggestion are in `coach`, with the same buttons.
- **The whole team used to post in `pm`.** Questions and suggestions from then can still be answered
  there. Those threads are the PM's now.
- **Pictures** are attached to the post they belong to, at most 10 in one: a mock-up, which has a
  button that answers "Looks good.", and the finished work of all tasks when a card waits for
  approval. If they can't be read or sent, the text goes out without them.
- **Nothing is missed or said twice.** The bot reads the event log from where it was, so news
  waits until Discord can be reached. After every reconnect it asks for messages that came in
  between. What it has shown for each card is stored.
- **The connection** (`gateway.ts`) is our own, because the usual library can throw where
  nobody can catch it, which would end the agents' turns too.

## Git

- The company owns one repo. The server does every git write; agents do none.
- Card branch: `compainy/card-<n>`, from the default branch. Task branch:
  `compainy/card-<n>-task-<m>`, from the card branch when the task starts. Each has
  its own worktree outside the repo.
- `submit_work` makes the server commit the worktree. It refuses, with a reason the
  agent can act on, if nothing changed or if the change includes dependency folders,
  likely secrets, or files over 5 MB.
- QA tests in the task's worktree. Anything QA changed in tracked or new files is
  thrown away afterwards.
- InfoSec, and the UI/UX Engineer for a mock-up, work in the card's worktree, where the PM's docs
  are committed from later. So it is put back to the last commit before their job and after it, also
  when the job was cut short or skipped.
- On a pass, the server merges the task branch into the card branch. A conflict goes
  back to the developer as a fix: the server merges the card branch into the task
  branch, leaves the conflict markers, and the developer resolves them.
- Approval merges the card branch into the default branch. While a deploy runs, it's refused. If the owner has that
  branch checked out with uncommitted changes, the merge is refused and nothing is
  touched. If another branch is checked out, the owner's checkout isn't touched.
- `defaultBranch` is the branch checked out when the company was created, unless the
  owner picks another. Uncommitted work in the owner's checkout is never part of a card.
- `copyPaths` (say `target`) are cloned from the owner's checkout into each new worktree
  with APFS copy-on-write (`cp -c -R`), so a large build cache costs little disk and a
  build starts warm. A task's worktree clones them from the card's worktree if it has
  them. Failing to copy is a warning, not a failure. Worktrees are removed as soon as
  they aren't needed, because these folders grow.
- Nothing is ever pushed, force-updated or rewritten. Worktrees and branches that
  compAIny made are removed only once merged or cancelled.

## Safety

- **Plan only.** The runner removes API keys and other provider settings from the
  agent's environment, and stops if the SDK reports an API key in use.
- **Usage.** At `usagePauseAt` (80%) of any plan limit, or when paid extra usage
  starts, nothing new starts until the limit resets.
- **Sandbox.** Commands run in the SDK's sandbox: writes only inside the worktree,
  temp folders and the company's `writePaths`, network only to allowed hosts, no reading
  of credentials. On localhost they reach only servers started in the same turn and the
  company's `localPorts`, as checked when each command starts. If the sandbox can't start, the
  turn fails; it never runs without one.
- **Commands without an agent,** which is only the check, get exactly the same (`runner/command.ts`). Only
  Claude Code can start its sandbox, so it is started with a script in place of the model, on a
  local port, that asks for this one command. Nothing goes to the plan or to Anthropic.
- **File tools** are confined to the worktree, plus reading `readPaths`, by a check on every call, including
  through symlinks.
- **The Janitor** deletes outside the sandbox, so whatever is in doubt stays. These are checked when a
  rule is saved, as far as they can be, and all of them again right before something goes: the path stays
  inside the repository, is spelled as on the disk and passes no symlink and no other repository. Git ignores it and
  tracks nothing in it. Nothing in it changed in the last two hours. It isn't and doesn't hold
  anything that looks like a backup, a database, a `.env` file or a repository, and no other disk is mounted in it. What was
  found with a `*` isn't named in any tracked file except Markdown, on the default branch or as checked out, because such
  a file may say which build is live.
- **No user settings.** Agents don't load the owner's Claude settings, hooks or MCP
  servers. The engine puts the repo's `CLAUDE.md` and `AGENTS.md` in the prompt (once, if
  one is a copy of or a link to the other). compAIny's own rules win where they differ,
  such as who commits.
- **Memory, processes and disk.** Each turn has a guardian, a process of its own that keeps
  working when the server hangs or dies. Several times a second it adds up the memory
  (physical footprint, so compressed and swapped memory count) of everything the turn's
  commands started, and stops all of it above a limit: on a 16 GB Mac 6 GB for one turn and
  10 GB for all, where the biggest turn is stopped. The biggest is also stopped when macOS
  reports critical memory pressure. The same goes for more than 500 processes, and for
  filling the disk. The agent is told why and its turn goes on; the third time, the turn ends
  with an error. The owner can set the limit for one turn (`turnMemoryGb`).
- **Long builds.** Commands may run for up to 30 minutes, and 10 by default.
- **The server** listens on 127.0.0.1 and checks the `Host` and `Origin` headers, so
  other websites can't drive it. Pages from other ports of the same computer count as others.
- **Other devices** come in through Tailscale Serve, which passes https traffic from the
  owner's private network to 127.0.0.1. Serve keeps `Host`, `Origin` and the WebSocket
  subprotocols as the browser sent them, and passes on any `Host` a client makes up. So the
  server reads `tailscale serve status --json` and accepts only names whose traffic Serve
  sends to exactly `http://127.0.0.1:<its port>`, with the matching https origin. It reads
  that again when it's more than 5 seconds old, so changes count without a restart. It refuses,
  and logs why: addresses that Funnel makes public, addresses without https, addresses shared with other
  apps by path (they could read the key from the page's storage), and `localhost` as a target
  (it can also mean `::1`). Without Tailscale, only this computer is let in.
- **`bun run share`** adds the Serve entry for the running server's port, and `--off`
  removes it. It refuses when that port is used for anything else, and never touches other
  entries or turns on Funnel.
- **The access key.** Other programs on this Mac can reach local ports, so the server also wants
  the owner's key: a random one in `key` in the data folder (mode 0600), as a bearer token
  on every API request and as a WebSocket subprotocol. The website's own files need no key
  and don't contain it. The owner gets it in a link's fragment, from the server's output or
  `bun run open`. For other devices, the front desk shows the link and a QR code, drawn in the
  page, once the owner asks for them. The page keeps it in localStorage, not in a cookie, because cookies are
  shared between ports. On the Mac the site always uses `127.0.0.1`: `localhost` can also mean `::1`,
  where another program could serve a page on the same port. This only holds while agents
  can't read the data folder or the owner's browser profile, so the sandbox has to deny both.
- Text from cards, code and messages is shown as Markdown without raw HTML.

## Later

More optional roles, reports and budgets across companies.

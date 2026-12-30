# compAIny design

A local website for running small companies of Claude agents. The owner puts
cards on a company's board; a Project Manager passes each to one of two developers, who builds all of it, and
a Code Reviewer and a QA tester check the result side by side. If the company has them, a UI/UX Engineer
takes care of what people see, and the Janitor throws away old build leftovers. The website is a pixel-art office building where you see them at work.
On its top floor is the owner's own suite, from where cards go down to every company.
In its basement, a tech support agent looks after the Mac itself.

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
| Checking | `src/server/engine/check.ts` | What happens between a hand-in and a round of checking, and once more before a merge if the default branch has moved: the merge with the default branch, and the company's check command |
| Report | `src/server/engine/report.ts` | Puts what was found in words, and together for the owner |
| Open or settled | `src/shared/verdicts.ts` | Which of what was found is still open. The report and the website both use it |
| Deploying | `src/server/engine/deploy.ts` | Runs a company's deploy command once a card is merged |
| Pictures | `src/server/pictures.ts` | Takes pictures from agents and stores them |
| Leftovers | `src/server/leftovers.ts` | Finds old build leftovers, and which of them are safe to throw away |
| Cleaning | `src/server/engine/janitor.ts` | When the Janitor throws them away, and what the owner hears |
| Turns without a card | `src/server/engine/aside.ts`, `chat.ts`, `designer.ts`, `apart.ts` | Talking with the PM, the designer, and the basement's tech, who has no company either |
| Themes | `src/server/theme.ts`, `example-theme.ts` | Checks how an office looks; one finished example |
| Discord | `src/server/discord/` | Passes messages between the owner's Discord server and the engine |
| Runner | `src/server/runner/` | Runs one agent turn: `claude.ts` or `fake.ts` |
| HTTP | `src/server/http.ts`, `main.ts` | API, WebSocket, serves the website |
| The basement | `src/shared/basement.ts`, `src/server/basement/`, `src/web/basement/` | Tech support for the Mac: measuring, what's on it, acting under a policy, the tech |
| Website | `src/web/` | React. The drawing is in `office/`, what you hold close in `near/`, and everything without a page in `lib/` |

Data lives in `~/.compainy` (override with `COMPAINY_HOME`): `compainy.db` and
`worktrees/<company id>/…`, the team's pictures in `pictures/`, the access key in `key`, the running server's port in
`running.json`, the Discord bot's token in `discord.json`, and the public databases of known
vulnerabilities in `vulnerabilities/`.

## The team

| Role | Model, effort | Access | Tools for changing the company |
|---|---|---|---|
| Project Manager | Sonnet 5.6, medium | read | `pass_on`, `ask_owner`, `reply` |
| Two Developers (`senior_dev`) | Opus 5.6, high | code | `submit_work`, `ask_owner`, `reply` |
| UI/UX Engineer (optional) | Opus 5.6, medium | code | `submit_mockup`, `finish_mockup`, `submit_work`, `ask_owner`, `reply` |
| Code Reviewer (optional) | Opus 5.6, high | test | `submit_review` |
| QA | Sonnet 5.6, high | test | `submit_review` |
| Janitor (optional) | none | none | none: they are ordinary code |

New companies get two Developers and one of each other role, with a name and a small personality. A company from when
there was one Developer gets the second at the next start, with the model and effort of the first. Model and
effort can be changed per agent. A job gets only the tools that make sense for
that job. An Architect, a Junior Developer, InfoSec, Muse and a Coach used to work here too: they are `away`
for good, and only their names are left, for the old cards that have them (`FORMER_ROLES`).

**How they work.** Every role that has turns gets rules of its own in its system prompt (`CRAFT` in
`engine/prompts.ts`), and each job adds what only that job needs. They are based on
[pstack](https://github.com/cursor/plugins/tree/main/pstack), which isn't installed: it is made
for one agent that does everything, starts helpers and commits, and here the server does that.

**Hiring.** The owner can let the UI/UX Engineer, the Code Reviewer and the Janitor go, and hire them, at any time.
Companies from before these roles existed start without them. Whoever is let go is only marked
`away`, because old cards name them, and it's the same person who comes back. They get no jobs and
no prompt names them as a colleague. A job they haven't finished is stopped, and the card goes on
as if that step didn't exist, so this is also the way past a check that keeps failing. The UI/UX Engineer can't go while
they are building a card.

**The designer** isn't on the team. It makes the theme of the company's office (Opus 5.5,
medium, read access, only the tool `submit_theme`): colours, the view, pets and a few pixel
drawings from the project's world, plus some for Christmas. It comes once by itself when a
company is created on a repo with files, and again when the owner asks, with a wish if they
like. A theme with mistakes goes back to it with the drawing and the row to fix.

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
| PM Review | `pm.review` | The PM calls `pass_on`, or asks the owner |
| Design | `uiux.mockup` | The owner agrees to a mock-up. Only if the PM asked for one |
| In Progress | `dev.work`, `dev.fix` | The developer hands the card in |
| QA | none | The default branch is merged in and the company's check command passes, or the developer gets the card back |
| QA | `reviewer.review`, `qa.test` | Everybody has looked, and nobody found anything. Otherwise the developer gets the card back |
| Approval | none | Owner approves (skipped when `autoMerge` is on), or asks for changes |
| Deploying | none | The company's deploy command has put it live. Only in companies that have one |
| Done | none | The card's branch is merged into the default branch, and live if there is a deploy command |

- **Two cards are built at the same time,** one by each Developer. The PM's card goes to the one with
  fewer unfinished cards. If they are still busy when the other is free, the other takes it, as long as nobody
  has started it. Fixes stay with whoever built the card, because they know it.
- **A card can wait for others** (`waitsFor`). Whoever builds a card sees only what is on the default branch, so when the PM
  passes one on, they name the open cards that it builds on, or that rework the same thing. Nobody starts it, not even with a mock-up,
  before those are merged or cancelled, and then it begins with their work in it. Two cards can't wait for each other. Small overlaps are no reason to wait: git merges them, or the developer does.
- **One developer builds the whole card** in one session. The server makes the card's one task, which has
  the card's id. The task remembers who builds it, their summary and pictures, and what the checkers said.
- **The PM passes on the owner's words** as they are. They choose who builds it, the Developer or, if it's mostly
  about what people see, the UI/UX Engineer, and whether there is a mock-up first. They add a note
  (`card.requirements`) only if they know something that isn't on the card, and ask the owner only when the
  card can be read in two ways that people would notice. `pass_on` has a field for what they had to guess about
  that, and refuses while there is a guess and the owner hasn't answered anything.
- **A mock-up** is for a new screen or a big change to a layout. `submit_mockup` is a question to the owner
  with pictures, so it can wait like any other. With the answer they show another one or call
  `finish_mockup`, which stores what was agreed in `card.mockup`. It's refused without an answer
  from the owner. Without a browser, they describe it in words with `ask_owner`. Whoever builds
  and checks the card gets it. Changes the owner asks for later need no new one.
- **After every hand-in** the server first merges the default branch into the card (`engine/check.ts`). So everybody checks what would
  be merged, and a conflict goes to the developer at once.
- **The check** is the company's `checkCommand`, say `scripts/check.sh`. It runs in the card's folder and in the
  sandbox, because it's code that the owner hasn't approved, for at most 30 minutes. If it fails, the
  developer gets the end of its output. After two such fixes in a row, or if it can't run at all, the
  card needs the owner (`failed`), and trying again starts over. The output is then in `checks/` in the data folder. It takes a place among the
  `maxConcurrentTurns` but uses nothing of the plan, so only pausing the company or a missing folder (see Jobs) holds it back.
  The developer and QA are told not to run all of it themselves. On the first real cards, whole test suites took about half of QA's time.
  The command and the tests are the card's own, so the Code Reviewer and the owner are who notice when a card weakens them.
- **A round of checking** is one job for everybody who checks: the Code Reviewer reads, and QA uses the result.
  They work side by side, don't see what the others find, and each hand in a verdict with `submit_review`:
  what they found (what, where, how they know, what instead), what they looked at, and what they couldn't check. If nobody found anything, the
  card goes to the owner. Otherwise the developer gets everything at once, and fixes it or says why not.
  If only Markdown changed, only the Code Reviewer looks.
- **Security is the Code Reviewer's.** When they look at a whole card, they also ask who could misuse it, and look
  closest at files that build, deploy or run something, because after the approval those run on the owner's Mac
  outside the sandbox. Something found needs an attack that they can show.
- **The next round is short.** Only those who found something look again, with what all found before and the
  developer's answer. They see whether that is settled, and check what was done since the last round and what it
  touches. On the first real card, looking at everything again took the Code Reviewer longer than the first time.
- **Something found is settled** once the same checker has looked again and doesn't bring it up. A look at only a
  merge settles nothing of the whole card.
- **After three rounds** the card goes to the owner with what is still open, and `autoMerge` leaves it alone.
- **The report** is put together by ordinary code: the developer's summary, who checked, what is still open and
  what nobody could check. So it can't leave out what somebody found.
- **Changes the owner asks for** are one `dev.fix` with their words and the report they read, in the same session. Then everybody looks at the whole card again.
- **Once more before the merge.** Cards that each work alone can break together, even if git finds no conflict.
  So if the default branch has moved since the check passed, approving a card (or `autoMerge`) puts it back into QA as `merging`:
  the default branch is merged in and the check runs, without another round of checking. Then the card is merged by itself. Of several such cards
  one is checked at a time, and none while a deploy runs, because each merge makes the others' checks out of date. A pause
  doesn't hold this back. A card that the owner hasn't approved comes to them after all if they have turned `autoMerge` off, or set a deploy command, by the time it would be merged. If the check fails, it goes on like a conflict, which is next. Without a check command there is nothing to run, so the card is merged at once.
- **A conflict at approval** goes to the developer too. Then the check runs, and only the Code Reviewer looks at
  whether the merge kept both sides, from what was done to merge the two. Without a Code Reviewer, QA does. The owner has to approve it again.
- **Cards from before** there was one developer per card have several tasks, a design and reports.
  They stay readable. At every start, a card in the middle of the old steps goes back to the inbox, and whatever
  somebody with a former role still had to check is skipped.
- **When a card changes a lockfile,** the server runs `osv-scanner` first and tells the Code Reviewer which
  known vulnerabilities the card adds, and again when a fix changes one. It compares copies of the lockfiles with public databases
  that it downloads whole, so nothing about the project leaves the Mac. If it can't, they are
  told that the dependencies weren't scanned, and why.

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
- **When it fails otherwise,** the card stays in Deploying and needs the owner (`failed`), with the last
  line of the output. All of it is in `~/.compainy/deploys/<company id>.log`. Trying again runs the
  command again. Taking the command away from the company ends the wait.
- **When the merged code is broken,** the developer gets it, not the owner. The command says so with exit code
  65 (`CODE_IS_BROKEN`): the code doesn't build or pass its tests, and nothing was put live. `cicd ship` does. That
  happens when it runs more than the check, such as tests in a browser that can't start in the sandbox. The
  card merged last goes back to In Progress (`fixingDeploy`) with the end of the output, on its branch as new from the
  default branch. The fix takes the usual way: the check, a look at only the fix, and the owner's approval, because
  that is what may lead to a deploy. Until it's merged nothing is deployed, since that would only fail again, and other merged
  cards wait in Deploying. If the cause isn't in the repository, the developer hands in without changes and says so; approving then deploys again.
  Cancelling stops only the fix: the card is in Deploying again and needs the owner.
- **The command has to be safe to repeat.** A deploy that the server's own stop cut off gets
  SIGTERM and runs again at the next start. It's in a process group of its own, so one that is
  in the middle of swapping versions can ignore the signal and finish. After an hour it's
  stopped. Putting the old version back after a failure is the command's own job, because only
  the project knows how.

## Talking

- **Asking ends the turn.** `ask_owner` stores a
  question and tells the agent to stop. When the answer arrives, the engine resumes
  the same session with it. Nothing waits in memory, so a question can stay open
  for days and through restarts.
- **The owner can write to a card's developer** at any time. That is an `answer` job, and they call `reply`. It
  waits while they work on something, because an agent does one thing at a time.
- **The owner can talk with the PM** about a card or about anything (`engine/chat.ts`), and
  the PM can act on it: add a card, pass on an answer, send a finished card back, retry or cancel.
  Approving stays with the owner. This isn't a job. It runs beside the PM's work, takes no
  place among the `maxConcurrentTurns`, and goes on while the company is paused, because the
  owner is waiting. The daily budget and a usage pause do hold it back. Every answer is a
  new session that gets the state of the board and what was last said. What was already done
  is stored with the unanswered messages, so a turn that is cut off doesn't do it twice.
- A question to the owner sets the card's `needsYou`. It clears when answered.
- Every message takes a `bubble`: one short in-character line for the office.

## Pictures

Agents show the owner pictures: mock-ups, and the finished work (`pictures` in
`submit_work`, which replace those of the hand-in before).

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
- the folders that the owner opened (`readPaths`, `writePaths`) are there.

Answers go first, then cards that somebody has started, then the rest, and the oldest job first in each. So a finished
card gets checked before the next one takes the places that this needs. A hand-in keeps its place until the
checkers' jobs are there.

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

**Sessions.** Everybody has one session per card, except that whoever checks gets a new one each
round, so they look with fresh eyes. The UI/UX Engineer's is the same for the mock-up and the work. Agents share knowledge through
stored documents and the repo, never through each other's transcripts.

**The designer's turn** isn't a job, because it has no card (`engine/designer.ts`). Its
assignment is stored until the theme is in, so it survives a restart. It starts after the jobs
that can start, one designer at a time, under the same daily budget, usage pause and
`maxConcurrentTurns`. Pausing the company holds it back only if the owner didn't ask for it.
It works in a detached worktree that is removed afterwards. Its turns are stored like any
other, with `designer` as the agent, so they count towards today's usage. After two failed
turns `company.decorating` says why, and the old theme stays.

**The Janitor's round** isn't a job either. The store has the day of the last one, marked when it starts, and
that is compared with today in the Mac's time zone. So a Mac that was asleep or off at the hour
catches up the same day, missed days aren't made up for, and changing the clock does no harm.

## The office

- **The address says where you are.** `/` is the street, `/companies/<id>` an office, `/suite` the
  owner's suite, `/basement` the basement, and anything after that is something held close over it: a card, the board, a
  person, the computer. So links, reloading and the back button work. The lift's doors stay shut until
  the next place has loaded.
- **The room shows everything the owner needs.** There are no bars or counters around it.
  `src/web/lib/room.ts` turns a company's state into the room: who does what, who stands at the
  owner's desk, the cards on the wall and the papers in the tray. It's pure, and so is
  `office/world.ts`, which knows who walks where.
- **The desks stand the way a card goes** (`office/layout.ts`): the PM by the board, then the three who build, side by side on a rug
  with their screens in sight, then the two who check, side by side on another, and then the owner. In a wide room the
  checkers are across from the builders, and on a phone everybody is below the last. Where there's room left, the
  theme's own things stand, off the rugs if they can.
- **A card is sorted into tabs.** "Checks" has what everybody found, the newest round first: at once what is still
  open and what nobody could check, and folded how they know. "Report" has the developer's summary from the first
  hand-in on, and the whole report once the card is finished. Only old cards have "Tasks" and "Design". It opens at what
  matters now (`firstTab` in `lib/checks.ts`). Approving closes the card, unless its check has to run once more before
  the merge: then it stays open and says so.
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

## The suite

The top floor is the owner's (`src/web/suite/`), and its cats'. It's a website of its own over the same API: the server
knows nothing of it but what the owner looks like (`owner` in the settings), picked at the mirror.

- **A card for several companies is a card in each of them.** They aren't linked, and every team works on its own.
  `suite/deliver.ts` sends them side by side. If one company can't take it, the others have theirs, and only
  the ones without stay picked, so that trying again sends nobody a second one.
- **The wall has a slot for every company,** in the order of the building, with the sign it has on the street and
  a mark where somebody waits. If there are more companies than fit, the last slot stands for the rest.
- **The tray has what waits for the owner in every company.** That's the same list that lights the lift's buttons.
- **The first cat carries the mail:** from the desk to the pipe in the wall, once the cards are really sent. The cats
  have places they like (`suite/layout.ts`), one for each, and change them one at a time (`suite/cats.ts`).
- **A new company** starts at the model of the building, or from the front desk. As long as there is none, the
  street also shows an empty floor for rent.

## Discord

An extra that starts only if `discord.json` is there. Whatever goes wrong with it, the
companies and the basement go on working.

- **A category per company, a thread per card that needs the owner.** The category has the
  company's name. Only what needs the owner, or is finished, is posted.
- **Every role has a channel of its own,** which the two Developers share, and everybody posts only there, through a webhook with their name
  and face (`face.ts` draws it from the office's art). The PM has `pm`, and the UI/UX Engineer
  has `design` while they are hired. Anybody else gets one with their
  first question, such as `developer`. Channels stay when somebody goes, also those of former roles.
- **A card has at most one thread in each channel.** A question is in the asker's. Approval, failures
  and what became of the card are in the PM's. Only the latest need has buttons, in whichever
  thread. When the card is done, the other threads are put away without a word.
- **What the owner writes** in `pm` goes to the PM. In a card's thread it answers the
  open question, if it's shown there. Otherwise it goes to the PM if the thread is theirs. In the other
  threads and channels the bot says that nobody waits for an answer there, and where the PM's
  channel is. The bot reads nobody else, and the channels are made private.
- **Old posts about ideas** still have buttons, and pressing one says that there are no ideas any more.
- **The whole team used to post in `pm`.** Questions from then can still be answered
  there. Those threads are the PM's now.
- **Pictures** are attached to the post they belong to, at most 10 in one: a mock-up, which has a
  button that answers "Looks good.", and the finished work when a card waits for
  approval. If they can't be read or sent, the text goes out without them.
- **Nothing is missed or said twice.** The bot reads the event log from where it was, so news
  waits until Discord can be reached. After every reconnect it asks for messages that came in
  between. What it has shown for each card is stored.
- **The basement** (`basement.ts`) has a category too, with one channel, `tech-support`: see "The
  basement". It takes its turn in the same queue, but on its own, so trouble with it doesn't keep
  the companies from being told.
- **The connection** (`gateway.ts`) is our own, because the usual library can throw where
  nobody can catch it, which would end the agents' turns too.

## Git

- The company owns one repo. The server does every git write; agents do none.
- Each card has a branch, `compainy/card-<n>`, from the default branch, and a worktree of it outside the repo
  that its developer works in.
- `submit_work` makes the server commit the worktree. It refuses, with a reason the
  agent can act on, if nothing changed or if the change includes dependency folders,
  likely secrets, or files over 5 MB.
- Whoever checks gets a detached worktree of their own, `card-<n>-<role>`, which is thrown away afterwards with everything
  they left in it. Nothing of a mock-up or a check command stays in the card's worktree either: it is put back to the last commit.
- On a conflict the server leaves the conflict markers in the card's worktree, and the developer resolves them.
- Approval merges the card branch into the default branch. While a deploy runs, it's refused. If the owner has that
  branch checked out with uncommitted changes, the merge is refused and nothing is
  touched. If another branch is checked out, the owner's checkout isn't touched.
- `defaultBranch` is the branch checked out when the company was created, unless the
  owner picks another. Uncommitted work in the owner's checkout is never part of a card.
- `copyPaths` (say `target`) are cloned from the owner's checkout into each new worktree
  with APFS copy-on-write (`cp -c -R`), so a large build cache costs little disk and a
  build starts warm. A checker's worktree clones them from the card's if it has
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

## The basement

Tech support for the Mac that compAIny runs on. It took over from mac-commander, a separate Go
daemon with its own dashboard and Discord bot, so that everything is in one place. It does what
mac-commander had built: measuring, what is on the Mac, talking with a tech, Discord, and acting
safely. Dialogs, screenshots, incidents, the daily digest and autopilot rules were never built
there, and aren't here.

- **Measuring is code; the tech does the thinking.** The server measures the Mac through
  `bun:ffi` (libproc, sysctl, Mach, IOKit), never by starting a program on a timer: every 2
  seconds while somebody watches the basement, every 15 otherwise. The last hour stays in memory,
  and minutes (7 days) and quarter hours (90 days) in the database. What changes slowly (hardware,
  apps, startup items, ports, security settings) is looked at now and then, at low priority, with
  a time limit.
  A source that changed is stored as a new version, says so with `basement.changed`, and waits
  while the Mac is short of memory or hot. What can't be read says why. Other users' processes
  can't be measured without admin rights, so they're one row together.
- **The tech** (Ozzie, `tech/`) is an agent like the designer: no team, no card, no files and no
  commands, only the basement's tools (`access: "none"`, which also needs no sandbox). His turns run
  on the engine's plan and limits, beside the cards, and count towards today's usage under the
  basement's id. He has a daily budget and a model of his own. One turn goes on at a time, for at most
  10 minutes.
- **One conversation** goes on between the room and Discord, in one session, until the owner starts
  it over. What the owner says is stored until it's answered, so a restart or a plan limit loses
  nothing, and several messages get one answer, where the last was written. While a limit holds him
  back he says so once. An error is tried once more; the next try is told what
  the first already did.
- **He hears how his work orders went.** One that ran starts a turn of its own, in which he checks
  the result, and his answer goes where the owner said yes. A no, or no answer, he hears with the
  next message. Hanging up on him, or pausing the basement, ends his turn at once and lets go
  of what it was about: what runs is finished, and what a rule or autopilot allowed in that turn and
  hasn't begun doesn't run.
- **What tools tell him is data.** Text from the Mac is only ever under `untrusted`, and the tags with
  which the server speaks to him (`owner_message`, `basement_event`) are escaped in everything
  else (`tech/result.ts`). Even if he believed such a text, the policy still
  decides what comes of it.
- **Policy is code.** Every action has a tier, and the policy decides before anything runs, in
  this order: forbidden (T3) is refused, protected is refused, then the mode and the rules say
  whether it runs or waits for the owner. The tech can propose, never decide. The policy
  (`policy/`) is pure: whoever calls it looks up the Mac, the clock and the settings, and passes
  them in. Its parameters are the only shape of an action, from the website to the hands.
- **One way in** (`act/orders.ts`), for the tech, the owner's clicks, an undo and a rule: the hands
  look at it, the policy decides, and then it runs, is refused, or becomes a work order that waits
  half an hour. The owner's clicks are all or nothing; of what the tech asks for, each thing goes
  its own way. An answer names the version of the order it saw, and is checked and stored in one
  step. What isn't ticked in the room is left out; on Discord it goes on waiting.
- **One at a time** (`act/line.ts`). Right before something runs, the policy is asked again and the
  hands compare it with what was approved. The database says "running" before it runs and has the
  result after, so after a crash the next start asks the Mac whether it happened: then it's done;
  what is harmless to do twice runs again; the rest is marked and told.
- **Modes.** In Observe nothing runs by itself; in Assist only what a rule allows; on autopilot
  also what is T1, with a notice and an undo. Autopilot is turned on only in the room. The red
  button stops everything, but saying no to a work order always works.
- **Rules** allow, ask or forbid one kind of action. Forbidding beats asking, which beats
  allowing. One that allows has to name its app, label or storage exactly, and can never be about
  something that needs the admin password, is local-only or is protected. "Always allow" makes one
  for exactly the same thing, for 30 days from the room and 7 from Discord. The tech can propose
  a rule; the owner turns it on in the room. Triggers are stored, but nothing fires them yet.
- **The protected set** is worked out by the server: everything under `~/.t3/` and the data
  folder, the processes started from there and what they started, compAIny itself, and macOS's
  own. Also what started those processes, programs they're connected to, programs installed from a
  project (a link to it, or the same file as its build), and launch agents that name one. What only
  looks related, such as a program with a project's name, is suggested, and counts once the owner
  confirms it. Nothing in the set is quit, cleaned or turned off; the owner can override it in the
  room, one action at a time. Not for everything: compAIny's own data, cage and service, keys,
  passwords, mail and browser profiles are forbidden outright, and nothing with the admin password
  can be overridden. `Basement.protects` is asked right before acting: it looks at the processes
  again, and until everything was looked at once after a start, it says yes to all.
- **Local-only.** Some work orders can be answered only in the room, never on Discord: anything
  that needs the admin password, removing more than 20 GB in a day, turning off a startup item
  the basement didn't make, and overriding the protected set. The admin password is typed for one
  work order, sent as the raw body of one request that has to come from the room's own page, and
  wiped in the browser. It goes to `sudo -S` on stdin, and is overwritten whatever happens. It is
  never stored, logged, shown to the tech or sent to Discord.
- **Reversible first.** Files go to the Trash and can be put back, startup items go into the cage
  (quarantine), quit apps can be opened again. An undo is an ordinary action, too.
- **The logbook** (`act/logbook.ts`) has every tool call, action, refusal and answer, without
  secrets. Rows are only added, and each has a hash of itself and the one before; once a day the
  newest hash is also noted in a file. A row that was changed is told as a critical notice. Reads
  lose their details after 30 days, and rows go after a year.
- **The hands** (`ops/index.ts`): `prepare` looks and says exactly what would be done,
  `run` looks again and does it only if it's still the same thing. Files are told apart by device and inode, processes by number and start
  time. Refusals ignore case, like the disk. No action goes through a shell.
- **The helper** (`helper/helper.swift`) does what only AppKit can: running apps, quitting and
  opening them, the Trash, the lock screen, who signed a file. It is built with the Command Line
  Tools into the data folder when it's first needed, and again when its source changes. Without
  the tools, what needs it says how to install them. When an app was last in front is noted here:
  macOS doesn't keep it.
- **Storage** (`storage/`) is a fixed list of kinds of space, each with the only folders it may
  touch. A scan reads names and sizes, in a program of its own at low priority, every six hours
  and, for what was cleaned, right after. Caches are deleted
  with the tool's own command where there is one; whatever could be missed is chosen one by one
  and goes to the Trash. The space freed is measured on the disk. What uninstalled apps left is a
  guess from several clues, and only likely ones are offered.
- **Two cages.** The owner's is in `basement/cage/` in the data folder, root's in
  `/Library/Application Support/compAIny/cage/`. Nothing empties them by itself. All records are in the
  data folder, so root believes nothing in them without checking it.
- **As root** only commands from a short list run (`ops/commands.ts`), each with the password given
  anew. Three wrong passwords in a row lock this for 15 minutes, also across a restart. If sudo
  asks for no password at all, admin actions are refused: typing one would prove nothing.
- **With pretend agents** (`COMPAINY_FAKE=1`) nothing is done to the Mac: actions only say what
  they would have done.
- **The room is the dashboard** (`src/web/basement/`, in the office's manner). The lights on the racks
  are the CPU, the water in the tank is memory, and so on; each thing opens what belongs to it at
  `/basement/<thing>`. The tech walks to where he works, and to the help desk with a clipboard when a
  work order waits. On the street the basement is cut open under the pavement, with the same light,
  and the lift has a B.
- **The website keeps up like in an office.** `lib/connection.ts` is what a company and the basement
  share: a snapshot, then events after its `seq`, and reconnecting. The basement also gets
  `basement.live` every 2 seconds while somebody is there or on the street, and fetches the
  snapshot again for what `basement.changed` names. The contract has bytes, shares and times;
  `lib/basement-text.ts` puts them in words, and `lib/basement-actions.ts` is the only place in the
  website that knows the names of an action's parameters.
- **On Discord** (`src/server/discord/basement.ts`) the owner talks with the tech in
  `tech-support`. Only what he answers to words from there is posted there. What looks like a
  password or a token isn't passed on, and nothing is while the basement is paused. After a break,
  messages older than half an hour are listed but not acted on.
- **A work order is one card** that is edited until the order is over (`cards.ts`). Its buttons
  name the order's version, and count only on the newest card. Local-only orders have Deny and
  where to approve them, and so have those that don't fit on a card, unless they're safe (T1).
  "Always allow" asks once more. A wrong admin password shows on the card. Names from the Mac are
  shown without Markdown.
- **Notices** (`notices.ts`): warnings are posted, critical ones mention the owner. Warnings are
  held back in quiet hours and over the limit per hour, and summed up later. The same one isn't
  told again for six hours.
- **Slash commands** (`commands.ts`) work everywhere on the owner's server, so that `/pause` and
  `/stop` are never in the wrong place. Pausing takes one tap, resuming two.

## Later

More optional roles, reports and budgets across companies.

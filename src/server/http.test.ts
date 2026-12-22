import { afterEach, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { chmodSync, existsSync, statSync, utimesSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { KEY_PATTERN, KEY_PROTOCOL, SOCKET_PROTOCOL } from "../shared/auth.ts";
import type { Card, Company, CompanyEvent, CompanySnapshot, EngineStatus, ServerMessage } from "../shared/types.ts";
import { makeRepo, ownerGit, tempFolder, until, World } from "./engine/testing.ts";
import { EXAMPLE_THEME } from "./example-theme.ts";
import { startServer } from "./http.ts";
import { ensureKey, findRunning } from "./key.ts";
import { png } from "./png.ts";

setDefaultTimeout(60_000);

let world: World;
let server: ReturnType<typeof startServer>;
let base: string;
const KEY = "k".repeat(43);
const signedIn = { authorization: `Bearer ${KEY}` };
const get = (path: string) => fetch(base + path, { headers: signedIn });
beforeEach(async () => {
  world = await World.create();
  server = startServer({ engine: world.engine, port: 0, key: KEY });
  base = `http://127.0.0.1:${server.port}`;
});
afterEach(async () => {
  await server.stop(true);
  await world.destroy();
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: "POST", body: JSON.stringify(body), headers: { ...signedIn, ...headers } });

const socketKey = (key: string) => [SOCKET_PROTOCOL, KEY_PROTOCOL + key];

function listen(after: number, stopWhen: (event: CompanyEvent) => boolean, headers: Record<string, string> = {}, protocols = socketKey(KEY)): Promise<CompanyEvent[]> {
  return new Promise((resolve, reject) => {
    const events: CompanyEvent[] = [];
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { headers, protocols } as never);
    socket.onopen = () => socket.send(JSON.stringify({ type: "subscribe", companyId: world.company.id, after }));
    socket.onerror = () => reject(new Error("refused"));
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data as string) as ServerMessage;
      if (message.type === "error") return reject(new Error(message.error));
      events.push(message.event);
      if (stopWhen(message.event)) {
        socket.close();
        resolve(events);
      }
    };
  });
}

test("only pages from this server, under its own name, may use the API and the WebSocket", async () => {
  const good = { origin: `http://localhost:${server.port}`, host: `localhost:${server.port}` };
  const bad: Record<string, string>[] = [
    { origin: "https://evil.example" },
    { origin: "null" },
    { origin: "http://localhost:1" },
    { host: "evil.example" },
    { host: `evil.example:${server.port}` },
    { "sec-fetch-site": "cross-site" },
  ];
  expect((await fetch(`${base}/api/status`, { headers: { ...signedIn, ...good } })).status).toBe(200);
  expect((await listen(0, (event) => event.companyId === null, good)).length).toBeGreaterThan(0);
  for (const headers of bad) {
    expect((await fetch(`${base}/api/status`, { headers: { ...signedIn, ...headers } })).status).toBe(403);
    expect((await post(`/api/companies/${world.company.id}/cards`, { title: "x", body: "" }, headers)).status).toBe(403);
    expect((await fetch(`${base}/api/nothing`, { headers: { ...signedIn, ...headers } })).status).toBe(403);
    await expect(listen(0, () => true, headers)).rejects.toThrow();
  }
  expect(world.store.cards(world.company.id)).toHaveLength(0);
  expect(server.hostname).toBe("127.0.0.1");
});

test("without the right key there's no API and no socket, and the key is never repeated", async () => {
  const wrong: Record<string, string>[] = [{}, { authorization: "Bearer " }, { authorization: KEY }, { authorization: `Bearer ${"x".repeat(43)}` }, { authorization: `Bearer ${KEY}x` }, { cookie: `key=${KEY}` }];
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const headers of wrong) {
      for (const path of ["/api/status", "/api/companies", "/api/nothing"]) {
        const response = await fetch(base + path, { headers });
        expect(response.status).toBe(401);
        expect(await response.text()).not.toContain(KEY);
      }
      const card = await fetch(`${base}/api/companies/${world.company.id}/cards`, { method: "POST", body: '{"title":"x","body":""}', headers });
      expect(card.status).toBe(401);
    }
    expect(world.store.cards(world.company.id)).toHaveLength(0);

    for (const protocols of [[], [SOCKET_PROTOCOL], socketKey(""), socketKey("x".repeat(43)), [SOCKET_PROTOCOL, KEY]])
      await expect(listen(0, () => true, {}, protocols)).rejects.toThrow("refused");
    // The header works for the API only, so a socket can't be opened with it either.
    await expect(listen(0, () => true, signedIn, [SOCKET_PROTOCOL])).rejects.toThrow("refused");

    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, socketKey(KEY));
    await new Promise((resolve) => (socket.onopen = resolve));
    expect(socket.protocol).toBe(SOCKET_PROTOCOL);
    socket.close();

    spyOn(world.engine, "status").mockImplementationOnce(() => { throw new Error("broken"); });
    const broken = await get("/api/status");
    expect(broken.status).toBe(500);
    expect(await broken.text()).not.toContain(KEY);
    expect(log).toHaveBeenCalled();
    expect(Bun.inspect(log.mock.calls, { depth: 10 })).not.toContain(KEY);
  } finally {
    log.mockRestore();
  }
});

test("the key is made once, only the owner can read it, and a damaged one is replaced", async () => {
  const home = tempFolder();
  const path = join(home, "key");
  const key = ensureKey(home);
  expect(key).toMatch(KEY_PATTERN);
  expect(ensureKey(home)).toBe(key);
  chmodSync(path, 0o644);
  ensureKey(home);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  await Bun.write(path, "");
  const next = ensureKey(home);
  expect(next).toMatch(KEY_PATTERN);
  expect(next).not.toBe(key);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  await rm(home, { recursive: true });
});

test("bad requests get an explanation", async () => {
  const cases: [Promise<Response>, number, string][] = [
    [post(`/api/companies/${world.company.id}/cards`, { title: "" , body: "" }), 400, "title"],
    [fetch(`${base}/api/companies/${world.company.id}/cards`, { method: "POST", body: "{", headers: signedIn }), 400, "JSON"],
    [post("/api/companies/nope/cards", { title: "x", body: "" }), 404, "company"],
    [post("/api/cards/nope/approve", {}), 404, "card"],
    [post("/api/companies", { name: "Twin", repoPath: world.repo }), 409, "already works on"],
    [fetch(`${base}/api/settings`, { method: "PATCH", body: JSON.stringify({ usagePauseAt: 7 }), headers: signedIn }), 400, "usagePauseAt"],
    [
      fetch(`${base}/api/companies/${world.company.id}`, { method: "PATCH", body: JSON.stringify({ settings: { allowedDomains: ["https://x.com/a"] } }), headers: signedIn }),
      400,
      '"https://x.com/a" isn\'t a host. Write it',
    ],
    [fetch(`${base}/api/status`, { method: "DELETE", headers: signedIn }), 404, "nothing"],
  ];
  for (const [request, status, text] of cases) {
    const response = await request;
    expect(response.status).toBe(status);
    expect(((await response.json()) as { error: string }).error).toContain(text);
  }
});

test("somebody can be hired and let go, but only for a role the company can do without", async () => {
  const path = `/api/companies/${world.company.id}/staff`;
  expect(await (await post(path, { role: "reviewer", hired: false })).json()).toMatchObject({ role: "reviewer", away: true });
  expect(await (await post(path, { role: "reviewer", hired: true })).json()).toMatchObject({ role: "reviewer", away: false });
  expect((await post(path, { role: "qa", hired: false })).status).toBe(400);
  expect((await post("/api/companies/nope/staff", { role: "reviewer", hired: true })).status).toBe(404);
});

test("a company's check command is kept, and changing something else leaves it alone", async () => {
  const change = async (settings: unknown) =>
    (await (await fetch(`${base}/api/companies/${world.company.id}`, { method: "PATCH", body: JSON.stringify({ settings }), headers: signedIn })).json()).settings.checkCommand;
  expect(await change({ checkCommand: " scripts/check.sh " })).toBe("scripts/check.sh");
  expect(await change({ maxQaFailures: 2 })).toBe("scripts/check.sh");
  expect(await change({ checkCommand: "" })).toBe("");
});

test("the Janitor's list is kept, and what's on it can be looked at and thrown away", async () => {
  const path = `/api/companies/${world.company.id}`;
  const list = (cleaning: unknown) => fetch(base + path, { method: "PATCH", body: JSON.stringify({ settings: { cleaning } }), headers: signedIn });
  await Bun.write(join(world.repo, ".git/info/exclude"), "target/\n");
  const build = join(world.repo, "target/old/out.bin");
  await Bun.write(build, "x");
  const long = new Date(Date.now() - 30 * 24 * 3_600_000);
  for (const thing of [build, join(world.repo, "target/old")]) utimesSync(thing, long, long);
  const rule = { path: "target/old", keep: 0, days: 14, overGb: null };
  expect(await (await list([rule])).json()).toMatchObject({ settings: { cleaning: [rule], autoMerge: false } });
  for (const [bad, text] of [[{ ...rule, path: "../x" }, "inside the repository"], [{ ...rule, path: "README.md" }, "git tracks"], [{ ...rule, keep: -1 }, "0 or more"], [{ path: "target" }, "keep"], [{ ...rule, overGb: "1" }, "overGb"]] as const) {
    const response = await list([rule, bad]);
    expect([response.status, ((await response.json()) as { error: string }).error]).toEqual([400, expect.stringContaining(text)]);
  }
  expect(world.engine.company(world.company.id).settings.cleaning).toEqual([rule]);

  expect(await (await get(`${path}/cleaning`)).json()).toEqual({ going: [{ path: "target/old", bytes: 4096, changedAt: expect.any(Number) }], staying: [], found: [], blocked: null, last: null });
  for (const method of ["GET", "POST"]) {
    expect((await fetch(`${base}${path}/cleaning`, { method })).status).toBe(401);
    expect((await fetch(`${base}/api/companies/nope/cleaning`, { method, headers: signedIn })).status).toBe(404);
  }
  expect(existsSync(build)).toBe(true);
  // The website sends nothing with it.
  const clean = () => fetch(`${base}${path}/cleaning`, { method: "POST", headers: signedIn });
  expect(await (await clean()).json()).toEqual({ going: [], staying: [], found: [], blocked: null, last: { at: expect.any(Number), bytes: 4096 } });
  expect(existsSync(build)).toBe(false);
  await post(`${path}/staff`, { role: "janitor", hired: false });
  const refused = await clean();
  expect([refused.status, await refused.json()]).toEqual([409, { error: "Nobody has the job of Janitor here." }]);
});

test("a picture is served to whoever has the key, and nothing else is", async () => {
  const bytes = png({ width: 2, height: 1, pixels: new Uint8Array(8) }, 1);
  const id = crypto.randomUUID();
  await Bun.write(join(world.home, "pictures", `${id}.png`), bytes);
  await Bun.write(join(world.home, "pictures", "other.png"), bytes);
  const response = await get(`/api/pictures/${id}`);
  expect(response.status).toBe(200);
  expect(Object.fromEntries(response.headers)).toMatchObject({ "content-type": "image/png", "x-content-type-options": "nosniff", "cache-control": expect.stringMatching(/^private, max-age=\d{7,}/) });
  expect(bytes.equals(new Uint8Array(await response.arrayBuffer()))).toBe(true);

  expect((await fetch(`${base}/api/pictures/${id}`)).status).toBe(401);
  for (const strange of [crypto.randomUUID(), "other", `${id}.png`, id.toUpperCase(), "..%2Fcompainy.db", `..%2Fpictures%2F${id}`, `${id}%00`]) {
    const refused = await get(`/api/pictures/${strange}`);
    expect([strange, refused.status, await refused.json()]).toEqual([strange, 404, { error: "That picture doesn't exist." }]);
  }
});

test("a theme can be put up, taken down and designed, and a wrong one is explained", async () => {
  const path = `/api/companies/${world.company.id}`;
  const patch = (body: unknown) => fetch(base + path, { method: "PATCH", body: JSON.stringify(body), headers: signedIn });
  expect(await (await patch({ theme: EXAMPLE_THEME })).json()).toMatchObject({ name: "Testers", theme: EXAMPLE_THEME });
  // Other changes leave it alone.
  expect(await (await patch({ name: "Gardeners" })).json()).toMatchObject({ name: "Gardeners", theme: EXAMPLE_THEME });
  const [first, ...rest] = EXAMPLE_THEME.props;
  const refused = await patch({ theme: { ...EXAMPLE_THEME, props: [{ ...first, place: "desk" }, ...rest] } });
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: string }).error).toBe('Prop 1 ("A shelf of seedlings") is 38 wide and 23 high. With place "desk" it can be at most 14 wide and 16 high.');
  expect(await (await patch({ theme: null })).json()).toMatchObject({ theme: null });

  const asked = await post(`${path}/decorate`, { wish: "Plants" });
  expect(await asked.json()).toMatchObject({ decorating: { state: "queued", error: null } });
  const again = await post(`${path}/decorate`, {});
  expect(again.status).toBe(409);
  expect((await post("/api/companies/nope/decorate", {})).status).toBe(404);
  await until("the theme is up", () => world.engine.company(world.company.id).theme);
  expect(await (await get(path)).json()).toMatchObject({ company: { theme: EXAMPLE_THEME, decorating: null } });
});

test("Christmas follows the calendar until the owner decides otherwise", async () => {
  const set = (christmas: string) => fetch(`${base}/api/settings`, { method: "PATCH", body: JSON.stringify({ christmas }), headers: signedIn });
  // Settings stored before there was such a choice.
  world.store.set("settings", { maxConcurrentTurns: 4, usagePauseAt: 0.5 });
  expect(((await (await get("/api/status")).json()) as EngineStatus).settings).toMatchObject({ christmas: "auto", maxConcurrentTurns: 4 });
  expect(((await (await set("off")).json()) as EngineStatus).settings.christmas).toBe("off");
  expect((await set("easter")).status).toBe(400);
  expect(world.engine.settings()).toMatchObject({ christmas: "off", maxConcurrentTurns: 4 });
});

test("a company from before there were themes works as it did", async () => {
  const { theme: _theme, decorating: _decorating, ...old } = world.engine.company(world.company.id);
  world.store.putCompany(old as Company);
  await world.needs(world.add("Add a thing").id, "approval");
  expect(await (await get("/api/companies")).json()).toMatchObject([{ company: old }]);
  world.engine.decorate(old.id, {});
  await until("the theme is up", () => world.engine.company(old.id).theme);
});

test("a client that joins or rejoins gets every event once, in order", async () => {
  const card = (await (await post(`/api/companies/${world.company.id}/cards`, { title: "A", body: "" })).json()) as Card;
  const isApproval = ({ body }: CompanyEvent) => body.type === "card.updated" && body.card.needsYou?.reason === "approval";
  const live = await listen(0, isApproval);
  const numbers = live.filter((event) => event.companyId).map((event) => event.seq);
  const stored = world.store.events(world.company.id, 0, 10_000).map((event) => event.seq);
  expect(numbers).toEqual(stored.slice(0, numbers.length));

  // Numbers this log can't go on from.
  await expect(listen(world.store.lastSeq() + 1000, () => false)).rejects.toThrow("Load the company again");

  const middle = numbers[Math.floor(numbers.length / 2)]!;
  const again = await listen(middle, isApproval);
  expect(again.filter((event) => event.companyId).map((event) => event.seq)).toEqual(numbers.filter((seq) => seq > middle));

  const snapshot = (await (await get(`/api/companies/${world.company.id}`)).json()) as CompanySnapshot;
  expect(snapshot.cards[0]).toEqual(world.card(card.id));
  expect(snapshot.lastSeq).toBeGreaterThanOrEqual(numbers.at(-1)!);
});

test("a socket that never subscribed gets the status, and nothing about companies", async () => {
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, socketKey(KEY));
  const bodies: CompanyEvent[] = [];
  socket.onmessage = ({ data }) => void bodies.push((JSON.parse(data as string) as { event: CompanyEvent }).event);
  await until("the first status", () => bodies.length);
  world.engine.updateSettings({ maxConcurrentTurns: 5 });
  world.add("Add a thing");
  await until("a change of status", () => bodies.some(({ body }) => body.type === "engine.status" && body.status.settings.maxConcurrentTurns === 5));
  expect(bodies.every((event) => event.companyId === null && event.body.type === "engine.status")).toBe(true);
  expect(world.store.events(world.company.id, 0, 10_000).some(({ body }) => body.type === "engine.status")).toBe(false);
  socket.close();
});

test("answers go to whoever asked, and responses match their events", async () => {
  const { id } = world.add("Add a thing [ask]");
  const replyTo = (await world.needs(id, "question")).needsYou!.messageId!;
  const { agents } = world.engine.snapshot(world.company.id);
  const response = await post(`/api/cards/${id}/messages`, { to: agents.at(-1)!.id, body: "Everyone", replyTo });
  expect(await response.json()).toMatchObject({ to: world.agent("pm").id, replyTo });
  await world.needs(id, "approval");
  const approved = (await (await post(`/api/cards/${id}/approve`, {})).json()) as Card;
  const events = world.store.events(world.company.id, 0, 10_000).map((event) => event.body);
  expect(events.filter((body) => body.type === "card.updated").at(-1)).toEqual({ type: "card.updated", card: approved });
});

test("ideas are decided and Muse is written to over the API", async () => {
  await world.engine.updateCompany(world.company.id, { paused: true });
  const add = (number: number) => {
    const idea = { id: `idea-${number}`, companyId: world.company.id, number, title: "T", body: "B", status: "open", reason: null, cardId: null, createdAt: 1, updatedAt: 1 } as const;
    world.store.putIdea(idea);
    return `/api/ideas/${idea.id}`;
  };
  const card = (await (await fetch(`${base}${add(1)}/card`, { method: "POST", headers: signedIn })).json()) as Card;
  expect(card).toMatchObject({ number: 1, title: "T" });
  expect((await post("/api/ideas/idea-1/card", {})).status).toBe(409);
  expect(await (await post(`${add(2)}/pass`, { reason: "No" })).json()).toMatchObject({ status: "passed", reason: "No" });
  expect(await (await post(`${add(3)}/pass`, {})).json()).toMatchObject({ status: "passed", reason: null });
  expect((await post("/api/ideas/nope/pass", {})).status).toBe(404);
  const snapshot = (await (await get(`/api/companies/${world.company.id}`)).json()) as CompanySnapshot;
  expect(snapshot.ideas.map(({ status }) => status)).toEqual(["card", "passed", "passed"]);

  const path = `/api/companies/${world.company.id}/messages`;
  const muse = world.agent("muse").id;
  expect(await (await post(path, { body: "Hi", to: muse })).json()).toMatchObject({ to: muse });
  expect(await (await post(path, { body: "Hi" })).json()).toMatchObject({ to: world.agent("pm").id });
  expect((await post(path, { body: "Hi", to: world.agent("qa").id })).status).toBe(400);
  expect((await post("/api/companies/nope/messages", { body: "Hi" })).status).toBe(404);
});

test("retry on a card held by the budget looks again", async () => {
  await world.engine.updateCompany(world.company.id, { settings: { dailyBudgetUsd: 0 } });
  const { id } = world.add("Add a thing");
  await world.needs(id, "stuck");
  const response = await post(`/api/cards/${id}/retry`, {});
  expect(response.status).toBe(200);
  expect(((await response.json()) as Card).needsYou?.text).toContain("Raise it in the settings");
});

test("the real server finishes a card correctly while being killed again and again", async () => {
  const root = tempFolder();
  const repo = await makeRepo(join(root, "repo"));
  let key = "";
  const headers = () => ({ authorization: `Bearer ${key}` });
  const start = async () => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "main.ts")], {
      env: { ...process.env, COMPAINY_FAKE: "1", COMPAINY_FAKE_DELAY: "25", COMPAINY_HOME: join(root, "home"), PORT: "0" },
      stdout: "pipe",
      stderr: "inherit",
    });
    let text = "";
    for await (const chunk of child.stdout) {
      text += new TextDecoder().decode(chunk);
      const link = text.match(/(http:\/\/127\.0\.0\.1:\d+)\/#key=(\S+)/);
      if (link) {
        expect(link[2]).toBe(ensureKey(join(root, "home")));
        expect(link[1]).toEndWith(`:${findRunning(join(root, "home"))?.port}`);
        key = link[2]!;
        return { child, api: `${link[1]}/api` };
      }
    }
    throw new Error("The server didn't start.");
  };
  let { child, api } = await start();
  const send = (path: string, body: unknown) => fetch(api + path, { method: "POST", body: JSON.stringify(body), headers: headers() });
  try {
    const { id } = (await (await send("/companies", { name: "K", repoPath: repo })).json()) as { id: string };
    const card = (await (await send(`/companies/${id}/cards`, { title: "Thing [conflict] [fail-qa] [fail-review] [insecure]", body: "" })).json()) as Card;
    const look = async () => (await (await fetch(`${api}/companies/${id}`, { headers: headers() })).json()) as CompanySnapshot;

    let kills = 0;
    let snapshot = await look();
    for (let i = 0; i < 400 && snapshot.cards[0]!.column !== "approval"; i++) {
      await Bun.sleep(kills < 25 ? 30 + Math.random() * 250 : 100);
      if (kills < 25) {
        child.kill("SIGKILL");
        await child.exited;
        ({ child, api } = await start());
        kills++;
      }
      snapshot = await look();
      expect(snapshot.cards[0]!.needsYou?.reason ?? "approval").toBe("approval");
    }
    expect(snapshot.cards[0]!.column).toBe("approval");
    expect(kills).toBeGreaterThan(8);
    expect(snapshot.tasks.map((task) => [task.number, task.status, task.qaFailures])).toEqual([[1, "merged", 1], [2, "merged", 1], [3, "merged", 1]]);
    // One message per step: nothing was done twice.
    const toPm = snapshot.messages.filter((message) => message.kind === "report" && message.to === snapshot.agents[0]!.id);
    expect(toPm).toHaveLength(4); // the Architect and InfoSec, twice each
    // Muse and the Coach may have had something to say too, depending on the day and the time.
    const others = snapshot.agents.filter(({ role }) => role === "muse" || role === "coach").map(({ id }) => id);
    expect(snapshot.messages.filter((message) => message.to === "user" && !others.includes(message.from))).toHaveLength(1);

    child.kill("SIGKILL");
    await child.exited;
    ({ child, api } = await start());
    expect((await send(`/cards/${card.id}/approve`, {})).status).toBe(200);
    expect(await ownerGit(repo, "show", "main:fake-work/shared.txt")).toContain("task 2");
    expect(await ownerGit(repo, "status", "--porcelain")).toBe("");
  } finally {
    child.kill("SIGKILL");
    await child.exited;
    await rm(root, { recursive: true, force: true });
  }
});

import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Card, CompanyEvent, CompanySnapshot, ServerMessage } from "../shared/types.ts";
import { makeRepo, ownerGit, tempFolder, until, World } from "./engine/testing.ts";
import { startServer } from "./http.ts";

setDefaultTimeout(60_000);

let world: World;
let server: ReturnType<typeof startServer>;
let base: string;
beforeEach(async () => {
  world = await World.create();
  server = startServer({ engine: world.engine, port: 0 });
  base = `http://127.0.0.1:${server.port}`;
});
afterEach(async () => {
  await server.stop(true);
  await world.destroy();
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: "POST", body: JSON.stringify(body), headers });

function listen(after: number, stopWhen: (event: CompanyEvent) => boolean, options?: object): Promise<CompanyEvent[]> {
  return new Promise((resolve, reject) => {
    const events: CompanyEvent[] = [];
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, options as never);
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
  expect((await fetch(`${base}/api/status`, { headers: good })).status).toBe(200);
  expect((await listen(0, (event) => event.companyId === null, { headers: good })).length).toBeGreaterThan(0);
  for (const headers of bad) {
    expect((await fetch(`${base}/api/status`, { headers })).status).toBe(403);
    expect((await post(`/api/companies/${world.company.id}/cards`, { title: "x", body: "" }, headers)).status).toBe(403);
    expect((await fetch(`${base}/api/nothing`, { headers })).status).toBe(403);
    expect(listen(0, () => true, { headers })).rejects.toThrow();
  }
  expect(world.store.cards(world.company.id)).toHaveLength(0);
  expect(server.hostname).toBe("127.0.0.1");
});

test("bad requests get an explanation", async () => {
  const cases: [Promise<Response>, number, string][] = [
    [post(`/api/companies/${world.company.id}/cards`, { title: "" , body: "" }), 400, "title"],
    [fetch(`${base}/api/companies/${world.company.id}/cards`, { method: "POST", body: "{" }), 400, "JSON"],
    [post("/api/companies/nope/cards", { title: "x", body: "" }), 404, "company"],
    [post("/api/cards/nope/approve", {}), 404, "card"],
    [post("/api/companies", { name: "Twin", repoPath: world.repo }), 409, "already works on"],
    [fetch(`${base}/api/settings`, { method: "PATCH", body: JSON.stringify({ usagePauseAt: 7 }) }), 400, "usagePauseAt"],
    [fetch(`${base}/api/status`, { method: "DELETE" }), 404, "nothing"],
  ];
  for (const [request, status, text] of cases) {
    const response = await request;
    expect(response.status).toBe(status);
    expect(((await response.json()) as { error: string }).error).toContain(text);
  }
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

  const snapshot = (await (await fetch(`${base}/api/companies/${world.company.id}`)).json()) as CompanySnapshot;
  expect(snapshot.cards[0]).toEqual(world.card(card.id));
  expect(snapshot.lastSeq).toBeGreaterThanOrEqual(numbers.at(-1)!);
});

test("a socket that never subscribed gets the status, and nothing about companies", async () => {
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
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
  const start = async () => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "main.ts")], {
      env: { ...process.env, COMPAINY_FAKE: "1", COMPAINY_FAKE_DELAY: "25", COMPAINY_HOME: join(root, "home"), PORT: "0" },
      stdout: "pipe",
      stderr: "inherit",
    });
    let text = "";
    for await (const chunk of child.stdout) {
      text += new TextDecoder().decode(chunk);
      const url = text.match(/http:\/\/localhost:(\d+)/);
      if (url) return { child, api: `http://127.0.0.1:${url[1]}/api` };
    }
    throw new Error("The server didn't start.");
  };
  let { child, api } = await start();
  const send = (path: string, body: unknown) => fetch(api + path, { method: "POST", body: JSON.stringify(body) });
  try {
    const { id } = (await (await send("/companies", { name: "K", repoPath: repo })).json()) as { id: string };
    const card = (await (await send(`/companies/${id}/cards`, { title: "Thing [conflict] [fail-qa]", body: "" })).json()) as Card;
    const look = async () => (await (await fetch(`${api}/companies/${id}`)).json()) as CompanySnapshot;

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
    expect(snapshot.tasks.map((task) => [task.number, task.status, task.qaFailures])).toEqual([[1, "merged", 1], [2, "merged", 1]]);
    // One message per step: nothing was done twice.
    const toPm = snapshot.messages.filter((message) => message.kind === "report" && message.to === snapshot.agents[0]!.id);
    expect(toPm).toHaveLength(1);
    expect(snapshot.messages.filter((message) => message.to === "user")).toHaveLength(1);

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

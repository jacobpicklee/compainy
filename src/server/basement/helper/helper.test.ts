import { afterEach, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildHelper, Helper, HelperMissing } from "./index.ts";

let folder: string;
const cleanup: (() => unknown)[] = [];
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "helper-"));
  // Plays the helper: answers what it's asked, except when told to be slow or to die.
  writeFileSync(
    join(folder, "fake.ts"),
    `let first: any = null;
for await (const line of console) {
  const q = JSON.parse(line);
  const say = (reply: unknown) => console.log(JSON.stringify({ id: q.id, ...(reply as object) }));
  if (q.do === "installed" && q.bundleId === "die") process.exit(1);
  else if (q.do === "installed" && q.bundleId === "swap") first = q;
  else if (q.do === "installed") {
    say({ answer: { path: "/" + q.bundleId } });
    if (first) console.log("not JSON\\n" + JSON.stringify({ id: first.id, answer: { path: "/late" } }));
  } else if (q.do === "trash") say({ error: "It can't go there." });
  else if (q.do === "screen") say({ answer: { locked: false, idleSeconds: process.pid } });
  else if (q.do === "quit") setTimeout(() => say({ answer: { state: "quit", waitedMs: q.timeoutMs } }), 20);
}`,
  );
});
afterEach(async () => {
  for (const each of cleanup.splice(0)) await each();
});
const fake = () => {
  const helper = new Helper(async () => [process.execPath, join(folder, "fake.ts")]);
  cleanup.push(() => helper.stop());
  return helper;
};

test("answers find their questions, in any order", async () => {
  const helper = fake();
  const late = helper.installed("swap");
  expect(await helper.installed("one")).toBe("/one");
  expect(await late).toBe("/late");
  expect(await helper.quit({ pid: 1, startedUs: 2, bundleId: "x" }, 500)).toEqual({ state: "quit", waitedMs: 500 });
  await expect(helper.trash("/x")).rejects.toThrow("It can't go there.");
});

test("when it dies, what was asked fails, and the next question starts it again", async () => {
  const helper = fake();
  const before = (await helper.screen()).idleSeconds;
  await expect(helper.installed("die")).rejects.toThrow("stopped before");
  expect((await helper.screen()).idleSeconds).not.toBe(before);
});

test("it isn't started over and over when it keeps dying", async () => {
  const helper = fake();
  for (let n = 0; n < 5; n++) await expect(helper.installed("die")).rejects.toThrow("stopped before");
  await expect(helper.installed("die")).rejects.toThrow("keeps stopping");
});

test("it ends with the server", async () => {
  const helper = fake();
  const pid = (await helper.screen()).idleSeconds!;
  await helper.stop();
  expect(() => process.kill(pid, 0)).toThrow();
  await expect(helper.screen()).rejects.toThrow("is stopped");
});

test("without Swift it says how to get it", async () => {
  const error = await buildHelper(join(folder, "none"), async () => null).catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(HelperMissing);
  expect(String(error)).toContain("xcode-select --install");
  expect(existsSync(join(folder, "none"))).toBe(false);
});

test("a build is kept until the source changes", async () => {
  const into = join(folder, "built");
  const compiler = join(folder, "swiftc");
  writeFileSync(compiler, `#!/bin/bash\necho x >> "${folder}/builds"\ntouch "$3"\n`, { mode: 0o755 });
  const swift = async () => [compiler];
  const path = await buildHelper(into, swift);
  writeFileSync(join(into, "helper-0000"), "an old one");
  expect(await buildHelper(into, swift)).toBe(path);
  expect(readFileSync(join(folder, "builds"), "utf8")).toBe("x\n");
  rmSync(path);
  await buildHelper(into, swift);
  expect(readdirSync(into)).toHaveLength(1);
});

// Only looks: it lists apps and who signed them. Nothing is quit, opened or moved.
test("the real one builds and lists the running apps", async () => {
  const helper = Helper.in(join(folder, "real"));
  cleanup.push(() => helper.stop());
  try {
    await helper.hello();
  } catch (error) {
    if (error instanceof HelperMissing) return console.log("No Swift here, so the real helper isn't tried.");
    throw error;
  }
  const apps = await helper.apps();
  for (const app of apps) expect(app.pid).toBeGreaterThan(0);
  expect(await helper.signer("/bin/ls")).toMatchObject({ signed: true, platform: true });
  expect(await helper.installed("no.such.app")).toBeNull();
}, 60_000);

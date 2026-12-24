import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { lockFile } from "./mac.ts";
import { Password, Sudo, sudoRunner, type LockStore } from "./sudo.ts";

// A script that plays sudo. It writes down its arguments, and whether the password was right.
let folder: string;
let program: string;
let log: string;
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "sudo-"));
  [program, log] = [join(folder, "sudo"), join(folder, "log")];
  writeFileSync(
    program,
    `#!/bin/bash
echo "$* env=$(/usr/bin/env | /usr/bin/cut -d= -f1 | /usr/bin/sort | /usr/bin/tr '\\n' ',')" >> "${log}"
[[ "$1" == "-n" ]] && { echo "sudo: a password is required" >&2; exit 1; }
[[ "$*" == "-k" ]] && exit 0
IFS= read -r typed
[[ "$typed" == "right" || "$typed" == "leaks" ]] || { echo "Sorry, try again." >&2; echo "sudo: 1 incorrect password attempt" >&2; exit 1; }
shift 5
[[ "$1" == "/usr/bin/true" ]] && exit 0
[[ "$2" == "hang" ]] && exec /bin/sleep 20
echo "ran $*"
[[ "$typed" == "leaks" ]] && echo "$typed"
exit 0
`,
  );
  chmodSync(program, 0o755);
});
beforeEach(() => writeFileSync(log, ""));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const bytes = (text: string) => new Uint8Array(Buffer.from(text));
let now = 1_000_000;
let count = 0;
const make = (store: LockStore = lockFile(join(folder, `lock-${count++}`))) => new Sudo({ run: sudoRunner(program, 100), store, allowed: ([first]) => first === "/bin/ok", now: () => now });

test("a right password opens a session, and each command is given it anew", async () => {
  const typed = bytes("right");
  const unlocked = await make().unlock(typed);
  expect([...typed]).toEqual([0, 0, 0, 0, 0]);
  if (!unlocked.ok) throw new Error(unlocked.said);
  const { session } = unlocked;
  expect(await session.run(["/bin/ok", "a b", "$(x)"], 5_000)).toMatchObject({ exitCode: 0, stdout: "ran /bin/ok a b $(x)\n" });
  await expect(session.run(["/bin/sh"], 5_000)).rejects.toThrow("isn't one of");
  await session.close();
  await expect(session.run(["/bin/ok"], 5_000)).rejects.toThrow("forgotten");
  const calls = readFileSync(log, "utf8");
  expect(calls.split("\n").map((line) => line.split(" env=")[0]).slice(0, 5)).toEqual(["-n -k -- /usr/bin/true", "-k -S -p  -- /usr/bin/true", "-k", "-k -S -p  -- /bin/ok a b $(x)", "-k"]);
  expect(calls).not.toContain("right");
  expect(calls).not.toContain("HOME");
});

test("three wrong in a row lock it for 15 minutes, also after a restart", async () => {
  const store = lockFile(join(folder, "lock-restart"));
  expect(await make(store).unlock(bytes("nope"))).toMatchObject({ ok: false, why: "wrong", wrong: 1 });
  expect(await make(store).unlock(bytes("nope"))).toMatchObject({ ok: false, why: "wrong", wrong: 2 });
  expect(await make(store).unlock(bytes("nope"))).toMatchObject({ ok: false, why: "locked" });
  writeFileSync(log, "");
  // Not even the right one is tried now.
  expect(await make(store).unlock(bytes("right"))).toMatchObject({ ok: false, why: "locked" });
  expect(readFileSync(log, "utf8")).toBe("");
  now += 15 * 60_000 + 1;
  expect(make(store).state()).toEqual({ wrong: 0, lockedUntil: null });
  expect((await make(store).unlock(bytes("right"))).ok).toBe(true);
});

test("a count that can't be read or saved locks it", async () => {
  const path = join(folder, "lock-broken");
  writeFileSync(path, "{");
  expect(await make(lockFile(path)).unlock(bytes("right"))).toMatchObject({ ok: false, why: "locked" });
  const full = { load: () => null, save: () => { throw new Error("full"); } };
  expect(await make(full).unlock(bytes("right"))).toMatchObject({ ok: false, why: "locked" });
});

test("when sudo asks for no password, a typed one proves nothing", async () => {
  const free = new Sudo({ run: async () => ({ exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array(), timedOut: false }), store: lockFile(join(folder, "lock-free")), allowed: () => true });
  expect(await free.unlock(bytes("right"))).toMatchObject({ ok: false, why: "no password needed" });
});

test("the password can't be printed, and is taken out of what a program says", async () => {
  const password = new Password(bytes("secret"));
  expect(`${password} ${JSON.stringify({ password })} ${inspect(password)} ${inspect({ password }, { showHidden: true, depth: 5 })}`).not.toContain("secret");
  const unlocked = await make().unlock(bytes("leaks"));
  if (!unlocked.ok) throw new Error(unlocked.said);
  expect((await unlocked.session.run(["/bin/ok"], 5_000)).stdout).toBe("[left out]");
  await unlocked.session.close();
});

test("unusable ones never reach sudo", async () => {
  for (const text of ["", "two\nlines", "zero\0", "x".repeat(2000)]) expect(await make().unlock(bytes(text))).toMatchObject({ ok: false, why: "unusable" });
  expect(readFileSync(log, "utf8")).toBe("");
});

test("a command that hangs is given up", async () => {
  const unlocked = await make().unlock(bytes("right"));
  if (!unlocked.ok) throw new Error(unlocked.said);
  await expect(unlocked.session.run(["/bin/ok", "hang"], 200)).rejects.toMatchObject({ why: "timeout" });
  await unlocked.session.close();
});

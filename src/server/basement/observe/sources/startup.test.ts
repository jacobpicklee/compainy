import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempFolder } from "../../../engine/testing.ts";
import type { Run } from "../run.ts";
import { loginLabel } from "../../ops/login.ts";
import { hasApp, jobOf, type Startup, startup, switches } from "./startup.ts";

let root: string, home: string, library: string;
beforeEach(() => {
  root = tempFolder();
  [home, library] = [join(root, "home"), join(root, "Library")];
  for (const folder of [join(home, "Library/LaunchAgents"), join(library, "LaunchAgents"), join(library, "LaunchDaemons")]) mkdirSync(folder, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true }));

const plist = (path: string, fields: Record<string, string | string[]>) => {
  const value = (one: string | string[]) => (Array.isArray(one) ? `<array>${one.map((each) => `<string>${each}</string>`).join("")}</array>` : `<string>${one}</string>`);
  writeFileSync(path, `<?xml version="1.0"?><plist version="1.0"><dict>${Object.entries(fields).map(([key, one]) => `<key>${key}</key>${value(one)}`).join("")}</dict></plist>`);
};

/** Pretends to be launchctl, for what the test says. */
const launchctl = (answers: Record<string, string>): Run => async (command) => ({ code: 0, out: answers[command.slice(1).join(" ")] ?? "", error: "" });
const user = `gui/${process.getuid!()}`;

async function look(answers: Record<string, string> = {}, apps: object[] = [], login: { name: string; path: string }[] = []): Promise<Record<string, Startup>> {
  const found = await startup({ home, library, login: () => login }).look({ run: launchctl(answers), last: () => apps as never });
  return Object.fromEntries(found.map((item) => [item.key, item]));
}

test("launch agents: whose they are, whether they're on, and whether their program is still there", async () => {
  const [script, tool] = [join(home, "start.sh"), join(home, "tool")];
  for (const path of [script, tool]) writeFileSync(path, "");
  const agents = join(home, "Library/LaunchAgents");
  plist(join(agents, "local.mine.plist"), { Label: "local.mine", ProgramArguments: ["/bin/sh", script] });
  plist(join(agents, "local.off.plist"), { Label: "local.off", Program: tool });
  plist(join(agents, "gone.plist"), { Label: "com.gone", Program: join(home, "missing") });
  plist(join(agents, "app.plist"), { Label: "com.app.agent", Program: tool, AssociatedBundleIdentifiers: ["com.app"] });
  plist(join(agents, "noapp.plist"), { Label: "com.noapp.agent", Program: tool, AssociatedBundleIdentifiers: ["com.noapp"] });
  const items = await look({ [`print-disabled ${user}`]: '\t"local.off" => disabled\n', [`print ${user}/local.mine`]: "x = {\n\tpid = 42\n\tprogram = /bin/sh\n}\n" }, [{ bundleId: "com.app", path: "/nowhere", system: false }]);
  expect(items["local.mine"]).toMatchObject({ on: true, from: "owner", orphan: false, program: script, pid: 42, kind: "launch_agent", root: false });
  expect(items["local.off"]).toMatchObject({ on: false });
  expect(items["com.gone"]).toMatchObject({ orphan: true, from: "gone_app" });
  expect(items["com.app.agent"]).toMatchObject({ orphan: false, from: "app" });
  expect(items["com.noapp.agent"]).toMatchObject({ orphan: true, from: "gone_app" });
});

test("daemons run as root, and one that only root may read is asked from launchd", async () => {
  const file = join(library, "LaunchDaemons/com.secret.plist");
  plist(file, { Label: "com.secret" });
  rmSync(file);
  writeFileSync(file, "not a plist");
  const items = await look({ "print system/com.secret": `system/com.secret = {\n\tprogram = ${join(root, "missing")}\n}\n` });
  expect(items["com.secret"]).toMatchObject({ kind: "launch_daemon", root: true, program: join(root, "missing"), orphan: true });
});

test("login items", async () => {
  const items = await look({}, [], [{ name: "Here", path: home }, { name: "Gone", path: join(root, "Gone.app") }]);
  expect(items[loginLabel(home)]).toMatchObject({ kind: "login_item", orphan: false, from: "app" });
  expect(items[loginLabel(join(root, "Gone.app"))]).toMatchObject({ orphan: true, from: "gone_app" });
});

test("what launchctl says", () => {
  expect(jobOf("a = {\n\tprogram = /x y/z\n\tpid = 5\n\tother = {\n\t\tpid = 9\n\t}\n}")).toEqual({ program: "/x y/z", pid: 5 });
  expect(jobOf("Could not find service")).toEqual({ program: null, pid: null });
  expect([...switches('\t"a" => enabled\n\t"b" => true\n')]).toEqual([["a", true], ["b", false]]);
  const apps = [{ bundleId: "com.Vendor.App" }, { bundleId: "" }];
  expect(["com.vendor.app.helper", "com.vendor", "com.vendor.application"].map((id) => hasApp(apps, id))).toEqual([true, true, false]);
});

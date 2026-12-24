import { expect, test } from "bun:test";
import { appOf, Sweep } from "./processes.ts";
import { openTable } from "./table.ts";
import { FakeTable } from "./testing.ts";

const at = (seconds: number) => ({ wall: seconds * 1000, steady: seconds * 1000 });

test("what a process uses comes from two looks, and belongs to one start of its pid", () => {
  const table = new FakeTable({ pid: 10, path: "/opt/tool", used: { cpu: 5e9, memory: 100, disk: 1000, energy: 0 } });
  const sweep = new Sweep(table);
  sweep.look(at(0), 5000);
  expect(sweep.get(10)).toMatchObject({ name: "tool", cpu: 0, memory: 100 });
  table.add({ pid: 10, path: "/opt/tool", used: { cpu: 15e9, memory: 200, disk: 6000, energy: 5e9 } });
  sweep.look(at(5), 5000);
  expect(sweep.get(10)).toMatchObject({ cpu: 2, memory: 200, disk: 1000, energy: 1000 });
  // Another process with the same number.
  table.add({ pid: 10, startedAt: 7, path: "/opt/other", used: { cpu: 90e9 } });
  sweep.look(at(10), 5000);
  expect(sweep.get(10)).toMatchObject({ name: "other", cpu: 0, startedAt: 7 });
  expect([...sweep.all()]).toHaveLength(2);
});

test("processes of others are listed but not measured", () => {
  const sweep = new Sweep(new FakeTable({ pid: 20, uid: 0, path: "/usr/libexec/daemon", used: "denied" }, { pid: 21, used: { memory: 5 } }));
  sweep.look(at(0), 5000);
  expect(sweep.get(20)).toMatchObject({ measured: false, kind: "system" });
  expect(sweep.total()).toEqual({ cpu: 0, memory: 5 });
});

test("parents go up to launchd, and an app is the outermost one", () => {
  const helper = "/Applications/Big.app/Contents/Frameworks/Big Helper.app/Contents/MacOS/Big Helper";
  const sweep = new Sweep(new FakeTable({ pid: 30, path: "/Applications/Big.app/Contents/MacOS/Big" }, { pid: 31, parent: 30, path: helper }));
  sweep.look(at(0), 5000);
  expect(sweep.parents(31)).toEqual(["Big", "launchd"]);
  expect(sweep.get(31)).toMatchObject({ app: "/Applications/Big.app", kind: "app" });
  expect(appOf("/opt/Python.framework/Versions/3/Resources/Python.app/Contents/MacOS/Python")).toBeNull();
  expect(appOf("/Applications/some.apple/x")).toBeNull();
});

test("this Mac's own table knows this test", () => {
  const table = openTable();
  const own = table.list().find(({ pid }) => pid === process.pid)!;
  expect(own).toMatchObject({ parent: process.ppid, uid: process.getuid!() });
  expect(Math.abs(own.startedAt - (Date.now() - process.uptime() * 1000))).toBeLessThan(5000);
  expect(table.one(process.pid)).toEqual(own);
  expect(table.path(process.pid)).toBe(process.execPath);
  expect(table.cwd(process.pid)).toBe(process.cwd());
  expect(table.args(process.pid).length).toBeGreaterThan(0);
  expect(table.used(process.pid)).toMatchObject({ memory: expect.any(Number) });
  expect(table.used(1)).toBe("denied");
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  expect(table.sockets(process.pid)).toContainEqual({ kind: "listening", port: server.port!, address: "127.0.0.1" });
  server.stop(true);
  expect(table.one(999_999)).toBeNull();
});

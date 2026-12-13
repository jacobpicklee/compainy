// Decides which servers on this Mac an agent's commands can reach: those started in
// the same turn, Claude Code's own sandbox proxy, and ports the owner opened.
//
// Claude Code can only open all of localhost or none of it. We ask it for none, and
// add to its sandbox profile ourselves: localhost is open, except each port that
// something else listens on right now. Claude Code starts a command with
//
//   /bin/sh -c "env NAME=value ... /usr/bin/sandbox-exec -p PROFILE shell -c COMMAND"
//
// outside the sandbox, and finds `env` through PATH. So PATH starts with a folder of
// ours that has an `env` in it. Should a later version do this differently, our `env`
// is not used or stops, and commands are left with the stricter profile, never with
// an open one. The first line of every command (`commandCheck`) says so.
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { processesOf, processesPerUser } from "./processes.ts";
import type { TurnFolder } from "./turn-folder.ts";

const SANDBOX = "/usr/bin/sandbox-exec";

/** Puts our `env` in the turn's folder, where no command can write. Goes first in PATH. */
export function installGuard(folder: Pick<TurnFolder, "guard" | "root">, localPorts: number[]): void {
  const helper = [process.execPath, "--no-env-file", import.meta.path, folder.root, String(process.pid)].map(quote).join(" ");
  writeFileSync(join(folder.guard, "ready"), "");
  const path = join(folder.guard, "env");
  const most = processesPerUser();
  // The working folder is the agent's, and bun loads settings from where it starts.
  writeFileSync(path, `#!/bin/sh
fail() {
  echo "compAIny did not run this command, because it could not protect the other programs on this Mac from it: $1" >&2
  exit 1
}
next=sandbox
for arg do
  shift
  case $next in
    sandbox) [ "$arg" = ${SANDBOX} ] && next=-p ;;
    -p) [ "$arg" = -p ] || fail "Claude Code starts its sandbox in a new way."; next=profile ;;
    profile)
      rules=$(cd / && exec /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/var/empty ${helper} "$$" ${quote(localPorts.join(","))} "$arg") || fail "$rules"
      arg="$arg
$rules"
      next=done ;;
  esac
  set -- "$@" "$arg"
done
# Anything else that asks for \`env\`, such as a command inside the sandbox.
[ $next = sandbox ] || [ $next = done ] || fail "Claude Code starts its sandbox in a new way."
# The owner may have ${most} processes in all. An agent can't take the last quarter of them.
ulimit -u ${Math.floor(most * 3 / 4)} 2>/dev/null
exec /usr/bin/env "$@"
`);
  chmodSync(path, 0o755);
}

/** Runs before the agent's command. Only the rules we add make the file readable. */
export function commandCheck(folder: Pick<TurnFolder, "guard">): string {
  return `[ -r ${quote(join(folder.guard, "ready"))} ] || { echo "compAIny did not run this command, because this version of Claude Code starts its sandbox in a way compAIny doesn't know. The owner needs to update compAIny." >&2; exit 1; }\n`;
}

export interface Socket {
  protocol: "tcp" | "udp";
  /** As netstat writes it, e.g. "127.0.0.1" or "*". */
  address: string;
  port: number;
}

/** Every socket on this Mac that others can send to, whoever owns it. */
export function listening(netstat: string): Socket[] {
  const sockets: Socket[] = [];
  for (const line of netstat.split("\n")) {
    const [kind = "", , , local = "", , state] = line.trim().split(/\s+/);
    const protocol = /^(tcp|udp)\d/.exec(kind)?.[1] as Socket["protocol"] | undefined;
    if (!protocol || (protocol === "tcp" && state !== "LISTEN")) continue;
    const at = local.lastIndexOf(".");
    const port = local.slice(at + 1);
    if (port === "*") continue;
    if (!/^\d+$/.test(port)) throw new Error(`netstat says "${line.trim()}".`);
    sockets.push({ protocol, address: local.slice(0, at), port: Number(port) });
  }
  return sockets;
}

/** Sockets by process, from `lsof -F pPdn`. One that several processes share is listed for each. */
export function heldBy(lsof: string): Map<number, (Socket & { id: string })[]> {
  const held = new Map<number, (Socket & { id: string })[]>();
  let pid = 0, id = "", protocol = "";
  for (const line of lsof.split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") held.set((pid = Number(value)), []);
    else if (line[0] === "f") id = protocol = "";
    else if (line[0] === "d") id = value;
    else if (line[0] === "P") protocol = value.toLowerCase();
    else if (line[0] === "n" && id && !value.includes("->")) {
      const found = /^(.*):(\d+)$/.exec(value);
      if (!found || (protocol !== "tcp" && protocol !== "udp")) continue;
      held.get(pid)?.push({ id, protocol, address: found[1]!.replace(/^\[(.*)\]$/, "$1"), port: Number(found[2]) });
    }
  }
  return held;
}

const portOf = (socket: Socket) => `${socket.protocol} ${socket.port}`;
const nameOf = (socket: Socket) => `${portOf(socket)} ${socket.address}`;

/** The ports to close, e.g. "tcp 5432". */
export function closedPorts(input: {
  all: Socket[];
  /** Sockets of this turn's commands, by an id that differs for every socket. */
  own: (Socket & { id: string })[];
  proxy: Socket[];
  /** compAIny's own. */
  server: Socket[];
  localPorts: number[];
}): Set<string> {
  // Two programs can listen on the same address and port, so count them: a port is the
  // turn's only when every socket on it is.
  const ownCount = Map.groupBy(new Map(input.own.map((socket) => [socket.id, socket])).values(), nameOf);
  const compainys = new Set(input.server.map(portOf));
  const proxies = new Set(input.proxy.map(nameOf));
  const closed = new Set<string>();
  for (const [name, sockets] of Map.groupBy(input.all, nameOf)) {
    const socket = sockets[0]!;
    if (!compainys.has(portOf(socket))) {
      if (input.localPorts.includes(socket.port)) continue;
      if (sockets.length <= (ownCount.get(name)?.length ?? 0)) continue;
      if (proxies.has(name)) continue;
    }
    closed.add(portOf(socket));
  }
  return closed;
}

export function rulesFor(closed: Iterable<string>, reserved: Iterable<string>, guard: string): string {
  const deny = (operation: string, side: string, host: string, ports: Iterable<string>) =>
    [...ports].map((port) => `(deny ${operation} (${side} ${port.replace(" ", ` "${host}:`)}"))`);
  return [
    '(allow network-bind (local ip "*:*"))',
    '(allow network-inbound (local ip "*:*"))',
    '(allow network-outbound (remote ip "localhost:*"))',
    // The last rule that fits wins.
    ...deny("network-outbound", "remote", "localhost", closed),
    // A command could otherwise answer for compAIny on another address, such as ::1,
    // and a browser would hand it the access key. The same goes for the proxy.
    ...deny("network-bind network-inbound", "local", "*", reserved),
    `(allow file-read* (subpath ${JSON.stringify(guard)}))`,
  ].join("\n");
}

function output(command: string[], mayBeEmpty = false): string {
  const run = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
  const text = run.stdout.toString();
  // lsof fails when one of the processes has no sockets, or just ended.
  if (!mayBeEmpty && (run.exitCode !== 0 || !text)) throw new Error(`${command[0]} failed: ${run.stderr.toString().trim()}`);
  return text;
}

/** The processes between our `env` and the server, which is Claude Code. */
export function parentsOf(list: string, from: number, server: number): number[] {
  const parents = new Map(list.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number) as [number, number]));
  const found: number[] = [];
  for (let pid = parents.get(from); pid !== server; pid = parents.get(pid)) {
    if (!pid || pid === 1) throw new Error("it was not started by compAIny.");
    found.push(pid);
  }
  return found;
}

function rulesNow(root: string, server: number, shim: number, localPorts: number[], profile: string): string {
  const claude = parentsOf(output(["/bin/ps", "-axo", "pid=,ppid="]), shim, server);
  const look = () => {
    const own = processesOf(root);
    const held = heldBy(output(["/usr/sbin/lsof", "-nP", "-a", "-p", [server, ...claude, ...own].join(), "-iTCP", "-iUDP", "-F", "pPdn"], true));
    const of = (pids: number[]) => pids.flatMap((pid) => held.get(pid) ?? []);
    return {
      busy: own.length > 0,
      own: of(own),
      server: of([server]),
      proxy: of(claude).filter((socket) => profile.includes(`(allow network-outbound (remote ip "localhost:${socket.port}"))`)),
    };
  };
  const compare = (before: ReturnType<typeof look>) => {
    const all = listening(output(["/usr/sbin/netstat", "-an"]));
    const after = look();
    // Only a socket that was there before and after is surely one of those counted.
    const ids = new Set(after.own.map((socket) => socket.id));
    return { after, closed: closedPorts({ ...after, all, own: before.own.filter((socket) => ids.has(socket.id)), localPorts }) };
  };
  const first = compare(look());
  let closed = first.closed;
  // A server of this turn that was just starting looks like someone else's the first time.
  if (first.after.busy) closed = closed.intersection(compare(first.after).closed);
  const reserved = [...first.after.server, ...first.after.proxy].filter((socket) => socket.protocol === "tcp").map(portOf);
  return rulesFor(closed, new Set(reserved), join(root, "guard"));
}

if (import.meta.main) {
  const [root = "", server, shim, ports = "", profile = ""] = process.argv.slice(2);
  try {
    console.log(rulesNow(root, Number(server), Number(shim), ports.split(",").filter(Boolean).map(Number), profile));
  } catch (error) {
    console.log(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

function quote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

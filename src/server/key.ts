// The owner's access key, and where the running server can be found. Both are in
// the data folder, which agents can't read.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEY_PATTERN, KEY_PROTOCOL } from "../shared/auth.ts";

const read = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};

/** Other readers see the old file or the whole new one, never half of it. */
function write(path: string, text: string) {
  const draft = `${path}.${process.pid}`;
  rmSync(draft, { force: true }); // the mode only counts for a new file
  writeFileSync(draft, text, { mode: 0o600, flag: "wx" });
  renameSync(draft, path);
}

export function loadKey(home: string): string | null {
  const key = read(join(home, "key"));
  return key !== null && KEY_PATTERN.test(key) ? key : null;
}

/** The key from the last time, or a new one. */
export function ensureKey(home: string): string {
  const path = join(home, "key");
  const old = loadKey(home);
  if (old) {
    chmodSync(path, 0o600);
    return old;
  }
  const key = randomBytes(32).toString("base64url");
  write(path, `${key}\n`);
  return key;
}

const digest = (text: string) => createHash("sha256").update(text).digest();

/** Takes the same time whatever is wrong with the guess. */
export function hasKey(request: Request, key: string): boolean {
  const offered =
    new URL(request.url).pathname === "/ws"
      ? (request.headers.get("sec-websocket-protocol") ?? "").split(",").map((part) => part.trim()).find((part) => part.startsWith(KEY_PROTOCOL))?.slice(KEY_PROTOCOL.length)
      : /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  return timingSafeEqual(digest(offered ?? ""), digest(key));
}

// ---- Finding the running server

interface Running {
  pid: number;
  port: number;
}

export const noteRunning = (home: string, port: number) =>
  write(join(home, "running.json"), JSON.stringify({ pid: process.pid, port } satisfies Running));

export function noteStopped(home: string) {
  if (findRunning(home)?.pid === process.pid) rmSync(join(home, "running.json"), { force: true });
}

export function findRunning(home: string): Running | null {
  const text = read(join(home, "running.json"));
  if (!text) return null;
  try {
    const running = JSON.parse(text) as Running;
    process.kill(running.pid, 0); // only asks whether it's there
    return running;
  } catch {
    return null;
  }
}

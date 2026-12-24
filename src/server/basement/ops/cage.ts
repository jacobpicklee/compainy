// The cage (quarantine): where startup items and leftovers go instead of being deleted, so they
// can be put back. The owner's are in the data folder, root's in a folder only root can write to.
// Both keep the folders they came from, so that a person can put them back by hand. Nothing here
// ever empties it.
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Stowed } from "../../../shared/basement.ts";
import { exists, sha256, within, type Seen } from "./files.ts";
import { readSmall } from "./plist.ts";

export interface CageItem {
  from: string;
  /** Where it is in the cage. */
  at: string;
  dev: string;
  ino: string;
  type: Seen["type"];
  bytes: number;
  mtimeNs: string;
  uid: number;
  mode: number;
  sha256: string | null;
  team: string | null;
  launchd: { domain: string; label: string; wasLoaded: boolean } | null;
  restoredAt: number | null;
}

export interface Manifest {
  /** The folder's name too: when, and four letters so that two at once don't meet. */
  id: string;
  root: boolean;
  name: string;
  why: string;
  at: number;
  items: CageItem[];
}

/** An item that is still in the cage. */
export interface Held {
  manifest: Manifest;
  item: CageItem;
  index: number;
}

const ID = /^q_\d{8}T\d{6}Z_[0-9a-f]{8}$/;
export const isCageId = (id: string): boolean => ID.test(id);

export const cageItem = (seen: Seen, at: string, more: Partial<Pick<CageItem, "team" | "launchd">> = {}): CageItem => ({
  from: seen.path,
  at,
  dev: seen.dev,
  ino: seen.ino,
  type: seen.type,
  bytes: seen.bytes,
  mtimeNs: seen.mtimeNs,
  uid: seen.uid,
  mode: seen.mode,
  sha256: seen.type === "file" ? sha256(seen.path) : null,
  team: null,
  launchd: null,
  restoredAt: null,
  ...more,
});

export class Cage {
  private folder: string;

  constructor(
    private paths: {
      home: string;
      /** compAIny's data folder. Every manifest is in it, root's items' too. */
      data: string;
      library: string;
      /** Root's cage. Made through sudo, when the first thing goes into it. */
      root: string;
    },
  ) {
    this.folder = join(paths.data, "basement", "cage");
  }

  get rootFolder(): string {
    return this.paths.root;
  }

  newId(now: number): string {
    return `q_${new Date(now).toISOString().replace(/[-:]|\.\d+/g, "")}_${randomBytes(4).toString("hex")}`;
  }

  /** Where something goes, with the folders it came from. */
  placeFor(id: string, root: boolean, from: string): string {
    if (root) return join(this.paths.root, id, "Library", relative(this.paths.library, from));
    return join(this.folder, id, "home", relative(this.paths.home, from));
  }

  /** Written before anything is moved, so what a crash leaves in the cage is still known. */
  write(manifest: Manifest) {
    const folder = join(this.folder, manifest.id);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, "manifest.json");
    writeFileSync(`${path}.new`, JSON.stringify(manifest, null, 2), { mode: 0o600 });
    renameSync(`${path}.new`, path);
  }

  read(id: string): Manifest | null {
    if (!isCageId(id)) return null;
    try {
      const manifest = JSON.parse(readSmall(join(this.folder, id, "manifest.json"), 4 << 20).toString("utf8")) as Manifest;
      return manifest.id === id && Array.isArray(manifest.items) ? manifest : null;
    } catch {
      return null;
    }
  }

  /** Forgets one that nothing went into. Refuses while anything of it is in the cage. */
  forget(manifest: Manifest) {
    if (manifest.items.some((item) => exists(item.at))) throw new Error("There is still something in it.");
    rmSync(join(this.folder, manifest.id), { recursive: true, force: true });
  }

  /** Oldest first. */
  all(): Manifest[] {
    let names: string[] = [];
    try {
      names = readdirSync(this.folder).filter(isCageId).sort();
    } catch {
      // Nothing was ever put away.
    }
    return names.flatMap((id) => this.read(id) ?? []);
  }

  /** What is still in there. Asks the disk, so it is right after a crash too. */
  held(filter: { root: boolean; id?: string; label?: string }): Held[] {
    const manifests = filter.id === undefined ? this.all() : [this.read(filter.id) ?? []].flat();
    return manifests
      .filter((manifest) => manifest.root === filter.root)
      .flatMap((manifest) => manifest.items.map((item, index) => ({ manifest, item, index })))
      .filter(({ item }) => item.restoredAt === null && exists(item.at) && (filter.label === undefined || item.launchd?.label === filter.label));
  }

  restored(id: string, indexes: number[], now: number) {
    const manifest = this.read(id);
    if (!manifest) throw new Error("Its record in the cage is gone.");
    for (const index of indexes) manifest.items[index]!.restoredAt = now;
    this.write(manifest);
  }

  /** Whether the basement once put this file back, so it is one of its own to turn off again. */
  cameBack(path: string): boolean {
    return this.all().some((manifest) => manifest.items.some((item) => item.from === path && item.restoredAt !== null));
  }

  /** For the room, newest first. */
  stowed(): Stowed[] {
    return this.all()
      .flatMap((manifest) => {
        const held = this.held({ root: manifest.root, id: manifest.id });
        if (held.length === 0) return [];
        const from = held[0]!.item.from + (held.length > 1 ? ` and ${held.length - 1} more` : "");
        return [{ id: manifest.id, name: manifest.name, from, at: manifest.at, bytes: held.reduce((sum, { item }) => sum + item.bytes, 0), root: manifest.root }];
      })
      .reverse();
  }

  isIn(path: string): boolean {
    return within(path, this.paths.root) && path !== this.paths.root;
  }
}

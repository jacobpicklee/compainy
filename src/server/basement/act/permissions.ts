// What the basement can't do on this Mac, and why.
import { closeSync, openSync } from "node:fs";
import { join } from "node:path";
import type { Permission } from "../../../shared/basement.ts";
import { say, type Admin } from "../policy/index.ts";

/** Opening this file needs Full Disk Access. Nothing is read from it. */
function fullDiskAccess(home: string): boolean | null {
  try {
    closeSync(openSync(join(home, "Library/Application Support/com.apple.TCC/TCC.db"), "r"));
    return true;
  } catch (error) {
    return (error as { code?: string }).code === "ENOENT" ? null : false;
  }
}

const WHY_NOT = { unreadable: "SUDO_UNREADABLE", no_password: "SUDO_NO_PASSWORD", not_admin: "SUDO_NOT_ADMIN" } as const;

export function permissions({ home, helper, admin }: { home: string; helper: string | null | undefined; admin: Admin }): Permission[] {
  const disk = fullDiskAccess(home);
  return [
    { name: "Helper", granted: helper === undefined ? null : helper === null, note: helper ?? (helper === null ? "Quits and opens apps, and moves files to the Trash." : "It's being built, which takes a moment.") },
    {
      name: "Full Disk Access", granted: disk,
      note: disk === null ? "This macOS doesn't say. Folders that can't be measured say so themselves." : disk ? "Every folder that may be cleaned can be measured." : "Some folders can't be measured without it. Give it to the program that starts compAIny, in System Settings under Privacy & Security.",
    },
    {
      name: "Admin actions", granted: admin.can,
      note: admin.can
        ? "Each asks for your password, which is used once and forgotten."
        : admin.why === "locked" ? say("SUDO_LOCKED", { time: new Date(admin.until).toTimeString().slice(0, 5) }) : say(WHY_NOT[admin.why]),
    },
  ];
}

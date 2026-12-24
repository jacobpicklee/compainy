import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPlist } from "./plist.ts";

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>a &amp; b &lt;c&gt;</string>
  <key>ProgramArguments</key><array><string>/bin/x</string><string/></array>
  <key>RunAtLoad</key><true/><!-- a comment -->
  <key>Nested</key><dict><key>Umlaut</key><string>Größe</string></dict>
</dict></plist>`;

test("reads a property list written as text or in Apple's binary form", () => {
  const folder = mkdtempSync(join(tmpdir(), "plist-"));
  try {
    const path = join(folder, "a.plist");
    writeFileSync(path, XML);
    const wanted = { Label: "a & b <c>", ProgramArguments: ["/bin/x", ""], RunAtLoad: true, Nested: { Umlaut: "Größe" } };
    expect(readPlist(path)).toEqual(wanted);
    expect(Bun.spawnSync(["/usr/bin/plutil", "-convert", "binary1", path]).exitCode).toBe(0);
    expect(readPlist(path)).toEqual(wanted);
    writeFileSync(path, "bplist00 but not really");
    expect(readPlist(path)).toBeNull();
    expect(readPlist(join(folder, "missing"))).toBeNull();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

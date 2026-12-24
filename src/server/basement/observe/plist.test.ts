import { expect, test } from "bun:test";
import { join } from "node:path";
import { rmSync, writeFileSync } from "node:fs";
import { tempFolder } from "../../engine/testing.ts";
import { parsePlist } from "./plist.ts";

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>a &amp; b é</string>
  <key>Args</key><array><string>x</string><integer>300</integer><real>1.5</real></array>
  <key>On</key><true/><key>Off</key><false/><key>Empty</key><dict/>
</dict></plist>`;
const EXPECTED = { Label: "a & b é", Args: ["x", 300, 1.5], On: true, Off: false, Empty: {} };

test("property lists are read as text and as macOS's binary format", () => {
  expect(parsePlist(Buffer.from(XML))).toEqual(EXPECTED);
  const folder = tempFolder();
  const file = join(folder, "a.plist");
  writeFileSync(file, XML);
  const binary = Bun.spawnSync(["/usr/bin/plutil", "-convert", "binary1", "-o", "-", file]).stdout;
  rmSync(folder, { recursive: true });
  expect(binary.toString("latin1")).toStartWith("bplist00");
  expect(parsePlist(binary)).toEqual(EXPECTED);
});

test("anything else is nothing, and doesn't fail", () => {
  for (const text of ["", "hello", "bplist00", "bplist00".padEnd(60, "\xff"), "<plist><string>a</string></plist>", "<plist><dict><key>a"]) expect(parsePlist(Buffer.from(text, "latin1"))).toBeNull();
});

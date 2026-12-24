import { expect, test } from "bun:test";
import { isAdminCommand } from "./commands.ts";

const paths = { library: "/Library", cage: "/Library/Application Support/compAIny/cage" };
const caged = `${paths.cage}/q_20261224T120000Z_0123abcd/Library`;
const ok = (...command: string[]) => isAdminCommand(command, paths);

test("the commands of the actions may run as root", () => {
  expect(ok("/bin/launchctl", "bootout", "system/com.x.helper")).toBe(true);
  expect(ok("/bin/launchctl", "bootstrap", "system", "/Library/LaunchDaemons/com.x.helper.plist")).toBe(true);
  expect(ok("/bin/mkdir", "-p", `${caged}/LaunchDaemons`)).toBe(true);
  expect(ok("/bin/mv", "-n", "/Library/LaunchDaemons/a.plist", `${caged}/LaunchDaemons/a.plist`)).toBe(true);
  expect(ok("/bin/mv", "-n", `${caged}/LaunchDaemons/a.plist`, "/Library/LaunchDaemons/a.plist")).toBe(true);
  expect(ok("/bin/kill", "-s", "KILL", "123")).toBe(true);
  expect(ok("/usr/bin/sfltool", "dumpbtm")).toBe(true);
  expect(ok("/usr/bin/killall", "-HUP", "mDNSResponder")).toBe(true);
});

test("nothing else may", () => {
  for (const command of [
    [],
    ["/bin/sh", "-c", "true"],
    ["launchctl", "bootout", "system/com.x.helper"],
    ["/bin/launchctl", "bootout", "system/com.apple.WindowServer"],
    ["/bin/launchctl", "bootout", "system"],
    ["/bin/launchctl", "bootstrap", "system", "/tmp/evil.plist"],
    ["/bin/launchctl", "bootstrap", "system", "/Library/LaunchDaemons/../../tmp/evil.plist"],
    ["/bin/mkdir", "-p", "/etc/x"],
    ["/bin/mkdir", "-p", `${caged}/../../../../x`],
    ["/bin/mv", "-f", "/Library/LaunchDaemons/a", `${caged}/a`],
    ["/bin/mv", "-n", "/Library/LaunchDaemons/a", "/Library/LaunchDaemons/b"],
    ["/bin/mv", "-n", "/Library/LaunchDaemons", `${caged}/a`],
    ["/bin/mv", "-n", "/etc/sudoers", `${caged}/a`],
    ["/bin/mv", "-n", `${caged}/a`, "/etc/sudoers"],
    ["/bin/mv", "-n", "/Library/Application Support/compAIny", `${caged}/a`],
    ["/bin/mv", "-n", "/Library/Application Support/maccommander/x", `${caged}/a`],
    ["/bin/kill", "-s", "KILL", "1"],
    ["/bin/kill", "-s", "KILL", "-1"],
    ["/bin/kill", "-s", "KILL", "123", "124"],
    ["/usr/bin/tmutil", "deletelocalsnapshots", "/"],
    ["/usr/bin/killall", "-HUP", "WindowServer"],
    ["/usr/bin/sfltool", "resetbtm"],
    ["/bin/launchctl", "bootout", "system/com.x.helper\0"],
  ]) {
    expect({ command, ok: isAdminCommand(command, paths) }).toEqual({ command, ok: false });
  }
});

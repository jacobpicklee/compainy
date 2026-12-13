import { expect, test } from "bun:test";
import { closedPorts, heldBy, listening, parentsOf, rulesFor, type Socket } from "./localhost.ts";

const tcp = (port: number, address = "127.0.0.1", id = `${address}:${port}`): Socket & { id: string } => ({ protocol: "tcp", address, port, id });
const closed = (changes: Partial<Parameters<typeof closedPorts>[0]>) =>
  [...closedPorts({ all: [], own: [], proxy: [], server: [], localPorts: [], ...changes })];

test("reads netstat", () => {
  const text = `Active Internet connections (including servers)
Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)
tcp4       0      0  192.168.1.5.60000      1.1.1.1.443            ESTABLISHED
tcp6       0      0  fd7a:115c:a1e0::.8100  *.*                    LISTEN
tcp46      0      0  *.3000                 *.*                    LISTEN
udp4       0      0  *.5353                 *.*
udp4       0      0  *.*                    *.*
`;
  expect(listening(text)).toEqual([
    { protocol: "tcp", address: "fd7a:115c:a1e0::", port: 8100 },
    { protocol: "tcp", address: "*", port: 3000 },
    { protocol: "udp", address: "*", port: 5353 },
  ]);
  expect(() => listening("tcp4 0 0 127.0.0.1:80 *.* LISTEN")).toThrow();
});

test("reads lsof", () => {
  const held = heldBy("p10\nf3\nd0xa\nPTCP\nn127.0.0.1:80\nf4\nd0xb\nPUDP\nn[::1]:53\nf5\nd0xc\nPTCP\nn127.0.0.1:9->127.0.0.1:8\np11\nf3\nd0xa\nPTCP\nn127.0.0.1:80\n");
  expect(held.get(10)).toEqual([{ id: "0xa", protocol: "tcp", address: "127.0.0.1", port: 80 }, { id: "0xb", protocol: "udp", address: "::1", port: 53 }]);
  expect(held.get(11)).toHaveLength(1);
});

test("a port is open only when the turn owns every server on it", () => {
  expect(closed({ all: [tcp(1), tcp(2)], own: [tcp(2)] })).toEqual(["tcp 1"]);
  // Another address, and a second socket on the very same one.
  expect(closed({ all: [tcp(1), tcp(1, "::1")], own: [tcp(1, "::1")] })).toEqual(["tcp 1"]);
  expect(closed({ all: [tcp(1), tcp(1)], own: [tcp(1)] })).toEqual(["tcp 1"]);
  // One socket held by two processes of the turn is still one.
  expect(closed({ all: [tcp(1), tcp(1)], own: [tcp(1), tcp(1)] })).toEqual(["tcp 1"]);
  expect(closed({ all: [tcp(1), { ...tcp(1), protocol: "udp" }], own: [tcp(1)] })).toEqual(["udp 1"]);
});

test("the proxy and the owner's ports are open, compAIny's never", () => {
  expect(closed({ all: [tcp(1), tcp(2), tcp(3)], proxy: [tcp(1)], localPorts: [2] })).toEqual(["tcp 3"]);
  expect(closed({ all: [tcp(1)], server: [tcp(1)], localPorts: [1], own: [tcp(1)] })).toEqual(["tcp 1"]);
});

test("the rules close ports after opening localhost", () => {
  const rules = rulesFor(["tcp 5432"], ["tcp 80"], "/g").split("\n");
  expect(rules.indexOf('(deny network-outbound (remote tcp "localhost:5432"))')).toBeGreaterThan(rules.indexOf('(allow network-outbound (remote ip "localhost:*"))'));
  expect(rules).toContain('(deny network-bind network-inbound (local tcp "*:80"))');
});

test("finds Claude Code between a command and the server", () => {
  const list = "  30 20\n 20 10\n 10 1\n 40 1\n";
  expect(parentsOf(list, 30, 10)).toEqual([20]);
  expect(() => parentsOf(list, 40, 10)).toThrow("not started by compAIny");
});

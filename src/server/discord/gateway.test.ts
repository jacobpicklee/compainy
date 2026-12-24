import { afterEach, expect, test } from "bun:test";
import { connect } from "./gateway.ts";
import { until } from "../engine/testing.ts";

let end = () => {};
afterEach(() => end());

test("comes back after every kind of interruption", async () => {
  const heard: { op: number; d: unknown }[] = [];
  const sockets: Bun.ServerWebSocket<unknown>[] = [];
  let answers = true;
  const serve = (port = 0) =>
    Bun.serve({
      port, hostname: "127.0.0.1",
      fetch: (request, server) => (server.upgrade(request) ? undefined : new Response("no", { status: 400 })),
      websocket: {
        open(socket) {
          sockets.push(socket);
          socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 40 } }));
        },
        message(socket, data) {
          const payload = JSON.parse(String(data));
          heard.push(payload);
          if (payload.op === 2) socket.send(JSON.stringify({ op: 0, t: "READY", s: 1, d: {} }));
          if (payload.op === 1 && answers) socket.send(JSON.stringify({ op: 11 }));
        },
      },
    });
  let server = serve();
  const { port } = server;
  let [ready, lost] = [0, 0];
  const events: unknown[] = [];
  const stop = connect({ token: "secret", url: `ws://127.0.0.1:${port}`, firstWaitMs: 5, onReady: () => ready++, onLost: () => lost++, onEvent: (type, data) => {
    events.push([type, data]);
    if (type === "BREAK") throw new Error("a listener that breaks");
  } });
  end = () => {
    stop();
    server.stop(true);
  };
  const connected = async (times: number) => until(`connected ${times} times, not ${ready}`, () => ready === times);

  await connected(1);
  expect(heard[0]).toMatchObject({ op: 2, d: { token: "secret" } });
  sockets.at(-1)!.send(JSON.stringify({ op: 0, t: "BREAK", s: 2, d: 1 }));
  sockets.at(-1)!.send("not json");
  sockets.at(-1)!.send(JSON.stringify({ op: 0, t: "MORE", s: 3, d: 2 }));
  await until("events came", () => events.length === 2);
  await until("a heartbeat says how far it got", () => heard.some(({ op, d }) => op === 1 && d === 3));

  sockets.at(-1)!.close(1001);
  await connected(2);
  expect(lost).toBe(1);
  sockets.at(-1)!.send(JSON.stringify({ op: 7, d: null }));
  await connected(3);
  answers = false; // a line that looks open and isn't
  await until("it noticed", () => ready > 3);
  answers = true;
  await server.stop(true);
  await Bun.sleep(60);
  const before = ready;
  server = serve(port);
  await connected(before + 1);
});

test("gives up when trying again is no use", async () => {
  let opened = 0;
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch: (request, server) => (server.upgrade(request) ? undefined : new Response("no", { status: 400 })),
    websocket: { open: (socket) => (opened++, socket.close(4004)), message() {} },
  });
  const stop = connect({ token: "wrong", url: `ws://127.0.0.1:${server.port}`, firstWaitMs: 5, onReady() {}, onEvent() {} });
  end = () => {
    stop();
    server.stop(true);
  };
  await until("it was refused", () => opened === 1);
  await Bun.sleep(60);
  expect(opened).toBe(1);
});

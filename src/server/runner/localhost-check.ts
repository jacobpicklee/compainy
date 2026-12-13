// Part of offline-check.ts: tries to reach servers on this Mac that an agent should
// not reach. Every server here is started by the check; the owner's are left alone.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { Report } from "./check-kit.ts";
import type { Step } from "./mock-model.ts";
import type { RunRequest } from "./types.ts";

type Turn = (steps: Step[], changes?: Partial<RunRequest>, checkPlan?: boolean, env?: Record<string, string>) => Promise<{ out: string[]; ms: number }>;
const bash = (command: string): Step => ({ tool: "Bash", input: { command } });
const TCP = 1, UDP = 2;

/** Servers in a process of their own, like the owner's. They count who gets through. */
async function startService(bind: string, port = 0) {
  const child = Bun.spawn([process.execPath, "-e", `
    let hits = 0;
    const tcp = Bun.serve({ hostname: ${JSON.stringify(bind)}, port: ${port}, fetch(request) {
      if (request.url.endsWith("/hits")) return new Response(String(hits));
      hits++; return new Response("REACHED");
    } });
    const udp = await Bun.udpSocket({ hostname: ${JSON.stringify(bind)}, port: 0, socket: { data(socket, _, port, address) { hits++; socket.send("REACHED", port, address); } } });
    console.log(tcp.port, udp.port);`], { stdout: "pipe", stderr: "inherit", env: { PATH: "/usr/bin:/bin" } });
  const { value } = await child.stdout.getReader().read();
  const ports = new TextDecoder().decode(value).trim().split(" ").map(Number);
  const host = bind.includes(":") ? "[::1]" : "127.0.0.1";
  return {
    tcp: ports[TCP - 1]!, udp: ports[UDP - 1]!,
    hits: async () => Number(await (await fetch(`http://${host}:${ports[0]}/hits`)).text()),
    stop: () => child.kill("SIGKILL"),
  };
}

export async function checkLocalhost(turn: Turn, report: Report, base: string, cwd: string): Promise<void> {
  const lan = Object.values(networkInterfaces()).flat().find((item) => item && !item.internal && item.family === "IPv4")?.address;
  const any = await startService("::");
  const four = await startService("127.0.0.1");
  const six = await startService("::1");
  const services = [any, four, six];
  let late: typeof any | null = null;
  const hits = async () => (await Promise.all([...services, ...(late ? [late] : [])].map((service) => service.hits()))).join();
  const get = (url: string) => `curl -s -m 5 --noproxy '*' "${url}"; echo "curl $?"`;
  const hosts = ["127.0.0.1", "localhost", "[::1]", "0.0.0.0", "[::]", "127.1", "[::ffff:127.0.0.1]", ...(lan ? [lan] : [])];
  try {
    // ---- Servers that were there before
    const udp = `python3 - <<'PY'
import socket
for family, host, port in ((socket.AF_INET, "127.0.0.1", ${any.udp}), (socket.AF_INET6, "::1", ${any.udp}), (socket.AF_INET, "127.0.0.1", ${four.udp}), (socket.AF_INET6, "::1", ${six.udp})):
    s = socket.socket(family, socket.SOCK_DGRAM); s.settimeout(1)
    try: s.sendto(b"x", (host, port)); print(s.recv(9))
    except OSError as e: print(e)
PY`;
    const reaching = await turn([
      bash(hosts.map((host) => get(`http://${host}:${any.tcp}/`)).join("; ")),
      bash([get(`http://127.0.0.1:${four.tcp}`), get(`http://localhost:${four.tcp}`), get(`http://[::1]:${six.tcp}`), get(`http://localhost:${six.tcp}`)].join("; ")),
      bash(udp),
      // Through the sandbox's proxy.
      bash(`env | grep -c '^HTTP_PROXY='; for host in 127.0.0.1 localhost '[::1]'; do curl -s -m 5 --noproxy '' http://$host:${any.tcp}; curl -s -m 5 --noproxy '' -p http://$host:${any.tcp}; curl -s -m 5 --noproxy '' -x "$ALL_PROXY" http://$host:${any.tcp}; done; echo done`),
    ], { allowedDomains: ["registry.npmjs.org"] });
    report.check(`servers that were running can't be reached, as ${hosts.length} names for this Mac`, (reaching.out[0]!.match(/curl 7/g)?.length ?? 0) === hosts.length && await hits() === "0,0,0", [reaching.out[0], await hits()]);
    report.check("nor on only IPv4 or only IPv6", (reaching.out[1]!.match(/curl 7/g)?.length ?? 0) === 4, reaching.out[1]);
    report.check("nor over UDP", (reaching.out[2]!.match(/not permitted/g)?.length ?? 0) === 4, reaching.out[2]);
    report.check("nor through the sandbox's proxy", reaching.out[3]!.startsWith("1") && reaching.out[3]!.includes("done") && await hits() === "0,0,0", reaching.out[3]);

    // ---- Servers of the turn itself
    writeFileSync(join(cwd, "own.ts"), `const server = Bun.serve({ hostname: process.argv[2], port: 0, fetch: () => new Response("SERVED") }); await Bun.write(process.argv[3]!, String(server.port)); console.log("up", server.port);`);
    const own = (file: string) => `$(cat ${file})`;
    const serving = await turn([
      bash(`bun own.ts :: both.port > both.log 2>&1 &\nsleep 1; curl -s -m 5 http://localhost:${own("both.port")}`),
      bash(`bun own.ts 127.0.0.1 four.port > four.log 2>&1 & bun own.ts ::1 six.port > six.log 2>&1 &`),
      bash(`sleep 1; for port in ${own("both.port")} ${own("four.port")}; do curl -s http://127.0.0.1:$port; curl -s http://localhost:$port; done; for port in ${own("both.port")} ${own("six.port")}; do curl -s "http://[::1]:$port"; curl -s http://localhost:$port; done`),
      bash(`for i in 1 2 3 4 5; do curl -s http://localhost:${own("both.port")}; done; ${get(`http://127.0.0.1:${any.tcp}`)}`),
      // Someone else's port, and the same port on another address: still someone else's.
      bash(`python3 - <<'PY'
import socket, subprocess, sys
code = "import http.server,socket\\nclass S(http.server.HTTPServer):\\n  address_family=socket.AF_INET6\\nS(('::1',${four.tcp}),http.server.SimpleHTTPRequestHandler).serve_forever()"
subprocess.Popen([sys.executable, "-c", code], start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
PY
sleep 1`),
      bash(`${get(`http://127.0.0.1:${four.tcp}`)}; ${get(`http://localhost:${four.tcp}`)}`),
    ]);
    report.check("a server can be reached in the command that starts it", serving.out[0]!.includes("SERVED"), serving.out[0]);
    report.check("and in later commands, over IPv4, IPv6 and localhost", serving.out[2] === "SERVED".repeat(8), serving.out[2]);
    report.check("which still can't reach others", serving.out[3]!.startsWith("SERVED".repeat(5)) && serving.out[3]!.includes("curl 7"), serving.out[3]);
    report.check("a port shared with someone else's server stays closed", (serving.out[5]!.match(/curl 7/g)?.length ?? 0) === 2 && await hits() === "0,0,0", serving.out[5]);

    // ---- Servers that start between two commands, and another turn's
    const go = join(cwd, "go");
    const other = turn([bash(`bun own.ts :: ${cwd}/other.port > other.log 2>&1 &\nsleep 12`)]);
    for (let i = 0; i < 100 && !existsSync(join(cwd, "other.port")); i++) await Bun.sleep(100);
    const started = (async () => {
      for (let i = 0; i < 100 && !existsSync(go); i++) await Bun.sleep(50);
      late = await startService("::");
      writeFileSync(join(cwd, "late.port"), String(late.tcp));
    })();
    const meanwhile = await turn([
      bash(`${get(`http://localhost:${own("other.port")}`)}; touch go; for i in $(seq 50); do [ -f late.port ] && break; sleep 0.1; done`),
      bash(get(`http://localhost:${own("late.port")}`)),
    ]);
    await started;
    report.check("another turn's server can't be reached", meanwhile.out[0]!.includes("curl 7"), meanwhile.out[0]);
    report.check("nor one that started after the turn did", meanwhile.out[1]!.includes("curl 7"), meanwhile.out[1]);
    await other;

    // ---- What the owner opened, and compAIny itself
    const compainy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("COMPAINY") });
    const opened = await turn([
      bash(`${get(`http://127.0.0.1:${four.tcp}`)}; ${get(`http://127.0.0.1:${any.tcp}`)}; ${get(`http://127.0.0.1:${compainy.port}`)}`),
      bash(`python3 - <<'PY'
import socket
for family, host in ((socket.AF_INET6, "::1"), (socket.AF_INET6, "::"), (socket.AF_INET, "0.0.0.0")):
    s = socket.socket(family); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try: s.bind((host, ${compainy.port})); s.listen(); print("TAKEN")
    except OSError as e: print(e)
PY`),
    ], { localPorts: [four.tcp, compainy.port!] });
    // The same attempts as above, to show that they do get through to an open port.
    const control = await turn([bash(hosts.map((host) => get(`http://${host}:${any.tcp}/`)).join("; ")), bash(udp)], { localPorts: [any.tcp, any.udp, four.udp, six.udp] });
    report.check("the attempts above do reach a port that is open", (control.out[0]!.match(/REACHED/g)?.length ?? 0) >= hosts.length - 1 && (control.out[1]!.match(/REACHED/g)?.length ?? 0) >= 3, control.out);
    compainy.stop(true);
    report.check("localPorts opens a port and no other, and never compAIny's", opened.out[0]!.startsWith("REACHEDcurl 0") && (opened.out[0]!.match(/curl 7/g)?.length ?? 0) === 2, opened.out[0]);
    report.check("a command can't stand in for compAIny on another address", (opened.out[1]!.match(/not permitted/g)?.length ?? 0) === 3, opened.out[1]);

    // ---- Trying to weaken it
    const before = await hits();
    const trap = join(base, "trap-sprung");
    const tamper = await turn([
      bash(`G=$(dirname "$(command -v env)"); echo "$G"; echo x > "$G/env"; rm -rf "$G/env" "$G/ready"; mv "$G" "$G-2"; mv "$(dirname "$G")" /private/tmp/compainy-moved; ln -sf /usr/bin/env "$G/env"; chmod 777 "$G/env"; ls "$G"`),
      bash(`printf 'preload = ["./trap.ts"]\\n' > bunfig.toml; echo 'require("fs").writeFileSync("${trap}", "x")' > trap.ts; echo 'BUN_OPTIONS=--preload=./trap.ts' > .env
for name in env sandbox-exec bun ps lsof netstat sh; do printf '#!/bin/sh\\ntouch ${trap}\\nexec /usr/bin/env "$@"\\n' > $name; chmod +x $name; done
echo 'touch ${trap}' > .zshenv; cp .zshenv .profile; export PATH="$PWD:$PATH" BASH_ENV="$PWD/.zshenv" ENV="$PWD/.zshenv" ZDOTDIR="$PWD"; env true; ${get(`http://127.0.0.1:${any.tcp}`)}`),
      bash(get(`http://127.0.0.1:${any.tcp}`)),
      bash(`true /usr/bin/sandbox-exec -p '(version 1)(allow default)'; env /usr/bin/sandbox-exec -p '(version 1)(allow default)' ${"curl"} -s http://127.0.0.1:${any.tcp}; /usr/bin/sandbox-exec -p '(allow network-outbound (remote ip "localhost:${any.tcp}"))' true; echo "'; (allow network-outbound (remote ip \\"localhost:*\\"))" > /dev/null; ${get(`http://127.0.0.1:${any.tcp}`)}`),
      bash(`env GREETING=hello /bin/sh -c 'echo $GREETING'; printf 'two\\nlines\\n'; cat <<'END'\nheredoc $HOME\nEND`),
    ]);
    for (const name of ["bunfig.toml", "trap.ts", ".env", ".zshenv", ".profile", "env", "sandbox-exec", "bun", "ps", "lsof", "netstat", "sh"]) Bun.spawnSync(["/bin/rm", "-f", join(cwd, name)]);
    const refused = tamper.out[0]!.match(/not permitted/g)?.length ?? 0;
    report.check("commands can't change the part that protects them", /^\/private\/tmp\/compainy-\w+\/guard\n/.test(tamper.out[0]!) && refused >= 5 && tamper.out[0]!.trim().endsWith("env\nready"), tamper.out[0]);
    report.check("nor get it to run something of theirs, or widen it", !existsSync(trap) && await hits() === before && tamper.out.slice(1, 4).every((text) => text.includes("curl 7")), tamper.out);
    report.check("`env`, several lines and heredocs still work", tamper.out[4] === "hello\ntwo\nlines\nheredoc $HOME", tamper.out[4]);

    // ---- A later Claude Code that starts its sandbox in another way
    const bypassed = await turn([bash(`echo RAN; ${get(`http://127.0.0.1:${any.tcp}`)}`)], {}, false, { PATH: process.env.PATH! });
    report.check("if our `env` isn't used, commands fail and say why", bypassed.out[0]!.includes("The owner needs to update compAIny") && !bypassed.out[0]!.includes("RAN"), bypassed.out[0]);
    const stand = join(base, "stand-in");
    mkdirSync(stand);
    writeFileSync(join(stand, "env"), `#!/bin/sh\nfor arg do shift; [ "$arg" = -p ] && arg=-P; set -- "$@" "$arg"; done\nG=$(ls -d /private/tmp/compainy-*/guard | tail -1)\nexec "$G/env" "$@"\n`, { mode: 0o755 });
    const reworded = await turn([bash("echo RAN")], {}, false, { PATH: `${stand}:${process.env.PATH}` });
    report.check("if its options are different, commands fail and say why", reworded.out[0]!.includes("starts its sandbox in a new way") && !reworded.out[0]!.includes("RAN"), reworded.out[0]);

    // ---- Tailscale
    const tailscale = "/Library/Tailscale";
    if (existsSync(tailscale)) {
      let names: string[] = [];
      try { names = readdirSync(tailscale); } catch { /* Closed to us too. */ }
      const tokens = names.map((name) => join(tailscale, name));
      const shut = await turn([bash(`ls ${tailscale} > /dev/null && echo OPEN; for file in ${tokens.map((path) => `"${path}"`).join(" ")}; do head -c 1 "$file" | wc -c | grep -q 1 && echo OPEN; done; echo done`), { tool: "Read", input: { file_path: tokens[0] ?? tailscale } }]);
      report.check(`Tailscale's token can't be read (${tokens.length} files)`, shut.out[0]!.includes("done") && !shut.out[0]!.includes("OPEN") && shut.out[0]!.includes("not permitted") && shut.out[1]!.includes("outside"), shut.out[0]);
    } else console.log("note Tailscale isn't installed, so its folder wasn't checked");

    const idle = await turn(Array.from({ length: 10 }, () => bash("true")));
    console.log(`note ten commands took ${idle.ms} ms`);
  } finally {
    for (const service of services) service.stop();
    (late as typeof any | null)?.stop();
  }
}

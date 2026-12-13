import page from "./index.html";
Bun.serve({ port: 4657, hostname: "127.0.0.1", development: true, routes: { "/*": page } });

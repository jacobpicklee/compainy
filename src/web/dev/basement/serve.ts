// The basement mockup, to work on: bun src/web/dev/basement/serve.ts, then http://127.0.0.1:4658
import page from "./index.html";
Bun.serve({ port: Number(process.env.PORT ?? 4658), hostname: "127.0.0.1", development: true, routes: { "/*": page } });

// Packs the try-out into one HTML file: bun pack.ts <out>
import { join } from "node:path";
const here = import.meta.dir;
const built = await Bun.build({ entrypoints: [join(here, "proto.tsx")], minify: true, target: "browser", define: { "process.env.NODE_ENV": '"production"' } });
if (!built.success) throw new AggregateError(built.logs);
const js = (await built.outputs[0]!.text()).replaceAll("</script", "<\\/script").replaceAll("<!--", "<\\!--");
const font = Buffer.from(await Bun.file(join(here, "../../fonts/nook.woff2")).arrayBuffer()).toString("base64");
const css = (await Bun.file(join(here, "../../office/office.css")).text()) + (await Bun.file(join(here, "proto.css")).text()).replace("../../fonts/nook.woff2", `data:font/woff2;base64,${font}`);
const licence = await Bun.file(join(here, "../../office/art/LICENSE")).text();
await Bun.write(process.argv[2]!, `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>The compAIny building</title>
<meta name="claude:search" content="Clickable prototype of a pixel-art office building. Each floor is a made-up company; pick one to step into its office, where pixel people work at desks. Click the task board, people, papers, computer, elevator, light switch, cat or dog. Sample data only.">
<!-- Pixel art from pixtuoid, https://github.com/pixtuoid/pixtuoid
${licence}-->
<style>${css}</style></head><body><div id="root"></div><script type="module">${js}</script></body></html>
`);

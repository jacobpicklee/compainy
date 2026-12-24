// Packs the basement mockup into one HTML file: bun src/web/dev/basement/pack.ts <out>
import { join } from "node:path";
const here = import.meta.dir;
const built = await Bun.build({ entrypoints: [join(here, "app.tsx")], minify: true, target: "browser", define: { "process.env.NODE_ENV": '"production"' } });
if (!built.success) throw new AggregateError(built.logs);
const js = (await built.outputs[0]!.text()).replaceAll("</script", "<\\/script").replaceAll("<!--", "<\\!--");
const font = Buffer.from(await Bun.file(join(here, "../../fonts/nook.woff2")).arrayBuffer()).toString("base64");
const read = (path: string) => Bun.file(join(here, path)).text();
const css = [await read("../../style.css"), await read("../../office/office.css"), await read("../../near/near.css"), await read("basement.css"), await read("panels.css")]
  .join("\n").replace(/url\(["']?\.\/fonts\/nook\.woff2["']?\)/, `url(data:font/woff2;base64,${font})`);
const licence = await read("../../office/art/LICENSE");
await Bun.write(process.argv[2]!, `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>compAIny: the basement</title>
<meta name="claude:search" content="Clickable mockup of a tech support basement under the compAIny pixel-art building: a server room where everything that watches and fixes the Mac is something to click. Pretend data only.">
<!-- Pixel art in part from pixtuoid, https://github.com/pixtuoid/pixtuoid
${licence}-->
<style>${css}</style></head><body><div id="root"></div><script type="module">${js}</script></body></html>
`);

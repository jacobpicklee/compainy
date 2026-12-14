import { deflateSync } from "node:zlib";

/** A picture as a PNG, with every pixel `scale` times as large. `pixels` has red, green, blue and opacity for each. */
export function png({ width, height, pixels }: { width: number; height: number; pixels: Uint8Array }, scale: number): Buffer {
  const [w, h] = [width * scale, height * scale];
  const rows = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const from = (Math.floor(y / scale) * width + Math.floor(x / scale)) * 4;
      rows.set(pixels.subarray(from, from + 4), y * (1 + w * 4) + 1 + x * 4);
    }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const around = Buffer.alloc(8);
    around.writeUInt32BE(data.length, 0);
    around.writeUInt32BE(Bun.hash.crc32(body), 4);
    return Buffer.concat([around.subarray(0, 4), body, around.subarray(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header.set([8, 6], 8); // 8 bits for each of red, green, blue and opacity
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

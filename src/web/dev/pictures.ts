// What the pretend team shows: a few simple screens, drawn when somebody asks for them.
import { deflateSync } from "node:zlib";
import type { Picture } from "../../shared/types.ts";

const PHONE = { width: 390, height: 844 }, DESKTOP = { width: 1440, height: 900 };
export const MOCKUP = "Here's how the new page could look, on a phone and on a computer.\n\n- The photo comes first, then when it needs water.\n- The **button** is always within reach.\n\nIs this what you had in mind?";
export const AGREED: Picture[] = [{ id: "draft-phone", caption: "The page on a phone", ...PHONE }, { id: "draft-desktop", caption: "The page on a computer", ...DESKTOP }];
/** The last one can't be loaded. */
export const FINISHED: Picture[] = [
  { id: "done-phone", caption: "On a phone, in the evening", ...PHONE }, { id: "done-desktop", caption: "On a computer", ...DESKTOP }, { id: "lost", caption: "A warning about a missing photo", width: 600, height: 200 },
];

/** A header, a photo, lines of text and a button, as a PNG. */
export function draw(id: string): Buffer<ArrayBuffer> | null {
  const picture = [...AGREED, ...FINISHED].find((picture) => picture.id === id);
  if (!picture || id === "lost") return null;
  const { width: w, height: h } = picture;
  const dark = id.startsWith("done");
  const rows = Buffer.alloc(h * (1 + w * 3));
  const fill = (x: number, y: number, wide: number, high: number, colour: number) => {
    for (let j = y; j < y + high; j++) for (let i = x; i < x + wide; i++) rows.writeUIntBE(colour, j * (1 + w * 3) + 1 + i * 3, 3);
  };
  const [paper, ink, leaf] = dark ? [0x1d2a24, 0xdfeee4, 0x4d9a63] : [0xf7f4ea, 0x2c3a31, 0x3f8350];
  fill(0, 0, w, h, paper);
  fill(0, 0, w, 64, leaf);
  fill(24, 24, 120, 16, paper);
  const photo = w > h ? { x: 24, y: 88, w: 620, h: 620 } : { x: 24, y: 88, w: w - 48, h: 320 };
  fill(photo.x, photo.y, photo.w, photo.h, dark ? 0x31473b : 0xcfe0c8);
  for (let i = 0; i < 9; i++) fill(photo.x + photo.w / 2 - 10 - i * 12, photo.y + 60 + i * 20, 20 + i * 24, 14, leaf);
  const text = w > h ? { x: 690, y: 100 } : { x: 24, y: 440 };
  // Thin lines, to see how sharp it is.
  for (let i = 0; i < 12; i++) for (let x = 0; x < 340 - ((i * 67) % 120); x += 6) fill(text.x + x, text.y + i * 22, 3 + ((x + i) % 3), i ? 8 : 14, ink);
  fill(text.x, text.y + 290, 220, 52, leaf);

  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(Bun.hash.crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header.set([8, 2], 8); // 8 bits for each of red, green and blue
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

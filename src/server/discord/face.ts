// A picture of somebody from the team, for their messages on Discord. The office's art is
// drawn on canvases, which only browsers have, so this brings the few parts of one it uses.
import { deflateSync } from "node:zlib";
import type { Agent, Company } from "../../shared/types.ts";
import { drawOn, person, PORTRAIT } from "../../web/office/art/art.ts";
import { dressed } from "../../web/office/christmas.ts";
import { lookOf, styleOf } from "../../web/office/looks.ts";

class Raster {
  private size = [0, 0] as [number, number];
  pixels = new Uint8Array(0);
  fillStyle = "#000000";

  get width() {
    return this.size[0];
  }
  set width(w: number) {
    this.resize(w, this.size[1]);
  }
  get height() {
    return this.size[1];
  }
  set height(h: number) {
    this.resize(this.size[0], h);
  }
  private resize(w: number, h: number) {
    this.size = [w, h];
    this.pixels = new Uint8Array(w * h * 4);
  }
  getContext() {
    return this;
  }

  private put(x: number, y: number, colour: ArrayLike<number>) {
    if (x >= 0 && y >= 0 && x < this.width && y < this.height) this.pixels.set(colour, (y * this.width + x) * 4);
  }
  private each(x: number, y: number, w: number, h: number, colour: ArrayLike<number>) {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.put(i, j, colour);
  }
  fillRect(x: number, y: number, w: number, h: number) {
    const value = parseInt(this.fillStyle.slice(1, 7), 16);
    this.each(x, y, w, h, [value >> 16, (value >> 8) & 255, value & 255, 255]);
  }
  clearRect(x: number, y: number, w: number, h: number) {
    this.each(x, y, w, h, [0, 0, 0, 0]);
  }
  /** Pixels are there or not, so nothing has to be mixed. */
  drawImage(from: Raster, x: number, y: number) {
    for (let j = 0; j < from.height; j++)
      for (let i = 0; i < from.width; i++) {
        const at = (j * from.width + i) * 4;
        if (from.pixels[at + 3]) this.put(x + i, y + j, from.pixels.subarray(at, at + 4));
      }
  }
  getImageData() {
    return { data: this.pixels.slice() };
  }
}

function png({ width, height, pixels }: Raster, scale: number): Buffer {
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

/** Wide enough that Discord's round frame doesn't cut off a hat. */
const SIDE = 34;

/** Head and shoulders in front of the office's wall, as a PNG. */
export function faceOf(agent: Agent, company: Company, christmas: boolean): Buffer {
  drawOn(() => new Raster() as unknown as HTMLCanvasElement);
  const look = christmas ? dressed(lookOf(agent), agent.role) : lookOf(agent);
  const figure = person(look, "standing").picture as unknown as Raster;
  const picture = new Raster();
  picture.width = picture.height = SIDE;
  picture.fillStyle = styleOf(company.theme ?? null).wallColour;
  picture.fillRect(0, 0, SIDE, SIDE);
  picture.drawImage(figure, Math.round(SIDE / 2 - figure.width / 2), 3 - PORTRAIT.y);
  return png(picture, 8);
}

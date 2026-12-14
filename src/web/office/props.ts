// What a theme brings into the room, ready to place. Knows nothing about the browser.
import type { OfficeProp, OfficeTheme } from "../../shared/theme.ts";

/** A drawing in rows of characters, without empty rows or columns around it. */
export interface Drawing {
  w: number;
  h: number;
  palette: Record<string, string>;
  frames: string[][];
  /** Where it touches the ground. */
  foot: { x: number; w: number };
}

const LINE = "#16121a";
/** Not a key a theme can have. */
const LINE_KEY = "\u0001";

const isDark = (hex: string) => {
  const value = parseInt(hex.slice(1), 16);
  return (value >> 16) * 0.3 + ((value >> 8) & 255) * 0.59 + (value & 255) * 0.11 < 70;
};

const cuts = new WeakMap<Pick<OfficeProp, "palette" | "frames">, Drawing>();

/** Cuts a drawing to size, and gives it the dark line that everything in the office has if it lacks one. */
export function cut(prop: Pick<OfficeProp, "palette" | "frames">): Drawing {
  let drawing = cuts.get(prop);
  if (drawing) return drawing;
  const { palette, frames } = prop;
  const filled = (frame: string[], x: number, y: number) => (palette[frame[y]?.[x] ?? "."] && frame[y]![x] !== "." ? frame[y]![x]! : null);
  let [left, top, right, bottom] = [Infinity, Infinity, -1, -1];
  let [edge, dark] = [0, 0];
  for (const frame of frames)
    frame.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        const key = filled(frame, x, y);
        if (!key) continue;
        [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
        if (filled(frame, x - 1, y) && filled(frame, x + 1, y) && filled(frame, x, y - 1) && filled(frame, x, y + 1)) continue;
        edge++;
        if (isDark(palette[key]!)) dark++;
      }
    });
  if (right < 0) drawing = { w: 0, h: 0, palette, frames: [], foot: { x: 0, w: 0 } };
  else {
    const lined = dark > edge * 0.45;
    const around = lined ? 0 : 1;
    const [w, h] = [right - left + 1 + around * 2, bottom - top + 1 + around * 2];
    const low = frames[0]!.slice(bottom - 2, bottom + 1).flatMap((row) => [...row].flatMap((_, x) => (palette[row[x]!] && row[x] !== "." ? [x - left + around] : [])));
    const x = Math.min(w - 1, ...low);
    drawing = {
      foot: { x, w: Math.max(x, ...low) - x + 1 },
      w, h, palette: lined ? palette : { ...palette, [LINE_KEY]: LINE },
      frames: frames.map((frame) =>
        Array.from({ length: h }, (_, j) => {
          let row = "";
          for (let i = 0; i < w; i++) {
            const [x, y] = [left + i - around, top + j - around];
            const beside = !lined && (filled(frame, x - 1, y) || filled(frame, x + 1, y) || filled(frame, x, y - 1) || filled(frame, x, y + 1));
            row += filled(frame, x, y) ?? (beside ? LINE_KEY : ".");
          }
          return row;
        }),
      ),
    };
  }
  cuts.set(prop, drawing);
  return drawing;
}

/** Something to wear. It gets no line of its own, because whoever wears it has one. */
export const worn = ({ palette, frames }: Pick<OfficeProp, "palette" | "frames">): Drawing => ({ w: frames[0]![0]!.length, h: frames[0]!.length, palette, frames, foot: { x: 0, w: 0 } });

/**
 * What's in the office now, the most important first. At Christmas, a decoration with the name
 * of something that's always there is that thing dressed up, and takes its place.
 */
export function propsOf(theme: OfficeTheme | null, christmas: boolean): OfficeProp[] {
  if (!theme) return [];
  if (!christmas) return theme.props;
  const extra = [...theme.christmas];
  const everyday = theme.props.map((prop) => {
    const i = extra.findIndex(({ name, place }) => name === prop.name && place === prop.place);
    return i < 0 ? prop : extra.splice(i, 1)[0]!;
  });
  return [...everyday.slice(0, 2), ...extra, ...everyday.slice(2)];
}

const texts = new WeakMap<OfficeTheme, string>();
const themes = new Map<string, OfficeTheme>();
/**
 * The same object for the same theme. Every update from the server brings a new copy, and
 * a room with a new theme is arranged again, with everybody put in their place.
 */
export function steady(theme: OfficeTheme | null | undefined): OfficeTheme | null {
  if (!theme) return null;
  let text = texts.get(theme);
  if (!text) texts.set(theme, (text = JSON.stringify(theme)));
  if (!themes.has(text)) themes.set(text, theme);
  return themes.get(text)!;
}

// Checks an office theme. A designer wrote it and its drawings are easy to get slightly
// wrong, so every message says which drawing, which row, and what it should have been.
import { z } from "zod";
import { FLOORS, OUTSIDES, PLACES, PROP_SIZES, WALLS, type OfficeProp, type OfficeTheme } from "../shared/theme.ts";
import { Refusal } from "./errors.ts";

const MIN_SIZE = 6;
const MAX_COLOURS = 16;
/** Enough to fix a drawing with, without burying the agent. */
const MAX_PROBLEMS_EACH = 12;

const colour = z
  .string()
  .regex(/^#[0-9a-f]{6}$/i, { error: ({ input }) => `${JSON.stringify(input)} isn't a colour. Write it like "#3f6b4a".` });
const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]*$/u, "Use one line of plain text.");

const prop = z.strictObject({
  name: line(50),
  place: z.enum(PLACES),
  palette: z.record(z.string(), colour),
  frames: z.array(z.array(z.string())).min(1).max(4),
}) satisfies z.ZodType<OfficeProp>;

const theme = z.strictObject({
  idea: line(100),
  colours: z.strictObject({ wall: colour, floor: colour, rug: colour, rugEdge: colour, wood: colour, cloth: colour, sign: colour }),
  wall: z.enum(WALLS),
  floor: z.enum(FLOORS),
  outside: z.enum(OUTSIDES),
  pets: z.array(z.strictObject({ kind: z.enum(["cat", "dog"]), name: line(30), coat: colour })).min(1).max(3),
  // Checked one by one below, so a mistake in one doesn't hide the mistakes in the others.
  props: z.array(z.unknown()).min(3).max(8),
  christmas: z.array(z.unknown()).max(4),
});

type Checked<T> = { value: T; problems: null } | { value: null; problems: string[] };

const sentences = (error: z.ZodError, about = "") =>
  error.issues.map((issue) => {
    const where = [about, ...issue.path.map((step) => (typeof step === "number" ? String(step + 1) : String(step)))].filter(Boolean).join(", ");
    return where ? `${where}: ${issue.message}` : issue.message;
  });

/** `about` says which drawing it is, for the messages. */
export function checkProp(value: unknown, about: string): Checked<OfficeProp> {
  const parsed = prop.safeParse(value);
  const problems = [...(parsed.success ? [] : sentences(parsed.error, about)), ...drawingProblems(value, about)];
  return parsed.success && !problems.length ? { value: parsed.data, problems: null } : { value: null, problems };
}

const drawing = z.object({
  place: z.enum(PLACES).optional().catch(undefined),
  palette: z.record(z.string(), z.unknown()),
  frames: z.array(z.array(z.string())).min(1),
});

/** What's wrong with the picture itself. Says nothing when there is no picture to speak of. */
function drawingProblems(value: unknown, about: string): string[] {
  const parsed = drawing.safeParse(value);
  if (!parsed.success) return [];
  const { place, palette, frames } = parsed.data;
  const problems: string[] = [];

  const keys = Object.keys(palette);
  if (keys.length > MAX_COLOURS) problems.push(`${about} has ${keys.length} colours. Use at most ${MAX_COLOURS}.`);
  for (const key of keys) {
    if (key === ".") problems.push(`${about}, palette: "." is always see-through, so it can't have a colour. Use another character.`);
    else if (key.length !== 1 || !/^[\p{L}\p{N}\p{P}\p{S}]$/u.test(key)) {
      problems.push(`${about}, palette: ${JSON.stringify(key)} has to be a single visible character.`);
    }
  }

  const height = frames[0]!.length;
  frames.forEach((rows, f) => {
    if (rows.length !== height) problems.push(`${about}, frame ${f + 1} has ${rows.length} rows, but frame 1 has ${height}. All frames need the same size.`);
  });
  // The width most rows agree on, so one bad row at the top doesn't make all the others wrong.
  const widths = new Map<number, number>();
  for (const row of frames.flat()) widths.set(row.length, (widths.get(row.length) ?? 0) + 1);
  const width = [...widths].reduce((best, next) => (next[1] > best[1] ? next : best), [0, 0])[0];

  const unknown = new Set<string>();
  frames.forEach((rows, f) => {
    rows.forEach((row, r) => {
      const where = `${about}, frame ${f + 1}, row ${r + 1}`;
      if (row.length !== width) {
        const off = row.length - width;
        problems.push(`${where} has ${row.length} characters instead of ${width} (${off > 0 ? `${off} too many` : `${-off} too few`}): "${row.slice(0, 80)}"`);
      }
      for (const key of row) {
        if (key === "." || Object.hasOwn(palette, key) || unknown.has(key)) continue;
        unknown.add(key);
        problems.push(`${where} uses ${JSON.stringify(key)}, which isn't in the palette. Add it, or use "." for see-through.`);
      }
    });
    if (rows.every((row) => /^\.*$/.test(row))) problems.push(`${about}, frame ${f + 1} is empty: every pixel is see-through.`);
  });

  if (width < MIN_SIZE || height < MIN_SIZE) problems.push(`${about} is ${width} by ${height}. It has to be at least ${MIN_SIZE} by ${MIN_SIZE}.`);
  else if (place) {
    const [w, h] = PROP_SIZES[place];
    if (width > w || height > h) problems.push(`${about} is ${width} wide and ${height} high. With place "${place}" it can be at most ${w} wide and ${h} high.`);
  }
  const more = problems.length - MAX_PROBLEMS_EACH;
  return more > 0 ? [...problems.slice(0, MAX_PROBLEMS_EACH), `${about} has ${more} more problems like these.`] : problems;
}

const entry = (value: unknown, key: string): unknown => (value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined);

/** How the messages name a drawing, such as `Prop 2 ("The quest board")`. */
export function aboutProp(list: "props" | "christmas", index: number, value: unknown): string {
  const name = entry(value, "name");
  return `${list === "props" ? "Prop" : "Christmas prop"} ${index + 1}${typeof name === "string" ? ` ("${name.slice(0, 50)}")` : ""}`;
}

export function checkTheme(value: unknown): Checked<OfficeTheme> {
  const parsed = theme.safeParse(value);
  const problems = parsed.success ? [] : sentences(parsed.error);
  const good = (["props", "christmas"] as const).map((list) => {
    const given = entry(value, list);
    return (Array.isArray(given) ? given : []).flatMap((item: unknown, i) => {
      const checked = checkProp(item, aboutProp(list, i, item));
      if (checked.problems) problems.push(...checked.problems);
      return checked.value ?? [];
    });
  });
  const props = entry(value, "props");
  if (Array.isArray(props)) {
    for (const place of ["wall", "floor"]) {
      if (!props.some((item) => entry(item, "place") === place)) problems.push(`props: at least one needs the place "${place}".`);
    }
  }
  if (!parsed.success || problems.length) return { value: null, problems };
  return { value: { ...parsed.data, props: good[0]!, christmas: good[1]! }, problems: null };
}

/** The theme, or a refusal that says what's wrong with it. */
export function parseTheme(value: unknown): OfficeTheme {
  const checked = checkTheme(value);
  if (checked.problems) throw new Refusal(checked.problems.join("\n"), 400);
  return checked.value;
}

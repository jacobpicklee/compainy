// The designer decorates a company's office: one agent turn that reads the project and
// hands in a theme. It isn't on the team and has no card, so it stays out of the jobs.
// What it was asked lives in the store until the theme is in or it has given up.
import { z } from "zod";
import { FLOORS, OUTSIDES, PLACES, WALLS, type OfficeProp } from "../../shared/theme.ts";
import { DESIGNER, type Company } from "../../shared/types.ts";
import { Refusal } from "../errors.ts";
import type { OfficeTool, RunResult } from "../runner/types.ts";
import { aboutProp, checkProp, checkTheme } from "../theme.ts";
import { startAside } from "./aside.ts";
import { DESIGNER_SYSTEM_PROMPT, designerPrompt } from "./designer-prompt.ts";
import type { Engine } from "./index.ts";
import { DESIGN_LIMITS } from "./limits.ts";
import { cap } from "./prompts.ts";
import { checkRun, STOP, type ToolMaker, toolMaker } from "./tools.ts";

const MODEL = { model: "claude-opus-5-5", effort: "medium" } as const;

/** What a designer was asked to do. It gets a second turn if the first brings nothing. */
interface Assignment {
  id: string;
  wish: string | null;
  /** Nobody asked; the company is new. Waits while the company is paused. */
  auto: boolean;
  /** Turns that ended without a theme. */
  failures: number;
  notBefore: number;
  session: string | null;
  /** The session has been given the whole assignment. */
  prompted: boolean;
  /** Why this isn't the first turn. */
  note: string | null;
}

const keyOf = (companyId: string) => `decorate:${companyId}`;
const assignmentOf = (engine: Engine, companyId: string) => engine.store.get<Assignment>(keyOf(companyId));

function show(engine: Engine, companyId: string, decorating: Company["decorating"]): Company {
  const company = { ...engine.company(companyId), decorating };
  engine.store.putCompany(company);
  return company;
}

export function askDesigner(engine: Engine, companyId: string, wish: string | null, auto = false): Company {
  const { store } = engine;
  return store.tx(() => {
    const { decorating } = engine.company(companyId);
    if (assignmentOf(engine, companyId)) {
      throw new Refusal(
        decorating?.state === "working"
          ? "A designer is already working on this office. Wait until it's finished, then ask again."
          : "A designer is already on the way to this office. Wait until it's finished, then ask again.",
      );
    }
    store.set(keyOf(companyId), { id: crypto.randomUUID(), wish, auto, failures: 0, notBefore: 0, session: null, prompted: false, note: null } satisfies Assignment);
    return show(engine, companyId, { state: "queued", error: null });
  });
}

/** After a restart: whoever was at work starts again. */
export function recoverDesigner(engine: Engine, company: Company) {
  if (assignmentOf(engine, company.id)) show(engine, company.id, { state: "queued", error: null });
}

/** When this company's designer may start, or null if there is nothing to do or it has to wait for the owner. */
export function designerDue(engine: Engine, company: Company): number | null {
  const assignment = assignmentOf(engine, company.id);
  return assignment && !(assignment.auto && company.paused) ? assignment.notBefore : null;
}

export function startDesigner(engine: Engine, company: Company) {
  const { store } = engine;
  const key = keyOf(company.id);
  const { id, wish, session, prompted, note } = assignmentOf(engine, company.id)!;
  /** Null once the theme was handed in, however the turn ends after that. */
  const current = () => {
    const now = assignmentOf(engine, company.id);
    return now?.id === id ? now : null;
  };

  const ask: Parameters<typeof startAside>[3] = async (run) => {
    const tool = toolMaker(run, () => {
      checkRun(engine, run);
      if (!current()) throw new Error("You've already handed in a theme. End your turn now.");
    });
    const finish = () => {
      store.set(key, null);
      setTimeout(() => run.abort.abort(), engine.graceMs).unref();
      return STOP;
    };
    return {
      role: DESIGNER,
      ...MODEL,
      systemPrompt: DESIGNER_SYSTEM_PROMPT,
      prompt:
        session && prompted
          ? `${note} Carry on from where you were, and finish by calling submit_theme. Send every drawing in full the first time, because none were kept.`
          : designerPrompt(company, wish) + (note ? `\n\n# Note\n\n${note}` : ""),
      tools: [submitTheme(engine, company, tool, finish)],
      resumeSessionId: session,
      onSession: (session: string) => {
        const now = current();
        if (now) store.set(key, { ...now, session });
      },
    };
  };

  const end = (result: RunResult) => {
    const now = current();
    if (!now) return;
    const broke = result.outcome === "error" || result.outcome === "aborted";
    const heard = result.usage.outputTokens > 0;
    // The old session may be what's broken. The runner gives none back when it can't be used again.
    const session = broke && (!heard || result.sessionId === null) ? null : now.session;
    const retry = (patch: Partial<Assignment>) => {
      store.set(key, { ...now, session, prompted: session !== null && (now.prompted || heard), ...patch });
      show(engine, company.id, { state: "queued", error: null });
    };
    if (result.outcome === "rate_limited") return retry({ note: "You were stopped by a usage limit, which has reset." });

    const [note, problem] = {
      completed: ["Your turn ended without a theme.", "The designer tried twice and didn't hand in a theme."],
      max_turns: ["You reached the limit for one turn. This is the last extension.", "The designer tried twice and needed more steps than allowed."],
      budget: ["You reached the limit for one turn. This is the last extension.", "The designer tried twice and reached the cost limit for this job."],
      error: ["The last turn was cut off by an error.", `It went wrong twice. The last error: ${cap(result.error ?? "unknown", 500)}`],
      aborted: ["The last turn was cut off.", "The designer tried twice and stopped responding."],
    }[result.outcome] as [string, string];
    if (now.failures < 1) return retry({ failures: 1, note, notBefore: broke ? Date.now() + engine.retryDelayMs : 0 });
    store.set(key, null);
    show(engine, company.id, { state: "failed", error: problem });
    engine.log({ companyId: company.id }, `The office couldn't be decorated. ${problem}`, "error");
  };

  show(engine, company.id, { state: "working", error: null });
  startAside(engine, company, { key, agentId: DESIGNER, job: "decorate", folder: "decorating", limits: DESIGN_LIMITS }, ask, end);
}

// ---- Its tool

const prop = z.object({
  name: z.string().describe("What it is, in a few words. The owner reads it."),
  place: z.enum(PLACES).optional(),
  palette: z.record(z.string(), z.string()).optional().describe('A colour such as "#3f6b4a" for each character in the drawing, except ".".'),
  frames: z.array(z.array(z.string())).optional().describe("One to four pictures of the same size. Each is a list of rows of characters, all equally long."),
});
const colour = z.string().describe("#rrggbb");

// Loose on purpose: what doesn't fit is explained by theme.ts, in words that help.
const INPUT = {
  idea: z.string().describe("What the office is, in one short line."),
  colours: z.object({ wall: colour, floor: colour, rug: colour, rugEdge: colour, wood: colour, cloth: colour, sign: colour }),
  wall: z.enum(WALLS),
  floor: z.enum(FLOORS),
  outside: z.enum(OUTSIDES),
  pets: z.array(z.object({ kind: z.enum(["cat", "dog"]), name: z.string(), coat: colour })).describe("One to three."),
  props: z.array(prop).describe("Three to eight, with at least one for the wall and one for the floor."),
  christmas: z.array(prop).describe("Up to four, only there at Christmas."),
};

function submitTheme(engine: Engine, company: Company, tool: ToolMaker, finish: () => string): OfficeTool {
  const { store } = engine;
  // A whole theme is long, so drawings that were fine don't have to be sent again.
  const kept = new Map<string, OfficeProp>();
  for (const list of ["props", "christmas"] as const) for (const old of company.theme?.[list] ?? []) kept.set(`${list} ${old.name}`, old);
  const fillIn = (list: "props" | "christmas", given: z.infer<typeof prop>[]) =>
    given.map((item, i) => {
      const full = { ...kept.get(`${list} ${item.name.trim()}`), ...item };
      const checked = checkProp(full, aboutProp(list, i, full));
      if (checked.value) kept.set(`${list} ${checked.value.name}`, checked.value);
      return full;
    });

  return tool("submit_theme", "Hands in the finished theme. It's checked first, and you hear exactly what to fix. Ends your job once it's accepted.", INPUT, (given) => {
    const input = { ...given, props: fillIn("props", given.props), christmas: fillIn("christmas", given.christmas) };
    const { value: theme, problems } = checkTheme(input);
    if (problems) {
      throw new Error(
        `Nothing was handed in yet. Fix this and call submit_theme again:\n\n${problems.map((problem) => `- ${problem}`).join("\n")}\n\nDrawings that aren't mentioned are fine. Give only their name, and they are filled in as they were.`,
      );
    }
    return store.tx(() => {
      store.putCompany({ ...engine.company(company.id), theme, decorating: null });
      engine.log({ companyId: company.id }, `The office has a new look: ${theme.idea}`);
      return `The office is decorated. ${finish()}`;
    });
  });
}

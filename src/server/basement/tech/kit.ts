// What every tool of the tech has in common: it only answers while the turn goes on, checks its
// input, shows in the room what he does, and is written in the logbook and on the printer.
import { z } from "zod";
import type { AuditRow, Tier } from "../../../shared/basement.ts";
import { messageOf } from "../../errors.ts";
import type { OfficeTool } from "../../runner/types.ts";
import type { Basement } from "../index.ts";
import { clean, tame } from "../policy/index.ts";
import { MAX_CALLS, MAX_SAME_REFUSED } from "./limits.ts";
import { Pages } from "./result.ts";

/** One turn of the tech, as its tools see it. */
export interface Turn {
  id: string;
  basement: Basement;
  /** The owner's home folder. */
  home: string;
  /** The owner began it by saying something, not a work order that was done. */
  ownerStarted: boolean;
  signal: AbortSignal;
  /** Shows in the room what he does. */
  show(doing: string): void;
  /** Remembers what was done, for a turn that has to start again. */
  did(what: string): void;
  /** This work order still runs: tell him later how it went. */
  follow(orderId: string): void;
  /** Whether the internet can be reached. */
  probe(): Promise<string>;
}

export interface Answer {
  data: Record<string, unknown>;
  /** Cut where it gets too long; the rest comes with the next page. */
  list?: { name: string; items: unknown[] };
  size?: number;
  /** In a few words, for the logbook and the printer. */
  said: string;
  /** Nothing came of it. */
  refused?: boolean;
  tier?: Tier;
  decision?: AuditRow["decision"];
}

export interface About {
  /** What he does then, such as "Looking at the programs". The room walks him there. */
  doing: string;
  /** It's on the printer already, in better words. */
  quiet?: boolean;
  /** Long lists that go on with a cursor. */
  paged?: boolean;
}

export type Tool = <S extends z.ZodRawShape>(name: string, description: string, input: S, about: About, handler: (input: z.infer<z.ZodObject<S>>) => Answer | Promise<Answer>) => OfficeTool;

export const reason = z.string().trim().min(3).max(300).describe("Why, for the owner: short and specific, with what it frees or changes.");
const cursor = z.string().max(40).optional().describe("The `next` of the last result, for the rest of a long list. Nothing else is looked at then.");

export function kitFor(turn: Turn): Tool {
  const { acting } = turn.basement;
  const pages = new Pages(turn.home);
  const refused = new Map<string, number>();
  let calls = 0;

  return (name, description, input, { doing, quiet = false, paged = false }, handler) => {
    const schema = z.strictObject(paged ? { ...input, cursor } : input);
    const write = (params: unknown, { said, decision = "read", tier = "T0" }: Pick<Answer, "said" | "decision" | "tier">, print = !quiet) => {
      acting.log({ tool: name, tier, what: doing, decision, by: "tech", result: said, params });
      if (print) acting.records.happened({ who: "tech", via: "tech", kind: "tool", text: name, result: said });
    };
    return {
      name, description, input: schema.shape,
      async handler(raw: unknown) {
        const live = () => {
          if (turn.signal.aborted) throw new Error("You were stopped. End your turn now.");
        };
        live();
        if (++calls > MAX_CALLS) throw new Error(`That's more than ${MAX_CALLS} calls in one turn. Tell the owner what you know so far.`);
        const key = `${name} ${JSON.stringify(raw)}`;
        if ((refused.get(key) ?? 0) >= MAX_SAME_REFUSED) throw new Error("This was refused already, and it will be again. Don't look for a way around it: tell the owner why, and end your turn.");
        turn.show(doing);
        try {
          const parsed = schema.safeParse(raw);
          if (!parsed.success) throw new Error(`${name} wasn't called correctly. ${z.prettifyError(parsed.error)}`);
          const { cursor, ...rest } = parsed.data as { cursor?: string };
          if (cursor) {
            const page = pages.next(name, cursor);
            write(raw, { said: "The next page" });
            return page;
          }
          const answer = await handler(rest as never);
          if (answer.refused) refused.set(key, (refused.get(key) ?? 0) + 1);
          write(raw, answer);
          return pages.first(name, answer.data, answer.list, answer.size);
        } catch (error) {
          // What went wrong may name a file.
          const why = tame(messageOf(error)).slice(0, 2000);
          refused.set(key, (refused.get(key) ?? 0) + 1);
          write(raw, { said: clean(why, 300), decision: "failed" }, true);
          throw new Error(why);
        }
      },
    } as unknown as OfficeTool;
  };
}

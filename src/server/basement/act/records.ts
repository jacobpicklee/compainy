// What the room shows of acting besides the work orders: the printer, notices and refusals, and
// how the basement is set. Each change is stored and told in one step.
import { BASEMENT, type BasementEventBody, type BasementSettings, type Happening, type Mode, type ModeRequest, type Notice, type Refusal as Refused, type Via } from "../../../shared/basement.ts";
import { Refusal } from "../../errors.ts";
import { checkMode, clean } from "../policy/index.ts";
import type { Logbook } from "./logbook.ts";
import type { Tables } from "./tables.ts";

/** As many as the website keeps. */
const KEEP = { happenings: 300, notices: 50, refusals: 20 };

const SETTINGS: BasementSettings = { quietHours: "23:00-08:00", maxNoticesPerHour: 6, localOnlyLoopback: false, idleQuitHours: 8, model: "claude-opus-5-6", effort: "medium", dailyBudgetUsd: 10 };
export const newId = (kind: string) => `${kind}_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

export class Records {
  constructor(private options: { tables: Tables; logbook: Logbook; now: () => number }) {}

  private get tables() {
    return this.options.tables;
  }
  private get store() {
    return this.options.tables.store;
  }

  emit(body: BasementEventBody) {
    this.store.emit(BASEMENT, body);
  }

  // ---- The printer

  happened(what: Omit<Happening, "id" | "at">) {
    const happening: Happening = { ...what, text: clean(what.text, 500), result: what.result && clean(what.result, 1000), id: newId("h"), at: this.options.now() };
    this.store.tx(() => {
      this.tables.set("happening", happening, KEEP.happenings);
      this.emit({ type: "basement.happening", happening });
    });
    return happening;
  }

  /** Something the owner should know. Discord passes on `warn` and `crit`. `print: false` when the printer has it already. */
  notice(level: Notice["level"], text: string, { print = true, wrongPassword }: { print?: boolean } & Pick<Notice, "wrongPassword"> = {}) {
    const notice: Notice = { id: newId("n"), at: this.options.now(), level, text: clean(text, 1000), ...(wrongPassword && { wrongPassword }) };
    this.store.tx(() => {
      this.tables.set("notice", notice, KEEP.notices);
      this.emit({ type: "basement.notice", notice });
      if (print) this.happened({ who: "basement", via: null, kind: "notice", text: notice.text, result: null });
    });
    return notice;
  }

  refused(what: Omit<Refused, "id" | "at">) {
    const refusal: Refused = { ...what, id: newId("r"), at: this.options.now() };
    this.store.tx(() => {
      this.tables.set("refusal", refusal, KEEP.refusals);
      this.emit({ type: "basement.refusal", refusal });
    });
  }

  happenings = () => this.tables.list("happening");
  notices = () => this.tables.list("notice");
  refusals = () => this.tables.list("refusal");

  // ---- How it's set

  mode = (): Mode => this.store.get<Mode>("basement.mode") ?? "observe";
  paused = (): boolean => this.store.get<boolean>("basement.paused") ?? false;
  settings = (): BasementSettings => ({ ...SETTINGS, ...this.store.get<Partial<BasementSettings>>("basement.settings") });

  /** Changes the mode, or presses the red button. Autopilot is only turned on in the room. */
  setMode(change: ModeRequest, via: Via) {
    const refused = checkMode(change, via);
    if (refused) throw new Refusal(refused.why, 403);
    const [mode, paused] = [change.mode ?? this.mode(), change.paused ?? this.paused()];
    const words = [
      ...(paused !== this.paused() ? [paused ? "Paused the basement" : "Let the basement go on"] : []),
      ...(mode !== this.mode() ? [`Set the dial to ${mode}`] : []),
    ].join(". ");
    if (!words) return;
    this.store.tx(() => {
      this.store.set("basement.mode", mode);
      this.store.set("basement.paused", paused);
      this.emit({ type: "basement.mode", mode, paused });
      this.byOwner(via, words);
    });
  }

  change(settings: Partial<BasementSettings>) {
    this.store.tx(() => {
      const next = { ...this.settings(), ...settings };
      this.store.set("basement.settings", next);
      this.emit({ type: "basement.settings", settings: next });
      this.byOwner("basement", `Changed the settings: ${Object.entries(settings).map(([name, value]) => `${name} ${value === "" ? "none" : value}`).join(", ")}`);
    });
  }

  /** The owner changed something about the basement itself. */
  byOwner(via: Via, what: string) {
    this.options.logbook.write({ kind: "setting", tool: "settings", tier: "T1", what, decision: "allowed", by: via === "basement" ? "you" : via, result: "Done" });
    this.happened({ who: "you", via, kind: "done", text: what, result: null });
  }
}

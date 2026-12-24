// Stands in for the tech until he is merged: the shape that Discord talks to him through, and
// nobody behind it. Then this file goes, with the two lines in index.ts that use it.
import { BASEMENT, type Said } from "../../shared/basement.ts";
import { Refusal } from "../errors.ts";
import type { Store } from "../store.ts";

export class TechStub {
  constructor(private store: Store) {}

  say(text: string, via: "basement" | "discord"): Said {
    if (!text.trim()) throw new Refusal("Write something first.", 400);
    const said: Said = { id: `s_${crypto.randomUUID()}`, at: Date.now(), from: "you", text, via };
    this.store.emit(BASEMENT, { type: "basement.said", said });
    return said;
  }
  newConversation(_via: "basement" | "discord"): void {
    this.store.emit(BASEMENT, { type: "basement.newConversation" });
  }
  stop(): void {}
}

// What a later stage of the basement fills in: the tech. Until then the room gets it
// empty from here, and only from here. Whoever builds a part takes it out.
import type { BasementSnapshot } from "../../shared/basement.ts";

export const later = (): Pick<BasementSnapshot, "tech" | "chat"> => ({
  tech: { name: "Ozzie", state: "idle", doing: "Watching the racks", model: "claude-opus-5-6", usage: null },
  chat: [],
});

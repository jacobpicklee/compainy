// What a later stage of the basement fills in: Discord. Until then the room gets it empty from
// here, and only from here. Whoever builds it takes it out.
import type { BasementSnapshot } from "../../shared/basement.ts";

export const later = (): Pick<BasementSnapshot, "discord"> => ({ discord: null });

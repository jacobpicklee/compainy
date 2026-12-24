// The webhook that gives somebody their name and face in a channel.
import { type Discord, type Hook } from "./api.ts";

/** `look` tells when the name or the face has changed. */
export type Dressed = Hook & { look: string };

/** The one that is known, brought up to date, or a new one. The caller remembers what comes back. */
export async function dress(discord: Discord, channel: string, known: Dressed | undefined, name: string, face: Buffer, warn: (what: string, error: unknown) => void): Promise<Dressed> {
  const look = `${name} ${Bun.hash(face)}`;
  if (known?.look === look) return known;
  const hook = known ?? (await discord.createHook(channel, name, face));
  // Looking a little out of date is better than saying nothing.
  if (known) await discord.updateHook(known, name, face).catch((error) => warn("couldn't change a face", error));
  return { id: hook.id, token: hook.token, look };
}

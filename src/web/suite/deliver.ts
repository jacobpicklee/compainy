/** Sends the same thing to everybody side by side. One that fails doesn't stop the others. */
export async function deliver<T>(to: T[], send: (one: T) => Promise<unknown>): Promise<{ sent: T[]; failed: { to: T; why: string }[] }> {
  const results = await Promise.allSettled(to.map(send));
  return {
    sent: to.filter((_, i) => results[i]!.status === "fulfilled"),
    failed: to.flatMap((one, i) => {
      const result = results[i]!;
      return result.status === "rejected" ? [{ to: one, why: result.reason instanceof Error ? result.reason.message : String(result.reason) }] : [];
    }),
  };
}

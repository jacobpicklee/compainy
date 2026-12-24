// Tells whether the time since the last look can be used for a rate.

/** Reads the clock of the day and one that never jumps, both in milliseconds. */
export interface Now {
  wall: number;
  steady: number;
}
export const now = (): Now => ({ wall: Date.now(), steady: performance.now() });

const TOO_SHORT = 250;

export class Clock {
  private last: (Now & { every: number }) | null = null;

  /**
   * Seconds since the last call, or null when a rate would be wrong: the first time, too soon, or
   * after a gap such as a sleep. `every` is how often it's called at the moment, in milliseconds.
   */
  tick(at: Now, every: number): number | null {
    const last = this.last;
    this.last = { ...at, every };
    if (!last) return null;
    const passed = at.steady - last.steady;
    const slept = Math.abs(at.wall - last.wall - passed) > 2000;
    // The slower of the two, so becoming faster or slower isn't a gap.
    return passed < TOO_SHORT || passed > 3 * Math.max(every, last.every) || slept ? null : passed / 1000;
  }
}

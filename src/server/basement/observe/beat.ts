// Does something again and again. How long it waits may change in between.
export class Beat {
  private timer: Timer | null = null;
  private on = false;
  private failed = false;

  /** `wait` in milliseconds, asked every time. */
  constructor(private wait: () => number, private run: () => unknown) {}

  start(first = this.wait()) {
    this.on = true;
    this.plan(first);
  }

  /** Waits anew, because the time to wait is another one now. */
  hurry(wait = this.wait()) {
    if (this.on) this.plan(wait);
  }

  stop() {
    this.on = false;
    if (this.timer) clearTimeout(this.timer);
  }

  private plan(wait: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.beat(), wait);
  }

  private async beat() {
    const timer = this.timer;
    try {
      await this.run();
      this.failed = false;
    } catch (error) {
      // The agents work on, whatever goes wrong down here. Told once, not every two seconds.
      if (!this.failed) console.error("Something in the basement failed:", error);
      this.failed = true;
    }
    // Somebody may have called for hurry in the meantime.
    if (this.on && this.timer === timer) this.plan(this.wait());
  }
}

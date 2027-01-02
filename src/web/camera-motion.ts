// Interpolate from the last drawn pose. Restarting the clock during a turn
// keeps that pose, including when the owner reverses direction mid-frame.
export class CameraMotion {
  private start = -Infinity;
  private previous = 0;

  restart(now: number) {
    this.start = this.previous = now;
  }

  // Fraction of the remaining distance to cover this frame, using a cubic
  // ease-out. Demand rendering can leave minutes between frames, so measure
  // time since the command instead of using the renderer's last frame delta.
  step(now: number, reduced: boolean) {
    const end = this.start + 420;
    if (reduced || now >= end) {
      this.start = -Infinity;
      return 1;
    }
    const remaining = (end - now) / (end - this.previous);
    this.previous = now;
    return 1 - remaining ** 3;
  }
}

// Only sample consecutive motion frames. Keep full detail at rest, on
// narrow screens and when a turn resumes after a long background pause.
export class OverviewResolution {
  private previous = 0;
  private slowUntil = 0;

  ratio(now: number, moving: boolean, width: number) {
    const elapsed = now - this.previous;
    if (this.previous && elapsed > 60 && elapsed < 1000) this.slowUntil = now + 5000;
    this.previous = moving ? now : 0;
    return moving && width > 480 && now < this.slowUntil ? .625 : 1;
  }
}

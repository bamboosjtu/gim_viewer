/** Time and easing used by the Blender web walker's DoorManager. */
export class DoorAnimation {
  progress = 0;
  open = false;
  private frame = 0;
  private previous = 0;
  constructor(
    private readonly rollup: boolean,
    private readonly draw: (eased: number) => void,
    private readonly settled: (open: boolean) => void,
    private readonly passageChanged = () => {},
  ) {}
  toggle() {
    this.open = !this.open;
    if (!this.frame) {
      this.previous = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  }
  private tick = (now: number) => {
    this.frame = 0;
    const delta = Math.max(0, (now - this.previous) / 1000) * (this.rollup ? 1.5 : 2.6);
    this.previous = now;
    const goal = this.open ? 1 : 0;
    const wasPassable = this.progress > 0.55;
    this.progress = this.open
      ? Math.min(1, this.progress + delta)
      : Math.max(0, this.progress - delta);
    const t = this.progress;
    this.draw(t * t * (3 - 2 * t));
    if (wasPassable !== t > 0.55) this.passageChanged();
    if (t !== goal) this.frame = requestAnimationFrame(this.tick);
    else this.settled(this.open);
  };
  dispose() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }
}

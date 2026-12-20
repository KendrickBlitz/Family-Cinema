// One sample per completed frame. Protect playback first. Intentionally ignore
// the first few frames after a quality switch (NGX may compile new kernels).
export class PictureBudget {
  level = 3;
  private late = 0;
  private warm = 5;
  private count = 0;
  private slow = 0;
  private good = 0;
  private duration = 0;

  observe(ms: number, frameMs: number, missed: number, protect: boolean) {
    const budget = Math.max(8, Math.min(42, frameMs));
    // Do not spend several seconds at half frame rate during a severe stall.
    // One late frame may just be kernel setup. Consecutive misses are not.
    this.late = missed && ms > budget * (protect ? 1.2 : 1.8) ? this.late + 1 : 0;
    if (this.late >= 3) {
      this.level = Math.max(0,this.level-1);
      this.late = this.good = this.count = this.slow = this.duration = 0;
      this.warm = 5;
      return;
    }
    if (this.warm > 0) { this.warm--; return; }
    this.count++;
    this.duration += budget;
    if (ms > budget * (protect ? .87 : 1.5) || missed > 0) this.slow++;
    if (this.duration < 1000) return;
    const ratio = this.slow / this.count;
    if (ratio > (protect ? .12 : .55)) {
      this.level=Math.max(0,this.level-1);
      this.warm = 5;
      this.good = 0;
    } else if (ratio < .02 && protect && this.level < 3 && ++this.good >= 15) {
      this.level++;
      this.warm = 5;
      this.good = 0;
    } else if (ratio >= .02) {
      this.good = 0;
    }
    this.count = this.duration = this.slow = 0;
  }
}

export function rtxSize(w:number,h:number,viewW:number,viewH:number) {
  if (w < 128 || h < 128 || w*h > 2073600 || Math.max(w,h)>2560) return null;
  const ratio = Math.min(2, 2560 / Math.max(w,h), Math.sqrt(3686400/(w*h)),
    Math.max(1, Math.min(viewW/w,viewH/h)));
  return [Math.floor(w*ratio), Math.floor(h*ratio)] as const;
}

// Avoid same-size processing by default. Marginal zoom did not justify NGX
// round trips in the desktop tests. Manual override still obeys hard limits.
export function keepNative(w:number,h:number,viewW:number,viewH:number) {
  return Math.min(viewW/w, viewH/h)<1.08;
}

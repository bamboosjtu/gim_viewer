import { InstancedMesh, type LineSegments, type Mesh } from 'three';

type Draw = Mesh | LineSegments;
type Slot = { draw: Draw; bytes: number; epoch: number };
const MIB = 1024 * 1024;
function bytes(draw: Draw) {
  const g = draw.geometry;
  let total = g.index?.array.byteLength ?? 0;
  for (const a of Object.values(g.attributes)) total += a.array.byteLength;
  if (draw instanceof InstancedMesh)
    total += draw.instanceMatrix.array.byteLength + (draw.instanceColor?.array.byteLength ?? 0);
  return total;
}
/** GPU leases are independent of CPU scene pages. Three lazily uploads disposed
 * buffer attributes on the next draw. Keep the actual last frame and a margin. */
export class StationResidency {
  private epoch = 0;
  private armed?: ReturnType<typeof setTimeout>;
  private resident = new Map<Draw, Slot>();
  private total = 0;
  private drawn = 0;
  constructor(
    private readonly margin = 32 * MIB,
    private readonly slice = 16 * MIB,
  ) {}
  track(draw: Draw) {
    const slot = { draw, bytes: bytes(draw), epoch: -1 };
    draw.onBeforeRender = () => {
      if (slot.epoch === this.epoch) return;
      if (!this.resident.has(draw)) {
        this.resident.set(draw, slot);
        this.total += slot.bytes;
      }
      slot.epoch = this.epoch;
      this.drawn += slot.bytes;
    };
  }
  begin() {
    clearTimeout(this.armed);
    this.armed = undefined;
    this.epoch++;
    this.drawn = 0;
  }
  end() {
    if (this.total - this.drawn <= this.margin) return;
    const epoch = this.epoch;
    this.armed = setTimeout(() => this.trim(epoch), 250);
  }
  release(draw: Draw) {
    const slot = this.resident.get(draw);
    if (slot) {
      this.total -= slot.bytes;
      if (slot.epoch === this.epoch) this.drawn -= slot.bytes;
      this.resident.delete(draw);
    }
    draw.geometry.dispose();
    if (draw instanceof InstancedMesh) draw.dispose();
  }
  private trim(epoch: number) {
    if (epoch !== this.epoch) return;
    this.armed = undefined;
    const stale = [...this.resident.values()]
      .filter((s) => s.epoch !== epoch)
      .sort((a, b) => a.epoch - b.epoch);
    let burst = 0;
    const trimBatch = () => {
      if (epoch !== this.epoch) return;
      let freed = 0;
      while (cursor < stale.length && this.total - this.drawn > this.margin) {
        const slot = stale[cursor++];
        if (!this.resident.has(slot.draw) || slot.epoch === epoch) continue;
        this.release(slot.draw);
        freed += slot.bytes;
        if (freed >= this.slice) break;
      }
      burst += freed;
      if (cursor < stale.length && this.total - this.drawn > this.margin) {
        // An immediate return to the previous view must not re-upload the entire station.
        const pause = burst >= 64 * MIB;
        this.armed = setTimeout(trimBatch, pause ? 750 : 0);
        if (pause) burst = 0;
      }
    };
    let cursor = 0;
    trimBatch();
  }
}

// Common sequential Express IDs use eight bytes per candidate. Out-of-order
// records, unusually large IDs and offsets still retain the full numeric key.
const pageSize = 1024,
  maxWord = 0xffffffff;
export class IfcPlacementOffsets {
  private readonly pages: Uint32Array[] = [];
  private readonly other = new Map<number, number>();
  private last = -1;
  private count = 0;
  set(id: number, encoded: number) {
    if (id <= this.last || id > maxWord || encoded > maxWord) {
      this.other.set(id, encoded);
      return;
    }
    const index = this.count % pageSize;
    if (!index) this.pages.push(new Uint32Array(pageSize * 2));
    const page = this.pages[this.pages.length - 1];
    page[index * 2] = id;
    page[index * 2 + 1] = encoded;
    this.last = id;
    this.count++;
  }
  get(id: number) {
    const other = this.other.get(id);
    if (other !== undefined) return other;
    let low = 0,
      high = this.count;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const page = this.pages[Math.floor(mid / pageSize)],
        slot = (mid % pageSize) * 2;
      const key = page[slot];
      if (key === id) return page[slot + 1];
      if (key < id) low = mid + 1;
      else high = mid;
    }
  }
}

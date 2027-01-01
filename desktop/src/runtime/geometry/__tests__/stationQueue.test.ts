import { describe, it, expect } from 'vitest';
import { schedulePages, readWindows, type PageDemand } from '../stationQueue.js';
describe('mixed-source read admission', () => {
  const pages: PageDemand[] = ['dev', 'dev', 'ifc', 'ifc', 'dev', 'ifc'].map((s, i) => ({
    source: s as 'dev' | 'ifc',
    id: i,
    size: [5, 3, 3, 3, 20, 3][i],
    extent: [0, 0, 0, 1, 1, 1],
  }));
  it('prioritizes the view and fairly consumes bytes from both sources', () => {
    const next = schedulePages(pages, (p) => ({ visible: p.id !== 0, distance: p.id }));
    expect(next.map((x) => x.id)).toEqual([1, 2, 4, 3, 5, 0]);
    expect(pages.map((x) => x.id)).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it('bounds each read window and makes a single oversized page progress', () => {
    expect([...readWindows(pages, 9)].map((a) => a.map((p) => p.id))).toEqual([
      [0, 1],
      [2, 3],
      [4],
      [5],
    ]);
    expect([...readWindows([])]).toEqual([]);
  });
});

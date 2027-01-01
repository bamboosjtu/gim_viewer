/** Rank source pages by coverage and distance, then fairly admit bytes from each lane. */
export interface PageDemand {
  id: number;
  size: number;
  source: 'dev' | 'ifc';
  extent: readonly number[];
}
type Score = { visible: boolean; distance: number };
export function schedulePages<T extends PageDemand>(pages: readonly T[], score: (p: T) => Score) {
  const rows = pages.map((page) => ({ page, ...score(page) }));
  const ordered: T[] = [];
  for (const visible of [true, false]) {
    const candidates = rows
      .filter((r) => r.visible === visible)
      .sort((a, b) => a.distance - b.distance || a.page.id - b.page.id);
    const dev = candidates.filter((r) => r.page.source === 'dev'),
      ifc = candidates.filter((r) => r.page.source === 'ifc');
    let i = 0,
      j = 0,
      d = 0,
      f = 0;
    while (i < dev.length || j < ifc.length) {
      if (j === ifc.length || (i < dev.length && d <= f)) {
        const p = dev[i++].page;
        ordered.push(p);
        d += p.size;
      } else {
        const p = ifc[j++].page;
        ordered.push(p);
        f += p.size;
      }
    }
  }
  return ordered;
}
/** One read-ahead window. A single large block owns its window. */
export function* readWindows<T extends PageDemand>(pages: T[], budget = 16 * 1024 * 1024) {
  let group: T[] = [],
    size = 0;
  for (const entry of pages) {
    if (group.length && (group.length >= 4 || size + entry.size > budget)) {
      yield group;
      group = [];
      size = 0;
    }
    group.push(entry);
    size += entry.size;
  }
  if (group.length) yield group;
}

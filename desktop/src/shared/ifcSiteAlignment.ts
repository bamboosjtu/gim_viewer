import type { IfcSpatialNode } from '@gim/gim-sdk/source';
import type { SubstationSpatialIndex } from '../gim/ifcSpatialTypes.js';

interface Frame {
  model: string;
  x: number;
  y: number;
  height: number;
  key: string;
}
export interface SitePair {
  architecture: string;
  structure: string;
  /** Source Z-up metres, horizontal only. */
  dx: number;
  dy: number;
}

function frame(site: IfcSpatialNode, building: IfcSpatialNode, scale?: number): Frame | undefined {
  if (!site.globalId || !building.globalId || !scale || !Number.isFinite(scale) || scale <= 0)
    return;
  const a = site.placement?.matrix,
    b = building.placement?.matrix;
  if (!a || !b || a.length !== 16 || b.length !== 16) return;
  // Reject rotations, nested displacements, unknown units and incomplete frames.
  if (
    !a.every(
      (v, i) =>
        Number.isFinite(v) && v === b[i] && ((i >= 12 && i <= 14) || v === (i % 5 === 0 ? 1 : 0)),
    )
  )
    return;
  return {
    model: site.modelId,
    key: JSON.stringify([site.globalId, building.globalId]),
    x: a[12] * scale,
    y: a[13] * scale,
    height: a[14] * scale,
  };
}

/** A shared site alone never authorizes moving another discipline's model. */
export function sitePairs(index: Pick<SubstationSpatialIndex, 'models' | 'nodes'>): SitePair[] {
  const scales = new Map(index.models.map((m) => [m.modelId, m.lengthUnitScaleToMetres]));
  const byModel = new Map<string, IfcSpatialNode[]>();
  for (const n of index.nodes) {
    if (n.kind !== 'building' && n.kind !== 'site') continue;
    const list = byModel.get(n.modelId) ?? [];
    list.push(n);
    byModel.set(n.modelId, list);
  }
  const peers = new Map<string, Frame[]>();
  for (const nodes of byModel.values()) {
    if (nodes.length !== 2) continue;
    const site = nodes.find((n) => n.kind === 'site'),
      building = nodes.find((n) => n.kind === 'building');
    if (!site || !building || building.parentKey !== site.key) continue;
    const f = frame(site, building, scales.get(site.modelId));
    if (!f) continue;
    const rows = peers.get(f.key) ?? [];
    rows.push(f);
    peers.set(f.key, rows);
  }
  return [...peers.values()].flatMap(pairFor);
}

function pairFor(rows: Frame[]): SitePair[] {
  if (rows.length !== 2) return [];
  const arch = rows.find((r) => r.x === 0 && r.y === 0),
    moved = rows.find((r) => r.x !== 0 || r.y !== 0);
  if (!arch || !moved || arch.height !== moved.height) return [];
  return [{ architecture: arch.model, structure: moved.model, dx: -moved.x, dy: -moved.y }];
}

type Product = { ifcType: string; bounds: number[] };
/** Test only a conflicting pair. Require repeated column centres to agree
 * with independent wall envelopes after removing the duplicate site offset. */
export function corroborateSiteShift(
  pair: SitePair,
  architecture: Product[],
  structure: Product[],
) {
  const envelope = [Infinity, Infinity, -Infinity, -Infinity];
  let walls = 0;
  for (const item of architecture) {
    if (!/^IFCWALL(?:STANDARDCASE)?$/.test(item.ifcType)) continue;
    const b = item.bounds;
    envelope[0] = Math.min(envelope[0], b[0]);
    envelope[1] = Math.min(envelope[1], -b[5]);
    envelope[2] = Math.max(envelope[2], b[3]);
    envelope[3] = Math.max(envelope[3], -b[2]);
    walls++;
  }
  if (walls < 4 || !envelope.every(Number.isFinite)) return false;
  const inside = (x: number, y: number) =>
    x >= envelope[0] - 0.5 &&
    x <= envelope[2] + 0.5 &&
    y >= envelope[1] - 0.5 &&
    y <= envelope[3] + 0.5;
  let columns = 0,
    original = 0,
    corrected = 0;
  for (const item of structure) {
    if (item.ifcType !== 'IFCCOLUMN') continue;
    const b = item.bounds,
      x = (b[0] + b[3]) / 2,
      y = -(b[2] + b[5]) / 2;
    columns++;
    if (inside(x, y)) original++;
    if (inside(x + pair.dx, y + pair.dy)) corrected++;
  }
  return columns >= 4 && corrected >= 0.95 * columns && corrected - original >= 0.25 * columns;
}

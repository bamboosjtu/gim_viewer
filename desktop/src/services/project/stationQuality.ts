import { Box3, Matrix4, PerspectiveCamera, Vector3 } from 'three';
import type { DevBaseEvidence } from '../../shared/deviceRuntime.js';
import type { DeviceSlice } from '../../geometry-compiler/station/deviceBatch.js';
import {
  chooseDeviceLod,
  createDeviceViewContext,
  deviceViewMetrics,
} from '../../viewer/devLodPolicy.js';

export interface ViewDemand {
  level: 1 | 2;
  ids: Set<string>;
}
type Roots = ReadonlyMap<string, readonly { id: string }[]>;
/** Stable reference camera in viewer metres. Only source templates are ranked.
 * The current camera and interactive LOD residency cannot affect the saved result. */
export function stationDemand(
  groups: Roots,
  base: readonly DevBaseEvidence[],
  anchor: Matrix4,
  fine: boolean,
) {
  const boxes = new Map<string, Box3>(),
    extent = new Box3();
  for (const row of base) {
    if (row.bounds?.length !== 6 || row.matrix?.length !== 16) continue;
    const box = new Box3(
      new Vector3().fromArray(row.bounds),
      new Vector3().fromArray(row.bounds, 3),
    ).applyMatrix4(new Matrix4().fromArray(row.matrix).premultiply(anchor));
    if (box.isEmpty() || !Number.isFinite(box.getSize(new Vector3()).lengthSq())) continue;
    boxes.set(row.id, box);
    extent.union(box);
  }
  const result = new Map<string, ViewDemand>();
  if (!boxes.size) return result;
  const view = new PerspectiveCamera(60, 1, 0.05, 30000),
    center = extent.getCenter(new Vector3());
  const distance = Math.max(1, extent.getSize(new Vector3()).length());
  view.position.set(0.98, 0.82, 0.87).normalize().multiplyScalar(distance).add(center);
  view.lookAt(center);
  const ctx = createDeviceViewContext(view, 1080, 1080);
  const ranked = [];
  for (const [path, rows] of groups) {
    const ids = new Set<string>();
    let score = 0;
    for (const { id } of rows) {
      const box = boxes.get(id);
      if (!box) continue;
      const { visible, pixels } = deviceViewMetrics(box, view, 1080, 1080, ctx);
      if (!chooseDeviceLod(0, visible, pixels)) continue;
      score = Math.max(score, pixels);
      ids.add(id);
    }
    if (ids.size) ranked.push({ path, score, ids });
  }
  // Bound preprocessing of unique source templates, not the amount of base geometry.
  ranked.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const [i, { path, ids }] of ranked.slice(0, 48).entries())
    result.set(path, { level: fine && i < 12 ? 2 : 1, ids });
  return result;
}

function address(s: DeviceSlice) {
  return JSON.stringify([s.devPath, s.assemblyPath, s.referencePath, s.line ?? 'surface']);
}
export function keepsSources(base: readonly DeviceSlice[], detail: readonly DeviceSlice[]) {
  const sources = new Set(
    detail.filter((s) => s.positions.length && (s.indices?.length ?? 1)).map(address),
  );
  return sources.size > 0 && base.every((s) => sources.has(address(s)));
}

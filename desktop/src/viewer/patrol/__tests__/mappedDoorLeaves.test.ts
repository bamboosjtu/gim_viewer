import { inspectDoorCandidate, usableDoorDescriptor } from '../doorDescriptor.js';
import { doorTransform } from '../doorMotion.js';
import { expect, it } from 'vitest';
import { BoxGeometry, Matrix4 } from 'three';
import { mappedDoorLeaves, canInspectDoorPanels } from '../mappedDoorLeaves.js';
function panel(x: number, id: number) {
  const g = new BoxGeometry(1, 2, 0.05);
  const p = g.getAttribute('position'),
    vertices = new Float32Array(p.count * 6);
  for (let i = 0; i < p.count; i++) vertices.set([p.getX(i), p.getY(i), p.getZ(i), 0, 1, 0], i * 6);
  return {
    geometryId: id,
    vertices,
    indices: Uint32Array.from(g.index!.array),
    matrix: new Matrix4().makeTranslation(x, 1, 0).toArray(),
    color: [1, 1, 1, 1],
  };
}
it('recognizes proxy labels used by Blender and rejects frame/opening labels', () => {
  expect(canInspectDoorPanels('IFCBUILDINGELEMENTPROXY', 'PBArchDoor')).toBe(true);
  expect(canInspectDoorPanels('IFCBUILDINGELEMENTPROXY', '建筑门')).toBe(true);
  expect(canInspectDoorPanels('IFCBUILDINGELEMENTPROXY', '门')).toBe(true);
  expect(canInspectDoorPanels('IFCBUILDINGELEMENTPROXY', '建筑门框')).toBe(false);
  expect(canInspectDoorPanels('IFCBUILDINGELEMENTPROXY', '门洞')).toBe(false);
});

it('paints generic IFC door leaves and frame with the Blender door palette', () => {
  const raw = {
    expressId: 3,
    globalId: 'painted',
    parts: [panel(-0.5, 30), panel(0.5, 31)],
    coordinationMatrix: new Matrix4().toArray(),
    ifcType: 'IFCDOOR',
    geometryMs: 0,
    wasmHeapBytes: 0,
  };
  const door = inspectDoorCandidate('IFCDOOR', '木门', 3, 'painted', () => raw);
  expect(door?.descriptor.status).toBe('operable');
  const wood = 92 / 255;
  expect(
    door?.descriptor.leaves.every((leaf) =>
      leaf.rgba.every((rgba) => Math.abs(rgba[0] - wood) < 1e-9 && rgba[3] === 1),
    ),
  ).toBe(true);
});

it('assigns the two actual touching panels to separate hinges, leaving other types static', () => {
  const a = panel(-0.5, 11),
    b = panel(0.5, 12),
    ls = mappedDoorLeaves('IFCBUILDINGELEMENTPROXY', '平开大门', [a, b]);
  expect(ls.map((l) => l.parts)).toEqual([[0], [1]]);
  expect(ls[0].motion.hingePosition[0]).toBeCloseTo(-1, 1);
  expect(ls[1].motion.hingePosition[0]).toBeCloseTo(1, 1);
  expect(mappedDoorLeaves('IFCBUILDINGELEMENTPROXY', '墙体', [a, b])).toEqual([]);
  expect(mappedDoorLeaves('IFCBUILDINGELEMENTPROXY', '平开大门', [a, panel(3, 13)])).toEqual([]);
});

it('recognizes a separate roll-up curtain and preserves source material and fixed parts', () => {
  const moving = panel(0, 20),
    frame = panel(3, 21);
  frame.matrix = new Matrix4().makeScale(0.05, 1, 3).setPosition(3, 1, 0).toArray();
  moving.color = [0.2, 0.4, 0.6, 0.8];
  const raw = {
    expressId: 3,
    globalId: 'rolling',
    parts: [moving, frame],
    coordinationMatrix: new Matrix4().toArray(),
    ifcType: 'IFCDOOR',
    geometryMs: 0,
    wasmHeapBytes: 0,
  };
  const door = inspectDoorCandidate('IFCDOOR', '卷帘门', 3, 'rolling', () => raw);
  expect(door?.descriptor.status).toBe('operable');
  expect(door?.descriptor.staticParts).toEqual([1]);
  const leaf = mappedDoorLeaves('IFCDOOR', '卷帘门', [moving])[0];
  expect(leaf.motion.kind).toBe('rollup');
  expect(doorTransform(leaf.motion, leaf.motion.openAngle).elements[14]).toBeCloseTo(2);
  const single = inspectDoorCandidate('IFCDOOR', '卷帘门', 3, 'rolling', () => ({
    ...raw,
    parts: [moving],
  }));
  expect(usableDoorDescriptor(single?.descriptor)).toBe(true);
  expect(single?.descriptor.leaves[0].rgba).toEqual([[0.2, 0.4, 0.6, 0.8]]);
  expect(canInspectDoorPanels('IFCBUILDINGELEMENTPROXY', '建筑门定位 防火门')).toBe(true);
  expect(canInspectDoorPanels('IFCBUILDINGELEMENTPROXY', '柜门')).toBe(false);
});

it('retains the hollow frame of a composite host and rejects a solid frame-shaped cover', () => {
  function box(x: number, y: number, w: number, h: number, id: number) {
    const g = new BoxGeometry(w, h, 0.15),
      p = g.getAttribute('position'),
      vertices = new Float32Array(p.count * 6);
    for (let i = 0; i < p.count; i++)
      vertices.set([p.getX(i) + x, p.getY(i) + y, p.getZ(i), 0, 1, 0], i * 6);
    return {
      geometryId: id,
      vertices,
      indices: Uint32Array.from(g.index!.array),
      matrix: new Matrix4().toArray(),
      color: [0.25, 0.4, 0.7, 1],
    };
  }
  const frame = [
    box(-0.55, 1.05, 0.1, 2.1, 80),
    box(0.55, 1.05, 0.1, 2.1, 80),
    box(0, 2.05, 1, 0.1, 80),
    box(0, -0.05, 1, 0.1, 80),
  ];
  const vertices: number[] = [],
    ids: number[] = [];
  for (const part of frame) {
    for (const i of part.indices) ids.push(i + vertices.length / 6);
    vertices.push(...part.vertices);
  }
  const fixed = {
    ...frame[0],
    vertices: Float32Array.from(vertices),
    indices: Uint32Array.from(ids),
  };
  const leaf = panel(0, 81);
  const leaves = mappedDoorLeaves('IFCWALL', '防爆墙', [fixed, leaf]);
  expect(leaves).toHaveLength(1);
  expect(leaves[0].parts).toEqual([1]);
  expect(mappedDoorLeaves('IFCWALL', '防爆墙', [box(0, 1, 1.2, 2.2, 80), leaf])).toEqual([]);
});

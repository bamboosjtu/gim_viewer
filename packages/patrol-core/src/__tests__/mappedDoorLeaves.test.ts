import { inspectDoorCandidate, usableDoorDescriptor } from '../doorDescriptor.js';
import { doorTransform } from '../doorMotion.js';
import { expect, it } from 'vitest';
import { Box3, BoxGeometry, Matrix4, Vector3 } from 'three';
import { doorSill } from '../doorPassage.js';
import { proxyDoorLabel, buildGatePreview } from '../doorPreview.js';
import { mappedDoorLeaves } from '../mappedDoorLeaves.js';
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
  expect(proxyDoorLabel('PBArchDoor')).toBe(true);
  expect(proxyDoorLabel('建筑门')).toBe(true);
  expect(proxyDoorLabel('门')).toBe(true);
  expect(proxyDoorLabel('建筑门框')).toBe(false);
  expect(proxyDoorLabel('门洞')).toBe(false);
});

it.each([30,45,-65,90])('keeps the source width, sill and leaf at %s degrees', angle => {
  const part=panel(0,3), radians=angle*Math.PI/180;
  const transform=new Matrix4().makeRotationY(radians).scale(new Vector3(-1,1,1)).setPosition(14,1,-9);
  part.matrix=transform.toArray();
  const raw={ifcType:'IFCBUILDINGELEMENTPROXY',parts:[part]};
  const preview=inspectDoorCandidate(raw.ifcType,'建筑门',3,'door',()=>raw)!.leaves![0];
  const axis=new Vector3(Math.cos(radians),Math.sin(radians),0);
  const start=new Vector3(...preview.motion.hingePosition), end=new Vector3(...preview.motion.closedTip);
  expect(Math.abs(end.clone().sub(start).dot(axis))).toBeCloseTo(1,6);
  expect(preview.motion.radius).toBeCloseTo(1,6);
  expect(start.clone().lerp(end,.5).distanceTo(new Vector3(14,9,0))).toBeLessThan(1e-6);
  const opening=preview.opening!;
  expect(opening.depth).toBeCloseTo(.05,6);
  const sill=doorSill('door',new Box3(),opening);
  const u=new Vector3().setFromMatrixColumn(sill.matrix,0),v=new Vector3().setFromMatrixColumn(sill.matrix,1);
  expect(Math.abs(u.dot(axis))).toBeCloseTo(1,6);
  expect(v.dot(axis)).toBeCloseTo(0,6);
});

it('builds Blender preview leaves and a fixed jamb for a typed IFC door from its product bounds', () => {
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
  expect(door?.descriptor.leaves).toHaveLength(2);
  expect(door?.descriptor.staticParts).toEqual([0, 1, 2]);
  expect(door?.descriptor.leaves[0].rgba[0]).toEqual([1, 1, 1, 1]);
});

it('binds both leaves of a station gate and keeps their outer hinges fixed', () => {
  const raw = {
    expressId: 3,
    globalId: 'gate',
    ifcType: 'IFCBUILDINGELEMENTPROXY',
    parts: [panel(-1.5, 12), panel(1.5, 13)],
    coordinationMatrix: new Matrix4().toArray(),
    geometryMs: 0,
    wasmHeapBytes: 0,
  };
  const gate = buildGatePreview(raw)!;
  expect(gate.leaves).toHaveLength(2);
  expect(gate.leaves.map((leaf) => leaf.motion.hingePosition[0])).toEqual([-1.75, 1.75]);
  expect(gate.leaves[0].parts.some((index) => gate.leaves[1].parts.includes(index))).toBe(false);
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
  expect(door?.descriptor.staticParts).toEqual([0, 1, 2]);
  const single = inspectDoorCandidate('IFCDOOR', '卷帘门', 3, 'rolling', () => ({
    ...raw,
    parts: [moving],
  }));
  expect(usableDoorDescriptor(single?.descriptor)).toBe(true);
  const motion = single!.descriptor.leaves[0].motion;
  expect(motion.kind).toBe('rollup');
  expect(doorTransform(motion, motion.openAngle).elements[14]).toBeCloseTo((2 - 0.06) * 0.92);
  expect(single?.descriptor.leaves[0].rgba).toEqual([[0.2, 0.4, 0.6, 0.8]]);
  expect(proxyDoorLabel('建筑门定位 防火门')).toBe(true);
  expect(proxyDoorLabel('柜门')).toBe(false);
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
  const leaves = mappedDoorLeaves([fixed, leaf]);
  expect(leaves).toHaveLength(1);
  expect(leaves[0].parts).toEqual([1]);
  expect(mappedDoorLeaves([box(0, 1, 1.2, 2.2, 80), leaf])).toEqual([]);
});

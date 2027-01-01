import { it, expect } from 'vitest';
import * as T from 'three';
import { StationPack } from '../stationPack.js';
import { blockGeometry } from '../stationRender.js';
import { StationPick, type DrawBlock } from '../stationPick.js';
import { StationDoor } from '../stationDoor.js';
import { StationPatrol } from '../stationPatrol.js';
function box(id: number, w: number, h: number, z: number, y: number): DrawBlock {
  const b = new T.BoxGeometry(w, h, z),
    p = new StationPack();
  p.add({
    positions: b.attributes.position.array as Float32Array,
    normals: b.attributes.normal.array as Float32Array,
    indices: b.index!.array as Uint16Array,
    source: { kind: 'ifc', modelId: 'm', expressId: id, label: id === 2 ? '木门' : '楼板' },
    color: [0.7, 0.7, 0.7, 1],
    matrix: new T.Matrix4().makeTranslation(0, y, 0).toArray(),
  });
  const block = p.finish({ projectId: 1, identity: 's' }).blocks[0];
  const object = new T.Mesh(blockGeometry(block), new T.MeshBasicMaterial({ side: T.DoubleSide }));
  object.scale.setScalar(block.scale || 1);
  object.position.fromArray(block.origin);
  object.updateMatrixWorld();
  return { object, block };
}
function make(draws: DrawBlock[]) {
  const scene = new T.Scene(),
    picker = new StationPick(draws),
    door = new StationDoor(scene, picker, () => {});
  const nav = new StationPatrol(draws, picker, door);
  nav.roles = new Map([
    [
      'm',
      new Map([
        [1, 'IFCSLAB'],
        [2, 'IFCDOOR'],
      ]),
    ],
  ]);
  return { scene, door, nav };
}
it('requires continuous support and blocks the body at walls', () => {
  const row = box(1, 6, 0.2, 6, -0.1),
    feet = new T.Vector3(0, 0, 0.37),
    forward = new T.Vector3(0, 0, -0.17);
  expect(make([]).nav.move(feet, forward).feet).toBeUndefined();
  expect(make([row]).nav.move(feet, forward).feet?.y).toBeCloseTo(0, 3);
  expect(make([row, box(3, 5, 2, 0.1, 1)]).nav.move(feet, forward).feet).toBeUndefined();
});
it('opens a verified IFC door, recomputes the nearby obstacles and restores the closed state', () => {
  const { scene, door, nav } = make([box(1, 6, 0.2, 6, -0.1), box(2, 1.1, 2.1, 0.05, 1.05)]);
  const cam = new T.PerspectiveCamera(60, 1, 0.05, 40);
  cam.position.set(0, 1.5, 1.8);
  cam.updateMatrixWorld();
  expect(door.toggle(cam, nav.roles)).toContain('已开启');
  expect(scene.children.length).toBeGreaterThan(0);
  expect(nav.move(new T.Vector3(0, 0, 0.35), new T.Vector3(0, 0, -0.16)).feet).toBeTruthy();
  cam.position.z = 0.1;
  expect(door.toggle(cam, nav.roles)).toContain('离开');
  cam.position.z = 1.4;
  expect(door.toggle(cam, nav.roles)).toContain('已关门');
  nav.clear();
  expect(scene.children).toHaveLength(0);
  expect(nav.move(new T.Vector3(0, 0, 0.35), new T.Vector3(0, 0, -0.16)).feet).toBeUndefined();
});

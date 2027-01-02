import { expect, it } from 'vitest';
import * as T from 'three';
import { StationPack } from '../stationPack.js';
import { StationPick } from '../stationPick.js';
import { blockGeometry } from '../stationRender.js';
import { validScene, type ScenePart } from '../../shared/stationScene.js';
const key = { projectId: 1, identity: 'source-with-render-policy' };
function part(root = 'd1', assemblyPath = 'sub:0', tx = 0): ScenePart {
  return {
    matrix: new T.Matrix4().makeTranslation(tx, 0, 0).toArray(),
    positions: new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    color: [1, 0, 0, 1],
    source: { kind: 'dev', placement: { root }, assemblyPath },
  };
}
it('round trips coordinates, reflection winding, normal and line connectivity', () => {
  const p = new StationPack();
  const a = part();
  a.matrix = new T.Matrix4().makeScale(-1, 2, 0.5).setPosition(4, 3, 0.28).toArray();
  p.add(a);
  p.add({ ...part(), line: 'loop' });
  p.add({ ...part(), line: 'strip' });
  const scene = p.finish(key),
    b = scene.blocks[0],
    g = blockGeometry(b);
  expect(scene.lines).toBe(5);
  expect(scene.triangles).toBe(1);
  expect([...g.index!.array]).toEqual([0, 2, 1]);
  const v = new T.Vector3()
    .fromBufferAttribute(g.getAttribute('position'), 0)
    .multiplyScalar(b.scale)
    .add(new T.Vector3(...b.origin));
  expect(v.distanceTo(new T.Vector3(5, 1, 0.28))).toBeLessThan(0.0005);
  expect(g.getAttribute('normal').getZ(0)).toBe(1);
  expect(validScene(scene, key)).toBe(true);
  expect(validScene(scene, { ...key, identity: 'changed' })).toBe(false);
  expect(validScene(scene, { ...key, projectId: 2 })).toBe(false);
  b.ranges = new Float32Array(0);
  expect(validScene(scene, key)).toBe(false);
});
it('picks an occurrence and isolates a subassembly after batching, restores colors on miss', () => {
  const p = new StationPack();
  p.add(part());
  p.add(part('d1', 'sub:1', 3));
  p.add(part('d2', 'sub:0', 6));
  const block = p.finish(key).blocks[0];
  const g = blockGeometry(block),
    object = new T.Mesh(g, new T.MeshBasicMaterial({ side: T.DoubleSide }));
  object.position.fromArray(block.origin);
  object.scale.setScalar(block.scale);
  object.updateMatrixWorld();
  const picker = new StationPick([{ block, object }]);
  const camera = new T.PerspectiveCamera(60, 1, 0.01, 100);
  camera.position.z = 5;
  camera.updateMatrixWorld();
  const red = () => [0, 3, 6].map((i) => g.getAttribute('color').getX(i));
  expect(picker.pick(camera, 0, 0, false)).toEqual(part().source);
  expect(red()).toEqual([0, 0, 1]);
  expect(picker.pick(camera, 0, 0, true)).toEqual(part().source);
  expect(red()).toEqual([0, 1, 1]);
  expect(picker.pick(camera, -0.97, 0.92, false)).toBeUndefined();
  expect(red()).toEqual([1, 1, 1]);
  expect(g.drawRange).toEqual({ start: 0, count: 9 });
});
it('preserves source IDs for interleaved IFC and full Float32 for long spans', () => {
  const p = new StationPack(),
    source = { kind: 'ifc' as const, modelId: 'a', expressId: 12 };
  p.add({
    ...part(),
    source,
    interleaved: true,
    normals: undefined,
    positions: new Float32Array([0, 0, 0, 0, 0, 1, 123, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 1]),
  });
  const b = p.finish(key).blocks[0];
  expect(b.scale).toBe(0);
  expect(b.sources).toEqual([source]);
  expect(blockGeometry(b).getAttribute('position').getX(1)).toBe(123);
});
it('does not publish invalid geometry', () => {
  const p = new StationPack();
  p.add({ ...part(), indices: new Uint16Array([0, 1, 3]) });
  expect(() => p.finish(key)).toThrow();
  expect(() => new StationPack().add({ ...part(), matrix: [NaN] })).toThrow();
});

it('packs every known repeated placement into one prototype, keeping mirrored winding separate', () => {
  const pack = new StationPack();
  const p = {
    ...part(),
    positions: new Float32Array(96 * 3),
    normals: undefined,
    template: 'repeat',
    sharedPlacement: true,
  };
  for (const tx of [0, 1, 2])
    pack.add({
      ...p,
      source: part(String(tx)).source,
      matrix: new T.Matrix4().makeTranslation(tx, 0, 0).toArray(),
    });
  pack.add({ ...p, matrix: new T.Matrix4().makeScale(-1, 1, 1).toArray() });
  const model = pack.finish(key);
  expect(model.blocks).toHaveLength(2);
  expect(model.blocks.find((b) => b.matrices)?.sources).toHaveLength(3);
  expect(model.triangles).toBe(128);
  expect(validScene(model, key)).toBe(true);
});
it('shares repeated prototype buffers without merging selection or placement identity', () => {
  const pack = new StationPack();
  const data = part();
  const positions = new Float32Array(96 * 3),
    normals = new Float32Array(96 * 3);
  for (let i = 0; i < 32; i++) {
    positions.set(data.positions, i * 9);
    normals.set(data.normals!, i * 9);
  }
  for (let i = 0; i < 4; i++)
    pack.add({ ...part('root' + i, 'piece', i * 4), positions, normals, template: 'same-shape' });
  const scene = pack.finish(key);
  expect(validScene(scene, key)).toBe(true);
  expect(scene.triangles).toBe(128);
  const block = scene.blocks.find((b) => b.matrices)!;
  const geometry = blockGeometry(block);
  const object = new T.InstancedMesh(geometry, new T.MeshBasicMaterial(), block.sources.length);
  object.instanceMatrix.array.set(block.matrices!);
  for (let i = 0; i < object.count; i++) object.setColorAt(i, new T.Color(1, 0, 0));
  const picker = new StationPick([{ block, object }]);
  const camera = new T.PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(8, 0, 4);
  camera.updateMatrixWorld();
  expect(picker.pick(camera, 0, 0, true)).toEqual(part('root2', 'piece').source);
  const red = (i: number) => {
    const c = new T.Color();
    object.getColorAt(i, c);
    return c.r;
  };
  expect([red(0), red(1), red(2)]).toEqual([1, 0, 1]);
  expect(picker.pick(camera, 0.95, 0.95, false)).toBeUndefined();
  expect(red(1)).toBe(1);
  block.matrices = new Float32Array(4);
  expect(validScene(scene, key)).toBe(false);
});

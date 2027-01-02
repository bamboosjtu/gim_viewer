import { it, expect } from 'vitest';
import * as T from 'three';
import { StationTools, measureSpan, sectionPlane } from '../stationTools.js';
import { StationPick } from '../stationPick.js';
import { StationPack } from '../stationPack.js';
import { blockGeometry } from '../stationRender.js';

it('measures horizontal distance, signed height and length in Y-up metres', () => {
  expect(measureSpan(new T.Vector3(0, 15, 0), new T.Vector3(3, 3, 4))).toEqual({
    horizontal: 5,
    height: -12,
    distance: 13,
  });
});
it('sections filter hits in world space and retain only the chosen side', () => {
  const p = new StationPack();
  for (const z of [0, 1])
    p.add({
      source: { kind: 'ifc', modelId: 's', expressId: 10 + z },
      matrix: new T.Matrix4().makeTranslation(0, 0, z).toArray(),
      positions: new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]),
      color: [1, 1, 1, 1],
    });
  const block = p.finish({ identity: 's', projectId: 1 }).blocks[0];
  const object = new T.Mesh(blockGeometry(block), new T.MeshBasicMaterial({ side: T.DoubleSide }));
  object.scale.setScalar(block.scale);
  object.position.fromArray(block.origin);
  object.updateMatrixWorld();
  const pick = new StationPick([{ object, block }]);
  const camera = new T.PerspectiveCamera(60, 1, 0.1, 30);
  camera.position.z = 5;
  camera.updateMatrixWorld();
  const box = new T.Box3(new T.Vector3(-1, -1, 0), new T.Vector3(1, 1, 1));
  for (const rev of [false, true]) {
    pick.plane = sectionPlane(box, 2, 0.5, rev);
    expect(pick.cast(camera, 0, 0)?.point.z).toBeCloseTo(rev ? 1 : 0, 3);
  }
});
it('walk moves from the hit at eye height and releases clip and cursor on exit', () => {
  const camera = new T.PerspectiveCamera(),
    scene = new T.Scene();
  const p = new StationPick([]);
  p.cast = () => ({
    source: { kind: 'ifc', modelId: 's', expressId: 1 },
    point: new T.Vector3(0, 2, 0),
  });
  const renderer = { clippingPlanes: [] } as unknown as T.WebGLRenderer;
  const tools = new StationTools(
    scene,
    camera,
    p,
    renderer,
    new T.Box3(new T.Vector3(), new T.Vector3(4, 4, 4)),
  );
  tools.handle({ action: 'mode', mode: 'section' });
  tools.handle({ action: 'slice', ratio: 0.5, reverse: false, axis: 1 });
  expect(renderer.clippingPlanes).toHaveLength(1);
  tools.handle({ action: 'mode', mode: 'walk' });
  tools.handle({ action: 'point', x: 0, y: 0 });
  tools.handle({ action: 'step', side: 0, forward: 2, rise: 0 });
  tools.orient();
  expect(camera.position.toArray()).toEqual([0, 3.65, -2]);
  tools.handle({ action: 'mode', mode: 'orbit' });
  expect(tools.walking).toBe(false);
  expect(renderer.clippingPlanes).toHaveLength(0);
});

it('renders a two-point measurement, starts a new segment and resets on exit', () => {
  const camera = new T.PerspectiveCamera(),
    scene = new T.Scene(),
    picker = new StationPick([]);
  const hits = [new T.Vector3(0, 15, 0), new T.Vector3(3, 3, 4), new T.Vector3(1, 1, 1)];
  picker.cast = () => ({
    source: { kind: 'ifc', modelId: 's', expressId: 1 },
    point: hits.shift()!,
  });
  const renderer = { clippingPlanes: [] } as unknown as T.WebGLRenderer;
  const tools = new StationTools(scene, camera, picker, renderer, new T.Box3());
  const point = () => tools.handle({ action: 'point', x: 0, y: 0 }).message;
  tools.handle({ action: 'mode', mode: 'distance' });
  expect(point()).toContain('已选起点');
  expect(point()).toBe('距离 13.000 m　水平 5.000 m　高差 -12.000 m');
  const line = scene.children.find((node) => node instanceof T.Line);
  expect(line?.visible).toBe(true);
  expect(point()).toContain('已选起点');
  expect(line?.visible).toBe(false);
  tools.handle({ action: 'mode', mode: 'orbit' });
  expect(scene.children.some((node) => node.visible)).toBe(false);
});

import { it, expect } from 'vitest';
import { planPages, encodePage, decodePage } from '../station/pages.js';
import { validScene, sceneLayout, type SceneBlock } from '../../../shared/stationScene.js';
function block(x: number): SceneBlock {
  const data = new ArrayBuffer(sceneLayout(3, 3, 0).size);
  new Float32Array(data, 0, 9)[0] = x;
  return {
    data,
    vertices: 3,
    indices: 3,
    scale: 0,
    origin: [0, 0, 0],
    kind: 'surface',
    ranges: new Float32Array([x, 0, 0, x + 1, 1, 1, 0, 3, 0, 3]),
    sources: [{ kind: 'dev', placement: { root: String(x) } }],
  };
}
it('borrows aligned views, preserves order and rejects cross-generation or truncated pages', () => {
  const [plan] = planPages([block(5), block(1)]);
  const p = encodePage('x', plan.info, plan.blocks);
  const rows = decodePage(p, plan.info, 'x');
  expect(rows[0].data).toBe(rows[1].data);
  expect(rows.map((b) => new Float32Array(b.data, b.offset, 1)[0])).toEqual([1, 5]);
  expect(
    validScene(
      {
        version: 1,
        projectId: 1,
        identity: 'x',
        blocks: rows,
        bytes: plan.blocks.reduce((n, b) => n + b.data.byteLength + b.ranges.byteLength, 0),
        devRoots: 2,
        ifcFiles: 0,
        min: [1, 0, 0],
        max: [6, 1, 1],
        triangles: 2,
        lines: 0,
      },
      { projectId: 1, identity: 'x' },
    ),
  ).toBe(true);
  expect(() => decodePage(p, plan.info, 'y')).toThrow();
  expect(() => decodePage({ ...p, buffer: p.buffer.slice(0, -1) }, plan.info, 'x')).toThrow();
  expect(planPages(plan.blocks, 1)).toHaveLength(2);
});

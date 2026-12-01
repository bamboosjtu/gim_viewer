import { Box3, Matrix4, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import type { PatrolSource } from '@gim/patrol-core/navigation';
import { appendPatrolProduct } from '../patrolIfcSources.js';

it('builds navigation for stairs and rails while leaving IFC pipe geometry to the renderer', () => {
  const sources: PatrolSource[] = [];
  const runtime = { patrolSource: vi.fn() };
  for (const [type, label] of [
    ['IFCFLOWSEGMENT', '镀锌钢管'], ['IFCSTAIRFLIGHT', '梯段'], ['IFCRAILING', '楼梯栏杆'],
  ]) {
    appendPatrolProduct(sources, runtime, 'model.ifc', type,
      { type, label, globalId: type, expressId: 1, bounds: [0, 0, 0, 1, 1, 1] },
      new Box3(new Vector3(), new Vector3(1, 1, 1)), new Matrix4());
  }
  expect(sources.map(row => [row.id, row.support, row.stairs])).toEqual([
    ['IFCSTAIRFLIGHT', true, true], ['IFCRAILING', false, false],
  ]);
  expect(runtime.patrolSource).not.toHaveBeenCalled();
});

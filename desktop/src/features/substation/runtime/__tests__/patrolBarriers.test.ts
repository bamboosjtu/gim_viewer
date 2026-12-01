import { expect, it } from 'vitest';
import { Box3, BoxGeometry, Matrix4, Vector3 } from 'three';
import { buildPatrolAsset, solvePatrolStep, type PlacedAsset } from '@gim/patrol-core/collision';
import type { DoorMotionDescriptor } from '@gim/patrol-core/doors';
import { PatrolBarriers } from '../patrolBarriers.js';

it('crosses a low louvre while walking through its open aperture, in both directions, with a floor at the destination', () => {
  function box(id: string, dy: number, dz: number, z: number, support: boolean): PlacedAsset {
    const mesh = new BoxGeometry(4, dy, dz),
      matrix = new Matrix4().makeTranslation(0, 0, z);
    return {
      id,
      matrix,
      inverse: matrix.clone().invert(),
      mirror: false,
      support,
      asset: buildPatrolAsset([
        {
          positions: Float32Array.from(mesh.attributes.position.array),
          indices: Uint32Array.from(mesh.index!.array),
          matrix: new Matrix4().toArray(),
        },
      ]),
    };
  }
  const screen = box('louvre', 0.13, 0.8, 0.55, false),
    floor = box('floor', 6, 0.1, -0.05, true);
  const rows = new Map([
    [floor.id, floor],
    [screen.id, screen],
  ]);
  const barriers = new PatrolBarriers(
    () => rows,
    (p) => solvePatrolStep(rows, new Box3(p.clone().addScalar(-2), p.clone().addScalar(2)), p, p),
  );
  barriers.add({ id: screen.id, windowRole: 'window-frame' });
  const open: DoorMotionDescriptor = {
    sourceId: 'door/leaf',
    kind: 'swing',
    hingePosition: [-0.8, 0, 0],
    closedTip: [0.8, 0, 0],
    hingeAxis: [0, 0, 1],
    radius: 1.6,
    closedAngle: 0,
    openAngle: Math.PI / 2,
    leafRepresentationId: '1',
    evidence: [],
  };
  for (const sign of [-1, 1]) {
    const from = new Vector3(0, -0.35 * sign, 0),
      to = from.clone().setY(from.y + 0.02 * sign);
    expect(barriers.throughDoor(screen, from, to, [])).toBeUndefined();
    expect(
      barriers.throughDoor(screen, from, to, [
        { ...open, hingePosition: [2, 0, 0], closedTip: [3.6, 0, 0] },
      ]),
    ).toBeUndefined();
    const next = barriers.throughDoor(screen, from, to, [open]);
    expect(next?.sourceId).toBe('floor');
    expect(next!.feet.y * sign).toBeGreaterThan(0.27);
  }
  rows.delete(floor.id);
  expect(
    barriers.throughDoor(screen, new Vector3(0, -0.35, 0), new Vector3(0, -0.33, 0), [open]),
  ).toBeUndefined();
});

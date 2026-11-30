import { expect, it } from 'vitest';
import { Vector3 } from 'three';
import { inspectPassage } from '../doorPassage.js';
import type { DoorMotionDescriptor } from '../doorMotion.js';
const door: DoorMotionDescriptor = {
  sourceId: 'p',
  leafRepresentationId: '1',
  hingePosition: [0, 0, 0],
  closedTip: [1, 0, 0],
  hingeAxis: [0, 0, 1],
  radius: 1,
  openAngle: Math.PI / 2,
  closedAngle: 0,
  evidence: ['declared'],
};
it('samples inside a narrow door clearance instead of a fixed 0.38 m offset', () => {
  const narrow = { ...door, radius: 1.02, closedTip: [1.02, 0, 0] as [number, number, number] };
  const feet = new Vector3(0.51, 0, 0);
  // Capsule/jamb encroaches beyond +/-0.30 m; the supported strip is 0.18-0.30 m.
  const test = (_: Vector3, to: Vector3) =>
    Math.abs(to.y) > 0.3
      ? { reason: '前方受阻', blockerId: 'jamb' }
      : Math.abs(to.y) < 0.18
        ? { reason: '无连续落脚面' }
        : { feet: to, sourceId: 'floor' };
  const result = inspectPassage('n', [narrow], feet, test);
  expect(result.status).toBe('support-gap');
  expect(result.threshold).toBeTruthy();
  expect(
    inspectPassage(
      'n',
      [{ ...narrow, closedTip: [0.56, 0, 0] as [number, number, number] }],
      feet,
      test,
    ).status,
  ).toBe('narrow-opening');
});

it('bridges only a short supported threshold gap and preserves host collisions', () => {
  const feet = new Vector3(0.5, 0, 0);
  const support = (_: Vector3, to: Vector3) =>
    Math.abs(to.y) > 0.12
      ? { feet: to, sourceId: to.y < 0 ? 'outer' : 'inner' }
      : { reason: '无连续落脚面' };
  expect(inspectPassage('p', [door], feet, support).threshold?.supportIds.sort()).toEqual([
    'inner',
    'outer',
  ]);
  expect(
    inspectPassage('p', [door], feet, (_, to) =>
      to.y < 0 ? { feet: to, sourceId: 'outer' } : { reason: '无连续落脚面' },
    ).threshold,
  ).toBeUndefined();
  const wall = (_: Vector3, to: Vector3) =>
    Math.abs(to.y) > 0.12
      ? { feet: to, sourceId: 'floor' }
      : { reason: '前方受阻', blockerId: 'wall' };
  expect(inspectPassage('p', [door], feet, wall)).toMatchObject({
    status: 'blocked',
    blocker: { blockerId: 'wall' },
  });
});

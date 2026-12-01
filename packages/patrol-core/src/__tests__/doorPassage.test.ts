import { expect, it } from 'vitest';
import { Vector3, Box3 } from 'three';
import { inspectPassage, doorSill } from '../doorPassage.js';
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
  const result = inspectPassage([narrow], feet, test);
  expect(result.status).toBe('support-gap');
  expect(
    inspectPassage([{ ...narrow, closedTip: [0.56, 0, 0] as [number, number, number] }], feet, test)
      .status,
  ).toBe('narrow-opening');
});

it('adds a shared upward sill at the source elevation, padded only through the doorway', async () => {
  const sill = doorSill('door', new Box3(new Vector3(2, 3, 1), new Vector3(3, 3.2, 3)));
  expect(sill.bounds.min.toArray()).toEqual([2, 2.65, 1]);
  expect(sill.bounds.max.x).toBe(3);
  expect(sill.bounds.max.y).toBeCloseTo(3.55);
  expect(sill.bounds.max.z).toBe(1);
  const [part] = await sill.load(new AbortController().signal);
  const corners = [0, 1, 2].map((i) =>
    new Vector3().fromArray(part.positions, i * 3).applyMatrix4(sill.matrix),
  );
  expect(corners[1].sub(corners[0]).cross(corners[2].sub(corners[0])).z).toBeGreaterThan(0);
  const wall = () => ({ reason: '前方受阻', blockerId: 'wall' });
  expect(inspectPassage([door], new Vector3(), wall).status).toBe('missing-approach-support');
});

it('checks from outside a lower screen and respects a walking step that crosses it',()=>{
  let crossed=false;
  const probe=(from:Vector3,to:Vector3)=>{
    if(Math.abs(from.y)<.42 && from.equals(to))return {reason:'low screen'};
    if(crossed && to.y>from.y)return {reason:'backtracked over screen'};
    if(from.y>0 && to.y<.42){crossed=true;return {feet:to.clone().setY(-.5),sourceId:'inside'};}
    return {feet:to,sourceId:'floor'};
  };
  expect(inspectPassage([door],new Vector3(),probe).status).toBe('collision-verified');
  expect(crossed).toBe(true);
});

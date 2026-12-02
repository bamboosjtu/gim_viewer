import { Validator, type Schema } from '@cfworker/json-schema';
import { BoxGeometry, Matrix4 } from 'three';
import { inspectDoorCandidate } from '@gim/patrol-core/doors';
import doorSchema from '../../../../../contracts/patrol-door-v1.schema.json';
import { expect, it, vi } from 'vitest';
import { DoorAnimation } from '../doorAnimation.js';
it('opens and reverses from the current leaf pose with the Blender easing and speed', () => {
  let frame: FrameRequestCallback = () => {};
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frame = cb;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const now = vi.spyOn(performance, 'now').mockReturnValue(0);
  try {
    for (const roll of [true, false]) {
      const draw = vi.fn(),
        settled = vi.fn(),
        animation = new DoorAnimation(roll, draw, settled);
      animation.toggle();
      frame(200);
      const t = 0.2 * (roll ? 1.5 : 2.6);
      expect(animation.progress).toBeCloseTo(t);
      expect(draw).toHaveBeenLastCalledWith(t * t * (3 - 2 * t));
      animation.toggle();
      frame(450);
      expect(settled).toHaveBeenCalledWith(false);
      animation.dispose();
    }
  } finally {
    now.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('validates navigation descriptors produced from door geometry against their published v1 wire schema', () => {
  const validator = new Validator(doorSchema as Schema, '7', false);
  const valid = (value: unknown) => validator.validate(JSON.parse(JSON.stringify(value))).valid;
  const mesh = new BoxGeometry(1, 2, 0.05),
    positions = mesh.getAttribute('position');
  const vertices = new Float32Array(positions.count * 6);
  for (let i = 0; i < positions.count; i++)
    vertices.set([positions.getX(i), positions.getY(i), positions.getZ(i), 0, 1, 0], i * 6);
  const read = () => ({
    ifcType: 'IFCDOOR',
    parts: [
      {
        geometryId: 3,
        vertices,
        indices: Uint32Array.from(mesh.index!.array),
        matrix: new Matrix4().toArray(),
        color: [0.1, 0.2, 0.3, 1],
      },
    ],
  });
  for (const label of ['木门', '卷帘门']) {
    const descriptor = inspectDoorCandidate('IFCDOOR', label, 5, 'guid', read)!.descriptor;
    expect(descriptor.status).toBe('operable');
    expect(valid(descriptor)).toBe(true);
    expect(valid({ ...descriptor, leaves: [] })).toBe(false);
    expect(valid({ ...descriptor, status: 'rejected' })).toBe(false);
    const first = descriptor.leaves[0];
    const motion = first.motion;
    const withMotion = (fields: Record<string, unknown>) => ({
      ...descriptor,
      leaves: [{ ...first, motion: { ...motion, ...fields } }],
    });
    expect(valid(withMotion({ openingCenter: [0, 0] }))).toBe(false);
    expect(valid(withMotion({ openAngle: 0 }))).toBe(false);
    if (motion.kind === 'rollup') expect(valid(withMotion({ travel: undefined }))).toBe(false);
  }
  const rejected = inspectDoorCandidate(
    'IFCBUILDINGELEMENTPROXY',
    '门框',
    7,
    'guid2',
    read,
  )!.descriptor;
  const recognized = inspectDoorCandidate('IFCDOOR', '木门', 8, 'guid3', () => {
    throw Error('unavailable');
  })!.descriptor;
  expect([rejected.status, recognized.status]).toEqual(['rejected', 'recognized']);
  expect(valid(rejected) && valid(recognized)).toBe(true);
});

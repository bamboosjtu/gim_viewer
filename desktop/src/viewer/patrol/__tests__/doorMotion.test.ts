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

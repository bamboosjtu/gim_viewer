import { it, expect, vi } from 'vitest';
import { lineSwitch, type Display } from '@gim/powerline-viewer/switch';
it('does not initialize 3D on map open and disposes a superseded mount', async () => {
  const root = document.createElement('div');
  let resolve!: (view: Display) => void;
  const mount = vi.fn(
    () =>
      new Promise<Display>((done) => {
        resolve = done;
      }),
  );
  const toggle = lineSwitch(root, mount, vi.fn());
  const [map, model] = root.querySelectorAll('button');
  toggle.focus('tower');
  expect(mount).not.toHaveBeenCalled();
  model.click();
  map.click();
  const stale = { dispose: vi.fn(), focus: vi.fn() };
  resolve(stale);
  await Promise.resolve();
  expect(stale.dispose).toHaveBeenCalledOnce();
  expect(stale.focus).not.toHaveBeenCalled();
  expect(root.querySelector('.line-3d')).toBeNull();
  toggle.destroy();
  expect(root.children.length).toBe(0);
});

import { afterEach, expect, it, vi } from 'vitest';
import { BoxGeometry, InstancedMesh, Mesh, MeshBasicMaterial } from 'three';
import { StationResidency } from '../stationResidency.js';

afterEach(() => {
  vi.useRealTimers();
});
function fixture() {
  vi.useFakeTimers();
  const cache = new StationResidency(0, 1);
  const base = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), 2),
    near = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  for (const m of [base, near]) cache.track(m);
  const geometry = vi.spyOn(base.geometry, 'dispose'),
    instances = vi.spyOn(base, 'dispose'),
    detail = vi.spyOn(near.geometry, 'dispose');
  function show(...draws: Mesh[]) {
    cache.begin();
    for (const d of draws) (d.onBeforeRender as () => void)();
    cache.end();
  }
  return { cache, base, near, geometry, instances, detail, show };
}
it('releases only out-of-view buffers on idle and admits their next draw without dropping CPU data', () => {
  const { base, near, geometry, instances, detail, show } = fixture();
  const vertices = base.geometry.attributes.position.array;
  show(base, near);
  show(near, near);
  vi.runAllTimers();
  expect(geometry).toHaveBeenCalledOnce();
  expect(instances).toHaveBeenCalledOnce();
  expect(detail).not.toHaveBeenCalled();
  expect(base.geometry.attributes.position.array).toBe(vertices);
  show(base);
  vi.runAllTimers();
  expect(detail).toHaveBeenCalledOnce();
  expect(geometry).toHaveBeenCalledOnce();
  show(near);
  vi.runAllTimers();
  expect(geometry).toHaveBeenCalledTimes(2);
});
it('cancels old idle trims during motion and forgets removed details', () => {
  const { base, near, geometry, detail, show, cache } = fixture();
  show(base, near);
  show(near);
  vi.advanceTimersByTime(120);
  show(base, near);
  vi.runAllTimers();
  expect(geometry).not.toHaveBeenCalled();
  cache.release(near);
  show(base);
  vi.runAllTimers();
  expect(detail).toHaveBeenCalledOnce();
});

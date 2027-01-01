import { expect, it, vi } from 'vitest';
import { Group } from 'three';
import { DevLodPlacementRuntime } from '../devLodPlacementRuntime.js';

it('keeps one required station refinement eligible and releases the pin on failure', async () => {
  const template = vi.fn(async () => ({ template: { scene: new Group() }, status: 'complete' }));
  const host = {
    template,
    key: () => 'key',
    current: () => true,
    templateStore: { templates: { trim: vi.fn() } },
  };
  const requests = new DevLodPlacementRuntime(
    host as unknown as ConstructorParameters<typeof DevLodPlacementRuntime>[0],
  );
  await requests.useStationTemplate('a', 1, () => {
    expect(requests.pinned().has('key')).toBe(true);
  });
  expect(template).toHaveBeenCalledWith('a', 1, 0);
  expect(requests.pinned().size).toBe(0);
  template.mockRejectedValueOnce(Error('incomplete'));
  await expect(requests.useStationTemplate('b', 2, () => {})).rejects.toThrow('incomplete');
  expect(requests.pinned().size).toBe(0);
});

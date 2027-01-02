import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('keeps ordered cache misses and warns only once if IndexedDB cannot open', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const open = vi.fn(() => {
    const request = { error: null, onerror: null as (() => void) | null };
    queueMicrotask(() => request.onerror?.());
    return request;
  });
  vi.stubGlobal('indexedDB', { open });
  const cache = await import('../ifcLodCache.js');
  const keys = ['far', 'model|properties|1', 'far'];
  expect(await cache.readIfcLodArtifacts(keys)).toEqual([null, null, null]);
  for (const key of keys) {
    const result = await cache.writeIfcLodArtifact(key, { tag: 'value' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('IFC cache open failed');
  }
  await expect(cache.deleteIfcLodArtifact(keys[1])).resolves.toBeUndefined();
  expect(warning).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledOnce();
});

it('closes a late connection after an upgrade was blocked', async () => {
  const close = vi.fn();
  const open = vi.fn(() => {
    const request = {
      result: { close },
      onblocked: null as (() => void) | null,
      onsuccess: null as (() => void) | null,
    };
    queueMicrotask(() => {
      request.onblocked?.();
      request.onsuccess?.();
    });
    return request;
  });
  vi.stubGlobal('indexedDB', { open });
  const cache = await import('../ifcLodCache.js');
  expect(await cache.readIfcLodArtifacts([])).toEqual([]);
  expect(await cache.writeIfcLodArtifacts([])).toEqual({ ok: true });
  expect(open).not.toHaveBeenCalled();
  expect(await cache.readIfcLodArtifact('far')).toBeNull();
  expect(close).toHaveBeenCalledOnce();
});

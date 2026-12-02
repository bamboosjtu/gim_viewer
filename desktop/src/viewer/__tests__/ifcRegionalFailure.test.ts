import { afterEach, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { IfcRegionalRuntime } from '../ifcRegionalRuntime.js';
import type { ViewerContext } from '../viewerEngine.js';
import type { RegionalCommand } from '../ifcRegionalProtocol.js';
import type { RegionalObject } from '../ifcRegionalData.js';
vi.mock('@desktop/ifcLodCache.js', () => ({
  readIfcLodArtifact: async () => undefined,
  readIfcLodArtifacts: async (keys: string[]) => keys.map(() => undefined),
  writeIfcLodArtifact: async () => true,
  writeIfcLodArtifacts: async () => true,
}));
type Reply = (m: RegionalCommand) => { data?: unknown; error?: string };
function fixture(count: number, reply: Reply) {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  const objects: RegionalObject[] = Array.from({ length: count }, (_, i) => ({
    expressId: i + 1,
    globalId: 'g' + i,
    name: 'part',
    ifcType: 'IFCMEMBER',
    bounds: [-1, -1, -6, 1, 1, -5],
  }));
  const model = {
    modelId: 'm',
    object: new THREE.Group(),
    setVisible: vi.fn(async () => {}),
    getItemsIdsWithGeometry: async () => [],
    getGuidsByLocalIds: async () => [],
  };
  const ctx = {
    world: {
      scene: { three: new THREE.Scene() },
      camera: { three: camera, controls: new THREE.EventDispatcher() },
    },
    fragments: { list: { onBeforeDelete: { add: () => {}, remove: () => {} } } },
    ifcLoader: { settings: { wasm: { path: '/', absolute: true } } },
  } as unknown as ViewerContext;
  const readBytes = vi.fn(async () => new Uint8Array([1, 2, 3]));
  const calls: RegionalCommand[] = [];
  const terminations = vi.fn();
  vi.stubGlobal(
    'Worker',
    class {
      onmessage?: (event: { data: unknown }) => void;
      terminate = terminations;
      postMessage(m: RegionalCommand & { id: number }) {
        calls.push(m);
        const response = reply(m);
        queueMicrotask(() => this.onmessage?.({ data: { id: m.id, ...response } }));
      }
    },
  );
  const rt = new IfcRegionalRuntime(
    'm',
    'm.ifc',
    { objects, unitScale: 1, openingRelations: [] },
    {
      ctx,
      model,
      readBytes,
      cacheKey: 'test',
      isCurrent: () => true,
      sourceToViewer: new THREE.Matrix4(),
    },
  );
  return {
    rt,
    update: () => (rt as unknown as { update: () => Promise<void> }).update(),
    calls,
    terminations,
    readBytes,
  };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it.each(['protocol', 'postMessage'])(
  'terminates the worker on an open %s failure and permits a fresh explicit request',
  async (failure) => {
    let reject = true;
    const { rt, terminations, readBytes } = fixture(0, (m) => {
      if (reject && m.type === 'open') {
        if (failure === 'protocol') return { error: 'rejected open' };
        throw Error('rejected open');
      }
      return { data: m.type === 'open' ? {} : { attributes: {} } };
    });
    try {
      await expect(rt.properties(1)).rejects.toThrow('rejected open');
      expect(terminations).toHaveBeenCalledTimes(1);
      reject = false;
      await expect(rt.properties(1)).resolves.toHaveProperty('attributes');
      expect(readBytes).toHaveBeenCalledTimes(2);
      expect(terminations).toHaveBeenCalledTimes(1);
    } finally {
      rt.release();
    }
  },
);
it('keeps the source resident after a failed region batch and processes later siblings', async () => {
  const { rt, calls, update, readBytes, terminations } = fixture(33, (m) => {
    if (m.type === 'prepare-region') return { data: { small: [], retained: 0, unknown: 0 } };
    if (m.type === 'region')
      return m.objects.length === 32
        ? { error: 'batch unavailable' }
        : {
            data: [
              {
                ...m.objects[0],
                ifcType: 'IFCMEMBER',
                coordinationMatrix: new THREE.Matrix4().toArray(),
                parts: [
                  {
                    matrix: new THREE.Matrix4().toArray(),
                    color: [1, 1, 1, 1],
                    indices: Uint32Array.of(0, 1, 2),
                    vertices: Float32Array.of(0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1),
                  },
                ],
              },
            ],
          };
    return { data: {} };
  });
  try {
    await update();
    await update();
    expect(calls.filter((m) => m.type === 'region').map((m) => m.objects.length)).toEqual([32, 1]);
    expect(rt.diagnostics.failed).toBe(32);
    expect(rt.diagnostics.rendered).toBe(1);
    expect(rt.diagnostics.error).toBe('Error: batch unavailable');
    expect(readBytes).toHaveBeenCalledTimes(1);
    expect(terminations).not.toHaveBeenCalled();
  } finally {
    rt.release();
  }
});

it('backs off a fatal source failure across camera updates and retries after cooldown', async () => {
  let now = 100,
    unavailable = true;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const { rt, update, readBytes, terminations } = fixture(1, (m) => {
    if (m.type === 'open' && unavailable) return { error: 'unavailable' };
    if (m.type === 'prepare-region') return { data: { small: [], retained: 0, unknown: 0 } };
    return { data: m.type === 'region' ? [] : {} };
  });
  try {
    await expect(update()).rejects.toThrow('unavailable');
    unavailable = false;
    await update();
    expect(readBytes).toHaveBeenCalledTimes(1);
    expect(terminations).toHaveBeenCalledTimes(1);
    now += 6000;
    await update();
    expect(readBytes).toHaveBeenCalledTimes(2);
  } finally {
    rt.release();
  }
});

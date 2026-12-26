import { expect, it, vi } from 'vitest';
import { beginStationColors } from '@gim/gim-primitives/geometry/stationPalette.js';
import { IfcAPI, type FlatMesh } from 'web-ifc';
import { inflateSync } from 'node:zlib';
import { importBimFragments, withSharedIfcImport } from '../ifcSharedImport.js';

it('borrows one parsed model for both importer phases without releasing its owner, then restores the API', async () => {
  const owner = new IfcAPI(),
    bytes = new Uint8Array([1]),
    settings = { COORDINATE_TO_ORIGIN: true };
  const init = vi.spyOn(IfcAPI.prototype, 'Init').mockResolvedValue();
  const open = vi.spyOn(IfcAPI.prototype, 'OpenModel').mockReturnValue(0);
  const dispose = vi.spyOn(IfcAPI.prototype, 'Dispose').mockImplementation(() => {});
  const observed = vi.fn();
  try {
    await withSharedIfcImport(owner, 0, bytes, settings, observed, async () => {
      for (let i = 0; i < 2; i++) {
        const api = new IfcAPI();
        await api.Init();
        expect(api.OpenModel(bytes, settings)).toBe(0);
        api.Dispose();
      }
      expect(init).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(dispose).not.toHaveBeenCalled();
    });
    owner.Dispose();
    expect(dispose).toHaveBeenCalledOnce();
    expect(IfcAPI.prototype.OpenModel).toBe(open);
  } finally {
    vi.restoreAllMocks();
  }
});
it('rejects a different source or coordinate settings and restores methods after failure', async () => {
  const owner = new IfcAPI(),
    bytes = new Uint8Array([1]),
    open = IfcAPI.prototype.OpenModel;
  await expect(
    withSharedIfcImport(
      owner,
      0,
      bytes,
      { COORDINATE_TO_ORIGIN: true },
      () => {},
      async () => {
        const api = new IfcAPI();
        await api.Init();
        api.OpenModel(bytes, { COORDINATE_TO_ORIGIN: false });
      },
    ),
  ).rejects.toThrow('mismatch');
  expect(IfcAPI.prototype.OpenModel).toBe(open);
  await expect(
    withSharedIfcImport(
      owner,
      0,
      bytes,
      {},
      () => {},
      async () => {
        const api = new IfcAPI();
        await api.Init();
        api.OpenModel(bytes.slice(), {});
      },
    ),
  ).rejects.toThrow('mismatch');
});

it.each(['standard', 'original'] as const)(
  'shares the product row, keeps imports isolated and restores %s streams on failure',
  async (mode) => {
    const owner = new IfcAPI(),
      reader = new IfcAPI(),
      bytes = new Uint8Array(1);
    const product = { type: 1, expressID: 9, Name: { value: '户外箱体' } };
    const color = { x: 1, y: 0, z: 0, w: 0.6 };
    const flat = {
      expressID: 9,
      delete() {},
      geometries: { size: () => 1, get: () => ({ geometryExpressID: 70, color }) },
    } as unknown as FlatMesh;
    const proto = IfcAPI.prototype;
    const read = vi.spyOn(proto, 'GetLine').mockReturnValue(product);
    const stream = vi
      .spyOn(proto, 'StreamMeshes')
      .mockImplementation((_id, _ids, emit) => emit(flat, 0, 1));
    vi.spyOn(reader, 'GetNameFromTypeCode').mockReturnValue('IFCBUILDINGELEMENTPROXY');
    vi.spyOn(reader, 'GetTypeCodeFromName').mockReturnValue(1);
    vi.spyOn(reader, 'GetLineIDsWithType').mockReturnValue({ size: () => 0 } as ReturnType<
      IfcAPI['GetLineIDsWithType']
    >);
    const observe = vi.fn();
    beginStationColors(mode);
    try {
      await expect(
        withSharedIfcImport(owner, 0, bytes, {}, observe, async () => {
          await reader.Init();
          reader.OpenModel(bytes, {});
          reader.StreamMeshes(0, [9], (view, i, n) => {
            expect([i, n]).toEqual([0, 1]);
            expect(observe).not.toHaveBeenCalled();
            expect(view.geometries.get(0).color === color).toBe(mode === 'original');
            const copy = reader.GetLine(0, 9);
            expect(copy).not.toBe(product);
            copy.type = 77;
            expect(reader.GetLine(0, 9).type).toBe(1);
          });
          expect(observe.mock.calls[0][0]).toBe(flat);
          expect(observe.mock.calls[0][1]).toBe(product);
          reader.StreamMeshes(0, [9], () => {
            throw Error('consumer failed');
          });
        }),
      ).rejects.toThrow('consumer failed');
      expect(read).toHaveBeenCalledOnce();
      expect(proto.StreamMeshes).toBe(stream);
      expect(proto.GetLine).toBe(read);
      expect(product.type).toBe(1);
    } finally {
      vi.restoreAllMocks();
      beginStationColors('original');
    }
  },
);

it.each(['native', 'missing', 'rejected'] as const)(
  'delivers zlib-compatible IFC bytes with %s compression',
  async (mode) => {
    const input = new Uint8Array([5, 6]);
    const result = new Uint8Array([90, 1, 3, 5, 91]).subarray(1, 4);
    const progress: number[] = [];
    let runs = 0;
    let attempts = 0;
    if (mode === 'native') {
      const Native = CompressionStream;
      vi.stubGlobal(
        'CompressionStream',
        class extends Native {
          constructor(format: CompressionFormat) {
            super(format);
            attempts++;
          }
        },
      );
    }
    if (mode === 'missing') vi.stubGlobal('CompressionStream', undefined);
    if (mode === 'rejected')
      vi.stubGlobal(
        'CompressionStream',
        class {
          constructor() {
            throw Error('unsupported compression');
          }
        },
      );
    try {
      const bytes = await importBimFragments(
        input,
        (n) => progress.push(n),
        async (options) => {
          runs++;
          expect(options.bytes).toBe(input);
          expect(!!options.raw).toBe(mode !== 'missing');
          const send = options.progressCallback as (fraction: number) => void;
          send(0.4);
          send(1);
          if (options.raw) {
            expect(progress).toEqual([0.4]);
            return result;
          }
          return new Uint8Array([77]);
        },
      );
      expect(runs).toBe(1);
      if (mode === 'native') expect(attempts).toBe(1);
      expect(progress).toEqual([0.4, 1]);
      if (mode === 'missing') expect([...bytes]).toEqual([77]);
      else expect([...inflateSync(bytes)]).toEqual([1, 3, 5]);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it('propagates importer errors without retrying the model or reporting completion', async () => {
  const run = vi.fn(async () => {
    throw Error('IFC read failed');
  });
  const progress = vi.fn();
  await expect(importBimFragments(new Uint8Array(), progress, run)).rejects.toThrow(
    'IFC read failed',
  );
  expect(run).toHaveBeenCalledOnce();
  expect(progress).not.toHaveBeenCalled();
});

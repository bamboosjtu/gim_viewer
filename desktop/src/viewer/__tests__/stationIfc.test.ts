import { it, expect, vi } from 'vitest';
import type { IfcAPI } from 'web-ifc';
import { tinyVoids } from '../../shared/stationScene.js';
import { sourceShapes } from '../stationIfc.js';
it('shares mesh buffers within the source while releasing each wasm handle', () => {
  const dispose = vi.fn();
  const api = {
    GetGeometry: vi.fn(() => ({
      GetVertexData: () => 0,
      GetVertexDataSize: () => 6,
      GetIndexData: () => 0,
      GetIndexDataSize: () => 3,
      delete: dispose,
    })),
    GetVertexArray: () => new Float32Array(6),
    GetIndexArray: () => new Uint32Array(3),
  };
  const a = sourceShapes(api as unknown as IfcAPI, 2),
    b = sourceShapes(api as unknown as IfcAPI, 3);
  expect(a(17)).toBe(a(17));
  expect(a(17)).not.toBe(b(17));
  expect(api.GetGeometry).toHaveBeenCalledTimes(2);
  expect(dispose).toHaveBeenCalledTimes(2);
});

it('defers known subpixel voids only for a station-scale frame', () => {
  expect(tinyVoids(250, 0.001)).toBe(true);
  expect(tinyVoids(75, 1)).toBe(false);
  expect(tinyVoids(999, NaN)).toBe(false);
  expect(tinyVoids(Infinity, 1)).toBe(false);
});
